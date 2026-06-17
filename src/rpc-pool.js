/**
 * rpc-pool.js — manages live RpcClient processes, one per active session.
 *
 * A phone opening a session attaches to (or creates) an RpcClient bound to that
 * session's .jsonl file. Multiple WebSocket viewers can share one client. The
 * pool reaps idle clients after a timeout to avoid leaking pi subprocesses.
 */

import { piCliPath } from "./sessions.js";

let RpcClientCtor;
async function getRpcClient() {
  if (!RpcClientCtor) {
    const entry = import.meta.resolve("@earendil-works/pi-coding-agent");
    ({ RpcClient: RpcClientCtor } = await import(entry));
  }
  return RpcClientCtor;
}

const IDLE_TIMEOUT_MS = Number(process.env.PI_MOBILE_IDLE_MS || 10 * 60 * 1000);

/**
 * @typedef {Object} PoolEntry
 * @property {import("@earendil-works/pi-coding-agent").RpcClient} client
 * @property {Set<Function>} listeners  fan-out targets (one per WS connection)
 * @property {Function} unsubscribe     detach from client.onEvent
 * @property {NodeJS.Timeout|null} idleTimer
 */

export class RpcPool {
  constructor() {
    /** @type {Map<string, PoolEntry>} keyed by absolute session path */
    this.entries = new Map();
  }

  /**
   * Attach a listener to a session, starting an RpcClient if needed.
   * @param {string} sessionPath absolute .jsonl path
   * @param {string} cwd working directory the session belongs to
   * @param {(event:object)=>void} onEvent
   * @returns {Promise<{detach: ()=>void, client: object}>}
   */
  async attach(sessionPath, cwd, onEvent) {
    let entry = this.entries.get(sessionPath);
    if (!entry) {
      entry = await this.#spawn(sessionPath, cwd);
      this.entries.set(sessionPath, entry);
    }
    entry.listeners.add(onEvent);
    this.#cancelReap(entry);

    return {
      client: entry.client,
      detach: () => {
        entry.listeners.delete(onEvent);
        if (entry.listeners.size === 0) this.#scheduleReap(sessionPath, entry);
      },
    };
  }

  async #spawn(sessionPath, cwd) {
    const RpcClient = await getRpcClient();
    const client = new RpcClient({
      cwd: cwd || process.cwd(),
      cliPath: piCliPath(),
      // Attach to the existing session file so history + future turns persist.
      args: ["--session", sessionPath],
    });

    /** @type {PoolEntry} */
    const entry = { client, listeners: new Set(), unsubscribe: () => {}, idleTimer: null };

    entry.unsubscribe = client.onEvent((event) => {
      for (const fn of entry.listeners) {
        try {
          fn(event);
        } catch (err) {
          console.error("[rpc-pool] listener error", err);
        }
      }
    });

    await client.start();
    console.log(`[rpc-pool] started client for ${sessionPath} (cwd=${cwd})`);
    return entry;
  }

  #scheduleReap(sessionPath, entry) {
    this.#cancelReap(entry);
    entry.idleTimer = setTimeout(async () => {
      if (entry.listeners.size > 0) return; // someone re-attached
      console.log(`[rpc-pool] reaping idle client for ${sessionPath}`);
      try {
        entry.unsubscribe();
        await entry.client.stop();
      } catch (err) {
        console.error("[rpc-pool] stop error", err);
      }
      this.entries.delete(sessionPath);
    }, IDLE_TIMEOUT_MS);
    entry.idleTimer.unref?.();
  }

  #cancelReap(entry) {
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }
  }

  async stopAll() {
    for (const [path, entry] of this.entries) {
      this.#cancelReap(entry);
      try {
        entry.unsubscribe();
        await entry.client.stop();
      } catch {
        /* ignore */
      }
      this.entries.delete(path);
    }
  }
}
