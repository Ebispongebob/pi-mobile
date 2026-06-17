# Session Transcript Cards — design

Port the **session-page look** of [kenn-io/agentsview](https://github.com/kenn-io/agentsview)
into pi-mobile's chat view, replacing the current iMessage-style bubbles with
agentsview's **transcript-card** style, plus collapsible tool/thinking blocks,
rich markdown, and an in-session find bar.

## Context

- pi-mobile renders a session as iMessage bubbles in `web/app.js` (`renderMessage`),
  styled in `web/index.html`. Messages come from `src/sessions.js`, already
  flattened to `{ role, ts, blocks[] }` where each block is one of
  `text` / `thinking` / `toolCall` / `toolResult`. Roles: `user` / `assistant` / `toolResult`.
- agentsview is a desktop Svelte transcript viewer. Its signature look:
  each message is a **card with a 4px colored left border** (blue=user,
  purple=assistant) + a header row (round role-icon, role label in accent,
  right-aligned meta + timestamp), rich markdown body, and collapsible tool blocks.
- pi-mobile lacks the data behind several agentsview features, so those are
  **out of scope**: Session Vitals / timing panel, per-message token counts,
  pins, per-message model badge, layout-mode switcher.

This is a **core frontend change** (the transcript is core, not a plugin).
Zero-build / zero-dependency / native-ESM constraints hold.

## Goals

1. Replace bubbles with agentsview-style transcript cards.
2. Collapsible **tool blocks** (toolCall) and **toolResult** cards.
3. Collapsible **thinking** blocks.
4. **Rich markdown** rendering (code fences, inline code, bold/italic, headings,
   lists, blockquote, hr, links, tables).
5. **In-session find bar**: search current session, highlight, prev/next jump.
6. Preserve streaming, abort, and the existing model/thinking pickers untouched.

## Non-goals

- No backend changes (`sessions.js` already provides role + blocks + ts).
- No timing/vitals, token counts, pins, model-per-message, layout switcher.
- No new npm dependency.

## Design

### 1. `web/md.js` (new) — safe markdown → HTML

A single default-exported `renderMarkdown(src) -> htmlString`. **Escape-first**:
HTML-escape the entire input, then apply markdown transforms on the escaped text,
so no raw user/agent HTML can be injected (the output is inserted via `innerHTML`).

Supported, in roughly this precedence:

- Fenced code blocks ` ```lang ... ``` ` → `<pre><code class="lang-…">` (content
  already escaped; not further processed). Extracted first and stashed with
  placeholders so inline rules don't touch code.
- Tables (GitHub pipe tables) → `<table>`.
- Headings `#`..`######`, horizontal rule `---`/`***`, blockquote `>`,
  unordered (`-`/`*`/`+`) and ordered (`1.`) lists (one nesting level is fine for v1).
- Inline: `` `code` ``, `**bold**`/`__bold__`, `*italic*`/`_italic_`,
  `[text](url)` → `<a target="_blank" rel="noopener noreferrer">`. Only
  `http(s):` and `mailto:` hrefs are allowed; others are dropped to plain text.
- Remaining lines grouped into `<p>`.

Pure function, no DOM, no deps. Unit-testable in isolation.

### 2. Transcript cards (rewrite `renderMessage` + CSS)

Each message → a `.tcard`:

- **Left border 4px**, color by role: user = `--user` (blue),
  assistant = `--think` (purple), toolResult = `--tool` (gray); error toolResult = `--err`.
- **Header** `.tcard-head`: round `.role-icon` (letter `U`/`A`/`S`) filled with the
  accent color · `.role-label` in accent · `.tcard-time` (right, `formatTimestamp(ts)`).
- **Body** `.tcard-body` renders blocks in order:
  - `text` → `renderMarkdown` into a `.md` container.
  - `thinking` → `.foldable` collapsed by default: summary "💭 thinking", tap toggles.
  - `toolCall` → `.toolblock` collapsed: one line `name · <arg summary> ▸`
    (arg summary = first meaningful arg, e.g. file path / command, truncated);
    expand → pretty-printed args (`JSON.stringify(args, null, 2)`) in mono.
  - `toolResult` → its own gray `.tcard` (role `toolResult`), body is a `.foldable`
    collapsed result; long results truncated with expand; `isError` → red accents.

toolResult stays an **independent card** (matches pi-mobile's data; no toolCallId
pairing/grouping in v1).

### 3. In-session find bar

- A 🔍 button added to the header opens a slim `.findbar` (own element, not the
  plugin slot) below the header.
- Input filters across rendered text/markdown bodies; matches wrapped in `<mark>`,
  current match `<mark class="cur">`. Shows `n/total` + ▲▼ to step; stepping scrolls
  the current match into view.
- A match inside a collapsed tool/thinking block auto-expands that block.
- Closing the bar clears all highlights.

### 4. Streaming

During a live turn the active assistant card appends raw token text to a
`.md`-pending node (plain text, fast). On `turn_end` (or `agent_end`) that
message re-renders through `renderMarkdown`. Tool blocks render as their events
arrive. Abort/stop behavior unchanged.

### 5. Timestamps

The per-card header timestamp supersedes the recently-added per-gap `.tsep` lines.
Keep a lightweight **date divider** only when the calendar day changes (long-session
orientation); drop the 3-minute gap separators. `TIME_GAP_MS` logic is removed;
`sameDay`/date-divider logic is retained.

## Files

- `web/md.js` — new, markdown renderer.
- `web/app.js` — rewrite `renderMessage`; card builders for each block type;
  fold/expand handlers; find-bar logic; streaming re-render; remove gap-separator code.
- `web/index.html` — CSS for `.tcard`, `.tcard-head`, `.role-icon`, `.toolblock`,
  `.foldable`, `.md` markdown styles, `.findbar`, date divider; add 🔍 header button.

## Color mapping (agentsview → pi-mobile vars)

| agentsview | pi-mobile |
|---|---|
| `--accent-blue` (user) | `--user` `#1f6feb` |
| `--accent-purple` (assistant) | `--think` `#8957e5` |
| tool/muted | `--tool` `#6e7681` |
| error | `--err` `#f85149` |
| code bg | `#0b0e14` (existing `.tool` bg) |

## Testing / verification

1. `node --check web/md.js web/app.js`.
2. Open a real session (e.g. starlink) on a fresh port; verify cards render with
   correct role colors, headers, timestamps.
3. Markdown: a message with headings/list/table/code fence/inline code/link/blockquote
   renders correctly and is XSS-safe (an agent message containing `<img onerror=…>`
   shows as text, does not execute).
4. Tool blocks + toolResult collapse/expand; error result shows red.
5. Thinking block collapses/expands.
6. Find bar: search highlights, `n/total`, ▲▼ jumps, auto-expands collapsed match,
   close clears.
7. Send a live message: streaming text appends, then re-renders as markdown on
   turn end; stop still aborts.
8. Date divider appears across a day boundary; no 3-min gap separators remain.

## Risks

- **Markdown XSS** — mitigated by escape-first and href allow-listing.
- **Streaming re-render flicker** — re-render only once on turn end, not per token.
- **Find-bar perf on huge sessions** — operate on already-rendered DOM text nodes;
  acceptable for mobile session sizes.
