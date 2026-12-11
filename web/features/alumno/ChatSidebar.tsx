"use client";

import type { ChatMessage } from "../../types";
import { useChatScroll } from "../../lib/use-chat-scroll";
import ChatMessageBubble from "../../components/ui/ChatMessageBubble";

type ChatSidebarProps = {
  messages: ChatMessage[];
  chatMsg: string;
  onChatMsgChange: (val: string) => void;
  onSend: () => void;
  loading: boolean;
  sending: boolean;
  error: string;
  onRetry: () => void;
  conversationKey: string | null;
  connectionState: "connecting" | "live" | "offline";
  minimized: boolean;
  onToggleMinimized: () => void;
};

export default function ChatSidebar({ messages, chatMsg, onChatMsgChange, onSend, loading, sending, error, onRetry, conversationKey, connectionState, minimized, onToggleMinimized }: ChatSidebarProps) {
  const chatScroll = useChatScroll<HTMLDivElement>(messages, conversationKey);
  return (
    <aside className={`flex h-full min-h-0 w-full flex-shrink-0 flex-col lg:min-h-0 ${minimized ? "lg:w-16" : "lg:w-80"}`} style={{ backgroundColor: "#FFFFFF", borderLeft: "2px solid #B58A43" }}>
      <div className={`flex shrink-0 items-center gap-2 ${minimized ? "justify-center px-2 py-3" : "justify-between px-4 py-3 sm:px-5 sm:py-4"}`} style={{ borderBottom: "1px solid rgba(23,59,108,0.08)" }}>
        {!minimized && <div className="min-w-0">
        <h4 className="text-base font-semibold sm:text-lg" style={{ color: "#173B6C", fontFamily: "'Cormorant Garamond', serif" }}>Contactar al Profesor</h4>
        <p role="status" className="mt-1 text-[11px]" style={{ color: connectionState === "live" ? "#27704A" : "#8A6529" }}>
          {connectionState === "live" ? "En vivo" : connectionState === "connecting" ? "Conectando…" : "Reconectando el chat…"}
        </p>
        </div>}
        <button type="button" onClick={onToggleMinimized} aria-label={minimized ? "Expandir chat" : "Minimizar chat"} aria-expanded={!minimized} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[#173B6C] hover:bg-[#173B6C]/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#B58A43]">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-5 w-5" aria-hidden="true"><path d={minimized ? "M7 14l5-5 5 5" : "M7 10l5 5 5-5"} /></svg>
        </button>
      </div>

      {!minimized && <>
      {/* Messages */}
      <div ref={chatScroll.ref} onScroll={chatScroll.onScroll} role="log" aria-label="Mensajes de la conversación" className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-4">
        {loading ? <p role="status" className="text-sm">Cargando mensajes...</p> : error ? (
          <div role="alert" className="text-sm"><p>{error}</p><button type="button" onClick={onRetry} className="underline">Reintentar</button></div>
        ) : messages.length === 0 ? <p className="text-sm">Todavía no hay mensajes.</p> : null}
        {messages.map((msg) => <ChatMessageBubble key={msg.id} message={msg} />)}
      </div>

      {/* Input */}
      <div className="flex flex-shrink-0 items-center gap-2 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:p-4" style={{ borderTop: "1px solid #E0E0E0" }}>
        <input
          aria-label="Mensaje para el profesor"
          value={chatMsg}
          onChange={(e) => onChatMsgChange(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && onSend()}
          placeholder="Escribe tu pregunta..."
          className="min-w-0 flex-1 px-3 py-2.5 text-base lg:text-sm outline-none rounded transition-all duration-200"
          style={{ border: "1px solid #E0E0E0", fontFamily: "'Roboto', sans-serif", color: "#173B6C" }}
          onFocus={(e) => (e.target.style.border = "2px solid #B58A43")}
          onBlur={(e) => (e.target.style.border = "1px solid #E0E0E0")}
        />
        <button
          type="button"
          aria-label={sending ? "Enviando mensaje" : "Enviar mensaje"}
          disabled={sending || !chatMsg.trim()}
          onClick={onSend}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition-all duration-200 hover:scale-105 disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:scale-100"
          style={{ backgroundColor: "#B58A43", color: "#FAF8F5" }}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="w-4 h-4">
            <line x1="22" y1="2" x2="11" y2="13" /><polygon points="22 2 15 22 11 13 2 9 22 2" />
          </svg>
        </button>
      </div>
      </>}
    </aside>
  );
}
