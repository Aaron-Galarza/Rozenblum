import assert from "node:assert/strict";
import { createHmac, scryptSync } from "node:crypto";
import { once } from "node:events";
import { after, before, test } from "node:test";
import WebSocket from "ws";
import { BRAND_HERO_URL, loginSchema } from "@rozenblum/shared";
import { hashPassword, verifyPassword } from "../lib/password.js";
import { dniBinding } from "../lib/dni-binding.js";
import { readBoundedJson } from "../lib/upstream-json.js";
import { chatDayStartIso } from "../lib/chat-limit.js";
import { courseEnrollmentClosesAt, courseExpiryInstant, todayInBuenosAires } from "../lib/course-expiry.js";
import { createMockRepositories } from "../repositories/mock.js";
import { setRepositoriesForTests } from "../repositories/index.js";
import { parseYouTubeId } from "../services/youtube.js";
import { login as loginService } from "../services/auth.js";
import { moduleStatuses } from "../services/mappers.js";
import { detectImageFormat, isManagedImageUrl, mediaFolder } from "../services/media.js";
import { setPaymentGatewayForTests, type PaymentSnapshot } from "../services/mercadopago.js";
import { applyOrderTransition } from "../services/order-transitions.js";
import { listStudentEnrollments } from "../services/classroom.js";
import { checkout as checkoutService } from "../services/checkout.js";
import { getManageableHome } from "../services/home.js";
import { archiveExpiredCourse } from "../services/course-archive.js";
import { api, startTestServer, type TestServer } from "./helpers.js";

const password = "test-password-12345";
/** Students authenticate with their DNI, which is their initial password. */
const studentDni = "30123456";
const studentEmail = "student@example.test";
const teacherEmail = "teacher@example.test";
const otherTeacherEmail = "other-teacher@example.test";
const adminEmail = "admin@example.test";
const futureCourseExpiry = "2099-12-31";
const repositories = createMockRepositories({
  homeContent: {
    key: "home",
    brand: {
      locationLabel: "Buenos Aires",
      foundedYear: "2020",
      heroImage: "https://res.cloudinary.com/test-cloud/image/upload/v1/Rozenblum/brand/hero.jpg",
      metrics: [{ value: "5", label: "Años" }],
      aboutParagraphs: ["Contenido institucional de prueba."],
      footerTagline: "Estudio de prueba",
    },
    team: [{ id: "team_test", name: "Test profesor", title: "", role: "Docente", specialty: "", img: "https://example.test/team.jpg", order: 0, visible: true, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }],
    practiceAreas: [{ id: "area_test", title: "Derecho", desc: "Área de prueba", icon: "briefcase", order: 0, visible: true, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", casos: [] }],
  },
});

const checkoutGateway = {
  async createPreference(input: { reference: string }) {
    return { id: `pref-${input.reference}`, url: "https://www.mercadopago.com.ar/checkout/test" };
  },
  async getPayment(): Promise<PaymentSnapshot> { throw new Error("No se consultan pagos en este proveedor de prueba."); },
};

test("asynchronous scrypt verifies hashes created by the previous synchronous implementation", async () => {
  const salt = "00112233445566778899aabbccddeeff";
  const legacy = `scrypt$${salt}$${scryptSync(password, salt, 64).toString("hex")}`;
  assert.equal(await verifyPassword(password, legacy), true);
  assert.equal(await verifyPassword("incorrect", legacy), false);
  const fresh = await hashPassword(password);
  assert.match(fresh, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
  assert.equal(await verifyPassword(password, fresh), true);
});

test("external JSON responses have a byte ceiling without a content length", async () => {
  const oversized = new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"value":"'));
      controller.enqueue(new TextEncoder().encode("x".repeat(100)));
      controller.close();
    },
  }));
  await assert.rejects(readBoundedJson(oversized, 32), /too large/);
  assert.deepEqual(await readBoundedJson(new Response('{"ok":true}'), 32), { ok: true });
});

let server: TestServer;
let courseId: number;
let enrollmentId: string;

/** Cache main tokens so the login rate limiter is not exhausted by setup. */
const sessionTokens = new Map<string, string>();

async function login(
  role: "alumno" | "profesor" | "admin",
  email: string,
  candidate = role === "alumno" ? studentDni : password,
) {
  const cacheKey = `${role}:${email}:${candidate}`;
  const cached = sessionTokens.get(cacheKey);
  if (cached) return cached;

  const response = await api<{ data: { token: string } }>(server.baseUrl, "/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password: candidate }),
  });
  assert.equal(response.status, 200);
  sessionTokens.set(cacheKey, response.body.data.token);
  return response.body.data.token;
}

async function rawLogin(
  email: string,
  candidate: string,
) {
  return api<{ data: { token: string } | null; error?: { message: string } }>(
    server.baseUrl,
    "/api/auth/login",
    { method: "POST", body: JSON.stringify({ email, password: candidate }) },
  );
}

before(async () => {
  setRepositoriesForTests(repositories);
  setPaymentGatewayForTests(checkoutGateway);
  for (const [role, email] of [
    ["alumno", studentEmail],
    ["profesor", teacherEmail],
    ["profesor", otherTeacherEmail],
    ["admin", adminEmail],
  ] as const) {
    await repositories.users.create({
      name: `Test ${role}`,
      email,
      role,
      initials: "TT",
      passwordHash: await hashPassword(role === "alumno" ? studentDni : password),
    });
  }
  const course = await repositories.courses.create({
    title: "Test Course",
    description: "An isolated course for API integration tests.",
    priceCents: 100_000,
    duration: "On-Demand",
    level: "Inicial",
    professor: "Test profesor",
    professorEmail: teacherEmail,
    status: "published",
    img: "https://example.test/course.jpg",
  });
  courseId = course.legacyId;
  await repositories.courses.saveModules(courseId, [
    { id: 1, title: "First module", position: 1, lessons: [
      { id: "1.1", title: "First lesson", type: "doc", position: 1, content: [] },
    ] },
    { id: 2, title: "Second module", position: 2, lessons: [
      { id: "2.1", title: "Second lesson", type: "doc", position: 1, content: [] },
    ] },
  ], 0);
  const enrollment = await repositories.enrollments.create({
    studentEmail,
    studentName: "Test alumno",
    courseId,
    status: "Activo",
  });
  enrollmentId = enrollment.id;
  server = await startTestServer();
});

after(async () => {
  setPaymentGatewayForTests(null);
  await server?.close();
});

test("health and request IDs work without a live database in isolated tests", async () => {
  const response = await fetch(`${server.baseUrl}/health/ready`);
  assert.equal(response.status, 200);
  assert.ok(response.headers.get("x-request-id"));
  assert.deepEqual(await response.json(), { data: { ready: true } });
  const live = await api<{ data: Record<string, unknown> }>(server.baseUrl, "/health", {
    headers: { "x-request-id": "unsafe request id" },
  });
  assert.equal(live.status, 200);
  assert.deepEqual(live.body.data, { status: "ok" });
  assert.notEqual(live.headers.get("x-request-id"), "unsafe request id");
});

test("invalid identifiers and validation errors do not expose internals", async () => {
  const token = await login("profesor", teacherEmail);
  for (const invalid of ["0", "0x10", "1.5", "9007199254740992"]) {
    const result = await api<{ error: { code: string; details?: unknown } }>(
      server.baseUrl, `/api/teacher/courses/${invalid}`, { token },
    );
    assert.equal(result.status, 400);
    assert.equal(result.body.error.details, undefined);
  }
  const invalidUrl = await api<{ error: { details?: unknown } }>(
    server.baseUrl, "/api/teacher/youtube-preview?url=bad", { token },
  );
  assert.equal(invalidUrl.status, 400);
  assert.equal(invalidUrl.body.error.details, undefined);
  const invalidToken = await api(server.baseUrl, "/api/auth/session", { token: `${token}.extra` });
  assert.equal(invalidToken.status, 401);
});

test("login uses the stored role without requiring or trusting a client role", async () => {
  const missing = await api(server.baseUrl, "/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: adminEmail }),
  });
  assert.equal(missing.status, 400);
  const wrong = await api(server.baseUrl, "/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: adminEmail, password: "wrong" }),
  });
  assert.equal(wrong.status, 401);
  const unified = await api<{ data: { token: string; user: { role: string } } }>(server.baseUrl, "/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: adminEmail, password }),
  });
  assert.equal(unified.status, 200);
  assert.equal(unified.body.data.user.role, "admin");
  assert.ok(unified.body.data.token);
  for (const [role, email, candidate] of [
    ["alumno", studentEmail, studentDni],
    ["profesor", teacherEmail, password],
    ["admin", adminEmail, password],
  ] as const) {
    const result = await loginService({ email, password: candidate });
    assert.equal(result.user.role, role);
  }
  const legacy = await api<{ data: { user: { role: string } } }>(server.baseUrl, "/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ role: "admin", email: studentEmail, password: studentDni }),
  });
  assert.equal(legacy.status, 200);
  assert.equal(legacy.body.data.user.role, "alumno");
  assert.equal(loginSchema.safeParse({
    email: adminEmail, password: "x".repeat(129),
  }).success, false);
  const token = await login("admin", adminEmail);
  const session = await api(server.baseUrl, "/api/auth/session", { token });
  assert.equal(session.status, 200);
  assert.equal(session.headers.get("cache-control"), "no-store");
  for (const email of ["missing@example.test", studentEmail]) {
    await assert.rejects(
      loginService({ email, password }),
      (error: unknown) => {
        const candidate = error as { status?: number; message?: string };
        return candidate.status === 401 && candidate.message === "Correo o contraseña incorrectos.";
      },
    );
  }
});

test("published courses expose metadata while lesson content remains private", async () => {
  const list = await api<{ data: { slug: string; professorId?: string }[] }>(server.baseUrl, "/api/courses");
  assert.equal(list.status, 200);
  assert.equal(list.body.data.length, 1);
  assert.equal(list.body.data[0]?.professorId, undefined);
  const detail = await api<{ data: { modules: { lessons: { content?: unknown }[] }[] } }>(
    server.baseUrl, `/api/courses/${list.body.data[0]?.slug}`,
  );
  assert.equal(detail.status, 200);
  assert.ok(detail.body.data.modules.every((module) => module.lessons.every((lesson) => !lesson.content)));
  assert.equal(JSON.stringify(detail.body).includes(teacherEmail), false);
});

test("home content uses the injected repository and keeps the fixed brand without a document", async () => {
  const home = await api<{ data: { brand: { locationLabel: string; heroImage: string } } }>(
    server.baseUrl, "/api/content/home",
  );
  assert.equal(home.status, 200);
  assert.equal(home.body.data.brand.locationLabel, "Buenos Aires");
  assert.equal(home.body.data.brand.heroImage, BRAND_HERO_URL);
  assert.equal(JSON.stringify(home.body).includes("userId"), false);
  assert.equal(JSON.stringify(home.body).includes("_id"), false);

  const withoutHome = createMockRepositories();
  setRepositoriesForTests(withoutHome);
  try {
    const empty = await api<{ data: { brand: { heroImage: string }; team: unknown[] } }>(server.baseUrl, "/api/content/home");
    assert.equal(empty.status, 200);
    assert.equal(empty.body.data.brand.heroImage, BRAND_HERO_URL);
    assert.deepEqual(empty.body.data.team, []);
  } finally {
    setRepositoriesForTests(repositories);
  }
});

test("public capabilities expose only sales state and default to safe opt-out", async () => {
  const previousSales = process.env.ROZENBLUM_ON_DEMAND_SALES;
  const previousCreation = process.env.ROZENBLUM_ON_DEMAND_COURSE_CREATION;
  const previousLegacy = process.env.ROZENBLUM_ACCESS_PERIODS_EXPERIMENT;
  try {
    process.env.ROZENBLUM_ON_DEMAND_SALES = "false";
    process.env.ROZENBLUM_ON_DEMAND_COURSE_CREATION = "false";
    process.env.ROZENBLUM_ACCESS_PERIODS_EXPERIMENT = "1";
    const off = await api<{ data: Record<string, unknown> }>(server.baseUrl, "/api/capabilities");
    assert.deepEqual(off.body.data, { onDemandSales: false });
    process.env.ROZENBLUM_ON_DEMAND_SALES = "true";
    const on = await api<{ data: Record<string, unknown> }>(server.baseUrl, "/api/capabilities");
    assert.deepEqual(on.body.data, { onDemandSales: true });
  } finally {
    if (previousSales === undefined) delete process.env.ROZENBLUM_ON_DEMAND_SALES;
    else process.env.ROZENBLUM_ON_DEMAND_SALES = previousSales;
    if (previousCreation === undefined) delete process.env.ROZENBLUM_ON_DEMAND_COURSE_CREATION;
    else process.env.ROZENBLUM_ON_DEMAND_COURSE_CREATION = previousCreation;
    if (previousLegacy === undefined) delete process.env.ROZENBLUM_ACCESS_PERIODS_EXPERIMENT;
    else process.env.ROZENBLUM_ACCESS_PERIODS_EXPERIMENT = previousLegacy;
  }
});

test("legacy home migration preserves existing team photos and practice/case content without reseeding", async () => {
  const previous = await repositories.home.get();
  const legacy = {
    key: "home" as const,
    brand: { locationLabel: "Localización conservada", foundedYear: "2004", heroImage: BRAND_HERO_URL, metrics: [], aboutParagraphs: ["Texto existente"], footerTagline: "" },
    team: [{ name: "Profesional existente", role: "Socia", img: "https://example.test/existing-portrait.jpg" }],
    practiceAreas: [{ title: "Derecho existente", desc: "Descripción existente.", icon: "family" as const, casos: [{ q: "Pregunta existente?", a: "Respuesta existente." }] }],
  } as unknown as NonNullable<typeof previous>;
  try {
    await repositories.home.save(legacy);
    const migrated = await getManageableHome(repositories);
    assert.equal(migrated.brand.locationLabel, "Localización conservada");
    assert.equal(migrated.brand.aboutParagraphs[0], "Texto existente");
    assert.equal(migrated.team[0]?.name, "Profesional existente");
    assert.equal(migrated.team[0]?.img, "https://example.test/existing-portrait.jpg");
    assert.equal(migrated.team[0]?.role, "Socia");
    assert.ok(migrated.team[0]?.id);
    assert.equal(migrated.practiceAreas[0]?.title, "Derecho existente");
    assert.equal(migrated.practiceAreas[0]?.casos[0]?.q, "Pregunta existente?");
    const saved = await repositories.home.get();
    assert.equal(saved?.team[0]?.id, migrated.team[0]?.id);
    assert.equal(saved?.practiceAreas[0]?.casos[0]?.id, migrated.practiceAreas[0]?.casos[0]?.id);
    await repositories.home.saveTeam([{ ...migrated.team[0]!, role: "Cargo editado desde administración" }]);
    assert.equal((await getManageableHome(repositories)).team[0]?.role, "Cargo editado desde administración");
  } finally {
    if (previous) await repositories.home.save(previous);
  }
});

test("admin manages team members and public home exposes only visible ordered entries", async () => {
  const adminToken = await login("admin", adminEmail);
  const teacherToken = await login("profesor", teacherEmail);
  const unauthorized = await api(server.baseUrl, "/api/admin/team-members", {
    method: "POST", body: JSON.stringify({ name: "Integrante de prueba", title: "Dra.", role: "Socia", specialty: "Civil", order: 2, visible: true }),
  });
  assert.equal(unauthorized.status, 401);
  const forbiddenResponse = await api(server.baseUrl, "/api/admin/team-members", {
    method: "POST", token: teacherToken,
    body: JSON.stringify({ name: "Integrante de prueba", title: "Dra.", role: "Socia", specialty: "Civil", order: 2, visible: true }),
  });
  assert.equal(forbiddenResponse.status, 403);

  const created = await api<{ data: { id: string } }>(server.baseUrl, "/api/admin/team-members", {
    method: "POST", token: adminToken,
    body: JSON.stringify({ name: "Integrante de prueba", title: "Dra.", role: "Socia", specialty: "Civil", img: "https://res.cloudinary.com/test-cloud/image/upload/v1/Rozenblum/professors/team-test.jpg", order: 3, visible: true }),
  });
  assert.equal(created.status, 201);
  const id = created.body.data.id;
  const duplicate = await api(server.baseUrl, "/api/admin/team-members", {
    method: "POST", token: adminToken,
    body: JSON.stringify({ name: "Integrante de prueba", title: "Dra.", role: "Socia", specialty: "Civil", order: 4, visible: true }),
  });
  assert.equal(duplicate.status, 409);
  const update = await api(server.baseUrl, `/api/admin/team-members/${id}`, {
    method: "PATCH", token: adminToken,
    body: JSON.stringify({ name: "Integrante Editado", title: "Abg.", role: "Directora", specialty: "Laboral", order: 0, visible: true }),
  });
  assert.equal(update.status, 200);
  const visibleHome = await api<{ data: { team: { id: string; name: string }[] } }>(server.baseUrl, "/api/content/home");
  assert.ok(visibleHome.body.data.team.some((member) => member.id === id && member.name === "Integrante Editado"));
  const hide = await api(server.baseUrl, `/api/admin/team-members/${id}`, {
    method: "PATCH", token: adminToken,
    body: JSON.stringify({ name: "Integrante Editado", title: "Abg.", role: "Directora", specialty: "Laboral", order: 0, visible: false }),
  });
  assert.equal(hide.status, 200);
  const hiddenHome = await api<{ data: { team: { id: string }[] } }>(server.baseUrl, "/api/content/home");
  assert.equal(hiddenHome.body.data.team.some((member) => member.id === id), false);
  const adminList = await api<{ data: { id: string; visible: boolean }[] }>(server.baseUrl, "/api/admin/team-members", { token: adminToken });
  assert.ok(adminList.body.data.some((member) => member.id === id && !member.visible));
  const deleted = await api(server.baseUrl, `/api/admin/team-members/${id}`, { method: "DELETE", token: adminToken });
  assert.equal(deleted.status, 204);
  const afterDelete = await api<{ data: { team: { id: string }[] } }>(server.baseUrl, "/api/content/home");
  assert.equal(afterDelete.body.data.team.some((member) => member.id === id), false);
});

