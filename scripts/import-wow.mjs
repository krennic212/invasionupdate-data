#!/usr/bin/env node
/**
 * DRY-RUN importer for DHS "Arrested: Worst of the Worst" (https://www.dhs.gov/wow).
 * Reads the pages saved by scripts/wow-scrape.mjs and builds IU rows. It NEVER writes data/harvest.json
 * unless --apply-to <file> is given (use a temp copy). Default output: /workspace/iu-wow/dryrun/.
 *
 *   node scripts/import-wow.mjs [--pages /workspace/iu-wow/pages] [--out /workspace/iu-wow/dryrun]   (dry run: reports only)
 *   node scripts/import-wow.mjs --write                                                              (writes data/wow/<ST>.json shards, data/wow-index.json, data/wow-meta.json, held rows -> data/review.json)
 *
 * Krennic 2026-11-28: the WoW rows live in their OWN feed (data/wow/*.json, published as wow/<ST>.json), never in data/harvest.json.
 * Cards with no DHS release link have no date on the page: they get when: null + dateNotPosted: true (shown as "Date not posted",
 * sorted below dated cases, never "newest", never in highlights or daily counts: those only read harvest.json).
 *
 * What the card gives (all of it): country of origin, name, "Arrested: City, State", crimes list, optional gang affiliation,
 * mugshot, and a link to the DHS release that added it. NOT given: age, arrest date, conviction vs charge, citizenship wording
 * (the page header calls everyone a "criminal alien arrested by ICE").
 * Mapping choices (IU guards):
 *  - label is always "As posted" (the card never says charged or convicted), so nothing is shown as convicted;
 *  - non-citizen status comes from the page's own wording ("criminal aliens arrested by ICE") + the card's country of origin;
 *    a card whose country is UNITED STATES is held out;
 *  - photo is always "" (no hotlinks; mugshots need the visual check);
 *  - sourceUrl is the per-person DHS deep link https://www.dhs.gov/wow?combine=<NAME>&field_state_value=<State>;
 *    `when` is the date of the DHS release that added it, or null (dateNotPosted) when the card links no release.
 */
import fs from "node:fs";
import path from "node:path";
import { holdReasons, atLarge, isMinor } from "./guards.mjs";
import { suspiciousName } from "./names.mjs";
import { isPlaceName, STATES, slug, cityGeoKey } from "./parse.mjs";
import { nameKey, isShortFormOf } from "./rules.mjs";
import { withSeverity } from "./severity.mjs";
import { rowIdBase, uniqueId } from "./ids.mjs";
import { localGeo } from "./geo.mjs";
import { normalizeRow } from "./dedupe.mjs";
import { cleanOrigin } from "./country.mjs";
import { tagsFor } from "./tags.mjs";
import crypto from "node:crypto";

const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i > 0 ? process.argv[i + 1] : d; };
const PAGES = arg("pages", "/workspace/iu-wow/pages");
const OUT = arg("out", "/workspace/iu-wow/dryrun");
const APPLY = arg("apply-to", "");
const WRITE = process.argv.includes("--write");
const REPO = new URL("..", import.meta.url).pathname;
const HOME = "https://www.dhs.gov";

const CODE_OF = STATES;
const STATE_CODES = new Set(Object.values(STATES));
const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const COUNTRY_FIX = {
  "DEM REP OF THE CONGO": "Democratic Republic of the Congo", "CONGO": "Congo", "BURMA": "Burma", "KOREA": "South Korea",
  "ST. KITTS-NEVIS": "Saint Kitts and Nevis", "ST. LUCIA": "Saint Lucia", "ST. VINCENT-GRENADINES": "Saint Vincent and the Grenadines",
  "ANTIGUA-BARBUDA": "Antigua and Barbuda", "BOSNIA-HERZEGOVINA": "Bosnia and Herzegovina", "MICRONESIA, FEDERATED STATES OF": "Micronesia",
  "USSR": "USSR", "UNITED KINGDOM": "United Kingdom", "UNITED ARAB EMIRATES": "United Arab Emirates", "IVORY COAST": "Ivory Coast",
  "EL SALVADOR": "El Salvador", "TRINIDAD AND TOBAGO": "Trinidad and Tobago", "STATELESS": "Stateless", "CZECHOSLOVAKIA": "Czechoslovakia", "YUGOSLAVIA": "Yugoslavia",
};
const SMALL = new Set(["de", "la", "del", "los", "las", "da", "do", "dos", "das", "van", "von", "der", "den", "y", "e", "di", "du", "el", "al", "bin", "ibn"]);

