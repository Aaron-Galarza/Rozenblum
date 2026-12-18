import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { courseFormInput, courseUpdatePayload, emptyCourseForm } from "./course-form.ts";
import CursosSection from "./sections/CursosSection.tsx";

const valid = { ...emptyCourseForm(), name: "Curso jurídico", professorEmail: "teacher@example.test", description: "Descripción válida", price: "100", duration: "Online", level: "Inicial" };
const parse = (form) => courseFormInput(form, ["teacher@example.test"], "2027-01-01");

test("on-demand creation and editing send only their supported fields", () => {
  const input = parse({ ...valid, lifecycle: "on-demand" });
  assert.equal(input.lifecycle, "on-demand");
  assert.equal(input.accessDurationMonths, 3);
  assert.equal("expiresOn" in input, false);
  assert.equal("accessDays" in input, false);
  const patch = courseUpdatePayload({ ...input, accessDurationMonths: 6 });
  assert.equal(patch.accessDurationMonths, 6);
  assert.equal("lifecycle" in patch, false);
  assert.equal("expiresOn" in patch, false);
  for (const months of ["", "0", "121", "1.5", "-1"]) assert.throws(() => parse({ ...valid, lifecycle: "on-demand", accessDurationMonths: months }), /1 y 120/);
});

test("legacy creation and editing preserve the expiry contract", () => {
  const input = parse({ ...valid, expiresOn: "2027-12-31" });
  assert.equal(input.expiresOn, "2027-12-31");
  assert.equal("lifecycle" in input, false);
  assert.equal("accessDurationMonths" in input, false);
  assert.equal(courseUpdatePayload(input).expiresOn, "2027-12-31");
  assert.throws(() => parse(valid), /fecha de vencimiento/);
});

test("course list renders mobile and desktop modalities without inventing global dates", () => {
  const noop = async () => {};
  const html = renderToStaticMarkup(React.createElement(CursosSection.default ?? CursosSection, {
    cursos: [{ id: 1, name: "Online", profesor: "Docente", alumnos: 1, completion: 0, estado: "Publicado", lifecycle: "on-demand", accessDurationMonths: 3 },
      { id: 2, name: "Tradicional", profesor: "Docente", alumnos: 0, completion: 0, estado: "Borrador", expiresOn: "2027-12-31" }],
    profesores: [], onDemandEnabled: false, onCreate: noop, onLoadCourse: noop, onUpdate: noop, onToggleStatus: noop, onDelete: noop, onLoadArchives: noop,
  }));
  assert.match(html, /md:hidden/);
  assert.match(html, /md:block/);
  assert.match(html, /On-demand/);
  assert.match(html, /3 meses por alumno/);
  assert.match(html, /31\/12\/2027/);
  assert.match(html, /Publicado/);
});