test("admin persists practice areas and CRUD/reordering of their common cases", async () => {
  const adminToken = await login("admin", adminEmail);
  const created = await api<{ data: { id: string; casos: { id: string }[] } }>(server.baseUrl, "/api/admin/practice-areas", {
    method: "POST", token: adminToken,
    body: JSON.stringify({ title: "Área aislada", desc: "Descripción editable de prueba.", icon: "shield", order: 5, visible: true, casos: [
      { id: "case-test-1", q: "Pregunta de prueba uno", a: "Explicación de prueba uno.", order: 0 },
      { id: "case-test-2", q: "Pregunta de prueba dos", a: "Explicación de prueba dos.", order: 1 },
      { id: "case-test-3", q: "Pregunta de prueba tres", a: "Explicación de prueba tres.", order: 2 },
    ] }),
  });
  assert.equal(created.status, 201);
  const id = created.body.data.id;
  const update = await api(server.baseUrl, `/api/admin/practice-areas/${id}`, {
    method: "PATCH", token: adminToken,
    body: JSON.stringify({ title: "Área aislada editada", desc: "Descripción revisada de prueba.", icon: "building", order: 0, visible: true, casos: [
      { id: "case-test-3", q: "Pregunta de prueba tres editada", a: "Explicación de prueba tres.", order: 0 },
      { id: "case-test-1", q: "Pregunta de prueba uno", a: "Explicación de prueba uno.", order: 1 },
    ] }),
  });
  assert.equal(update.status, 200);
  const adminAreas = await api<{ data: { id: string; order: number }[] }>(server.baseUrl, "/api/admin/practice-areas", { token: adminToken });
  const orderedIds = adminAreas.body.data.filter((area) => area.order === 0).map((area) => area.id);
  assert.ok(orderedIds.indexOf(id) < orderedIds.indexOf("area_test"));
  const hideArea = await api(server.baseUrl, `/api/admin/practice-areas/${id}`, {
    method: "PATCH", token: adminToken,
    body: JSON.stringify({ title: "Área aislada editada", desc: "Descripción revisada de prueba.", icon: "building", order: 0, visible: false, casos: [
      { id: "case-test-3", q: "Pregunta de prueba tres editada", a: "Explicación de prueba tres.", order: 0 },
      { id: "case-test-1", q: "Pregunta de prueba uno", a: "Explicación de prueba uno.", order: 1 },
    ] }),
  });
  assert.equal(hideArea.status, 200);
  const hiddenAreaHome = await api<{ data: { practiceAreas: { id: string }[] } }>(server.baseUrl, "/api/content/home");
  assert.equal(hiddenAreaHome.body.data.practiceAreas.some((area) => area.id === id), false);
  assert.ok((await api<{ data: { id: string; visible: boolean }[] }>(server.baseUrl, "/api/admin/practice-areas", { token: adminToken })).body.data.some((area) => area.id === id && !area.visible));
  const showArea = await api(server.baseUrl, `/api/admin/practice-areas/${id}`, {
    method: "PATCH", token: adminToken,
    body: JSON.stringify({ title: "Área aislada editada", desc: "Descripción revisada de prueba.", icon: "building", order: 0, visible: true, casos: [
      { id: "case-test-3", q: "Pregunta de prueba tres editada", a: "Explicación de prueba tres.", order: 0 },
      { id: "case-test-1", q: "Pregunta de prueba uno", a: "Explicación de prueba uno.", order: 1 },
    ] }),
  });
  assert.equal(showArea.status, 200);
  const publicHome = await api<{ data: { practiceAreas: { id: string; title: string; icon: string; casos: { id: string; q: string; order: number }[] }[] } }>(server.baseUrl, "/api/content/home");
  const publicArea = publicHome.body.data.practiceAreas.find((area) => area.id === id);
  assert.equal(publicArea?.title, "Área aislada editada");
  assert.equal(publicArea?.icon, "building");
  assert.deepEqual(publicArea?.casos.map(({ id: caseId }) => caseId), ["case-test-3", "case-test-1"]);
  assert.deepEqual(publicArea?.casos.map(({ order }) => order), [0, 1]);
  const invalidIcon = await api(server.baseUrl, `/api/admin/practice-areas/${id}`, {
    method: "PATCH", token: adminToken,
    body: JSON.stringify({ title: "Área aislada editada", desc: "Descripción revisada de prueba.", icon: "<script>", order: 0, visible: true, casos: [] }),
  });
  assert.equal(invalidIcon.status, 400);
  const remove = await api(server.baseUrl, `/api/admin/practice-areas/${id}`, { method: "DELETE", token: adminToken });
  assert.equal(remove.status, 204);
  const afterDelete = await api<{ data: { practiceAreas: { id: string }[] } }>(server.baseUrl, "/api/content/home");
  assert.equal(afterDelete.body.data.practiceAreas.some((area) => area.id === id), false);
});

test("latest course endpoint ignores drafts and exposes only public information", async () => {
  const newer = await repositories.courses.create({
    title: "Newest published course", description: "A public course.", priceCents: 75000,
    duration: "Online", level: "Inicial", professor: "Test profesor",
    professorEmail: teacherEmail, status: "published", img: "https://example.test/new.jpg",
  });
  const draft = await repositories.courses.create({
    title: "Newest draft", description: "An unpublished course.", priceCents: 75000,
    duration: "Online", level: "Inicial", professor: "Test profesor",
    professorEmail: teacherEmail, status: "draft", img: "https://example.test/draft.jpg",
  });
  try {
    const response = await api<{ data: { course: { slug: string }; modules: { lessons: { content?: unknown; document?: unknown }[] }[] } }>(server.baseUrl, "/api/courses/latest");
    assert.equal(response.status, 200);
    assert.equal(response.body.data.course.slug, newer.slug);
    assert.ok(response.body.data.modules.every((module) => module.lessons.every((lesson) => !lesson.content && !lesson.document)));
  } finally {
    await repositories.courses.delete(draft.legacyId, draft.revision ?? 0);
    await repositories.courses.delete(newer.legacyId, newer.revision ?? 0);
  }
});

