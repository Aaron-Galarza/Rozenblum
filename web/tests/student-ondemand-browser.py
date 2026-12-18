"""Browser regression against a local Next server; every API response is intercepted.

Run with: python web/tests/student-ondemand-browser.py
Requires a local web server at http://127.0.0.1:3017 and Python Playwright.
"""
import json
import os
from datetime import datetime, timedelta, timezone
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright


def iso(delta_days):
    return (datetime.now(timezone.utc) + timedelta(days=delta_days)).isoformat().replace("+00:00", "Z")


def run(browser, viewport):
    state = {"expired": False}
    context = browser.new_context(viewport=viewport)
    context.add_init_script("""localStorage.setItem('rozenblum.session', JSON.stringify({token:'isolated-token',user:{id:'test',role:'alumno',name:'Alumno',email:'a@example.test',initials:'AL'}}));""")

    def respond(route):
        request = route.request
        path = urlparse(request.url).path
        headers = {"access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET,POST,PATCH,OPTIONS"}
        if request.method == "OPTIONS":
            return route.fulfill(status=204, headers=headers)
        lesson = {"id": "lesson-1", "title": "Lección privada", "type": "doc", "position": 0, "done": False,
                  "content": [{"id": "secret", "type": "paragraph", "content": "CONTENIDO PRIVADO DE PRUEBA"}]}
        enrollment = {"id": "enr_test", "courseId": 1, "courseSlug": "curso-prueba", "courseTitle": "Curso de prueba",
                      "courseImg": "", "courseProfessor": "Docente", "studentName": "Alumno", "progress": 50,
                      "status": "Revocado" if state["expired"] else "Activo", "expiresAt": iso(-1 if state["expired"] else 30),
                      "individualAccess": {"state": "expired" if state["expired"] else "active", "activatedAt": iso(-60),
                                           "expiresAt": iso(-1 if state["expired"] else 30), "canRenew": state["expired"]},
                      "modules": [] if state["expired"] else [{"id": 1, "title": "Módulo", "status": "active", "position": 0, "lessons": [lesson]}]}
        course = {"id": 1, "slug": "curso-prueba", "title": "Curso de prueba", "description": "Descripción del curso", "price": "$100",
                  "priceCents": 10000, "modules": 1, "duration": "Online", "level": "Inicial", "img": "", "professor": "Docente",
                  "status": "published", "temario": [], "lifecycle": "on-demand", "accessDurationMonths": 3}
        status = 200
        if path == "/api/student/enrollments":
            data = [enrollment]
        elif path.endswith("/messages"):
            data = []
        elif path == "/api/courses/curso-prueba":
            data = {"course": course, "professor": {"name": "Docente"}, "modules": []}
        elif path == "/api/content/home":
            data = {"team": []}
        elif path == "/api/checkout":
            status, data = 403, {"code": "CHECKOUT_ACCOUNT_MISMATCH", "message": "Datos de prueba inválidos"}
        else:
            status, data = 404, {"code": "NOT_FOUND", "message": "No encontrado"}
        route.fulfill(status=status, headers=headers, content_type="application/json", body=json.dumps({"data" if status == 200 else "error": data}))

    context.route("**/api/**", respond)
    page = context.new_page()
    page.on("pageerror", lambda error: print("Error de navegador:", error))
    page.on("console", lambda message: print("Consola:", message.type, message.text) if message.type == "error" else None)
    page.on("requestfailed", lambda request: print("Solicitud fallida:", request.url, request.failure))
    page.goto(f"{os.environ.get('STUDENT_TEST_WEB_URL', 'http://127.0.0.1:3017')}/alumno", wait_until="domcontentloaded")
    try:
        page.get_by_text("Acceso vigente", exact=True).wait_for(timeout=15000)
    except Exception:
        print("Página:", page.url, page.locator("body").inner_text())
        raise
    assert page.get_by_text("Progreso: 50%").is_visible()
    page.get_by_role("button", name="Continuar estudiando").click()
    page.get_by_text("CONTENIDO PRIVADO DE PRUEBA").wait_for()
    state["expired"] = True
    page.evaluate("window.dispatchEvent(new Event('focus'))")
    page.get_by_text("CONTENIDO PRIVADO DE PRUEBA").wait_for(state="detached")
    page.get_by_role("button", name="Volver a mis cursos").click()
    page.get_by_text("Acceso vencido", exact=True).wait_for()
    assert page.get_by_text("Progreso: 50%").is_visible()
    page.get_by_role("link", name="Renovar acceso").click()
    page.get_by_role("dialog").wait_for()
    assert page.get_by_label("Nombre y Apellido *").is_visible()
    page.get_by_label("Nombre y Apellido *").fill("Alumno de prueba")
    page.get_by_label("Correo Electrónico *").fill("a@example.test")
    page.get_by_label("DNI *").fill("33123456")
    page.locator('button[type="submit"]').click()
    page.locator("#checkout-error").wait_for()
    assert page.get_by_role("dialog").is_visible()
    page.go_back(wait_until="domcontentloaded")
    page.get_by_text("Acceso vencido", exact=True).wait_for()
    assert page.get_by_text("CONTENIDO PRIVADO DE PRUEBA").count() == 0
    state["expired"] = False
    page.evaluate("window.dispatchEvent(new Event('focus'))")
    page.get_by_text("Acceso vigente", exact=True).wait_for()
    page.get_by_role("button", name="Continuar estudiando").click()
    page.get_by_text("CONTENIDO PRIVADO DE PRUEBA").wait_for()
    print(f"OK {viewport['width']}x{viewport['height']}: aula, vencimiento, checkout, vuelta y acceso renovado")
    context.close()


with sync_playwright() as playwright:
    browser = playwright.chromium.launch(headless=True)
    try:
        run(browser, {"width": 390, "height": 844})
        run(browser, {"width": 1440, "height": 900})
    finally:
        browser.close()
