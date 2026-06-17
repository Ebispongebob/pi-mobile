// workflow plugin — frontend client.
//
// Renders the multi-agent workflow stepper below the header and keeps it fresh
// while the user watches a session (the workflow itself runs in the terminal pi,
// so we poll /api/workflow rather than relying on the WS event stream).
//
// Plugin contract (see web/plugins/loader.js):
//   init(host)               one-time setup: inject style, mount UI
//   onSessionOpen(sess,data) data is the full /api/session payload (incl. data.workflow)
//   onSessionClose()         clear UI, stop polling
//   onAgentEvent(ev)         forwarded RpcClient events (turn_end/agent_end…)

const WF_STATUS_TEXT = { done: "已完成", running: "进行中", blocked: "阻塞", pending: "未开始" };

export default {
  name: "workflow",

  init(host) {
    this.host = host;
    this.wf = null; // last snapshot
    this.dom = null; // { keys, steps: Map<key,{step,dot}>, seps[] }
    this.timer = null;
    this.path = null; // session being polled

    // inject our stylesheet once
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = "/plugins/workflow/style.css";
    document.head.appendChild(link);

    // mount the bar into the core-provided slot
    this.bar = host.el("div", "wfbar");
    this.bar.id = "wfbar";
    host.slot("belowHeader").appendChild(this.bar);
  },

  onSessionOpen(sess, data) {
    this.path = sess.path;
    this.render(data?.workflow);
    this.startPolling(sess.path);
  },

  onSessionClose() {
    this.stopPolling();
    this.path = null;
    this.render(null);
  },

  onAgentEvent(ev) {
    if (ev?.type === "turn_end" || ev?.type === "agent_end") this.refresh(this.path);
  },

  // ---- internals -----------------------------------------------------------
  buildSkeleton(phases) {
    const { el } = this.host;
    this.bar.innerHTML = "";
    const steps = new Map();
    const seps = [];
    phases.forEach((p, i) => {
      if (i) {
        const sep = el("span", "wfsep");
        sep.appendChild(el("span", "fill"));
        this.bar.appendChild(sep);
        seps.push(sep);
      }
      const step = el("div", "wfstep");
      const dot = el("div", "dot");
      step.append(dot, el("span", "lbl", p.label));
      this.bar.appendChild(step);
      steps.set(p.key, { step, dot });
    });
    this.dom = { keys: phases.map((p) => p.key).join("|"), steps, seps };
  },

  phaseClass(wf, p) {
    if (wf.current === p.key) return "current";
    if (p.status === "done") return "done";
    if (p.status === "blocked") return "blocked";
    return "pending";
  },

  render(wf) {
    const prev = this.wf;
    this.wf = wf || null;
    if (!wf || !wf.active || !Array.isArray(wf.phases) || !wf.phases.length) {
      this.bar.classList.remove("show");
      this.bar.innerHTML = "";
      this.dom = null;
      return;
    }

    const keys = wf.phases.map((p) => p.key).join("|");
    if (!this.dom || this.dom.keys !== keys) this.buildSkeleton(wf.phases);

    const prevByKey = new Map((prev?.phases || []).map((p) => [p.key, p]));

    wf.phases.forEach((p, i) => {
      const node = this.dom.steps.get(p.key);
      if (!node) return;
      const cls = this.phaseClass(wf, p);
      const isCurrent = cls === "current";
      const mark = !isCurrent && p.status === "done" ? "✓" : !isCurrent && p.status === "blocked" ? "!" : String(i + 1);

      const was = prevByKey.get(p.key);
      const becameDone = cls === "done" && (!was || was.status !== "done");

      if (node.step.className !== "wfstep " + cls) node.step.className = "wfstep " + cls;
      if (node.dot.textContent !== mark) node.dot.textContent = mark;
      if (becameDone) {
        node.step.classList.add("just-done");
        setTimeout(() => node.step.classList.remove("just-done"), 520);
      }
      node.step.onclick = p.summary ? () => this.showDetail(p) : null;
      node.step.style.cursor = p.summary ? "pointer" : "";

      if (i > 0) {
        const sep = this.dom.seps[i - 1];
        const left = wf.phases[i - 1];
        sep.classList.toggle("done", left.status === "done");
        sep.classList.toggle("flow", wf.current === left.key || left.status === "running");
      }
    });

    this.bar.classList.add("show");
  },

  async refresh(path) {
    if (!path || this.host.getCurrentSession()?.path !== path) return;
    try {
      const wf = await this.host.api(`/api/workflow?path=${encodeURIComponent(path)}`);
      if (this.host.getCurrentSession()?.path === path) this.render(wf);
    } catch {
      /* transient; keep last snapshot */
    }
  },

  startPolling(path) {
    this.stopPolling();
    this.timer = setInterval(() => this.refresh(path), 3000);
  },

  stopPolling() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  },

  showDetail(p) {
    this.host.showSheet(`${p.label} · ${WF_STATUS_TEXT[p.status] || p.status}`, p.summary || "(暂无摘要)");
  },
};
