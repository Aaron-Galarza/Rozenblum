import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import { env } from "../config/env.js";
import { logger } from "./logger.js";
import { verifyToken } from "./token.js";
import { onChatAccessChanged, onChatChanged, onCourseRemoved } from "./chat-events.js";
import { getRepositories } from "../repositories/index.js";
import type { StoredUser } from "../types.js";
import { loadEnrollment } from "../services/classroom.js";
import { authorizeChatEnrollment } from "../services/chat.js";
import { loadManagedCourse } from "../services/courses.js";
import { conversationToMessages } from "../services/mappers.js";
import { ApiError } from "./http.js";

const SOCKET_PATH = "/api/chat/socket";
const MAX_CONNECTIONS = 1_000;
const MAX_CONNECTIONS_PER_ACCOUNT = 5;
const STUDENT_PATH = /^\/api\/student\/enrollments\/(enr_[a-zA-Z0-9_-]+)\/messages$/;
const TEACHER_PATH = /^\/api\/teacher\/courses\/([1-9]\d*)\/students\/(enr_[a-zA-Z0-9_-]+)\/messages$/;
const TEACHER_NOTIFICATIONS_PATH = "/api/teacher/notifications";

async function authenticatedUser(token: string): Promise<StoredUser | null> {
  const payload = verifyToken(token);
  if (!payload) return null;
  const user = await getRepositories().users.findById(payload.sub);
  return user?.status === "Activo" && user.role === payload.role &&
    user.email.toLowerCase() === payload.email.toLowerCase() &&
    (user.sessionVersion ?? 0) === payload.ver ? user : null;
}

async function authorizedRoom(user: StoredUser, path: string): Promise<string | null> {
  try {
    return await resolveAuthorizedRoom(user, path);
  } catch (error) {
    if (error instanceof ApiError && (error.status === 403 || error.status === 404)) return null;
    throw error;
  }
}

async function resolveAuthorizedRoom(user: StoredUser, path: string): Promise<string | null> {
  if (path === TEACHER_NOTIFICATIONS_PATH && user.role === "profesor") {
    return `teacher:${user.email.toLowerCase()}`;
  }
  const student = STUDENT_PATH.exec(path);
  if (student && user.role === "alumno") {
    const enrollment = await loadEnrollment(student[1], user);
    const course = await getRepositories().courses.findById(enrollment.courseId);
    if (!course) return null;
    await authorizeChatEnrollment(course, enrollment, user);
    return `${enrollment.courseId}:${enrollment.studentEmail.toLowerCase()}`;
  }
  const teacher = TEACHER_PATH.exec(path);
  if (teacher && (user.role === "profesor" || user.role === "admin")) {
    const courseId = Number(teacher[1]);
    if (!Number.isSafeInteger(courseId)) return null;
    const course = await loadManagedCourse(courseId, user);
    const enrollment = await getRepositories().enrollments.findById(teacher[2]);
    if (!enrollment || enrollment.courseId !== courseId) return null;
    await authorizeChatEnrollment(course, enrollment);
    return `${courseId}:${enrollment.studentEmail.toLowerCase()}`;
  }
  return null;
}

type Subscription = { token: string; path: string; room: string; user: StoredUser };

