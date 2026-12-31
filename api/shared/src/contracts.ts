import { z } from "zod";

/* ──────────────────────────────────────────────────────────────────────────────
 * Roles & session
 * ────────────────────────────────────────────────────────────────────────────*/

export const ROLES = ["alumno", "profesor", "admin"] as const;
export type Role = (typeof ROLES)[number];

export const roleSchema = z.enum(ROLES);

export type UserDTO = {
  id: string;
  name: string;
  email: string;
  role: Role;
  initials: string;
  status: "Activo" | "Suspendido";
  img?: string;
};

export type SessionDTO = {
  token: string;
  user: UserDTO;
};

export type LoginInput = {
  email: string;
  password: string;
};

export const loginSchema = z.object({
  email: z.string().trim().email().max(254),
  /**
   * The password of every student account is their DNI. Staff accounts keep a
   * regular password, so this field only enforces a sane length boundary.
   */
  password: z.string().min(1).max(128),
});

/**
 * Self-service password change. The current password is always required, even
 * for the first rotation of a student's DNI-based password. A successful change
 * bumps `sessionVersion`; the API returns a fresh token so the caller keeps a
 * valid session while every previously issued token stops working.
 */
export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1).max(128),
    newPassword: z.string().min(8).max(128),
  })
  .superRefine((value, ctx) => {
    if (value.currentPassword === value.newPassword) {
      ctx.addIssue({
        code: "custom",
        path: ["newPassword"],
        message: "La nueva contraseña debe ser distinta de la actual.",
      });
    }
  });

export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

/**
 * Argentine DNI: 7 or 8 digits, without dots. It is captured during checkout
 * and becomes the student's initial password once the payment is approved.
 */
export const DNI_PATTERN = /^\d{7,8}$/;

export const dniSchema = z
  .string()
  .trim()
  .regex(DNI_PATTERN, "El DNI debe tener 7 u 8 dígitos, sin puntos.");

/* ──────────────────────────────────────────────────────────────────────────────
 * Courses
 * ────────────────────────────────────────────────────────────────────────────*/

export const LESSON_TYPES = ["video", "pdf", "ppt", "doc"] as const;
export type LessonType = (typeof LESSON_TYPES)[number];

export const MODULE_STATUSES = ["locked", "in_progress", "completed"] as const;
export type ModuleStatus = (typeof MODULE_STATUSES)[number];

export type CourseSyllabusModule = {
  mod: number;
  title: string;
  lessons: string[];
};

export type CourseDTO = {
  id: number;
  slug: string;
  title: string;
  description: string;
  /** Display string preserved from the Figma prototype, e.g. "$40.000". */
  price: string;
  /** Canonical amount in ARS cents; source of truth for payments. */
  priceCents: number;
  modules: number;
  duration: string;
  level: string;
  img: string;
  professor: string;
  professorId?: string;
  status: "published" | "draft";
  temario: CourseSyllabusModule[];
  /**
   * Optimistic-concurrency version. Authoring views receive it and must send
   * it back (If-Match) on every update. Public catalogue responses omit it.
   */
  revision?: number;
  /** Days of access after payment; course expiry may end it sooner. */
  accessDays?: number;
  lifecycle?: "on-demand";
  accessDurationMonths?: number;
  /** Last calendar day when the course remains available in Buenos Aires. */
  expiresOn?: string;
  /** ISO instant when new registrations and payment preferences close. */
  enrollmentClosesAt?: string;
};

export type LessonDTO = {
  id: string;
  title: string;
  type: LessonType;
  done: boolean;
  highlight?: boolean;
  position: number;
  content?: LessonBlockDTO[];
  document?: RichLessonDocument;
  /** Idempotency key echoed back when the lesson was created with one. */
  requestId?: string;
};

export type ModuleDTO = {
  id: number;
  title: string;
  status: ModuleStatus;
  position: number;
  lessons: LessonDTO[];
  /** Idempotency key echoed back when the module was created with one. */
  requestId?: string;
};

export type EnrollmentDTO = {
  id: string;
  courseId: number;
  courseSlug: string;
  courseTitle: string;
  courseImg: string;
  courseProfessor: string;
  studentName: string;
  progress: number;
  status: "Activo" | "Pendiente" | "Completado" | "Revocado";
  /** ISO timestamp when the purchased access ends. Absent means no expiry. */
  expiresAt?: string;
  /** Administrative projection; academic completion remains independent. */
  effectiveAccess?: "active" | "expired" | "revoked" | "review";
  /** Safe per-student entitlement summary; only present for the enabled experiment. */
  individualAccess?: {
    state: "active" | "expired" | "pending" | "revoked" | "review";
    activatedAt?: string;
    expiresAt?: string;
    canRenew: boolean;
    paymentReview?: boolean;
  };
  modules: ModuleDTO[];
};

