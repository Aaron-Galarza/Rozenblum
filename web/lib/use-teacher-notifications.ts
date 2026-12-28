"use client";

import { useEffect, useRef } from "react";
import type { TeacherNotificationDTO } from "@rozenblum/shared";
import { CHAT_SOCKET_URL, getSession, SESSION_CHANGED } from "./api";

const SUBSCRIPTION_TIMEOUT_MS = 10_000;
const HEARTBEAT_INTERVAL_MS = 5_000;
const HEARTBEAT_TIMEOUT_MS = 3_000;

/** Subscribe through the existing authenticated chat socket; reconnects are deduplicated by notification id. */
export function useTeacherNotifications(
  onNotification: (notification: TeacherNotificationDTO) => void,
  onReady: () => void,
) {
  const handlers = useRef({ onNotification, onReady });
  useEffect(() => { handlers.current = { onNotification, onReady }; }, [onNotification, onReady]);

  useEffect(() => {
    let active = true;
    let socket: WebSocket | null = null;
    let timer: number | null = null;
    let subscriptionTimer: number | null = null;
    let heartbeatTimer: number | null = null;
    let pongTimer: number | null = null;
    let retry = 0;
    const seen = new Set<string>();

    const schedule = () => {
      if (!active || timer !== null) return;
      timer = window.setTimeout(() => {
        timer = null;
        connect();
      }, Math.min(1_000 * 2 ** Math.min(retry++, 3), 5_000));
    };
    const stopHeartbeat = () => {
      if (heartbeatTimer !== null) window.clearInterval(heartbeatTimer);
      if (pongTimer !== null) window.clearTimeout(pongTimer);
      heartbeatTimer = null;
      pongTimer = null;
    };
    const forceDisconnect = (current: WebSocket) => {
      if (socket !== current) return;
      if (subscriptionTimer !== null) window.clearTimeout(subscriptionTimer);
      subscriptionTimer = null;
      stopHeartbeat();
      current.close();
    };
    const connect = () => {
      if (!active) return;
      const token = getSession()?.token;
      if (!token) return;
      try { socket = new WebSocket(CHAT_SOCKET_URL); } catch { schedule(); return; }
      const current = socket;
      current.onopen = () => {
        subscriptionTimer = window.setTimeout(() => forceDisconnect(current), SUBSCRIPTION_TIMEOUT_MS);
        current.send(JSON.stringify({ type: "subscribe", token, path: "/api/teacher/notifications" }));
      };
      current.onmessage = (event) => {
        if (!active || socket !== current) return;
        let notice: { type?: string; notification?: TeacherNotificationDTO };
        try { notice = JSON.parse(String(event.data)) as typeof notice; } catch { return; }
        if (notice.type === "ready") {
          if (subscriptionTimer !== null) window.clearTimeout(subscriptionTimer);
          subscriptionTimer = null;
          retry = 0;
          stopHeartbeat();
          heartbeatTimer = window.setInterval(() => {
            if (socket !== current || current.readyState !== WebSocket.OPEN || pongTimer !== null) return;
            current.send(JSON.stringify({ type: "ping" }));
            pongTimer = window.setTimeout(() => forceDisconnect(current), HEARTBEAT_TIMEOUT_MS);
          }, HEARTBEAT_INTERVAL_MS);
          handlers.current.onReady();
        }
        if (notice.type === "pong" && pongTimer !== null) {
          window.clearTimeout(pongTimer);
          pongTimer = null;
        }
        const notification = notice.notification;
        if (notice.type === "notification" && notification?.id && !seen.has(notification.id)) {
          seen.add(notification.id);
          if (seen.size > 500) seen.delete(seen.values().next().value!);
          handlers.current.onNotification(notification);
        }
      };
      current.onclose = () => {
        if (socket !== current) return;
        socket = null;
        if (subscriptionTimer !== null) window.clearTimeout(subscriptionTimer);
        subscriptionTimer = null;
        stopHeartbeat();
        schedule();
      };
      current.onerror = () => forceDisconnect(current);
    };
    const reconnect = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = null;
      socket?.close();
      socket = null;
      if (subscriptionTimer !== null) window.clearTimeout(subscriptionTimer);
      subscriptionTimer = null;
      stopHeartbeat();
      connect();
    };
    connect();
    window.addEventListener(SESSION_CHANGED, reconnect);
    window.addEventListener("online", reconnect);
    return () => {
      active = false;
      window.removeEventListener(SESSION_CHANGED, reconnect);
      window.removeEventListener("online", reconnect);
      if (timer !== null) window.clearTimeout(timer);
      if (subscriptionTimer !== null) window.clearTimeout(subscriptionTimer);
      stopHeartbeat();
      socket?.close();
    };
  }, []);
}