/** Deliver persisted chat messages to authorized subscribers on the same HTTP server. */
export function attachChatWebSocket(server: Server): () => void {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 8_192, perMessageDeflate: false });
  const subscriptions = new Map<WebSocket, Subscription>();
  const onUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (request.url !== SOCKET_PATH) {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    if (!request.headers.origin || !env.corsOrigins.includes(request.headers.origin)) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    if (sockets.clients.size >= MAX_CONNECTIONS) {
      socket.write("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    sockets.handleUpgrade(request, socket, head, (client) => sockets.emit("connection", client));
  };
  server.on("upgrade", onUpgrade);

  const alive = new WeakMap<WebSocket, boolean>();
  sockets.on("connection", (client: WebSocket) => {
    alive.set(client, true);
    client.on("pong", () => alive.set(client, true));
    client.on("error", () => client.terminate());
    const timeout = setTimeout(() => client.close(1008, "Suscripción requerida"), 5_000);
    let subscribing = false;
    client.on("message", (raw, binary) => {
      if (binary || subscribing) {
        client.close(1008, "Suscripción inválida");
        return;
      }
      let input: unknown;
      try { input = JSON.parse(raw.toString()); } catch { client.close(1008, "Datos inválidos"); return; }
      if (subscriptions.has(client)) {
        if (input && typeof input === "object" && !Array.isArray(input) &&
          Object.keys(input).length === 1 && (input as { type?: unknown }).type === "ping") {
          const subscription = subscriptions.get(client)!;
          void (async () => {
            const user = await authenticatedUser(subscription.token);
            const room = user && await authorizedRoom(user, subscription.path);
            if (client.readyState !== WebSocket.OPEN) return;
            if (room !== subscription.room) { client.close(1008, "Acceso finalizado"); return; }
            client.send(JSON.stringify({ type: "pong" }));
          })().catch(() => client.close(1011, "No se pudo verificar el acceso"));
        } else {
          client.close(1008, "Mensaje inválido");
        }
        return;
      }
      subscribing = true;
      void (async () => {
        if (!input || typeof input !== "object" ||
          (input as { type?: unknown }).type !== "subscribe" ||
          typeof (input as { token?: unknown }).token !== "string" ||
          typeof (input as { path?: unknown }).path !== "string") {
          client.close(1008, "Suscripción inválida"); return;
        }
        const { token, path } = input as { token: string; path: string };
        const user = await authenticatedUser(token);
        const room = user && await authorizedRoom(user, path);
        if (!room || client.readyState !== WebSocket.OPEN) {
          client.close(1008, "Acceso denegado"); return;
        }
        if ([...subscriptions.values()].filter((item) => item.user.id === user!.id).length >=
            MAX_CONNECTIONS_PER_ACCOUNT) {
          client.close(1008, "Demasiadas conexiones abiertas"); return;
        }
        clearTimeout(timeout);
        subscriptions.set(client, { token, path, room, user: user! });
        subscribing = false;
        client.send(JSON.stringify({ type: "ready" }));
        logger.debug("chat_ws_subscribed", { role: user!.role, subscribers: subscriptions.size });
      })().catch(() => client.close(1011, "No se pudo suscribir"));
    });
    client.on("close", (code) => {
      clearTimeout(timeout);
      subscriptions.delete(client);
      logger.debug("chat_ws_closed", { code, subscribers: subscriptions.size });
    });
  });
  const heartbeat = setInterval(() => {
    for (const client of sockets.clients) {
      if (!alive.get(client)) { client.terminate(); continue; }
      alive.set(client, false);
      client.ping();
    }
    for (const [client, subscription] of subscriptions) {
      void (async () => {
        const user = await authenticatedUser(subscription.token);
        const room = user && await authorizedRoom(user, subscription.path);
        if (room !== subscription.room && client.readyState === WebSocket.OPEN) {
          client.close(1008, "Acceso finalizado");
        }
      })().catch(() => client.close(1011, "No se pudo verificar el acceso"));
    }
  }, 15_000);
  heartbeat.unref();

  const unsubscribe = onChatChanged((conversation, message) => {
    const started = performance.now();
    const room = `${conversation.courseId}:${conversation.studentEmail.toLowerCase()}`;
    let targeted = 0;
    for (const [client, subscription] of subscriptions) {
      const notificationSubscription = subscription.path === TEACHER_NOTIFICATIONS_PATH;
      if ((!notificationSubscription && subscription.room !== room) || client.readyState !== WebSocket.OPEN) continue;
      if (notificationSubscription && message.authorRole !== "alumno") continue;
      targeted += 1;
      void (async () => {
        const user = await authenticatedUser(subscription.token);
        const authorized = user && await authorizedRoom(user, subscription.path);
        if (client.readyState !== WebSocket.OPEN || subscriptions.get(client) !== subscription) return;
        if (notificationSubscription) {
          if (!user || user.role !== "profesor" || authorized !== subscription.room) {
            client.close(1008, "Acceso finalizado"); return;
          }
          try {
            const course = await loadManagedCourse(conversation.courseId, user);
            const enrollment = await getRepositories().enrollments.findByStudentAndCourse(
              conversation.studentEmail, conversation.courseId,
            );
            if (!enrollment || !course) return;
            await authorizeChatEnrollment(course, enrollment);
            const notification = {
              id: `msg_${message.id}`,
              courseId: conversation.courseId,
              enrollmentId: enrollment.id,
              courseTitle: course.title,
              icon: "message" as const,
              text: `Nuevo mensaje de ${conversation.studentName}`,
              preview: message.text.slice(0, 160),
              time: new Intl.DateTimeFormat("es-AR", { timeZone: "America/Argentina/Buenos_Aires", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(message.createdAt)),
            };
            if (client.readyState === WebSocket.OPEN && subscriptions.get(client) === subscription) {
              client.send(JSON.stringify({ type: "notification", notification }));
            }
          } catch (error) {
            if (error instanceof ApiError && (error.status === 403 || error.status === 404)) return;
            throw error;
          }
          return;
        }
        if (authorized !== room) { client.close(1008, "Acceso finalizado"); return; }
        const [item] = conversationToMessages({ ...conversation, messages: [message] }, user!.email);
        client.send(JSON.stringify({ type: "message", message: item }));
      })().catch(() => client.close(1011, "No se pudo verificar el acceso"));
    }
    logger.debug("chat_ws_change", { messageId: message.id, subscribers: targeted,
      durationMs: Math.round(performance.now() - started) });
  });
  const unsubscribeCourse = onCourseRemoved((courseId) => {
    for (const [client, subscription] of subscriptions) {
      if (!subscription.room.startsWith(`${courseId}:`) || client.readyState !== WebSocket.OPEN) continue;
      client.send(JSON.stringify({ type: "course_removed" }), () => client.close(1000, "Curso finalizado"));
    }
  });
  const unsubscribeAccess = onChatAccessChanged((change) => {
    for (const [client, subscription] of subscriptions) {
      if (client.readyState !== WebSocket.OPEN) continue;
      const affected = change.kind === "user"
        ? subscription.user.id === change.userId
        : change.kind === "course"
          ? subscription.room.startsWith(`${change.courseId}:`)
          : subscription.room === `${change.courseId}:${change.studentEmail.toLowerCase()}`;
      if (affected) client.close(1008, "Acceso actualizado");
    }
  });

  return () => {
    unsubscribe();
    unsubscribeCourse();
    unsubscribeAccess();
    clearInterval(heartbeat);
    server.off("upgrade", onUpgrade);
    for (const client of sockets.clients) client.terminate();
    sockets.close();
  };
}
