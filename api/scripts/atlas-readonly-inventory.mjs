import mongoose from "mongoose";

const uri = process.env.ATLAS_READONLY_URI;
const databaseName = process.env.ATLAS_DB_NAME;
const expectedHost = process.env.ATLAS_EXPECTED_HOST?.toLowerCase();

if (!uri || !databaseName || !expectedHost) {
  throw new Error("Definí ATLAS_READONLY_URI, ATLAS_DB_NAME y ATLAS_EXPECTED_HOST en la sesión; no se aceptan defaults.");
}

let target;
try {
  target = new URL(uri);
} catch {
  throw new Error("ATLAS_READONLY_URI no es una URI MongoDB válida.");
}
if (!["mongodb:", "mongodb+srv:"].includes(target.protocol) || target.hostname.toLowerCase() !== expectedHost) {
  throw new Error("El host de ATLAS_READONLY_URI no coincide con ATLAS_EXPECTED_HOST.");
}
if (!target.hostname.toLowerCase().endsWith(".mongodb.net")) {
  throw new Error("El host no tiene el dominio esperado de MongoDB Atlas.");
}

const key = (value) => Object.fromEntries(Object.entries(value));
const expected = (name, fields, unique = false, partialFilterExpression) => ({
  name,
  key: key(fields),
  ...(unique ? { unique: true } : {}),
  ...(partialFilterExpression ? { partialFilterExpression } : {}),
});

// Mirrored from api/src/models/index.ts. The implicit MongoDB _id_ index is omitted.
const expectedIndexes = {
  users: [expected("id_1", { id: 1 }, true), expected("email_1", { email: 1 }, true)],
  courses: [
    expected("legacyId_1", { legacyId: 1 }, true), expected("slug_1", { slug: 1 }, true),
    expected("professorEmail_1", { professorEmail: 1 }), expected("status_1_legacyId_1", { status: 1, legacyId: 1 }),
    expected("status_1_createdAt_-1_legacyId_-1", { status: 1, createdAt: -1, legacyId: -1 }),
    expected("expiresOn_1", { expiresOn: 1 }),
    expected("requestId_1", { requestId: 1 }, true, { requestId: { $type: "string" } }),
  ],
  course_archives: [expected("courseId_1", { courseId: 1 }, true), expected("slug_1", { slug: 1 }, true),
    expected("archivedAt_-1_courseId_-1", { archivedAt: -1, courseId: -1 })],
  enrollments: [expected("id_1", { id: 1 }, true), expected("studentEmail_1", { studentEmail: 1 }),
    expected("courseId_1", { courseId: 1 }), expected("studentEmail_1_courseId_1", { studentEmail: 1, courseId: 1 }, true)],
  orders: [expected("id_1", { id: 1 }, true), expected("externalReference_1", { externalReference: 1 }, true),
    expected("email_1", { email: 1 }), expected("courseId_1", { courseId: 1 }), expected("preferenceId_1", { preferenceId: 1 }),
    expected("paymentProvider_1_estado_1_paymentExpiresAt_1", { paymentProvider: 1, estado: 1, paymentExpiresAt: 1 }),
    expected("estado_1_createdAt_-1", { estado: 1, createdAt: -1 }),
    expected("paymentId_1", { paymentId: 1 }, true, { paymentId: { $type: "string" } })],
  access_periods: [expected("id_1", { id: 1 }, true), expected("orderId_1", { orderId: 1 }, true),
    expected("enrollmentId_1_expiresAt_-1", { enrollmentId: 1, expiresAt: -1 })],
  payment_events: [expected("id_1", { id: 1 }, true), expected("orderId_1", { orderId: 1 }),
    expected("source_1_providerEventId_1", { source: 1, providerEventId: 1 }, true, { providerEventId: { $type: "string" } }),
    expected("orderId_1_nextStatus_1_createdAt_1", { orderId: 1, nextStatus: 1, createdAt: 1 })],
  conversations: [expected("id_1", { id: 1 }, true), expected("courseId_1", { courseId: 1 }),
    expected("studentEmail_1", { studentEmail: 1 }), expected("teacherEmail_1", { teacherEmail: 1 }),
    expected("studentEmail_1_courseId_1", { studentEmail: 1, courseId: 1 }, true)],
};

