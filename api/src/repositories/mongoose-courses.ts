import { CourseArchiveModel, CourseModel } from "../models/index.js";
import { formatArs, nowIso, slugify } from "../lib/utils.js";
import { earliestOpenCourseExpiry, todayInBuenosAires } from "../lib/course-expiry.js";
import type { StoredCourse, StoredModule, PublicCourseRecord } from "../types.js";
import type { CourseRepository } from "./interfaces.js";
import { clean, courseRevisionFilter } from "./mongoose-common.js";

const experimentalCoursesEnabled = () => process.env.NODE_ENV !== "production" && process.env.ROZENBLUM_ACCESS_PERIODS_EXPERIMENT === "1";
const visibleByDate = () => ({ $or: [
  ...(experimentalCoursesEnabled() ? [{ lifecycle: "on-demand" as const }] : []),
  { lifecycle: { $ne: "on-demand" as const }, $or: [{ expiresOn: { $exists: false } }, { expiresOn: null }, { expiresOn: { $gte: todayInBuenosAires() } }] },
] });

export function createMongooseCoursesRepositories() {
  const courses: CourseRepository = {
    async list() {
      const docs = await CourseModel.find({}).sort({ legacyId: 1 }).lean().exec();
      return docs.map((doc) => clean<StoredCourse>(doc));
    },
    async countByStatus() {
      const rows = await CourseModel.aggregate<{ _id: "published" | "draft"; count: number }>([
        { $match: visibleByDate() },
        { $group: { _id: "$status", count: { $sum: 1 } } },
      ]).exec();
      const counts = { published: 0, draft: 0 };
      for (const row of rows) {
        if (row._id === "published" || row._id === "draft") counts[row._id] = row.count;
      }
      return counts;
    },
    async listPublished() {
      const archivedIds = await CourseArchiveModel.distinct("courseId");
      const docs = await CourseModel.find({ status: "published", legacyId: { $nin: archivedIds } })
        .select("legacyId slug title description price priceCents duration level img professor accessDays accessDurationMonths lifecycle expiresOn status temario modules.id")
        .sort({ legacyId: 1 })
        .lean()
        .exec();
      return docs.map((doc) => clean<PublicCourseRecord>(doc));
    },
    async findLatestPublished() {
      const archivedIds = await CourseArchiveModel.distinct("courseId");
      const doc = await CourseModel.findOne({ status: "published", legacyId: { $nin: archivedIds }, ...visibleByDate() })
        .sort({ createdAt: -1, legacyId: -1 })
        .lean()
        .exec();
      return doc ? clean<StoredCourse>(doc) : null;
    },
    async findBySlug(slug) {
      const doc = await CourseModel.findOne({ slug }).lean().exec();
      return doc ? clean<StoredCourse>(doc) : null;
    },
    async findById(legacyId) {
      const doc = await CourseModel.findOne({ legacyId }).lean().exec();
      return doc ? clean<StoredCourse>(doc) : null;
    },
    async claimForCheckout(legacyId) {
      const result = await CourseModel.updateOne({
        legacyId, status: "published", $or: [
          ...(experimentalCoursesEnabled() ? [{ lifecycle: "on-demand" as const }] : []),
          { lifecycle: { $ne: "on-demand" as const }, $or: [{ expiresOn: { $exists: false } }, { expiresOn: { $gt: earliestOpenCourseExpiry() } }] },
        ],
      }, { $inc: { checkoutSequence: 1 } }).exec();
      return result.modifiedCount === 1;
    },
    async findByRequestId(requestId) {
      const doc = await CourseModel.findOne({ requestId }).lean().exec();
      return doc ? clean<StoredCourse>(doc) : null;
    },
    async nextLegacyId() {
      // Mongoose propagates the transaction session through async local storage.
      // A single session cannot run commands in parallel inside a transaction.
      const course = await CourseModel.findOne({}).sort({ legacyId: -1 }).select("legacyId").lean().exec();
      const archive = await CourseArchiveModel.findOne({}).sort({ courseId: -1 }).select("courseId").lean().exec();
      return Math.max(course?.legacyId ?? 0, archive?.courseId ?? 0) + 1;
    },
    async create(input) {
      const baseSlug = slugify(input.title);
      const legacyId = await this.nextLegacyId();
      let slug = baseSlug;
      let suffix = 2;
      while (await CourseModel.exists({ slug }) || await CourseArchiveModel.exists({ slug })) {
        slug = `${baseSlug}-${suffix++}`;
      }
      // Unique collisions are retried by the service outside its transaction.
      const doc = await CourseModel.create({
        legacyId, slug, title: input.title, description: input.description,
        price: formatArs(input.priceCents), priceCents: input.priceCents,
        duration: input.duration, level: input.level, img: input.img,
        professor: input.professor, professorEmail: input.professorEmail,
        status: input.status, temario: [], modules: [],
        createdAt: nowIso(), updatedAt: nowIso(), revision: 0,
        everPublished: input.status === "published", nextLessonNumber: 0,
        requestId: input.requestId, accessDays: input.accessDays, expiresOn: input.expiresOn,
        lifecycle: input.lifecycle, accessDurationMonths: input.accessDurationMonths,
      });
      return clean<StoredCourse>(doc.toObject());
    },
    async update(legacyId, patch, expectedRevision) {
      const update: Record<string, unknown> = { ...patch, updatedAt: nowIso() };
      if (patch.priceCents !== undefined) update.price = formatArs(patch.priceCents);
      const doc = await CourseModel.findOneAndUpdate(
        { legacyId, ...courseRevisionFilter(expectedRevision) },
        { $set: update, $inc: { revision: 1 } },
        { returnDocument: "after" },
      )
        .lean()
        .exec();
      return doc ? clean<StoredCourse>(doc) : null;
    },
    async saveModules(legacyId, modules: StoredModule[], expectedRevision, nextLessonNumber) {
      const update = {
        modules,
        updatedAt: nowIso(),
        ...(nextLessonNumber === undefined ? {} : { nextLessonNumber }),
      };
      const doc = await CourseModel.findOneAndUpdate(
        { legacyId, ...courseRevisionFilter(expectedRevision) },
        { $set: update, $inc: { revision: 1 } },
        { returnDocument: "after" },
      )
        .lean()
        .exec();
      return doc ? clean<StoredCourse>(doc) : null;
    },
    async delete(legacyId, expectedRevision) {
      const result = await CourseModel.deleteOne({
        legacyId,
        ...courseRevisionFilter(expectedRevision),
      }).exec();
      return result.deletedCount === 1;
    },
    async deleteExpired(legacyId, expiresOn, expectedRevision) {
      const result = await CourseModel.deleteOne({
        legacyId, lifecycle: { $ne: "on-demand" }, expiresOn: { $eq: expiresOn, $lt: todayInBuenosAires() },
        ...courseRevisionFilter(expectedRevision),
      }).exec();
      return result.deletedCount === 1;
    },
    async listExpiredIds(afterId = 0, limit = 100) {
      const docs = await CourseModel.find({
        legacyId: { $gt: afterId }, lifecycle: { $ne: "on-demand" }, expiresOn: { $lt: todayInBuenosAires() },
      }).sort({ legacyId: 1 }).limit(limit).select("legacyId").lean().exec();
      return docs.map((doc) => doc.legacyId);
    },
  };
  return { courses };
}
