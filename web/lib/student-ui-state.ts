export function toggleExpandedModule(current: number[], id: number): number[] {
  return current.includes(id) ? current.filter((moduleId) => moduleId !== id) : [...current, id];
}

export function togglePdfExpanded(current: boolean): boolean {
  return !current;
}

export function toggleDocumentAccordion(current: boolean): boolean {
  return !current;
}

export function enrollmentBelongsToSession(enrollmentToken: string, activeToken: string | undefined): boolean {
  return Boolean(activeToken) && enrollmentToken === activeToken;
}