test("image gallery requires authentication and restricts folder and file types", async () => {
  assert.equal(mediaFolder("courses"), "Rozenblum/courses");
  assert.equal(isManagedImageUrl("https://res.cloudinary.com/test-cloud/image/upload/v1/Rozenblum/courses/cover.jpg", "courses"), true);
  assert.equal(isManagedImageUrl("https://res.cloudinary.com/other/image/upload/v1/Rozenblum/courses/cover.jpg", "courses"), false);
  assert.equal(isManagedImageUrl("https://res.cloudinary.com/test-cloud/image/upload/v1/Rozenblum/brand/logo.jpg", "courses"), false);
  assert.equal(detectImageFormat(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])), "png");
  assert.equal(detectImageFormat(Buffer.from("<svg onload=alert(1)>")), null);
  assert.equal((await api(server.baseUrl, "/api/media/courses")).status, 401);
  const teacherToken = await login("profesor", teacherEmail);
  const adminToken = await login("admin", adminEmail);
  assert.equal((await api(server.baseUrl, "/api/media/brand", { token: teacherToken })).status, 400);
  const invalid = await fetch(`${server.baseUrl}/api/media/courses`, {
    method: "POST",
    headers: { "content-type": "image/png", authorization: `Bearer ${teacherToken}` },
    body: Buffer.from("not-a-png"),
  });
  assert.equal(invalid.status, 400);

  const asset = {
    asset_id: "test-asset",
    public_id: "Rozenblum/courses/test-asset",
    secure_url: "https://res.cloudinary.com/test-cloud/image/upload/v1/Rozenblum/courses/test-asset.png",
    asset_folder: "Rozenblum/courses",
    resource_type: "image",
    width: 1,
    height: 1,
    bytes: 8,
    format: "png",
    created_at: new Date().toISOString(),
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith("https://api.cloudinary.com/v1_1/test-cloud/image/upload")) {
      const body = init?.body as FormData;
      const folder = String(body.get("asset_folder"));
      assert.ok(["Rozenblum/courses", "Rozenblum/professors"].includes(folder));
      assert.equal(body.get("use_asset_folder_as_public_id_prefix"), "true");
      const folderAsset = { ...asset, public_id: `${folder}/test-asset`, secure_url: asset.secure_url.replace("Rozenblum/courses", folder), asset_folder: folder };
      return new Response(JSON.stringify(folderAsset), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.startsWith("https://api.cloudinary.com/v1_1/test-cloud/resources/by_asset_folder")) {
      const folder = new URL(url).searchParams.get("asset_folder");
      assert.ok(["Rozenblum/courses", "Rozenblum/professors"].includes(folder ?? ""));
      const folderAsset = { ...asset, public_id: `${folder}/test-asset`, secure_url: asset.secure_url.replace("Rozenblum/courses", folder!), asset_folder: folder! };
      return new Response(JSON.stringify({ resources: [folderAsset] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return originalFetch(input, init);
  };
  try {
    const uploaded = await fetch(`${server.baseUrl}/api/media/courses`, {
      method: "POST",
      headers: { "content-type": "image/png", authorization: `Bearer ${teacherToken}` },
      body: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    });
    assert.equal(uploaded.status, 201);
    const uploadedBody = await uploaded.json() as { data: { url: string } };
    assert.equal(uploadedBody.data.url, asset.secure_url);
    const gallery = await api<{ data: { images: { url: string }[] } }>(
      server.baseUrl, "/api/media/courses", { token: teacherToken },
    );
    assert.equal(gallery.status, 200);
    assert.deepEqual(gallery.body.data.images.map((image) => image.url), [asset.secure_url]);
    assert.equal((await api(server.baseUrl, "/api/media/professors", { token: teacherToken })).status, 403);
    const uploadedPortrait = await fetch(`${server.baseUrl}/api/media/professors`, {
      method: "POST",
      headers: { "content-type": "image/png", authorization: `Bearer ${adminToken}` },
      body: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    });
    assert.equal(uploadedPortrait.status, 201);
    const portrait = await uploadedPortrait.json() as { data: { url: string } };
    assert.match(portrait.data.url, /Rozenblum\/professors\//);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("student progress unlocks modules and teacher edits stay role guarded", async () => {
  const studentToken = await login("alumno", studentEmail);
  const teacherToken = await login("profesor", teacherEmail);
  const locked = await api(server.baseUrl, `/api/student/enrollments/${enrollmentId}/progress`, {
    method: "PATCH", token: studentToken, body: JSON.stringify({ lessonId: "2.1", completed: true }),
  });
  assert.equal(locked.status, 403);
  const first = await api<{ data: { progress: number } }>(server.baseUrl, `/api/student/enrollments/${enrollmentId}/progress`, {
    method: "PATCH", token: studentToken, body: JSON.stringify({ lessonId: "1.1", completed: true }),
  });
  assert.equal(first.status, 200);
  assert.equal(first.body.data.progress, 50);
  const second = await api<{ data: { progress: number } }>(server.baseUrl, `/api/student/enrollments/${enrollmentId}/progress`, {
    method: "PATCH", token: studentToken, body: JSON.stringify({ lessonId: "2.1", completed: true }),
  });
  assert.equal(second.body.data.progress, 100);
  const teacher = await api(server.baseUrl, `/api/teacher/courses/${courseId}`, { token: teacherToken });
  assert.equal(teacher.status, 200);
  const forbidden = await api(server.baseUrl, `/api/teacher/courses/${courseId}`, { token: studentToken });
  assert.equal(forbidden.status, 403);
});

test("assigned teachers can update only managed course covers using gallery URLs", async () => {
  const teacherToken = await login("profesor", teacherEmail);
  const otherTeacherToken = await login("profesor", otherTeacherEmail);
  const image = "https://res.cloudinary.com/test-cloud/image/upload/v1/Rozenblum/courses/teacher-cover.jpg";
  const path = `/api/teacher/courses/${courseId}`;
  const updated = await api<{ data: { img: string; slug: string } }>(server.baseUrl, path, {
    method: "PATCH", token: teacherToken, body: JSON.stringify({ img: image }),
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.data.img, image);

  const visible = await api<{ data: { id: number; img: string; slug: string }[] }>(server.baseUrl, "/api/courses");
  assert.equal(visible.body.data.find((item) => item.id === courseId)?.img, image);
  const detail = await api<{ data: { course: { img: string } } }>(server.baseUrl, `/api/courses/${updated.body.data.slug}`);
  assert.equal(detail.body.data.course.img, image);

  const foreign = await api(server.baseUrl, path, {
    method: "PATCH", token: otherTeacherToken, body: JSON.stringify({ img: image }),
  });
  assert.equal(foreign.status, 403);
  const arbitrary = await api(server.baseUrl, path, {
    method: "PATCH", token: teacherToken, body: JSON.stringify({ img: "https://example.test/cover.jpg" }),
  });
  assert.equal(arbitrary.status, 400);
  const unchanged = await api<{ data: { course: { img: string } } }>(server.baseUrl, path, { token: teacherToken });
  assert.equal(unchanged.body.data.course.img, image);
});

test("expired, revoked and missing enrollments cannot reach classroom content", async () => {
  const studentToken = await login("alumno", studentEmail);
  const teacherToken = await login("profesor", teacherEmail);
  const course = await repositories.courses.create({
    title: "Blocked Classroom Course", description: "Enrollment access boundary test.",
    priceCents: 10_000, duration: "Online", level: "Inicial",
    professor: "Test profesor", professorEmail: teacherEmail, status: "published",
    img: "https://example.test/blocked.jpg", accessDays: 30,
  });
  await repositories.courses.saveModules(course.legacyId, [
    { id: 1, title: "Only module", position: 1, lessons: [
      { id: "1.1", title: "Private lesson", type: "doc", position: 1,
        content: [{ id: "secret", type: "paragraph", content: "Contenido privado" }] },
    ] },
  ], 0);

  const past = new Date(Date.now() - 60_000).toISOString();
  const expired = await repositories.enrollments.create({
    studentEmail, studentName: "Test alumno", courseId: course.legacyId,
    status: "Activo", expiresAt: past,
  });
  const view = () => api<{ data: {
    status: string; expiresAt?: string;
    modules: { lessons: { content?: unknown[]; document?: unknown }[] }[];
  } }>(server.baseUrl, `/api/student/enrollments/${expired.id}`, { token: studentToken });

  const expiredView = await view();
  assert.equal(expiredView.status, 200);
  assert.equal(expiredView.body.data.status, "Revocado");
  assert.equal(expiredView.body.data.expiresAt, past);
  assert.ok(expiredView.body.data.modules.every((mod) =>
    mod.lessons.every((lesson) => lesson.content?.length === 0 && !lesson.document)));
  const expiredProgress = await api(server.baseUrl, `/api/student/enrollments/${expired.id}/progress`, {
    method: "PATCH", token: studentToken, body: JSON.stringify({ lessonId: "1.1", completed: true }),
  });
  assert.equal(expiredProgress.status, 403);
  assert.equal((await api(server.baseUrl, `/api/student/enrollments/${expired.id}/messages`, {
    token: studentToken,
  })).status, 403);

  // Lifting the expiry restores access; the course content is released again.
  await repositories.enrollments.setExpiresAt(expired.id, undefined);
  const restored = await view();
  assert.equal(restored.body.data.status, "Activo");
  assert.equal(restored.body.data.modules[0]?.lessons[0]?.content?.length, 1);

  const revokedCourse = await repositories.courses.create({
    title: "Revoked Classroom Course", description: "Revoked enrollment test.",
    priceCents: 10_000, duration: "Online", level: "Inicial",
    professor: "Test profesor", professorEmail: teacherEmail, status: "published",
    img: "https://example.test/revoked.jpg",
  });
  const revoked = await repositories.enrollments.create({
    studentEmail, studentName: "Test alumno", courseId: revokedCourse.legacyId, status: "Revocado",
  });
  assert.equal((await api(server.baseUrl, `/api/student/enrollments/${revoked.id}/progress`, {
    method: "PATCH", token: studentToken, body: JSON.stringify({ lessonId: "1.1", completed: true }),
  })).status, 403);

  const unassigned = await repositories.courses.create({
    title: "Unassigned Classroom Course", description: "No enrollment for this student.",
    priceCents: 10_000, duration: "Online", level: "Inicial",
    professor: "Test profesor", professorEmail: teacherEmail, status: "published",
    img: "https://example.test/unassigned.jpg",
  });
  assert.equal((await api(server.baseUrl,
    `/api/student/enrollments/${unassigned.legacyId}`, { token: studentToken })).status, 403);

  const foreign = await repositories.courses.create({
    title: "Foreign Teacher Course", description: "Managed by another professor.",
    priceCents: 10_000, duration: "Online", level: "Inicial",
    professor: "Other Professor", professorEmail: "other-professor@example.test", status: "published",
    img: "https://example.test/foreign.jpg",
  });
  assert.equal((await api(server.baseUrl,
    `/api/teacher/courses/${foreign.legacyId}`, { token: teacherToken })).status, 403);
});

test("progress writes are idempotent and reject lessons from another course", async () => {
  const studentToken = await login("alumno", studentEmail);
  const course = await repositories.courses.create({
    title: "Idempotent Progress Course", description: "Repeated progress writes test.",
    priceCents: 10_000, duration: "Online", level: "Inicial",
    professor: "Test profesor", professorEmail: teacherEmail, status: "published",
    img: "https://example.test/idempotent.jpg",
  });
  await repositories.courses.saveModules(course.legacyId, [
    { id: 1, title: "First", position: 1, lessons: [
      { id: "1.1", title: "First lesson", type: "doc", position: 1, content: [] },
    ] },
    { id: 2, title: "Second", position: 2, lessons: [
      { id: "2.1", title: "Second lesson", type: "doc", position: 1, content: [] },
    ] },
  ], 0);
  const enrollment = await repositories.enrollments.create({
    studentEmail, studentName: "Test alumno", courseId: course.legacyId, status: "Activo",
  });
  const path = `/api/student/enrollments/${enrollment.id}/progress`;
  const mark = (lessonId: string, completed: boolean) => api<{ data: { progress: number } }>(
    server.baseUrl, path, {
      method: "PATCH", token: studentToken,
      body: JSON.stringify({ lessonId, completed }),
    },
  );

  assert.equal((await mark("1.1", true)).body.data.progress, 50);
  assert.equal((await mark("1.1", true)).body.data.progress, 50);
  const concurrent = await Promise.all([mark("1.1", true), mark("1.1", true)]);
  assert.deepEqual(concurrent.map((response) => response.status), [200, 200]);
  assert.deepEqual(
    (await repositories.enrollments.findById(enrollment.id))?.completedLessonIds,
    ["1.1"],
  );

  assert.equal((await mark("9.9", true)).status, 400);
  const unmarked = await mark("1.1", false);
  assert.equal(unmarked.status, 200);
  assert.equal(unmarked.body.data.progress, 0);
  assert.deepEqual(
    (await repositories.enrollments.findById(enrollment.id))?.completedLessonIds,
    [],
  );
});

test("curriculum edits recalculate progress without corrupting completed history", async () => {
  const teacherToken = await login("profesor", teacherEmail);
  const studentToken = await login("alumno", studentEmail);
  const course = await repositories.courses.create({
    title: "Curriculum Progress Course", description: "Reorder, add and delete lessons test.",
    priceCents: 10_000, duration: "Online", level: "Inicial",
    professor: "Test profesor", professorEmail: teacherEmail, status: "draft",
    img: "https://example.test/curriculum.jpg",
  });
  await repositories.courses.saveModules(course.legacyId, [
    { id: 1, title: "First", position: 1, lessons: [
      { id: "1.1", title: "A", type: "doc", position: 1, content: [] },
      { id: "1.2", title: "B", type: "doc", position: 2, content: [] },
    ] },
    { id: 2, title: "Second", position: 2, lessons: [
      { id: "2.1", title: "C", type: "doc", position: 1, content: [] },
    ] },
  ], 0);
  const enrollment = await repositories.enrollments.create({
    studentEmail, studentName: "Test alumno", courseId: course.legacyId,
    status: "Activo", completedLessonIds: ["1.1"],
  });
  const view = () => api<{ data: {
    progress: number;
    modules: { id: number; status: string; lessons: { id: string; done: boolean }[] }[];
  } }>(server.baseUrl, `/api/student/enrollments/${enrollment.id}`, { token: studentToken });

  let data = (await view()).body.data;
  assert.equal(data.progress, 33);
  assert.equal(data.modules[0]?.status, "in_progress");
  assert.equal(data.modules[1]?.status, "locked");

  const reordered = await api(server.baseUrl,
    `/api/teacher/courses/${course.legacyId}/modules/1/lessons/reorder`, {
      method: "PUT", token: teacherToken, body: JSON.stringify({ ids: ["1.2", "1.1"] }),
    });
  assert.equal(reordered.status, 200);
  data = (await view()).body.data;
  assert.deepEqual(data.modules[0]?.lessons.map((lesson) => lesson.id), ["1.2", "1.1"]);
  assert.equal(data.modules[0]?.lessons.find((lesson) => lesson.id === "1.1")?.done, true);
  assert.equal(data.progress, 33);

  const added = await api(server.baseUrl,
    `/api/teacher/courses/${course.legacyId}/modules/1/lessons`, {
      method: "POST", token: teacherToken,
      body: JSON.stringify({ title: "Nueva lección", type: "doc" }),
    });
  assert.equal(added.status, 201);
  data = (await view()).body.data;
  assert.equal(data.progress, 25);
  assert.equal(data.modules[0]?.status, "in_progress");
  assert.equal(data.modules[1]?.status, "locked");

  // A lesson deleted before the enrollment existed stays in the stored history
  // but no longer counts toward progress.
  const deletedCourse = await repositories.courses.create({
    title: "Deleted Lesson Course", description: "Historical completed id test.",
    priceCents: 10_000, duration: "Online", level: "Inicial",
    professor: "Test profesor", professorEmail: teacherEmail, status: "draft",
    img: "https://example.test/deleted.jpg",
  });
  await repositories.courses.saveModules(deletedCourse.legacyId, [
    { id: 1, title: "First", position: 1, lessons: [
      { id: "1.1", title: "Removed", type: "doc", position: 1, content: [] },
      { id: "1.2", title: "Kept", type: "doc", position: 2, content: [] },
    ] },
  ], 0);
  assert.equal((await api(server.baseUrl,
    `/api/teacher/courses/${deletedCourse.legacyId}/modules/1/lessons/1.1`, {
      method: "DELETE", token: teacherToken,
    })).status, 200);
  const historical = await repositories.enrollments.create({
    studentEmail, studentName: "Test alumno", courseId: deletedCourse.legacyId,
    status: "Activo", completedLessonIds: ["1.1", "ghost"],
  });
  const historicalView = await api<{ data: { progress: number } }>(server.baseUrl,
    `/api/student/enrollments/${historical.id}`, { token: studentToken });
  assert.equal(historicalView.body.data.progress, 0);
  assert.deepEqual(
    (await repositories.enrollments.findById(historical.id))?.completedLessonIds,
    ["1.1", "ghost"],
  );
});

test("checkout and receipt keep the order pending until Mercado Pago confirms it", async () => {
  const otherCourse = await repositories.courses.create({
    title: "Second Test Course", description: "Additional isolated checkout course.",
    priceCents: 200_000, duration: "On-Demand", level: "Inicial", img: "https://example.test/second.jpg",
    professor: "Test profesor", professorEmail: teacherEmail, status: "published",
  });
  const checkout = await api<{ data: { order: { id: string; externalReference: string }; enrollment: { id: string } } }>(
    server.baseUrl, "/api/checkout", { method: "POST", body: JSON.stringify({
      courseSlug: otherCourse.slug, nombre: "Test alumno", email: studentEmail, dni: studentDni,
    }) },
  );
  assert.equal(checkout.status, 201);
  const receipt = await api(server.baseUrl, `/api/orders/${checkout.body.data.order.externalReference}?email=${studentEmail}`);
  assert.equal(receipt.status, 200);
  const adminToken = await login("admin", adminEmail);
  const manualApproval = await api(server.baseUrl, `/api/admin/orders/${checkout.body.data.order.id}`, {
    method: "PATCH", token: adminToken, body: JSON.stringify({ estado: "Pagado", motivo: "Pago manual verificado" }),
  });
  assert.equal(manualApproval.status, 400);
  const enrollment = await repositories.enrollments.findById(checkout.body.data.enrollment.id);
  assert.equal(enrollment?.status, "Pendiente");
  const events = await api<{ data: { actorId?: string; reason: string; previousStatus: string; nextStatus: string }[] }>(
    server.baseUrl, `/api/admin/orders/${checkout.body.data.order.id}/events`, { token: adminToken },
  );
  assert.equal(events.status, 200);
  assert.equal(events.body.data.length, 0);
  assert.equal((await api(server.baseUrl, `/api/admin/orders/${checkout.body.data.order.id}`, {
    method: "PATCH", token: adminToken,
    body: JSON.stringify({ estado: "Reembolsado" }),
  })).status, 400);
  assert.equal((await api(server.baseUrl, `/api/admin/orders/${checkout.body.data.order.id}`, {
    method: "PATCH", token: adminToken,
    body: JSON.stringify({ estado: "Pendiente", motivo: "Intento de reversión inválida" }),
  })).status, 400);
});

test("checkout refuses an unavailable provider without creating a manual order", async () => {
  const course = (await repositories.courses.listPublished())[0];
  assert.ok(course);
  const before = (await repositories.orders.list()).length;
  setPaymentGatewayForTests(null);
  try {
    const response = await api(server.baseUrl, "/api/checkout", {
      method: "POST", body: JSON.stringify({
        courseSlug: course.slug, nombre: "Provider Unavailable", email: "unavailable@example.test", dni: "30123456",
      }),
    });
    assert.equal(response.status, 503);
    assert.equal((await repositories.orders.list()).length, before);
  } finally {
    setPaymentGatewayForTests(checkoutGateway);
  }
});

test("admin can create professors but never students", async () => {
  const token = await login("admin", adminEmail);
  const missing = await api(server.baseUrl, "/api/admin/users", { method: "POST", token, body: JSON.stringify({
    role: "profesor", name: "Another Professor", email: "another-professor@example.test",
  }) });
  assert.equal(missing.status, 400);
  const created = await api(server.baseUrl, "/api/admin/users", { method: "POST", token, body: JSON.stringify({
    role: "profesor", name: "Another Professor", email: "another-professor@example.test", password,
  }) });
  assert.equal(created.status, 201);
  const studentByHand = await api(server.baseUrl, "/api/admin/users", { method: "POST", token, body: JSON.stringify({
    role: "alumno", name: "Manual Student", email: "manual-student@example.test", password,
  }) });
  assert.equal(studentByHand.status, 400);
  const student = await repositories.users.findByEmail(studentEmail);
  assert.ok(student);
  const emailChange = await api(server.baseUrl, `/api/admin/users/${student.id}`, {
    method: "PATCH", token, body: JSON.stringify({ email: "renamed@example.test" }),
  });
  assert.equal(emailChange.status, 400);
});

test("failed administrative audit does not leave an account without its record", async () => {
  const token = await login("admin", adminEmail);
  const original = repositories.adminEvents.create;
  repositories.adminEvents.create = async () => { throw new Error("Injected audit failure"); };
  const email = "audit-rollback-professor@example.test";
  try {
    const response = await api(server.baseUrl, "/api/admin/users", {
      method: "POST", token,
      body: JSON.stringify({ role: "profesor", name: "Audit Rollback", email, password }),
    });
    assert.equal(response.status, 500);
    assert.equal(await repositories.users.findByEmail(email), null);
  } finally {
    repositories.adminEvents.create = original;
  }
});

test("contact form validates and stores messages", async () => {
  const response = await api(server.baseUrl, "/api/contact", { method: "POST", body: JSON.stringify({
    name: "Test Contact", email: "contact@example.test", message: "A complete test inquiry for the team.",
  }) });
  assert.equal(response.status, 201);
  assert.equal((response.body as { data: { message: string } }).data.message.includes("48 horas"), false);
  assert.equal((await repositories.contacts.list()).length, 1);
});

test("only admins can read paginated contact messages", async () => {
  const teacherToken = await login("profesor", teacherEmail);
  assert.equal((await api(server.baseUrl, "/api/admin/contacts")).status, 401);
  assert.equal((await api(server.baseUrl, "/api/admin/contacts", { token: teacherToken })).status, 403);

  const first = await repositories.contacts.create({
    id: "ctc_public_test_first", name: "First Contact", email: "first@example.test",
    message: "First test inquiry", createdAt: "2099-01-01T00:00:00.000Z",
  });
  const second = await repositories.contacts.create({
    id: "ctc_public_test_second", name: "Second Contact", email: "second@example.test",
    message: "Second test inquiry", createdAt: "2099-01-02T00:00:00.000Z",
  });
  const token = await login("admin", adminEmail);
  const newest = await api<{ data: { id: string }[] }>(
    server.baseUrl, "/api/admin/contacts?limit=1&offset=0", { token },
  );
  const next = await api<{ data: { id: string }[] }>(
    server.baseUrl, "/api/admin/contacts?limit=1&offset=1", { token },
  );
  assert.equal(newest.status, 200);
  assert.deepEqual(newest.body.data.map((item) => item.id), [second.id]);
  assert.deepEqual(next.body.data.map((item) => item.id), [first.id]);
});

test("contact pagination has a stable order when timestamps match", async () => {
  const createdAt = "2100-01-01T00:00:00.000Z";
  for (const id of ["ctc_same_a", "ctc_same_b"]) {
    await repositories.contacts.create({
      id, name: "Same Time", email: "same@example.test",
      message: "Contacts with equal timestamps", createdAt,
    });
  }
  const token = await login("admin", adminEmail);
  const first = await api<{ data: { id: string }[] }>(
    server.baseUrl, "/api/admin/contacts?limit=1&offset=0", { token },
  );
  const second = await api<{ data: { id: string }[] }>(
    server.baseUrl, "/api/admin/contacts?limit=1&offset=1", { token },
  );
  assert.deepEqual(first.body.data.map(({ id }) => id), ["ctc_same_b"]);
  assert.deepEqual(second.body.data.map(({ id }) => id), ["ctc_same_a"]);
});

test("contact requests are limited to ten per ten-minute window", async () => {
  const isolatedServer = await startTestServer();
  try {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const response = await api(isolatedServer.baseUrl, "/api/contact", {
        method: "POST", body: JSON.stringify({ name: "x" }),
      });
      assert.equal(response.status, 400);
    }
    const limited = await api(isolatedServer.baseUrl, "/api/contact", {
      method: "POST", body: JSON.stringify({ name: "x" }),
    });
    assert.equal(limited.status, 429);
  } finally {
    await isolatedServer.close();
  }
});

test("teacher can create and edit launched lesson content without deleting it", async () => {
  const token = await login("profesor", teacherEmail);
  const invalidPreview = await api(server.baseUrl, "/api/teacher/youtube-preview?url=https%3A%2F%2Fexample.test%2Fwatch%3Fv%3DjPTpya17tI0", { token });
  assert.equal(invalidPreview.status, 400);
  const added = await api<{ data: { id: number; lessons: { id: string }[] }[] }>(
    server.baseUrl, `/api/teacher/courses/${courseId}/modules`, {
      method: "POST", token, body: JSON.stringify({ title: "Editable module" }),
    },
  );
  assert.equal(added.status, 201);
  const moduleId = added.body.data.at(-1)?.id;
  assert.ok(moduleId);
  const lesson = await api<{ data: { id: number; lessons: { id: string }[] }[] }>(
    server.baseUrl, `/api/teacher/courses/${courseId}/modules/${moduleId}/lessons`, {
      method: "POST", token, body: JSON.stringify({
        title: "Editable lesson", type: "doc", content: [{ id: "block_test", type: "paragraph", content: "Test content" }],
      }),
    },
  );
  assert.equal(lesson.status, 201);
  const lessonId = lesson.body.data.find((module) => module.id === moduleId)?.lessons[0]?.id;
  assert.ok(lessonId);
  const edited = await api<{ data: { id: number; lessons: { id: string; document?: { blocks: unknown[] } }[] }[] }>(server.baseUrl, `/api/teacher/courses/${courseId}/modules/${moduleId}/lessons/${lessonId}`, {
    method: "PATCH", token, body: JSON.stringify({ title: "Updated lesson", content: [], document: {
      version: 1,
      blocks: [
        { id: "rich-1", type: "paragraph", props: {}, content: [{ type: "text", text: "Important", styles: { bold: true, textColor: "red" } }], children: [] },
        { id: "rich-2", type: "youtube", props: { videoId: "dQw4w9WgXcQ" }, children: [] },
      ],
    } }),
  });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.data.find((module) => module.id === moduleId)?.lessons[0]?.document?.blocks.length, 2);
  const reopened = await api<{ data: { modules: { id: number; lessons: { id: string; document?: { blocks: unknown[] } }[] }[] } }>(server.baseUrl, `/api/teacher/courses/${courseId}`, { token });
  assert.equal(reopened.body.data.modules.find((module) => module.id === moduleId)?.lessons[0]?.document?.blocks.length, 2);
  const stored = await repositories.courses.findById(courseId);
  const richLesson = stored?.modules.find((module) => module.id === moduleId)?.lessons.find((item) => item.id === lessonId);
  assert.equal(richLesson?.document?.blocks.length, 2);
  assert.equal((richLesson?.document?.blocks[0]?.content as { styles: { bold: boolean } }[])[0]?.styles.bold, true);
  const oversized = await api(server.baseUrl, `/api/teacher/courses/${courseId}/modules/${moduleId}/lessons`, {
    method: "POST", token, body: JSON.stringify({
      title: "Oversized lesson", type: "doc", content: [{ id: "big", type: "paragraph", content: "x".repeat(20_001) }],
    }),
  });
  assert.equal(oversized.status, 400);
  const rejected = await api(server.baseUrl, `/api/teacher/courses/${courseId}/modules/${moduleId}/lessons/${lessonId}`, {
    method: "PATCH", token, body: JSON.stringify({ document: { version: 1, blocks: [{ id: "bad", type: "file", props: { url: "javascript:alert(1)" } }] } }),
  });
  assert.equal(rejected.status, 400);
  const imageBlock = (url: string) => ({ version: 1, blocks: [{ id: "image-test", type: "image", props: { url }, children: [] }] });
  const externalImage = await api(server.baseUrl, `/api/teacher/courses/${courseId}/modules/${moduleId}/lessons/${lessonId}`, {
    method: "PATCH", token, body: JSON.stringify({ document: imageBlock("https://example.test/image.jpg") }),
  });
  assert.equal(externalImage.status, 400);
  const managedImage = await api(server.baseUrl, `/api/teacher/courses/${courseId}/modules/${moduleId}/lessons/${lessonId}`, {
    method: "PATCH", token, body: JSON.stringify({ document: imageBlock("https://res.cloudinary.com/test-cloud/image/upload/v1/Rozenblum/lessons/image.jpg") }),
  });
  assert.equal(managedImage.status, 200);
  const removed = await api(server.baseUrl, `/api/teacher/courses/${courseId}/modules/${moduleId}/lessons/${lessonId}`, {
    method: "DELETE", token,
  });
  assert.equal(removed.status, 400);
});

test("a stale lesson edit returns 409, preserves the winner, and can be retried", async () => {
  const course = await repositories.courses.create({
    title: "Concurrent Lesson Test", description: "Isolated revision conflict test",
    priceCents: 50_000, duration: "Online", level: "Inicial",
    professor: "Test profesor", professorEmail: teacherEmail,
    status: "draft", img: "https://example.test/concurrent.jpg",
  });
  const moduleId = 9901;
  const lessonId = "1.1";
  const initialModules = [{
    id: moduleId, title: "Module", position: 0,
    lessons: [{ id: lessonId, title: "Original", type: "doc" as const, position: 0, content: [] }],
  }];
  await repositories.courses.saveModules(course.legacyId, initialModules, 0);
  const originalSave = repositories.courses.saveModules.bind(repositories.courses);
  let injected = false;
  repositories.courses.saveModules = async (id, modules, revision, nextLessonNumber) => {
    if (id === course.legacyId && !injected) {
      injected = true;
      const winner = structuredClone(modules);
      winner[0]!.lessons[0]!.title = "Concurrent winner";
      assert.ok(await originalSave(id, winner, revision));
    }
    return originalSave(id, modules, revision, nextLessonNumber);
  };
  const token = await login("profesor", teacherEmail);
  const path = `/api/teacher/courses/${course.legacyId}/modules/${moduleId}/lessons/${lessonId}`;
  try {
    const stale = await api<{ error: { code: string } }>(server.baseUrl, path, {
      method: "PATCH", token, body: JSON.stringify({ title: "Stale loser" }),
    });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.error.code, "CONFLICT");
  } finally {
    repositories.courses.saveModules = originalSave;
  }
  const winner = await repositories.courses.findById(course.legacyId);
  assert.equal(winner?.modules[0]?.lessons[0]?.title, "Concurrent winner");
  const retried = await api(server.baseUrl, path, {
    method: "PATCH", token, body: JSON.stringify({ title: "Retried edit" }),
  });
  assert.equal(retried.status, 200);
  assert.equal((await repositories.courses.findById(course.legacyId))?.modules[0]?.lessons[0]?.title, "Retried edit");
  await repositories.courses.delete(course.legacyId, (await repositories.courses.findById(course.legacyId))!.revision ?? 0);
});

test("an If-Match revision guards edits and reports the current version on conflict", async () => {
  const course = await repositories.courses.create({
    title: "Revision Guard Test", description: "Optimistic concurrency guard",
    priceCents: 40_000, duration: "Online", level: "Inicial",
    professor: "Test profesor", professorEmail: teacherEmail,
    status: "draft", img: "https://example.test/revision.jpg",
  });
  const moduleId = 9701;
  await repositories.courses.saveModules(course.legacyId, [{
    id: moduleId, title: "Original module", position: 0, lessons: [],
  }], 0);
  const token = await login("profesor", teacherEmail);
  const path = `/api/teacher/courses/${course.legacyId}/modules/${moduleId}`;

  const stale = await api<{ error: { code: string; details: { currentRevision: number } } }>(
    server.baseUrl, path,
    { method: "PATCH", token, headers: { "if-match": "99" }, body: JSON.stringify({ title: "Stale" }) },
  );
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error.code, "CONFLICT");
  assert.equal(stale.body.error.details.currentRevision, 1);
  assert.equal((await repositories.courses.findById(course.legacyId))?.modules[0]?.title, "Original module");

  const accepted = await api<{ data: { title: string; position: number }[] }>(
    server.baseUrl, path,
    { method: "PATCH", token, headers: { "if-match": "1" }, body: JSON.stringify({ title: "Accepted" }) },
  );
  assert.equal(accepted.status, 200);
  assert.equal(accepted.headers.get("x-course-revision"), "2");
  assert.equal(accepted.headers.get("etag"), "\"2\"");
  assert.equal(accepted.body.data[0]?.title, "Accepted");

  const replay = await api(server.baseUrl, path, {
    method: "PATCH", token, headers: { "if-match": "1" }, body: JSON.stringify({ title: "Late" }),
  });
  assert.equal(replay.status, 409);
  await repositories.courses.delete(course.legacyId, (await repositories.courses.findById(course.legacyId))!.revision ?? 0);
});

test("retrying a creation with the same Idempotency-Key creates neither duplicates nor extra revisions", async () => {
  const course = await repositories.courses.create({
    title: "Idempotent Creation Test", description: "Creation retries",
    priceCents: 30_000, duration: "Online", level: "Inicial",
    professor: "Test profesor", professorEmail: teacherEmail,
    status: "draft", img: "https://example.test/idempotent.jpg",
  });
  const token = await login("profesor", teacherEmail);
  const base = `/api/teacher/courses/${course.legacyId}`;
  const moduleKey = "module-request-0001";
  const createModule = () => api<{ data: { id: number; title: string; requestId?: string }[] }>(
    server.baseUrl, `${base}/modules`,
    { method: "POST", token, headers: { "idempotency-key": moduleKey }, body: JSON.stringify({ title: "Only once" }) },
  );

  const first = await createModule();
  const retry = await createModule();
  assert.equal(first.status, 201);
  assert.equal(retry.status, 201);
  assert.equal(retry.headers.get("x-course-revision"), "1");
  const stored = await repositories.courses.findById(course.legacyId);
  assert.equal(stored?.modules.length, 1);
  const moduleId = stored!.modules[0]!.id;
  assert.equal(stored!.modules[0]!.requestId, moduleKey);
  assert.deepEqual(retry.body.data.map((mod) => mod.id), first.body.data.map((mod) => mod.id));

  const lessonKey = "lesson-request-0001";
  const createLesson = () => api<{ data: { id: number; lessons: { id: string; requestId?: string }[] }[] }>(
    server.baseUrl, `${base}/modules/${moduleId}/lessons`,
    { method: "POST", token, headers: { "idempotency-key": lessonKey }, body: JSON.stringify({ title: "Only lesson", type: "doc" }) },
  );
  const firstLesson = await createLesson();
  const retryLesson = await createLesson();
  assert.equal(firstLesson.status, 201);
  assert.equal(retryLesson.status, 201);
  assert.equal(retryLesson.headers.get("x-course-revision"), "2");
  const withLesson = await repositories.courses.findById(course.legacyId);
  assert.equal(withLesson?.modules[0]?.lessons.length, 1);
  assert.equal(withLesson?.modules[0]?.lessons[0]?.requestId, lessonKey);
  assert.deepEqual(retryLesson.body.data, firstLesson.body.data);
  await repositories.courses.delete(course.legacyId, (await repositories.courses.findById(course.legacyId))!.revision ?? 0);
});

test("reordering modules and lessons persists by stable IDs without duplicating or losing items", async () => {
  const course = await repositories.courses.create({
    title: "Stable Order Test", description: "ID-based reordering",
    priceCents: 20_000, duration: "Online", level: "Inicial",
    professor: "Test profesor", professorEmail: teacherEmail,
    status: "draft", img: "https://example.test/order.jpg",
  });
  const token = await login("profesor", teacherEmail);
  const base = `/api/teacher/courses/${course.legacyId}`;
  let revision = 0;
  const addModule = async (title: string) => {
    const response = await api<{ data: { id: number; title: string }[] }>(server.baseUrl, `${base}/modules`, {
      method: "POST", token, headers: { "if-match": String(revision) }, body: JSON.stringify({ title }),
    });
    assert.equal(response.status, 201);
    revision = Number(response.headers.get("x-course-revision"));
    return response.body.data.at(-1)!.id;
  };
  const alpha = await addModule("Alpha");
  const beta = await addModule("Beta");
  const gamma = await addModule("Gamma");

  const reorderModules = async (ids: number[]) => api<{ data: { id: number; position: number }[] }>(
    server.baseUrl, `${base}/modules/reorder`,
    { method: "PUT", token, headers: { "if-match": String(revision) }, body: JSON.stringify({ ids }) },
  );
  const reversed = await reorderModules([gamma, alpha, beta]);
  assert.equal(reversed.status, 200);
  assert.deepEqual(reversed.body.data.map((mod) => mod.id), [gamma, alpha, beta]);
  assert.deepEqual(reversed.body.data.map((mod) => mod.position), [0, 1, 2]);
  revision = Number(reversed.headers.get("x-course-revision"));

  const addLesson = async (moduleId: number, title: string) => {
    const response = await api<{ data: { id: number; lessons: { id: string }[] }[] }>(
      server.baseUrl, `${base}/modules/${moduleId}/lessons`,
      { method: "POST", token, headers: { "if-match": String(revision) }, body: JSON.stringify({ title, type: "doc" }) },
    );
    assert.equal(response.status, 201);
    revision = Number(response.headers.get("x-course-revision"));
    return response.body.data.find((mod) => mod.id === moduleId)!.lessons.at(-1)!.id;
  };
  const one = await addLesson(gamma, "Uno");
  const two = await addLesson(gamma, "Dos");
  const three = await addLesson(gamma, "Tres");

  const reorderLessons = await api<{ data: { id: number; lessons: { id: string; position: number }[] }[] }>(
    server.baseUrl, `${base}/modules/${gamma}/lessons/reorder`,
    { method: "PUT", token, headers: { "if-match": String(revision) }, body: JSON.stringify({ ids: [three, one, two] }) },
  );
  assert.equal(reorderLessons.status, 200);
  const gammaLessons = reorderLessons.body.data.find((mod) => mod.id === gamma)!.lessons;
  assert.deepEqual(gammaLessons.map((lesson) => lesson.id), [three, one, two]);
  assert.deepEqual(gammaLessons.map((lesson) => lesson.position), [0, 1, 2]);

  const stored = await repositories.courses.findById(course.legacyId);
  assert.deepEqual(stored?.modules.map((mod) => mod.id), [gamma, alpha, beta]);
  assert.deepEqual(stored?.modules[0]?.lessons.map((lesson) => lesson.id), [three, one, two]);
  await repositories.courses.delete(course.legacyId, (await repositories.courses.findById(course.legacyId))!.revision ?? 0);
});

test("admin course creation is idempotent and recoverable by request key", async () => {
  const token = await login("admin", adminEmail);
  const key = "admin-course-request-0001";
  const payload = JSON.stringify({
    title: "Recoverable Admin Course",
    description: "Creation whose response may be lost",
    priceCents: 12_000,
    level: "Inicial",
    duration: "Online",
    professorEmail: teacherEmail,
    expiresOn: futureCourseExpiry,
  });
  const create = () => api<{ data: { id: number; slug: string; requestId?: string } }>(
    server.baseUrl, "/api/admin/courses",
    { method: "POST", token, headers: { "idempotency-key": key }, body: payload },
  );
  const first = await create();
  const retry = await create();
  assert.equal(first.status, 201);
  assert.equal(retry.status, 201);
  assert.equal(retry.body.data.id, first.body.data.id);
  assert.equal(
    (await repositories.courses.findByRequestId(key))?.legacyId,
    first.body.data.id,
  );
  assert.equal((await repositories.courses.list()).filter((c) => c.title === "Recoverable Admin Course").length, 1);

  const recovered = await api<{ data: { id: number } }>(
    server.baseUrl, `/api/admin/courses/by-request-id/${key}`,
    { token },
  );
  assert.equal(recovered.status, 200);
  assert.equal(recovered.body.data.id, first.body.data.id);
  await repositories.courses.delete(first.body.data.id, (await repositories.courses.findById(first.body.data.id))!.revision ?? 0);
});

test("course creation retries a unique collision outside the aborted transaction", async () => {
  const original = repositories.courses.create;
  let attempts = 0;
  repositories.courses.create = async function (input) {
    attempts += 1;
    if (attempts === 1) throw Object.assign(new Error("Injected unique collision"), { code: 11000 });
    return original.call(this, input);
  };
  try {
    const response = await api<{ data: { id: number } }>(server.baseUrl, "/api/admin/courses", {
      method: "POST", token: await login("admin", adminEmail),
      headers: { "idempotency-key": "admin-course-collision-0001" },
      body: JSON.stringify({ title: "Collision Recovery Course", description: "Retry test",
        priceCents: 12_000, level: "Inicial", duration: "Online",
        professorEmail: teacherEmail, expiresOn: futureCourseExpiry }),
    });
    assert.equal(response.status, 201);
    assert.equal(attempts, 2);
    assert.equal((await repositories.courses.list()).filter((course) =>
      course.legacyId === response.body.data.id).length, 1);
  } finally {
    repositories.courses.create = original;
  }
});

test("draft lessons keep unique IDs and published lesson content remains protected", async () => {
  const image = "https://res.cloudinary.com/test-cloud/image/upload/v1/Rozenblum/courses/academic.jpg";
  const course = await repositories.courses.create({
    title: "Academic Lifecycle", description: "Draft deletion and launch protection",
    priceCents: 60_000, duration: "Online", level: "Inicial",
    professor: "Test profesor", professorEmail: teacherEmail, status: "draft", img: image,
    expiresOn: futureCourseExpiry,
  });
  const teacherToken = await login("profesor", teacherEmail);
  const adminToken = await login("admin", adminEmail);
  const base = `/api/teacher/courses/${course.legacyId}`;
  const addModule = (title: string) => api<{ data: { id: number }[] }>(server.baseUrl, `${base}/modules`, {
    method: "POST", token: teacherToken, body: JSON.stringify({ title }),
  });
  const firstModule = (await addModule("First")).body.data.at(-1)!.id;
  assert.equal(await repositories.courses.delete(course.legacyId, 0), false);
  assert.equal((await repositories.courses.findById(course.legacyId))?.modules[0]?.createdBy, (await repositories.users.findByEmail(teacherEmail))?.id);
  assert.equal((await api(server.baseUrl, `${base}/modules/999999`, {
    method: "PATCH", token: teacherToken, body: JSON.stringify({ title: "Missing" }),
  })).status, 404);
  const secondModule = (await addModule("Second")).body.data.at(-1)!.id;
  const addLesson = (moduleId: number, title: string) => api<{
    data: { id: number; lessons: { id: string }[] }[]
  }>(server.baseUrl, `${base}/modules/${moduleId}/lessons`, {
    method: "POST", token: teacherToken, body: JSON.stringify({ title, type: "doc" }),
  });
  const firstId = (await addLesson(firstModule, "Deleted draft")).body.data
    .find(({ id }) => id === firstModule)!.lessons.at(-1)!.id;
  assert.equal((await repositories.courses.findById(course.legacyId))?.modules[0]?.lessons[0]?.createdBy, (await repositories.users.findByEmail(teacherEmail))?.id);
  assert.equal((await api(server.baseUrl, `${base}/modules/${firstModule}/lessons/${firstId}`, {
    method: "DELETE", token: teacherToken,
  })).status, 200);
  assert.equal((await api(server.baseUrl, `${base}/modules/${firstModule}/lessons/${firstId}`, {
    method: "DELETE", token: teacherToken,
  })).status, 404);
  const replacementId = (await addLesson(firstModule, "Replacement draft")).body.data
    .find(({ id }) => id === firstModule)!.lessons.at(-1)!.id;
  assert.notEqual(replacementId, firstId);
  assert.equal((await api(server.baseUrl, `${base}/modules/reorder`, {
    method: "PUT", token: teacherToken, body: JSON.stringify({ ids: [secondModule, firstModule] }),
  })).status, 200);
  const reorderedId = (await addLesson(secondModule, "After reorder")).body.data
    .find(({ id }) => id === secondModule)!.lessons.at(-1)!.id;
  assert.equal(new Set([firstId, replacementId, reorderedId]).size, 3);
  assert.equal((await api(server.baseUrl, `${base}/modules/${firstModule}`, {
    method: "DELETE", token: teacherToken,
  })).status, 200);

  const publish = await api(server.baseUrl, `/api/admin/courses/${course.legacyId}`, {
    method: "PATCH", token: adminToken, body: JSON.stringify({ status: "published" }),
  });
  assert.equal(publish.status, 200);
  assert.equal((await api(server.baseUrl, `${base}/modules/${secondModule}/lessons/${reorderedId}`, {
    method: "DELETE", token: teacherToken,
  })).status, 400);
  assert.equal((await api(server.baseUrl, `${base}/modules/${secondModule}`, {
    method: "DELETE", token: teacherToken,
  })).status, 400);
  assert.equal((await api(server.baseUrl, `/api/admin/courses/${course.legacyId}`, {
    method: "PATCH", token: adminToken, body: JSON.stringify({ status: "draft" }),
  })).status, 200);
  assert.equal((await api(server.baseUrl, `${base}/modules/${secondModule}/lessons/${reorderedId}`, {
    method: "DELETE", token: teacherToken,
  })).status, 400);
  assert.equal((await api(server.baseUrl, `${base}/modules/${secondModule}/lessons/${reorderedId}`, {
    method: "PATCH", token: teacherToken, body: JSON.stringify({ title: "Edited after launch" }),
  })).status, 200);
  const edited = (await repositories.courses.findById(course.legacyId))?.modules[0]?.lessons[0];
  assert.equal(edited?.updatedBy, (await repositories.users.findByEmail(teacherEmail))?.id);
  assert.ok(edited?.updatedAt);
  assert.equal((await api(server.baseUrl, `/api/admin/courses/${course.legacyId}`, {
    method: "DELETE", token: adminToken,
  })).status, 204);
});

test("admins can delete a published course without purchases but not one with enrollments or orders", async () => {
  const adminToken = await login("admin", adminEmail);
  const teacherToken = await login("profesor", teacherEmail);
  const makeCourse = (title: string) => repositories.courses.create({
    title, description: "Curso aislado para verificar eliminación.", priceCents: 10000,
    duration: "Online", level: "Inicial", professor: "Test profesor", professorEmail: teacherEmail,
    status: "published", img: "https://example.test/image.jpg", expiresOn: futureCourseExpiry,
  });
  const removable = await makeCourse("Curso publicado sin compras");
  const path = `/api/admin/courses/${removable.legacyId}`;
  assert.equal((await api(server.baseUrl, path, { method: "DELETE" })).status, 401);
  assert.equal((await api(server.baseUrl, path, { method: "DELETE", token: teacherToken })).status, 403);
  assert.equal((await api(server.baseUrl, path, { method: "DELETE", token: adminToken })).status, 204);
  assert.equal(await repositories.courses.findById(removable.legacyId), null);

  const protectedCourse = await makeCourse("Curso con inscripción protegida");
  const enrollment = await repositories.enrollments.create({
    studentEmail, studentName: "Test alumno", courseId: protectedCourse.legacyId, status: "Activo",
  });
  assert.equal((await api(server.baseUrl, `/api/admin/courses/${protectedCourse.legacyId}`, { method: "DELETE", token: adminToken })).status, 400);
  assert.ok(await repositories.courses.findById(protectedCourse.legacyId));
  assert.ok(await repositories.enrollments.findById(enrollment.id));

  const orderedCourse = await makeCourse("Curso con orden protegida");
  const order = await repositories.orders.create({
    id: "ord_delete_protection", externalReference: "REF-DELETE-PROTECTION",
    alumno: "Comprador de prueba", email: "delete-protection@example.test",
    curso: orderedCourse.title, courseSlug: orderedCourse.slug, courseId: orderedCourse.legacyId,
    monto: orderedCourse.price, montoCents: orderedCourse.priceCents, fecha: "01/01/2026",
    metodo: "Mercado Pago", estado: "Pendiente", createdAt: "2026-01-01T00:00:00.000Z",
  });
  assert.equal((await api(server.baseUrl, `/api/admin/courses/${orderedCourse.legacyId}`, { method: "DELETE", token: adminToken })).status, 400);
  assert.ok(await repositories.courses.findById(orderedCourse.legacyId));
  assert.ok(await repositories.orders.findByReference(order.externalReference));
});

test("YouTube URL parsing only accepts known video hosts and IDs", () => {
  assert.equal(parseYouTubeId("https://youtu.be/jPTpya17tI0"), "jPTpya17tI0");
  assert.equal(parseYouTubeId("https://www.youtube.com/watch?v=jPTpya17tI0"), "jPTpya17tI0");
  assert.equal(parseYouTubeId("https://youtube.com.evil.test/watch?v=jPTpya17tI0"), null);
  assert.equal(parseYouTubeId("file:///watch?v=jPTpya17tI0"), null);
});

test("student and teacher can exchange messages on an active enrollment", async () => {
  const studentToken = await login("alumno", studentEmail);
  const teacherToken = await login("profesor", teacherEmail);
  const sent = await api<{ data: { id: string; text: string }[] }>(
    server.baseUrl, `/api/student/enrollments/${enrollmentId}/messages`, {
      method: "POST", token: studentToken, body: JSON.stringify({ text: "Test question" }),
    },
  );
  assert.equal(sent.status, 201);
  assert.equal(sent.body.data.at(-1)?.text, "Test question");
  const dashboard = await api<{ data: { notifications: { id: string; courseId: number; enrollmentId?: string; preview?: string }[] } }>(
    server.baseUrl, "/api/teacher/dashboard", { token: teacherToken },
  );
  const messageNotification = dashboard.body.data.notifications.find((item) =>
    item.id === `msg_${sent.body.data.at(-1)?.id}`);
  assert.equal(messageNotification?.courseId, courseId);
  assert.equal(messageNotification?.enrollmentId, enrollmentId);
  assert.equal(messageNotification?.preview, "Test question");
  const conversations = await api<{ data: { id: string }[] }>(server.baseUrl, "/api/teacher/conversations", { token: teacherToken });
  assert.equal(conversations.status, 200);
  const conversationId = conversations.body.data[0]?.id;
  assert.ok(conversationId);
  const reply = await api(server.baseUrl, `/api/teacher/conversations/${conversationId}/messages`, {
    method: "POST", token: teacherToken, body: JSON.stringify({ text: "Test answer" }),
  });
  assert.equal(reply.status, 201);
  type Message = { text: string; from: string; authorRole: string; authorName: string; createdAt: string; time: string };
  const studentView = await api<{ data: Message[] }>(server.baseUrl,
    `/api/student/enrollments/${enrollmentId}/messages`, { token: studentToken });
  const teacherView = await api<{ data: Message[] }>(server.baseUrl,
    `/api/teacher/courses/${courseId}/students/${enrollmentId}/messages`, { token: teacherToken });
  for (const [view, ownStudent] of [[studentView.body.data, true], [teacherView.body.data, false]] as const) {
    const question = view.find((message) => message.text === "Test question");
    const answer = view.find((message) => message.text === "Test answer");
    assert.equal(question?.authorRole, "alumno");
    assert.equal(question?.authorName, "Test alumno");
    assert.equal(question?.from, ownStudent ? "me" : "prof");
    assert.equal(answer?.authorRole, "profesor");
    assert.equal(answer?.authorName, "Test profesor");
    assert.equal(answer?.from, ownStudent ? "prof" : "me");
    assert.match(question?.createdAt ?? "", /^\d{4}-\d{2}-\d{2}T/);
    assert.match(answer?.time ?? "", /^\d{2}\/\d{2}/);
  }
});

test("chat sockets notify both participants and reject unauthorized subscriptions", async () => {
  const studentToken = await login("alumno", studentEmail);
  const teacherToken = await login("profesor", teacherEmail);
  const otherTeacherToken = await login("profesor", otherTeacherEmail);
  const url = server.baseUrl.replace(/^http:/, "ws:") + "/api/chat/socket";
  const options = { origin: "http://localhost:3000" };
  const subscribe = async (token: string, path: string) => {
    const socket = new WebSocket(url, options);
    await once(socket, "open");
    const ready = once(socket, "message");
    socket.send(JSON.stringify({ type: "subscribe", token, path }));
    assert.equal(JSON.parse(String((await ready)[0])).type, "ready");
    return socket;
  };
  const studentPath = `/api/student/enrollments/${enrollmentId}/messages`;
  const teacherPath = `/api/teacher/courses/${courseId}/students/${enrollmentId}/messages`;
  const student = await subscribe(studentToken, studentPath);
  const teacher = await subscribe(teacherToken, teacherPath);
  const teacherNotifications = await subscribe(teacherToken, "/api/teacher/notifications");
  const otherTeacherNotifications = await subscribe(otherTeacherToken, "/api/teacher/notifications");
  try {
    const heartbeat = once(teacher, "message");
    teacher.send(JSON.stringify({ type: "ping" }));
    assert.equal(JSON.parse(String((await heartbeat)[0])).type, "pong");

    const studentNotice = once(student, "message");
    const teacherNotice = once(teacher, "message");
    const notificationNotice = once(teacherNotifications, "message");
    let leakedNotification = false;
    const onOtherTeacherMessage = () => { leakedNotification = true; };
    otherTeacherNotifications.on("message", onOtherTeacherMessage);
    const sent = await api(server.baseUrl, studentPath, {
      method: "POST", token: studentToken, body: JSON.stringify({ text: "Live notification" }),
    });
    assert.equal(sent.status, 201);
    const studentMessage = JSON.parse(String((await studentNotice)[0]));
    const teacherMessage = JSON.parse(String((await teacherNotice)[0]));
    assert.equal(studentMessage.type, "message");
    assert.equal(teacherMessage.type, "message");
    assert.equal(studentMessage.message.text, "Live notification");
    assert.equal(studentMessage.message.from, "me");
    assert.equal(teacherMessage.message.from, "prof");
    assert.equal(studentMessage.message.id, teacherMessage.message.id);
    const notification = JSON.parse(String((await notificationNotice)[0]));
    assert.equal(notification.type, "notification");
    assert.equal(notification.notification.enrollmentId, enrollmentId);
    assert.equal(notification.notification.courseId, courseId);
    assert.equal(notification.notification.text, "Nuevo mensaje de Test alumno");
    assert.equal(notification.notification.preview, "Live notification");
    await new Promise((resolve) => setTimeout(resolve, 40));
    otherTeacherNotifications.off("message", onOtherTeacherMessage);
    assert.equal(leakedNotification, false);

    const studentReplyNotice = once(student, "message");
    const teacherReplyNotice = once(teacher, "message");
    const reply = await api(server.baseUrl, teacherPath, {
      method: "POST", token: teacherToken, body: JSON.stringify({ text: "Live answer" }),
    });
    assert.equal(reply.status, 201);
    const studentReply = JSON.parse(String((await studentReplyNotice)[0]));
    const teacherReply = JSON.parse(String((await teacherReplyNotice)[0]));
    assert.equal(studentReply.type, "message");
    assert.equal(teacherReply.type, "message");
    assert.equal(studentReply.message.text, "Live answer");
    assert.equal(studentReply.message.from, "prof");
    assert.equal(teacherReply.message.from, "me");
    assert.equal(studentReply.message.id, teacherReply.message.id);

    const forbiddenSocket = new WebSocket(url, options);
    await once(forbiddenSocket, "open");
    const closed = once(forbiddenSocket, "close");
    forbiddenSocket.send(JSON.stringify({ type: "subscribe", token: studentToken, path: teacherPath }));
    assert.equal((await closed)[0], 1008);
    const invalidSocket = new WebSocket(url, options);
    await once(invalidSocket, "open");
    const invalidClosed = once(invalidSocket, "close");
    invalidSocket.send(JSON.stringify({ type: "subscribe", token: "invalid", path: studentPath }));
    assert.equal((await invalidClosed)[0], 1008);
  } finally {
    student.close();
    teacher.close();
    teacherNotifications.close();
    otherTeacherNotifications.close();
  }
});

test("chat daily boundary follows midnight in Buenos Aires", () => {
  assert.equal(chatDayStartIso("2026-11-12T02:59:59.000Z"), "2026-11-11T03:00:00.000Z");
  assert.equal(chatDayStartIso("2026-11-12T03:00:00.000Z"), "2026-11-12T03:00:00.000Z");
});

test("sending a message returns only the latest page while older history remains available", async () => {
  const studentToken = await login("alumno", studentEmail);
  const course = await repositories.courses.create({
    title: "Long Chat Course", description: "A course with a paginated conversation.",
    priceCents: 100_000, duration: "Online", level: "Inicial", status: "draft",
    professor: "Test profesor", professorEmail: teacherEmail, img: "",
  });
  const enrollment = await repositories.enrollments.create({
    studentEmail, studentName: "Test alumno", courseId: course.legacyId, status: "Activo",
  });
  const conversation = await repositories.conversations.create({
    id: "cnv_long_history", courseId: course.legacyId, studentEmail,
    studentName: "Test alumno", teacherEmail, teacherName: "Test profesor", messages: [],
  });
  for (let index = 0; index < 500; index += 1) {
    await repositories.conversations.addMessage(conversation.id, {
      id: `msg_long_${index}`, authorEmail: studentEmail, authorRole: "alumno",
      text: `Old message ${index}`, time: "Tú · 12:00",
      createdAt: new Date(Date.UTC(2020, 0, 1 + Math.floor(index / 99), 12)).toISOString(),
    });
  }
  const path = `/api/student/enrollments/${enrollment.id}/messages`;
  const sent = await api<{ data: { text: string }[] }>(server.baseUrl, path, {
    method: "POST", token: studentToken, body: JSON.stringify({ text: "Newest message" }),
  });
  assert.equal(sent.status, 201);
  assert.equal(sent.body.data.length, 500);
  assert.equal(sent.body.data.at(-1)?.text, "Newest message");
  assert.equal(sent.body.data.some((item) => item.text === "Old message 0"), false);
  const older = await api<{ data: { text: string }[] }>(server.baseUrl,
    `${path}?limit=1&offset=500`, { token: studentToken });
  assert.equal(older.status, 200);
  assert.equal(older.headers.get("x-total-count"), "501");
  assert.equal(older.body.data[0]?.text, "Old message 0");
});

test("student and teacher share an atomic daily limit of 100 messages", async () => {
  const course = await repositories.courses.create({
    title: "Daily Chat Course", description: "Daily chat limit test.",
    priceCents: 100_000, duration: "Online", level: "Inicial", status: "draft",
    professor: "Test profesor", professorEmail: teacherEmail, img: "",
  });
  const enrollment = await repositories.enrollments.create({
    studentEmail, studentName: "Test alumno", courseId: course.legacyId, status: "Activo",
  });
  const conversation = await repositories.conversations.create({
    id: "cnv_daily_limit", courseId: course.legacyId, studentEmail,
    studentName: "Test alumno", teacherEmail, teacherName: "Test profesor", messages: [],
  });
  for (let index = 0; index < 99; index += 1) {
    assert.equal(await repositories.conversations.addMessage(conversation.id, {
      id: `msg_daily_${index}`, authorEmail: studentEmail, authorRole: "alumno",
      text: `Message ${index}`, time: "Tú · 12:00", createdAt: new Date().toISOString(),
    }), "added");
  }
  const studentToken = await login("alumno", studentEmail);
  const teacherToken = await login("profesor", teacherEmail);
  const replies = await Promise.all([
    api(server.baseUrl, `/api/student/enrollments/${enrollment.id}/messages`, {
      method: "POST", token: studentToken, body: JSON.stringify({ text: "Student message" }),
    }),
    api(server.baseUrl, `/api/teacher/courses/${course.legacyId}/students/${enrollment.id}/messages`, {
      method: "POST", token: teacherToken, body: JSON.stringify({ text: "Teacher message" }),
    }),
  ]);
  assert.deepEqual(replies.map((reply) => reply.status).sort(), [201, 429]);
  assert.equal((await repositories.conversations.findById(conversation.id))?.messages.length, 100);
});

test("deleting a draft course removes its orphaned chat in the same operation", async () => {
  const course = await repositories.courses.create({
    title: "Discarded Draft", description: "A draft with an orphaned chat.",
    priceCents: 100_000, duration: "Online", level: "Inicial", status: "draft",
    professor: "Test profesor", professorEmail: teacherEmail, img: "",
  });
  const conversation = await repositories.conversations.create({
    id: "cnv_discarded_draft", courseId: course.legacyId, studentEmail,
    studentName: "Test alumno", teacherEmail, teacherName: "Test profesor", messages: [],
  });
  const adminToken = await login("admin", adminEmail);
  assert.equal((await api(server.baseUrl, `/api/admin/courses/${course.legacyId}`, {
    method: "DELETE", token: adminToken,
  })).status, 204);
  assert.equal(await repositories.courses.findById(course.legacyId), null);
  assert.equal(await repositories.conversations.findById(conversation.id), null);
});

test("teacher chat stays in the selected course and can start before the student writes", async () => {
  const studentToken = await login("alumno", studentEmail);
  const teacherToken = await login("profesor", teacherEmail);
  const secondCourse = await repositories.courses.create({
    title: "Second Chat Course", description: "A separate conversation for the same student.",
    priceCents: 100_000, duration: "On-Demand", level: "Inicial",
    professor: "Test profesor", professorEmail: teacherEmail, status: "draft", img: "",
  });
  const secondEnrollment = await repositories.enrollments.create({
    studentEmail, studentName: "Test alumno", courseId: secondCourse.legacyId, status: "Activo",
  });
  const firstPath = `/api/teacher/courses/${courseId}/students/${enrollmentId}/messages`;
  const secondPath = `/api/teacher/courses/${secondCourse.legacyId}/students/${secondEnrollment.id}/messages`;

  const empty = await api<{ data: { text: string }[] }>(server.baseUrl, secondPath, { token: teacherToken });
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.body.data, []);
  const initiated = await api<{ data: { text: string; from: string }[] }>(server.baseUrl, secondPath, {
    method: "POST", token: teacherToken, body: JSON.stringify({ text: "Second course greeting" }),
  });
  assert.equal(initiated.status, 201);
  assert.deepEqual(initiated.body.data.map((message) => message.text), ["Second course greeting"]);
  assert.equal(initiated.body.data[0]?.from, "me");

  const first = await api<{ data: { text: string }[] }>(server.baseUrl, firstPath, { token: teacherToken });
  assert.equal(first.status, 200);
  assert.equal(first.body.data.some((message) => message.text === "Second course greeting"), false);
  const studentPath = `/api/student/enrollments/${secondEnrollment.id}/messages`;
  const studentView = await api<{ data: { text: string }[] }>(server.baseUrl, studentPath, { token: studentToken });
  assert.deepEqual(studentView.body.data.map((message) => message.text), ["Second course greeting"]);
  const answer = await api<{ data: { text: string }[] }>(server.baseUrl, studentPath, {
    method: "POST", token: studentToken, body: JSON.stringify({ text: "Second course answer" }),
  });
  assert.equal(answer.status, 201);
  const refreshed = await api<{ data: { text: string }[] }>(server.baseUrl, secondPath, { token: teacherToken });
  assert.deepEqual(refreshed.body.data.map((message) => message.text),
    ["Second course greeting", "Second course answer"]);

  assert.equal((await api(server.baseUrl,
    `/api/teacher/courses/${courseId}/students/${secondEnrollment.id}/messages`,
    { token: teacherToken })).status, 404);
  assert.equal((await api(server.baseUrl, secondPath, { token: studentToken })).status, 403);
  const pending = await repositories.enrollments.create({
    studentEmail: "pending-chat@example.test", studentName: "Pending Chat",
    courseId: secondCourse.legacyId, status: "Pendiente",
  });
  assert.equal((await api(server.baseUrl,
    `/api/teacher/courses/${secondCourse.legacyId}/students/${pending.id}/messages`,
    { token: teacherToken })).status, 403);

  const simultaneousCourse = await repositories.courses.create({
    title: "Simultaneous Chat Course", description: "Both participants start the chat together.",
    priceCents: 100_000, duration: "On-Demand", level: "Inicial",
    professor: "Test profesor", professorEmail: teacherEmail, status: "draft", img: "",
  });
  const simultaneousEnrollment = await repositories.enrollments.create({
    studentEmail, studentName: "Test alumno", courseId: simultaneousCourse.legacyId, status: "Activo",
  });
  const studentChat = `/api/student/enrollments/${simultaneousEnrollment.id}/messages`;
  const teacherChat = `/api/teacher/courses/${simultaneousCourse.legacyId}/students/${simultaneousEnrollment.id}/messages`;
  const [studentFirst, teacherFirst] = await Promise.all([
    api(server.baseUrl, studentChat, { method: "POST", token: studentToken,
      body: JSON.stringify({ text: "Student first" }) }),
    api(server.baseUrl, teacherChat, { method: "POST", token: teacherToken,
      body: JSON.stringify({ text: "Teacher first" }) }),
  ]);
  assert.equal(studentFirst.status, 201);
  assert.equal(teacherFirst.status, 201);
  const both = await api<{ data: { text: string }[] }>(server.baseUrl, teacherChat, { token: teacherToken });
  assert.deepEqual(new Set(both.body.data.map((message) => message.text)),
    new Set(["Student first", "Teacher first"]));
});

