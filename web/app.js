// app.js — pi-mobile frontend (zero-build, native ESM).

import { loadPlugins, firePlugins } from "/plugins/loader.js";

const token = new URL(location.href).searchParams.get("token") || localStorage.getItem("pi_token") || "";
if (token) localStorage.setItem("pi_token", token);

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

const state = {
  current: null, // { path, cwd, name }
  ws: null,
  streaming: false,
  liveBubble: null, // DOM node for the in-progress assistant message
  model: null, // { provider, id }
  thinkingLevel: null,
  models: null, // cached list from get_available_models
  pending: new Map(), // id -> resolver, for request/response over WS
  reqSeq: 0,
};

const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh"];

// ---- API ------------------------------------------------------------------
async function api(path) {
  const res = await fetch(path, { headers: { "x-pi-token": token } });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  return res.json();
}

// ---- drawer / session list -------------------------------------------------
async function loadProjects() {
  const list = $("sessionList");
  list.innerHTML = "";
  let data;
  try {
    data = await api("/api/projects");
  } catch (err) {
    list.appendChild(el("div", "proj", "加载失败: " + err.message));
    return;
  }
  for (const p of data.projects) {
    list.appendChild(el("div", "proj", `${p.label} · ${p.sessionCount}`));
    for (const s of p.sessions) {
      const item = el("div", "sess");
      item.dataset.path = s.path;
      const l1 = el("div", "l1", s.name || s.firstMessage || "(空会话)");
      const when = new Date(s.modifiedMs).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
      const l2 = el("div", "l2", `${s.messageCount} 条 · ${when}`);
      item.append(l1, l2);
      item.onclick = () => openSession({ path: s.path, cwd: s.cwd, name: s.name || s.firstMessage });
      list.appendChild(item);
    }
  }
}

function toggleDrawer(open) {
  $("drawer").classList.toggle("open", open);
}

// ---- render messages -------------------------------------------------------
let lastRenderTs = null; // ts of the previously rendered message, for time separators
const TIME_GAP_MS = 3 * 60 * 1000; // insert a separator when the gap exceeds this