export type ProgressInput = {
  lessonId: string;
  completed: boolean;
};

export const progressSchema = z.object({
  lessonId: z.string().min(1).max(100),
  completed: z.boolean(),
});

/* ──────────────────────────────────────────────────────────────────────────────
 * Lesson content (BlockNotes)
 * ────────────────────────────────────────────────────────────────────────────*/

export const BLOCK_TYPES = [
  "h1",
  "h2",
  "h3",
  "paragraph",
  "bullet",
  "numbered",
  "quote",
  "toggle",
  "link",
  "code",
] as const;

export type BlockType = (typeof BLOCK_TYPES)[number];

export type LessonBlockDTO = {
  id: string;
  type: BlockType;
  content: string;
  items?: string[];
  expanded?: boolean;
  toggleContent?: string;
};

/** Versioned BlockNote JSON. Existing lessons keep their legacy `content` blocks. */
export type RichLessonDocument = {
  version: 1;
  blocks: Record<string, unknown>[];
};

const safeDocumentUrl = (value: string) => {
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") &&
      !url.username && !url.password;
  } catch {
    return false;
  }
};

export const richLessonDocumentSchema = z.object({
  version: z.literal(1),
  blocks: z.array(z.record(z.string(), z.unknown())).min(1).max(500),
}).superRefine((document, ctx) => {
  const allowedBlocks = new Set(["paragraph", "heading", "quote", "bulletListItem", "numberedListItem", "checkListItem", "toggleListItem", "codeBlock", "table", "file", "image", "video", "audio", "youtube", "bookmark"]);
  const serialized = JSON.stringify(document);
  if (serialized.length > 250_000) {
    ctx.addIssue({ code: "custom", message: "El documento supera el tamaño permitido." });
  }
  let count = 0;
  const visit = (value: unknown, depth: number): void => {
    if (depth > 20) {
      ctx.addIssue({ code: "custom", message: "El documento tiene demasiados niveles." });
      return;
    }
    if (typeof value === "string" && value.length > 20_000) {
      ctx.addIssue({ code: "custom", message: "Hay texto demasiado largo en el documento." });
    }
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      if (value.length > 1000) ctx.addIssue({ code: "custom", message: "El documento contiene demasiados elementos." });
      value.forEach((item) => visit(item, depth + 1));
      return;
    }
    for (const [key, item] of Object.entries(value)) {
      count += 1;
      if (count > 20_000) {
        ctx.addIssue({ code: "custom", message: "El documento contiene demasiados elementos." });
        return;
      }
      if (key.startsWith("$") || key.includes(".") || key === "__proto__" || key === "constructor" || key === "prototype") {
        ctx.addIssue({ code: "custom", message: "El documento contiene una propiedad inválida." });
      }
      if ((key === "href" || key === "url") && typeof item === "string" && item && !safeDocumentUrl(item)) {
        ctx.addIssue({ code: "custom", message: "Los enlaces deben usar http o https." });
      }
      visit(item, depth + 1);
    }
  };
  const checkBlocks = (blocks: Record<string, unknown>[], depth = 0) => {
    if (depth > 20) return;
    for (const block of blocks) {
      if (!block || typeof block !== "object" || typeof block.id !== "string" || block.id.length > 100 || !allowedBlocks.has(String(block.type))) {
        ctx.addIssue({ code: "custom", message: "El documento contiene un bloque inválido." });
        continue;
      }
      if (Array.isArray(block.children)) checkBlocks(block.children as Record<string, unknown>[], depth + 1);
    }
  };
  checkBlocks(document.blocks);
  visit(document.blocks, 0);
});

export const lessonBlockSchema = z.object({
  id: z.string().min(1).max(100),
  type: z.enum(BLOCK_TYPES),
  content: z.string().max(20_000),
  items: z.array(z.string().max(20_000)).max(1000).optional(),
  expanded: z.boolean().optional(),
  toggleContent: z.string().max(20_000).optional(),
}).superRefine((block, ctx) => {
  if (block.type !== "link") return;
  try {
    const url = new URL(block.content);
    if (url.protocol === "http:" || url.protocol === "https:") return;
  } catch {
    // An invalid or relative URL cannot be used as a lesson link.
  }
  ctx.addIssue({ code: "custom", path: ["content"], message: "El enlace debe usar http o https." });
});

