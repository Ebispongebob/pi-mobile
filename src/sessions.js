/**
 * sessions.js — thin wrapper over the pi SDK for read-only session access.
 *
 * Responsibilities:
 *   - list all sessions, grouped by project (cwd)
 *   - load a single session's history, flattened into mobile-friendly messages
 *
 * Everything here is read-only. Driving a live agent lives in rpc-pool.js.
 */

// Resolve the pi SDK entry once. We import lazily inside an async init so the
// rest of the module can be required synchronously.
let sdkPromise;
function sdk() {
  if (!sdkPromise) {
    const entry = import.meta.resolve("@earendil-works/pi-coding-agent");
    sdkPromise = import(entry);
  }
  return sdkPromise;
}

/** Path to the pi CLI entry — needed by RpcClient (defaults to a relative path). */
export function piCliPath() {
  const entry = import.meta.resolve("@earendil-works/pi-coding-agent");
  return new URL("./cli.js", entry).pathname;
}

/**
 * List all sessions across every project, newest first, grouped by cwd.
 * @returns {Promise<{projects: Array<{cwd: string, label: string, sessions: object[]}>}>}
 */
export async function listProjects() {
  const { SessionManager } = await sdk();
  const all = await SessionManager.listAll();

  const byCwd = new Map();
  for (const s of all) {
    const cwd = s.cwd || "(unknown)";
    if (!byCwd.has(cwd)) byCwd.set(cwd, []);
    byCwd.get(cwd).push(toSessionSummary(s));
  }

  const projects = [...byCwd.entries()].map(([cwd, sessions]) => {
    sessions.sort((a, b) => b.modifiedMs - a.modifiedMs);
    return {
      cwd,
      label: shortLabel(cwd),
      latestModifiedMs: sessions[0]?.modifiedMs ?? 0,
      sessionCount: sessions.length,
      sessions,
    };
  });

  // Most-recently-active projects first.
  projects.sort((a, b) => b.latestModifiedMs - a.latestModifiedMs);
  return { projects };
}

/**
 * Load one session's full history as a flat list of mobile-friendly messages.
 * @param {string} sessionPath absolute path to the .jsonl session file
 */
export async function loadSession(sessionPath) {
  const { SessionManager } = await sdk();
  const sm = SessionManager.open(sessionPath);
  const ctx = sm.buildSessionContext();

  return {
    path: sessionPath,
    id: sm.getSessionId?.() ?? null,
    name: sm.getSessionName?.() ?? null,
    cwd: sm.getCwd?.() ?? null,
    model: ctx.model, // { provider, modelId } | null
    thinkingLevel: ctx.thinkingLevel,
    messages: ctx.messages.map(flattenMessage).filter(Boolean),
  };
}

// --- helpers ---------------------------------------------------------------

function toSessionSummary(s) {
  const modified = s.modified instanceof Date ? s.modified : new Date(s.modified);
  const created = s.created instanceof Date ? s.created : new Date(s.created);
  return {
    path: s.path,
    id: s.id,
    name: s.name || null,
    cwd: s.cwd || "",
    messageCount: s.messageCount,
    firstMessage: oneLine(s.firstMessage || "").slice(0, 120),
    createdMs: created.getTime(),
    modifiedMs: modified.getTime(),
  };
}

/**
 * Flatten a pi AgentMessage into { role, blocks[] } where each block is one of:
 *   { type: "text", text }
 *   { type: "thinking", text }
 *   { type: "toolCall", id, name, arguments }
 *   { type: "toolResult", toolName, isError, text }
 * Roles in pi: "user" | "assistant" | "toolResult".
 */
function flattenMessage(m) {
  // toolResult messages carry the result at the top level, not in content[].
  if (m.role === "toolResult") {
    return {
      role: "toolResult",
      toolCallId: m.toolCallId,
      ts: m.timestamp ?? null,
      blocks: [
        {
          type: "toolResult",
          toolName: m.toolName,
          isError: !!m.isError,
          text: extractText(m.content),
        },
      ],
    };
  }

  const content = m.content;
  if (typeof content === "string") {
    return { role: m.role, ts: m.timestamp ?? null, blocks: [{ type: "text", text: content }] };
  }
  if (!Array.isArray(content)) return null;

  const blocks = [];
  for (const b of content) {
    if (b.type === "text") blocks.push({ type: "text", text: b.text });
    else if (b.type === "thinking") blocks.push({ type: "thinking", text: b.thinking ?? b.text ?? "" });
    else if (b.type === "toolCall")
      blocks.push({ type: "toolCall", id: b.id, name: b.name, arguments: b.arguments });
    // other block types (images etc.) skipped for the read-only MVP
  }
  if (blocks.length === 0) return null;
  return { role: m.role, ts: m.timestamp ?? null, blocks };
}

function extractText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content))
    return content
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("\n");
  return "";
}

function oneLine(s) {
  return String(s).replace(/\s+/g, " ").trim();
}

function shortLabel(cwd) {
  if (!cwd || cwd === "(unknown)") return "(unknown)";
  const parts = cwd.split("/").filter(Boolean);
  return parts.slice(-2).join("/") || cwd;
}
