#!/usr/bin/env node
/**
 * Guardrail check for the DHS Worst of the Worst feed (data/wow/<ST>.json, data/wow-index.json, data/wow-meta.json).
 * Fails when any row:
 *  - lacks a name, an id, an https://www.dhs.gov/wow?combine=... source link, or a unique id (also unique against harvest.json and review.json);
 *  - has a date AND dateNotPosted, or neither (undated rows must be when: null + dateNotPosted: true; dated rows a "D Mon YYYY" date);
 *  - carries a photo, a Convicted / Charged / Pleaded / Sentenced label (every row is "As posted"), a status other than "approved",
 *    a holdReason, an origin of United States / empty, or a victim name;
 *  - sits in the wrong shard, or the shard file / index / meta counts and sizes disagree.
 * Also: the same name never appears twice in one state (the deep link would collide).
 * A person who LATER also shows up live in harvest.json (hourly harvest) is not an error here; the site shows the live row.
 */
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { nameKey } from "./rules.mjs";
import { victimNamesIn } from "./victims.mjs";

const DIR = process.argv[2] || "data";
export function wowProblems(dir = DIR, { harvest = [], review = [] } = {}) {
  const problems = [];
  const wowDir = `${dir}/wow`;
  if (!existsSync(wowDir)) return ["data/wow is missing"];
  const meta = JSON.parse(readFileSync(`${dir}/wow-meta.json`, "utf8"));
  const index = JSON.parse(readFileSync(`${dir}/wow-index.json`, "utf8"));
  const ids = new Set([...harvest, ...review].map((r) => r.id));
  const seenId = new Set(), seenNameState = new Set();
  let total = 0, dated = 0;
  const files = readdirSync(wowDir).filter((f) => f.endsWith(".json")).sort();
  if (JSON.stringify(files.map((f) => f.replace(/\.json$/, ""))) !== JSON.stringify(Object.keys(meta.shards).sort())) problems.push("shard files and wow-meta.json shards differ");
  for (const f of files) {
    const k = f.replace(/\.json$/, "");
    const text = readFileSync(`${wowDir}/${f}`, "utf8");
    const rows = JSON.parse(text);
    if (!Array.isArray(rows) || !rows.length) { problems.push(`${f}: empty or not an array`); continue; }
    if (meta.shards[k]?.rows !== rows.length) problems.push(`${f}: meta says ${meta.shards[k]?.rows} rows, file has ${rows.length}`);
    if (meta.shards[k]?.bytes !== Buffer.byteLength(text)) problems.push(`${f}: size differs from wow-meta.json`);
    for (const r of rows) {
      const tag = `${f} (${r?.name ?? "?"})`;
      total++;
      if (!r || typeof r.name !== "string" || !r.name.trim()) { problems.push(`${tag}: no name`); continue; }
      if (!r.id || seenId.has(r.id)) problems.push(`${tag}: empty or duplicate id ${r.id}`); seenId.add(r.id);
      if (ids.has(r.id)) problems.push(`${tag}: id also used in harvest.json or review.json`);
      if (!/^https:\/\/www\.dhs\.gov\/wow\?combine=/.test(r.sourceUrl || "")) problems.push(`${tag}: sourceUrl is not a dhs.gov/wow deep link`);
      const st = (String(r.city || "").match(/,\s*([A-Z]{2})$/) || [])[1] || "other";
      if (st !== k) problems.push(`${tag}: city "${r.city}" is in shard ${k}`);
      if (r.when) { dated++; if (!/^\d{1,2} [A-Z][a-z]{2} \d{4}$/.test(r.when) || r.dateNotPosted) problems.push(`${tag}: bad date or dateNotPosted set on a dated row`); }
      else if (r.when !== null || r.dateNotPosted !== true) problems.push(`${tag}: an undated row needs when: null and dateNotPosted: true`);
      if (r.photo) problems.push(`${tag}: photo must be empty`);
      if (!/^As posted: /.test(r.crime || "")) problems.push(`${tag}: label must be "As posted" (never Charged / Convicted)`);
      if (/^(Convicted|Charged|Pleaded|Sentenced|Removed)/.test(r.crime || "")) problems.push(`${tag}: stage label not allowed`);
      if (r.status !== "approved" || r.holdReason) problems.push(`${tag}: must be approved with no holdReason`);
      if (!r.origin || /^(united states|not stated)$/i.test(r.origin)) problems.push(`${tag}: no usable origin`);
      if (!/\bcriminal alien from /.test(r.crime || "")) problems.push(`${tag}: crime text lost the "criminal alien from <country>" wording`);
      if (victimNamesIn(r).length) problems.push(`${tag}: names a victim`);
      const ns = `${nameKey(r.name)}|${st}`;
      if (seenNameState.has(ns)) problems.push(`${tag}: same name twice in ${st}`); seenNameState.add(ns);
    }
  }
  if (meta.rows !== total || meta.dated !== dated || meta.dateNotPosted !== total - dated) problems.push(`wow-meta.json counts (${meta.rows}/${meta.dated}/${meta.dateNotPosted}) differ from files (${total}/${dated}/${total - dated})`);
  if (index.rows.length !== total) problems.push(`wow-index.json has ${index.rows.length} rows, shards have ${total}`);
  for (const [id, , , city, shard] of index.rows) if (!seenId.has(id)) { problems.push(`index id ${id} (${city}) not in a shard`); break; }
  if (meta.indexBytes !== statSync(`${dir}/wow-index.json`).size) problems.push("wow-index.json size differs from wow-meta.json");
  return problems;
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  const harvest = JSON.parse(readFileSync(`${DIR}/harvest.json`, "utf8"));
  const review = existsSync(`${DIR}/review.json`) ? JSON.parse(readFileSync(`${DIR}/review.json`, "utf8")) : [];
  const problems = wowProblems(DIR, { harvest, review });
  if (problems.length) { console.error(`WOW FEED CHECK FAILED (${problems.length}):\n- ${problems.slice(0, 25).join("\n- ")}`); process.exit(1); }
  const meta = JSON.parse(readFileSync(`${DIR}/wow-meta.json`, "utf8"));
  console.log(JSON.stringify({ wow: meta.rows, dated: meta.dated, dateNotPosted: meta.dateNotPosted, shards: Object.keys(meta.shards).length, ok: true }));
}