function clearMessages() {
  $("messages").innerHTML = "";
  lastRenderTs = null;
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

// iMessage-style: a centered time only on the first message or after a big gap;
// the date is shown when the day changes (or it's the first one).
function maybeTimeSeparator(ts) {
  if (!ts) return;
  const prev = lastRenderTs;
  if (prev == null || ts - prev > TIME_GAP_MS) {
    const d = new Date(ts);
    const withDate = prev == null || !sameDay(new Date(prev), d);
    const time = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    const label = withDate ? `${d.getMonth() + 1}月${d.getDate()}日 ${time}` : time;
    $("messages").appendChild(el("div", "tsep", label));
  }
  lastRenderTs = ts;
}

function sameDay(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function renderMessage(m) {
  maybeTimeSeparator(m.ts);
  const wrap = el("div", "msg " + (m.role === "user" ? "user" : "assistant"));
  const inner = el("div");
  for (const b of m.blocks) inner.appendChild(renderBlock(b, m.role));
  wrap.appendChild(inner.children.length === 1 && m.role === "user" ? inner.firstChild : inner);
  // For user messages keep a single bubble; for others stack blocks.
  if (m.role === "user") {
    wrap.innerHTML = "";
    wrap.appendChild(bubble(m.blocks.map((b) => b.text || "").join("\n")));
  }
  $("messages").appendChild(wrap);
  return wrap;
}

function bubble(text) {
  return el("div", "bubble", text);
}

function renderBlock(b) {
  if (b.type === "text") return bubble(b.text);
  if (b.type === "thinking") {
    const d = el("div", "think");
    d.appendChild(el("span", "lbl", "🧠 thinking\n"));
    d.appendChild(document.createTextNode(b.text));
    return d;
  }
  if (b.type === "toolCall") {
    const args = b.arguments ? JSON.stringify(b.arguments) : "";
    const d = el("div", "tool");
    d.appendChild(el("span", "name", `⚙ ${b.name} `));
    d.appendChild(document.createTextNode(args.length > 300 ? args.slice(0, 300) + "…" : args));
    return d;
  }
  if (b.type === "toolResult") {
    const d = el("div", "tool result" + (b.isError ? " err" : ""));
    const txt = (b.text || "").trim();
    d.textContent = `↳ ${b.toolName}: ${txt.length > 400 ? txt.slice(0, 400) + "…" : txt || "(无输出)"}`;
    return d;
  }
  return el("div");
}

function scrollToBottom() {
  const m = $("messages");
  m.scrollTop = m.scrollHeight;
}

// ---- open a session: load history + connect WS ----------------------------
async function openSession(sess) {
  state.current = sess;
  firePlugins("onSessionClose"); // let plugins tear down previous-session UI
  toggleDrawer(false);
  document.querySelectorAll(".sess").forEach((e) => e.classList.toggle("active", e.dataset.path === sess.path));
  $("titleName").textContent = sess.name?.slice(0, 40) || "会话";
  $("titleSub").textContent = sess.cwd?.split("/").slice(-2).join("/") || "";
  clearMessages();
  $("messages").appendChild(el("div", "empty", "加载历史…"));

  let data;
  try {
    data = await api(`/api/session?path=${encodeURIComponent(sess.path)}`);
  } catch (err) {
    clearMessages();
    $("messages").appendChild(el("div", "empty", "加载失败: " + err.message));
    return;
  }
  clearMessages();
  for (const m of data.messages) renderMessage(m);
  scrollToBottom();

  firePlugins("onSessionOpen", sess, data);

  $("metaBar").style.display = "flex";
  state.model = data.model ? { provider: data.model.provider, id: data.model.modelId } : null;
  state.thinkingLevel = data.thinkingLevel || null;
  state.models = null; // re-fetch per session (provider set may differ)
  updateMeta();

  connectWs(sess);
  $("input").disabled = false;
  $("sendBtn").disabled = false;
}

// ---- websocket -------------------------------------------------------------
function connectWs(sess) {
  if (state.ws) {
    try { state.ws.close(); } catch {}
  }
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const url = `${proto}://${location.host}/ws?path=${encodeURIComponent(sess.path)}&cwd=${encodeURIComponent(sess.cwd || "")}&token=${token}`;
  const ws = new WebSocket(url);
  state.ws = ws;
  setStatus("连接中…");

  ws.onopen = () => setStatus("已连接", "live");
  ws.onclose = () => setStatus("断开");
  ws.onerror = () => setStatus("错误");
  ws.onmessage = (raw) => handleWsMessage(JSON.parse(raw.data));
}

function handleWsMessage(msg) {
  if (msg.type === "attached") {
    applyState(msg.state);
    setStreaming(!!msg.state.isStreaming);
  } else if (msg.type === "state") {
    applyState(msg.state);
  } else if (msg.type === "event") {
    handleAgentEvent(msg.event);
  } else if (msg.type === "ack") {
    if (msg.id != null && state.pending.has(msg.id)) {
      state.pending.get(msg.id)(msg.data);
      state.pending.delete(msg.id);
    }
  } else if (msg.type === "error") {
    setStatus("err: " + msg.error.slice(0, 30));
    if (msg.id != null && state.pending.has(msg.id)) {
      state.pending.get(msg.id)(null);
      state.pending.delete(msg.id);
    }
  }
}

// Send a command over WS; if it expects a reply, await the matching ack/error.
function sendWs(cmd, expectReply = false) {
  if (!state.ws || state.ws.readyState !== 1) return Promise.resolve(null);
  if (!expectReply) {
    state.ws.send(JSON.stringify(cmd));
    return Promise.resolve(null);
  }
  const id = "r" + ++state.reqSeq;
  return new Promise((resolve) => {
    state.pending.set(id, resolve);
    state.ws.send(JSON.stringify({ ...cmd, id }));
    setTimeout(() => {
      if (state.pending.has(id)) { state.pending.delete(id); resolve(null); }
    }, 15000);
  });
}

// Apply a session state object (from attached/state) to the meta bar.
function applyState(st) {
  if (!st) return;
  if (st.model) state.model = { provider: st.model.provider, id: st.model.id || st.model.modelId };
  if (st.thinkingLevel) state.thinkingLevel = st.thinkingLevel;
  updateMeta();
  if (!state.streaming && state.ws?.readyState === 1) setStatus("已连接", "live");
}

function updateMeta() {
  $("modelPill").textContent = state.model ? state.model.id : "model?";
  $("thinkPill").textContent = `🧠 ${state.thinkingLevel || "?"}`;
}

function handleAgentEvent(ev) {
  switch (ev.type) {
    case "agent_start":
      setStreaming(true);
      break;
    case "message_update": {
      // partial carries the growing assistant message; re-render it live.
      const partial = ev.assistantMessageEvent?.partial;
      if (partial) renderLive(partial);
      break;
    }
    case "turn_end":
      // finalize: replace live bubble with the committed message
      if (ev.message) {
        if (state.liveBubble) { state.liveBubble.remove(); state.liveBubble = null; }
        renderMessage(flattenForClient(ev.message));
      }
      scrollToBottom();
      break;
    case "agent_end":
      setStreaming(false);
      if (state.liveBubble) { state.liveBubble.remove(); state.liveBubble = null; }
      scrollToBottom();
      break;
    case "error":
      setStatus("agent error");
      setStreaming(false);
      break;
  }
  firePlugins("onAgentEvent", ev);
}

// flatten a raw AgentMessage (from event stream) to the same shape as the REST API
function flattenForClient(m) {
  const blocks = [];
  const content = Array.isArray(m.content) ? m.content : [];
  for (const b of content) {
    if (b.type === "text") blocks.push({ type: "text", text: b.text });
    else if (b.type === "thinking") blocks.push({ type: "thinking", text: b.thinking ?? "" });
    else if (b.type === "toolCall") blocks.push({ type: "toolCall", id: b.id, name: b.name, arguments: b.arguments });
  }
  const ts = typeof m.timestamp === "number" ? m.timestamp : m.timestamp ? Date.parse(m.timestamp) : Date.now();
  return { role: m.role || "assistant", ts, blocks };
}

function renderLive(partial) {
  const m = flattenForClient(partial);
  if (!state.liveBubble) {
    state.liveBubble = el("div", "msg assistant");
    $("messages").appendChild(state.liveBubble);
  }
  state.liveBubble.innerHTML = "";
  const inner = el("div");
  for (const b of m.blocks) inner.appendChild(renderBlock(b, "assistant"));
  state.liveBubble.appendChild(inner);
  scrollToBottom();
}

// ---- status / streaming UI -------------------------------------------------
function setStatus(text, cls) {
  const s = $("status");
  s.textContent = text;
  s.className = "status" + (cls ? " " + cls : "");
}
function setStreaming(on) {
  state.streaming = on;
  const btn = $("sendBtn");
  btn.textContent = on ? "停止" : "发送";
  btn.classList.toggle("stop", on);
  if (state.ws?.readyState === 1) setStatus(on ? "运行中…" : "已连接", on ? "busy" : "live");
}

// ---- composer --------------------------------------------------------------
const input = $("input");
input.addEventListener("input", () => {
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, 140) + "px";
});

function send() {
  if (!state.ws || state.ws.readyState !== 1) return;
  if (state.streaming) {
    state.ws.send(JSON.stringify({ type: "abort" }));
    return;
  }
  const text = input.value.trim();
  if (!text) return;
  renderMessage({ role: "user", ts: Date.now(), blocks: [{ type: "text", text }] });
  scrollToBottom();
  state.ws.send(JSON.stringify({ type: "prompt", message: text }));
  input.value = "";
  input.style.height = "auto";
  setStreaming(true);
}

$("sendBtn").onclick = send;
$("menuBtn").onclick = () => toggleDrawer(true);
$("scrim").onclick = () => toggleDrawer(false);

// ---- model / thinking pickers (bottom sheet) ------------------------------
function openSheet(title, options, currentKey, onPick) {
  $("sheetTitle").textContent = title;
  const body = $("sheetBody");
  body.innerHTML = "";
  for (const o of options) {
    const row = el("div", "opt" + (o.key === currentKey ? " sel" : ""));
    const ol = el("div", "ol");
    ol.appendChild(el("b", null, o.title));
    if (o.sub) ol.appendChild(el("small", null, o.sub));
    row.appendChild(ol);
    if (o.key === currentKey) row.appendChild(el("span", "check", "✓"));
    row.onclick = () => { closeSheet(); onPick(o.key); };
    body.appendChild(row);
  }
  $("sheet").classList.add("open");
}
function closeSheet() {
  $("sheet").classList.remove("open");
}
$("sheetScrim").onclick = closeSheet;

// Simple text sheet (wrapping body) — exposed to plugins via host.showSheet.
function showSheet(title, text) {
  $("sheetTitle").textContent = title;
  const body = $("sheetBody");
  body.innerHTML = "";
  const para = el("div", null, text || "");
  para.style.cssText = "padding:8px 16px 16px; color:var(--fg); font-size:14px; line-height:1.6; white-space:pre-wrap;";
  body.appendChild(para);
  $("sheet").classList.add("open");
}

async function pickModel() {
  if (!state.ws || state.ws.readyState !== 1) return;
  if (!state.models) {
    $("modelPill").disabled = true;
    state.models = await sendWs({ type: "get_available_models" }, true);
    $("modelPill").disabled = false;
  }
  if (!state.models || !state.models.length) {
    setStatus("无法获取模型");
    return;
  }
  const options = state.models.map((m) => ({
    key: `${m.provider}/${m.id}`,
    title: m.name || m.id,
    sub: `${m.provider}${m.reasoning ? " · reasoning" : ""}`,
  }));
  const currentKey = state.model ? `${state.model.provider}/${state.model.id}` : null;
  openSheet("选择模型", options, currentKey, async (key) => {
    const sep = key.indexOf("/");
    const provider = key.slice(0, sep);
    const modelId = key.slice(sep + 1);
    setStatus("切换模型…", "busy");
    await sendWs({ type: "set_model", provider, modelId }, true);
    // state pushed back by server triggers updateMeta()
  });
}

function pickThinking() {
  if (!state.ws || state.ws.readyState !== 1) return;
  const options = THINKING_LEVELS.map((l) => ({ key: l, title: l }));
  openSheet("思考等级", options, state.thinkingLevel, async (level) => {
    setStatus("切换思考等级…", "busy");
    await sendWs({ type: "set_thinking_level", level }, true);
  });
}

$("modelPill").onclick = pickModel;
$("thinkPill").onclick = pickThinking;

// ---- plugin host -----------------------------------------------------------
// Stable, minimal surface handed to each plugin's init(host).
const pluginHost = {
  el,
  $,
  api,
  getCurrentSession: () => state.current,
  slot: (name) => $(`slot-${name}`),
  showSheet,
};

// ---- boot ------------------------------------------------------------------
if (!token) {
  setStatus("缺少 token");
  $("sessionList").appendChild(el("div", "proj", "URL 需要 ?token=…"));
} else {
  loadPlugins(pluginHost);
  loadProjects();
  toggleDrawer(true);
}
