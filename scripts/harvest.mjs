#!/usr/bin/env node
/**
 * Hourly official-source harvest for the Invasion Update feed.
 *
 * Reads ONLY official federal pages (dhs.gov, ice.gov, cbp.gov, justice.gov),
 * finds people the release itself names AND describes as an alien / national /
 * citizen of another country, and appends one row per person to data/harvest.json.
 *
 *  - The charge label is the release's own sentence, word for word.
 *  - Immigration status is never invented; origin is only what the sentence says.
 *  - Every row carries its source link and the release date.
 *  - photo is always "".
 *  - A name already in the feed or the review list is not added again (the site's
 *    existing uniqueByName rule). Co-defendants are separate rows.
 *  - Approval gate: new rows get status "pending" (or "approved" when AUTO_APPROVE=true).
 *    Only "approved" rows are shown by the site. Existing rows keep their status.
 *  - data/pending.json (optional, hand- or agent-dropped rows) is routed:
 *    official source -> harvest.json, anything else (X, reporters, news) -> review.json.
 *
 * Writes data/harvest.json, data/review.json, data/harvest-status.json.
 * The workflow commits only when harvest.json or review.json actually changed.
 */
import { uniqueId as makeUniqueId, rowIdBase } from "./ids.mjs";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve as resolvePath } from "node:path";
import { scrubVictimNames } from "./victims.mjs";
import { extractPeople, htmlBlocks, decode, toRow } from "./parse.mjs";
import { priorFromRelease } from "./prior-arrests.mjs";
import { orderFor } from "./removal-order.mjs";
import { nameKey, nameKeysOf, routeRows, isOfficialUrl, isShortFormOf, stateOfficialSource } from "./rules.mjs";
import { readStateSources, stateDefendants, stateGeo, BROWSER_UA } from "./state-sources.mjs";
import { holdReasons, holdReasonsForRow } from "./guards.mjs";
import { operationsFor } from "./operations.mjs";
import { fillCity } from "./office-city.mjs";
import { latLonFor } from "./parse.mjs";
import { placeVotingByState } from "./voting-state.mjs";
import { applyStageCrime } from "./stage-crime.mjs";
import { dailySignalReleases } from "./daily-signal.mjs";
import { applyTags } from "./tags.mjs";
import { xOnlyRow, resolveXReview } from "./x-review.mjs";
import { upgradeStage } from "./stage-upgrade.mjs";

const HARVEST = process.env.HARVEST_FILE || "data/harvest.json";
const REVIEW = process.env.REVIEW_FILE || "data/review.json";
const PENDING = process.env.PENDING_FILE || "data/pending.json";
const STATUS = process.env.STATUS_FILE || "data/harvest-status.json";
const UA = "InvasionUpdateHarvest/2.0 (+https://github.com/krennic212/invasionupdate-data)";
const MAX_LINKS = Number(process.env.MAX_LINKS || 25);
/** Approval gate. "false" (default): new rows go in as status "pending" and the site hides them
 *  until scripts/approve.mjs marks them "approved". "true": new official rows go live at once,
 *  EXCEPT rows that trip a hard guard (scripts/guards.mjs), which always stay "pending". */
const AUTO_APPROVE = String(process.env.AUTO_APPROVE || "false").toLowerCase() === "true";
const NEW_STATUS = AUTO_APPROVE ? "approved" : "pending";
function gate(row, reasons) {
  if (reasons.length) return { ...row, status: "pending", holdReason: reasons.join("; ") };
  return { ...row, status: NEW_STATUS };
}
const MAX_AGE_DAYS = Number(process.env.MAX_AGE_DAYS || 30);

