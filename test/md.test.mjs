import { test } from "node:test";
import assert from "node:assert/strict";
import { renderMarkdown, escapeHtml } from "../web/md.js";

test("escapeHtml escapes the dangerous five", () => {
  assert.equal(escapeHtml(`<a&b">'`), "&lt;a&amp;b&quot;&gt;&#39;");
});

test("XSS: raw html is escaped, not executed", () => {
  const out = renderMarkdown(`<img src=x onerror=alert(1)>`);
  assert.ok(!out.includes("<img"));
  assert.ok(out.includes("&lt;img"));
});

test("bold / italic / inline code", () => {
  assert.ok(renderMarkdown("**b**").includes("<strong>b</strong>"));
  assert.ok(renderMarkdown("a *i* b").includes("<em>i</em>"));
  assert.ok(renderMarkdown("`c`").includes("<code>c</code>"));
});

test("inline markup inside code fence is left literal", () => {
  const out = renderMarkdown("```\n**not bold**\n```");
  assert.ok(out.includes("<pre><code>"));
  assert.ok(out.includes("**not bold**"));
  assert.ok(!out.includes("<strong>"));
});

test("heading and hr", () => {
  assert.ok(renderMarkdown("## Title").includes("<h2>Title</h2>"));
  assert.ok(renderMarkdown("---").includes("<hr>"));
});

test("unordered and ordered lists", () => {
  assert.ok(renderMarkdown("- a\n- b").includes("<ul><li>a</li><li>b</li></ul>"));
  assert.ok(renderMarkdown("1. a\n2. b").includes("<ol><li>a</li><li>b</li></ol>"));
});

test("blockquote", () => {
  assert.ok(renderMarkdown("> quoted").includes("<blockquote>quoted</blockquote>"));
});

test("pipe table", () => {
  const out = renderMarkdown("| a | b |\n| - | - |\n| 1 | 2 |");
  assert.ok(out.includes("<table>"));
  assert.ok(out.includes("<th>a</th>"));
  assert.ok(out.includes("<td>1</td>"));
});

test("safe links kept, unsafe dropped to text", () => {
  assert.ok(renderMarkdown("[x](https://e.com)").includes('href="https://e.com"'));
  assert.ok(renderMarkdown("[x](https://e.com)").includes('target="_blank"'));
  const bad = renderMarkdown("[x](javascript:alert(1))");
  assert.ok(!bad.includes("<a "));
  assert.ok(bad.includes("x"));
});
