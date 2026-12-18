type IndexDescription = {
  key: Record<string, unknown>;
  unique?: boolean;
  partialFilterExpression?: Record<string, unknown>;
};

type ReadOnlyIndexDatabase = {
  listCollections(filter?: object, options?: { nameOnly?: boolean }): {
    toArray(): Promise<Array<{ name: string }>>;
  };
  collection(name: string): {
    listIndexes(): { toArray(): Promise<IndexDescription[]> };
  };
};

type RequiredIndex = {
  collection: string;
  key: Record<string, 1 | -1>;
  unique?: boolean;
  partialFilterExpression?: Record<string, unknown>;
};

const REQUIRED_ON_DEMAND_INDEXES: RequiredIndex[] = [
  { collection: "access_periods", key: { id: 1 }, unique: true },
  { collection: "access_periods", key: { orderId: 1 }, unique: true },
  { collection: "access_periods", key: { enrollmentId: 1, expiresAt: -1 } },
  { collection: "enrollments", key: { studentEmail: 1, courseId: 1 }, unique: true },
  { collection: "orders", key: { id: 1 }, unique: true },
  { collection: "orders", key: { externalReference: 1 }, unique: true },
  { collection: "orders", key: { paymentId: 1 }, unique: true,
    partialFilterExpression: { paymentId: { $type: "string" } } },
  { collection: "payment_events", key: { source: 1, providerEventId: 1 }, unique: true,
    partialFilterExpression: { providerEventId: { $type: "string" } } },
  { collection: "payment_events", key: { orderId: 1, nextStatus: 1, createdAt: 1 } },
];

let productionReadiness: { checked: boolean; missing: string[] } = { checked: false, missing: [] };

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable((value as Record<string, unknown>)[key])]));
  }
  return value;
}

function matches(actual: IndexDescription, expected: RequiredIndex): boolean {
  return JSON.stringify(Object.entries(actual.key)) === JSON.stringify(Object.entries(expected.key)) &&
    (actual.unique === true) === (expected.unique === true) &&
    JSON.stringify(stable(actual.partialFilterExpression ?? null)) ===
      JSON.stringify(stable(expected.partialFilterExpression ?? null));
}

/** Read-only inspection: this function never creates collections or indexes. */
export async function inspectOnDemandIndexes(db: ReadOnlyIndexDatabase): Promise<string[]> {
  const names = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map(({ name }) => name));
  const indexesByCollection = new Map<string, IndexDescription[]>();
  const missing: string[] = [];

  for (const required of REQUIRED_ON_DEMAND_INDEXES) {
    if (!names.has(required.collection)) {
      missing.push(`${required.collection}:${Object.keys(required.key).join("_")}${required.unique ? " (unique)" : ""}`);
      continue;
    }
    let indexes = indexesByCollection.get(required.collection);
    if (!indexes) {
      indexes = await db.collection(required.collection).listIndexes().toArray();
      indexesByCollection.set(required.collection, indexes);
    }
    if (!indexes.some((index) => matches(index, required))) {
      missing.push(`${required.collection}:${Object.keys(required.key).join("_")}${required.unique ? " (unique)" : ""}`);
    }
  }
  return missing;
}

export function setProductionOnDemandIndexReadiness(missing: string[]): void {
  productionReadiness = { checked: true, missing: [...missing] };
}

export function getProductionOnDemandIndexReadiness(): { checked: boolean; missing: string[] } {
  return { checked: productionReadiness.checked, missing: [...productionReadiness.missing] };
}

export function resetProductionOnDemandIndexReadinessForTests(): void {
  productionReadiness = { checked: false, missing: [] };
}
