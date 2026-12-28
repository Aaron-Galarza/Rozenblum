import { Router } from "express";
import {
  adminCoursePatchSchema,
  adminUserPatchSchema,
  adminUserSchema,
  coursePayloadSchema,
  orderStatusSchema,
  practiceAreaInputSchema,
  teamMemberInputSchema,
} from "@rozenblum/shared";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { badRequest, notFound, noStore, sendData, sendPaginated } from "../lib/http.js";
import { parsePagination } from "../lib/pagination.js";
import {
  createAdminUser,
  getAdminOrderEvents,
  deleteAdminUser,
  listAdminUsers,
  updateAdminOrder,
  updateAdminUser,
} from "../services/admin.js";
import { listAdminEvents } from "../services/audit.js";
import { streamAdminExport, type OrderExportFilters } from "../services/admin-export.js";
import {
  getAdminOverview,
  listAdminEnrollments,
  listAdminOrders,
} from "../services/dashboard.js";
import {
  createEmptyCourseForAdmin,
  deleteCourse,
  getCourseByRequestId,
  updateCourse,
} from "../services/courses.js";
import { countContacts, listContacts } from "../services/contact.js";
import { listArchivedCourses } from "../services/course-archive.js";
import {
  createPracticeArea, createTeamMember, deletePracticeArea, deleteTeamMember,
  listPracticeAreas, listTeamMembers, updatePracticeArea, updateTeamMember,
} from "../services/home-admin.js";
import { assertManagedImageUrl } from "../services/media.js";
import { getAdminReconciliation, listAdminReconciliations } from "../services/admin-reconciliation.js";
import { accessCapabilities } from "../lib/access-capabilities.js";
import type { OrderStatus } from "@rozenblum/shared";
import {
  asyncRoute,
  numericParam,
  parseBody,
  requestIdempotencyKey,
  requestRevision,
  type ApiRequest,
} from "./helpers.js";

export const adminRouter = Router();

/** Optional human explanation attached to a destructive administrative action. */
function requestReason(req: ApiRequest): string | undefined {
  const raw = req.query.reason;
  if (typeof raw !== "string") return undefined;
  const reason = raw.trim();
  return reason.length >= 5 && reason.length <= 500 ? reason : undefined;
}

adminRouter.use(requireAuth, requireRole("admin"));

adminRouter.get("/reconciliations", noStore, asyncRoute(async (req, res) => {
  const issueParam = req.query.issue;
  const issue = issueParam === "active_access" || issueParam === "legacy_access_review" ? issueParam : undefined;
  if (issueParam !== undefined && issue === undefined) throw badRequest("El filtro de incidencia no es válido.");
  const statusParam = req.query.status;
  const statuses: OrderStatus[] = ["Pagado", "Pendiente", "Rechazado", "Vencido", "En disputa", "Reembolsado"];
  const status = typeof statusParam === "string" && statuses.includes(statusParam as OrderStatus) ? statusParam as OrderStatus : undefined;
  if (statusParam !== undefined && status === undefined) throw badRequest("El filtro de estado financiero no es válido.");
  const page = parsePagination(req, { limit: 50 });
  const result = await listAdminReconciliations(page, issue, status);
  sendPaginated(res, result.items, result.total, { ...page, limit: Math.min(page.limit, 100) });
}));

adminRouter.get("/reconciliations/:reference", noStore, asyncRoute(async (req, res) => {
  const detail = await getAdminReconciliation(req.params.reference);
  if (!detail) throw notFound("Incidencia de conciliación no encontrada.");
  sendData(res, detail);
}));

adminRouter.get(
  "/overview",
  asyncRoute(async (req, res) => {
    const { overview, totals } = await getAdminOverview(parsePagination(req));
    res.setHeader("X-Total-Students", String(totals.alumnos));
    res.setHeader("X-Total-Professors", String(totals.profesores));
    res.setHeader("X-Total-Courses", String(totals.cursos));
    res.setHeader("X-Total-Orders", String(totals.orders));
    res.setHeader("X-Total-Enrollments", String(totals.inscripciones));
    sendData(res, { ...overview, capabilities: accessCapabilities() });
  }),
);

adminRouter.get("/team-members", asyncRoute(async (_req, res) => {
  sendData(res, await listTeamMembers());
}));
adminRouter.post("/team-members", asyncRoute(async (req, res) => {
  const input = parseBody(teamMemberInputSchema, req.body);
  if (input.img) assertManagedImageUrl(input.img, "professors");
  sendData(res, await createTeamMember(input), 201);
}));
adminRouter.patch("/team-members/:id", asyncRoute(async (req, res) => {
  const input = parseBody(teamMemberInputSchema, req.body);
  const current = (await listTeamMembers()).find((member) => member.id === req.params.id);
  if (input.img && input.img !== current?.img) assertManagedImageUrl(input.img, "professors");
  sendData(res, await updateTeamMember(req.params.id, input));
}));
adminRouter.delete("/team-members/:id", asyncRoute(async (req, res) => {
  await deleteTeamMember(req.params.id);
  res.status(204).end();
}));

adminRouter.get("/practice-areas", asyncRoute(async (_req, res) => {
  sendData(res, await listPracticeAreas());
}));
adminRouter.post("/practice-areas", asyncRoute(async (req, res) => {
  sendData(res, await createPracticeArea(parseBody(practiceAreaInputSchema, req.body)), 201);
}));
adminRouter.patch("/practice-areas/:id", asyncRoute(async (req, res) => {
  sendData(res, await updatePracticeArea(req.params.id, parseBody(practiceAreaInputSchema, req.body)));
}));
adminRouter.delete("/practice-areas/:id", asyncRoute(async (req, res) => {
  await deletePracticeArea(req.params.id);
  res.status(204).end();
}));

