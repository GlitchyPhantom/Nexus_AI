import { useState, useRef, useEffect, useCallback } from "react";
import ReactMarkdown from "react-markdown";
import Particles from "./Particles";
import "./App.css";

const API_URL = "/api/chat";
const MAX_CHARS = 2000;

/* Count words (splits on whitespace, ignores empty) */
const countWords = (text) =>
  text.trim() === "" ? 0 : text.trim().split(/\s+/).length;

const SUGGESTIONS = [
  "Explain quantum computing",
  "Write a Python function",
  "Tips for productivity",
];

const BUSY_MESSAGE = "⚠️ Nexus AI is currently busy due to high demand. Please try again in a few moments.";

/* Check if an error / string / status code indicates a 503 / UNAVAILABLE */
const is503 = (err) => {
  if (typeof err === "number") return err === 503;
  const msg = typeof err === "string" ? err : err?.message || "";
  return msg.includes("503") || msg.toUpperCase().includes("UNAVAILABLE");
};

/* Generate a unique ID */
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

/* Derive a chat title from its first user message */
const deriveTitle = (messages) => {
  const first = messages.find((m) => m.role === "user");
  if (!first) return "New chat";
  const title = first.content.slice(0, 40);
  return title.length < first.content.length ? title + "…" : title;
};

