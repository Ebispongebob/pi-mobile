// app.js — pi-mobile frontend (zero-build, native ESM).

import { loadPlugins, firePlugins } from "/plugins/loader.js";
import { renderMarkdown } from "/md.js";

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
let lastRenderDay = null; // for date dividers

// in-session find state (logic added below)
const find = { open: false, matches: [], idx: -1 };

const ROLE_META = {
  user: { cls: "user", icon: "U", label: "User" },
  assistant: { cls: "assistant", icon: "A", label: "Assistant" },
  toolResult: { cls: "tool", icon: "S", label: "Tool" },
};
const roleMeta = (role) => ROLE_META[role] || ROLE_META.assistant;

function clearMessages() {
  $("messages").innerHTML = "";
  lastRenderDay = null;
  find.matches = [];
  find.idx = -1;
  if (find.open) $("findCnt").textContent = "0/0";
}

function pad2(n) {
  return String(n).padStart(2, "0");
}
function fmtTime(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

// A centered date divider whenever the calendar day changes.
function maybeDateDivider(ts) {
  if (!ts) return;
  const d = new Date(ts);
  const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  if (key !== lastRenderDay) {
    lastRenderDay = key;
    $("messages").appendChild(el("div", "tdate", `${d.getMonth() + 1}月${d.getDate()}日`));
  }
}

function renderMessage(m) {
  maybeDateDivider(m.ts);
  const meta = roleMeta(m.role);
  const card = el("div", "tcard " + meta.cls);
  const head = el("div", "tcard-head");
  head.append(
    el("span", "role-icon", meta.icon),
    el("span", "role-label", meta.label),
    el("span", "tcard-time", fmtTime(m.ts)),
  );
  card.appendChild(head);
  const body = el("div", "tcard-body");
  let hasErr = false;
  for (const b of m.blocks) {
    if (b.type === "toolResult" && b.isError) hasErr = true;
    const node = renderBlock(b);
    if (node) body.appendChild(node);
  }
  if (hasErr) card.classList.add("err");
  card.appendChild(body);
  $("messages").appendChild(card);
  return card;
}

// A collapsed disclosure block. headContent: string | Node. bodyNode: Node.
function foldable(headContent, bodyNode, opts = {}) {
  const wrap = el("div", "foldable" + (opts.wrapCls ? " " + opts.wrapCls : ""));
  const head = el("div", "fold-head" + (opts.headCls ? " " + opts.headCls : ""));
  head.appendChild(el("span", "caret", "▸"));
  head.appendChild(typeof headContent === "string" ? document.createTextNode(headContent) : headContent);
  const body = el("div", "fold-body" + (opts.bodyCls ? " " + opts.bodyCls : ""));
  body.appendChild(bodyNode);
  head.onclick = () => wrap.classList.toggle("open");
  wrap.append(head, body);
  return wrap;
}

function preNode(text) {
  const pre = el("pre");
  pre.textContent = text || "";
  return pre;
}

function toolArgSummary(args) {
  if (!args || typeof args !== "object") return "";
  const v = args.file_path || args.path || args.command || args.cmd || args.pattern || args.query || args.url;
  if (typeof v === "string") return v.length > 60 ? v.slice(0, 60) + "…" : v;
  return "";
}

function renderBlock(b) {
  if (b.type === "text") {
    const d = el("div", "md");
    d.innerHTML = renderMarkdown(b.text || "");
    return d;
  }
  if (b.type === "thinking") {
    const body = el("div", "think-body");
    body.textContent = b.text || "";
    return foldable("💭 thinking", body, { headCls: "think-head" });
  }
  if (b.type === "toolCall") {
    const summary = toolArgSummary(b.arguments);
    const head = el("span");
    head.appendChild(el("span", "name", `⚙ ${b.name}`));
    if (summary) head.appendChild(document.createTextNode(" · " + summary));
    const pre = preNode(b.arguments ? JSON.stringify(b.arguments, null, 2) : "");
    return foldable(head, pre, { wrapCls: "toolblock" });
  }
  if (b.type === "toolResult") {
    const txt = (b.text || "").trim() || "(无输出)";
    return foldable(`↳ ${b.toolName || "result"}`, preNode(txt), { bodyCls: "result" });
  }
  return null;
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
  if (find.open && $("findInput").value.trim()) runFind($("findInput").value);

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
    state.liveBubble = el("div", "tcard assistant");
    $("messages").appendChild(state.liveBubble);
  }
  const card = state.liveBubble;
  card.innerHTML = "";
  const head = el("div", "tcard-head");
  head.append(
    el("span", "role-icon", "A"),
    el("span", "role-label", "Assistant"),
    el("span", "tcard-time", fmtTime(m.ts)),
  );
  card.appendChild(head);
  const body = el("div", "tcard-body");
  for (const b of m.blocks) {
    if (b.type === "text") {
      const d = el("div", "md-live"); // raw text while streaming; markdown on turn_end
      d.textContent = b.text || "";
      body.appendChild(d);
    } else {
      const node = renderBlock(b);
      if (node) body.appendChild(node);
    }
  }
  card.appendChild(body);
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

// ---- in-session find -------------------------------------------------------
function toggleFind(open) {
  find.open = open != null ? open : !find.open;
  $("findbar").classList.toggle("open", find.open);
  if (find.open) {
    $("findInput").focus();
    $("findInput").select();
  } else {
    clearFind();
    $("findInput").value = "";
  }
}

function clearFind() {
  for (const mk of [...$("messages").querySelectorAll("mark")]) {
    const parent = mk.parentNode;
    parent.replaceChild(document.createTextNode(mk.textContent), mk);
    parent.normalize();
  }
  find.matches = [];
  find.idx = -1;
  $("findCnt").textContent = "0/0";
}

function highlightInNode(node, lower) {
  const text = node.nodeValue;
  const lc = text.toLowerCase();
  const frag = document.createDocumentFragment();
  let i = 0, pos;
  while ((pos = lc.indexOf(lower, i)) !== -1) {
    if (pos > i) frag.appendChild(document.createTextNode(text.slice(i, pos)));
    frag.appendChild(el("mark", null, text.slice(pos, pos + lower.length)));
    i = pos + lower.length;
  }
  if (i < text.length) frag.appendChild(document.createTextNode(text.slice(i)));
  node.parentNode.replaceChild(frag, node);
}

function runFind(q) {
  clearFind();
  const lower = q.trim().toLowerCase();
  if (!lower) return;
  // reveal collapsed blocks that contain the query so matches are visible
  for (const fb of $("messages").querySelectorAll(".foldable")) {
    if (fb.textContent.toLowerCase().includes(lower)) fb.classList.add("open");
  }
  const walker = document.createTreeWalker($("messages"), NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue || !node.nodeValue.toLowerCase().includes(lower)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const targets = [];
  let n;
  while ((n = walker.nextNode())) targets.push(n);
  for (const node of targets) highlightInNode(node, lower);
  find.matches = [...$("messages").querySelectorAll("mark")];
  if (find.matches.length) setMatch(0);
  else $("findCnt").textContent = "0/0";
}

function setMatch(idx) {
  if (!find.matches.length) { $("findCnt").textContent = "0/0"; return; }
  find.matches.forEach((m) => m.classList.remove("cur"));
  find.idx = (idx + find.matches.length) % find.matches.length;
  const cur = find.matches[find.idx];
  cur.classList.add("cur");
  cur.scrollIntoView({ block: "center", behavior: "smooth" });
  $("findCnt").textContent = `${find.idx + 1}/${find.matches.length}`;
}

$("findBtn").onclick = () => toggleFind();
$("findClose").onclick = () => toggleFind(false);
$("findPrev").onclick = () => setMatch(find.idx - 1);
$("findNext").onclick = () => setMatch(find.idx + 1);
$("findInput").addEventListener("input", (e) => runFind(e.target.value));
$("findInput").addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); setMatch(find.idx + (e.shiftKey ? -1 : 1)); }
  else if (e.key === "Escape") { e.preventDefault(); toggleFind(false); }
});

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
