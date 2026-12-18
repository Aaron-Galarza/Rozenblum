import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import mongoose from "mongoose";
import { setBusinessClockForTests } from "../lib/business-clock.js";
import { hashPassword } from "../lib/password.js";
import { AccessPeriodModel, EnrollmentModel, OrderModel, PaymentEventModel } from "../models/index.js";
import { setRepositoriesForTests } from "../repositories/index.js";
import { createMongooseRepositories } from "../repositories/mongoose.js";
import { archiveDueCourses } from "../services/course-archive.js";
import { setPaymentGatewayForTests, type PaymentSnapshot } from "../services/mercadopago.js";
import { applyOrderTransition } from "../services/order-transitions.js";
import { api, startTestServer } from "./helpers.js";
import type { EnrollmentDTO } from "@rozenblum/shared";

test("controlled business time preserves independent periods and previously archived courses", async () => {
  const uri = process.env.ISOLATED_MONGO_URI;
  assert.equal(uri, "mongodb://127.0.0.1:27028/?replicaSet=rs0&directConnection=true");
  const databaseName = `rozenblum_clock_${randomUUID().replaceAll("-", "")}`;
  await mongoose.connect(uri, { dbName: databaseName });
  let server = await startTestServer();
  const previousFlag = process.env.ROZENBLUM_ACCESS_PERIODS_EXPERIMENT;
  const previousCreation = process.env.ROZENBLUM_ON_DEMAND_COURSE_CREATION;
  const previousSales = process.env.ROZENBLUM_ON_DEMAND_SALES;
  let now = Date.parse("2027-01-10T12:00:00.000Z");
  setBusinessClockForTests(() => now);
  try {
    process.env.ROZENBLUM_ACCESS_PERIODS_EXPERIMENT = "1";
    process.env.ROZENBLUM_ON_DEMAND_COURSE_CREATION = "true";
    process.env.ROZENBLUM_ON_DEMAND_SALES = "true";
    const repos = createMongooseRepositories();
    setRepositoriesForTests(repos);
    await Promise.all([AccessPeriodModel.init(), EnrollmentModel.init(), OrderModel.init(), PaymentEventModel.init()]);
    await repos.users.create({ name: "Admin", email: "admin@clock.test", role: "admin", initials: "AD", passwordHash: await hashPassword("admin-password") });
    await repos.users.create({ name: "Teacher", email: "teacher@clock.test", role: "profesor", initials: "TE", passwordHash: await hashPassword("teacher-password") });
    const login = async (email: string, password: string) => {
      const result = await api<{ data: { token: string } }>(server.baseUrl, "/api/auth/login", { method: "POST", body: JSON.stringify({ email, password }) });
      assert.equal(result.status, 200);
      return result.body.data.token;
    };
    const admin = await login("admin@clock.test", "admin-password");
    process.env.ROZENBLUM_ON_DEMAND_COURSE_CREATION = "false";
    process.env.ROZENBLUM_ON_DEMAND_SALES = "false";
    delete process.env.ROZENBLUM_ACCESS_PERIODS_EXPERIMENT;
    const disabled = await api<{ data: { capabilities: { onDemandCourseCreation: boolean; onDemandSales: boolean; paymentReconciliations: boolean } } }>(server.baseUrl, "/api/admin/overview", { token: admin });
    assert.equal(disabled.body.data.capabilities.onDemandCourseCreation, false);
    assert.equal(disabled.body.data.capabilities.onDemandSales, false);
    assert.equal(disabled.body.data.capabilities.paymentReconciliations, true);
    process.env.ROZENBLUM_ACCESS_PERIODS_EXPERIMENT = "1";
    process.env.NODE_ENV = "production";
    try {
      const production = await api<{ data: { capabilities: { onDemandCourseCreation: boolean; onDemandSales: boolean } } }>(server.baseUrl, "/api/admin/overview", { token: admin });
      assert.equal(production.body.data.capabilities.onDemandCourseCreation, false);
      assert.equal(production.body.data.capabilities.onDemandSales, false);
    } finally {
      process.env.NODE_ENV = "test";
    }
    process.env.ROZENBLUM_ON_DEMAND_COURSE_CREATION = "true";
    process.env.ROZENBLUM_ON_DEMAND_SALES = "true";
    const created = await api<{ data: { id: number } }>(server.baseUrl, "/api/admin/courses", { method: "POST", token: admin,
      body: JSON.stringify({ title: "Curso reloj", description: "Curso de prueba", priceCents: 10000, duration: "Online", level: "Inicial",
        professorEmail: "teacher@clock.test", lifecycle: "on-demand", accessDurationMonths: 3,
        img: "https://res.cloudinary.com/test-cloud/image/upload/v1/Rozenblum/courses/test.jpg" }) });
    assert.equal(created.status, 201);
    const course = await repos.courses.findById(created.body.data.id);
    assert.ok(course);
    assert.equal(course.expiresOn, undefined);
    const modules = [{ id: 1, title: "Módulo", position: 0, lessons: [{ id: "lesson-1", title: "Lección", type: "doc" as const, position: 0, content: [] }] }];
    await repos.courses.saveModules(course.legacyId, modules, course.revision ?? 0);
    assert.equal((await api(server.baseUrl, `/api/admin/courses/${course.legacyId}`, { method: "PATCH", token: admin, body: JSON.stringify({ status: "published" }) })).status, 200);

    const preferences = new Map<string, { reference: string; priceCents: number }>();
    const payments = new Map<string, PaymentSnapshot>();
    setPaymentGatewayForTests({
      async createPreference(input) {
        preferences.set(input.reference, input);
        return { id: `pref-${input.reference}`, url: "https://www.mercadopago.com.ar/checkout/test" };
      },
      async getPayment(id) { const payment = payments.get(id); assert.ok(payment); return payment; },
    });
    const buy = async (slug: string, email: string, dni: string, paymentId: string) => {
      const response = await api<{ data: { order: { id: string } } }>(server.baseUrl, "/api/checkout", { method: "POST",
        body: JSON.stringify({ courseSlug: slug, nombre: "Alumno reloj", email, dni }) });
      assert.equal(response.status, 201, JSON.stringify(response.body));
      const order = await repos.orders.findByReference(response.body.data.order.id);
      assert.ok(order?.externalReference);
      const preference = preferences.get(order.externalReference);
      assert.ok(preference);
      payments.set(paymentId, { id: paymentId, externalReference: order.externalReference, status: "approved", statusDetail: "accredited",
        amountCents: preference.priceCents, currency: "ARS", approvedAt: new Date(now).toISOString() });
      const confirmed = await api(server.baseUrl, `/api/orders/${order.id}/reconcile`, { method: "POST", body: JSON.stringify({ email, paymentId }) });
      assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
      assert.equal((await repos.orders.findByReference(order.id))?.estado, "Pagado");
      const period = await repos.accessPeriods.findByOrder(order.id);
      assert.ok(period);
      return { order, period };
    };
    const a = await buy(course.slug, "a@clock.test", "33123456", "101");
    assert.equal(a.period.activatedAt, "2027-01-10T12:00:00.000Z");
    assert.equal(a.period.expiresAt, "2027-04-10T12:00:00.000Z");
    const enrollmentA = await repos.enrollments.findByStudentAndCourse("a@clock.test", course.legacyId);
    assert.ok(enrollmentA);
    const tokenA = await login("a@clock.test", "33123456");
    // Commercial rollback must survive an API restart under production-equivalent
    // settings without invalidating persisted rights or pending provider orders.
    const pendingResponse = await api<{ data: { order: { id: string } } }>(server.baseUrl, "/api/checkout", { method: "POST",
      body: JSON.stringify({ courseSlug: course.slug, nombre: "Alumno pendiente", email: "pending@clock.test", dni: "33123460" }) });
    assert.equal(pendingResponse.status, 201);
    const pendingOrder = await repos.orders.findByReference(pendingResponse.body.data.order.id);
    assert.ok(pendingOrder?.externalReference);
    const pendingPreference = preferences.get(pendingOrder.externalReference);
    assert.ok(pendingPreference);
    payments.set("105", { id: "105", externalReference: pendingOrder.externalReference,
      status: "approved", statusDetail: "accredited", amountCents: pendingPreference.priceCents, currency: "ARS", approvedAt: new Date(now).toISOString() });
    process.env.ROZENBLUM_ON_DEMAND_COURSE_CREATION = "false";
    process.env.ROZENBLUM_ON_DEMAND_SALES = "false";
    process.env.NODE_ENV = "production";
    await server.close();
    server = await startTestServer();
    assert.equal((await api(server.baseUrl, "/api/checkout", { method: "POST", body: JSON.stringify({ courseSlug: course.slug,
      nombre: "Nuevo alumno", email: "new@clock.test", dni: "33123461" }) })).status, 403);
    const blockedCreation = await api(server.baseUrl, "/api/admin/courses", { method: "POST", token: admin,
      body: JSON.stringify({ title: "Curso no permitido", description: "No debe crearse", priceCents: 10000, duration: "Online", level: "Inicial",
        professorEmail: "teacher@clock.test", lifecycle: "on-demand", accessDurationMonths: 3 }) });
    assert.equal(blockedCreation.status, 403);
    const pendingConfirmation = await api(server.baseUrl, `/api/orders/${pendingOrder.id}/reconcile`, { method: "POST",
      body: JSON.stringify({ email: "pending@clock.test", paymentId: "105" }) });
    assert.equal(pendingConfirmation.status, 200, JSON.stringify(pendingConfirmation.body));
    const pendingEnrollment = await repos.enrollments.findByStudentAndCourse("pending@clock.test", course.legacyId);
    assert.ok(pendingEnrollment);
    const pendingPeriod = await repos.accessPeriods.findByOrder(pendingOrder.id);
    assert.ok(pendingPeriod);
    const stillEnabled = await api<{ data: EnrollmentDTO[] }>(server.baseUrl, "/api/student/enrollments", { token: await login("a@clock.test", "33123456") });
    assert.equal(stillEnabled.body.data[0]?.individualAccess?.state, "active");
    assert.equal((await api(server.baseUrl, "/api/admin/reconciliations", { token: admin })).status, 200);
    payments.set("105", { id: "105", externalReference: pendingOrder.externalReference, status: "refunded", statusDetail: "refunded",
      amountCents: pendingPreference.priceCents, currency: "ARS" });
    const refundResponse = await api(server.baseUrl, `/api/orders/${pendingOrder.id}/reconcile`, { method: "POST",
      body: JSON.stringify({ email: "pending@clock.test", paymentId: "105" }) });
    assert.equal(refundResponse.status, 200, JSON.stringify(refundResponse.body));
    assert.equal((await repos.accessPeriods.findByOrder(pendingOrder.id))?.status, "refunded");
    assert.equal((await repos.accessPeriods.findByOrder(a.order.id))?.status, "active");
    const pendingToken = await login("pending@clock.test", "33123460");
    assert.equal((await api(server.baseUrl, `/api/student/enrollments/${pendingEnrollment.id}`, { token: pendingToken })).status, 403);
    process.env.NODE_ENV = "test";
    process.env.ROZENBLUM_ON_DEMAND_COURSE_CREATION = "true";
    process.env.ROZENBLUM_ON_DEMAND_SALES = "true";
    await server.close();
    server = await startTestServer();
    const progress = await api(server.baseUrl, `/api/student/enrollments/${enrollmentA.id}/progress`, { method: "PATCH", token: tokenA,
      body: JSON.stringify({ lessonId: "lesson-1", completed: true }) });
    assert.equal(progress.status, 200);

    now = Date.parse("2027-02-20T12:00:00.000Z");
    const b = await buy(course.slug, "b@clock.test", "33123457", "102");
    assert.equal(b.period.activatedAt, "2027-02-20T12:00:00.000Z");
    assert.equal(b.period.expiresAt, "2027-05-20T12:00:00.000Z");
    const enrollmentB = await repos.enrollments.findByStudentAndCourse("b@clock.test", course.legacyId);
    assert.ok(enrollmentB);
    const tokenB = await login("b@clock.test", "33123457");
    const list = async (token: string) => {
      const response = await api<{ data: EnrollmentDTO[] }>(server.baseUrl, "/api/student/enrollments", { token });
      assert.equal(response.status, 200);
      assert.match(response.headers.get("cache-control") ?? "", /no-store/);
      return response.body.data;
    };
    assert.equal((await list(tokenA))[0]?.individualAccess?.expiresAt, a.period.expiresAt);
    assert.equal((await list(tokenB))[0]?.individualAccess?.expiresAt, b.period.expiresAt);
    delete process.env.ROZENBLUM_ACCESS_PERIODS_EXPERIMENT;
    assert.equal((await list(tokenB))[0]?.individualAccess?.state, "active");
    process.env.ROZENBLUM_ACCESS_PERIODS_EXPERIMENT = "1";

    // A pre-existing legacy course with an experimental period: archive is an
    // independent hard restriction, not a conversion to on-demand.
    const legacy = await repos.courses.create({ title: "Legacy archivado", description: "Curso legado", priceCents: 10000,
      duration: "Online", level: "Inicial", professor: "Teacher", professorEmail: "teacher@clock.test", status: "published",
      img: "https://example.test/legacy.jpg", expiresOn: "2027-03-31", accessDurationMonths: 3 });
    await repos.courses.saveModules(legacy.legacyId, modules, legacy.revision ?? 0);
    const old = await buy(legacy.slug, "old@clock.test", "33123458", "103");
    const oldEnrollment = await repos.enrollments.findByStudentAndCourse("old@clock.test", legacy.legacyId);
    assert.ok(oldEnrollment);
    const oldToken = await login("old@clock.test", "33123458");
    assert.equal((await list(oldToken))[0]?.individualAccess?.state, "active");
    assert.equal((await api(server.baseUrl, `/api/student/enrollments/${oldEnrollment.id}/progress`, { method: "PATCH", token: oldToken,
      body: JSON.stringify({ lessonId: "lesson-1", completed: true }) })).status, 200);
    const oldOrderBeforeArchive = await repos.orders.findByReference(old.order.id);
    const oldEnrollmentBeforeArchive = await repos.enrollments.findById(oldEnrollment.id);
    const oldPeriodBeforeArchive = await repos.accessPeriods.findByOrder(old.order.id);

    now = Date.parse("2027-04-11T12:00:00.000Z");
    await archiveDueCourses();
    const archive = await repos.courseArchives.findByCourseId(legacy.legacyId);
    assert.ok(archive);
    assert.ok(await repos.accessPeriods.activeForEnrollment(oldEnrollment.id, new Date(now).toISOString()));
    assert.equal(await repos.courseArchives.findByCourseId(course.legacyId), null);
    assert.equal((await repos.courses.findById(course.legacyId))?.status, "published");
    assert.equal((await repos.courses.findById(course.legacyId))?.expiresOn, undefined);
    const catalog = await api<{ data: { id: number }[] }>(server.baseUrl, "/api/courses");
    assert.ok(catalog.body.data.some((item) => item.id === course.legacyId));
    assert.ok(!catalog.body.data.some((item) => item.id === legacy.legacyId));
    assert.equal((await api(server.baseUrl, `/api/student/enrollments/${enrollmentA.id}`, { token: tokenA })).status, 403);
    assert.equal((await api(server.baseUrl, `/api/student/enrollments/${enrollmentB.id}`, { token: tokenB })).status, 200);
    assert.equal((await api(server.baseUrl, `/api/student/enrollments/${enrollmentB.id}`, { token: tokenA })).status, 404);
    const expiredView = (await list(tokenA))[0];
    assert.equal(expiredView.individualAccess?.state, "expired");
    assert.equal(expiredView.individualAccess?.canRenew, true);
    assert.equal(expiredView.progress, 100);
    assert.deepEqual(expiredView.modules, []);
    assert.equal((await list(tokenB))[0]?.individualAccess?.state, "active");
    const metricSnapshot = async () => {
      const overview = await api<{ data: { dashboard: { alumnosActivos: number }; inscripciones: { id: string; estado: string }[]; cursos: { id: number; alumnos: number }[] } }>(server.baseUrl, "/api/admin/overview", { token: admin });
      const rows = await api<{ data: EnrollmentDTO[] }>(server.baseUrl, "/api/admin/enrollments", { token: admin });
      assert.equal(overview.status, 200);
      assert.equal(rows.status, 200);
      return { overview: overview.body.data, rows: rows.body.data };
    };
    const initialMetrics = await metricSnapshot();
    assert.equal(initialMetrics.overview.dashboard.alumnosActivos, 1);
    assert.equal(initialMetrics.overview.inscripciones.find((item) => item.id === enrollmentA.id)?.estado, "Vencido");
    assert.equal(initialMetrics.overview.inscripciones.find((item) => item.id === enrollmentB.id)?.estado, "Vigente");
    assert.equal(initialMetrics.rows.find((item) => item.id === enrollmentA.id)?.effectiveAccess, "expired");
    assert.equal(initialMetrics.rows.find((item) => item.id === enrollmentB.id)?.effectiveAccess, "active");
    assert.equal(initialMetrics.rows.find((item) => item.id === oldEnrollment.id)?.effectiveAccess, "revoked");
    assert.equal(initialMetrics.overview.cursos.find((item) => item.id === course.legacyId)?.alumnos, 3);
    assert.equal((await api(server.baseUrl, `/api/admin/courses/${course.legacyId}`, { method: "PATCH", token: admin, body: JSON.stringify({ status: "draft" }) })).status, 200);
    assert.equal((await list(tokenA))[0]?.individualAccess?.state, "expired");
    assert.equal((await list(tokenA))[0]?.individualAccess?.canRenew, false);
    assert.equal((await list(tokenB))[0]?.individualAccess?.state, "active");
    assert.equal((await api(server.baseUrl, `/api/admin/courses/${course.legacyId}`, { method: "PATCH", token: admin, body: JSON.stringify({ status: "published" }) })).status, 200);
    assert.equal((await api(server.baseUrl, `/api/student/enrollments/${oldEnrollment.id}`, { token: oldToken })).status, 403);
    assert.deepEqual((await repos.enrollments.findById(enrollmentA.id))?.completedLessonIds, ["lesson-1"]);
    const oldOrderAfterArchive = await repos.orders.findByReference(old.order.id);
    const oldEnrollmentAfterArchive = await repos.enrollments.findById(oldEnrollment.id);
    const oldPeriodAfterArchive = await repos.accessPeriods.findByOrder(old.order.id);
    assert.deepEqual(oldOrderAfterArchive, oldOrderBeforeArchive);
    assert.deepEqual(oldEnrollmentAfterArchive, oldEnrollmentBeforeArchive);
    assert.deepEqual(oldPeriodAfterArchive, oldPeriodBeforeArchive);
    const pendingRenewal = await api<{ data: { order: { id: string } } }>(server.baseUrl, "/api/checkout", { method: "POST", body: JSON.stringify({ courseSlug: course.slug, nombre: "Alumno reloj", email: "a@clock.test", dni: "33123456" }) });
    assert.equal(pendingRenewal.status, 201);
    assert.equal((await list(tokenA))[0]?.individualAccess?.state, "pending");
    assert.equal((await list(tokenA))[0]?.individualAccess?.canRenew, true);
    const renewal = await buy(course.slug, "a@clock.test", "33123456", "104");
    assert.equal(renewal.order.id, pendingRenewal.body.data.order.id);
    assert.equal(renewal.period.activatedAt, "2027-04-11T12:00:00.000Z");
    assert.equal(renewal.period.expiresAt, "2027-07-11T12:00:00.000Z");
    assert.equal((await api(server.baseUrl, `/api/student/enrollments/${enrollmentA.id}`, { token: tokenA })).status, 200);
    assert.equal((await list(tokenA))[0]?.individualAccess?.state, "active");
    assert.equal((await list(tokenA))[0]?.progress, 100);
    const renewedMetrics = await metricSnapshot();
    assert.equal(renewedMetrics.overview.dashboard.alumnosActivos, 2);
    assert.equal(renewedMetrics.overview.cursos.find((item) => item.id === course.legacyId)?.alumnos, 3);
    assert.equal(renewedMetrics.rows.filter((item) => item.id === enrollmentA.id).length, 1);
    assert.equal(renewedMetrics.rows.find((item) => item.id === enrollmentA.id)?.effectiveAccess, "active");
    assert.deepEqual((await repos.enrollments.findById(enrollmentA.id))?.completedLessonIds, ["lesson-1"]);
    assert.equal((await repos.accessPeriods.findByOrder(b.order.id))?.expiresAt, b.period.expiresAt);
    const edited = await api(server.baseUrl, `/api/admin/courses/${course.legacyId}`, { method: "PATCH", token: admin, body: JSON.stringify({ accessDurationMonths: 6 }) });
    assert.equal(edited.status, 200);
    assert.deepEqual(await repos.accessPeriods.findByOrder(b.order.id), b.period);
    const overview = await api<{ data: { capabilities: { onDemandCourseCreation: boolean; onDemandSales: boolean }; cursos: { id: number; lifecycle?: string; accessDurationMonths?: number; estado: string }[] } }>(server.baseUrl, "/api/admin/overview", { token: admin });
    assert.equal(overview.body.data.capabilities.onDemandCourseCreation, true);
    assert.equal(overview.body.data.capabilities.onDemandSales, true);
    assert.deepEqual(overview.body.data.cursos.filter((item) => item.id === course.legacyId).map((item) => [item.lifecycle, item.accessDurationMonths, item.estado]), [["on-demand", 6, "Publicado"]]);
    assert.equal((await api(server.baseUrl, `/api/admin/courses/${course.legacyId}`, { method: "PATCH", token: admin, body: JSON.stringify({ status: "draft" }) })).status, 200);
    assert.equal((await api(server.baseUrl, `/api/student/enrollments/${enrollmentB.id}`, { token: tokenB })).status, 200);
    assert.equal((await list(tokenB))[0]?.individualAccess?.state, "active");
    assert.equal((await list(tokenB))[0]?.individualAccess?.canRenew, false);
    assert.equal((await metricSnapshot()).overview.dashboard.alumnosActivos, 2);
    await applyOrderTransition({ source: "mercadopago", reference: b.order.id, status: "En disputa", reason: "test",
      providerEventId: "metrics-dispute", providerPaymentId: "102", paymentStatus: "in_mediation" });
    assert.equal((await api(server.baseUrl, `/api/student/enrollments/${enrollmentB.id}`, { token: tokenB })).status, 403);
    const disputedMetrics = await metricSnapshot();
    assert.equal(disputedMetrics.overview.dashboard.alumnosActivos, 1);
    assert.equal(disputedMetrics.rows.find((item) => item.id === enrollmentB.id)?.effectiveAccess, "revoked");
    await applyOrderTransition({ source: "mercadopago", reference: b.order.id, status: "Pagado", reason: "test",
      providerEventId: "metrics-resolution", providerPaymentId: "102", paymentStatus: "approved" });

    // Rewind to when both the legacy date and its individual period are valid.
    // The stored archive, not an expired date, must still deny private access.
    now = Date.parse("2027-03-20T12:00:00.000Z");
    await archiveDueCourses();
    assert.ok(await repos.accessPeriods.activeForEnrollment(oldEnrollment.id, new Date(now).toISOString()));
    const rewoundCatalog = await api<{ data: { id: number }[] }>(server.baseUrl, "/api/courses");
    assert.ok(!rewoundCatalog.body.data.some((item) => item.id === legacy.legacyId));
    assert.equal((await api(server.baseUrl, `/api/courses/${legacy.slug}`)).status, 404);
    assert.equal((await api(server.baseUrl, "/api/checkout", { method: "POST", body: JSON.stringify({ courseSlug: legacy.slug,
      nombre: "Otro alumno", email: "other@clock.test", dni: "33123459" }) })).status, 404);
    assert.deepEqual(await repos.courseArchives.findByCourseId(legacy.legacyId), archive);
    assert.equal((await api(server.baseUrl, `/api/student/enrollments/${oldEnrollment.id}`, { token: oldToken })).status, 403);
    assert.deepEqual(await repos.orders.findByReference(old.order.id), oldOrderAfterArchive);
    assert.deepEqual(await repos.enrollments.findById(oldEnrollment.id), oldEnrollmentAfterArchive);
    assert.deepEqual(await repos.accessPeriods.findByOrder(old.order.id), oldPeriodAfterArchive);
  } finally {
    setBusinessClockForTests();
    if (previousFlag === undefined) delete process.env.ROZENBLUM_ACCESS_PERIODS_EXPERIMENT;
    else process.env.ROZENBLUM_ACCESS_PERIODS_EXPERIMENT = previousFlag;
    if (previousCreation === undefined) delete process.env.ROZENBLUM_ON_DEMAND_COURSE_CREATION;
    else process.env.ROZENBLUM_ON_DEMAND_COURSE_CREATION = previousCreation;
    if (previousSales === undefined) delete process.env.ROZENBLUM_ON_DEMAND_SALES;
    else process.env.ROZENBLUM_ON_DEMAND_SALES = previousSales;
    process.env.NODE_ENV = "test";
    setPaymentGatewayForTests(null);
    await server.close();
    if (mongoose.connection.db?.databaseName === databaseName) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});