test("admin paginated lists use repository data", async () => {
  const token = await login("admin", adminEmail);
  const users = await api<{ data: Record<string, unknown>[] }>(server.baseUrl, "/api/admin/users?role=alumno&limit=1&offset=0", { token });
  assert.equal(users.status, 200);
  assert.equal(users.body.data.length, 1);
  assert.equal("passwordHash" in users.body.data[0], false);
  assert.equal("studentDniHash" in users.body.data[0], false);
  assert.equal("dni" in users.body.data[0], false);
});

test("checkout waits for payment, then creates the student with the DNI password", async () => {
  const course = (await repositories.courses.listPublished()).find((item) => item.legacyId !== courseId);
  assert.ok(course);
  const buyerDni = "28999888";
  const created = await api<{ data: { order: { id: string }; enrollment: { id: string } } }>(
    server.baseUrl, "/api/checkout", { method: "POST", body: JSON.stringify({
      courseSlug: course.slug, nombre: "Another buyer", email: "buyer@example.test", dni: buyerDni,
    }) },
  );
  assert.equal(created.status, 201);
  assert.equal(await repositories.users.findByEmail("buyer@example.test"), null);
  const pendingOrder = await repositories.orders.findByReference(created.body.data.order.id);
  assert.ok(pendingOrder?.dniPasswordHash);
  assert.notEqual(pendingOrder.dniPasswordHash, buyerDni);
  assert.equal(await verifyPassword(buyerDni, pendingOrder.dniPasswordHash), true);
  assert.equal(JSON.stringify(pendingOrder).includes(buyerDni), false);
  assert.equal(JSON.stringify(created.body).includes(pendingOrder.dniPasswordHash), false);

  const paid = await applyOrderTransition({
    reference: pendingOrder.externalReference, status: "Pagado", source: "mercadopago",
    providerEventId: "test-buyer-approved", providerPaymentId: "12345001",
    paymentStatus: "approved", reason: "Mercado Pago confirmó el cobro",
  });
  assert.ok(paid);
  const newStudent = await repositories.users.findByEmail("buyer@example.test");
  assert.equal(newStudent?.role, "alumno");
  assert.equal(JSON.stringify(newStudent).includes(buyerDni), false);
  assert.equal(newStudent?.sessionVersion, 0);
  assert.ok(newStudent && (await verifyPassword(buyerDni, newStudent.passwordHash)));

  const enrolled = await repositories.enrollments.findById(created.body.data.enrollment.id);
  assert.equal(enrolled?.status, "Activo");

  const revoked = await applyOrderTransition({
    reference: pendingOrder.externalReference, status: "Reembolsado", source: "mercadopago",
    providerEventId: "test-buyer-refunded", providerPaymentId: "12345001",
    paymentStatus: "refunded", reason: "Mercado Pago devolvió el cobro",
  });
  assert.ok(revoked);
  assert.equal((await repositories.enrollments.findById(created.body.data.enrollment.id))?.status, "Revocado");
});

