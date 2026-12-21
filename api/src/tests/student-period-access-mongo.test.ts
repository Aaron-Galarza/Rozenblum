import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import mongoose from "mongoose";
import { AccessPeriodModel, EnrollmentModel, OrderModel } from "../models/index.js";
import { hashPassword } from "../lib/password.js";
import { createMongooseRepositories } from "../repositories/mongoose.js";
import { setRepositoriesForTests } from "../repositories/index.js";
import { api, startTestServer } from "./helpers.js";

test("student detail enforces explicitly marked periods against isolated MongoDB", async () => {
  const uri = process.env.ISOLATED_MONGO_URI;
  assert.equal(uri, "mongodb://127.0.0.1:27028/?replicaSet=rs0&directConnection=true");
  await mongoose.connect(uri, { dbName: `rozenblum_access_test_${randomUUID().replaceAll("-", "")}` });
  const server = await startTestServer();
  try {
    const repos = createMongooseRepositories();
    setRepositoriesForTests(repos);
    await AccessPeriodModel.init(); await EnrollmentModel.init(); await OrderModel.init();
    const course = await repos.courses.create({ title: "Private course", description: "Test", priceCents: 10000,
      duration: "Online", level: "Inicial", professor: "Teacher", professorEmail: "teacher@example.test", status: "published", img: "" });
    await repos.courses.saveModules(course.legacyId, [{ id: 1, title: "Module", position: 0,
      lessons: [{ id: "1.1", title: "Private lesson", type: "doc", position: 0,
        content: [{ id: "private", type: "paragraph", content: "PRIVATE-CONTENT" }] }] }], course.revision ?? 0);
    const password = "test-student-password";
    const passwordHash = await hashPassword(password);
    const students = [];
    for (const name of ["a", "b", "legacy", "empty"]) {
      const email = `${name}@example.test`;
      await repos.users.create({ name, email, role: "alumno", initials: name, passwordHash });
      const enrollment = await repos.enrollments.create({ studentEmail: email, studentName: name, courseId: course.legacyId,
        status: "Activo", completedLessonIds: ["1.1"] });
      if (name !== "legacy") await EnrollmentModel.updateOne({ id: enrollment.id }, { $set: { accessModel: "period-v1" } });
      const login = await api<{ data: { token: string } }>(server.baseUrl, "/api/auth/login", { method: "POST", body: JSON.stringify({ email, password }) });
      assert.equal(login.status, 200);
      students.push({ name, email, enrollment, token: login.body.data.token });
    }
    const [a, b, legacy, empty] = students;
    const period = async (student: typeof a, id: string, activatedAt: string, expiresAt: string, status: "active" | "refunded" | "disputed" = "active") => {
      await repos.orders.create({ id, externalReference: id, alumno: student.name, email: student.email, curso: course.title,
        courseSlug: course.slug, courseId: course.legacyId, monto: "$100", montoCents: 10000, fecha: "01/01/2026", metodo: "Mercado Pago",
        estado: "Pagado", createdAt: activatedAt, paymentProvider: "mercadopago", paymentId: `payment-${id}`, accessDurationMonths: 1 });
      await repos.accessPeriods.create({ id: `period-${id}`, orderId: id, enrollmentId: student.enrollment.id,
        activatedAt, expiresAt, durationMonths: 1, status });
    };
    await period(a, "order-a", "2020-01-01T00:00:00.000Z", "2020-02-01T00:00:00.000Z");
    await period(b, "order-b", "2020-01-01T00:00:00.000Z", "2099-01-01T00:00:00.000Z");
    await repos.orders.create({ id: "order-empty", externalReference: "order-empty", alumno: empty.name, email: empty.email,
      curso: course.title, courseSlug: course.slug, courseId: course.legacyId, monto: "$100", montoCents: 10000,
      fecha: "01/01/2026", metodo: "Mercado Pago", estado: "Pagado", createdAt: "2020-01-01T00:00:00.000Z",
      paymentProvider: "mercadopago", paymentId: "payment-empty", accessDurationMonths: 1, fulfillmentIssue: "active_access" });
    process.env.ROZENBLUM_ACCESS_PERIODS_EXPERIMENT = "1";
    const get = (student: typeof a) => api(server.baseUrl, `/api/student/enrollments/${student.enrollment.id}`, { token: student.token });
    assert.equal((await get(a)).status, 403);
    const allowed = await get(b);
    assert.equal(allowed.status, 200);
    assert.match(JSON.stringify(allowed.body), /PRIVATE-CONTENT/);
    assert.equal((await get(legacy)).status, 200);
    assert.equal((await get(empty)).status, 403);
    await period(a, "order-a-renewal", "2020-01-01T00:00:00.000Z", "2099-01-01T00:00:00.000Z");
    assert.equal((await get(a)).status, 200);
    for (const status of ["refunded", "disputed"] as const) {
      await AccessPeriodModel.updateOne({ orderId: "order-a-renewal" }, { $set: { status } });
      assert.equal((await get(a)).status, 403);
    }
    await AccessPeriodModel.updateOne({ orderId: "order-a-renewal" }, { $set: { status: "active" } });
    await OrderModel.updateOne({ id: "order-a-renewal" }, { $set: { fulfillmentIssue: "active_access" } });
    assert.equal((await get(a)).status, 403);
    delete process.env.ROZENBLUM_ACCESS_PERIODS_EXPERIMENT;
    assert.equal((await get(a)).status, 403);
    assert.equal((await repos.courses.findById(course.legacyId))?.status, "published");
    for (const student of [a, b]) assert.deepEqual((await repos.enrollments.findById(student.enrollment.id))?.completedLessonIds, ["1.1"]);
  } finally {
    delete process.env.ROZENBLUM_ACCESS_PERIODS_EXPERIMENT;
    await server.close();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});
