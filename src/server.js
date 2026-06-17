/**
 * server.js — pi-mobile backend entry.
 *
 * Phase 1: read-only REST API over the pi session store.
 *   GET /api/health
 *   GET /api/projects                  -> projects + their sessions
 *   GET /api/session?path=<abs path>   -> one session's full history
 *   GET /                              -> static web UI (added in phase 3)
 *
 * Auth: a token is required on every /api request (header `x-pi-token` or
 * `?token=`). The token is read from PI_MOBILE_TOKEN or generated on boot and
 * printed. This is defence-in-depth on top of Tailscale.
 */

import http from "node:http";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, extname } from "node:path";
import { homedir, networkInterfaces } from "node:os";
import { listProjects, loadSession } from "./sessions.js";
import { loadPlugins, dispatchPluginRoute, decorateSession, pluginManifest } from "./plugins/index.js";
import { RpcPool } from "./rpc-pool.js";
import { attachWebSocket } from "./ws-bridge.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const WEB_DIR = join(__dirname, "..", "web");

const PORT = Number(process.env.PI_MOBILE_PORT || 4180);
const HOST = process.env.PI_MOBILE_HOST || "0.0.0.0";

/**
 * Resolve a stable token: env override > persisted file > freshly generated
 * (and then persisted). A stable token means the same QR/URL keeps working
 * across restarts — required for the launchd auto-start workflow.
 */
function resolveToken() {
  if (process.env.PI_MOBILE_TOKEN) return process.env.PI_MOBILE_TOKEN;
  const dir = join(homedir(), ".pi-mobile");
  const file = join(dir, "token");
  if (existsSync(file)) {
    const t = readFileSync(file, "utf8").trim();
    if (t) return t;
  }
  const token = randomBytes(12).toString("hex");
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, token, { mode: 0o600 });
  return token;
}

const TOKEN = resolveToken();

// Plugins are loaded once at boot; the set is fixed for the process lifetime.
const PLUGINS = await loadPlugins();

/** First non-internal IPv4 — used to print a phone-reachable URL. */
function lanIp() {
  for (const addrs of Object.values(networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family === "IPv4" && !a.internal) return a.address;
    }
  }
  return "localhost";
}

function send(res, status, body, headers = {}) {
  const data = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, {
    "content-type": Buffer.isBuffer(body) ? headers["content-type"] : "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "x-pi-token, content-type",
    ...headers,
  });
  res.end(data);
}

function getToken(req, url) {
  return req.headers["x-pi-token"] || url.searchParams.get("token") || "";
}

/** Only allow reading inside the pi sessions tree. */
function isSessionPath(p) {
  return !!p && p.includes("/.pi/agent/sessions/") && p.endsWith(".jsonl");
}

async function handleApi(req, res, url) {
  if (getToken(req, url) !== TOKEN) {
    return send(res, 401, { error: "unauthorized" });
  }

  const path = url.pathname;
  try {
    if (path === "/api/health") {
      return send(res, 200, { ok: true, version: "0.1.0" });
    }
    if (path === "/api/projects") {
      return send(res, 200, await listProjects());
    }
    if (path === "/api/session") {
      const sessionPath = url.searchParams.get("path");
      if (!sessionPath) return send(res, 400, { error: "missing ?path" });
      if (!isSessionPath(sessionPath)) return send(res, 400, { error: "invalid session path" });
      const session = await loadSession(sessionPath);
      // Let plugins enrich the response (e.g. workflow attaches session.workflow).
      await decorateSession(PLUGINS, session, sessionPath);
      return send(res, 200, session);
    }
    if (path === "/api/plugins") {
      return send(res, 200, pluginManifest(PLUGINS));
    }
    // Fall through to plugin-registered routes.
    const handled = await dispatchPluginRoute(PLUGINS, path, { req, url, isSessionPath, send });
    if (handled) return send(res, handled.status, handled.body);
    return send(res, 404, { error: "not found" });
  } catch (err) {
    console.error("[api error]", path, err);
    return send(res, 500, { error: String(err?.message || err) });
  }
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
};

async function handleStatic(res, url) {
  // Serve the web UI (phase 3). Until web/ exists, this 404s harmlessly.
  let rel = url.pathname === "/" ? "/index.html" : url.pathname;
  rel = rel.replace(/\.\./g, ""); // basic traversal guard
  const file = join(WEB_DIR, rel);
  try {
    const buf = await readFile(file);
    return send(res, 200, buf, { "content-type": MIME[extname(file)] || "application/octet-stream" });
  } catch {
    return send(res, 404, "not found", { "content-type": "text/plain" });
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (req.method === "OPTIONS") return send(res, 204, "");
  if (url.pathname.startsWith("/api/")) return handleApi(req, res, url);
  return handleStatic(res, url);
});

// Live agent driving over WebSocket.
const pool = new RpcPool();
attachWebSocket(server, pool, TOKEN);

async function shutdown() {
  console.log("\n[server] shutting down, stopping RPC clients...");
  await pool.stopAll();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

server.listen(PORT, HOST, () => {
  const ip = lanIp();
  const url = `http://${ip}:${PORT}/?token=${TOKEN}`;
  console.log(`\n┌─ pi-mobile listening on http://${HOST}:${PORT}`);
  console.log(`│  token:  ${TOKEN}`);
  console.log(`│  phone:  ${url}`);
  console.log(`│  local:  http://localhost:${PORT}/?token=${TOKEN}`);
  console.log(`│  plugins:${PLUGINS.length ? " " + PLUGINS.map((p) => p.name).join(", ") : " (none)"}`);
  console.log(`└─ QR:     open this to get a scannable code:`);
  console.log(`          https://api.qrserver.com/v1/create-qr-code/?size=240x240&data=${encodeURIComponent(url)}\n`);
});
