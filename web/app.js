// app.js — pi-mobile frontend (zero-build, native ESM).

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
};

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
function clearMessages() {
  $("messages").innerHTML = "";
}

function renderMessage(m) {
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

  $("metaBar").style.display = "flex";
  $("modelPill").textContent = data.model ? `${data.model.provider}/${data.model.modelId}` : "model?";
  $("thinkPill").textContent = `🧠 ${data.thinkingLevel}`;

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
    setStreaming(!!msg.state.isStreaming);
  } else if (msg.type === "event") {
    handleAgentEvent(msg.event);
  } else if (msg.type === "error") {
    setStatus("err: " + msg.error.slice(0, 30));
  }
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
  return { role: m.role || "assistant", blocks };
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
  renderMessage({ role: "user", blocks: [{ type: "text", text }] });
  scrollToBottom();
  state.ws.send(JSON.stringify({ type: "prompt", message: text }));
  input.value = "";
  input.style.height = "auto";
  setStreaming(true);
}

$("sendBtn").onclick = send;
$("menuBtn").onclick = () => toggleDrawer(true);
$("scrim").onclick = () => toggleDrawer(false);

// ---- boot ------------------------------------------------------------------
if (!token) {
  setStatus("缺少 token");
  $("sessionList").appendChild(el("div", "proj", "URL 需要 ?token=…"));
} else {
  loadProjects();
  toggleDrawer(true);
}
