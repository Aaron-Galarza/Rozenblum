import type { EnrollmentDTO } from "@rozenblum/shared";

export function studentAccessView(item: EnrollmentDTO, now: number) {
  const access = item.individualAccess;
  // Client time only hides cached material; it never grants or extends access.
  const expired = access?.state === "active" && !!access.expiresAt && Date.parse(access.expiresAt) <= now;
  const state = expired ? "expired" : access?.state;
  const label = state === "active" ? "Acceso vigente" : state === "expired" ? "Acceso vencido" : state === "pending" ? "Compra pendiente" : state === "review" ? "Acceso en revisión" : state === "revoked" ? "Acceso suspendido o revocado" : item.status;
  const canOpen = !expired && (access ? state === "active" : item.status !== "Revocado" && item.status !== "Pendiente" && (!item.expiresAt || Date.parse(item.expiresAt) > now));
  return { state, label, canOpen, canRenew: access?.canRenew === true && !canOpen };
}
