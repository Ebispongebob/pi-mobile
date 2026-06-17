/**
 * ws-bridge.js — WebSocket bridge between phone and a session's RpcClient.
 *
 * Protocol (JSON per message):
 *   client -> server:
 *     { type: "prompt",  message }        send a new prompt
 *     { type: "steer",   message }        interrupt mid-run with a steer
 *     { type: "follow_up", message }      queue a follow-up
 *     { type: "abort" }                   stop current run
 *     { type: "set_model", provider, modelId }
 *     { type: "set_thinking_level", level }
 *     { type: "get_state" }
 *   server -> client:
 *     { type: "attached", state }         once on connect
 *     { type: "event", event }            forwarded RpcClient stream event
 *     { type: "ack", cmd }                command accepted
 *     { type: "error", error }
 *
 * Connect URL: /ws?path=<abs session path>&cwd=<cwd>&token=<token>
 */

import { WebSocketServer } from "ws";

export function attachWebSocket(server, pool, token) {
  const wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname !== "/ws") return socket.destroy();
    if (url.searchParams.get("token") !== token) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      return socket.destroy();
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req, url));
  });

  wss.on("connection", async (ws, _req, url) => {
    const sessionPath = url.searchParams.get("path");
    const cwd = url.searchParams.get("cwd") || "";
    if (!sessionPath) {
      ws.send(JSON.stringify({ type: "error", error: "missing ?path" }));
      return ws.close();
    }

    const sendJson = (obj) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj));
    };

    let handle;
    try {
      handle = await pool.attach(sessionPath, cwd, (event) => sendJson({ type: "event", event }));
    } catch (err) {
      sendJson({ type: "error", error: `attach failed: ${err?.message || err}` });
      return ws.close();
    }

    const { client } = handle;

    // Send initial state so the phone can render model/thinking/streaming status.
    try {
      sendJson({ type: "attached", state: await client.getState() });
    } catch (err) {
      sendJson({ type: "error", error: `get_state failed: ${err?.message || err}` });
    }

    ws.on("message", async (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return sendJson({ type: "error", error: "invalid JSON" });
      }
      try {
        const data = await dispatch(client, msg);
        sendJson({ type: "ack", cmd: msg.type, id: msg.id, data });
        // After a state-changing command, push fresh state so the UI updates.
        if (msg.type === "set_model" || msg.type === "set_thinking_level") {
          sendJson({ type: "state", state: await client.getState() });
        }
      } catch (err) {
        sendJson({ type: "error", error: `${msg.type} failed: ${err?.message || err}`, id: msg.id });
      }
    });

    ws.on("close", () => handle.detach());
    ws.on("error", () => handle.detach());
  });

  return wss;
}

async function dispatch(client, msg) {
  switch (msg.type) {
    case "prompt":
      return client.prompt(msg.message);
    case "steer":
      return client.steer(msg.message);
    case "follow_up":
      return client.followUp(msg.message);
    case "abort":
      return client.abort();
    case "set_model":
      return client.setModel(msg.provider, msg.modelId);
    case "set_thinking_level":
      return client.setThinkingLevel(msg.level);
    case "get_state":
      return client.getState();
    case "get_available_models":
      return client.getAvailableModels();
    default:
      throw new Error(`unknown command: ${msg.type}`);
  }
}