// 2026-12-01: the unfiltered listing has been frozen (cached) at Fri Nov 27 ~3:30 PM ET since the weekend; a title
// filter that nearly every release matches ("e") bypasses the stale cache and returns current releases.
export const DOJ_API = "https://www.justice.gov/api/v1/press_releases.json?pagesize=40&sort=created&direction=DESC&parameters[title]=e";
// Krennic 2026-11-06: 8 pages (320 releases) and 25 links per DHS/ICE/CBP list, so a release posted late or a busy news
// day still falls inside the hourly window (MAX_AGE_DAYS still limits the age).
const DOJ_PAGES = Number(process.env.DOJ_PAGES || 8);
export const IMMIGRATION = /illegal(ly)?\s+(alien|present|reent|re-ent|immigrant)|\balien\b|\baliens\b|reentry|re-entry|unlawfully present|citizen of|national of|\bnationals?\b|deport|removal|removed from the united states|noncitizen|non-citizen/i;

const LISTS = [
  { office: "DHSgov", url: "https://www.dhs.gov/news-releases/press-releases", link: /^\/news\/20\d{2}\/\d{2}\/\d{2}\/[^"'#?]+$/ },
  { office: "ICEgov", url: "https://www.ice.gov/newsroom", link: /^\/news\/releases\/[^"'#?]+$/ },
  { office: "CBP", url: "https://www.cbp.gov/newsroom/media-releases/all", link: /^\/newsroom\/(national|local)-media-release\/[^"'#?]+$/ },
];

const readJson = (f, dflt) => (existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : dflt);
const writeJson = (f, v) => writeFileSync(f, `${JSON.stringify(v, null, 2)}\n`);

export async function fetchText(url, accept = "text/html,*/*") {
  const res = await fetch(url, { headers: { "user-agent": UA, accept }, redirect: "follow", signal: AbortSignal.timeout(25000) });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.text();
}

export function titleOf(html) {
  const og = html.match(/<meta[^>]+property="og:title"[^>]+content="([^"]+)"/i);
  const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  return decode((og?.[1] || h1?.[1] || "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

/** Release date (YYYY-MM-DD) from the URL path or the page's own published-time metadata. */
export function dateOf(url, html) {
  const p = url.match(/\/(20\d{2})\/(\d{2})\/(\d{2})\//);
  if (p) return `${p[1]}-${p[2]}-${p[3]}`;
  const meta = html.match(/article:published_time"\s+content="(\d{4}-\d{2}-\d{2})/i) || html.match(/<time[^>]+datetime="(\d{4}-\d{2}-\d{2})/i);
  return meta ? meta[1] : "";
}

export function recent(iso) {
  const t = Date.parse(`${iso}T12:00:00Z`);
  return Number.isFinite(t) && Date.now() - t < MAX_AGE_DAYS * 86400000;
}

export function bodyOnly(html) {
  // Prefer the main content region when the page marks one.
  const main = html.match(/<main\b[\s\S]*?<\/main>/i);
  return main ? main[0] : html;
}

async function releasesFromList(src, errors) {
  let html;
  try {
    html = await fetchText(src.url);
  } catch (e) {
    errors.push(String(e.message || e));
    return [];
  }
  const links = [...new Set([...html.matchAll(/href="([^"]+)"/gi)].map((m) => m[1].replace(/^https:\/\/www\.[a-z]+\.gov/i, "")).filter((h) => src.link.test(h)))];
  const base = new URL(src.url).origin;
  return links.slice(0, MAX_LINKS).map((h) => ({ office: src.office, url: `${base}${h}` }));
}

async function readRelease(rel, errors) {
  try {
    const html = await fetchText(rel.url);
    const date = dateOf(rel.url, html);
    if (!date || !recent(date)) return null;
    return { ...rel, date, title: titleOf(html), blocks: htmlBlocks(bodyOnly(html)) };
  } catch (e) {
    errors.push(String(e.message || e));
    return null;
  }
}

async function dojReleases(errors) {
  const out = [];
  let seen = 0;
  for (let page = 0; page < DOJ_PAGES; page++) {
    let payload;
    try {
      payload = JSON.parse(await fetchText(`${DOJ_API}&page=${page}`, "application/json"));
    } catch (e) {
      errors.push(`DOJ API: ${String(e.message || e)}`);
      break;
    }
    const results = Array.isArray(payload?.results) ? payload.results : [];
    if (!results.length) break;
    for (const r of results) {
      seen += 1;
      const url = String(r.url || "").trim();
      if (!isOfficialUrl(url)) continue;
      const title = decode(String(r.title || "")).replace(/\s+/g, " ").trim();
      const body = String(r.body || "");
      if (!IMMIGRATION.test(`${title} ${body}`)) continue;
      const n = Number(r.date);
      const ms = n < 1e12 ? n * 1000 : n;
      const date = Number.isFinite(ms) && ms > 0 ? new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/New_York" }) : "";
      if (!date || !recent(date)) continue;
      out.push({ office: "TheJusticeDept", url, date, title, blocks: htmlBlocks(body) });
    }
  }
  console.error(`DOJ API: ${seen} releases read, ${out.length} with immigration wording in the window`);
  return out;
}

/**
 * State election-crime newsrooms (scripts/state-sources.mjs): state AGs, FDLE, secretaries of state. Only official
 * state pages (rules.mjs STATE_OFFICIAL_SOURCES), only releases about an election crime, inside the same MAX_AGE_DAYS
 * window. People are found by extractPeople exactly as for federal releases (so the release must state the person's
 * non-citizen status), and every guard in guards.mjs runs unchanged. Fails soft: any error is logged, never thrown.
 */
const STATE_BUDGET_MS = Number(process.env.STATE_BUDGET_MS || 180000);
const CITY_GEO = JSON.parse(readFileSync(new URL("./city-geo.json", import.meta.url), "utf8"));
async function fetchState(url) {
  const res = await fetch(url, { headers: { "user-agent": BROWSER_UA, accept: "text/html,application/xhtml+xml,application/xml,application/json,*/*" }, redirect: "follow", signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.text();
}
/** A state release as a harvest rel: blocks with "Name , 24," spacing fixed (the Florida AG list). */
export function stateRel(r) {
  if (!stateOfficialSource(r?.url)) return null;
  return { office: r.office, state: r.state, url: r.url, date: r.date, title: r.title, blocks: (r.blocks || []).map((b) => b.replace(/\s+,/g, ",")), stateCase: true };
}
/** Home town (else dateline) the state release prints for this person, as "City, ST"; "" when none maps. */
export function stateCityFor(hit, rel) {
  const p = stateDefendants(rel).find((d) => nameKey(d.name) === nameKey(hit.name)) || {};
  return stateGeo(p, rel, CITY_GEO)?.city || "";
}
async function stateReleases(errors) {
  if (process.env.STATE_SOURCES === "0") return [];
  try {
    const since = new Date(Date.now() - MAX_AGE_DAYS * 86400000).toISOString().slice(0, 10);
    const { releases, log } = await readStateSources(fetchState, { since, budgetMs: STATE_BUDGET_MS });
    for (const line of log) console.error(`state: ${line}`);
    return releases.filter((r) => recent(r.date)).map(stateRel).filter(Boolean);
  } catch (e) {
    errors.push(`state sources: ${String(e?.message || e)}`);
    return [];
  }
}

/** Daily Signal exclusives that name ICE-arrested aliens. Off with DAILY_SIGNAL=0. */
async function dailySignalHits(errors) {
  if (process.env.DAILY_SIGNAL === "0") return [];
  try {
    const sinceMs = Date.now() - MAX_AGE_DAYS * 86400000;
    const releases = await dailySignalReleases(fetchText, { sinceMs });
    const hits = [];
    for (const rel of releases) {
      const iso = rel.date ? new Date(rel.date).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10);
      for (const person of rel.people) {
        hits.push({ ...person, url: rel.url, title: rel.title, date: iso });
      }
    }
    console.error(`daily-signal: ${releases.length} exclusives, ${hits.length} named`);
    return hits;
  } catch (e) {
    errors.push(`daily signal: ${String(e?.message || e)}`);
    return [];
  }
}

/**
 * Rows for one official release (shared by the hourly harvest and scripts/x-linked.mjs, so a release reached from an
 * official X post goes through exactly the same parser and guards). `have` = name keys already in feed + review (+ this
 * run); it is updated in place. Standing rule: a row is built only from a release that was actually read (rel.blocks)
 * and whose text names the person (extractPeople); quoted officials are never names (parse.mjs).
 * Returns { rows, held: ["Name (reason)"] }.
 */
export function rowsFromRelease(rel, { have, uniqueId, gate: gateFn = gate, existing = null, staged = null }) {
  const rows = [];
  const held = [];
  const hits = extractPeople(rel.blocks, { title: rel.title });
  const singleDefendant = hits.length === 1;
  for (const hit of hits) {
    const k = nameKey(hit.name);
    if (!k) continue;
    if (have.has(k)) {
      // Krennic 2026-11-06: a later plea / verdict / sentence release moves the listed row forward (stage-upgrade.mjs).
      const up = existing ? upgradeStage(existing, hit, rel) : null;
      if (up && staged) staged.push(up);
      continue;
    }
    // A roundup that shortens a listed name ("Avila Gomez" = "Fredy Avila Gomez") is the same person.
    if ([...have].some((h) => isShortFormOf(k, h))) continue;
    have.add(k);
    if (rel.stateCase && !hit.city) hit.city = stateCityFor(hit, rel);
    const row = toRow(hit, rel);
    // Every state-source release is an election-crime release (isElectionCase), so its rows are voting rows.
    if (rel.stateCase) row.voting = true;
    const label = row.crime.slice(0, row.crime.indexOf(":"));
    const reasons = holdReasons({ name: hit.name, sentence: hit.sentence, title: rel.title, releaseText: rel.blocks.join(" "), label, mononym: !!hit.mononym, singleDefendant });
    const gated = gateFn({ ...row, id: uniqueId(row.id, row) }, reasons);
    const placed = fillCity(gated);
    if (placed.city && placed.city !== "Not stated" && (placed.lat == null || placed.lon == null)) {
      const geo = latLonFor(placed.city);
      if (geo.lat != null) { placed.lat = geo.lat; placed.lon = geo.lon; }
    }
    // Krennic 2026-11-03: a voting row with no city is no longer held. It is pinned to the state its own sentence names
    // ("according to the Minnesota Secretary of State"), else shown with no pin. Every guard above still applies.
    // Krennic 2026-11-03 12:29 PM: a stage for another crime (De La Rosa "convicted of strangulation") is not a voting row.
    const sc = applyStageCrime(placed);
    if (sc.hold) {
      placed.status = "pending";
      placed.holdReason = [placed.holdReason, sc.hold].filter(Boolean).join("; ");
    }
    if (placed.voting) placeVotingByState(placed);
    if (placed.status === "pending") held.push(`${hit.name} (${placed.holdReason || "approval gate"})`);
    // Standing rule: this row is written only after the release was opened and extractPeople found the name in it.
    // A page that 404s or never loads does not become a row. X posts are checked in x-scan.mjs --write
    // (scripts/link-check.mjs). 403 is blocked, not a dead link.
    // Krennic 2026-11-25: prior arrests / releases / convictions / removals, only as the release states them for THIS person.
    Object.assign(placed, priorFromRelease(rel.blocks, hit.name, hits.filter((h) => h !== hit).map((h) => h.name)));
    // Krennic 2026-11-26 (t81u): removal-order date, only when the release states it for THIS person (scripts/removal-order.mjs).
    const od = orderFor(rel.blocks, hit.name, hits.filter((h) => h !== hit).map((h) => h.name));
    if (od && rel.url) Object.assign(placed, { orderedRemovedDate: od.date, orderedRemovedQuote: od.quote, orderedRemovedSource: rel.url });
    rows.push(scrubVictimNames(placed).row);
  }
  return { rows, held };
}

async function main() {
  const harvest = readJson(HARVEST, []);
  const review = readJson(REVIEW, []);
  if (!Array.isArray(harvest) || !Array.isArray(review)) throw new Error("data files must be JSON arrays");
  // Names AND a.k.a. names, so a person is never added twice under an alias.
  // Krennic 2026-11-03: an X-only review row no longer blocks an official row with the same name. After this run,
  // resolveXReview (scripts/x-review.mjs) drops the X row when it is clearly the same person, else keeps both and flags it.
  const have = new Set([...harvest, ...review.filter((r) => !xOnlyRow(r))].flatMap((r) => nameKeysOf(r)));
  const xHave = new Set(review.filter((r) => xOnlyRow(r)).flatMap((r) => nameKeysOf(r)));
  // Ids are unique across feed AND review (scripts/ids.mjs); an empty id gets one in the house style.
  const ids = new Set([...harvest, ...review].map((r) => r?.id).filter(Boolean));
  const uniqueId = (id, row = {}) => makeUniqueId(String(id || "").trim() || rowIdBase(row), ids);
  const added = [];
  const toReview = [];
  const held = [];
  const errors = [];
  const officialNew = [];
  const staged = [];
  let scanned = 0;

  // 1) Pending intake (optional): route, never auto-publish non-official rows.
  const pending = readJson(PENDING, []);
  if (Array.isArray(pending) && pending.length) {
    const { live, review: rv } = routeRows(pending);
    for (const r0 of live) {
      if (nameKeysOf(r0).some((k) => have.has(k))) continue;
      const r = gate({ ...r0, id: uniqueId(r0.id || `pending-${nameKey(r0.name).replace(/ /g, "-")}`, r0) }, holdReasonsForRow(r0));
      harvest.unshift(r);
      officialNew.push(r);
      for (const k of nameKeysOf(r)) have.add(k);
      added.push(r.name);
    }
    for (const r0 of rv) {
      if (nameKeysOf(r0).some((k) => have.has(k) || xHave.has(k))) continue;
      const r = { ...r0, id: uniqueId(r0.id, r0) };
      review.unshift(r);
      for (const k of nameKeysOf(r)) have.add(k);
      toReview.push(r.name);
    }
    writeJson(PENDING, []);
  }

  // 2) Official press releases.
  const rels = [];
  for (const src of LISTS) {
    for (const rel of await releasesFromList(src, errors)) {
      const full = await readRelease(rel, errors);
      if (full) rels.push(full);
    }
  }
  rels.push(...(await dojReleases(errors)));
  rels.push(...(await stateReleases(errors)));
  const signal = await dailySignalHits(errors);

  const fresh = [];
  const opReleases = [];
  for (const rel of rels) {
    scanned += 1;
    const { rows, held: heldHere } = rowsFromRelease(rel, { have, uniqueId, gate, existing: harvest, staged });
    fresh.push(...rows);
    added.push(...rows.map((r) => r.name));
    held.push(...heldHere);
    opReleases.push({ ...rel, namedThisRun: rows.length });
  }
  for (const hit of signal) {
    scanned += 1;
    const k = nameKey(hit.name);
    if (!k || have.has(k)) continue;
    if (hit.aka && have.has(nameKey(hit.aka))) continue; // body spelling of a heading name ("Pino-Becque")
    if ([...have].some((h) => isShortFormOf(k, h))) continue;
    have.add(k);
    if (hit.aka) have.add(nameKey(hit.aka));
    const row = toRow(hit, { office: "DailySignal", url: hit.url, title: hit.title, date: hit.date });
    const reasons = holdReasons({ name: hit.name, sentence: hit.sentence, title: hit.title, releaseText: hit.sentence, label: row.crime.slice(0, row.crime.indexOf(":")) });
    const gated = gate({ ...row, id: uniqueId(row.id, row) }, reasons);
    const placed = fillCity(gated);
    if (placed.city && placed.city !== "Not stated" && (placed.lat == null || placed.lon == null)) {
      const geo = latLonFor(placed.city);
      if (geo.lat != null) { placed.lat = geo.lat; placed.lon = geo.lon; }
    }
    // Krennic 2026-11-03: a voting row with no city is no longer held. It is pinned to the state its own sentence names
    // ("according to the Minnesota Secretary of State"), else shown with no pin. Every guard above still applies.
    // Krennic 2026-11-03 12:29 PM: a stage for another crime (De La Rosa "convicted of strangulation") is not a voting row.
    const sc = applyStageCrime(placed);
    if (sc.hold) {
      placed.status = "pending";
      placed.holdReason = [placed.holdReason, sc.hold].filter(Boolean).join("; ");
    }
    if (placed.voting) placeVotingByState(placed);
    if (placed.status === "pending") held.push(`${hit.name} (${placed.holdReason || "approval gate"})`);
    fresh.push(scrubVictimNames(placed).row);
    added.push(hit.name);
  }
  // Operations are not people. A posted count goes to data/operations.json, not the named ledger.
  const OPS_FILE = "data/operations.json";
  const opBook = readJson(OPS_FILE, []);
  const ops = operationsFor(opReleases, [...harvest, ...fresh, ...opBook]);
  for (const op of ops) {
    const key = String(op.sourceUrl || "").replace(/^https?:\/\/(www\.)?/i, "").toLowerCase();
    const people = [];
    for (const row of fresh) {
      const urls = String(row.sourceUrl || "").toLowerCase();
      if (key && urls.includes(key.replace(/\/$/, ""))) {
        row.operationId = op.id;
        if (row.id) people.push(row.id);
      }
    }
    opBook.push({
      id: op.id,
      name: op.name,
      when: op.when,
      place: op.city,
      posted: typeof op.posted === "number" ? op.posted : null,
      unnamed: op.heads || undefined,
      sourceUrl: op.sourceUrl,
      people,
      text: op.text,
      heads: op.heads,
      operation: true,
    });
    added.push(`${op.name} (operation, not a person)`);
  }
  if (opBook.length) writeJson(OPS_FILE, opBook);
  // Newest first, ahead of existing rows.
  harvest.unshift(...fresh);
  const xr = resolveXReview([...officialNew, ...fresh], review, harvest);
  review.length = 0;
  review.push(...xr.review);
  // Tags (CHNV / DACA / Entered under Biden / Obama) from each row's own words (scripts/tags.mjs).
  applyTags(harvest, [...harvest, ...review]);
  applyTags(review, [...harvest, ...review]);

  writeJson(HARVEST, harvest);
  writeJson(REVIEW, review);
  writeJson(STATUS, {
    checkedAt: Date.now(),
    checkedAtIso: new Date().toISOString(),
    added,
    addedStatus: NEW_STATUS,
    heldPending: held,
    stageUpdates: staged,
    sameNameReview: { replaced: xr.replaced, keptBoth: xr.keptBoth },
    autoApprove: AUTO_APPROVE,
    sentToReview: toReview,
    scannedReleases: scanned,
    error: errors.length ? errors.slice(0, 6).join(" | ") : null,
    note: added.length ? `Added ${added.length} as ${NEW_STATUS}: ${added.join(", ")}` : "No new named people in official releases this run.",
    sources: ["dhs.gov/news-releases/press-releases", "ice.gov/newsroom", "cbp.gov/newsroom", "justice.gov press-release API", "state election-crime newsrooms (scripts/state-sources.mjs)", "Daily Signal ICE-arrest exclusives (scripts/daily-signal.mjs)"],
    writer: "scripts/harvest.mjs (GitHub Actions, krennic212/invasionupdate-data)",
  });
  console.log(JSON.stringify({ added: added.length, names: added, heldPending: held, sentToReview: toReview, scannedReleases: scanned, errors }, null, 2));
}

// Run only as a script (tests import stateRel / stateCityFor without harvesting).
if (process.argv[1] && fileURLToPath(import.meta.url) === resolvePath(process.argv[1])) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
