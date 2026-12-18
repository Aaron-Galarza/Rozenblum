/**
 * Runtime feature policy. Rights already persisted as period-v1 are always
 * interpreted; the two switches below control only future commercial actions.
 * The old experiment flag remains a non-production test/dev convenience only.
 */
const legacyNonProductionEnable = () => process.env.NODE_ENV !== "production" &&
  process.env.ROZENBLUM_ACCESS_PERIODS_EXPERIMENT === "1";

function enabled(name: string): boolean {
  const value = process.env[name];
  if (value === "true") return true;
  if (value === "false") return false;
  return legacyNonProductionEnable();
}

export function accessCapabilities() {
  const courseCreation = enabled("ROZENBLUM_ON_DEMAND_COURSE_CREATION");
  const sales = enabled("ROZENBLUM_ON_DEMAND_SALES");
  return {
    periodRightsRecognition: true as const,
    onDemandCourseManagement: true as const,
    onDemandCourseCreation: courseCreation,
    onDemandSales: sales,
    paymentReconciliations: true as const,
  };
}

/** Public capabilities deliberately contain no administrative permissions. */
export function publicAccessCapabilities() {
  return { onDemandSales: accessCapabilities().onDemandSales };
}

export function onDemandSalesEnabled(): boolean {
  return accessCapabilities().onDemandSales;
}

export function onDemandCourseCreationEnabled(): boolean {
  return accessCapabilities().onDemandCourseCreation;
}
