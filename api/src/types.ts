import type {
  CourseDTO,
  CourseSyllabusModule,
  LessonBlockDTO,
  RichLessonDocument,
  LessonType,
  ModuleStatus,
  OrderStatus,
  Role,
} from "@rozenblum/shared";

export type StoredUser = {
  id: string;
  name: string;
  email: string;
  role: Role;
  status: "Activo" | "Suspendido";
  initials: string;
  img?: string;
  passwordHash: string;
  /** Salted DNI hash for later checkouts; changing the login password does not erase it. */
  studentDniHash?: string;
  /** Keyed verifier for matching paid orders without storing the DNI. */
  studentDniBinding?: string;
  /** Bumped on password/status changes to revoke previously issued tokens. */
  sessionVersion: number;
  createdAt: string;
  /**
   * Set when an administrator removes a student. The account stops working but
   * its enrollments and conversations stay as historical evidence (M-08).
   */
  deletedAt?: string;
};

export type StoredLesson = {
  id: string;
  title: string;
  type: LessonType;
  position: number;
  highlight?: boolean;
  content: LessonBlockDTO[];
  document?: RichLessonDocument;
  /** Idempotency key of the creation request, when one was sent. */
  requestId?: string;
  createdBy?: string;
  createdAt?: string;
  updatedBy?: string;
  updatedAt?: string;
};

export type StoredModule = {
  id: number;
  title: string;
  position: number;
  lessons: StoredLesson[];
  /** Idempotency key of the creation request, when one was sent. */
  requestId?: string;
  createdBy?: string;
  createdAt?: string;
  updatedBy?: string;
  updatedAt?: string;
};

export type StoredCourse = {
  legacyId: number;
  slug: string;
  title: string;
  description: string;
  price: string;
  priceCents: number;
  duration: string;
  level: string;
  img: string;
  professor: string;
  professorEmail: string;
  status: "published" | "draft";
  temario: CourseSyllabusModule[];
  modules: StoredModule[];
  createdAt: string;
  updatedAt: string;
  /** Optional for courses created before revision tracking was introduced. */
  revision?: number;
  /** Once published, structural deletion remains forbidden after unpublishing. */
  everPublished?: boolean;
  /** Monotonic suffix for lesson IDs, including IDs of deleted lessons. */
  nextLessonNumber?: number;
  /** Idempotency key of the creation request, when one was sent. */
  requestId?: string;
  /** Days of access after payment; course expiry is an additional cap. */
  accessDays?: number;
  /** Experimental on-demand duration. Only snapshotted when explicitly enabled outside production. */
  accessDurationMonths?: number;
  lifecycle?: "on-demand";
  /** Last day of the course in Buenos Aires. Legacy courses may lack it. */
  expiresOn?: string;
  /** Internal write fence shared by checkout and expiry transactions. */
  checkoutSequence?: number;
};

/** Historical aggregate without lesson bodies or student identities. */
export type StoredCourseArchive = {
  courseId: number;
  slug: string;
  title: string;
  professor: string;
  professorEmail: string;
  priceCents: number;
  createdAt: string;
  expiresOn: string;
  archivedAt: string;
  enrollmentCount: number;
  completedCount: number;
  averageCompletedLessons: number;
  lessonCount: number;
  startedByDay: { day: string; count: number }[];
  conversationCount: number;
  messageCount: number;
  /** These enrollments and conversations remain in their original collections. */
  historyPreserved?: boolean;
};

/** Fields needed by the catalogue, with module IDs but no lesson bodies. */
export type PublicCourseRecord = Pick<
  StoredCourse,
  | "legacyId" | "slug" | "title" | "description" | "price" | "priceCents"
  | "duration" | "level" | "img" | "professor" | "accessDays" | "accessDurationMonths" | "lifecycle"
  | "expiresOn"
  | "status" | "temario"
> & { modules: { id: number }[] };

