// md.js — minimal, dependency-free, escape-first Markdown → HTML.
// Safe to inject via innerHTML: the entire input is HTML-escaped first, then a
// small set of block/inline rules re-introduce a controlled subset of tags.

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ESC[c]);
}

function safeHref(url) {
  const u = url.trim();
  if (/^https?:\/\//i.test(u) || /^mailto:/i.test(u)) return u;
  return null;
}

// Inline rules. Input is already HTML-escaped, so no raw tags are present.
function inline(text) {
  // protect inline code first so emphasis rules don't touch it
  const codes = [];
  text = text.replace(/`([^`]+)`/g, (_m, c) => {
    codes.push(c);
    return ` ${codes.length - 1} `;
  });
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label, url) => {
    const href = safeHref(url);
    return href
      ? `<a href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`
      : label;
  });
  text = text.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/__([^_]+)__/g, "<strong>$1</strong>");
  text = text.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
  text = text.replace(/(^|[^_\w])_([^_\n]+)_/g, "$1<em>$2</em>");
  text = text.replace(/ (\d+) /g, (_m, i) => `<code>${codes[+i]}</code>`);
  return text;
}

export function renderMarkdown(src) {
  const escaped = escapeHtml(String(src).replace(/\r\n?/g, "\n"));

  // 1) pull fenced code blocks out so inline rules never see them
  const fences = [];
  const text = escaped.replace(/```([^\n`]*)\n([\s\S]*?)```/g, (_m, lang, code) => {
    const l = lang.trim().replace(/[^a-zA-Z0-9_-]/g, "");
    const cls = l ? ` class="lang-${l}"` : "";
    fences.push(`<pre><code${cls}>${code.replace(/\n+$/, "")}</code></pre>`);
    return `${fences.length - 1}`;
  });

  const lines = text.split("\n");
  const html = [];
  let para = [];
  let list = null; // { type: "ul"|"ol", items: [] }

  const flushPara = () => {
    if (para.length) {
      html.push(`<p>${inline(para.join(" "))}</p>`);
      para = [];
    }
  };
  const flushList = () => {
    if (list) {
      const items = list.items.map((it) => `<li>${inline(it)}</li>`).join("");
      html.push(`<${list.type}>${items}</${list.type}>`);
      list = null;
    }
  };
  const flushAll = () => { flushPara(); flushList(); };

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];

    const fence = line.match(/^(\d+)$/);
    if (fence) { flushAll(); html.push(fences[+fence[1]]); continue; }

    if (/^\s*$/.test(line)) { flushAll(); continue; }

    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) { flushAll(); const n = h[1].length; html.push(`<h${n}>${inline(h[2])}</h${n}>`); continue; }

    if (/^(\s*[-*_]\s*){3,}$/.test(line)) { flushAll(); html.push("<hr>"); continue; }

    // blockquote — ">" was escaped to "&gt;"
    const bq = line.match(/^\s*&gt;\s?(.*)$/);
    if (bq) { flushAll(); html.push(`<blockquote>${inline(bq[1])}</blockquote>`); continue; }

    // pipe table: header row + separator row of dashes
    if (
      line.includes("|") &&
      idx + 1 < lines.length &&
      lines[idx + 1].includes("-") &&
      /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[idx + 1])
    ) {
      flushAll();
      const parseRow = (r) =>
        r.replace(/^\s*\|/, "").replace(/\|\s*$/, "").split("|").map((c) => c.trim());
      const headers = parseRow(line);
      idx++; // consume separator
      const rows = [];
      while (idx + 1 < lines.length && lines[idx + 1].includes("|")) {
        idx++;
        rows.push(parseRow(lines[idx]));
      }
      const thead = `<thead><tr>${headers.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead>`;
      const tbody = `<tbody>${rows
        .map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`)
        .join("")}</tbody>`;
      html.push(`<table>${thead}${tbody}</table>`);
      continue;
    }

    const ul = line.match(/^\s*[-*+]\s+(.*)$/);
    if (ul) {
      flushPara();
      if (!list || list.type !== "ul") { flushList(); list = { type: "ul", items: [] }; }
      list.items.push(ul[1]);
      continue;
    }
    const ol = line.match(/^\s*\d+\.\s+(.*)$/);
    if (ol) {
      flushPara();
      if (!list || list.type !== "ol") { flushList(); list = { type: "ol", items: [] }; }
      list.items.push(ol[1]);
      continue;
    }

    flushList();
    para.push(line.trim());
  }
  flushAll();
  return html.join("\n");
}