test("payment cannot extend an enrollment beyond the course expiry", async () => {
  const expiresOn = todayInBuenosAires(Date.now() + 9 * 86_400_000);
  const course = await repositories.courses.create({
    title: "Access Capped by Course", description: "A paid course nearing its final day.",
    priceCents: 10_000, duration: "Online", level: "Inicial", status: "published",
    professor: "Test profesor", professorEmail: teacherEmail,
    img: "https://example.test/access-cap.jpg", expiresOn, accessDays: 30,
  });
  const order = await repositories.orders.create({
    id: "ord_access_cap", externalReference: "REF-ACCESS-CAP",
    alumno: "Test alumno", email: studentEmail,
    dniBinding: dniBinding(studentEmail, studentDni),
    curso: course.title, courseSlug: course.slug, courseId: course.legacyId,
    monto: course.price, montoCents: course.priceCents, fecha: "12/11/2026",
    metodo: "Mercado Pago", estado: "Pendiente", createdAt: new Date().toISOString(),
    paymentProvider: "mercadopago", preferenceId: "pref_access_cap",
    paymentUrl: "https://www.mercadopago.com.ar/checkout/test",
  });
  await applyOrderTransition({
    reference: order.externalReference, status: "Pagado", source: "mercadopago",
    providerEventId: "test-access-cap-approved", providerPaymentId: "12345002",
    paymentStatus: "approved", reason: "Mercado Pago confirmó el cobro",
  });
  const enrollment = await repositories.enrollments.findByStudentAndCourse(studentEmail, course.legacyId);
  assert.equal(enrollment?.status, "Activo");
  assert.equal(enrollment?.expiresAt, courseExpiryInstant(expiresOn));
});

test("checkout cannot persist an order after its course expires during preference creation", async () => {
  const course = await repositories.courses.create({
    title: "Checkout Expiry Race", description: "Expires while Mercado Pago is responding.",
    priceCents: 10_000, duration: "Online", level: "Inicial", status: "published",
    professor: "Test profesor", professorEmail: teacherEmail,
    img: "https://example.test/checkout-race.jpg", expiresOn: futureCourseExpiry,
  });
  setPaymentGatewayForTests({
    ...checkoutGateway,
    async createPreference(input) {
      await repositories.courses.update(course.legacyId, { expiresOn: "2020-01-01" }, 0);
      assert.equal(await archiveExpiredCourse(course.legacyId), "archived");
      return checkoutGateway.createPreference(input);
    },
  });
  try {
    await assert.rejects(checkoutService({
      courseSlug: course.slug, nombre: "Late checkout", email: "checkout-race@example.test",
      dni: "30123456",
    }), /curso solicitado no está disponible/i);
    assert.equal(await repositories.orders.findLatestByStudentAndCourse(
      "checkout-race@example.test", course.legacyId), null);
    assert.equal(await repositories.enrollments.findByStudentAndCourse(
      "checkout-race@example.test", course.legacyId), null);
  } finally {
    setPaymentGatewayForTests(checkoutGateway);
  }
});

test("registration closes seven days before course expiry and limits the payment link", async () => {
  const closedOn = todayInBuenosAires(Date.now() + 7 * 86_400_000);
  const openOn = todayInBuenosAires(Date.now() + 9 * 86_400_000);
  const closed = await repositories.courses.create({
    title: "Registration Closed", description: "Published but unavailable for checkout.",
    priceCents: 10_000, duration: "Online", level: "Inicial", status: "published",
    professor: "Test profesor", professorEmail: teacherEmail,
    img: "https://example.test/closed.jpg", expiresOn: closedOn,
  });
  const open = await repositories.courses.create({
    title: "Registration Open", description: "Payment link expires before the course.",
    priceCents: 10_000, duration: "Online", level: "Inicial", status: "published",
    professor: "Test profesor", professorEmail: teacherEmail,
    img: "https://example.test/open.jpg", expiresOn: openOn,
  });
  const checkoutInput = { nombre: "Buyer Example", email: "cutoff-buyer@example.test", dni: "30123456" };
  await assert.rejects(checkoutService({ ...checkoutInput, courseSlug: closed.slug }),
    /inscripciones a este curso ya cerraron/i);
  assert.equal(await repositories.orders.findLatestByStudentAndCourse(checkoutInput.email, closed.legacyId), null);
  let preferenceExpiry: string | undefined;
  setPaymentGatewayForTests({ ...checkoutGateway, async createPreference(input) {
    preferenceExpiry = input.expiresAt;
    return checkoutGateway.createPreference(input);
  } });
  try {
    const startedAt = Date.now();
    const accepted = await checkoutService({ ...checkoutInput, courseSlug: open.slug });
    assert.equal(accepted.order.estado, "Pendiente");
    assert.ok(preferenceExpiry);
    assert.equal(preferenceExpiry, accepted.order.paymentExpiresAt);
    assert.ok(Date.parse(preferenceExpiry) >= startedAt + 5 * 60_000);
    assert.ok(Date.parse(preferenceExpiry) <= Date.now() + 5 * 60_000);
    assert.ok(preferenceExpiry < courseEnrollmentClosesAt(openOn));
  } finally {
    setPaymentGatewayForTests(checkoutGateway);
  }
});

test("roles and enrollment ownership are enforced on every private flow", async () => {
  const studentToken = await login("alumno", studentEmail);
  const teacherToken = await login("profesor", teacherEmail);
  const adminToken = await login("admin", adminEmail);
  assert.equal((await api(server.baseUrl, "/api/student/enrollments")).status, 401);
  assert.equal((await api(server.baseUrl, "/api/admin/overview", { token: studentToken })).status, 403);
  assert.equal((await api(server.baseUrl, "/api/admin/users?role=alumno", { token: teacherToken })).status, 403);
  assert.equal((await api(server.baseUrl, "/api/student/enrollments", { token: adminToken })).status, 403);
  assert.equal((await api(server.baseUrl, `/api/teacher/courses/${courseId}`, { token: studentToken })).status, 403);

  const other = await repositories.users.create({
    name: "Other Student", email: "other-student@example.test", role: "alumno",
    initials: "OS", passwordHash: await hashPassword(password),
  });
  const otherEnrollment = await repositories.enrollments.create({
    studentEmail: other.email, studentName: other.name, courseId, status: "Activo",
  });
  assert.equal((await api(server.baseUrl, `/api/student/enrollments/${otherEnrollment.id}`, { token: studentToken })).status, 404);
  assert.equal((await api(server.baseUrl, `/api/student/enrollments/${otherEnrollment.id}/messages`, { token: studentToken })).status, 404);
  assert.equal((await api(server.baseUrl, `/api/student/enrollments/${otherEnrollment.id}/progress`, {
    method: "PATCH", token: studentToken, body: JSON.stringify({ lessonId: "1.1", completed: true }),
  })).status, 404);
});

test("text fields, prices, IDs and lesson blocks reject invalid boundaries", async () => {
  const teacherToken = await login("profesor", teacherEmail);
  const adminToken = await login("admin", adminEmail);
  const cases: { path: string; method: string; body: unknown; token?: string }[] = [
    { path: "/api/contact", method: "POST", body: { name: "Jo", email: "valid@example.test", message: "A complete message" } },
    { path: "/api/contact", method: "POST", body: { name: "Valid Name", email: "bad-email", message: "A complete message" } },
    { path: "/api/contact", method: "POST", body: { name: "Valid Name", email: "valid@example.test", message: "too short" } },
    { path: "/api/checkout", method: "POST", body: { courseSlug: "test-course", nombre: "Jo", email: "buyer@example.test", dni: "123" } },
    { path: `/api/teacher/courses/${courseId}/modules`, method: "POST", token: teacherToken, body: { title: "x".repeat(181) } },
    { path: `/api/teacher/courses/${courseId}/modules/1/lessons`, method: "POST", token: teacherToken, body: { title: " ", type: "doc" } },
    { path: `/api/teacher/courses/${courseId}/modules/1/lessons`, method: "POST", token: teacherToken, body: { title: "Bad link", type: "doc", content: [{ id: "bad", type: "link", content: "javascript:alert(1)" }] } },
    { path: `/api/teacher/courses/${courseId}/modules/1/lessons/reorder`, method: "PUT", token: teacherToken, body: { ids: [] } },
    { path: `/api/teacher/courses/${courseId}/modules/reorder`, method: "PUT", token: teacherToken, body: { ids: ["0x1", "2"] } },
    { path: "/api/admin/courses", method: "POST", token: adminToken, body: { title: "Valid title", description: "Valid description", priceCents: -1, professorEmail: teacherEmail, duration: "Online", level: "Inicial" } },
    { path: "/api/admin/courses", method: "POST", token: adminToken, body: { title: "Valid title", description: "Valid description", priceCents: 1000, professorEmail: teacherEmail, duration: "Online", level: "Inicial", img: "data:image/png;base64,AAAA" } },
    { path: "/api/admin/users", method: "POST", token: adminToken, body: { role: "profesor", name: "New Professor", email: "new@example.test", password: "short" } },
    { path: "/api/checkout", method: "POST", body: { courseSlug: "test-course", nombre: "Valid Buyer", email: "buyer@example.test", dni: "30123456", paymentMethod: "manual" } },
    { path: "/api/admin/orders/unknown", method: "PATCH", token: adminToken, body: { estado: "Unknown" } },
  ];
  for (const item of cases) {
    const response = await api(server.baseUrl, item.path, { method: item.method, token: item.token, body: JSON.stringify(item.body) });
    assert.equal(response.status, 400, `${item.method} ${item.path}`);
  }
});

