// plugins/loader.js — frontend plugin loader.
//
// Fetches the manifest from /api/plugins, dynamically imports each client
// module, and calls init(host). firePlugins() then broadcasts lifecycle hooks
// from the core. Every plugin call is wrapped so one bad plugin can't break the
// core UI.

const loaded = []; // { name, mod }

export async function loadPlugins(host) {
  let manifest;
  try {
    manifest = await host.api("/api/plugins");
  } catch {
    return; // no plugins / server too old — core works fine without them
  }
  for (const { name, client } of manifest.plugins || []) {
    try {
      const mod = (await import(client)).default;
      if (!mod) continue;
      mod.init?.(host);
      loaded.push({ name, mod });
    } catch (err) {
      console.warn(`[plugins] failed to load "${name}":`, err);
    }
  }
}

export function firePlugins(hook, ...args) {
  for (const { name, mod } of loaded) {
    const fn = mod[hook];
    if (typeof fn !== "function") continue;
    try {
      fn.call(mod, ...args);
    } catch (err) {
      console.warn(`[plugins] ${name}.${hook} failed:`, err);
    }
  }
}
