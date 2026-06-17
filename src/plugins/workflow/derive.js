/**
 * workflow.js — derive multi-agent workflow progress from a pi session file.
 *
 * The `workflow` skill (see <project>/.agents/skills/workflow/SKILL.md) drives a
 * five-stage pipeline of persistent pane agents:
 *
 *   plan(planner) → plan_review(plan-reviewer) → builder(builder)
 *     → builder_review(build-reviewer) → verify(verifier)
 *
 * pi's subagent runtime persists its state into the session `.jsonl` as a
 * `custom` record:
 *
 *   { type:"custom", customType:"vstack-subagents:runtime-state",
 *     data:{ version, panes:{...}, tasks:{ "<taskId>":{ agent, status,
 *            createdAt, updatedAt, completedAt, summary, ... } } } }
 *
 * Each record is a *full snapshot*; the last one in the file is the current
 * state. The pi SDK's buildSessionContext() does NOT surface custom records, so
 * we read the raw file ourselves. Read-only — same trust boundary as sessions.js.
 */

import { readFile, stat } from "node:fs/promises";

const RUNTIME_STATE_CUSTOM_TYPE = "vstack-subagents:runtime-state";

/** Canonical pipeline. Order is the display order; agents[] maps task.agent → phase. */
export const WORKFLOW_PHASES = [
  { key: "plan", label: "规划", agents: ["planner"] },
  { key: "plan_review", label: "规划评审", agents: ["plan-reviewer"] },
  { key: "builder", label: "构建", agents: ["builder"] },
  { key: "builder_review", label: "代码评审", agents: ["build-reviewer"] },
  { key: "verify", label: "验证", agents: ["verifier"] },
];

// agent name -> phase key
const AGENT_TO_PHASE = new Map();
for (const p of WORKFLOW_PHASES) for (const a of p.agents) AGENT_TO_PHASE.set(a, p.key);

// Higher wins when a phase has several tasks in different states.
const STATUS_PRIORITY = { running: 3, blocked: 2, done: 1, pending: 0 };

/** Map pi's raw task status onto our small UI vocabulary. */
function normalizeStatus(raw) {
  switch (String(raw || "").toLowerCase()) {
    case "completed":
    case "done":
    case "complete":
      return "done";
    case "running":
    case "processing":
    case "pending":
    case "in_progress":
    case "queued":
    case "active":
      return "running";
    case "blocked":
    case "failed":
    case "error":
    case "timeout":
      return "blocked";
    default:
      return "pending";
  }
}

// Cache the last derivation per file, keyed by mtime+size so a 2.4MB session is
// only parsed once until it actually changes.
const cache = new Map(); // path -> { key, value }

/**
 * Derive workflow progress for one session file.
 * @param {string} sessionPath absolute path to the .jsonl session file
 * @returns {Promise<{active:boolean, current:string|null, updatedAt:string|null,
 *   phases:Array<{key:string,label:string,status:string,summary:string|null}>}>}
 */
export async function deriveWorkflow(sessionPath) {
  let cacheKey = null;
  try {
    const st = await stat(sessionPath);
    cacheKey = `${st.mtimeMs}:${st.size}`;
    const hit = cache.get(sessionPath);
    if (hit && hit.key === cacheKey) return hit.value;
  } catch {
    return emptyWorkflow();
  }

  let text;
  try {
    text = await readFile(sessionPath, "utf8");
  } catch {
    return emptyWorkflow();
  }

  const data = lastRuntimeState(text);
  const value = data ? buildFromTasks(data) : emptyWorkflow();
  if (cacheKey) cache.set(sessionPath, { key: cacheKey, value });
  return value;
}

/** Reverse-scan the file's lines for the last runtime-state record's `data`. */
function lastRuntimeState(text) {
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line) continue;
    // cheap pre-filter before the JSON.parse cost
    if (!line.includes(RUNTIME_STATE_CUSTOM_TYPE)) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    if (obj && obj.type === "custom" && obj.customType === RUNTIME_STATE_CUSTOM_TYPE) {
      return obj.data || null;
    }
  }
  return null;
}

function buildFromTasks(data) {
  const tasks = data && data.tasks && typeof data.tasks === "object" ? Object.values(data.tasks) : [];

  // phaseKey -> { status, summary, updatedAt }
  const acc = new Map();
  let current = null;
  let currentUpdatedMs = -1;
  let latestUpdatedAt = null;

  for (const t of tasks) {
    if (!t || typeof t !== "object") continue;
    const phase = AGENT_TO_PHASE.get(t.agent);
    if (!phase) continue;

    const status = normalizeStatus(t.status);
    const prev = acc.get(phase);
    if (!prev || STATUS_PRIORITY[status] >= STATUS_PRIORITY[prev.status]) {
      acc.set(phase, { status, summary: oneLine(t.summary), updatedAt: t.updatedAt || null });
    }

    const ms = toMs(t.updatedAt);
    if (ms >= currentUpdatedMs) {
      currentUpdatedMs = ms;
      current = phase;
      latestUpdatedAt = t.updatedAt || latestUpdatedAt;
    }
  }

  if (acc.size === 0) return emptyWorkflow();

  const phases = WORKFLOW_PHASES.map((p) => {
    const got = acc.get(p.key);
    return {
      key: p.key,
      label: p.label,
      status: got ? got.status : "pending",
      summary: got ? got.summary : null,
    };
  });

  return { active: true, current, updatedAt: latestUpdatedAt, phases };
}

function emptyWorkflow() {
  return {
    active: false,
    current: null,
    updatedAt: null,
    phases: WORKFLOW_PHASES.map((p) => ({ key: p.key, label: p.label, status: "pending", summary: null })),
  };
}

function toMs(iso) {
  if (!iso) return 0;
  const n = Date.parse(iso);
  return Number.isNaN(n) ? 0 : n;
}

function oneLine(s) {
  if (!s) return null;
  const t = String(s).replace(/\s+/g, " ").trim();
  if (!t) return null;
  return t.length > 200 ? t.slice(0, 200) + "…" : t;
}
