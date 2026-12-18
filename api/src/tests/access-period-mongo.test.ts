import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import mongoose from "mongoose";
import WebSocket from "ws";
import { S3Client } from "@aws-sdk/client-s3";
import { AccessPeriodModel, EnrollmentModel, OrderModel, PaymentEventModel } from "../models/index.js";
import { createMongooseRepositories } from "../repositories/mongoose.js";
import { setRepositoriesForTests } from "../repositories/index.js";
import { applyOrderTransition } from "../services/order-transitions.js";
import { checkout } from "../services/checkout.js";
import { setPaymentGatewayForTests } from "../services/mercadopago.js";
import { api, startTestServer } from "./helpers.js";
import { setR2ClientForTests } from "../services/media.js";
import { hashPassword } from "../lib/password.js";
import { publishChatChanged } from "../lib/chat-events.js";
import { archiveDueCourses } from "../services/course-archive.js";
import { createToken } from "../lib/token.js";
import { setBusinessClockForTests } from "../lib/business-clock.js";
import type { EnrollmentDTO } from "@rozenblum/shared";

test("isolated MongoDB creates one transactional period per approved order", async () => {
  const uri = process.env.ISOLATED_MONGO_URI;
  assert.equal(uri, "mongodb://127.0.0.1:27028/?replicaSet=rs0&directConnection=true", "Only the explicitly isolated local replica set may be used");
  await mongoose.connect(uri, { dbName: `rozenblum_period_test_${randomUUID().replaceAll("-", "")}` });
  let server = await startTestServer();
  const previousNodeEnv = process.env.NODE_ENV;
  const previousCreation = process.env.ROZENBLUM_ON_DEMAND_COURSE_CREATION;
  const previousSales = process.env.ROZENBLUM_ON_DEMAND_SALES;
  const r2Client = new S3Client({ region: "auto", endpoint: "https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com",
    credentials: { accessKeyId: "test-key", secretAccessKey: "test-secret" }, forcePathStyle: true });
  setR2ClientForTests(r2Client);
  try {
    const repos = createMongooseRepositories();
    setRepositoriesForTests(repos);
    await AccessPeriodModel.init();
    await EnrollmentModel.init();
    await OrderModel.init();
    await PaymentEventModel.init();
    await repos.users.create({ name: "Student", email: "student@example.test", role: "alumno", initials: "ST", passwordHash: "test" });
    process.env.ROZENBLUM_ACCESS_PERIODS_EXPERIMENT = "1";
    const resourceId = "12345678-1234-4234-8234-123456789012";
    await repos.users.create({ name: "Admin", email: "admin-period@example.test", role: "admin", initials: "AD", passwordHash: await hashPassword("admin-password") });
    await repos.users.create({ name: "Teacher", email: "teacher@example.test", role: "profesor", initials: "TE", passwordHash: await hashPassword("teacher-password") });
    const adminLogin = await api<{ data: { token: string } }>(server.baseUrl, "/api/auth/login", { method: "POST", body: JSON.stringify({ email: "admin-period@example.test", password: "admin-password" }) });
    assert.equal(adminLogin.status, 200);
    const created = await api<{ data: { id: number } }>(server.baseUrl, "/api/admin/courses", { method: "POST", token: adminLogin.body.data.token,
      body: JSON.stringify({ title: "Period test", description: "Test course", priceCents: 10000, duration: "Online", level: "Inicial",
        professorEmail: "teacher@example.test", lifecycle: "on-demand", accessDurationMonths: 3,
        img: "https://res.cloudinary.com/test-cloud/image/upload/v1/Rozenblum/courses/test.jpg" }) });
    assert.equal(created.status, 201);
    const course = await repos.courses.findById(created.body.data.id);
    assert.ok(course);
    assert.equal(course.lifecycle, "on-demand");
    assert.equal(course.expiresOn, undefined);
    await repos.courses.saveModules(course.legacyId, [{ id: 1, title: "Module", position: 0, lessons: [{
      id: "lesson-1", title: "Private lesson", type: "doc", position: 0,
      content: [{ id: "secret", type: "paragraph", content: "PRIVATE-PERIOD-LESSON" }],
      document: { version: 1, blocks: [{ id: "file-1", type: "file", props: { name: "private.pdf", url: "",
        protectedResourceId: resourceId, contentType: "application/pdf", courseId: course.legacyId }, content: "", children: [] }] },
    }] }], course.revision ?? 0);
    const published = await api(server.baseUrl, `/api/admin/courses/${course.legacyId}`, { method: "PATCH", token: adminLogin.body.data.token, body: JSON.stringify({ status: "published" }) });
    assert.equal(published.status, 200);
    assert.equal((await api<{ data: { id: number }[] }>(server.baseUrl, "/api/courses")).body.data.some((item) => item.id === course.legacyId), true);
    setPaymentGatewayForTests({
      async createPreference() { return { id: "pref-test", url: "https://www.mercadopago.com.ar/checkout/test" }; },
      async getPayment() { throw new Error("not used"); },
    });
    const purchase = await checkout({ courseSlug: course.slug, nombre: "New Student", email: "new@example.test", dni: "33123456" });
    const newOrder = await repos.orders.findByReference(purchase.order.id);
    assert.equal(newOrder?.accessDurationMonths, 3);
    assert.equal(await AccessPeriodModel.countDocuments({ orderId: newOrder!.id }), 0);
    await applyOrderTransition({ source: "mercadopago", reference: newOrder!.id, status: "Pagado", reason: "test",
      providerEventId: "checkout-event", providerPaymentId: "payment-checkout", paymentStatus: "approved" });
    assert.equal(await AccessPeriodModel.countDocuments({ orderId: newOrder!.id }), 1);
    const purchaseEnrollment = await repos.enrollments.findByStudentAndCourse("new@example.test", course.legacyId);
    assert.ok(purchaseEnrollment);
    assert.equal(purchaseEnrollment.accessModel, "period-v1");
    const purchaseB = await checkout({ courseSlug: course.slug, nombre: "Student B", email: "b-checkout@example.test", dni: "33123457" });
    assert.equal((await repos.enrollments.findByStudentAndCourse("b-checkout@example.test", course.legacyId))?.accessModel, undefined);
    await applyOrderTransition({ source: "mercadopago", reference: purchaseB.order.id, status: "Pagado", reason: "test",
      providerEventId: "checkout-event-b", providerPaymentId: "payment-checkout-b", paymentStatus: "approved" });
    await applyOrderTransition({ source: "mercadopago", reference: purchaseB.order.id, status: "Pagado", reason: "test",
      providerEventId: "checkout-event-b", providerPaymentId: "payment-checkout-b", paymentStatus: "approved" });
    assert.equal(await AccessPeriodModel.countDocuments({ orderId: purchaseB.order.id }), 1);
    const enrollmentB = await repos.enrollments.findByStudentAndCourse("b-checkout@example.test", course.legacyId);
    assert.equal(enrollmentB?.accessModel, "period-v1");
    const login = async (email: string, password: string) => {
      const response = await api<{ data: { token: string } }>(server.baseUrl, "/api/auth/login", { method: "POST", body: JSON.stringify({ email, password }) });
      assert.equal(response.status, 200);
      return response.body.data.token;
    };
    const tokenA = await login("new@example.test", "33123456");
    const tokenB = await login("b-checkout@example.test", "33123457");
    const tokenTeacher = await login("teacher@example.test", "teacher-password");
    const view = (id: string, token: string) => api(server.baseUrl, `/api/student/enrollments/${id}`, { token });
    const progress = (id: string, token: string, completed: boolean) => api(server.baseUrl, `/api/student/enrollments/${id}/progress`, {
      method: "PATCH", token, body: JSON.stringify({ lessonId: "lesson-1", completed }),
    });
    const material = (token: string) => api<{ data: { url: string } }>(server.baseUrl,
      `/api/student/courses/${course.legacyId}/materials/${resourceId}/access`, { token });
    const chatPath = (id: string) => `/api/student/enrollments/${id}/messages`;
    const sendChat = (path: string, token: string, text: string) => api(server.baseUrl, path,
      { method: "POST", token, body: JSON.stringify({ text }) });
    const subscribe = async (token: string, path: string) => {
      const socket = new WebSocket(server.baseUrl.replace(/^http:/, "ws:") + "/api/chat/socket", { origin: "http://localhost:3000" });
      await once(socket, "open");
      const ready = once(socket, "message");
      socket.send(JSON.stringify({ type: "subscribe", token, path }));
      assert.equal(JSON.parse(String((await ready)[0])).type, "ready");
      return socket;
    };
    assert.equal((await sendChat(chatPath(purchaseEnrollment.id), tokenA, "Mensaje histórico A")).status, 201);
    let socketA = await subscribe(tokenA, chatPath(purchaseEnrollment.id));
    let socketB = await subscribe(tokenB, chatPath(enrollmentB!.id));
    const bNotification = once(socketB, "message");
    assert.equal((await sendChat(chatPath(enrollmentB!.id), tokenB, "Mensaje en vivo B")).status, 201);
    assert.equal(JSON.parse(String((await bNotification)[0])).message.text, "Mensaje en vivo B");
    const teacherPathB = `/api/teacher/courses/${course.legacyId}/students/${enrollmentB!.id}/messages`;
    const replyB = once(socketB, "message");
    assert.equal((await sendChat(teacherPathB, tokenTeacher, "Respuesta docente B")).status, 201);
    assert.equal(JSON.parse(String((await replyB)[0])).message.text, "Respuesta docente B");
    // Rights-bearing HTTP, R2 and chat paths stay authorized under the local
    // production-equivalent configuration while commercial capabilities are off.
    process.env.NODE_ENV = "production";
    process.env.ROZENBLUM_ON_DEMAND_COURSE_CREATION = "false";
    process.env.ROZENBLUM_ON_DEMAND_SALES = "false";
    await server.close();
    server = await startTestServer();
    socketA = await subscribe(tokenA, chatPath(purchaseEnrollment.id));
    socketB = await subscribe(tokenB, chatPath(enrollmentB!.id));
    assert.equal((await view(enrollmentB!.id, tokenB)).status, 200);
    assert.equal((await material(tokenB)).status, 200);
    const rollbackNotice = once(socketB, "message");
    assert.equal((await sendChat(chatPath(enrollmentB!.id), tokenB, "Chat remains available after rollback")).status, 201);
    assert.equal(JSON.parse(String((await rollbackNotice)[0])).message.text, "Chat remains available after rollback");
    const orderCountBeforePauseCheckout = await OrderModel.countDocuments({ courseId: course.legacyId });
    assert.equal((await api(server.baseUrl, "/api/checkout", { method: "POST", body: JSON.stringify({ courseSlug: course.slug,
      nombre: "Paused sale", email: "paused@example.test", dni: "33123481" }) })).status, 403);
    assert.equal(await OrderModel.countDocuments({ courseId: course.legacyId }), orderCountBeforePauseCheckout);
    assert.equal((await api(server.baseUrl, "/api/admin/reconciliations", { token: adminLogin.body.data.token })).status, 200);
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previousNodeEnv;
    if (previousCreation === undefined) delete process.env.ROZENBLUM_ON_DEMAND_COURSE_CREATION; else process.env.ROZENBLUM_ON_DEMAND_COURSE_CREATION = previousCreation;
    if (previousSales === undefined) delete process.env.ROZENBLUM_ON_DEMAND_SALES; else process.env.ROZENBLUM_ON_DEMAND_SALES = previousSales;
    const failedPurchase = await checkout({ courseSlug: course.slug, nombre: "Failure", email: "failure@example.test", dni: "33123458" });
    const originalCreate = repos.accessPeriods.create.bind(repos.accessPeriods);
    repos.accessPeriods.create = async () => { throw new Error("injected first period failure"); };
    await assert.rejects(applyOrderTransition({ source: "mercadopago", reference: failedPurchase.order.id, status: "Pagado", reason: "test",
      providerEventId: "failure-event", providerPaymentId: "payment-failure", paymentStatus: "approved" }), /injected first period failure/);
    repos.accessPeriods.create = originalCreate;
    const failedEnrollment = await repos.enrollments.findByStudentAndCourse("failure@example.test", course.legacyId);
    assert.equal(failedEnrollment?.status, "Pendiente");
    assert.equal(failedEnrollment?.accessModel, undefined);
    assert.equal((await repos.orders.findByReference(failedPurchase.order.id))?.estado, "Pendiente");
    assert.equal(await AccessPeriodModel.countDocuments({ orderId: failedPurchase.order.id }), 0);
    const rejectedPurchase = await checkout({ courseSlug: course.slug, nombre: "Rejected", email: "rejected@example.test", dni: "33123459" });
    await applyOrderTransition({ source: "mercadopago", reference: rejectedPurchase.order.id, status: "Rechazado", reason: "test",
      providerEventId: "rejected-first", providerPaymentId: "payment-rejected-first", paymentStatus: "rejected" });
    assert.equal((await repos.enrollments.findByStudentAndCourse("rejected@example.test", course.legacyId))?.accessModel, undefined);
    assert.equal(await AccessPeriodModel.countDocuments({ orderId: rejectedPurchase.order.id }), 0);
    await repos.users.create({ name: "Legacy", email: "legacy-review@example.test", role: "alumno", initials: "LE", passwordHash: "test" });
    const historical = await repos.enrollments.create({ studentEmail: "legacy-review@example.test", studentName: "Legacy",
      courseId: course.legacyId, status: "Activo", completedLessonIds: ["old-lesson"] });
    await repos.orders.create({ id: "legacy-review", externalReference: "legacy-review", alumno: "Legacy", email: "legacy-review@example.test",
      curso: course.title, courseSlug: course.slug, courseId: course.legacyId, monto: "$100", montoCents: 10000,
      fecha: "01/01/2026", metodo: "Mercado Pago", estado: "Pendiente", createdAt: new Date().toISOString(),
      paymentProvider: "mercadopago", accessDurationMonths: 1 });
    await applyOrderTransition({ source: "mercadopago", reference: "legacy-review", status: "Pagado", reason: "test",
      providerEventId: "legacy-review-event", providerPaymentId: "legacy-review-payment", paymentStatus: "approved" });
    assert.equal((await repos.orders.findByReference("legacy-review"))?.fulfillmentIssue, "legacy_access_review");
    assert.equal((await repos.enrollments.findById(historical.id))?.accessModel, undefined);
    assert.deepEqual((await repos.enrollments.findById(historical.id))?.completedLessonIds, ["old-lesson"]);
    assert.equal(await AccessPeriodModel.countDocuments({ orderId: "legacy-review" }), 0);
    await repos.enrollments.updateCompletedLesson(purchaseEnrollment.id, "lesson-1", true);
    const repeatInput = { courseSlug: course.slug, nombre: "New Student", email: "new@example.test", dni: "33123456" };
    await assert.rejects(checkout(repeatInput), /acceso vigente/);
    await AccessPeriodModel.updateOne({ orderId: newOrder!.id }, { $set: {
      activatedAt: "2020-01-01T00:00:00.000Z", expiresAt: "2020-02-01T00:00:00.000Z" } });
    await archiveDueCourses();
    assert.equal((await repos.courses.findById(course.legacyId))?.status, "published");
    assert.equal((await repos.courseArchives.findByCourseId(course.legacyId)), null);
    assert.equal((await api<{ data: { id: number }[] }>(server.baseUrl, "/api/courses")).body.data.some((item) => item.id === course.legacyId), true);
    assert.equal((await api(server.baseUrl, `/api/admin/courses/${course.legacyId}`, { method: "DELETE", token: adminLogin.body.data.token })).status, 400);
    const conversationA = await repos.conversations.findByStudentAndCourse("new@example.test", course.legacyId);
    assert.ok(conversationA);
    let leaked = false;
    socketA.on("message", () => { leaked = true; });
    const expiredClosed = once(socketA, "close");
    publishChatChanged(conversationA, { id: "msg-expired", text: "No entregar", authorEmail: "teacher@example.test", authorRole: "profesor", time: "", createdAt: new Date().toISOString() });
    assert.equal((await expiredClosed)[0], 1008);
    assert.equal(leaked, false);
    assert.equal((await api(server.baseUrl, chatPath(purchaseEnrollment.id), { token: tokenA })).status, 403);
    assert.equal((await sendChat(chatPath(purchaseEnrollment.id), tokenA, "No autorizado")).status, 403);
    assert.equal((await api(server.baseUrl, chatPath(purchaseEnrollment.id), { token: tokenB })).status, 404);
    delete process.env.ROZENBLUM_ACCESS_PERIODS_EXPERIMENT;
    // Expiry/archive restrictions remain in force independent of commercial flags.
    assert.equal((await api(server.baseUrl, chatPath(purchaseEnrollment.id), { token: tokenA })).status, 403);
    process.env.ROZENBLUM_ACCESS_PERIODS_EXPERIMENT = "1";
    assert.equal((await api(server.baseUrl, `/api/admin/courses/${course.legacyId}`, { method: "PATCH", token: adminLogin.body.data.token, body: JSON.stringify({ status: "draft" }) })).status, 200);
    assert.equal((await sendChat(chatPath(enrollmentB!.id), tokenB, "Curso oculto, acceso vigente")).status, 201);
    assert.equal((await view(enrollmentB!.id, tokenB)).status, 200);
    assert.equal((await api(server.baseUrl, `/api/courses/${course.slug}`)).status, 404);
    await assert.rejects(checkout({ courseSlug: course.slug, nombre: "Other", email: "hidden@example.test", dni: "33123480" }));
    assert.equal((await api(server.baseUrl, `/api/admin/courses/${course.legacyId}`, { method: "PATCH", token: adminLogin.body.data.token, body: JSON.stringify({ status: "published" }) })).status, 200);
    const deniedSocket = new WebSocket(server.baseUrl.replace(/^http:/, "ws:") + "/api/chat/socket", { origin: "http://localhost:3000" });
    await once(deniedSocket, "open");
    const deniedClosed = once(deniedSocket, "close");
    deniedSocket.send(JSON.stringify({ type: "subscribe", token: tokenA, path: chatPath(purchaseEnrollment.id) }));
    assert.equal((await deniedClosed)[0], 1008);
    assert.equal((await view(purchaseEnrollment.id, tokenA)).status, 403);
    const bView = await view(enrollmentB!.id, tokenB);
    assert.equal(bView.status, 200);
    assert.match(JSON.stringify(bView.body), /PRIVATE-PERIOD-LESSON/);
    const aList = await api(server.baseUrl, "/api/student/enrollments", { token: tokenA });
    assert.equal(aList.status, 200);
    assert.doesNotMatch(JSON.stringify(aList.body), /PRIVATE-PERIOD-LESSON|private\.pdf/);
    assert.equal((await view(enrollmentB!.id, tokenA)).status, 404);
    assert.equal((await progress(purchaseEnrollment.id, tokenA, true)).status, 403);
    assert.equal((await progress(purchaseEnrollment.id, tokenA, false)).status, 403);
    assert.equal((await progress(enrollmentB!.id, tokenB, true)).status, 200);
    assert.equal((await progress(enrollmentB!.id, tokenB, false)).status, 200);
    assert.equal((await progress(enrollmentB!.id, tokenA, true)).status, 404);
    assert.equal((await material(tokenA)).status, 403);
    const bMaterial = await material(tokenB);
    assert.equal(bMaterial.status, 200);
    assert.equal(new URL(bMaterial.body.data.url).searchParams.get("X-Amz-Expires"), "300");
    assert.equal((await api(server.baseUrl, `/api/admin/courses/${course.legacyId}`, { method: "PATCH", token: adminLogin.body.data.token, body: JSON.stringify({ accessDurationMonths: 6 }) })).status, 200);
    assert.equal((await AccessPeriodModel.findOne({ orderId: newOrder!.id }).lean())?.durationMonths, 3);
    const [renewalA, renewalB] = await Promise.all([checkout(repeatInput), checkout(repeatInput)]);
    assert.equal(renewalA.order.id, renewalB.order.id);
    assert.notEqual(renewalA.order.id, purchase.order.id);
    assert.equal(await OrderModel.countDocuments({ email: "new@example.test", courseId: course.legacyId }), 2);
    const renewalOrder = await repos.orders.findByReference(renewalA.order.id);
    assert.equal(renewalOrder?.accessDurationMonths, 6);
    await applyOrderTransition({ source: "mercadopago", reference: renewalA.order.id, status: "Pagado", reason: "test",
      providerEventId: "renewal-event", providerPaymentId: "payment-renewal", paymentStatus: "approved" });
    await applyOrderTransition({ source: "mercadopago", reference: renewalA.order.id, status: "Pagado", reason: "test",
      providerEventId: "renewal-event", providerPaymentId: "payment-renewal", paymentStatus: "approved" });
    const history = await AccessPeriodModel.find({ enrollmentId: purchaseEnrollment.id }).lean();
    assert.equal(history.length, 2);
    assert.deepEqual(new Set(history.map((item) => item.orderId)), new Set([newOrder!.id, renewalA.order.id]));
    assert.equal(await EnrollmentModel.countDocuments({ studentEmail: "new@example.test", courseId: course.legacyId }), 1);
    assert.deepEqual((await repos.enrollments.findById(purchaseEnrollment.id))?.completedLessonIds, ["lesson-1"]);
    assert.equal((await view(purchaseEnrollment.id, tokenA)).status, 200);
    const renewedSocket = await subscribe(tokenA, chatPath(purchaseEnrollment.id));
    assert.match(JSON.stringify((await api(server.baseUrl, chatPath(purchaseEnrollment.id), { token: tokenA })).body), /Mensaje histórico A/);
    renewedSocket.close();
    socketB.close();
    assert.equal((await material(tokenA)).status, 200);
    assert.equal((await progress(purchaseEnrollment.id, tokenA, false)).status, 200);
    assert.equal((await progress(purchaseEnrollment.id, tokenA, true)).status, 200);
    const financial = (reference: string, status: "Pagado" | "En disputa" | "Reembolsado", event: string, paymentId: string) =>
      applyOrderTransition({ source: "mercadopago", reference, status, reason: "test", providerEventId: event, providerPaymentId: paymentId, paymentStatus: status });
    await financial(newOrder!.id, "Reembolsado", "refund-old", "payment-checkout");
    await financial(newOrder!.id, "Reembolsado", "refund-old", "payment-checkout");
    assert.equal((await AccessPeriodModel.findOne({ orderId: newOrder!.id }).lean())?.status, "refunded");
    assert.equal((await AccessPeriodModel.findOne({ orderId: renewalA.order.id }).lean())?.status, "active");
    assert.equal((await repos.enrollments.findById(purchaseEnrollment.id))?.status, "Activo");
    // Different duplicate refund notifications can race for one payment.
    // Both must converge without revoking an independent renewal.
    await Promise.all([
      financial(newOrder!.id, "Reembolsado", "refund-old-race-a", "payment-checkout"),
      financial(newOrder!.id, "Reembolsado", "refund-old-race-b", "payment-checkout"),
    ]);
    assert.equal((await repos.orders.findByReference(newOrder!.id))?.estado, "Reembolsado");
    assert.equal((await AccessPeriodModel.findOne({ orderId: newOrder!.id }).lean())?.status, "refunded");
    assert.equal((await AccessPeriodModel.findOne({ orderId: renewalA.order.id }).lean())?.status, "active");
    assert.equal(await EnrollmentModel.countDocuments({ studentEmail: "new@example.test", courseId: course.legacyId }), 1);
    await financial(renewalA.order.id, "En disputa", "dispute-renewal", "payment-renewal");
    assert.equal((await AccessPeriodModel.findOne({ orderId: renewalA.order.id }).lean())?.status, "disputed");
    assert.equal((await repos.enrollments.findById(purchaseEnrollment.id))?.status, "Revocado");
    assert.equal((await material(tokenA)).status, 403);
    assert.equal((await progress(purchaseEnrollment.id, tokenA, false)).status, 403);
    assert.equal((await api(server.baseUrl, chatPath(purchaseEnrollment.id), { token: tokenA })).status, 403);
    const disputedList = await api<{ data: EnrollmentDTO[] }>(server.baseUrl, "/api/student/enrollments", { token: tokenA });
    assert.equal(disputedList.body.data[0]?.individualAccess?.state, "revoked");
    assert.equal(disputedList.body.data[0]?.individualAccess?.canRenew, false);
    assert.deepEqual(disputedList.body.data[0]?.modules, []);
    const disputedAdmin = await api<{ data: EnrollmentDTO[] }>(server.baseUrl, "/api/admin/enrollments", { token: adminLogin.body.data.token });
    assert.equal(disputedAdmin.body.data.find((item) => item.id === purchaseEnrollment.id)?.effectiveAccess, "revoked");
    await financial(renewalA.order.id, "Pagado", "resolved-renewal", "payment-renewal");
    assert.equal((await repos.enrollments.findById(purchaseEnrollment.id))?.status, "Activo");
    const setPeriodStatus = repos.accessPeriods.setStatus.bind(repos.accessPeriods);
    repos.accessPeriods.setStatus = async () => { throw new Error("injected refund failure"); };
    await assert.rejects(financial(renewalA.order.id, "Reembolsado", "refund-failed", "payment-renewal"), /injected refund failure/);
    repos.accessPeriods.setStatus = setPeriodStatus;
    assert.equal((await repos.orders.findByReference(renewalA.order.id))?.estado, "Pagado");
    assert.equal((await AccessPeriodModel.findOne({ orderId: renewalA.order.id }).lean())?.status, "active");
    assert.equal((await repos.enrollments.findById(purchaseEnrollment.id))?.status, "Activo");
    await financial(renewalA.order.id, "Reembolsado", "refund-renewal", "payment-renewal");
    assert.equal((await AccessPeriodModel.findOne({ orderId: renewalA.order.id }).lean())?.status, "refunded");
    assert.equal((await repos.enrollments.findById(purchaseEnrollment.id))?.status, "Revocado");
    assert.equal((await material(tokenA)).status, 403);
    assert.equal((await sendChat(chatPath(purchaseEnrollment.id), tokenA, "Bloqueado por reembolso")).status, 403);
    const refundedList = await api<{ data: EnrollmentDTO[] }>(server.baseUrl, "/api/student/enrollments", { token: tokenA });
    assert.equal(refundedList.body.data[0]?.individualAccess?.state, "revoked");
    const refundedAdmin = await api<{ data: EnrollmentDTO[] }>(server.baseUrl, "/api/admin/enrollments", { token: adminLogin.body.data.token });
    assert.equal(refundedAdmin.body.data.find((item) => item.id === purchaseEnrollment.id)?.effectiveAccess, "revoked");
    await financial(renewalA.order.id, "Pagado", "late-approved", "payment-renewal");
    assert.equal((await repos.enrollments.findById(purchaseEnrollment.id))?.status, "Revocado");
    assert.deepEqual((await repos.enrollments.findById(purchaseEnrollment.id))?.completedLessonIds, ["lesson-1"]);
    const enrollment = await repos.enrollments.create({ studentEmail: "student@example.test", studentName: "Student",
      courseId: course.legacyId, status: "Pendiente", completedLessonIds: ["1.1"], pendingPeriodOrderId: "approved" });
    const createOrder = async (id: string, months?: number) => repos.orders.create({ id, externalReference: id,
      alumno: "Student", email: "student@example.test", curso: course.title, courseSlug: course.slug,
      courseId: course.legacyId, monto: "$100", montoCents: 10000, fecha: "01/01/2026", metodo: "Mercado Pago",
      estado: "Pendiente", createdAt: new Date().toISOString(), paymentProvider: "mercadopago",
      ...(months ? { accessDurationMonths: months } : {}) });
    const transition = (id: string, status: "Pagado" | "Rechazado", event: string) => applyOrderTransition({
      source: "mercadopago", reference: id, status, reason: "test", providerEventId: event,
      providerPaymentId: `payment-${id}`, paymentStatus: status });

    await createOrder("approved", 3);
    await Promise.all([transition("approved", "Pagado", "event-1"), transition("approved", "Pagado", "event-1")]);
    await transition("approved", "Pagado", "event-2");
    const periods = await AccessPeriodModel.find({ orderId: "approved" }).lean();
    assert.equal(periods.length, 1);
    assert.equal(periods[0].enrollmentId, enrollment.id);
    assert.equal(periods[0].durationMonths, 3);
    assert.deepEqual((await repos.enrollments.findById(enrollment.id))?.completedLessonIds, ["1.1"]);

    for (const email of ["other-a@example.test", "other-b@example.test"]) {
      await repos.users.create({ name: "Other", email, role: "alumno", initials: "OT", passwordHash: "test" });
      const id = `order-${email}`;
      await repos.enrollments.create({ studentEmail: email, studentName: "Other", courseId: course.legacyId, status: "Pendiente", pendingPeriodOrderId: id });
      await repos.orders.create({ id, externalReference: id, alumno: "Other", email, curso: course.title,
        courseSlug: course.slug, courseId: course.legacyId, monto: "$100", montoCents: 10000, fecha: "01/01/2026",
        metodo: "Mercado Pago", estado: "Pendiente", createdAt: new Date().toISOString(), paymentProvider: "mercadopago", accessDurationMonths: 1 });
    }
    await Promise.all(["other-a@example.test", "other-b@example.test"].map((email) =>
      transition(`order-${email}`, "Pagado", `event-${email}`)));
    for (const email of ["other-a@example.test", "other-b@example.test"]) {
      assert.equal(await AccessPeriodModel.countDocuments({ orderId: `order-${email}` }), 1);
      assert.equal((await repos.orders.findByReference(`order-${email}`))?.estado, "Pagado");
    }

    // Force both transactions to read their different pending orders before
    // either can proceed to the shared enrollment write fence.
    await AccessPeriodModel.updateOne({ orderId: "approved" }, { $set: {
      activatedAt: "2020-01-01T00:00:00.000Z", expiresAt: "2020-02-01T00:00:00.000Z" } });
    await createOrder("race-a", 3);
    await createOrder("race-b", 3);
    const findOrder = repos.orders.findByReference.bind(repos.orders);
    const arrived = new Set<string>();
    let release!: () => void;
    let barrierTimer!: ReturnType<typeof setTimeout>;
    const barrier = new Promise<void>((resolve, reject) => {
      release = resolve;
      barrierTimer = setTimeout(() => reject(new Error("Concurrent transaction barrier was not reached by both requests")), 10_000);
    });
    repos.orders.findByReference = async (reference) => {
      const order = await findOrder(reference);
      if ((reference === "race-a" || reference === "race-b") && !arrived.has(reference)) {
        arrived.add(reference);
        if (arrived.size === 2) release();
        await barrier;
      }
      return order;
    };
    try {
      await Promise.all([transition("race-a", "Pagado", "race-event-a"), transition("race-b", "Pagado", "race-event-b")]);
    } finally {
      clearTimeout(barrierTimer);
      release();
      repos.orders.findByReference = findOrder;
    }
    const raceOrders = await Promise.all([findOrder("race-a"), findOrder("race-b")]);
    assert.ok(raceOrders.every((item) => item?.estado === "Pagado" && item.paymentId));
    const unresolved = raceOrders.find((item) => item?.fulfillmentIssue === "active_access");
    assert.ok(unresolved);
    assert.equal(raceOrders.filter((item) => !item?.fulfillmentIssue).length, 1);
    const racePeriods = await AccessPeriodModel.find({ orderId: { $in: ["race-a", "race-b"] } }).lean();
    assert.equal(racePeriods.length, 1);
    assert.notEqual(racePeriods[0].orderId, unresolved.id);
    assert.match((await repos.paymentEvents.listByOrder(unresolved.id))[0].reason, /conciliación/);
    const raceUser = await repos.users.findByEmail("student@example.test");
    assert.ok(raceUser);
    const raceToken = createToken({ sub: raceUser.id, role: "alumno", email: raceUser.email, ver: raceUser.sessionVersion ?? 0 });
    assert.equal((await api(server.baseUrl, `/api/student/enrollments/${enrollment.id}`, { token: raceToken })).status, 200);
    const raceAdmin = await api<{ data: EnrollmentDTO[] }>(server.baseUrl, "/api/admin/enrollments", { token: adminLogin.body.data.token });
    assert.equal(raceAdmin.body.data.find((item) => item.id === enrollment.id)?.effectiveAccess, "active");
    await transition(unresolved.id, "Pagado", `retry-${unresolved.id}`);
    assert.equal((await findOrder(unresolved.id))?.fulfillmentIssue, "active_access");
    assert.equal(await AccessPeriodModel.countDocuments({ orderId: { $in: ["race-a", "race-b"] } }), 1);
    assert.deepEqual((await repos.enrollments.findById(enrollment.id))?.completedLessonIds, ["1.1"]);
    // The paid losing order granted no period. After the winning right expires,
    // it must not turn into access merely because the payment remains approved.
    setBusinessClockForTests(() => Date.now() + 2 * 366 * 86_400_000);
    try {
      assert.equal((await api(server.baseUrl, `/api/student/enrollments/${enrollment.id}`, { token: raceToken })).status, 403);
      const noRightRows = await api<{ data: EnrollmentDTO[] }>(server.baseUrl, "/api/admin/enrollments", { token: adminLogin.body.data.token });
      assert.notEqual(noRightRows.body.data.find((item) => item.id === enrollment.id)?.effectiveAccess, "active");
      const withoutRight = await api<{ data: { dashboard: { alumnosActivos: number } } }>(server.baseUrl, "/api/admin/overview", { token: adminLogin.body.data.token });
      // Only the deliberately unmigrated legacy entitlement remains active.
      assert.equal(withoutRight.body.data.dashboard.alumnosActivos, 1);
      assert.equal((await findOrder(unresolved.id))?.estado, "Pagado");
      assert.equal((await findOrder(unresolved.id))?.fulfillmentIssue, "active_access");
      assert.equal(await AccessPeriodModel.countDocuments({ orderId: unresolved.id }), 0);
    } finally {
      setBusinessClockForTests();
    }
    const reconList = (query = "") => api<{ data: { id: string; fulfillmentIssue: string; financialStatus: string; accessStatus: string; period?: unknown }[] }>(
      server.baseUrl, `/api/admin/reconciliations?limit=1${query}`, { token: adminLogin.body.data.token });
    assert.equal((await api(server.baseUrl, "/api/admin/reconciliations")).status, 401);
    assert.equal((await api(server.baseUrl, "/api/admin/reconciliations", { token: raceToken })).status, 403);
    assert.equal((await api(server.baseUrl, "/api/admin/reconciliations", { token: tokenTeacher })).status, 403);
    const originalNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try { assert.equal((await api(server.baseUrl, "/api/admin/reconciliations", { token: adminLogin.body.data.token })).status, 200); }
    finally { if (originalNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = originalNodeEnv; }
    const noPeriodBefore = await reconList(`&issue=active_access&status=Pagado`);
    assert.equal(noPeriodBefore.status, 200);
    assert.equal(noPeriodBefore.body.data.length, 1);
    assert.ok(Number(noPeriodBefore.headers.get("x-total-count")) >= 1);
    assert.equal(noPeriodBefore.body.data.some((item) => item.id === unresolved.id && item.accessStatus === "review" && !item.period), true);
    assert.equal((await reconList("&issue=legacy_access_review&status=Reembolsado")).body.data.length, 0);
    const legacyIssue = await api<{ data: { fulfillmentIssue: string; financialStatus: string; enrollmentId?: string; period?: unknown; events: unknown[] } }>(
      server.baseUrl, "/api/admin/reconciliations/legacy-review", { token: adminLogin.body.data.token });
    assert.equal(legacyIssue.status, 200);
    assert.equal(legacyIssue.body.data.fulfillmentIssue, "legacy_access_review");
    assert.equal(legacyIssue.body.data.financialStatus, "Pagado");
    assert.equal(legacyIssue.body.data.enrollmentId, historical.id);
    assert.equal(legacyIssue.body.data.period, undefined);
    assert.ok(legacyIssue.body.data.events.length > 0);
    assert.equal(JSON.stringify(legacyIssue.body).includes("dniPasswordHash"), false);
    assert.equal(JSON.stringify(legacyIssue.body).includes("paymentUrl"), false);
    await OrderModel.updateOne({ id: purchaseB.order.id }, { $set: { fulfillmentIssue: "active_access" } });
    const withPeriod = await api<{ data: { period?: { id: string; status: string }; enrollmentId?: string } }>(
      server.baseUrl, `/api/admin/reconciliations/${purchaseB.order.id}`, { token: adminLogin.body.data.token });
    assert.equal(withPeriod.body.data.enrollmentId, enrollmentB!.id);
    assert.equal(withPeriod.body.data.period?.status, "active");
    await OrderModel.updateOne({ id: purchaseB.order.id }, { $unset: { fulfillmentIssue: 1 } });
    assert.equal((await reconList("&status=NoValido")).status, 400);
    assert.equal((await reconList("&issue=course_closed")).status, 400);
    const reconBefore = { order: await findOrder(unresolved.id), periods: await AccessPeriodModel.countDocuments({ orderId: unresolved.id }),
      events: (await repos.paymentEvents.listByOrder(unresolved.id)).length };
    const readOnlyDetail = await api(server.baseUrl, `/api/admin/reconciliations/${unresolved.id}`, { token: adminLogin.body.data.token });
    assert.equal(readOnlyDetail.status, 200);
    assert.deepEqual(await findOrder(unresolved.id), reconBefore.order);
    assert.equal(await AccessPeriodModel.countDocuments({ orderId: unresolved.id }), reconBefore.periods);
    assert.equal((await repos.paymentEvents.listByOrder(unresolved.id)).length, reconBefore.events);
    await financial(unresolved.id, "En disputa", "recon-dispute", `payment-${unresolved.id}`);
    const disputedRecon = await api<{ data: { financialStatus: string; accessStatus: string; events: { nextStatus: string }[] } }>(
      server.baseUrl, `/api/admin/reconciliations/${unresolved.id}`, { token: adminLogin.body.data.token });
    assert.equal(disputedRecon.body.data.financialStatus, "En disputa");
    assert.equal(disputedRecon.body.data.accessStatus, "revoked");
    assert.ok(disputedRecon.body.data.events.some((event) => event.nextStatus === "En disputa"));
    assert.equal((await AccessPeriodModel.countDocuments({ orderId: unresolved.id })), reconBefore.periods);
    assert.equal((await repos.paymentEvents.listByOrder(unresolved.id)).length, reconBefore.events + 1);
    await financial(unresolved.id, "Reembolsado", "refund-no-period", `payment-${unresolved.id}`);
    const refundedDetail = await api<{ data: { financialStatus: string; accessStatus: string; events: { nextStatus: string }[] } }>(
      server.baseUrl, `/api/admin/reconciliations/${unresolved.id}`, { token: adminLogin.body.data.token });
    assert.equal(refundedDetail.body.data.financialStatus, "Reembolsado");
    assert.equal(refundedDetail.body.data.accessStatus, "revoked");
    assert.ok(refundedDetail.body.data.events.some((event) => event.nextStatus === "Reembolsado"));
    assert.equal((await findOrder(unresolved.id))?.estado, "Reembolsado");
    assert.equal((await repos.enrollments.findById(enrollment.id))?.status, "Activo");
    assert.equal((await AccessPeriodModel.findOne({ orderId: racePeriods[0].orderId }).lean())?.status, "active");

    await createOrder("rejected", 3);
    await transition("rejected", "Rechazado", "event-rejected");
    assert.equal(await AccessPeriodModel.countDocuments({ orderId: "rejected" }), 0);
    await createOrder("legacy");
    await transition("legacy", "Pagado", "event-legacy");
    assert.equal(await AccessPeriodModel.countDocuments({ orderId: "legacy" }), 0);

    await repos.enrollments.updateStatus(enrollment.id, "Pendiente");
    await AccessPeriodModel.updateMany({ enrollmentId: enrollment.id }, { $set: {
      activatedAt: "2020-01-01T00:00:00.000Z", expiresAt: "2020-02-01T00:00:00.000Z" } });
    await createOrder("rollback", 3);
    repos.accessPeriods.create = async () => { throw new Error("injected period failure"); };
    await assert.rejects(transition("rollback", "Pagado", "event-rollback"), /injected period failure/);
    assert.equal((await repos.enrollments.findById(enrollment.id))?.status, "Pendiente");
    assert.equal((await repos.orders.findByReference("rollback"))?.estado, "Pendiente");
    assert.equal(await AccessPeriodModel.countDocuments({ orderId: "rollback" }), 0);
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previousNodeEnv;
    if (previousCreation === undefined) delete process.env.ROZENBLUM_ON_DEMAND_COURSE_CREATION; else process.env.ROZENBLUM_ON_DEMAND_COURSE_CREATION = previousCreation;
    if (previousSales === undefined) delete process.env.ROZENBLUM_ON_DEMAND_SALES; else process.env.ROZENBLUM_ON_DEMAND_SALES = previousSales;
    delete process.env.ROZENBLUM_ACCESS_PERIODS_EXPERIMENT;
    setPaymentGatewayForTests(null);
    setR2ClientForTests(undefined);
    r2Client.destroy();
    await server.close();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});
