import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import mongoose from "mongoose";
import { CourseArchiveModel } from "../models/index.js";
import { accessCapabilities } from "../lib/access-capabilities.js";
import {
  getProductionOnDemandIndexReadiness,
  inspectOnDemandIndexes,
  resetProductionOnDemandIndexReadinessForTests,
  setProductionOnDemandIndexReadiness,
} from "../lib/on-demand-index-readiness.js";
import { connectDatabase, databaseConnectionOptions } from "../config/database.js";

const LOCAL_ISOLATED_URI = "mongodb://127.0.0.1:27028/?replicaSet=rs0&directConnection=true";
const uri = process.env.ISOLATED_MONGO_URI;

async function indexSnapshot(db: NonNullable<typeof mongoose.connection.db>) {
  const collections = await db.listCollections({}, { nameOnly: true }).toArray();
  return Object.fromEntries(await Promise.all(collections.map(async ({ name }) => [
    name,
    (await db.collection(name).listIndexes().toArray()).map(({ key, name: indexName, unique, partialFilterExpression }) => ({
      key, name: indexName, unique: unique ?? false, partialFilterExpression: partialFilterExpression ?? null,
    })).sort((left, right) => left.name.localeCompare(right.name)),
  ])));
}

test("production database startup does not create indexes and sales fail closed until required indexes exist", {
  skip: !uri,
}, async () => {
  assert.equal(uri, LOCAL_ISOLATED_URI, "Only the explicitly isolated local replica set may be used");
  assert.deepEqual(databaseConnectionOptions({ isProduction: true }).autoIndex, false);
  assert.deepEqual(databaseConnectionOptions({ isProduction: true }).autoCreate, false);
  assert.equal("autoIndex" in databaseConnectionOptions({ isProduction: false }), false);
  assert.equal("autoCreate" in databaseConnectionOptions({ isProduction: false }), false);

  const databaseName = `rozenblum_startup_test_${randomUUID().replaceAll("-", "")}`;
  const setup = await mongoose.mongo.MongoClient.connect(uri!);
  const db = setup.db(databaseName);
  let beforeStartupIndexes: Awaited<ReturnType<typeof indexSnapshot>>;
  try {
    await db.createCollection("access_periods");
    await db.collection("access_periods").createIndex({ id: 1 }, { unique: true });
    await db.collection("access_periods").createIndex({ orderId: 1 }, { unique: true });
    await db.collection("access_periods").createIndex({ enrollmentId: 1, expiresAt: -1 });
    await db.createCollection("enrollments");
    await db.collection("enrollments").createIndex({ studentEmail: 1, courseId: 1 }, { unique: true });
    await db.createCollection("orders");
    await db.collection("orders").createIndex({ id: 1 }, { unique: true });
    await db.collection("orders").createIndex({ externalReference: 1 }, { unique: true });
    await db.collection("orders").createIndex({ paymentId: 1 }, {
      unique: true, partialFilterExpression: { paymentId: { $type: "string" } },
    });
    await db.createCollection("payment_events");
    await db.collection("payment_events").createIndex({ source: 1, providerEventId: 1 }, {
      unique: true, partialFilterExpression: { providerEventId: { $type: "string" } },
    });
    await db.collection("payment_events").createIndex({ orderId: 1, nextStatus: 1, createdAt: 1 });
    await db.createCollection("course_archives");
    await db.collection("course_archives").createIndex({ archiveProbe: 1 });
    beforeStartupIndexes = await indexSnapshot(db);
  } finally {
    await setup.close();
  }

  const previousNodeEnv = process.env.NODE_ENV;
  const previousSales = process.env.ROZENBLUM_ON_DEMAND_SALES;
  const previousCreation = process.env.ROZENBLUM_ON_DEMAND_COURSE_CREATION;
  try {
    process.env.NODE_ENV = "production";
    delete process.env.ROZENBLUM_ON_DEMAND_SALES;
    delete process.env.ROZENBLUM_ON_DEMAND_COURSE_CREATION;
    setProductionOnDemandIndexReadiness([]);
    assert.equal(accessCapabilities().onDemandSales, false, "production sales default must be off");
    assert.equal(accessCapabilities().onDemandCourseCreation, false, "production course creation default must be off");
    process.env.ROZENBLUM_ON_DEMAND_SALES = "true";
    resetProductionOnDemandIndexReadinessForTests();
    assert.equal(accessCapabilities().onDemandSales, false, "unverified indexes must fail closed");

    await connectDatabase({ MONGODB_URI: uri, MONGODB_DB: databaseName, isProduction: true, isTest: false });
    const runtimeDb = mongoose.connection.db!;
    assert.deepEqual(await indexSnapshot(runtimeDb), beforeStartupIndexes!,
      "production connect must neither create collections nor add/change indexes");

    assert.deepEqual(getProductionOnDemandIndexReadiness(), { checked: true, missing: [] });
    assert.equal(accessCapabilities().onDemandSales, true);

    await runtimeDb.collection("access_periods").dropIndex("orderId_1");
    const missing = await inspectOnDemandIndexes(runtimeDb);
    assert.ok(missing.includes("access_periods:orderId (unique)"));
    setProductionOnDemandIndexReadiness(missing);
    assert.equal(accessCapabilities().onDemandSales, false, "missing unique orderId index must disable sales");
    assert.ok(getProductionOnDemandIndexReadiness().missing.includes("access_periods:orderId (unique)"));

    await runtimeDb.collection("access_periods").createIndex({ orderId: 1 }, { unique: true });
    setProductionOnDemandIndexReadiness(await inspectOnDemandIndexes(runtimeDb));
    assert.equal(accessCapabilities().onDemandSales, true);

    // Legacy archive reads/writes remain available with automatic index creation off.
    const archived = await CourseArchiveModel.create({ courseId: 73, slug: "legacy-course", title: "Legacy",
      professor: "Teacher", professorEmail: "teacher@example.test", priceCents: 1000,
      createdAt: "2026-01-01T00:00:00.000Z", expiresOn: "2026-01-31", archivedAt: "2026-02-01T00:00:00.000Z",
      enrollmentCount: 0, completedCount: 0, averageCompletedLessons: 0, lessonCount: 0,
      conversationCount: 0, messageCount: 0 });
    assert.equal((await CourseArchiveModel.findOne({ courseId: 73 }))?.slug, archived.slug);
    assert.deepEqual(await indexSnapshot(runtimeDb), beforeStartupIndexes!,
      "legacy writes must not trigger automatic index creation either");
  } finally {
    await mongoose.disconnect();
    const cleanup = await mongoose.mongo.MongoClient.connect(uri!);
    try {
      await cleanup.db(databaseName).dropDatabase();
    } finally {
      await cleanup.close();
    }
    resetProductionOnDemandIndexReadinessForTests();
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previousNodeEnv;
    if (previousSales === undefined) delete process.env.ROZENBLUM_ON_DEMAND_SALES; else process.env.ROZENBLUM_ON_DEMAND_SALES = previousSales;
    if (previousCreation === undefined) delete process.env.ROZENBLUM_ON_DEMAND_COURSE_CREATION;
    else process.env.ROZENBLUM_ON_DEMAND_COURSE_CREATION = previousCreation;
  }
});