export default function App() {
  /* ── Multi-chat state ── */
  const [chats, setChats] = useState([
    { id: uid(), title: "New chat", messages: [] },
  ]);
  const [activeChatId, setActiveChatId] = useState(chats[0].id);
  const [sidebarOpen, setSidebarOpen] = useState(true);

  /* ── Per-chat state ── */
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [copiedIndex, setCopiedIndex] = useState(null);
  const chatEndRef = useRef(null);
  const textareaRef = useRef(null);
  const retryTextRef = useRef(null);

  /* Get active chat's messages */
  const activeChat = chats.find((c) => c.id === activeChatId) || chats[0];
  const messages = activeChat?.messages || [];

  /* ── Helpers to update active chat messages ── */
  const setMessages = useCallback(
    (updater) => {
      setChats((prev) =>
        prev.map((c) => {
          if (c.id !== activeChatId) return c;
          const newMsgs = typeof updater === "function" ? updater(c.messages) : updater;
          return { ...c, messages: newMsgs, title: deriveTitle(newMsgs) || c.title };
        })
      );
    },
    [activeChatId]
  );

  /* Auto-scroll to bottom */
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  /* Auto-resize textarea */
  useEffect(() => {
    const el = textareaRef.current;
    if (el) {
      el.style.height = "auto";
      el.style.height = Math.min(el.scrollHeight, 150) + "px";
    }
  }, [input]);

  /* Copy message to clipboard */
  const copyMessage = useCallback(async (text, index) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedIndex(index);
      setTimeout(() => setCopiedIndex(null), 2000);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      setCopiedIndex(index);
      setTimeout(() => setCopiedIndex(null), 2000);
    }
  }, []);

  /* ── Chat management ── */
  const createNewChat = () => {
    const newChat = { id: uid(), title: "New chat", messages: [] };
    setChats((prev) => [newChat, ...prev]);
    setActiveChatId(newChat.id);
    setInput("");
    setLoading(false);
    // Close sidebar on mobile after action
    if (window.innerWidth < 768) setSidebarOpen(false);
  };

  const switchChat = (id) => {
    if (loading) return; // Don't switch while streaming
    setActiveChatId(id);
    setInput("");
    setCopiedIndex(null);
    if (window.innerWidth < 768) setSidebarOpen(false);
  };

  /* Delete a chat */
  const deleteChat = (e, chatId) => {
    e.stopPropagation(); // Don't trigger switchChat
    const chat = chats.find((c) => c.id === chatId);
    if (chat && chat.messages.length > 0) {
      if (!window.confirm("Delete this chat? This cannot be undone.")) return;
    }
    setChats((prev) => {
      const remaining = prev.filter((c) => c.id !== chatId);
      if (remaining.length === 0) {
        // Always keep at least one chat
        const fresh = { id: uid(), title: "New chat", messages: [] };
        setActiveChatId(fresh.id);
        return [fresh];
      }
      // If we deleted the active chat, switch to the first remaining
      if (chatId === activeChatId) {
        setActiveChatId(remaining[0].id);
      }
      return remaining;
    });
    setInput("");
  };

  /* Export current chat as a .txt file */
  const exportChat = () => {
    if (messages.length === 0) return;
    const lines = messages.map((m) => {
      const label = m.role === "user" ? "You" : "Nexus AI";
      return `[${label}]\n${m.content}\n`;
    });
    const header = `── ${activeChat.title} ──\nExported: ${new Date().toLocaleString()}\n${'─'.repeat(40)}\n\n`;
    const blob = new Blob([header + lines.join("\n")], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `nexus-chat-${activeChat.title.slice(0, 20).replace(/[^a-zA-Z0-9]/g, '_')}.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  /* Send message (isRetry = true skips adding a new user message) */
  const sendMessage = async (overrideText, isRetry = false) => {
    const text = (overrideText || input).trim();
    if (!text || loading) return;

    if (!isRetry) {
      const userMsg = { role: "user", content: text };
      setMessages((prev) => [...prev, userMsg]);
      setInput("");
    }
    setLoading(true);

    /* Placeholder for AI response (typing indicator) */
    const aiMsg = { role: "ai", content: "" };
    setMessages((prev) => [...prev, aiMsg]);

    try {
      const res = await fetch(API_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: text }),
      });

      /* Detect 503 directly from HTTP status BEFORE reading body */
      if (res.status === 503 || is503(res.status)) {
        setMessages((prev) => {
          const updated = [...prev];
          updated[updated.length - 1] = {
            role: "ai",
            content: BUSY_MESSAGE,
            retryable: true,
          };
          return updated;
        });
        setLoading(false);
        return;
      }

      if (!res.ok) {
        throw new Error(`Server error: ${res.status}`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let accumulated = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        accumulated += decoder.decode(value, { stream: true });
        const current = accumulated;

        /* Check if streamed text itself contains a 503 / UNAVAILABLE marker */
        if (is503(current)) {
          setMessages((prev) => {
            const updated = [...prev];
            updated[updated.length - 1] = {
              role: "ai",
              content: BUSY_MESSAGE,
              retryable: true,
            };
            return updated;
          });
          setLoading(false);
          return;
        }

        setMessages((prev) => {
          const updated = [...prev];
          updated[updated.length - 1] = { role: "ai", content: current };
          return updated;
        });
      }
    } catch (err) {
      /* 503 / UNAVAILABLE → show friendly retry message */
      if (is503(err)) {
        setMessages((prev) => {
          const updated = [...prev];
          updated[updated.length - 1] = {
            role: "ai",
            content: BUSY_MESSAGE,
            retryable: true,
          };
          return updated;
        });
      } else {
        setMessages((prev) => {
          const updated = [...prev];
          updated[updated.length - 1] = {
            role: "ai",
            content: `Error: ${err.message}`,
          };
          return updated;
        });
      }
    } finally {
      setLoading(false);
    }
  };

  /* Retry the last failed message */
  const retryLastMessage = () => {
    if (loading) return;
    /* Find the last user message (the one right before the retryable AI msg) */
    const lastUserMsg = [...messages].reverse().find((m) => m.role === "user");
    if (!lastUserMsg) return;

    /* Store the retry text in a ref to avoid race conditions */
    retryTextRef.current = lastUserMsg.content;

    /* Remove the retryable AI message, then trigger re-send */
    setMessages((prev) => prev.filter((m) => !m.retryable));

    /* Small delay so React flushes the state update before we add a new AI placeholder */
    setTimeout(() => {
      const text = retryTextRef.current;
      retryTextRef.current = null;
      if (text) sendMessage(text, true);
    }, 60);
  };

  /* Handle key press */
  const handleKeyDown = (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  };

  return (
    <>
      {/* Animated background particles */}
      <Particles />

      <div className="app-layout">
        {/* ── Sidebar Overlay (mobile) ── */}
        <div
          className={`sidebar-overlay${sidebarOpen ? " visible" : ""}`}
          onClick={() => setSidebarOpen(false)}
        />

        {/* ── Sidebar ── */}
        <aside className={`sidebar${sidebarOpen ? " open" : ""}`}>
          <div className="sidebar-header">
            <div className="sidebar-brand">
              <div className="brand-icon" aria-hidden="true">✦</div>
              <h2>Nexus AI</h2>
            </div>
            {/* Close sidebar button (visible on mobile) */}
            <button
              className="sidebar-close-btn"
              onClick={() => setSidebarOpen(false)}
              aria-label="Close sidebar"
            >
              ✕
            </button>
          </div>

          {/* New Chat button */}
          <button className="new-chat-btn" onClick={createNewChat}>
            <svg viewBox="0 0 24 24" fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
            New chat
          </button>

          {/* Chat list */}
          <div className="chat-list">
            {chats.map((chat) => (
              <div
                key={chat.id}
                className={`chat-list-item${chat.id === activeChatId ? " active" : ""}`}
                onClick={() => switchChat(chat.id)}
              >
                <span className="chat-icon">💬</span>
                <span className="chat-title">{chat.title}</span>
                <button
                  className="delete-chat-btn"
                  onClick={(e) => deleteChat(e, chat.id)}
                  title="Delete chat"
                  aria-label="Delete chat"
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="3 6 5 6 21 6" />
                    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                  </svg>
                </button>
              </div>
            ))}
          </div>

          {/* Sidebar footer */}
          <div className="sidebar-footer">
            <span className="sidebar-footer-text">
              {chats.length} chat{chats.length !== 1 ? "s" : ""}
            </span>
            <button
              className="sidebar-footer-btn"
              onClick={exportChat}
              disabled={messages.length === 0}
              title="Export current chat"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" y1="15" x2="12" y2="3" />
              </svg>
              Export chat
            </button>
          </div>
        </aside>

        {/* ── Sidebar Toggle Button ── */}
        <button
          className="sidebar-toggle"
          onClick={() => setSidebarOpen((p) => !p)}
          aria-label="Toggle sidebar"
        >
          ☰
        </button>

        {/* ── Main Chat Panel ── */}
        <div className="main-panel">
          {/* Header */}
          <header className="header">
            <div className="header-inner">
              <div className="header-left">
                {/* Desktop sidebar toggle */}
                <button
                  className="header-sidebar-btn"
                  onClick={() => setSidebarOpen((p) => !p)}
                  aria-label="Toggle sidebar"
                  title="Toggle sidebar"
                >
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="3" y="3" width="18" height="18" rx="2" />
                    <line x1="9" y1="3" x2="9" y2="21" />
                  </svg>
                </button>
                <div className="logo" aria-hidden="true">✦</div>
                <h1>Nexus AI</h1>
              </div>
              <div className="header-actions">
                <span className="model-badge">Gemini 3.5 Flash</span>
              </div>
            </div>
          </header>

          {/* Chat area */}
          <main className="chat-area">
            {messages.length === 0 && (
              <div className="empty-state">
                <div className="empty-logo" aria-hidden="true">✦</div>
                <h2>Welcome to Nexus AI</h2>
                <p className="empty-subtitle">Ask me anything — I'll keep it short and helpful.</p>
                <div className="empty-suggestions">
                  {SUGGESTIONS.map((s) => (
                    <button
                      key={s}
                      className="suggestion-chip"
                      onClick={() => sendMessage(s)}
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((msg, i) => (
              <div key={i} className={`message ${msg.role}`}>
                <div className="message-avatar">
                  {msg.role === "user" ? "You" : "✦"}
                </div>
                <div className="message-content">
                  {msg.retryable ? (
                    <div className="retry-block">
                      <p className="retry-message">{msg.content}</p>
                      <button
                        className="retry-btn"
                        onClick={retryLastMessage}
                        disabled={loading}
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                          <polyline points="23 4 23 10 17 10" />
                          <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
                        </svg>
                        Try Again
                      </button>
                    </div>
                  ) : (
                    <>
                      {msg.role === "ai" ? (
                        <ReactMarkdown>{msg.content}</ReactMarkdown>
                      ) : (
                        msg.content
                      )}
                      {msg.role === "ai" && msg.content === "" && loading && (
                        <span className="typing-indicator">
                          <span></span>
                          <span></span>
                          <span></span>
                        </span>
                      )}
                    </>
                  )}
                </div>

                {/* Copy button — appears on hover */}
                {msg.content && (
                  <div className="message-actions">
                    <button
                      className={`action-btn${copiedIndex === i ? " copied" : ""}`}
                      onClick={() => copyMessage(msg.content, i)}
                      title={copiedIndex === i ? "Copied!" : "Copy message"}
                      aria-label="Copy message"
                    >
                      {copiedIndex === i ? (
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                          <polyline points="20 6 9 17 4 12" />
                        </svg>
                      ) : (
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                        </svg>
                      )}
                    </button>
                  </div>
                )}
              </div>
            ))}
            <div ref={chatEndRef} />
          </main>

          {/* Input area */}
          <footer className="input-area">
            <div className="input-wrapper">
              <textarea
                ref={textareaRef}
                id="chat-input"
                rows={1}
                placeholder="Message Nexus AI…"
                value={input}
                onChange={(e) => {
                  if (e.target.value.length <= MAX_CHARS) setInput(e.target.value);
                }}
                onKeyDown={handleKeyDown}
                disabled={loading}
                maxLength={MAX_CHARS}
              />
              <button
                id="send-btn"
                className="send-btn"
                onClick={() => sendMessage()}
                disabled={!input.trim() || loading}
                aria-label="Send message"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M22 2L11 13" />
                  <path d="M22 2L15 22L11 13L2 9L22 2Z" />
                </svg>
              </button>
            </div>
            <div className="input-footer">
              <p className="disclaimer">Nexus AI can make mistakes. Verify important information.</p>
              {input.length > 0 && (
                <span className={`char-count${input.length > MAX_CHARS - 200 ? " near-limit" : ""}`}>
                  {countWords(input)} word{countWords(input) !== 1 ? "s" : ""} · {input.length} / {MAX_CHARS}
                </span>
              )}
            </div>
          </footer>
        </div>
      </div>
    </>
  );
}
