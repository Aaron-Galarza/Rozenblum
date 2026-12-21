import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import mongoose from "mongoose";
import { hashPassword } from "../lib/password.js";
import { setRepositoriesForTests } from "../repositories/index.js";
import { createMongooseRepositories } from "../repositories/mongoose.js";
import { archiveExpiredCourse } from "../services/course-archive.js";
import { api, startTestServer } from "./helpers.js";

// Dedicated loopback-only replica set, never an environment-provided Atlas URI.
test("Mongo local conserva historial y no duplica estadísticas al archivar", async () => {
  assert.equal(process.env.NODE_ENV, "test");
  const isolatedUri = process.env.ISOLATED_MONGO_URI;
  assert.equal(isolatedUri, "mongodb://127.0.0.1:27028/?replicaSet=rs0&directConnection=true",
    "La prueba de archivado solo puede escribir en el replica set local aislado.");
  const databaseName = `rozenblum_archive_local_${randomBytes(8).toString("hex")}`;
  let server: Awaited<ReturnType<typeof startTestServer>> | undefined;
  try {
    await mongoose.connect(isolatedUri, { dbName: databaseName, serverSelectionTimeoutMS: 10000 });
    assert.equal(mongoose.connection.db?.databaseName, databaseName);
    const repos = createMongooseRepositories();
    setRepositoriesForTests(repos);
    const password = "isolated-password-123";
    for (const [role, email] of [["admin", "admin@example.test"], ["alumno", "student@example.test"]] as const) {
      await repos.users.create({ name: `Test ${role}`, email, role, initials: "TT", passwordHash: await hashPassword(password) });
    }
    const course = await repos.courses.create({
      title: "Curso aislado para archivo", description: "Verificación de conservación.",
      priceCents: 10000, duration: "Online", level: "Inicial", status: "published",
      professor: "Profesor de prueba", professorEmail: "teacher@example.test",
      img: "https://example.test/course.jpg", expiresOn: "2020-01-01",
    });
    await repos.courses.saveModules(course.legacyId, [{ id: 1, title: "Módulo", position: 1, lessons: [{ id: "1.1", title: "Lección", type: "doc", position: 1, content: [] }] }], 0);
    const enrollment = await repos.enrollments.create({ studentEmail: "student@example.test", studentName: "Test alumno", courseId: course.legacyId, status: "Completado", completedLessonIds: ["1.1"] });
    const activeEnrollment = await repos.enrollments.create({ studentEmail: "other@example.test", studentName: "Otro alumno", courseId: course.legacyId, status: "Activo" });
    const conversation = await repos.conversations.create({ id: "cnv_archive_local", courseId: course.legacyId, studentEmail: "student@example.test", studentName: "Test alumno", teacherEmail: "teacher@example.test", teacherName: "Profesor de prueba", messages: [] });
    await repos.conversations.addMessage(conversation.id, { id: "msg_archive_local", authorEmail: "student@example.test", authorRole: "alumno", text: "Pregunta aislada", time: "12:00", createdAt: "2020-01-01T12:00:00.000Z" });
    server = await startTestServer();
    const login = async (email: string) => {
      const response = await api<{ data: { token: string } }>(server!.baseUrl, "/api/auth/login", { method: "POST", body: JSON.stringify({ email, password }) });
      assert.equal(response.status, 200);
      return response.body.data.token;
    };
    const admin = await login("admin@example.test");
    const student = await login("student@example.test");
    const before = await api<{ data: { dashboard: { alumnosActivos: number; cursosPublicados: number; reportes: { alumnosPorMes: unknown[]; completionPorCurso: { name: string }[]; cursosPopulares: { name: string }[] } } } }>(server.baseUrl, "/api/admin/overview", { token: admin });
    assert.equal(before.status, 200);
    assert.equal(before.body.data.dashboard.alumnosActivos, 0);
    assert.equal(before.body.data.dashboard.cursosPublicados, 0);
    assert.equal(await archiveExpiredCourse(course.legacyId), "archived");
    assert.ok(await repos.courses.findById(course.legacyId));
    assert.ok(await repos.enrollments.findById(enrollment.id));
    assert.ok(await repos.enrollments.findById(activeEnrollment.id));
    assert.equal((await repos.conversations.findById(conversation.id))?.messages.length, 1);
    assert.equal((await repos.courseArchives.findByCourseId(course.legacyId))?.historyPreserved, true);
    assert.equal(await archiveExpiredCourse(course.legacyId), "not_due");
    assert.equal((await api(server.baseUrl, `/api/student/enrollments/${enrollment.id}`, { token: student })).status, 403);
    assert.equal((await api(server.baseUrl, `/api/student/enrollments/${enrollment.id}/progress`, { method: "PATCH", token: student, body: JSON.stringify({ lessonId: "1.1", completed: false }) })).status, 403);
    assert.equal((await api(server.baseUrl, `/api/student/enrollments/${enrollment.id}/messages`, { token: student })).status, 403);
    const after = await api<typeof before.body>(server.baseUrl, "/api/admin/overview", { token: admin });
    assert.equal(after.status, 200);
    assert.equal(after.headers.get("x-total-enrollments"), before.headers.get("x-total-enrollments"));
    assert.deepEqual(after.body.data.dashboard.reportes.alumnosPorMes, before.body.data.dashboard.reportes.alumnosPorMes);
    assert.equal(after.body.data.dashboard.alumnosActivos, 0);
    assert.equal(after.body.data.dashboard.cursosPublicados, 0);
    const report = after.body.data.dashboard.reportes;
    assert.equal(report.completionPorCurso.filter((row) => row.name.includes(course.title)).length, 1);
    assert.equal(report.cursosPopulares.filter((row) => row.name.includes(course.title)).length, 1);

    // Describe current behavior only: extending a retained course is not a reactivation policy.
    const current = await repos.courses.findById(course.legacyId);
    assert.ok(current);
    assert.ok(await repos.courses.update(course.legacyId, { expiresOn: "2099-12-31" }, current.revision ?? 0));
    const preserved = await repos.enrollments.findById(enrollment.id);
    assert.equal(preserved?.expiresAt, undefined);
    assert.equal((await api(server.baseUrl, `/api/student/enrollments/${enrollment.id}`, { token: student })).status, 403);
    assert.equal((await api(server.baseUrl, `/api/student/enrollments/${enrollment.id}/progress`, { method: "PATCH", token: student, body: JSON.stringify({ lessonId: "1.1", completed: false }) })).status, 403);
    assert.equal((await api(server.baseUrl, `/api/student/enrollments/${enrollment.id}/messages`, { token: student })).status, 403);
    assert.equal((await repos.courseArchives.findByCourseId(course.legacyId))?.expiresOn, "2020-01-01");
  } finally {
    await server?.close();
    if (mongoose.connection.db?.databaseName === databaseName) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});
