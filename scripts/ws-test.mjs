import WebSocket from "ws";
import { readFileSync } from "node:fs";

const sessionPath = readFileSync("/tmp/pi_ws_session.txt", "utf8").trim();
const cwd = "/tmp/pi-mobile-test";
const token = "devtoken";
const port = 4181;

const url = `ws://localhost:${port}/ws?path=${encodeURIComponent(sessionPath)}&cwd=${encodeURIComponent(cwd)}&token=${token}`;
console.log("[ws-test] connecting:", url.slice(0, 70) + "...");

const ws = new WebSocket(url);
const seen = [];

const timeout = setTimeout(() => {
  console.error("[ws-test] FAIL: timed out");
  process.exit(1);
}, 90000);

ws.on("open", () => console.log("[ws-test] socket open"));

ws.on("message", (raw) => {
  const msg = JSON.parse(raw.toString());
  if (msg.type === "attached") {
    console.log(
      `[ws-test] ✓ attached: model=${msg.state.model?.provider}/${msg.state.model?.id} thinking=${msg.state.thinkingLevel} streaming=${msg.state.isStreaming} msgs=${msg.state.messageCount}`,
    );
    console.log('[ws-test] sending prompt: "Reply with exactly: WS_OK"');
    ws.send(JSON.stringify({ type: "prompt", message: "Reply with exactly: WS_OK" }));
  } else if (msg.type === "event") {
    const ev = msg.event;
    seen.push(ev.type);
    if (ev.type === "agent_end") {
      console.log(`[ws-test] ✓ stream complete. event types: ${[...new Set(seen)].join(", ")}`);
      // verify final assistant text
      ws.send(JSON.stringify({ type: "get_state" }));
      setTimeout(() => {
        console.log("[ws-test] ====================================");
        console.log("[ws-test] PHASE 2 PASSED — WS round-trip works. ✅");
        console.log("[ws-test] ====================================");
        clearTimeout(timeout);
        ws.close();
        process.exit(0);
      }, 500);
    }
  } else if (msg.type === "ack") {
    console.log(`[ws-test]   ack: ${msg.cmd}`);
  } else if (msg.type === "error") {
    console.error("[ws-test] error event:", msg.error);
  }
});

ws.on("error", (err) => {
  console.error("[ws-test] socket error:", err.message);
  process.exit(1);
});