export const lessonPayloadSchema = z.object({
  title: z.string().trim().min(1).max(180),
  type: z.enum(LESSON_TYPES),
  content: z.array(lessonBlockSchema).max(500).optional(),
  document: richLessonDocumentSchema.optional(),
});

/* ──────────────────────────────────────────────────────────────────────────────
 * Modules / course authoring
 * ────────────────────────────────────────────────────────────────────────────*/

export const modulePayloadSchema = z.object({
  title: z.string().trim().min(1).max(180),
  courseId: z.number().int().positive(),
});

export const reorderSchema = z.object({
  ids: z.array(z.union([z.string(), z.number()])).min(1).max(500),
});

export const courseExpiryDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }, "Ingresá una fecha válida.")
  .refine((value) => value > new Date(Date.now() - 3 * 60 * 60_000).toISOString().slice(0, 10),
    "El vencimiento debe ser posterior a hoy.");

export const coursePayloadSchema = z.object({
  title: z.string().trim().min(3).max(180),
  description: z.string().trim().min(3).max(2000),
  priceCents: z.number().int().nonnegative(),
  level: z.string().trim().min(1).max(60),
  duration: z.string().trim().min(1).max(60),
  professorEmail: z.string().trim().email().max(254),
  status: z.literal("draft").default("draft"),
  img: z.string().trim().url().max(2048).refine(safeDocumentUrl, "La imagen debe usar http o https.").optional(),
  /** Days of access after payment. 0 means the course never expires. */
  accessDays: z.number().int().min(0).max(3650).optional(),
  expiresOn: courseExpiryDateSchema.optional(),
  lifecycle: z.literal("on-demand").optional(),
  accessDurationMonths: z.number().int().min(1).max(120).optional(),
}).superRefine((value, ctx) => {
  if (value.lifecycle === "on-demand") {
    if (value.expiresOn || value.accessDays !== undefined) ctx.addIssue({ code: "custom", message: "El curso on-demand no usa vencimiento global ni días de acceso." });
    if (value.accessDurationMonths === undefined) ctx.addIssue({ code: "custom", message: "Ingresá la duración de acceso en meses." });
  } else if (!value.expiresOn || value.accessDurationMonths !== undefined) {
    ctx.addIssue({ code: "custom", message: "Los cursos legacy requieren fecha de vencimiento." });
  }
});

/* ──────────────────────────────────────────────────────────────────────────────
 * Orders / checkout
 * ────────────────────────────────────────────────────────────────────────────*/