const stable = (value) => Array.isArray(value)
  ? value.map(stable)
  : value && typeof value === "object"
    ? Object.fromEntries(Object.keys(value).sort().map((field) => [field, stable(value[field])]))
    : value;
const indexSignature = (index) => JSON.stringify({
  key: Object.entries(index.key),
  unique: index.unique === true,
  partialFilterExpression: stable(index.partialFilterExpression ?? null),
});

const connection = await mongoose.createConnection(uri, {
  dbName: databaseName,
  serverSelectionTimeoutMS: 12000,
  appName: "rozenblum-readonly-inventory",
}).asPromise();

try {
  const auth = await connection.db.admin().command({ connectionStatus: 1 });
  const roles = auth.authInfo?.authenticatedUserRoles ?? [];
  if (roles.length !== 1 || roles[0].role !== "read" || roles[0].db !== databaseName) {
    throw new Error("Se requiere exactamente un rol built-in read, limitado a ATLAS_DB_NAME; acceso de escritura o roles amplios rechazados.");
  }

  const hello = await connection.db.admin().command({ hello: 1 });
  const existing = new Set((await connection.db.listCollections({}, { nameOnly: true }).toArray()).map(({ name }) => name));
  const collection = (name) => connection.db.collection(name);
  const count = async (name, filter = {}) => existing.has(name) ? collection(name).countDocuments(filter, { maxTimeMS: 60000 }) : 0;
  const countPipeline = async (name, pipeline) => {
    if (!existing.has(name)) return 0;
    const result = await collection(name).aggregate([...pipeline, { $count: "count" }], { maxTimeMS: 60000 }).toArray();
    return result[0]?.count ?? 0;
  };
  const duplicateGroups = (fields, match = {}) => [
    { $match: match },
    { $group: { _id: Object.fromEntries(fields.map((field) => [field, `$${field}`])), n: { $sum: 1 } } },
    { $match: { n: { $gt: 1 } } },
  ];

  const indexes = {};
  const indexGaps = {};
  for (const [name, required] of Object.entries(expectedIndexes)) {
    const actual = existing.has(name) ? (await collection(name).listIndexes().toArray()).filter((item) => item.name !== "_id_") : [];
    indexes[name] = actual.map(({ name: indexName, key: indexKey, unique, partialFilterExpression }) => ({
      name: indexName, key: indexKey, ...(unique ? { unique: true } : {}),
      ...(partialFilterExpression ? { partialFilterExpression } : {}),
    }));
    const actualSignatures = new Set(actual.map(indexSignature));
    indexGaps[name] = required.filter((item) => !actualSignatures.has(indexSignature(item)));
  }

  const consistency = {
    duplicate_course_legacy_ids: await countPipeline("courses", duplicateGroups(["legacyId"], { legacyId: { $exists: true } })),
    duplicate_course_slugs: await countPipeline("courses", duplicateGroups(["slug"], { slug: { $type: "string" } })),
    courses_without_numeric_legacy_id: await count("courses", { legacyId: { $not: { $type: "number" } } }),
    courses_without_string_slug: await count("courses", { slug: { $not: { $type: "string" } } }),
    duplicate_enrollment_student_course_pairs: await countPipeline("enrollments", duplicateGroups(["studentEmail", "courseId"], {
      studentEmail: { $type: "string" }, courseId: { $type: "number" },
    })),
    enrollments_without_pair_key: await count("enrollments", { $or: [
      { studentEmail: { $not: { $type: "string" } } }, { courseId: { $not: { $type: "number" } } },
    ] }),
    duplicate_order_ids: await countPipeline("orders", duplicateGroups(["id"], { id: { $type: "string" } })),
    duplicate_order_external_references: await countPipeline("orders", duplicateGroups(["externalReference"], { externalReference: { $type: "string" } })),
    duplicate_payment_ids: await countPipeline("orders", duplicateGroups(["paymentId"], { paymentId: { $type: "string" } })),
    orders_without_unique_identity_keys: await count("orders", { $or: [
      { id: { $not: { $type: "string" } } }, { externalReference: { $not: { $type: "string" } } },
    ] }),
    duplicate_archive_course_ids: await countPipeline("course_archives", duplicateGroups(["courseId"], { courseId: { $type: "number" } })),
    duplicate_archive_slugs: await countPipeline("course_archives", duplicateGroups(["slug"], { slug: { $type: "string" } })),
    duplicate_period_ids: await countPipeline("access_periods", duplicateGroups(["id"], { id: { $type: "string" } })),
    duplicate_period_order_ids: await countPipeline("access_periods", duplicateGroups(["orderId"], { orderId: { $type: "string" } })),
    periods_without_string_order_id: await count("access_periods", { orderId: { $not: { $type: "string" } } }),
    periods_without_string_id: await count("access_periods", { id: { $not: { $type: "string" } } }),
    enrollments_without_course: await countPipeline("enrollments", [
      { $lookup: { from: "courses", localField: "courseId", foreignField: "legacyId", as: "course" } },
      { $match: { "course.0": { $exists: false } } },
    ]),
    orders_without_course: await countPipeline("orders", [
      { $lookup: { from: "courses", localField: "courseId", foreignField: "legacyId", as: "course" } },
      { $match: { "course.0": { $exists: false } } },
    ]),
    periods_without_order: await countPipeline("access_periods", [
      { $lookup: { from: "orders", localField: "orderId", foreignField: "id", as: "order" } },
      { $match: { "order.0": { $exists: false } } },
    ]),
    periods_without_enrollment: await countPipeline("access_periods", [
      { $lookup: { from: "enrollments", localField: "enrollmentId", foreignField: "id", as: "enrollment" } },
      { $match: { "enrollment.0": { $exists: false } } },
    ]),
    periods_with_order_enrollment_course_mismatch: await countPipeline("access_periods", [
      { $lookup: { from: "orders", localField: "orderId", foreignField: "id", as: "order" } },
      { $lookup: { from: "enrollments", localField: "enrollmentId", foreignField: "id", as: "enrollment" } },
      { $unwind: "$order" }, { $unwind: "$enrollment" },
      { $match: { $expr: { $ne: ["$order.courseId", "$enrollment.courseId"] } } },
    ]),
    active_periods_for_non_paid_orders: await countPipeline("access_periods", [
      { $lookup: { from: "orders", localField: "orderId", foreignField: "id", as: "order" } },
      { $unwind: { path: "$order", preserveNullAndEmptyArrays: true } },
      { $match: { status: "active", "order.estado": { $ne: "Pagado" } } },
    ]),
    paid_period_orders_with_duration_mismatch: await countPipeline("access_periods", [
      { $lookup: { from: "orders", localField: "orderId", foreignField: "id", as: "order" } },
      { $unwind: "$order" },
      { $match: { "order.estado": "Pagado", $expr: { $ne: ["$durationMonths", "$order.accessDurationMonths"] } } },
    ]),
    paid_duration_orders_without_period_or_review_issue: await countPipeline("orders", [
      { $match: { estado: "Pagado", accessDurationMonths: { $type: "number" }, fulfillmentIssue: { $exists: false } } },
      { $lookup: { from: "access_periods", localField: "id", foreignField: "orderId", as: "period" } },
      { $match: { "period.0": { $exists: false } } },
    ]),
  };

  const collections = {
    courses: await count("courses"),
    enrollments: await count("enrollments"),
    orders: await count("orders"),
    course_archives: await count("course_archives"),
    access_periods_present: existing.has("access_periods"),
    access_periods: await count("access_periods"),
  };

  console.log(JSON.stringify({
    target: {
      host: target.hostname,
      database: databaseName,
      atlas: target.hostname.toLowerCase().endsWith(".mongodb.net"),
      replicaSet: hello.setName ?? null,
      authenticatedRoles: roles,
      readOnlyRoleVerified: true,
    },
    collections,
    indexes,
    missingOrMismatchedExpectedIndexes: indexGaps,
    consistency,
    note: "Solo conteos y metadatos. No se imprimieron documentos ni datos personales; no se ejecutaron escrituras.",
  }, null, 2));
} finally {
  await connection.close();
}
