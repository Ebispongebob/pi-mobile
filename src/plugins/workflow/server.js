/**
 * workflow plugin — backend.
 *
 * Surfaces multi-agent workflow progress derived from the session file. See
 * derive.js for the data source (the vstack-subagents:runtime-state record).
 *
 * Plugin contract (loaded by src/plugins/index.js):
 *   name             unique id, also the web/ client folder name
 *   routes           pathname -> async (ctx) => { status, body } | undefined
 *   decorateSession  mutate the /api/session response in place
 *
 * ctx = { req, url, isSessionPath, send } injected by the core. Auth is already
 * enforced by the core before any plugin route runs.
 */

import { deriveWorkflow } from "./derive.js";

export default {
  name: "workflow",

  routes: {
    "/api/workflow": async ({ url, isSessionPath }) => {
      const path = url.searchParams.get("path");
      if (!path) return { status: 400, body: { error: "missing ?path" } };
      if (!isSessionPath(path)) return { status: 400, body: { error: "invalid session path" } };
      return { status: 200, body: await deriveWorkflow(path) };
    },
  },

  async decorateSession(session, sessionPath) {
    session.workflow = await deriveWorkflow(sessionPath);
  },
};