export const ORDER_STATUSES = ["Pagado", "Pendiente", "Rechazado", "Vencido", "En disputa", "Reembolsado"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export type OrderDTO = {
  id: string;
  alumno: string;
  curso: string;
  monto: string;
  fecha: string;
  metodo: string;
  estado: OrderStatus;
  courseSlug?: string;
  externalReference?: string;
  paymentProvider?: "mercadopago" | "manual";
  paymentUrl?: string;
  paymentExpiresAt?: string;
  fulfillmentIssue?: "course_closed" | "payment_expired" | "identity_mismatch" | "account_unavailable" | "active_access" | "legacy_access_review";
};

export const checkoutSchema = z.object({
  courseSlug: z.string().min(1).max(160),
  nombre: z.string().trim().min(3).max(120),
  email: z.string().trim().email().max(254),
  /**
   * Hashed with a unique salt on the order. No account is created here: the
   * student account is created after Mercado Pago confirms payment.
   */
  dni: dniSchema,
}).strict();

export type CheckoutInput = z.infer<typeof checkoutSchema>;

export type CheckoutResultDTO = {
  order: OrderDTO;
  enrollment: EnrollmentDTO | null;
  payment: { provider: "mercadopago"; preferenceId: string; url: string };
  message: string;
};

/* ──────────────────────────────────────────────────────────────────────────────
 * Messaging & notifications
 * ────────────────────────────────────────────────────────────────────────────*/

export type ChatMessageDTO = {
  id: string;
  from: "me" | "prof";
  authorRole: Role;
  authorName: string;
  createdAt: string;
  text: string;
  time: string;
};

export const messagePayloadSchema = z.object({
  text: z.string().trim().min(1).max(2000),
});

export type HomeContentDTO = {
  key: "home";
  brand: {
    locationLabel: string;
    foundedYear: string;
    heroImage: string;
    metrics: { value: string; label: string }[];
    aboutParagraphs: string[];
    footerTagline: string;
  };
  team: TeamMemberDTO[];
  practiceAreas: PracticeAreaDTO[];
};

export type TeamMemberDTO = {
  id: string;
  name: string;
  title: string;
  role: string;
  specialty: string;
  img?: string;
  order: number;
  visible: boolean;
  createdAt: string;
  updatedAt: string;
};

export const practiceAreaIconSchema = z.enum(["briefcase", "family", "shield", "doc", "building", "medical", "badge", "lock", "scales"]);
export type PracticeAreaIcon = z.infer<typeof practiceAreaIconSchema>;
export type PracticeCaseDTO = { id: string; q: string; a: string; order: number };
export type PracticeAreaDTO = {
  id: string;
  title: string;
  desc: string;
  icon: PracticeAreaIcon;
  order: number;
  visible: boolean;
  createdAt: string;
  updatedAt: string;
  casos: PracticeCaseDTO[];
};

export const teamMemberInputSchema = z.object({
  name: z.string().trim().min(3).max(120),
  title: z.string().trim().max(40).default(""),
  role: z.string().trim().min(2).max(120),
  specialty: z.string().trim().max(160).default(""),
  img: z.string().trim().url().max(2048).optional().or(z.literal("")),
  order: z.number().int().min(0).max(10000),
  visible: z.boolean(),
}).strict();
export const practiceCaseSchema = z.object({
  id: z.string().trim().min(1).max(100).optional(),
  q: z.string().trim().min(3).max(240),
  a: z.string().trim().min(3).max(3000),
  order: z.number().int().min(0).max(10000),
}).strict();
export const practiceAreaInputSchema = z.object({
  title: z.string().trim().min(3).max(120),
  desc: z.string().trim().min(3).max(500),
  icon: practiceAreaIconSchema,
  order: z.number().int().min(0).max(10000),
  visible: z.boolean(),
  casos: z.array(practiceCaseSchema).max(100),
}).strict();
export type TeamMemberInputDTO = z.infer<typeof teamMemberInputSchema>;
export type PracticeAreaInputDTO = z.infer<typeof practiceAreaInputSchema>;

export const contactSchema = z.object({
  name: z.string().trim().min(3).max(120),
  email: z.string().trim().email().max(254),
  message: z.string().trim().min(10).max(2000),
});

export type ContactInput = z.infer<typeof contactSchema>;

export type AdminOverviewDTO = {
  capabilities?: {
    periodRightsRecognition: true;
    onDemandCourseManagement: true;
    onDemandCourseCreation: boolean;
    onDemandSales: boolean;
    paymentReconciliations: true;
  };
  dashboard: AdminDashboardDTO;
  alumnos: AdminAlumnoDTO[];
  profesores: AdminProfesorDTO[];
  cursos: AdminCursoDTO[];
  orders: OrderDTO[];
  inscripciones: AdminInscripcionDTO[];
  reportes: AdminReportesDTO;
};

export type AdminUserInput = {
  /** Students are created only from an approved checkout, never by hand. */
  role: "profesor";
  name: string;
  email: string;
  password: string;
};

export const adminUserSchema = z.object({
  role: z.literal("profesor"),
  name: z.string().trim().min(3).max(120),
  email: z.string().trim().email().max(254),
  password: z.string().min(12).max(128),
  img: z.string().trim().url().max(2048).refine(safeDocumentUrl, "La imagen debe usar http o https.").optional(),
});

export const adminUserPatchSchema = z.object({
  name: z.string().trim().min(3).max(120).optional(),
  email: z.string().trim().email().max(254).optional(),
  status: z.enum(["Activo", "Suspendido"]).optional(),
  password: z.string().min(12).max(128).optional(),
  img: z.string().trim().url().max(2048).refine(safeDocumentUrl, "La imagen debe usar http o https.").optional(),
});

export const adminCoursePatchSchema = z.object({
  title: z.string().trim().min(3).max(180).optional(),
  description: z.string().trim().min(3).max(2000).optional(),
  professorEmail: z.string().trim().email().max(254).optional(),
  priceCents: z.number().int().nonnegative().optional(),
  duration: z.string().trim().min(1).max(60).optional(),
  level: z.string().trim().min(1).max(60).optional(),
  status: z.enum(["published", "draft"]).optional(),
  img: z.string().trim().url().max(2048).refine(safeDocumentUrl, "La imagen debe usar http o https.").optional(),
  /** Days of access after payment. 0 means the course never expires. */
  accessDays: z.number().int().min(0).max(3650).optional(),
  expiresOn: courseExpiryDateSchema.optional(),
  accessDurationMonths: z.number().int().min(1).max(120).optional(),
});

export const orderStatusSchema = z.object({
  estado: z.enum(["Pagado", "Pendiente", "Rechazado", "Reembolsado"]),
  motivo: z.string().trim().min(5).max(500),
}).strict();

export type ConversationDTO = {
  id: string;
  courseId: number;
  courseTitle: string;
  peerName: string;
  peerEmail: string;
  messages: ChatMessageDTO[];
};

export type NotificationDTO = {
  id: string;
  icon: string;
  text: string;
  time: string;
  read: boolean;
};

/* ──────────────────────────────────────────────────────────────────────────────
 * Teacher & admin views
 * ────────────────────────────────────────────────────────────────────────────*/

export type TeacherStudentDTO = {
  id: string;
  name: string;
  email: string;
  progress: number;
  last: string;
  msgs: number;
};

export type TeacherCourseDTO = {
  id: number;
  slug: string;
  title: string;
  students: number;
  completion: number;
  img: string;
  status: "published" | "draft";
};

export type TeacherNotificationDTO = {
  id: string;
  courseId: number;
  icon: "enrollment" | "message";
  text: string;
  time: string;
  enrollmentId?: string;
  courseTitle?: string;
  preview?: string;
};

export type TeacherDashboardDTO = {
  activeStudents: number;
  averageProgress: number;
  newEnrollments: number;
  unreadMessages: number;
  courses: TeacherCourseDTO[];
  notifications: TeacherNotificationDTO[];
};

export type CourseDetailDTO = {
  course: CourseDTO;
  modules: ModuleDTO[];
  professor: { name: string; img?: string };
};

export type AdminAlumnoDTO = {
  id: string;
  name: string;
  email: string;
  cursos: number;
  progress: number;
  fecha: string;
  estado: "Activo" | "Suspendido";
};

export type AdminProfesorDTO = {
  id: string;
  name: string;
  email: string;
  cursos: number;
  alumnos: number;
  estado: "Activo" | "Suspendido";
  img?: string;
};

export type AdminCursoDTO = {
  id: number;
  slug: string;
  name: string;
  profesor: string;
  alumnos: number;
  completion: number;
  estado: "Publicado" | "Borrador";
  expiresOn?: string;
  lifecycle?: "on-demand";
  accessDurationMonths?: number;
  /** Optimistic-concurrency version for admin edits. */
  revision?: number;
};

export type ArchivedCourseDTO = {
  id: number;
  title: string;
  professor: string;
  expiresOn: string;
  archivedAt: string;
  enrollments: number;
  completed: number;
  completion: number;
  conversations: number;
  messages: number;
};

export type AdminInscripcionDTO = {
  id: string;
  alumno: string;
  curso: string;
  fecha: string;
  docente: string;
  estado: string;
};

export type MonthlySeriesDTO = { month: string; value: number };

export type AdminReportesDTO = {
  ingresosPorMes: MonthlySeriesDTO[];
  alumnosPorMes: MonthlySeriesDTO[];
  completionPorCurso: { name: string; pct: number }[];
  cursosPopulares: { name: string; count: number; color: string }[];
};

export type AdminDashboardDTO = {
  totalIngresos: string;
  alumnosActivos: number;
  cursosPublicados: number;
  cursosBorrador: number;
  nuevasInscripciones: number;
  ingresosTrend: string;
  alumnosTrend: string;
  reportes: AdminReportesDTO;
  orders: OrderDTO[];
  inscripciones: AdminInscripcionDTO[];
};

/* ──────────────────────────────────────────────────────────────────────────────
 * HTTP envelope
 * ────────────────────────────────────────────────────────────────────────────*/

export type ApiSuccess<T> = { data: T };
export type ApiFailure = {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
};

export type ApiResponse<T> = ApiSuccess<T> | ApiFailure;

export type Paginated<T> = {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
};
