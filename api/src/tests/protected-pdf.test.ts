import assert from "node:assert/strict";
import { test } from "node:test";
import { S3Client } from "@aws-sdk/client-s3";
import { hashPassword } from "../lib/password.js";
import { createMockRepositories } from "../repositories/mock.js";
import { setRepositoriesForTests } from "../repositories/index.js";
import { archiveExpiredCourse } from "../services/course-archive.js";
import { setR2ClientForTests, validateProtectedMaterial } from "../services/media.js";
import type { StoredModule } from "../types.js";
import { api, startTestServer } from "./helpers.js";

test("R2 materials need enrollment and matching course before issuing temporary downloads", async () => {
  const repos = createMockRepositories();
  setRepositoriesForTests(repos);
  const password = "private-pdf-test-password";
  const [teacher, student, otherStudent, admin] = await Promise.all([
    repos.users.create({ name: "PDF Teacher", email: "pdf-teacher@example.test", role: "profesor", initials: "PT", passwordHash: await hashPassword(password) }),
    repos.users.create({ name: "PDF Student", email: "pdf-student@example.test", role: "alumno", initials: "PS", passwordHash: await hashPassword(password) }),
    repos.users.create({ name: "Other Student", email: "pdf-other@example.test", role: "alumno", initials: "OS", passwordHash: await hashPassword(password) }),
    repos.users.create({ name: "PDF Admin", email: "pdf-admin@example.test", role: "admin", initials: "PA", passwordHash: await hashPassword(password) }),
  ]);
  const course = await repos.courses.create({
    title: "PDF privado de prueba", description: "Datos ficticios aislados", priceCents: 1000,
    duration: "Online", level: "Inicial", professor: teacher.name, professorEmail: teacher.email,
    status: "published", img: "", expiresOn: "2099-12-31",
  });
  const otherCourse = await repos.courses.create({
    title: "Otro curso", description: "Datos ficticios aislados", priceCents: 1000,
    duration: "Online", level: "Inicial", professor: teacher.name, professorEmail: teacher.email,
    status: "published", img: "", expiresOn: "2099-12-31",
  });
  const enrollment = await repos.enrollments.create({
    studentEmail: student.email, studentName: student.name, courseId: course.legacyId, status: "Activo",
  });
  await repos.enrollments.create({
    studentEmail: student.email, studentName: student.name, courseId: otherCourse.legacyId, status: "Activo",
  });
  const otherEnrollment = await repos.enrollments.create({
    studentEmail: otherStudent.email, studentName: otherStudent.name, courseId: otherCourse.legacyId, status: "Activo",
  });
  const blankModules: StoredModule[] = [{ id: 1, title: "Módulo", position: 1, lessons: [{
    id: "1.1", title: "Material PDF", type: "doc", position: 1, content: [],
  }] }];
  await repos.courses.saveModules(course.legacyId, blankModules, course.revision ?? 0);
  const server = await startTestServer();
  const putRequests: Array<Record<string, unknown>> = [];
  const r2Client = new S3Client({
    region: "auto", endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID!, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY! }, forcePathStyle: true,
  });
  r2Client.send = async (command) => { putRequests.push(command.input as Record<string, unknown>); return {} as never; };
  setR2ClientForTests(r2Client);
  try {
    const login = async (email: string) => {
      const response = await api<{ data: { token: string } }>(server.baseUrl, "/api/auth/login", {
        method: "POST", body: JSON.stringify({ email, password }),
      });
      assert.equal(response.status, 200);
      return response.body.data.token;
    };
    const studentToken = await login(student.email);
    const otherStudentToken = await login(otherStudent.email);
    const teacherToken = await login(teacher.email);
    const adminToken = await login(admin.email);
    const documentPath = (courseId: number, resourceId: string) => `/api/student/courses/${courseId}/materials/${resourceId}/access`;
    const uploaded = await fetch(`${server.baseUrl}/api/teacher/courses/${course.legacyId}/materials`, {
      method: "POST",
      headers: { authorization: `Bearer ${teacherToken}`, "content-type": "application/pdf", "x-file-name": "materialo.pdf" },
      body: Buffer.from("%PDF-1.7\nfake isolated document"),
    });
    assert.equal(uploaded.status, 201);
    const uploadData = (await uploaded.json() as { data: { resourceId: string; name: string; contentType: string; size: number; url?: string } }).data;
    assert.match(uploadData.resourceId, /^[0-9a-f-]{36}$/i);
    assert.equal(uploadData.name, "materialo.pdf");
    assert.equal(uploadData.contentType, "application/pdf");
    assert.equal(uploadData.url, undefined);
    assert.equal(putRequests.length, 1);
    assert.equal(putRequests[0]?.Bucket, "rozenblum-test-private");
    assert.equal(putRequests[0]?.Key, `course-materials/${course.legacyId}/${uploadData.resourceId}`);
    assert.equal(putRequests[0]?.ACL, undefined);

    const officeSamples = [
      ["materialo.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
      ["materialo.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
      ["materialo.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
    ] as const;
    const materialUploads = [uploadData];
    for (const [name, contentType] of officeSamples) {
      const officeEntry = name.endsWith(".docx") ? "word/document.xml"
        : name.endsWith(".xlsx") ? "xl/workbook.xml" : "ppt/presentation.xml";
      const bytes = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04, 1]), Buffer.from(`[Content_Types].xml ${officeEntry}`)]);
      assert.equal(validateProtectedMaterial(bytes, name, contentType), contentType);
      const officeUpload = await fetch(`${server.baseUrl}/api/teacher/courses/${course.legacyId}/materials`, {
        method: "POST", headers: { authorization: `Bearer ${teacherToken}`, "content-type": contentType, "x-file-name": name }, body: bytes,
      });
      assert.equal(officeUpload.status, 201);
      materialUploads.push((await officeUpload.json() as { data: typeof uploadData }).data);
    }
    assert.equal(putRequests.length, 4);

    const modulesWithPdf: StoredModule[] = [{ id: 1, title: "Módulo", position: 1, lessons: [{
      id: "1.1", title: "Material PDF", type: "doc", position: 1, content: [],
      document: { version: 1, blocks: materialUploads.map((material, index) => ({
        id: `file_${index}`, type: "file", props: {
          name: material.name, url: "", protectedResourceId: material.resourceId,
          contentType: material.contentType, courseId: course.legacyId,
        }, content: "", children: [],
      })) },
    }] }];
    const currentCourse = await repos.courses.findById(course.legacyId);
    assert.ok(currentCourse);
    await repos.courses.saveModules(course.legacyId, modulesWithPdf, currentCourse.revision ?? 0);

    const studentDto = await api<{ data: { modules: { lessons: { document?: { blocks: Record<string, unknown>[] } }[] }[] } }>(
      server.baseUrl, `/api/student/enrollments/${enrollment.id}`, { token: studentToken },
    );
    assert.equal(studentDto.status, 200);
    const serializedBlock = studentDto.body.data.modules[0]?.lessons[0]?.document?.blocks[0];
    assert.ok(serializedBlock);
    assert.equal(JSON.stringify(serializedBlock).includes("r2.cloudflarestorage.com"), false);

    assert.equal((await api(server.baseUrl, documentPath(course.legacyId, uploadData.resourceId))).status, 401);
    const allowed = await api<{ data: { url: string; expiresAt: string } }>(server.baseUrl,
      documentPath(course.legacyId, uploadData.resourceId), { token: studentToken });
    assert.equal(allowed.status, 200);
    const signed = new URL(allowed.body.data.url);
    assert.equal(signed.hostname, "0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com");
    assert.equal(signed.searchParams.get("X-Amz-Expires"), "300");
    assert.ok(signed.searchParams.get("X-Amz-Signature"));
    assert.equal(signed.pathname.endsWith(`/rozenblum-test-private/course-materials/${course.legacyId}/${uploadData.resourceId}`), true);
    for (const material of materialUploads.slice(1)) {
      const officeAccess = await api<{ data: { url: string } }>(server.baseUrl,
        documentPath(course.legacyId, material.resourceId), { token: studentToken });
      assert.equal(officeAccess.status, 200);
      const officeUrl = new URL(officeAccess.body.data.url);
      assert.match(officeUrl.searchParams.get("response-content-disposition") ?? "", /^attachment;/);
      assert.equal(officeUrl.searchParams.get("X-Amz-Expires"), "300");
    }
    assert.ok(Date.parse(allowed.body.data.expiresAt) > Date.now());

    assert.equal((await api(server.baseUrl, documentPath(otherCourse.legacyId, uploadData.resourceId), { token: studentToken })).status, 403);
    assert.equal((await api(server.baseUrl, documentPath(course.legacyId, uploadData.resourceId), { token: otherStudentToken })).status, 403);
    assert.equal((await api(server.baseUrl, `/api/student/courses/${course.legacyId}/materials/${uploadData.resourceId}/access`, { token: studentToken })).status, 200);
    await repos.enrollments.setExpiresAt(enrollment.id, "2000-01-01T00:00:00.000Z");
    assert.equal((await api(server.baseUrl, documentPath(course.legacyId, uploadData.resourceId), { token: studentToken })).status, 403);
    await repos.enrollments.setExpiresAt(enrollment.id, undefined);
    await repos.enrollments.updateStatus(enrollment.id, "Revocado");
    assert.equal((await api(server.baseUrl, documentPath(course.legacyId, uploadData.resourceId), { token: studentToken })).status, 403);
    await repos.enrollments.updateStatus(enrollment.id, "Activo");
    await repos.enrollments.updateStatus(otherEnrollment.id, "Revocado");

    const teacherAccess = await api<{ data: { url: string } }>(server.baseUrl,
      `/api/teacher/courses/${course.legacyId}/materials/${uploadData.resourceId}/access`, { token: teacherToken });
    assert.equal(teacherAccess.status, 200);
    const adminAccess = await api(server.baseUrl,
      `/api/teacher/courses/${course.legacyId}/materials/${uploadData.resourceId}/access`, { token: adminToken });
    assert.equal(adminAccess.status, 200);

    const beforeArchive = await repos.courses.findById(course.legacyId);
    assert.ok(beforeArchive);
    await repos.courses.update(course.legacyId, { expiresOn: "2000-01-01" }, beforeArchive.revision ?? 0);
    assert.equal(await archiveExpiredCourse(course.legacyId), "archived");
    const archivedCourse = await repos.courses.findById(course.legacyId);
    assert.ok(archivedCourse);
    await repos.courses.update(course.legacyId, { expiresOn: "2099-12-31" }, archivedCourse.revision ?? 0);
    assert.equal((await api(server.baseUrl, documentPath(course.legacyId, uploadData.resourceId), { token: studentToken })).status, 403);
  } finally {
    setR2ClientForTests(undefined);
    r2Client.destroy();
    await server.close();
  }
});