test("course creation requires selecting an active registered professor", async () => {
  const adminToken = await login("admin", adminEmail);
  const input = {
    title: "Professor Assignment Course", description: "Requires a real professor account",
    priceCents: 100_000, duration: "Online", level: "Inicial", status: "draft",
    expiresOn: futureCourseExpiry,
  };
  assert.equal((await api(server.baseUrl, "/api/admin/courses", {
    method: "POST", token: adminToken,
    body: JSON.stringify({ ...input, professorEmail: teacherEmail, expiresOn: undefined }),
  })).status, 400);
  assert.equal((await api(server.baseUrl, "/api/admin/courses", {
    method: "POST", token: adminToken,
    body: JSON.stringify({ ...input, professorEmail: teacherEmail, expiresOn: "2020-01-01" }),
  })).status, 400);
  for (const professorEmail of [undefined, "missing@example.test", adminEmail]) {
    const response = await api(server.baseUrl, "/api/admin/courses", {
      method: "POST", token: adminToken,
      body: JSON.stringify({ ...input, professorEmail }),
    });
    assert.equal(response.status, 400);
  }
  const inactive = await repositories.users.create({
    name: "Inactive Professor", email: "inactive-professor@example.test", role: "profesor",
    status: "Suspendido", initials: "IP", passwordHash: await hashPassword(password),
  });
  const suspended = await api(server.baseUrl, "/api/admin/courses", {
    method: "POST", token: adminToken,
    body: JSON.stringify({ ...input, professorEmail: inactive.email }),
  });
  assert.equal(suspended.status, 400);
  const created = await api<{ data: { id: number; professor: string; professorId: string; status: string } }>(
    server.baseUrl, "/api/admin/courses", {
      method: "POST", token: adminToken,
      body: JSON.stringify({ ...input, professorEmail: teacherEmail }),
    },
  );
  assert.equal(created.status, 201);
  assert.equal(created.body.data.professorId, teacherEmail);
  assert.equal(created.body.data.status, "draft");
  assert.equal((await repositories.courses.findById(created.body.data.id))?.professorEmail, teacherEmail);
  assert.equal((await repositories.courses.findById(created.body.data.id))?.expiresOn, futureCourseExpiry);
  const premature = await api(server.baseUrl, "/api/admin/courses", {
    method: "POST", token: adminToken,
    body: JSON.stringify({ ...input, professorEmail: teacherEmail, status: "published" }),
  });
  assert.equal(premature.status, 400);
});

test("expired courses disappear from the catalogue and refuse new checkout", async () => {
  const expired = await repositories.courses.create({
    title: "Expired Course", description: "No longer for sale or public viewing.",
    priceCents: 10_000, duration: "Online", level: "Inicial", status: "published",
    professor: "Test profesor", professorEmail: teacherEmail,
    img: "https://example.test/expired.jpg", expiresOn: "2020-01-01",
  });
  const catalogue = await api<{ data: { id: number }[] }>(server.baseUrl, "/api/courses");
  assert.equal(catalogue.body.data.some((course) => course.id === expired.legacyId), false);
  assert.equal((await api(server.baseUrl, `/api/courses/${expired.slug}`)).status, 404);
  assert.notEqual((await api<{ data: { course: { id: number } } }>(
    server.baseUrl, "/api/courses/latest")).body.data.course.id, expired.legacyId);
  const checkout = await api(server.baseUrl, "/api/checkout", {
    method: "POST", body: JSON.stringify({
      courseSlug: expired.slug, nombre: "Late Buyer", email: "late@example.test", dni: "30123456",
    }),
  });
  assert.equal(checkout.status, 404);
  const enrollment = await repositories.enrollments.create({
    studentEmail, studentName: "Test alumno", courseId: expired.legacyId, status: "Activo",
  });
  const studentToken = await login("alumno", studentEmail);
  const teacherToken = await login("profesor", teacherEmail);
  const dashboard = await api<{ data: { courses: { id: number }[] } }>(
    server.baseUrl, "/api/teacher/dashboard", { token: teacherToken });
  assert.equal(dashboard.body.data.courses.some((item) => item.id === expired.legacyId), false);
  assert.equal((await api(server.baseUrl, `/api/student/enrollments/${enrollment.id}`, {
    token: studentToken })).status, 403);
  assert.equal((await api(server.baseUrl,
    `/api/teacher/courses/${expired.legacyId}/students/${enrollment.id}/messages`, {
      token: teacherToken,
    })).status, 403);
});

test("expiry archives course metrics while preserving enrollments and chats", async () => {
  const course = await repositories.courses.create({
    title: "Historical Course", description: "An expired course with an enrollment.",
    priceCents: 10_000, duration: "Online", level: "Inicial", status: "published",
    professor: "Test profesor", professorEmail: teacherEmail,
    img: "https://example.test/historical.jpg", expiresOn: "2020-01-01",
  });
  const enrollment = await repositories.enrollments.create({
    studentEmail, studentName: "Test alumno", courseId: course.legacyId,
    status: "Completado", completedLessonIds: ["1.1"],
  });
  const conversation = await repositories.conversations.create({
    id: "cnv_historical_course", courseId: course.legacyId, studentEmail,
    studentName: "Test alumno", teacherEmail, teacherName: "Test profesor", messages: [],
  });
  assert.equal(await repositories.conversations.addMessage(conversation.id, {
    id: "msg_historical_course", authorEmail: studentEmail, authorRole: "alumno",
    text: "Old question", time: "Tú · 12:00", createdAt: "2020-01-01T12:00:00.000Z",
  }), "added");
  const adminToken = await login("admin", adminEmail);
  const beforeArchive = await api(server.baseUrl, "/api/admin/overview", { token: adminToken });
  assert.equal(await archiveExpiredCourse(course.legacyId), "archived");
  assert.ok(await repositories.courses.findById(course.legacyId));
  assert.ok(await repositories.enrollments.findById(enrollment.id));
  assert.ok(await repositories.conversations.findById(conversation.id));
  const studentToken = await login("alumno", studentEmail);
  assert.equal((await api(server.baseUrl, `/api/student/enrollments/${enrollment.id}`, { token: studentToken })).status, 403);
  const archive = await repositories.courseArchives.findByCourseId(course.legacyId);
  assert.equal(archive?.enrollmentCount, 1);
  assert.equal(archive?.completedCount, 1);
  assert.equal(archive?.messageCount, 1);
  assert.equal(archive?.conversationCount, 1);
  const afterArchive = await api(
    server.baseUrl, "/api/admin/overview", { token: adminToken });
  assert.equal(afterArchive.headers.get("x-total-enrollments"),
    beforeArchive.headers.get("x-total-enrollments"));
  const history = await api<{ data: { id: number; enrollments: number }[] }>(
    server.baseUrl, "/api/admin/courses/archived?limit=10&offset=0", { token: adminToken });
  assert.equal(history.status, 200);
  assert.ok(history.body.data.some((item) => item.id === course.legacyId && item.enrollments === 1));
  assert.equal((await api(server.baseUrl, "/api/admin/courses/archived")).status, 401);
  assert.equal(await archiveExpiredCourse(course.legacyId), "not_due");
  const replacement = await repositories.courses.create({
    title: "Historical Course", description: "A new course with the same title.",
    priceCents: 10_000, duration: "Online", level: "Inicial", status: "draft",
    professor: "Test profesor", professorEmail: teacherEmail, img: "",
  });
  assert.ok(replacement.legacyId > course.legacyId);
  assert.notEqual(replacement.slug, course.slug);
});

test("expiry removes a course despite abandoned checkout and flags a late payment", async () => {
  const course = await repositories.courses.create({
    title: "Pending Expiry Course", description: "A buyer may still finish payment.",
    priceCents: 10_000, duration: "Online", level: "Inicial", status: "published",
    professor: "Test profesor", professorEmail: teacherEmail,
    img: "https://example.test/pending-expiry.jpg", expiresOn: "2020-01-01",
  });
  const order = await repositories.orders.create({
    id: "ord_pending_expiry", externalReference: "REF-PENDING-EXPIRY",
    alumno: "Test buyer", email: "pending-expiry@example.test",
    curso: course.title, courseSlug: course.slug, courseId: course.legacyId,
    monto: course.price, montoCents: course.priceCents, fecha: "01/01/2020",
    metodo: "Mercado Pago", estado: "Pendiente", createdAt: "2020-01-01T12:00:00.000Z",
    paymentProvider: "mercadopago", preferenceId: "pref_pending_expiry",
    paymentUrl: "https://www.mercadopago.com.ar/checkout/test",
    paymentExpiresAt: "2019-12-25T03:00:00.000Z",
  });
  const receipt = await api<{ data: { paymentUrl?: string } }>(server.baseUrl,
    `/api/orders/${order.externalReference}?email=${encodeURIComponent(order.email)}`);
  assert.equal(receipt.body.data.paymentUrl, undefined);
  assert.equal(await archiveExpiredCourse(course.legacyId), "archived");
  assert.ok(await repositories.courses.findById(course.legacyId));
  const closedOrder = await repositories.orders.findByReference(order.externalReference);
  assert.equal(closedOrder?.estado, "Pendiente");
  assert.equal(closedOrder.fulfillmentIssue, "course_closed");
  await applyOrderTransition({
    reference: order.externalReference, status: "Pagado", source: "mercadopago",
    providerEventId: "test-pending-expiry-approved", providerPaymentId: "12345003",
    paymentStatus: "approved", reason: "Mercado Pago confirmó un cobro tardío",
  });
  const lateOrder = await repositories.orders.findByReference(order.externalReference);
  assert.equal(lateOrder?.estado, "Pagado");
  assert.equal(lateOrder?.fulfillmentIssue, "course_closed");
  assert.equal(await repositories.users.findByEmail(order.email), null);
  assert.equal(await repositories.enrollments.findByStudentAndCourse(order.email, course.legacyId), null);
});

test("checkout rejects a course whose professor is no longer available without creating records", async () => {
  const course = await repositories.courses.create({
    title: "Unavailable Professor Course", description: "No active professor account",
    priceCents: 100_000, duration: "Online", level: "Inicial",
    img: "https://example.test/unavailable.jpg", professor: "Missing Professor",
    professorEmail: "missing-professor@example.test", status: "published",
  });
  const orderCount = (await repositories.orders.list()).length;
  const enrollmentCount = (await repositories.enrollments.listAll()).length;
  const response = await api(server.baseUrl, "/api/checkout", {
    method: "POST", body: JSON.stringify({
      courseSlug: course.slug, nombre: "Another Buyer", email: "unavailable-buyer@example.test",
      dni: "28999888",
    }),
  });
  assert.equal(response.status, 404);
  assert.equal((await repositories.orders.list()).length, orderCount);
  assert.equal((await repositories.enrollments.listAll()).length, enrollmentCount);
});

test("empty courses cannot be published or sold, and related records block deletion", async () => {
  const adminToken = await login("admin", adminEmail);
  const teacherToken = await login("profesor", teacherEmail);
  const created = await api<{ data: { id: number; slug: string } }>(server.baseUrl, "/api/admin/courses", {
    method: "POST", token: adminToken, body: JSON.stringify({
      title: "Boundary Course", description: "A course for publication boundaries", priceCents: 123_400,
      professorEmail: teacherEmail, duration: "Two weeks", level: "Inicial", status: "draft",
      expiresOn: futureCourseExpiry,
    }),
  });
  assert.equal(created.status, 201);
  const id = created.body.data.id;
  assert.equal((await api(server.baseUrl, `/api/admin/courses/${id}`, { method: "PATCH", token: adminToken, body: JSON.stringify({ status: "published" }) })).status, 400);
  assert.equal((await api(server.baseUrl, `/api/courses/${created.body.data.slug}`)).status, 404);
  const modules = await api<{ data: { id: number }[] }>(server.baseUrl, `/api/teacher/courses/${id}/modules`, {
    method: "POST", token: teacherToken, body: JSON.stringify({ title: "First module" }),
  });
  const moduleId = modules.body.data[0]?.id;
  assert.ok(moduleId);
  assert.equal((await api(server.baseUrl, `/api/teacher/courses/${id}/modules/${moduleId}/lessons`, {
    method: "POST", token: teacherToken, body: JSON.stringify({ title: "First lesson", type: "doc" }),
  })).status, 201);
  assert.equal((await api(server.baseUrl, `/api/admin/courses/${id}`, { method: "PATCH", token: adminToken, body: JSON.stringify({ status: "published" }) })).status, 400);
  assert.equal((await api(server.baseUrl, `/api/admin/courses/${id}`, { method: "PATCH", token: adminToken, body: JSON.stringify({ status: "published", img: "https://example.test/course.jpg" }) })).status, 400);
  assert.equal((await api(server.baseUrl, `/api/admin/courses/${id}`, { method: "PATCH", token: adminToken, body: JSON.stringify({ status: "published", img: "https://res.cloudinary.com/test-cloud/image/upload/v1/Rozenblum/courses/cover.jpg", priceCents: 250_000, duration: "Three weeks", level: "Intermedio" }) })).status, 200);
  const updated = await repositories.courses.findById(id);
  assert.equal(updated?.price.replaceAll("\u00a0", " "), "$ 2.500");
  assert.equal(updated?.duration, "Three weeks");
  assert.equal((await api(server.baseUrl, `/api/teacher/courses/${id}/modules/${moduleId}/lessons/1.1`, { method: "DELETE", token: teacherToken })).status, 400);
  const order = await api(server.baseUrl, "/api/checkout", { method: "POST", body: JSON.stringify({
    courseSlug: created.body.data.slug, nombre: "Boundary Buyer", email: "boundary-buyer@example.test", dni: "25555666",
  }) });
  assert.equal(order.status, 201);
  assert.equal((await api(server.baseUrl, `/api/admin/courses/${id}`, { method: "DELETE", token: adminToken })).status, 400);
  const teacher = await repositories.users.findByEmail(teacherEmail);
  assert.ok(teacher);
  assert.equal((await api(server.baseUrl, `/api/admin/users/${teacher.id}`, { method: "DELETE", token: adminToken })).status, 400);
});

test("order lookup protects other buyers and invalid pagination uses safe defaults", async () => {
  const adminToken = await login("admin", adminEmail);
  const order = (await repositories.orders.list()).find((item) => item.externalReference);
  assert.ok(order);
  assert.equal((await api(server.baseUrl, `/api/orders/${order.externalReference}?email=wrong@example.test`)).status, 404);
  for (const query of ["limit=0", "limit=1001", "offset=-1", "offset=abc"]) {
    assert.equal((await api(server.baseUrl, `/api/admin/enrollments?${query}`, { token: adminToken })).status, 200);
  }
});

test("suspended accounts and revoked tokens cannot access private routes", async () => {
  const adminToken = await login("admin", adminEmail);
  const suspendPassword = "suspend-password-123";
  const user = await repositories.users.create({
    name: "Suspend Me", email: "suspend-me@example.test", role: "alumno",
    initials: "SM", passwordHash: await hashPassword(suspendPassword),
  });

  const initial = await rawLogin(user.email, suspendPassword);
  assert.equal(initial.status, 200);
  const token = initial.body.data!.token;
  assert.equal((await api(server.baseUrl, "/api/student/enrollments", { token })).status, 200);

  assert.equal((await api(server.baseUrl, `/api/admin/users/${user.id}`, {
    method: "PATCH", token: adminToken, body: JSON.stringify({ status: "Suspendido" }),
  })).status, 200);
  assert.equal((await api(server.baseUrl, "/api/auth/session", { token })).status, 401);
  assert.equal((await rawLogin(user.email, suspendPassword)).status, 401);

  assert.equal((await api(server.baseUrl, `/api/admin/users/${user.id}`, {
    method: "PATCH", token: adminToken, body: JSON.stringify({ status: "Activo" }),
  })).status, 200);
  // Reactivating does not resurrect tokens issued before the suspension.
  assert.equal((await api(server.baseUrl, "/api/auth/session", { token })).status, 401);
  assert.equal((await rawLogin(user.email, suspendPassword)).status, 200);

  assert.equal((await api(server.baseUrl, "/api/auth/session", { token: "invalid.token" })).status, 401);
});

test("changing a staff password revokes previous sessions", async () => {
  const adminToken = await login("admin", adminEmail);
  const originalPassword = "staff-password-12345";
  const nextPassword = "staff-password-67890";
  const user = await repositories.users.create({
    name: "Revocable Professor", email: "revocable-professor@example.test", role: "profesor",
    initials: "RP", passwordHash: await hashPassword(originalPassword),
  });

  const first = await rawLogin(user.email, originalPassword);
  assert.equal(first.status, 200);
  const token = first.body.data!.token;
  assert.equal((await api(server.baseUrl, "/api/auth/session", { token })).status, 200);

  const changed = await api(server.baseUrl, `/api/admin/users/${user.id}`, {
    method: "PATCH", token: adminToken, body: JSON.stringify({ password: nextPassword }),
  });
  assert.equal(changed.status, 200);
  assert.equal((await api(server.baseUrl, "/api/auth/session", { token })).status, 401);
  assert.equal((await rawLogin(user.email, originalPassword)).status, 401);
  assert.equal((await rawLogin(user.email, nextPassword)).status, 200);
});

test("concurrent password changes increment the session version atomically", async () => {
  const user = await repositories.users.create({
    name: "Concurrent Professor", email: "concurrent-professor@example.test", role: "profesor",
    initials: "CP", passwordHash: await hashPassword(password),
  });
  const adminToken = await login("admin", adminEmail);
  const responses = await Promise.all(["concurrent-password-1", "concurrent-password-2"].map(
    (candidate) => api(server.baseUrl, `/api/admin/users/${user.id}`, {
      method: "PATCH", token: adminToken, body: JSON.stringify({ password: candidate }),
    }),
  ));
  assert.ok(responses.every((response) => response.status === 200));
  assert.equal((await repositories.users.findById(user.id))?.sessionVersion, 2);
});

test("users can change their own password and receive a fresh session", async () => {
  const initialPassword = "initial-password-123";
  const nextPassword = "brand-new-password-456";
  const user = await repositories.users.create({
    name: "Self Changer",
    email: "self-changer@example.test",
    role: "profesor",
    initials: "SC",
    passwordHash: await hashPassword(initialPassword),
  });

  const first = await loginService({ email: user.email, password: initialPassword });
  const oldToken = first.token;

  const wrongCurrent = await api(server.baseUrl, "/api/auth/password", {
    method: "POST",
    token: oldToken,
    body: JSON.stringify({ currentPassword: "not-the-password", newPassword: nextPassword }),
  });
  assert.equal(wrongCurrent.status, 400);

  const changed = await api<{ data: { token: string } }>(server.baseUrl, "/api/auth/password", {
    method: "POST",
    token: oldToken,
    body: JSON.stringify({ currentPassword: initialPassword, newPassword: nextPassword }),
  });
  assert.equal(changed.status, 200);
  const freshToken = changed.body.data.token;
  assert.notEqual(freshToken, oldToken);

  // The change revokes the token used for the request, but the returned token
  // keeps the user working without forcing a new login.
  assert.equal((await api(server.baseUrl, "/api/auth/session", { token: oldToken })).status, 401);
  assert.equal((await api(server.baseUrl, "/api/auth/session", { token: freshToken })).status, 200);
  await assert.rejects(
    loginService({ email: user.email, password: initialPassword }),
  );
  const nextSession = await loginService({ email: user.email, password: nextPassword });
  assert.equal(nextSession.user.email, user.email);

  const repeated = await api(server.baseUrl, "/api/auth/password", {
    method: "POST",
    token: freshToken,
    body: JSON.stringify({ currentPassword: nextPassword, newPassword: nextPassword }),
  });
  assert.equal(repeated.status, 400);
});

