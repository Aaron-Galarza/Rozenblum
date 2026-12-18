import type { Repositories } from "./interfaces.js";
import { clone, createMemory, type Memory } from "./mock-memory.js";
import { createMockAccountsRepositories } from "./mock-accounts.js";
import { createMockCoursesRepositories } from "./mock-courses.js";
import { createMockCourseArchiveRepository } from "./mock-course-archives.js";
import { createMockPaymentsRepositories } from "./mock-payments.js";
import { createMockConversationsRepositories } from "./mock-conversations.js";
import { createMockContentRepositories } from "./mock-content.js";
import { createMockAdminEventRepository } from "./mock-admin-events.js";

export function createMockRepositories(initial: Partial<Memory> = {}): Repositories {
  const db = createMemory(initial);
  let previousTransaction: Promise<void> = Promise.resolve();

  const withTransaction = async <T>(work: () => Promise<T>): Promise<T> => {
    let release!: () => void;
    const completed = new Promise<void>((resolve) => { release = resolve; });
    const waitFor = previousTransaction;
    previousTransaction = completed;
    await waitFor;
    const before = clone(db);
    try {
      return await work();
    } catch (error) {
      Object.assign(db, before);
      throw error;
    } finally {
      release();
    }
  };

  const { users, enrollments } = createMockAccountsRepositories(db);
  const { courses } = createMockCoursesRepositories(db);
  const { orders, paymentEvents } = createMockPaymentsRepositories(db);
  const { conversations } = createMockConversationsRepositories(db);
  const { contacts, home } = createMockContentRepositories(db);
  const { adminEvents } = createMockAdminEventRepository(db);

  return {
    mode: "test",
    withTransaction,
    users,
    courses,
    courseArchives: createMockCourseArchiveRepository(db),
    enrollments,
    orders,
    accessPeriods: {
      async listForEnrollments(ids) {
        const wanted = new Set(ids);
        return db.accessPeriods.filter((item) => wanted.has(item.enrollmentId)).sort((a, b) => b.expiresAt.localeCompare(a.expiresAt)).map(clone);
      },
      async activeForEnrollment(enrollmentId, now) {
        const period = db.accessPeriods.filter((item) => item.enrollmentId === enrollmentId && item.status === "active" && item.activatedAt <= now && item.expiresAt > now)
          .sort((a, b) => b.expiresAt.localeCompare(a.expiresAt))[0];
        return period ? clone(period) : null;
      },
      async setStatus(orderId, status) {
        const period = db.accessPeriods.find((item) => item.orderId === orderId);
        if (!period) throw new Error("Período no encontrado.");
        period.status = status;
      },
      async latestForEnrollment(enrollmentId) {
        const period = db.accessPeriods.filter((item) => item.enrollmentId === enrollmentId)
          .sort((a, b) => b.activatedAt.localeCompare(a.activatedAt) || b.id.localeCompare(a.id))[0];
        return period ? clone(period) : null;
      },
      async findByOrder(orderId) {
        const period = db.accessPeriods.find((item) => item.orderId === orderId);
        return period ? clone(period) : null;
      },
      async create(period) {
        if (db.accessPeriods.some((item) => item.orderId === period.orderId || item.id === period.id)) {
          throw Object.assign(new Error("Período duplicado."), { code: 11000 });
        }
        db.accessPeriods.push(clone(period));
        return clone(period);
      },
    },
    paymentEvents,
    conversations,
    contacts,
    adminEvents,
    home,
  };
}
