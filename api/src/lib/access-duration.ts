/**
 * Add whole calendar months in UTC, clamping to the last day of the target
 * month. For example, 31 January + one month is 28 February (29 in a leap
 * year). The time of day and milliseconds are preserved.
 *
 * Always calculate from the original activation instant, not from an
 * intermediate clamped date: 31 January + two months is 31 March.
 */
export function addUtcCalendarMonths(activation: Date, months: number): Date {
  const timestamp = activation.getTime();
  if (!Number.isFinite(timestamp)) throw new RangeError("Fecha de activación inválida.");
  if (!Number.isSafeInteger(months) || months <= 0) throw new RangeError("La duración debe ser un número entero positivo de meses.");

  const year = activation.getUTCFullYear();
  const monthIndex = activation.getUTCMonth() + months;
  const targetYear = year + Math.floor(monthIndex / 12);
  const targetMonth = monthIndex % 12;
  if (!Number.isSafeInteger(targetYear) || targetYear > 275760) throw new RangeError("Fecha de vencimiento fuera de rango.");

  // setUTCFullYear avoids Date.UTC's special handling of years 0 through 99.
  const lastDay = new Date(0);
  lastDay.setUTCFullYear(targetYear, targetMonth + 1, 0);
  const result = new Date(timestamp);
  result.setUTCDate(1);
  result.setUTCFullYear(targetYear, targetMonth, Math.min(activation.getUTCDate(), lastDay.getUTCDate()));
  if (!Number.isFinite(result.getTime())) throw new RangeError("Fecha de vencimiento fuera de rango.");
  return result;
}
