import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import mongoose from "mongoose";
import { AccessPeriodModel, EnrollmentModel, OrderModel, UserModel } from "../models/index.js";
import { setRepositoriesForTests } from "../repositories/index.js";
import { createMongooseRepositories } from "../repositories/mongoose.js";
import { getAdminOverview } from "../services/dashboard.js";
import { adminEnrollmentAccess, loadAdminAccessBatch } from "../services/admin-enrollment-access.js";

test("isolated admin metric query benchmark", async () => {
  const uri = process.env.ISOLATED_MONGO_URI;
  assert.equal(uri, "mongodb://127.0.0.1:27028/?replicaSet=rs0&directConnection=true");
  const name = `rozenblum_metrics_${randomUUID().replaceAll("-", "")}`;
  await mongoose.connect(uri, { dbName: name });
  const previousFlag = process.env.ROZENBLUM_ACCESS_PERIODS_EXPERIMENT;
  try {
    process.env.ROZENBLUM_ACCESS_PERIODS_EXPERIMENT = "1";
    const repos = createMongooseRepositories();
    setRepositoriesForTests(repos);
    const course = await repos.courses.create({ title: "Benchmark", description: "Medición aislada", priceCents: 10000,
      duration: "Online", level: "Inicial", img: "", professor: "Teacher", professorEmail: "teacher@bench.test", status: "published", lifecycle: "on-demand", accessDurationMonths: 3 });
    const now = new Date().toISOString();
    const expiry = new Date(Date.now() + 30 * 86_400_000).toISOString();
    const add = async (start: number, end: number) => {
      const ids = Array.from({ length: end - start }, (_, offset) => start + offset);
      await UserModel.insertMany(ids.map((i) => ({ id: `u${i}`, name: `Student ${i}`, email: `s${i}@bench.test`, role: "alumno", status: "Activo", initials: "ST", passwordHash: "test", createdAt: now })));
      await EnrollmentModel.insertMany(ids.map((i) => ({ id: `enr_${i}`, studentEmail: `s${i}@bench.test`, studentName: `Student ${i}`, courseId: course.legacyId, status: "Activo", startedAt: now, completedLessonIds: [], accessModel: "period-v1" })));
      await OrderModel.insertMany(ids.map((i) => ({ id: `ord_${i}`, externalReference: `ref_${i}`, alumno: `Student ${i}`, email: `s${i}@bench.test`, curso: course.title, courseSlug: course.slug, courseId: course.legacyId, monto: "$100", montoCents: 10000, fecha: "01/01/2026", metodo: "Mercado Pago", estado: "Pagado", createdAt: now, paymentProvider: "mercadopago", paymentId: `pay_${i}`, accessDurationMonths: 3 })));
      await AccessPeriodModel.insertMany(ids.map((i) => ({ id: `period_${i}`, enrollmentId: `enr_${i}`, orderId: `ord_${i}`, activatedAt: now, expiresAt: expiry, durationMonths: 3, status: "active" })));
    };
    const measure = async (count: number) => {
      let operations = 0;
      mongoose.set("debug", () => { operations += 1; });
      const started = performance.now();
      const result = await getAdminOverview({ limit: 5, offset: 0 });
      const ms = Math.round(performance.now() - started);
      mongoose.set("debug", false);
      assert.equal(result.overview.dashboard.alumnosActivos, count);
      if (count === 100) assert.ok(operations < 50, `Excessive Mongoose operations: ${operations}`);
      console.log(`METRICS_BENCHMARK enrollments=${count} mongoose_operations=${operations} elapsed_ms=${ms}`);
    };
    await add(0, 10);
    await measure(10);
    await add(10, 100);
    await measure(100);
    // Compare the batched adapter to the live central policy for valid,
    // disputed, expired, suspended and inconsistent orders, without guessing.
    await AccessPeriodModel.updateOne({ id: "period_1" }, { $set: { status: "disputed" } });
    await AccessPeriodModel.updateOne({ id: "period_2" }, { $set: { expiresAt: "2020-01-01T00:00:00.000Z" } });
    await UserModel.updateOne({ id: "u3" }, { $set: { status: "Suspendido" } });
    await OrderModel.updateOne({ id: "ord_4" }, { $set: { fulfillmentIssue: "active_access" } });
    await OrderModel.updateOne({ id: "ord_5" }, { $set: { accessDurationMonths: 6 } });
    await OrderModel.deleteOne({ id: "ord_6" });
    const samples = (await repos.enrollments.listByStudents(Array.from({ length: 10 }, (_, i) => `s${i}@bench.test`)));
    const at = Date.now();
    const batch = await loadAdminAccessBatch(samples, at);
    for (const enrollment of samples) {
      assert.deepEqual(await adminEnrollmentAccess(enrollment, course, false, at, batch), await adminEnrollmentAccess(enrollment, course, false, at));
    }
    const after = await getAdminOverview({ limit: 5, offset: 0 });
    assert.equal(after.overview.dashboard.alumnosActivos, 94);
    await OrderModel.updateOne({ id: "ord_8" }, { $set: { externalReference: "ord_7" } });
    const collisionBatch = await loadAdminAccessBatch(samples, at);
    const collisionEnrollment = samples.find((item) => item.id === "enr_7");
    assert.ok(collisionEnrollment);
    assert.deepEqual(await adminEnrollmentAccess(collisionEnrollment, course, false, at, collisionBatch), await adminEnrollmentAccess(collisionEnrollment, course, false, at));
    await OrderModel.create({ id: "ord_tie", externalReference: "ref_tie", alumno: "Student 9", email: "s9@bench.test", curso: course.title,
      courseSlug: course.slug, courseId: course.legacyId, monto: "$100", montoCents: 10000, fecha: "01/01/2026", metodo: "Mercado Pago",
      estado: "Pagado", createdAt: now, paymentProvider: "mercadopago", paymentId: "pay_tie", accessDurationMonths: 3, fulfillmentIssue: "active_access" });
    await AccessPeriodModel.create({ id: "period_tie", enrollmentId: "enr_9", orderId: "ord_tie", activatedAt: now, expiresAt: expiry, durationMonths: 3, status: "active" });
    const tiedBatch = await loadAdminAccessBatch(samples, at);
    const tiedEnrollment = samples.find((item) => item.id === "enr_9");
    assert.ok(tiedEnrollment);
    assert.deepEqual(await adminEnrollmentAccess(tiedEnrollment, course, false, at, tiedBatch), await adminEnrollmentAccess(tiedEnrollment, course, false, at));
  } finally {
    mongoose.set("debug", false);
    if (previousFlag === undefined) delete process.env.ROZENBLUM_ACCESS_PERIODS_EXPERIMENT;
    else process.env.ROZENBLUM_ACCESS_PERIODS_EXPERIMENT = previousFlag;
    if (mongoose.connection.db?.databaseName === name) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});