adminRouter.get(
  "/enrollments",
  asyncRoute(async (req, res) => {
    const page = parsePagination(req);
    const { items, total } = await listAdminEnrollments(page);
    sendPaginated(res, items, total, page);
  }),
);

adminRouter.get(
  "/orders",
  asyncRoute(async (req, res) => {
    const page = parsePagination(req);
    const { items, total } = await listAdminOrders(page);
    sendPaginated(res, items, total, page);
  }),
);

const exportCsv = (kind: "orders" | "enrollments") => asyncRoute(async (req, res) => {
  const filters: OrderExportFilters = {};
  if (kind === "orders") {
    for (const key of ["from", "to"] as const) {
      const value = req.query[key];
      if (value !== undefined && (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))) {
        throw badRequest("El rango de fechas del CSV no es válido.");
      }
      if (typeof value === "string") filters[key] = value;
    }
    for (const key of ["method", "status"] as const) {
      const value = req.query[key];
      if (value !== undefined && (typeof value !== "string" || value.length > 80)) {
        throw badRequest("El filtro del CSV no es válido.");
      }
      if (typeof value === "string" && value) filters[key] = value;
    }
    if (filters.from && filters.to && filters.from > filters.to) {
      throw badRequest("El rango de fechas del CSV no es válido.");
    }
  }
  try {
    await streamAdminExport(res, kind, filters);
  } catch (error) {
    if (res.headersSent) { res.destroy(error as Error); return; }
    throw error;
  }
});

adminRouter.get("/orders/export", exportCsv("orders"));
adminRouter.get("/enrollments/export", exportCsv("enrollments"));

adminRouter.get(
  "/contacts",
  asyncRoute(async (req, res) => {
    const page = parsePagination(req);
    sendPaginated(res, await listContacts(page), await countContacts(), page);
  }),
);

adminRouter.get(
  "/audit",
  asyncRoute(async (req, res) => {
    const page = parsePagination(req);
    const entity = req.query.entity;
    if (entity !== undefined && entity !== "user" && entity !== "course") {
      throw badRequest("El tipo de registro solicitado no es válido.");
    }
    const { events, total } = await listAdminEvents(page, entity);
    sendPaginated(res, events, total, page);
  }),
);

adminRouter.get(
  "/users",
  asyncRoute(async (req, res) => {
    const role = req.query.role;
    if (role !== "alumno" && role !== "profesor") {
      throw badRequest("Especificá role=alumno o role=profesor.");
    }
    const page = parsePagination(req);
    const { users, total } = await listAdminUsers(role, page);
    sendPaginated(res, users, total, page);
  }),
);

adminRouter.post(
  "/users",
  asyncRoute(async (req, res) => {
    const input = parseBody(adminUserSchema, req.body);
    sendData(res, await createAdminUser(input, req.authUser!, requestReason(req)), 201);
  }),
);

adminRouter.patch(
  "/users/:id",
  asyncRoute(async (req, res) => {
    const patch = parseBody(adminUserPatchSchema, req.body);
    sendData(
      res,
      await updateAdminUser(req.params.id, patch, req.authUser!, requestReason(req)),
    );
  }),
);

adminRouter.delete(
  "/users/:id",
  asyncRoute(async (req, res) => {
    await deleteAdminUser(req.params.id, req.authUser!, requestReason(req));
    res.status(204).end();
  }),
);

adminRouter.post(
  "/courses",
  asyncRoute(async (req, res) => {
    const input = parseBody(coursePayloadSchema, req.body);
    const course = await createEmptyCourseForAdmin(
      input,
      requestIdempotencyKey(req),
      req.authUser!,
    );
    res.setHeader("ETag", `"${course.revision ?? 0}"`);
    sendData(res, course, 201);
  }),
);

adminRouter.get("/courses/archived", asyncRoute(async (req, res) => {
  const page = parsePagination(req);
  const { items, total } = await listArchivedCourses(page);
  sendPaginated(res, items, total, page);
}));

/** Safe recovery for a course creation whose response was lost. */
adminRouter.get(
  "/courses/by-request-id/:requestId",
  asyncRoute(async (req, res) => {
    sendData(res, await getCourseByRequestId(req.params.requestId));
  }),
);

adminRouter.patch(
  "/courses/:courseId",
  asyncRoute(async (req, res) => {
    const courseId = numericParam(req.params.courseId, "Curso");
    const patch = parseBody(adminCoursePatchSchema, req.body);
    const course = await updateCourse(courseId, patch, req.authUser!, {
      expectedRevision: requestRevision(req),
    });
    res.setHeader("ETag", `"${course.revision ?? 0}"`);
    sendData(res, course);
  }),
);

adminRouter.delete(
  "/courses/:courseId",
  asyncRoute(async (req, res) => {
    const courseId = numericParam(req.params.courseId, "Curso");
    await deleteCourse(courseId, req.authUser!, { expectedRevision: requestRevision(req) });
    res.status(204).end();
  }),
);

adminRouter.patch(
  "/orders/:id",
  asyncRoute(async (req, res) => {
    const input = parseBody(orderStatusSchema, req.body);
    await updateAdminOrder(req.params.id, input.estado, input.motivo, req.authUser!);
    sendData(res, { id: req.params.id, estado: input.estado });
  }),
);

adminRouter.get("/orders/:id/events", asyncRoute(async (req, res) => {
  sendData(res, await getAdminOrderEvents(req.params.id));
}));
