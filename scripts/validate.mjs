#!/usr/bin/env node
/**
 * Guardrail check run before anything is committed or published. Fails the job if:
 *  - data/harvest.json is not a non-empty array
 *  - any live row lacks a name, an official source link (official federal .gov page, a news article recorded as linked by an official government agency X post (Krennic 2026-12-29), or a
 *    https://x.com/<handle>/status/<id> post by an OFFICIAL_X_HANDLES agency account or a trusted reporter
 *    in TRUSTED_REPORTER_X_HANDLES, Krennic decision 2026-10-09), or a date
 *  - any live row has a status other than "approved" / "pending"
 *  - any row (feed or review) still names a victim (scripts/victims.mjs; dedupe.mjs scrubs them)
 *  - any row has photoHold and a photo, or a release photo has no visual check ("reviewed") on record
 *  - any row carries a photo that is not allowed: a photo is allowed only on an approved,
 *    unheld, official row whose release produced exactly one row, with a single-person photo
 *    check on record, served from this repo's Pages site, and the file exists (<= 300 KB)
 *  - any row in the previous committed feed is missing now (the feed never shrinks silently)
 *  - any row (feed or review) has an empty id, or an id another row (in either file) also uses
 */
import { readFileSync, existsSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { isLiveSourceRow, nameKey } from "./rules.mjs";
import { photoProblem, releaseCounts } from "./photo-rules.mjs";
import { victimNamesIn } from "./victims.mjs";
import { idProblems } from "./ids.mjs";
import { TAGS, tagsFor, siblingsIndex } from "./tags.mjs";
import { orderProblems } from "./removal-order.mjs";

const FILE = process.argv[2] || "data/harvest.json";
const rows = JSON.parse(readFileSync(FILE, "utf8"));
const problems = [];
const review = existsSync("data/review.json") ? JSON.parse(readFileSync("data/review.json", "utf8")) : [];
const checks = existsSync("data/photo-checks.json") ? JSON.parse(readFileSync("data/photo-checks.json", "utf8")) : {};
const counts = releaseCounts([...(Array.isArray(rows) ? rows : []), ...review]);
const fileBytes = (f) => (existsSync(`data/photos/${f}`) ? statSync(`data/photos/${f}`).size : null);
for (const r of review) if (r && r.photo) problems.push(`review row (${r.name}): photo must be empty (X / news rows never get photos)`);
for (const r of [...(Array.isArray(rows) ? rows : []), ...review]) {
  const v = r && typeof r === "object" ? victimNamesIn(r) : [];
  if (v.length) problems.push(`row (${r.name}): names a victim (${v.join(", ")}); run scripts/dedupe.mjs to replace it with a neutral description`);
}
if (!Array.isArray(rows) || rows.length === 0) problems.push("feed is empty or not an array");
// Every row needs its own id (approve.mjs, photos and highlights look rows up by id).
problems.push(...idProblems({ [FILE]: Array.isArray(rows) ? rows : [], "data/review.json": review }));
// Tags (scripts/tags.mjs): every row (feed and review) carries `tags`, only known values, equal to tagsFor().
{
  const all = [...(Array.isArray(rows) ? rows : []), ...review].filter((r) => r && typeof r === "object");
  const others = siblingsIndex(all);
  for (const r of all) {
    if (!Array.isArray(r.tags)) { problems.push(`row (${r.name}): no tags array; run node scripts/tags.mjs`); continue; }
    const bad = r.tags.filter((t) => !TAGS.includes(t));
    if (bad.length) problems.push(`row (${r.name}): unknown tag(s) ${bad.join(", ")}`);
    const want = tagsFor(r, others(r));
    if (JSON.stringify(r.tags) !== JSON.stringify(want)) problems.push(`row (${r.name}): tags ${JSON.stringify(r.tags)} != ${JSON.stringify(want)}; run node scripts/tags.mjs`);
  }
}
// Prior-count fields (scripts/prior-arrests.mjs): present on every live row, each null or a whole number >= 1.
for (const r of Array.isArray(rows) ? rows : []) {
  if (!r || typeof r !== "object") continue;
  for (const k of ["priorArrests", "priorReleases", "priorConvictions", "priorRemovals"]) {
    if (!(k in r)) { problems.push(`row (${r.name}): no ${k}; run node scripts/prior-arrests.mjs`); continue; }
    if (r[k] !== null && !(Number.isInteger(r[k]) && r[k] >= 1)) problems.push(`row (${r.name}): ${k} must be null or a whole number >= 1`);
  }
  if (r.priorArrests == null && (r.priorArrestsQuote || r.priorArrestsPlus)) problems.push(`row (${r.name}): priorArrests is null but a quote / plus flag is set`);
  if (r.priorArrests != null && !String(r.priorArrestsQuote || "").trim()) problems.push(`row (${r.name}): priorArrests has no quoted phrase`);
  // Optional provenance (2026-11-27): priorSources.<field> = { quote, url, kind: "official" | "news" } for counts filled from a
  // page other than the row's own excerpt. Each entry needs an exact quote, an https URL and a filled field.
  if (r.priorSources != null) {
    if (typeof r.priorSources !== "object" || Array.isArray(r.priorSources)) problems.push(`row (${r.name}): priorSources must be an object`);
    else for (const [k, v] of Object.entries(r.priorSources)) {
      if (!["priorArrests", "priorReleases", "priorRemovals"].includes(k)) problems.push(`row (${r.name}): priorSources.${k} is not a prior-count field`);
      else if (r[k] == null) problems.push(`row (${r.name}): priorSources.${k} is set but ${k} is null`);
      if (!v || !String(v.quote || "").trim() || !/^https:\/\//.test(String(v.url || "")) || !["official", "news"].includes(v.kind)) problems.push(`row (${r.name}): priorSources.${k} needs quote, https url and kind official|news`);
    }
  }
}
// Removal-order date (scripts/removal-order.mjs, Krennic 2026-11-26 t81u): optional; checked only when present.
for (const r of Array.isArray(rows) ? rows : []) if (r && typeof r === "object") problems.push(...orderProblems(r));
for (const [i, r] of (Array.isArray(rows) ? rows : []).entries()) {
  const tag = `row ${i} (${r?.name ?? "?"})`;
  if (!r || typeof r !== "object") { problems.push(`${tag}: not an object`); continue; }
  if (typeof r.name !== "string" || !r.name.trim()) problems.push(`${tag}: no name`);
  if (!isLiveSourceRow(r)) problems.push(`${tag}: no live source link (.gov page, official agency X post, or trusted reporter post)`);
  if (typeof r.when !== "string" || !r.when.trim()) problems.push(`${tag}: no date`);
  const pp = photoProblem(r, { counts, checks, fileBytes });
  if (pp) problems.push(`${tag}: ${pp}`);
  if (r.status === "approved" && r.holdReason) problems.push(`${tag}: approved but has holdReason (${r.holdReason}); approve it by id only after review, and clear holdReason`);
  if (r.status !== "approved" && r.status !== "pending") problems.push(`${tag}: status must be "approved" or "pending"`);
}
let prior = [];
try {
  prior = JSON.parse(execFileSync("git", ["show", `HEAD:${FILE}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
} catch {
  prior = [];
}
if (Array.isArray(prior) && Array.isArray(rows)) {
  // A row is kept when its name OR its id is still in the feed (a name correction keeps the id).
  const now = new Set(rows.map((r) => nameKey(r?.name)));
  const ids = new Set(rows.map((r) => r?.id).filter(Boolean));
  // The only exception: a row Krennic explicitly approved for deletion, recorded by id in scripts/approved-deletions.json.
  const approvedGone = new Set(JSON.parse(readFileSync(new URL("./approved-deletions.json", import.meta.url), "utf8")).map((d) => d.id));
  const lost = prior.filter((r) => !now.has(nameKey(r?.name)) && !(r?.id && ids.has(r.id)) && !(r?.id && approvedGone.has(r.id))).map((r) => r?.name);
  if (lost.length) problems.push(`feed would drop ${lost.length} existing row(s): ${lost.slice(0, 5).join(", ")}`);
}
if (problems.length) {
  console.error(`FEED CHECK FAILED (${problems.length}):\n- ${problems.slice(0, 25).join("\n- ")}`);
  process.exit(1);
}
console.log(JSON.stringify({ file: FILE, rows: rows.length, ok: true }));