test("students cannot change their own password; an administrator can reset it", async () => {
  const dni = "27654321";
  const nextPassword = "admin-assigned-password-789";
  const email = "dni-rotation@example.test";
  const student = await repositories.users.create({
    name: "DNI Rotation",
    email,
    role: "alumno",
    initials: "DR",
    passwordHash: await hashPassword(dni),
  });

  const session = await loginService({ email, password: dni });
  const changed = await api(server.baseUrl, "/api/auth/password", {
    method: "POST",
    token: session.token,
    body: JSON.stringify({ currentPassword: dni, newPassword: nextPassword }),
  });
  assert.equal(changed.status, 403);
  assert.equal((await loginService({ email, password: dni })).user.email, email);

  const adminToken = await login("admin", adminEmail);
  const reset = await api(server.baseUrl, `/api/admin/users/${student.id}`, {
    method: "PATCH",
    token: adminToken,
    body: JSON.stringify({ password: nextPassword }),
  });
  assert.equal(reset.status, 200);
  await assert.rejects(loginService({ email, password: dni }));
  const nextSession = await loginService({ email, password: nextPassword });
  assert.equal(nextSession.user.email, email);
});

test("error envelopes always include the request id and malformed JSON is a 400", async () => {
  const missing = await api<{ error: { requestId?: string } }>(server.baseUrl, "/api/not-a-real-route");
  assert.equal(missing.status, 404);
  assert.ok(missing.body.error.requestId);

  const invalid = await api<{ error: { code: string; requestId?: string } }>(
    server.baseUrl,
    "/api/auth/login",
    { method: "POST", body: JSON.stringify({ email: "not-an-email" }) },
  );
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.error.code, "BAD_REQUEST");
  assert.ok(invalid.body.error.requestId);

  const malformed = await fetch(`${server.baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{",
  });
  assert.equal(malformed.status, 400);
  const body = (await malformed.json()) as { error: { requestId?: string } };
  assert.ok(body.error.requestId);
  assert.equal(malformed.headers.get("x-request-id"), body.error.requestId);
});

test("an empty module does not lock the following modules", () => {
  const course = {
    modules: [
      { id: 1, lessons: [{ id: "1.1" }] },
      { id: 2, lessons: [] },
      { id: 3, lessons: [{ id: "3.1" }] },
    ],
  } as unknown as Parameters<typeof moduleStatuses>[0];

  const statuses = moduleStatuses(course, ["1.1"]);
  assert.equal(statuses.get(1), "completed");
  assert.equal(statuses.get(2), "locked");
  assert.equal(statuses.get(3), "in_progress");
});

test("reassigning a course professor moves its conversations", async () => {
  const adminToken = await login("admin", adminEmail);
  const newProfessor = await repositories.users.create({
    name: "Replacement Professor",
    email: "replacement-professor@example.test",
    role: "profesor",
    initials: "RP",
    passwordHash: await hashPassword(password),
  });
  const course = await repositories.courses.create({
    title: "Reassignable Course",
    description: "Course used to verify conversation reassignment.",
    priceCents: 50_000,
    duration: "On-Demand",
    level: "Inicial",
    professor: "Test profesor",
    professorEmail: teacherEmail,
    status: "draft",
    img: "https://example.test/reassign.jpg",
  });
  const conversation = await repositories.conversations.create({
    id: "cnv_reassign_test",
    courseId: course.legacyId,
    studentEmail: "reassign-student@example.test",
    studentName: "Reassign Student",
    teacherEmail,
    teacherName: "Test profesor",
    messages: [],
  });
  const enrollment = await repositories.enrollments.create({
    studentEmail: conversation.studentEmail, studentName: conversation.studentName,
    courseId: course.legacyId, status: "Activo",
  });
  const socket = new WebSocket(server.baseUrl.replace(/^http:/, "ws:") + "/api/chat/socket",
    { origin: "http://localhost:3000" });
  await once(socket, "open");
  const ready = once(socket, "message");
  socket.send(JSON.stringify({ type: "subscribe", token: await login("profesor", teacherEmail),
    path: `/api/teacher/courses/${course.legacyId}/students/${enrollment.id}/messages` }));
  assert.equal(JSON.parse(String((await ready)[0])).type, "ready");
  const socketClosed = once(socket, "close");

  const updated = await api(server.baseUrl, `/api/admin/courses/${course.legacyId}`, {
    method: "PATCH",
    token: adminToken,
    body: JSON.stringify({ professorEmail: newProfessor.email }),
  });
  assert.equal(updated.status, 200);
  assert.equal((await socketClosed)[0], 1008);

  const moved = await repositories.conversations.findById(conversation.id);
  assert.equal(moved?.teacherEmail, newProfessor.email);
  assert.equal(moved?.teacherName, newProfessor.name);

  const newToken = (
    await loginService({ email: newProfessor.email, password })
  ).token;
  const list = await api<{ data: { id: string }[] }>(server.baseUrl, "/api/teacher/conversations", {
    token: newToken,
  });
  assert.ok(list.body.data.some((item) => item.id === conversation.id));
  const former = await api(server.baseUrl, `/api/teacher/conversations/${conversation.id}/messages`, {
    method: "POST",
    token: await login("profesor", teacherEmail),
    body: JSON.stringify({ text: "Still here?" }),
  });
  assert.equal(former.status, 403);

  // Even if a stale chat record points to the former teacher, the course
  // assignment remains the authority for reading and sending messages.
  await repositories.conversations.reassignTeacher(course.legacyId, teacherEmail, "Test profesor");
  const formerList = await api<{ data: { id: string }[] }>(server.baseUrl, "/api/teacher/conversations", {
    token: await login("profesor", teacherEmail),
  });
  assert.equal(formerList.body.data.some((item) => item.id === conversation.id), false);
  const staleRead = await api(server.baseUrl, `/api/teacher/conversations/${conversation.id}`, {
    token: await login("profesor", teacherEmail),
  });
  assert.equal(staleRead.status, 403);
  await repositories.conversations.reassignTeacher(course.legacyId, newProfessor.email, newProfessor.name);
});

test("closing a student account preserves academic and chat history", async () => {
  const adminToken = await login("admin", adminEmail);
  const student = await repositories.users.create({
    name: "Deletable Student",
    email: "deletable-student@example.test",
    role: "alumno",
    initials: "DS",
    passwordHash: await hashPassword("deletable-password-123"),
  });
  const enrollment = await repositories.enrollments.create({
    studentEmail: student.email,
    studentName: student.name,
    courseId,
    status: "Activo",
  });
  const conversation = await repositories.conversations.create({
    id: "cnv_deletable_test",
    courseId,
    studentEmail: student.email,
    studentName: student.name,
    teacherEmail,
    teacherName: "Test profesor",
    messages: [],
  });
  const socket = new WebSocket(server.baseUrl.replace(/^http:/, "ws:") + "/api/chat/socket",
    { origin: "http://localhost:3000" });
  await once(socket, "open");
  const ready = once(socket, "message");
  socket.send(JSON.stringify({ type: "subscribe",
    token: (await loginService({ email: student.email, password: "deletable-password-123" })).token,
    path: `/api/student/enrollments/${enrollment.id}/messages` }));
  assert.equal(JSON.parse(String((await ready)[0])).type, "ready");
  const socketClosed = once(socket, "close");

  const removed = await api(server.baseUrl, `/api/admin/users/${student.id}`, {
    method: "DELETE",
    token: adminToken,
  });
  assert.equal(removed.status, 204);
  assert.equal((await socketClosed)[0], 1008);
  const closed = await repositories.users.findById(student.id);
  assert.equal(closed?.status, "Suspendido");
  assert.ok(closed?.deletedAt);
  assert.ok(await repositories.enrollments.findById(enrollment.id));
  assert.ok(await repositories.conversations.findById(conversation.id));
});

test("login is rate limited after repeated invalid attempts", async () => {
  let limited = false;
  for (let attempt = 0; attempt < 25; attempt += 1) {
    const response = await api(server.baseUrl, "/api/auth/login", { method: "POST", headers: {
      "x-forwarded-for": `198.51.100.${attempt + 1}`,
    }, body: JSON.stringify({
      email: adminEmail, password: "invalid",
    }) });
    if (response.status === 429) limited = true;
  }
  assert.equal(limited, true);
});

test("checkout rolls back an order when enrollment persistence fails", async () => {
  const course = await repositories.courses.create({
    title: "Rollback Course", description: "Transaction failure test", priceCents: 45_000,
    duration: "Online", level: "Inicial", img: "https://example.test/rollback.jpg",
    professor: "Test profesor", professorEmail: teacherEmail, status: "published",
  });
  const originalCreate = repositories.enrollments.create.bind(repositories.enrollments);
  repositories.enrollments.create = async () => { throw new Error("Injected enrollment failure"); };
  try {
    const response = await api(server.baseUrl, "/api/checkout", {
      method: "POST", body: JSON.stringify({
        courseSlug: course.slug, nombre: "Rollback Student", email: "rollback@example.test",
        dni: "32123456",
      }),
    });
    assert.equal(response.status, 500);
    assert.equal((await repositories.orders.list()).some((order) => order.email === "rollback@example.test"), false);
    assert.equal(await repositories.enrollments.findByStudentAndCourse("rollback@example.test", course.legacyId), null);
  } finally {
    repositories.enrollments.create = originalCreate;
  }
});

test("an interrupted checkout resumes its order without duplicates or exposing another buyer's link", async () => {
  const course = await repositories.courses.create({
    title: "Interrupted Checkout Course", description: "Retry test", priceCents: 90_000,
    duration: "Online", level: "Inicial", img: "https://example.test/retry.jpg",
    professor: "Test profesor", professorEmail: teacherEmail, status: "published",
  });
  const input = { courseSlug: course.slug, nombre: "Interrupted Buyer",
    email: "interrupted@example.test", dni: "32123456" };
  const first = await checkoutService(input);
  const resumed = await checkoutService(input);
  assert.equal(resumed.order.id, first.order.id);
  assert.equal(resumed.enrollment?.id, first.enrollment?.id);
  assert.equal(resumed.payment.preferenceId, first.payment.preferenceId);
  assert.equal((await repositories.orders.list()).filter((order) => order.email === input.email).length, 1);
  await assert.rejects(checkoutService({ ...input, dni: "32999999" }),
    (error: unknown) => (error as { code?: string; message?: string }).code === "CHECKOUT_ACCOUNT_MISMATCH" &&
      (error as { message?: string }).message ===
        "No pudimos validar los datos ingresados. Revisá el correo y la contraseña utilizada para tu inscripción.");
  const adminToken = await login("admin", adminEmail);
  const teacherToken = await login("profesor", teacherEmail);
  const adminOrders = () => api<{ data: { id: string }[] }>(server.baseUrl,
    "/api/admin/orders", { headers: { Authorization: `Bearer ${adminToken}` } });
  assert.equal((await adminOrders()).body.data.some((item) => item.id === first.order.id), false);
  assert.equal((await repositories.conversations.findByStudentAndCourse(input.email, course.legacyId)), null);
  const teacherStudents = await api<{ data: { email: string }[] }>(server.baseUrl,
    `/api/teacher/courses/${course.legacyId}/students`,
    { headers: { Authorization: `Bearer ${teacherToken}` } });
  assert.equal(teacherStudents.body.data.some((item) => item.email === input.email), false);
  await applyOrderTransition({ reference: first.order.externalReference!, status: "Rechazado",
    source: "mercadopago", providerEventId: "retry-rejected", providerPaymentId: "1234567001",
    paymentStatus: "rejected", reason: "Mercado Pago: rejected" });
  assert.equal((await repositories.enrollments.findByStudentAndCourse(input.email, course.legacyId))?.status,
    "Pendiente");
  assert.equal((await adminOrders()).body.data.some((item) => item.id === first.order.id), false);
  assert.equal((await checkoutService(input)).order.id, first.order.id);
  await applyOrderTransition({ reference: first.order.externalReference!, status: "Pagado",
    source: "mercadopago", providerEventId: "retry-paid", providerPaymentId: "1234567002",
    paymentStatus: "approved", reason: "Mercado Pago: approved" });
  assert.equal((await adminOrders()).body.data.filter((item) => item.id === first.order.id).length, 1);
});

test("a five-minute deadline expires the link and prevents a late payment from creating access", async () => {
  const course = await repositories.courses.create({
    title: "Five Minute Checkout Course", description: "Payment deadline test", priceCents: 60_000,
    duration: "Online", level: "Inicial", img: "https://example.test/deadline.jpg",
    professor: "Test profesor", professorEmail: teacherEmail, status: "published",
  });
  const email = "late-five-minute-buyer@example.test";
  const input = { courseSlug: course.slug, nombre: "Late Buyer", email, dni: "32123456" };
  const deadline = new Date(Date.now() - 60_000).toISOString();
  const order = await repositories.orders.create({
    id: "ord_five_minute_deadline", externalReference: "REF-FIVE-MINUTE-DEADLINE",
    alumno: input.nombre, email, dniPasswordHash: await hashPassword(input.dni),
    curso: course.title, courseSlug: course.slug, courseId: course.legacyId,
    monto: course.price, montoCents: course.priceCents, fecha: "01/01/2026",
    metodo: "Mercado Pago", estado: "Pendiente", createdAt: new Date(Date.now() - 6 * 60_000).toISOString(),
    paymentProvider: "mercadopago", preferenceId: "pref_five_minute_deadline",
    paymentUrl: "https://www.mercadopago.com.ar/checkout/test", paymentExpiresAt: deadline,
  });
  await repositories.enrollments.create({
    studentEmail: email, studentName: input.nombre, courseId: course.legacyId, status: "Pendiente",
  });
  assert.equal((await api<{ data: { estado: string; paymentUrl?: string } }>(server.baseUrl,
    `/api/orders/${order.externalReference}?email=${email}`)).body.data.estado, "Vencido");
  assert.ok((await repositories.orders.expireDue(new Date().toISOString())) >= 1);
  assert.equal((await repositories.orders.findByReference(order.id))?.estado, "Vencido");
  await assert.rejects(checkoutService(input),
    (error: unknown) => (error as { status?: number }).status === 409);
  await applyOrderTransition({ reference: order.externalReference, status: "Pagado",
    source: "mercadopago", providerEventId: "five-minute-late-payment",
    providerPaymentId: "1234567803", paymentStatus: "approved",
    approvedAt: new Date().toISOString(), reason: "Pago tardío" });
  const lateOrder = await repositories.orders.findByReference(order.id);
  assert.equal(lateOrder?.estado, "Pagado");
  assert.equal(lateOrder?.fulfillmentIssue, "payment_expired");
  assert.equal(await repositories.users.findByEmail(email), null);
  assert.equal((await repositories.enrollments.findByStudentAndCourse(email, course.legacyId))?.status,
    "Pendiente");

  const earlyEmail = "on-time-five-minute-buyer@example.test";
  const early = await repositories.orders.create({ ...order,
    id: "ord_on_time_deadline", externalReference: "REF-ON-TIME-DEADLINE",
    email: earlyEmail, estado: "Pendiente",
  });
  await repositories.enrollments.create({
    studentEmail: earlyEmail, studentName: input.nombre, courseId: course.legacyId, status: "Pendiente",
  });
  await repositories.orders.expireDue(new Date().toISOString());
  await applyOrderTransition({ reference: early.externalReference, status: "Pagado",
    source: "mercadopago", providerEventId: "five-minute-on-time-payment",
    providerPaymentId: "1234567804", paymentStatus: "approved",
    approvedAt: new Date(Date.parse(deadline) - 1_000).toISOString(), reason: "Pago dentro del plazo" });
  assert.equal((await repositories.orders.findByReference(early.id))?.fulfillmentIssue, undefined);
  assert.equal((await repositories.enrollments.findByStudentAndCourse(earlyEmail, course.legacyId))?.status,
    "Activo");
  assert.ok(await repositories.users.findByEmail(earlyEmail));
});

test("an existing student keeps paid courses but does not see an unpaid second course", async () => {
  const course = await repositories.courses.create({
    title: "Unpaid Second Course", description: "Pending access test", priceCents: 60_000,
    duration: "Online", level: "Inicial", img: "https://example.test/unpaid.jpg",
    professor: "Test profesor", professorEmail: teacherEmail, status: "published",
  });
  const pending = await repositories.enrollments.create({
    studentEmail, studentName: "Test alumno", courseId: course.legacyId, status: "Pendiente",
  });
  const student = await repositories.users.findByEmail(studentEmail);
  assert.ok(student);
  const visible = await listStudentEnrollments(student);
  assert.ok(visible.some((item) => item.id === enrollmentId));
  assert.equal(visible.some((item) => item.id === pending.id), false);
});

test("a paid student buys a second course with the same DNI after an administrator resets the password", async () => {
  const email = "second-course-buyer@example.test";
  const dni = "28123456";
  const courses = [];
  for (const title of ["First Paid Course", "Second Paid Course"]) {
    courses.push(await repositories.courses.create({
      title, description: "Second course checkout test", priceCents: 80_000,
      duration: "Online", level: "Inicial", img: "https://example.test/second-course.jpg",
      professor: "Test profesor", professorEmail: teacherEmail, status: "published",
    }));
  }
  const input = (courseSlug: string) => ({
    courseSlug, nombre: "Second Course Buyer", email, dni,
  });
  const first = await checkoutService(input(courses[0]!.slug));
  assert.equal(await repositories.users.findByEmail(email), null);
  await applyOrderTransition({ reference: first.order.externalReference!,
    status: "Pagado", source: "mercadopago", providerEventId: "second-course-first-paid",
    providerPaymentId: "1234567801", paymentStatus: "approved", reason: "Pago confirmado" });
  const account = await repositories.users.findByEmail(email);
  assert.ok(account?.studentDniHash);
  assert.equal(await verifyPassword(dni, account.studentDniHash), true);
  const adminToken = await login("admin", adminEmail);
  const reset = await api(server.baseUrl, `/api/admin/users/${account.id}`, {
    method: "PATCH", token: adminToken,
    body: JSON.stringify({ password: "new-login-password-123" }),
  });
  assert.equal(reset.status, 200);
  const studentSession = await loginService({ email, password: "new-login-password-123" });
  const mismatch = await api(server.baseUrl, "/api/checkout", {
    method: "POST", token: studentSession.token,
    body: JSON.stringify({ ...input(courses[1]!.slug), dni: "28999999" }),
  });
  assert.equal(mismatch.status, 403);
  assert.equal((mismatch.body as { error: { code: string; message: string } }).error.code, "CHECKOUT_ACCOUNT_MISMATCH");
  const mismatchMessage = (mismatch.body as { error: { message: string } }).error.message;
  assert.equal(mismatchMessage,
    "No pudimos validar los datos ingresados. Revisá el correo y la contraseña utilizada para tu inscripción.");
  assert.doesNotMatch(mismatchMessage, /existe|no existe|otro correo/i);

  const second = await checkoutService(input(courses[1]!.slug));
  assert.equal((await repositories.users.findByEmail(email))?.id, account.id);
  assert.equal((await repositories.enrollments.listByStudent(email)).length, 2);
  await applyOrderTransition({ reference: second.order.externalReference!,
    status: "Pagado", source: "mercadopago", providerEventId: "second-course-second-paid",
    providerPaymentId: "1234567802", paymentStatus: "approved", reason: "Pago confirmado" });
  assert.equal((await repositories.users.findByEmail(email))?.id, account.id);
  assert.equal((await repositories.enrollments.listByStudent(email)).filter(
    (enrollment) => enrollment.status === "Activo").length, 2);
  await assert.rejects(checkoutService(input(courses[1]!.slug)),
    (error: unknown) => (error as { status?: number }).status === 409);
  assert.equal((await repositories.orders.list()).filter((order) => order.email === email).length, 2);
});

test("the same DNI under another email creates a separate student account", async () => {
  const course = await repositories.courses.create({
    title: "Shared DNI Course", description: "Distinct email identity test", priceCents: 80_000,
    duration: "Online", level: "Inicial", img: "https://example.test/shared-dni.jpg",
    professor: "Test profesor", professorEmail: teacherEmail, status: "published",
  });
  const dni = "29234567";
  const emails = ["first-shared-dni@example.test", "second-shared-dni@example.test"];
  for (const email of emails) {
    const purchase = await checkoutService({ courseSlug: course.slug, nombre: "Test Alumno", email, dni });
    await applyOrderTransition({ reference: purchase.order.externalReference!,
      status: "Pagado", source: "mercadopago", providerEventId: `shared-dni-${email}`,
      providerPaymentId: email === emails[0] ? "1234567811" : "1234567812",
      paymentStatus: "approved", reason: "Pago confirmado" });
  }
  const first = await repositories.users.findByEmail(emails[0]!);
  const second = await repositories.users.findByEmail(emails[1]!);
  assert.ok(first && second);
  assert.notEqual(first.id, second.id);
  assert.equal((await repositories.enrollments.findByStudentAndCourse(emails[0]!, course.legacyId))?.status, "Activo");
  assert.equal((await repositories.enrollments.findByStudentAndCourse(emails[1]!, course.legacyId))?.status, "Activo");
});

test("checkout rejects an unavailable account without revealing its existence", async () => {
  const course = await repositories.courses.create({
    title: "Unavailable Account Course", description: "Account error message test", priceCents: 10_000,
    duration: "Online", level: "Inicial", img: "https://example.test/unavailable.jpg",
    professor: "Test profesor", professorEmail: teacherEmail, status: "published",
  });
  const message = "No pudimos procesar la inscripción con los datos ingresados. Contactá al Estudio.";
  await assert.rejects(
    checkoutService({ courseSlug: course.slug, nombre: "Test profesor", email: teacherEmail, dni: "30123456" }),
    (error: unknown) => {
      const failure = error as { status?: number; code?: string; message?: string };
      return failure.status === 403 && failure.code === "CHECKOUT_ACCOUNT_UNAVAILABLE" &&
        failure.message === message && failure.message.includes(teacherEmail) === false;
    },
  );
});

test("a second pending checkout cannot bind another DNI to the same email", async () => {
  const email = "pending-identity@example.test";
  const firstDni = "31123456";
  const secondDni = "31999999";
  const courses = [];
  for (const title of ["Identity first course", "Identity second course"]) {
    courses.push(await repositories.courses.create({
      title, description: "Identity binding test", priceCents: 10_000,
      duration: "Online", level: "Inicial", img: "https://example.test/identity.jpg",
      professor: "Test profesor", professorEmail: teacherEmail, status: "published",
    }));
  }
  const first = await checkoutService({ courseSlug: courses[0]!.slug, nombre: "Alumno Prueba", email, dni: firstDni });
  await assert.rejects(
    checkoutService({ courseSlug: courses[1]!.slug, nombre: "Alumno Prueba", email, dni: secondDni }),
    (error: unknown) => (error as { code?: string }).code === "CHECKOUT_ACCOUNT_MISMATCH",
  );

  // Model an older concurrent checkout that was already persisted before the
  // first account existed; fulfillment must still reject its different DNI.
  const original = await repositories.orders.findByReference(first.order.externalReference!);
  assert.ok(original);
  const competing = await repositories.orders.create({
    ...original, id: "ord_identity_competing", externalReference: "RB-IDENTITY-COMPETING",
    courseId: courses[1]!.legacyId, courseSlug: courses[1]!.slug, curso: courses[1]!.title,
    dniPasswordHash: await hashPassword(secondDni), dniBinding: dniBinding(email, secondDni),
  });
  await applyOrderTransition({ reference: first.order.externalReference!, status: "Pagado",
    source: "mercadopago", providerEventId: "identity-first", providerPaymentId: "9123456781",
    paymentStatus: "approved", reason: "Pago confirmado" });
  await applyOrderTransition({ reference: competing.externalReference, status: "Pagado",
    source: "mercadopago", providerEventId: "identity-second", providerPaymentId: "9123456782",
    paymentStatus: "approved", reason: "Pago confirmado" });
  assert.equal((await repositories.orders.findByReference(competing.externalReference))?.fulfillmentIssue,
    "identity_mismatch");
  assert.equal(await repositories.enrollments.findByStudentAndCourse(email, courses[1]!.legacyId), null);
  const account = await repositories.users.findByEmail(email);
  assert.ok(account);
  assert.equal(await verifyPassword(firstDni, account.studentDniHash!), true);
  assert.equal(JSON.stringify(first).includes(firstDni), false);
});

test("a payment cannot activate a suspended account created after checkout", async () => {
  const email = "suspended-after-checkout@example.test";
  const course = await repositories.courses.create({
    title: "Suspended account checkout", description: "Payment timing test", priceCents: 10_000,
    duration: "Online", level: "Inicial", img: "https://example.test/suspended.jpg",
    professor: "Test profesor", professorEmail: teacherEmail, status: "published",
  });
  const purchase = await checkoutService({ courseSlug: course.slug, nombre: "Alumno Prueba",
    email, dni: "33123456" });
  await repositories.users.create({ name: "Alumno Prueba", email, role: "alumno",
    status: "Suspendido", initials: "AP", passwordHash: await hashPassword("33123456") });
  await applyOrderTransition({ reference: purchase.order.externalReference!, status: "Pagado",
    source: "mercadopago", providerEventId: "suspended-after-checkout",
    providerPaymentId: "9123456783", paymentStatus: "approved", reason: "Pago confirmado" });
  assert.equal((await repositories.orders.findByReference(purchase.order.externalReference!))?.fulfillmentIssue,
    "account_unavailable");
  assert.equal((await repositories.enrollments.findByStudentAndCourse(email, course.legacyId))?.status,
    "Pendiente");
});

test("simultaneous checkout requests return the same pending order and payment link", async () => {
  const course = await repositories.courses.create({
    title: "Simultaneous Checkout Course", description: "Double submit test", priceCents: 80_000,
    duration: "Online", level: "Inicial", img: "https://example.test/double-submit.jpg",
    professor: "Test profesor", professorEmail: teacherEmail, status: "published",
  });
  let arrivals = 0;
  let release!: () => void;
  const bothStarted = new Promise<void>((resolve) => { release = resolve; });
  setPaymentGatewayForTests({
    ...checkoutGateway,
    async createPreference(input) {
      arrivals += 1;
      if (arrivals === 2) release();
      await bothStarted;
      return checkoutGateway.createPreference(input);
    },
  });
  try {
    const input = { courseSlug: course.slug, nombre: "Double Submit Buyer",
      email: "double-submit@example.test", dni: "29123456" };
    const results = await Promise.all([checkoutService(input), checkoutService(input)]);
    assert.equal(results[0]?.order.id, results[1]?.order.id);
    assert.equal(results[0]?.enrollment?.id, results[1]?.enrollment?.id);
    assert.equal(results[0]?.payment.preferenceId, results[1]?.payment.preferenceId);
    assert.equal(results[0]?.payment.url, results[1]?.payment.url);
    assert.equal((await repositories.orders.list()).filter((order) => order.email === input.email).length, 1);
    assert.equal((await repositories.enrollments.listByStudent(input.email)).length, 1);
  } finally {
    setPaymentGatewayForTests(checkoutGateway);
  }
});

test("returning from Mercado Pago verifies the payment and activates the order without a webhook", async () => {
  const course = await repositories.courses.create({
    title: "Return Payment Course", description: "Return flow test", priceCents: 45_000,
    duration: "Online", level: "Inicial", img: "https://example.test/return.jpg",
    professor: "Test profesor", professorEmail: teacherEmail, status: "published",
  });
  let reference = "";
  let payment: PaymentSnapshot = {
    id: "987654321", externalReference: "", status: "approved", statusDetail: "accredited",
    amountCents: 45_000, currency: "ARS",
  };
  setPaymentGatewayForTests({
    async createPreference(input) {
      reference = input.reference;
      return { id: "pref-return", url: "https://www.mercadopago.com.ar/checkout/test" };
    },
    async getPayment() { return { ...payment, externalReference: payment.externalReference || reference }; },
    async findPaymentsByReference() { return [payment.id]; },
  });
  try {
    const buyerEmail = "return-buyer@example.test";
    const checkout = await api<{ data: { order: { id: string } } }>(server.baseUrl, "/api/checkout", {
      method: "POST", body: JSON.stringify({ courseSlug: course.slug, nombre: "Return Buyer",
        email: buyerEmail, dni: "33123456" }),
    });
    assert.equal(checkout.status, 201);
    const orderId = checkout.body.data.order.id;
    const reconcile = (email = buyerEmail, paymentId = payment.id) => api<{ data: { estado: string } }>(
      server.baseUrl, `/api/orders/${encodeURIComponent(reference)}/reconcile`, {
        method: "POST", body: JSON.stringify({ email, paymentId }),
      },
    );
    assert.equal((await reconcile("other@example.test")).status, 404);
    payment = { ...payment, amountCents: 1 };
    assert.equal((await reconcile()).status, 400);
    payment = { ...payment, amountCents: 45_000, externalReference: "wrong-reference" };
    assert.equal((await reconcile()).status, 400);
    payment = { ...payment, externalReference: "" };
    assert.equal((await reconcile(buyerEmail, "bad-id")).status, 400);
    payment = { ...payment, status: "rejected", statusDetail: "cc_rejected_other_reason" };
    assert.equal((await reconcile()).body.data.estado, "Rechazado");
    assert.equal((await repositories.orders.findByReference(orderId))?.paymentId, undefined);
    payment = { ...payment, id: "987654322", status: "approved", statusDetail: "accredited" };
    const withoutPaymentId = await api<{ data: { estado: string } }>(server.baseUrl,
      `/api/orders/${encodeURIComponent(reference)}/reconcile`, {
        method: "POST", body: JSON.stringify({ email: buyerEmail }),
      });
    assert.equal(withoutPaymentId.status, 200);
    assert.equal(withoutPaymentId.body.data.estado, "Pagado");
    assert.equal((await reconcile()).body.data.estado, "Pagado");
    const legacyReturn = await api<{ data: { estado: string } }>(server.baseUrl,
      `/api/orders/${encodeURIComponent(reference)}/reconcile`, {
        method: "POST", body: JSON.stringify({ paymentId: payment.id }),
      });
    assert.equal(legacyReturn.status, 200);
    assert.equal(legacyReturn.body.data.estado, "Pagado");
    assert.equal((await api(server.baseUrl, `/api/orders/${encodeURIComponent(reference)}/reconcile`, {
      method: "POST", body: JSON.stringify({}),
    })).status, 404);
    assert.equal((await repositories.paymentEvents.listByOrder(orderId)).length, 2);
    assert.equal((await repositories.enrollments.findByStudentAndCourse(buyerEmail, course.legacyId))?.status, "Activo");
    assert.ok(await repositories.users.findByEmail(buyerEmail));
  } finally {
    setPaymentGatewayForTests(checkoutGateway);
  }
});

test("signed Mercado Pago events activate once, reject a wrong amount, and revoke on refund", async () => {
  const course = await repositories.courses.create({
    title: "Payment Course", description: "Verified gateway test", priceCents: 123_400,
    duration: "Online", level: "Inicial", img: "https://example.test/payment.jpg",
    professor: "Test profesor", professorEmail: teacherEmail, status: "published",
    accessDays: 30,
  });
  const secret = "test-webhook-secret-for-payment-flow";
  const paymentId = "123456789";
  let reference = "";
  let payment: PaymentSnapshot = {
    id: paymentId, externalReference: "", status: "approved", statusDetail: "accredited",
    amountCents: 123_400, currency: "ARS",
  };
  setPaymentGatewayForTests({
    async createPreference(input) {
      reference = input.reference;
      assert.equal(input.priceCents, course.priceCents);
      return { id: "pref-test", url: "https://www.mercadopago.com.ar/checkout/test" };
    },
    async getPayment(id) { return { ...payment, id, externalReference: payment.externalReference || reference }; },
  }, secret);
  try {
    assert.equal((await api(server.baseUrl, "/api/checkout", { method: "POST", body: JSON.stringify({
      courseSlug: course.slug, nombre: "Payment Student", email: "payment@example.test",
      dni: "33123456", priceCents: 1,
    }) })).status, 400);
    const checkout = await api<{ data: { order: { id: string }; payment: { url: string } } }>(
      server.baseUrl, "/api/checkout", { method: "POST", body: JSON.stringify({
        courseSlug: course.slug, nombre: "Payment Student", email: "payment@example.test",
        dni: "33123456",
      }) },
    );
    assert.equal(checkout.status, 201);
    assert.equal(checkout.body.data.payment.url, "https://www.mercadopago.com.ar/checkout/test");
    const orderId = checkout.body.data.order.id;
    assert.equal((await repositories.orders.findByReference(orderId))?.montoCents, 123_400);
    assert.equal(await repositories.users.findByEmail("payment@example.test"), null);
    const notify = async (eventId: string, signatureValid = true, requestedPaymentId = paymentId,
      timestamp = Date.now()) => {
      const requestId = `request-${eventId}`;
      const ts = String(timestamp);
      const manifest = `id:${requestedPaymentId};request-id:${requestId};ts:${ts};`;
      const hash = createHmac("sha256", secret).update(manifest).digest("hex");
      return api(server.baseUrl, `/api/payments/mercadopago/webhook?data.id=${requestedPaymentId}`, {
        method: "POST", headers: {
          "x-request-id": requestId,
          "x-signature": `ts=${ts},v1=${signatureValid ? hash : "0".repeat(64)}`,
        },
        body: JSON.stringify({ id: eventId, type: "payment", data: { id: requestedPaymentId } }),
      });
    };
    assert.equal((await notify("bad-signature", false)).status, 401);
    assert.equal((await notify("expired-signature", true, paymentId, Date.now() - 360_000)).status, 401);
    payment = { ...payment, amountCents: 1 };
    assert.equal((await notify("bad-amount")).status, 400);
    payment = { ...payment, amountCents: 123_400, currency: "USD" };
    assert.equal((await notify("bad-currency")).status, 400);
    payment = { ...payment, currency: "ARS", externalReference: "wrong-reference" };
    assert.equal((await notify("bad-reference")).status, 404);
    assert.equal(await repositories.users.findByEmail("payment@example.test"), null);
    payment = { ...payment, externalReference: "" };
    const originalEventCreate = repositories.paymentEvents.create.bind(repositories.paymentEvents);
    repositories.paymentEvents.create = async () => { throw new Error("Injected event failure"); };
    try {
      assert.equal((await notify("approved")).status, 500);
      assert.equal((await repositories.orders.findByReference(orderId))?.estado, "Pendiente");
      assert.equal(await repositories.users.findByEmail("payment@example.test"), null);
    } finally {
      repositories.paymentEvents.create = originalEventCreate;
    }
    assert.equal((await notify("approved")).status, 200);
    assert.equal((await notify("approved")).status, 200);
    assert.equal((await repositories.orders.findByReference(orderId))?.estado, "Pagado");
    const adminToken = await login("admin", adminEmail);
    assert.equal((await api(server.baseUrl, `/api/admin/orders/${orderId}`, {
      method: "PATCH", token: adminToken,
      body: JSON.stringify({ estado: "Reembolsado", motivo: "Intento manual inválido" }),
    })).status, 400);
    assert.equal((await repositories.enrollments.findByStudentAndCourse("payment@example.test", course.legacyId))?.status, "Activo");
    const paidEnrollment = await repositories.enrollments.findByStudentAndCourse("payment@example.test", course.legacyId);
    assert.ok(paidEnrollment?.expiresAt);
    const accessMs = Date.parse(paidEnrollment!.expiresAt!) - Date.now();
    assert.ok(accessMs > 29 * 86_400_000 && accessMs <= 30 * 86_400_000);
    assert.equal((await repositories.enrollments.listAll()).filter((item) =>
      item.studentEmail === "payment@example.test" && item.courseId === course.legacyId).length, 1);
    assert.ok(await repositories.users.findByEmail("payment@example.test"));
    assert.equal((await repositories.paymentEvents.listByOrder(orderId)).length, 1);
    // A different attempt can reach the transaction after the paid attempt
    // wins; it must not revoke the enrollment even if its webhook was valid.
    assert.equal(await applyOrderTransition({
      reference, status: "Reembolsado", source: "mercadopago",
      providerEventId: "other-attempt-refund", providerPaymentId: "999999999",
      paymentStatus: "refunded", reason: "Otro intento reembolsado",
    }), null);
    assert.equal((await repositories.orders.findByReference(orderId))?.estado, "Pagado");
    assert.equal((await repositories.enrollments.findByStudentAndCourse("payment@example.test", course.legacyId))?.status, "Activo");
    assert.equal((await repositories.paymentEvents.listByOrder(orderId)).length, 1);
    payment = { ...payment, status: "in_mediation", statusDetail: "pending" };
    assert.equal((await notify("disputed")).status, 200);
    assert.equal((await repositories.orders.findByReference(orderId))?.estado, "En disputa");
    assert.equal((await repositories.enrollments.findByStudentAndCourse("payment@example.test", course.legacyId))?.status, "Revocado");
    payment = { ...payment, status: "approved", statusDetail: "accredited" };
    assert.equal((await notify("resolved-in-favor")).status, 200);
    assert.equal((await repositories.orders.findByReference(orderId))?.estado, "Pagado");
    assert.equal((await repositories.enrollments.findByStudentAndCourse("payment@example.test", course.legacyId))?.status, "Activo");
    payment = { ...payment, status: "refunded", statusDetail: "refunded" };
    assert.equal((await notify("unrelated-refund", true, "999999999")).status, 200);
    assert.equal((await repositories.orders.findByReference(orderId))?.estado, "Pagado");
    assert.equal((await notify("refunded")).status, 200);
    assert.equal((await repositories.orders.findByReference(orderId))?.estado, "Reembolsado");
    assert.equal((await repositories.enrollments.findByStudentAndCourse("payment@example.test", course.legacyId))?.status, "Revocado");
    payment = { ...payment, status: "approved", statusDetail: "accredited" };
    assert.equal((await notify("late-approved")).status, 200);
    assert.equal((await repositories.orders.findByReference(orderId))?.estado, "Reembolsado");
  } finally {
    setPaymentGatewayForTests(checkoutGateway);
  }
});

test("manual confirmation repairs an old order without an enrollment and audits the actor", async () => {
  const course = await repositories.courses.create({
    title: "Legacy Order Course", description: "Order recovery test", priceCents: 80_000,
    duration: "Online", level: "Inicial", img: "https://example.test/legacy-order.jpg",
    professor: "Test profesor", professorEmail: teacherEmail, status: "published",
  });
  const orderId = "ord_legacy_without_enrollment";
  await repositories.orders.create({
    id: orderId, externalReference: "RB-LEGACY-MISSING", alumno: "Legacy Buyer",
    email: "legacy-buyer@example.test", dniPasswordHash: await hashPassword("34123456"),
    curso: course.title, courseSlug: course.slug, courseId: course.legacyId,
    monto: course.price, montoCents: course.priceCents, fecha: "05/11/2026",
    metodo: "Pago manual", estado: "Pendiente", createdAt: new Date().toISOString(),
    paymentProvider: "manual",
  });
  const token = await login("admin", adminEmail);
  const result = await api(server.baseUrl, `/api/admin/orders/${orderId}`, {
    method: "PATCH", token,
    body: JSON.stringify({ estado: "Pagado", motivo: "Transferencia histórica verificada" }),
  });
  assert.equal(result.status, 200);
  assert.equal((await repositories.enrollments.findByStudentAndCourse("legacy-buyer@example.test", course.legacyId))?.status, "Activo");
  assert.equal((await repositories.users.findByEmail("legacy-buyer@example.test"))?.role, "alumno");
  assert.equal((await repositories.paymentEvents.listByOrder(orderId))[0]?.actorId,
    (await repositories.users.findByEmail(adminEmail))?.id);
});
