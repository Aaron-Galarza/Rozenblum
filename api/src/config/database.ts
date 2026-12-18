import mongoose from "mongoose";
import { logger } from "../lib/logger.js";
import { env } from "./env.js";
import { inspectOnDemandIndexes, setProductionOnDemandIndexReadiness } from "../lib/on-demand-index-readiness.js";

export type DatabaseRuntimeConfig = Pick<typeof env, "MONGODB_URI" | "MONGODB_DB" | "isProduction" | "isTest">;

export function databaseConnectionOptions(config: Pick<DatabaseRuntimeConfig, "isProduction">) {
  return {
    serverSelectionTimeoutMS: 10_000,
    connectTimeoutMS: 10_000,
    socketTimeoutMS: 45_000,
    maxPoolSize: 10,
    retryWrites: true,
    ...(config.isProduction ? { autoIndex: false, autoCreate: false } : {}),
  };
}

/** Atlas is the only runtime data store; tests inject isolated repositories. */
export async function connectDatabase(config: DatabaseRuntimeConfig = env): Promise<void> {
  if (config.isTest) return;
  if (config.isProduction) setProductionOnDemandIndexReadiness(["index inspection has not completed"]);

  if (!config.MONGODB_URI) {
    throw new Error("MONGODB_URI no está definida.");
  }

  mongoose.set("strictQuery", true);

  try {
    await mongoose.connect(config.MONGODB_URI, {
      dbName: config.MONGODB_DB,
      ...databaseConnectionOptions(config),
    });
    if (config.isProduction) {
      try {
        const missing = await inspectOnDemandIndexes(mongoose.connection.db!);
        setProductionOnDemandIndexReadiness(missing);
        if (missing.length > 0) {
          logger.warn("on_demand_sales_blocked_missing_indexes", { missing });
        } else {
          logger.info("on_demand_indexes_verified", { count: 9 });
        }
      } catch {
        setProductionOnDemandIndexReadiness(["index inspection failed; verify database listCollections/listIndexes permissions"]);
        logger.warn("on_demand_sales_blocked_index_inspection_failed", {
          reason: "Could not verify required indexes; sales remain disabled.",
        });
      }
    }
    logger.info("atlas_connected", { database: config.MONGODB_DB });
  } catch {
    throw new Error(
      "No se pudo conectar a MongoDB Atlas. " +
        "Verificá la conexión, el usuario de base y la lista de IP permitidas.",
    );
  }
}

export async function disconnectDatabase(): Promise<void> {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}

/** Readiness probe used by orchestrators. */
export async function checkDatabaseHealth(): Promise<boolean> {
  if (env.isTest) return true;
  if (mongoose.connection.readyState !== 1) return false;
  try {
    await mongoose.connection.db?.admin().ping();
    return true;
  } catch {
    return false;
  }
}