export type StoredEnrollment = {
  id: string;
  studentEmail: string;
  studentName: string;
  courseId: number;
  status: "Activo" | "Pendiente" | "Completado" | "Revocado";
  startedAt: string;
  completedLessonIds: string[];
  /** Explicit opt-in; absence remains legacy even when the course is experimental. */
  accessModel?: "period-v1";
  /** Identifies the first experimental order that created this pending enrollment. */
  pendingPeriodOrderId?: string;
  /** ISO timestamp when the purchased access ends. Absent means no expiry. */
  expiresAt?: string;
  /** Internal transaction fence for experimental payment activation. */
  activationSequence?: number;
};

/** A paid access entitlement. Historical enrollments are not backfilled automatically. */
export type StoredAccessPeriod = {
  id: string;
  enrollmentId: string;
  orderId: string;
  activatedAt: string;
  durationMonths: number;
  expiresAt: string;
  status: "active" | "disputed" | "refunded";
};

export type StoredOrder = {
  id: string;
  externalReference: string;
  alumno: string;
  email: string;
  /** Salted scrypt hash of the DNI, carried until payment confirmation. Never expose in DTOs. */
  dniPasswordHash?: string;
  /** Compared at fulfillment when another order creates the account first. */
  dniBinding?: string;
  curso: string;
  courseSlug: string;
  courseId: number;
  monto: string;
  montoCents: number;
  fecha: string;
  metodo: string;
  estado: OrderStatus;
  createdAt: string;
  paymentProvider?: "mercadopago" | "manual";
  preferenceId?: string;
  paymentUrl?: string;
  paymentExpiresAt?: string;
  paymentId?: string;
  /** Immutable purchase snapshot; absent for legacy orders. */
  accessDurationMonths?: number;
  /** Provider confirmed after a deadline; payment needs human review. */
  fulfillmentIssue?: "course_closed" | "payment_expired" | "identity_mismatch" | "account_unavailable" | "active_access" | "legacy_access_review";
};

export type StoredPaymentEvent = {
  id: string;
  orderId: string;
  source: "mercadopago" | "manual";
  providerEventId?: string;
  providerPaymentId?: string;
  previousStatus: OrderStatus;
  nextStatus: OrderStatus;
  actorId?: string;
  reason: string;
  createdAt: string;
  paymentStatus?: string;
};

export type StoredMessage = {
  id: string;
  /**
   * Legacy perspective flag. Messages written before authorship was stored use
   * it as a fallback; new messages always carry `authorEmail`/`authorRole` and
   * their perspective is derived per reader.
   */
  from?: "me" | "prof";
  authorEmail?: string;
  authorRole?: Role;
  text: string;
  /** Legacy display string, kept for messages written before authorship. */
  time: string;
  createdAt: string;
};

export type StoredConversation = {
  id: string;
  courseId: number;
  studentEmail: string;
  studentName: string;
  teacherEmail: string;
  teacherName: string;
  messages: StoredMessage[];
};

export type StoredContact = {
  id: string;
  name: string;
  email: string;
  message: string;
  createdAt: string;
};

export type AdminEventAction = "create" | "update" | "delete";
export type AdminEventEntity = "user" | "course";

/** Immutable record of an administrative mutation (who, when, why, before/after). */
export type StoredAdminEvent = {
  id: string;
  actorId: string;
  actorEmail: string;
  action: AdminEventAction;
  entity: AdminEventEntity;
  entityId: string;
  previousState?: Record<string, unknown>;
  nextState?: Record<string, unknown>;
  reason: string;
  createdAt: string;
};

/** Presentation shape sent to the classroom / course editor. */
export type CourseStructure = {
  course: CourseDTO;
  modules: {
    id: number;
    title: string;
    status: ModuleStatus;
    position: number;
    lessons: {
      id: string;
      title: string;
      type: LessonType;
      done: boolean;
      highlight?: boolean;
      position: number;
      content?: LessonBlockDTO[];
    }[];
  }[];
};

export type CourseInput = {
  title: string;
  description: string;
  priceCents: number;
  lifecycle?: "on-demand";
  accessDurationMonths?: number;
  duration: string;
  level: string;
  professor: string;
  professorEmail: string;
  status: "published" | "draft";
  img: string;
  requestId?: string;
  accessDays?: number;
  expiresOn?: string;
};
