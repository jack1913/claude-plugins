import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PLUGIN_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const SKILL_DIR = path.join(PLUGIN_DIR, "skills", "puppet-master");
const TEMPLATE = path.join(SKILL_DIR, "templates", "report", "report.html");
const read = (p) => fs.readFileSync(p, "utf8");

// T47, the user, 11-27: "all reports shouldnt be wide restricted ... on single content report cant get wider than half of
// free screen", "you need to work in future on reports structure, it now shows column with single line and free space
// and others are stacked".
test("the report template ships one page: a skeleton with its own stylesheet, neutral wording", () => {
  assert.ok(fs.existsSync(TEMPLATE), "templates/report/report.html is missing");
  const html = read(TEMPLATE);
  for (const bad of [/D:[\\/]/, /H:[\\/]/, /Krzysiek/i, /INEWI-/, /inewi/i, /brainiac/i, /carcare/i, /\bEPIC-\d/]) {
    assert.ok(!bad.test(html), `report.html matches ${bad}`);
  }
  assert.ok(!/https?:\/\/(?!localhost)[\w.-]+\.\w+\//.test(html), "no external fonts, scripts or CDNs");
  assert.ok(!/<script/i.test(html), "a report page needs no script");
});

test("the report page has no max-width: prose gets the width, paths sit on their own small line, one card per finding", () => {
  const html = read(TEMPLATE);
  const css = html.match(/<style>([\s\S]*?)<\/style>/)[1].replace(/\/\*[\s\S]*?\*\//g, "");
  assert.ok(!/max-width/.test(css), "no max-width anywhere in the stylesheet (a media query's min-width is fine)");
  for (const needle of [".card", ".path", ".verdict", "overflow-wrap:anywhere", "prefers-color-scheme: dark", ":root[data-theme=\"dark\"]"]) {
    assert.ok(css.includes(needle), `the stylesheet lacks ${needle}`);
  }
  // the skeleton: a verdict first, then cards; every card keeps its path on its own line, under the heading
  assert.match(html, /<section class="verdict[ "][\s\S]*<article class="card"/, "the verdict comes first, then the cards");
  assert.match(html, /<article class="card">\s*<h3>[\s\S]*?<\/h3>\s*<p class="path">[^<]*<\/p>\s*<p>/, "heading, then the path line, then the prose");
  assert.ok((html.match(/<article class="card"/g) || []).length >= 2, "the skeleton shows more than one card");
  assert.ok(!/<table/i.test(html), "a finding is a card, not a many-column table row");
  // cards stack in one column, so they fit a narrow side panel and use a wide one
  assert.match(css, /\.cards\s*\{[^}]*display:\s*grid[^}]*grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(min\(100%,\s*\d+(px|rem|em)\),\s*1fr\)\)/, "cards flow in as many columns as fit, one in a narrow panel");
  assert.match(html, /<meta name="viewport"/);
});

test("the brief text points workers at the report template instead of their own styles", () => {
  const briefs = read(path.join(SKILL_DIR, "references", "briefs.md"));
  const worker = read(path.join(SKILL_DIR, "worker-brief.md"));
  assert.ok(briefs.includes("templates/report/report.html"), "references/briefs.md does not name the report template");
  assert.ok(worker.includes("{{report_template}}"), "worker-brief.md has no report template line");
  assert.match(briefs.replace(/\s+/g, " "), /starts? from `skills\/puppet-master\/templates\/report\/report\.html`[^.]*not from (its|their) own styles/);
  assert.match(worker.replace(/\s+/g, " "), /HTML report[^.]*\{\{report_template\}\}/);
  // its own placeholder, not the reference images' (the master, T47: "{{references}} holds the user's reference images")
  assert.ok(!/report template[^.]*\{\{references\}\}/.test(worker.replace(/\s+/g, " ")), "the template path is not in {{references}}");
  assert.match(briefs.replace(/\s+/g, " "), /`\{\{report_template\}\}`: the full path of `skills\/puppet-master\/templates\/report\/report\.html`/);
  assert.ok(read(path.join(PLUGIN_DIR, "docs", "internals", "puppet-master.md")).includes("`{{report_template}}`"), "the internals doc lists the placeholder");
});
