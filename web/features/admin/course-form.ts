export type CourseForm = {
  name: string; professorEmail: string; description: string; price: string;
  duration: string; level: string; expiresOn: string; img: string;
  lifecycle: "legacy" | "on-demand"; accessDurationMonths: string;
};

export type CourseFormInput = {
  name: string; professorEmail: string; description: string; priceCents: number;
  duration: string; level: string; img?: string;
} & ({ lifecycle: "on-demand"; accessDurationMonths: number } | { expiresOn: string });

export function emptyCourseForm(): CourseForm {
  return { name: "", professorEmail: "", description: "", price: "", duration: "", level: "", expiresOn: "", img: "", lifecycle: "legacy", accessDurationMonths: "3" };
}

export function courseFormInput(form: CourseForm, activeProfessorEmails: string[], today: string): CourseFormInput {
  const price = Number(form.price);
  if (form.name.trim().length < 3 || form.description.trim().length < 3 || !activeProfessorEmails.includes(form.professorEmail) ||
      !form.duration.trim() || !form.level.trim() || !form.price.trim() || !Number.isFinite(price) || price < 0 || !Number.isInteger(price * 100)) {
    throw new Error("Completá todos los campos con datos válidos. El precio debe ser positivo y tener hasta dos decimales.");
  }
  if (form.img.trim() && !/^https?:\/\//i.test(form.img.trim())) throw new Error("La imagen debe tener una URL http(s) válida.");
  const common = { name: form.name.trim(), professorEmail: form.professorEmail, description: form.description.trim(),
    priceCents: Math.round(price * 100), duration: form.duration.trim(), level: form.level.trim(),
    ...(form.img.trim() ? { img: form.img.trim() } : {}) };
  if (form.lifecycle === "on-demand") {
    const months = Number(form.accessDurationMonths);
    if (!form.accessDurationMonths.trim() || !Number.isInteger(months) || months < 1 || months > 120) {
      throw new Error("Ingresá una duración entera entre 1 y 120 meses.");
    }
    return { ...common, lifecycle: "on-demand", accessDurationMonths: months };
  }
  if (!form.expiresOn || form.expiresOn <= today) throw new Error("Elegí una fecha de vencimiento posterior a hoy.");
  return { ...common, expiresOn: form.expiresOn };
}

export function courseUpdatePayload(input: CourseFormInput) {
  const { name, ...rest } = input;
  if ("lifecycle" in rest) {
    return { title: name, professorEmail: rest.professorEmail, description: rest.description, priceCents: rest.priceCents,
      duration: rest.duration, level: rest.level, accessDurationMonths: rest.accessDurationMonths, ...(rest.img ? { img: rest.img } : {}) };
  }
  return { title: name, ...rest };
}
