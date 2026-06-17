import WebSocket from "ws";
import { readFileSync } from "node:fs";

const sessionPath = readFileSync("/tmp/pi_ws2.txt", "utf8").trim();
const url = `ws://localhost:4185/ws?path=${encodeURIComponent(sessionPath)}&cwd=${encodeURIComponent("/tmp/pi-mobile-test2")}&token=devtoken`;
const ws = new WebSocket(url);

const pending = new Map();
let seq = 0;
function req(cmd) {
  const id = "r" + ++seq;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    ws.send(JSON.stringify({ ...cmd, id }));
  });
}

const states = [];
ws.on("message", (raw) => {
  const m = JSON.parse(raw.toString());
  if (m.type === "ack" && m.id && pending.has(m.id)) { pending.get(m.id)(m.data); pending.delete(m.id); }
  else if (m.type === "error" && m.id && pending.has(m.id)) { pending.get(m.id)(null); pending.delete(m.id); console.error("err:", m.error); }
  else if (m.type === "state") states.push(m.state);
});

ws.on("open", async () => {
  await new Promise((r) => setTimeout(r, 500)); // let attached arrive
  console.log("--- get_available_models ---");
  const models = await req({ type: "get_available_models" });
  console.log("✓ models returned:", Array.isArray(models) ? models.length : models);
  console.log("  first:", models?.[0]?.provider + "/" + models?.[0]?.id);

  console.log("--- set_thinking_level low ---");
  await req({ type: "set_thinking_level", level: "low" });
  await new Promise((r) => setTimeout(r, 300));
  console.log("✓ state pushed, thinkingLevel =", states.at(-1)?.thinkingLevel);

  console.log("--- set_model (pick a different one) ---");
  const target = models.find((m) => m.id !== states.at(-1)?.model?.id) || models[0];
  await req({ type: "set_model", provider: target.provider, modelId: target.id });
  await new Promise((r) => setTimeout(r, 300));
  console.log(`✓ state pushed, model = ${states.at(-1)?.model?.provider}/${states.at(-1)?.model?.id} (wanted ${target.id})`);

  const ok =
    Array.isArray(models) && models.length > 0 &&
    states.some((s) => s.thinkingLevel === "low") &&
    states.at(-1)?.model?.id === target.id;
  console.log(ok ? "\nMODEL/THINKING UI BACKEND: PASS ✅" : "\nFAIL ❌");
  ws.close();
  process.exit(ok ? 0 : 1);
});

ws.on("error", (e) => { console.error("socket error", e.message); process.exit(1); });
setTimeout(() => { console.error("timeout"); process.exit(1); }, 30000);