export function titleCountry(c) {
  const k = String(c || "").trim().toUpperCase();
  if (COUNTRY_FIX[k]) return COUNTRY_FIX[k];
  return k.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase()).replace(/\b(Of|And|The)\b/g, (m) => m.toLowerCase());
}

/** "JOSE ALBERTO MENDOZA" -> "Jose Alberto Mendoza"; keeps Mc/O'/hyphen/suffix handling. Mixed-case input is left alone. */
export function titleName(raw) {
  const s = String(raw || "").replace(/\s+/g, " ").trim();
  if (s !== s.toUpperCase()) return s;
  return s.split(" ").map((w, i) => {
    const lw = w.toLowerCase();
    if (/^(jr|sr)\.?$/i.test(w)) return lw[0].toUpperCase() + "r" + (w.endsWith(".") ? "." : "");
    if (/^(ii|iii|iv|v)$/i.test(w) && i > 0) return w.toUpperCase();
    if (i > 0 && SMALL.has(lw)) return lw;
    return lw.replace(/(^|[-'’])([a-zà-ÿ])/g, (m, a, b) => a + b.toUpperCase()).replace(/^Mc([a-z])/, (m, a) => "Mc" + a.toUpperCase());
  }).join(" ");
}

function parseArrested(a) {
  const s = String(a || "").trim();
  if (!s) return { city: "", st: "", stateName: "" };
  const i = s.lastIndexOf(",");
  if (i < 0) return { city: s, st: CODE_OF[s] || "", stateName: CODE_OF[s] ? s : "" , raw: s };
  const city = s.slice(0, i).trim(), stateName = s.slice(i + 1).trim();
  return { city, stateName, st: CODE_OF[stateName] || "", raw: s };
}

function releaseInfo(href, titles) {
  const m = String(href || "").match(/\/news\/(\d{4})\/(\d{2})\/(\d{2})\//);
  if (!m) return { dated: false, url: HOME + "/wow", when: null, picked: "Date not posted", long: "", title: "Arrested: Worst of the Worst" };
  return {
    dated: true, url: HOME + href, y: +m[1], mo: +m[2], d: +m[3],
    when: `${+m[3]} ${MONTH[+m[2] - 1]} ${m[1]}`, picked: `${+m[2]}/${+m[3]}/${m[1]}`, long: `${MONTH[+m[2] - 1]} ${+m[3]}, ${m[1]}`,
    title: titles[href] || "",
  };
}

export function loadCards(dir) {
  const files = fs.readdirSync(dir).filter((f) => /^p\d+\.json$/.test(f)).sort();
  const cards = [];
  for (const f of files) { const j = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")); for (const c of j.cards) cards.push({ ...c, page: j.page }); }
  return { cards, pages: files.length };
}

const sentenceFor = (name, c, loc) =>
  `DHS Worst of the Worst lists ${name}, a criminal alien from ${c.countryTitle} arrested by ICE${loc ? " in " + loc : ""}: ${c.crimes || "no crimes listed"}${c.gang ? ". Gang affiliation: " + c.gang : ""}.`;

export function buildRow(c, rel) {
  const name = titleName(c.name);
  const place = parseArrested(c.arrested);
  const city = place.city && place.st ? `${place.city}, ${place.st}` : place.raw || "Not stated";
  const locLong = place.city && place.stateName ? `${place.city}, ${place.stateName}` : place.raw || "";
  const sentence = sentenceFor(name, c, locLong);
  const label = "As posted";
  const row = {
    name, city,
    crime: `${label}: ${sentence}`,
    usa: rel.dated ? `DHS release ${rel.long}: ${rel.title}` : `DHS Worst of the Worst site (date not posted): ${rel.title}`,
    foreign: "Not stated in post",
    picked: rel.dated ? `${rel.picked} (DHS release)` : "Date not posted (DHS WoW site)",
    entered: "Not stated",
    office: "DHSgov",
    id: "",
    when: rel.when,
    ...(rel.dated ? {} : { dateNotPosted: true }),
    text: rel.dated ? `DHS ${rel.long}, as posted: ${sentence}` : `DHS WoW site (date not posted), as posted: ${sentence}`,
    photo: "",
    via: "dhs.gov/wow",
    // per-person deep link: name + state filter (both are real filters on the DHS form; verified to return the card)
    sourceUrl: `${HOME}/wow?combine=${encodeURIComponent(c.name).replace(/%20/g, "+")}${place.stateName ? "&field_state_value=" + encodeURIComponent(place.stateName).replace(/%20/g, "+") : ""}`,
    voting: false,
    origin: c.countryTitle,
    confirmedBy: "DHS",
    lat: null, lon: null,
    status: "approved",
    tags: [],
    priorArrests: null, priorArrestsPlus: false, priorArrestsQuote: null, priorReleases: null, priorConvictions: null, priorRemovals: null,
  };
  return { row, sentence, label };
}

export function guardsFor(c, row, sentence, label) {
  const why = [];
  if (!c.name || !c.country || !c.arrested || !c.crimes) why.push("missing field on card");
  if (/^UNITED STATES$/i.test(c.country)) why.push("country of origin is United States (source does not show a non-citizen)");
  if (cleanOrigin(row.origin) === "") why.push("no usable country of origin");
  for (const r of suspiciousName(row.name)) why.push(`name: ${r}`);
  if (isPlaceName(row.name)) why.push("name is a place");
  for (const r of holdReasons({ name: row.name, sentence, title: "", releaseText: "", label })) if (!/not a person|suspicious name/.test(r)) why.push(r);
  if (/\bjuvenile\b|\bminor\b(?!\s*(?:\)|,|$))/i.test(c.crimes) && /\bjuvenile\b/i.test(c.crimes)) why.push("crimes mention juvenile");
  if (atLarge(c.crimes || "", "", row.name)) why.push("at-large wording in crimes");
  if (/\b(?:fugitive|abscond)/i.test(c.crimes || "")) why.push("INFO fugitive-type charge (not held: card says arrested)");
  if (c.countryTitle && /^(?:USSR|Czechoslovakia|Yugoslavia|Stateless)$/.test(c.countryTitle)) why.push("INFO historical or stateless origin");
  return why;
}

export const stateKey = (city) => (String(city || "").match(/,\s*([A-Z]{2})$/) || [])[1] || "other";
const sha = (t) => crypto.createHash("sha256").update(t).digest("hex");
const msOf = (when) => { const m = String(when || "").match(/^(\d{1,2}) ([A-Za-z]{3}) (\d{4})$/); return m ? Date.UTC(+m[3], MONTH.indexOf(m[2]), +m[1]) : 0; };
/** Dated cases newest first, then "Date not posted" rows (most severe first). */
export const wowOrder = (a, b) => (b.when ? msOf(b.when) : -1) - (a.when ? msOf(a.when) : -1) || (b.severity || 0) - (a.severity || 0) || a.name.localeCompare(b.name);

function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const { cards, pages } = loadCards(PAGES);
  const titlesFile = path.join(OUT, "release-titles.json");
  const titles = fs.existsSync(titlesFile) ? JSON.parse(fs.readFileSync(titlesFile, "utf8")) : {};
  const harvest = JSON.parse(fs.readFileSync(path.join(REPO, "data/harvest.json"), "utf8"));
  let review = JSON.parse(fs.readFileSync(path.join(REPO, "data/review.json"), "utf8"));
  // idempotent: earlier WoW review rows are rebuilt below
  const isWowReview = (r) => r && r.via === "dhs.gov/wow";
  const priorWowReview = review.filter(isWowReview).length;
  review = review.filter((r) => !isWowReview(r));
  const cityGeo = JSON.parse(fs.readFileSync(new URL("./city-geo.json", import.meta.url), "utf8"));

  // existing index
  const stOf = (r) => (String(r.city || "").match(/,\s*([A-Z]{2})$/) || [])[1] || "";
  const idx = new Map(), sortedIdx = new Map();
  const add = (m, k, r) => { if (!m.has(k)) m.set(k, []); m.get(k).push(r); };
  const sortedKey = (n) => nameKey(n).split(" ").sort().join(" ");
  for (const r of [...harvest.map((x) => ({ ...x, _src: "harvest" })), ...review.map((x) => ({ ...x, _src: "review" }))]) { add(idx, nameKey(r.name), r); add(sortedIdx, sortedKey(r.name), r); }
  const exTokens = [...idx.keys()];

  const stats = { datedByRelease: cards.filter((c) => c.href).length, undatedCards: cards.filter((c) => !c.href).length, pages, cards: cards.length, withinWowDup: 0, existingDup: 0, existingDupReview: 0, ambiguousName: 0, sameNameSameStateWow: 0, heldByGuard: 0, pass: 0 };
  const failReasons = {}; const bump = (k) => (failReasons[k] = (failReasons[k] || 0) + 1);
  const seenWow = new Map(); const existingDups = [], rows = [], reviewRows = [], taken = new Set([...harvest, ...review].map((r) => r.id));
  let geoHit = 0; const geoMissCities = new Set();
  const countries = {}, states = {};
  const place = (row) => { const g = localGeo(row.city, cityGeo); if (g) { row.lat = g.lat; row.lon = g.lon; return true; } return false; };
  const hold = (row, kind, why) => {
    row.id = uniqueId(rowIdBase(row), taken);
    row.status = "pending";
    row.holdReason = `DHS WoW import: ${why}`;
    row.reviewReason = `dhs-wow-${kind}`;
    place(row);
    reviewRows.push(row);
  };

  for (const c of cards) {
    c.countryTitle = titleCountry(c.country);
    c.gang = c["gang affiliation"] || "";
    const rel = releaseInfo(c.href, titles);
    const { row, sentence, label } = buildRow(c, rel);
    const pl = parseArrested(c.arrested);
    // dedupe within WoW (same name + country + place, or the same real mugshot)
    const wk = `${nameKey(row.name)}|${nameKey(row.origin)}|${nameKey(c.arrested)}`;
    const realPhoto = /wow-mugshot-/.test(c.photo || "") ? c.photo : "";
    if (seenWow.has(wk) || (realPhoto && seenWow.has(realPhoto))) { stats.withinWowDup++; continue; }
    seenWow.set(wk, 1); if (realPhoto) seenWow.set(realPhoto, 1);
    // same name + same state but a different card: the deep link cannot tell them apart, so the first stays live and the rest go to review
    const uk = `${nameKey(row.name)}|${nameKey(pl.stateName)}`;
    if (seenWow.has("u|" + uk)) { stats.sameNameSameStateWow++; bump("same name + same state as another WoW card (to review)"); hold(row, "same-name-state", "same name and same state as another WoW card; the DHS link cannot tell the two apart"); continue; }
    seenWow.set("u|" + uk, 1);
    // dedupe vs existing: name (exact, token-order-free, or short form) + second detail (country or state)
    const nk = nameKey(row.name);
    let cand = [...(idx.get(nk) || []), ...(sortedIdx.get(sortedKey(row.name)) || [])];
    if (nk.split(" ").length >= 2) {
      const last = nk.split(" ").pop();
      for (const k of exTokens) if (k.endsWith(" " + last) && k !== nk && (isShortFormOf(k, nk) || isShortFormOf(nk, k))) cand.push(...idx.get(k));
    }
    cand = [...new Set(cand)];
    if (cand.length) {
      const same = cand.filter((e) => (nameKey(e.origin) && nameKey(e.origin) === nameKey(row.origin)) || (stOf(e) && stOf(e) === pl.st));
      if (same.length) { const live = same.some((e) => e._src === "harvest"); stats[live ? "existingDup" : "existingDupReview"]++; if (existingDups.length < 400) existingDups.push({ wow: row.name, wowCountry: row.origin, wowCity: row.city, existing: same.map((e) => ({ id: e.id, name: e.name, origin: e.origin, city: e.city, src: e._src })) }); continue; }
      stats.ambiguousName++;
      bump("same name as an existing row, no second detail match (to review)");
      hold(row, "ambiguous-name", `same name as existing row(s) ${cand.slice(0, 3).map((e) => `${e.id} (${e.origin || "origin not stated"}, ${e.city || "place not stated"})`).join("; ")}; no matching country or state`);
      continue;
    }
    const why = guardsFor(c, row, sentence, label);
    const hard = why.filter((w) => !w.startsWith("INFO"));
    if (hard.length) { stats.heldByGuard++; for (const w of hard) bump(w.replace(/"[^"]*"/g, '"…"')); hold(row, /minor/.test(hard.join()) ? "minor-text" : "guard", hard.join("; ")); continue; }
    for (const w of why) if (w.startsWith("INFO")) bump(w);
    row.id = uniqueId(rowIdBase(row), taken);
    if (place(row)) geoHit++; else geoMissCities.add(row.city);
    rows.push(row);
    countries[row.origin] = (countries[row.origin] || 0) + 1;
    const st = pl.stateName || "?"; states[st] = (states[st] || 0) + 1;
  }
  stats.pass = rows.length;
  stats.toReview = reviewRows.length;
  // normalize (victim-name scrub etc.), severity, tags
  const final = rows.map((r) => { const x = withSeverity(normalizeRow(r)); x.tags = tagsFor(x, []); return x; }).sort(wowOrder);
  const heldFinal = reviewRows.map((r) => withSeverity(normalizeRow(r)));
  stats.datedRows = final.filter((r) => r.when).length;
  stats.dateNotPostedRows = final.length - stats.datedRows;
  const report = { stats, failReasons, geo: { local: geoHit, uniqueMissCities: geoMissCities.size, missRows: final.length - geoHit }, priorWowReviewRowsReplaced: priorWowReview, topCountries: Object.entries(countries).sort((a, b) => b[1] - a[1]).slice(0, 15), topStates: Object.entries(states).sort((a, b) => b[1] - a[1]).slice(0, 10) };
  fs.writeFileSync(path.join(OUT, "rows.json"), JSON.stringify(final));
  fs.writeFileSync(path.join(OUT, "review-rows.json"), JSON.stringify(heldFinal, null, 1));
  fs.writeFileSync(path.join(OUT, "existing-dups-sample.json"), JSON.stringify(existingDups.slice(0, 100), null, 1));
  fs.writeFileSync(path.join(OUT, "report.json"), JSON.stringify(report, null, 1));
  console.log(JSON.stringify(report, null, 1));
  if (!WRITE) return;

  // ---- write the feed (shards by state), index, meta; held rows into review.json ----
  const dir = path.join(REPO, "data/wow");
  fs.mkdirSync(dir, { recursive: true });
  const by = {};
  for (const r of final) (by[stateKey(r.city)] ||= []).push(r);
  for (const f of fs.readdirSync(dir)) if (!by[f.replace(/\.json$/, "")]) fs.unlinkSync(path.join(dir, f));
  const shards = {}; let hashes = "";
  for (const k of Object.keys(by).sort()) {
    const text = JSON.stringify(by[k]);
    fs.writeFileSync(path.join(dir, `${k}.json`), text);
    shards[k] = { rows: by[k].length, bytes: Buffer.byteLength(text), sha256: sha(text) };
    hashes += shards[k].sha256;
  }
  const idxRows = final.map((r) => [r.id, r.name, r.origin, r.city, stateKey(r.city), r.when ? 1 : 0]);
  const idxText = JSON.stringify({ fields: ["id", "name", "origin", "city", "shard", "dated"], rows: idxRows });
  fs.writeFileSync(path.join(REPO, "data/wow-index.json"), idxText);
  const metaFile = path.join(REPO, "data/wow-meta.json");
  const prev = fs.existsSync(metaFile) ? JSON.parse(fs.readFileSync(metaFile, "utf8")) : {};
  const feedSha = sha(hashes + idxText);
  const meta = {
    updatedAt: prev.feedSha === feedSha ? prev.updatedAt : new Date().toISOString().replace(/\.\d+Z$/, "Z"),
    rows: final.length, dated: stats.datedRows, dateNotPosted: stats.dateNotPostedRows, shards, indexBytes: Buffer.byteLength(idxText),
    sort: "dated rows first (newest first), then dateNotPosted rows by severity; each shard is already in that order",
    source: "https://www.dhs.gov/wow", scrapedAt: prev.scrapedAt || "2026-11-28", feedSha,
  };
  fs.writeFileSync(metaFile, JSON.stringify(meta, null, 1) + "\n");
  fs.writeFileSync(path.join(REPO, "data/review.json"), `${JSON.stringify([...review, ...heldFinal], null, 2)}\n`);
  console.log(`wrote ${final.length} rows in ${Object.keys(by).length} shards, ${heldFinal.length} held rows to review.json`);
}
if (import.meta.url === `file://${process.argv[1]}`) main();
