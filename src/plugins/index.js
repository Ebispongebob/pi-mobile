/**
 * plugins/index.js — backend plugin loader.
 *
 * Plugins are self-contained folders under src/plugins/<name>/ exporting a
 * default object { name, routes?, decorateSession? } from server.js. Enable them
 * with PI_MOBILE_PLUGINS (comma-separated). Unset defaults to "workflow"; set it
 * to an empty string to disable everything.
 *
 * The matching frontend module lives at web/plugins/<name>/client.js and is
 * advertised to the client via GET /api/plugins.
 */

import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));

const DEFAULT_PLUGINS = "workflow";

/** Parse the enabled-plugin list from env (or an explicit override). */
export function enabledPluginNames(env = process.env) {
  const raw = env.PI_MOBILE_PLUGINS ?? DEFAULT_PLUGINS;
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Load each enabled plugin's backend module. A plugin that fails to import is
 * skipped with a warning so one bad plugin can't take the server down.
 * @returns {Promise<Array<{name, routes, decorateSession}>>}
 */
export async function loadPlugins(env = process.env) {
  const names = enabledPluginNames(env);
  const plugins = [];
  for (const name of names) {
    try {
      const mod = await import(pathToFileURL(join(__dirname, name, "server.js")).href);
      const plugin = mod.default;
      if (!plugin || plugin.name !== name) {
        console.warn(`[plugins] "${name}" has no/mismatched default export, skipping`);
        continue;
      }
      plugins.push(plugin);
    } catch (err) {
      console.warn(`[plugins] failed to load "${name}": ${err?.message || err}`);
    }
  }
  return plugins;
}

/** Try plugin routes for a request; returns { status, body } or null if unhandled. */
export async function dispatchPluginRoute(plugins, pathname, ctx) {
  for (const p of plugins) {
    const handler = p.routes?.[pathname];
    if (handler) return handler(ctx);
  }
  return null;
}

/** Let every plugin decorate the /api/session response in place. */
export async function decorateSession(plugins, session, sessionPath) {
  for (const p of plugins) {
    if (typeof p.decorateSession === "function") {
      try {
        await p.decorateSession(session, sessionPath);
      } catch (err) {
        console.warn(`[plugins] ${p.name}.decorateSession failed: ${err?.message || err}`);
      }
    }
  }
}

/** Manifest sent to the client so it can dynamically import each client module. */
export function pluginManifest(plugins) {
  return {
    plugins: plugins.map((p) => ({ name: p.name, client: `/plugins/${p.name}/client.js` })),
  };
}
