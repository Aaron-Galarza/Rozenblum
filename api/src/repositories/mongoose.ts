import mongoose from "mongoose";
import { AccessPeriodModel } from "../models/index.js";
import { clean } from "./mongoose-common.js";
import type { StoredAccessPeriod } from "../types.js";
import type { Repositories } from "./interfaces.js";
import { createMongooseAccountsRepositories } from "./mongoose-accounts.js";
import { createMongooseCoursesRepositories } from "./mongoose-courses.js";
import { createMongooseCourseArchiveRepository } from "./mongoose-course-archives.js";
import { createMongoosePaymentsRepositories } from "./mongoose-payments.js";
import { createMongooseConversationsRepositories } from "./mongoose-conversations.js";
import { createMongooseContentRepositories } from "./mongoose-content.js";
import { createMongooseAdminEventRepository } from "./mongoose-admin-events.js";

export function createMongooseRepositories(): Repositories {
  mongoose.set("transactionAsyncLocalStorage", true);
  const { users, enrollments } = createMongooseAccountsRepositories();
  const { courses } = createMongooseCoursesRepositories();
  const { orders, paymentEvents } = createMongoosePaymentsRepositories();
  const { conversations } = createMongooseConversationsRepositories();
  const { contacts, home } = createMongooseContentRepositories();
  const { adminEvents } = createMongooseAdminEventRepository();

  return {
    mode: "atlas",
    withTransaction: (work) => mongoose.connection.transaction(work),
    users,
    courses,
    courseArchives: createMongooseCourseArchiveRepository(),
    enrollments,
    orders,
    accessPeriods: {
      async listForEnrollments(ids) {
        if (!ids.length) return [];
        return (await AccessPeriodModel.find({ enrollmentId: { $in: ids } }).sort({ expiresAt: -1 }).lean().exec()).map((doc) => clean<StoredAccessPeriod>(doc));
      },
      async activeForEnrollment(enrollmentId, now) {
        const doc = await AccessPeriodModel.findOne({ enrollmentId, status: "active", activatedAt: { $lte: now }, expiresAt: { $gt: now } }).sort({ expiresAt: -1 }).lean().exec();
        return doc ? clean<StoredAccessPeriod>(doc) : null;
      },
      async setStatus(orderId, status) {
        const result = await AccessPeriodModel.updateOne({ orderId }, { $set: { status } }).exec();
        if (result.matchedCount !== 1) throw new Error("Período no encontrado.");
      },
      async latestForEnrollment(enrollmentId) {
        const doc = await AccessPeriodModel.findOne({ enrollmentId }).sort({ activatedAt: -1, id: -1 }).lean().exec();
        return doc ? clean<StoredAccessPeriod>(doc) : null;
      },
      async findByOrder(orderId) {
        const doc = await AccessPeriodModel.findOne({ orderId }).lean().exec();
        return doc ? clean<StoredAccessPeriod>(doc) : null;
      },
      async create(period) {
        const doc = await AccessPeriodModel.create(period);
        return clean<StoredAccessPeriod>(doc.toObject());
      },
    },
    paymentEvents,
    conversations,
    contacts,
    adminEvents,
    home,
  };
}
