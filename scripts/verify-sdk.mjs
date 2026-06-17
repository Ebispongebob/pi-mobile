/**
 * Phase 0 — pi SDK connectivity verification.
 *
 * Goal: prove BEFORE writing any UI that we can:
 *   1. import the pi SDK
 *   2. list existing sessions via SessionManager.listAll()
 *   3. spawn an RpcClient, send a prompt, receive the full event stream
 *
 * Run: node scripts/verify-sdk.mjs
 *
 * We import directly from the GLOBAL pi install so this works even before
 * `npm install` succeeds — it isolates "does the SDK work" from "does the
 * dependency resolve". Once npm install works we can switch to a bare
 * `from "@earendil-works/pi-coding-agent"`.
 */

import { createRequire } from "node:module";

// Resolve the globally-installed pi package's entry point.
const require = createRequire(import.meta.url);
const PI_PKG = "/opt/homebrew/lib/node_modules/@earendil-works/pi-coding-agent";
const PI_ENTRY = require.resolve(PI_PKG); // -> dist/index.js per package "exports"

console.log(`[verify] importing pi SDK from: ${PI_ENTRY}`);
const sdk = await import(PI_ENTRY);

const { RpcClient, SessionManager } = sdk;

function assert(cond, msg) {
  if (!cond) {
    console.error(`[verify] FAIL: ${msg}`);
    process.exit(1);
  }
}

assert(typeof RpcClient === "function", "RpcClient export missing");
assert(typeof SessionManager === "function", "SessionManager export missing");
console.log("[verify] ✓ RpcClient and SessionManager are exported");

// ---------------------------------------------------------------------------
// 1) List existing sessions
// ---------------------------------------------------------------------------
console.log("\n[verify] === SessionManager.listAll() ===");
const sessions = await SessionManager.listAll((loaded, total) => {
  if (total && loaded % 25 === 0) {
    process.stdout.write(`\r[verify]   loading ${loaded}/${total}...`);
  }
});
console.log(`\r[verify] ✓ found ${sessions.length} sessions total`);

// Group by cwd (project) to preview the structure pi-mobile will show.
const byProject = new Map();
for (const s of sessions) {
  const key = s.cwd || "(no cwd)";
  if (!byProject.has(key)) byProject.set(key, []);
  byProject.get(key).push(s);
}
console.log(`[verify] ✓ across ${byProject.size} projects`);

// Show the 5 most-recently-modified sessions as a sanity check.
const recent = [...sessions]
  .sort((a, b) => new Date(b.modified) - new Date(a.modified))
  .slice(0, 5);
console.log("[verify] 5 most recent sessions:");
for (const s of recent) {
  const first = (s.firstMessage || "").replace(/\s+/g, " ").slice(0, 50);
  console.log(
    `[verify]   - ${s.modified instanceof Date ? s.modified.toISOString() : s.modified} | ${s.messageCount} msgs | ${s.cwd?.split("/").slice(-2).join("/") || "?"} | "${first}"`,
  );
}

// ---------------------------------------------------------------------------
// 2) Spawn RpcClient, send a prompt, collect the event stream
// ---------------------------------------------------------------------------
console.log("\n[verify] === RpcClient prompt round-trip ===");
const client = new RpcClient({
  cwd: process.cwd(),
  // RpcClient defaults cliPath to relative "dist/cli.js"; point it at the
  // global pi install's entry instead.
  cliPath: `${PI_PKG}/dist/cli.js`,
  // ephemeral + no tools keeps this fast and side-effect free
  args: ["--no-session", "--no-tools"],
});

const eventTypes = [];
client.onEvent((ev) => {
  eventTypes.push(ev.type);
  if (ev.type === "error") {
    console.error("[verify]   stream error event:", JSON.stringify(ev).slice(0, 300));
  }
});

console.log("[verify] starting RPC agent process...");
await client.start();
console.log("[verify] ✓ process started");

console.log('[verify] sending prompt: "Reply with exactly: PI_MOBILE_OK"');
const t0 = Date.now();
const events = await client.promptAndWait("Reply with exactly: PI_MOBILE_OK", undefined, 60000);
const dt = Date.now() - t0;

console.log(`[verify] ✓ promptAndWait returned after ${dt}ms with ${events.length} events`);
console.log(`[verify]   event types seen: ${[...new Set(eventTypes)].join(", ")}`);

const lastText = await client.getLastAssistantText();
console.log(`[verify] ✓ last assistant text: ${JSON.stringify(lastText)}`);

const state = await client.getState();
console.log(
  `[verify] ✓ get_state: model=${state.model?.provider}/${state.model?.id} thinking=${state.thinkingLevel} msgs=${state.messageCount}`,
);

await client.stop();
console.log("[verify] ✓ process stopped cleanly");

console.log("\n[verify] ====================================");
console.log("[verify] PHASE 0 PASSED — SDK is usable. ✅");
console.log("[verify] ====================================");
