#!/usr/bin/env node
/**
 * Entry method / administration on every live row (Krennic 2026-12-23: "how each person came to the U.S.,
 * like Biden refugee, CHNV, gotaway under <president>, or visa overstay").
 *
 *   node scripts/entry-method.mjs            # apply to data/harvest.json in place
 *   node scripts/entry-method.mjs --check    # exit 1 if any row is out of date, or the enrichment file is invalid
 *   node scripts/entry-method.mjs --dry      # print counts, write nothing
 *
 * Adds (only when known; unknown fields are removed, never guessed):
 *   entryMethod      one of ENTRY_METHODS
 *   entryAdmin       Biden | Trump | Obama | Bush | Clinton, only when an entry date / program / named administration
 *                    tied to the ENTRY establishes it (a removal / deportation date never sets it)
 *   entryYear        year of the entry itself, when stated
 *   entrySourceType  official | news | journalist_x
 *   entryBasis       enrichment | entered   (where the values came from)
 * and, for a row with a data/entry-enrichment.json entry:
 *   entered          filled from the enrichment summary when the row says "Not stated" (or is shorter)
 *   enteredSource    the enrichment's source URL when the row has none (an existing quote is kept)
 *   entrySourceUrl   the URL that states the entry fact (the link the site should show)
 *
 * Sources of values, in order:
 *   1. data/entry-enrichment.json  (researched entries keyed by row id, each with a cited https URL)
 *   2. the row's own non-"Not stated" `entered` text, read conservatively (only unambiguous wording / dates)
 * Nothing is read from other rows. Never invents a method, date, or administration.
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dateSpan } from "./tags.mjs";

export const ENTRY_METHODS = [
  "Biden refugee", "CHNV parole", "CBP One", "Biden parole / release", "Gotaway", "Illegal entry",
  "Prior removal / reentry", "Visa overstay", "TPS", "DACA", "LPR", "Asylum / border release", "Other",
];
export const ENTRY_ADMINS = ["Biden", "Trump", "Obama", "Bush", "Clinton"];
export const SOURCE_TYPES = ["official", "news", "journalist_x"];
export const ENTRY_FIELDS = ["entryMethod", "entryAdmin", "entryYear", "entrySourceType", "entryBasis", "entrySourceUrl"];

const ADMIN_SPANS = [
  ["Clinton", Date.UTC(1993, 0, 20), Date.UTC(2001, 0, 19)],
  ["Bush", Date.UTC(1989, 0, 20), Date.UTC(1993, 0, 19)],
  ["Bush", Date.UTC(2001, 0, 20), Date.UTC(2009, 0, 19)],
  ["Obama", Date.UTC(2009, 0, 20), Date.UTC(2017, 0, 19)],
  ["Trump", Date.UTC(2017, 0, 20), Date.UTC(2021, 0, 19)],
  ["Biden", Date.UTC(2021, 0, 20), Date.UTC(2025, 0, 19)],
  ["Trump", Date.UTC(2025, 0, 20), Date.UTC(2029, 0, 19)],
];

/** Administration whose term wholly contains the written date's span, or null (bare 2001/2009/2017/2021/2025 etc.). */
export function adminForDate(written) {
  const span = dateSpan(String(written || ""));
  if (!span) return null;
  const hit = ADMIN_SPANS.find(([, from, to]) => span[0] >= from && span[1] <= to);
  return hit ? hit[0] : null;
}

const yearOf = (written) => {
  const m = String(written || "").match(/\b(19|20)\d{2}\b/);
  return m ? Number(m[0]) : null;
};

const isBlankEntered = (v) => !String(v || "").trim() || /^\s*not stated\b/i.test(String(v));
const isUrl = (v) => /^https:\/\/\S+$/i.test(String(v || "").trim());

const MON = "(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\.?";
const DATE_SRC = `(?:\\d{1,2}/\\d{1,2}/(?:19|20)\\d{2}|${MON}\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+(?:19|20)\\d{2}|${MON},?\\s+(?:of\\s+)?(?:19|20)\\d{2}|(?:19|20)\\d{2})`;
const DATE_G = new RegExp(DATE_SRC, "gi");

const REMOVAL_WORD = /\b(?:remov\w*|deport\w*|removal order|ordered removed)\b/i;

/** Entry dates stated in `entered`: a date right after an entry verb (with place / manner words between), or
 *  "<date> (illegal ... crossing". Dates of removals, orders, LPR grants, visa expiry never count. */
export function enteredEntryDates(entered) {
  const s = String(entered || "");
  const out = [];
  const verb = /\b(?:re-?entered|entered|entering|entry|crossed|crossing|came|arrived|arrival|released|paroled|admitted)\b/gi;
  for (const m of s.matchAll(verb)) {
    const after = s.slice(m.index + m[0].length, m.index + m[0].length + 70);
    // stop at the next clause that starts another event
    const clause = after.split(/;|\b(?:after|before|until|remov\w*|deport\w*|order\w*|grant\w*|expir\w*|authori[sz]ed|convict\w*|sentenc\w*|arrest\w*)\b/i)[0];
    const d = clause.match(new RegExp(`^\\s*(?:the\\s+(?:u\\.?s\\.?|united states)\\s+)?(?:from\\s+[A-Z][a-z]+\\s+)?(?:illegally\\s+|unlawfully\\s+|legally\\s+|lawfully\\s+)?(?:(?:in|on|around|about|through|at|via|into)\\s+)?(?:[\\w.',-]+\\s+){0,10}?(?:in|on|around|about)?\\s*(${DATE_SRC})\\b`, "i"));
    if (d) {
      // the words between the verb and the date must not include a removal word
      const between = clause.slice(0, clause.indexOf(d[1]));
      // "released June 2022" after an entry is the release, not the entry; keep it only for a border release
      // ("caught and released ... in May 2021", "released into the U.S. ... May 2021") with no separate entry date.
      const release = /^(?:released|paroled)$/i.test(m[0]) && !/caught|paroled|released\s+(?:in)?to/i.test(s.slice(Math.max(0, m.index - 12), m.index + m[0].length + 6));
      if (!REMOVAL_WORD.test(between) && !release) out.push(d[1]);
    }
  }
  const lead = s.match(new RegExp(`^\\s*(${DATE_SRC})\\s*\\(\\s*(?:illegal|unlawful)`, "i"));
  if (lead) out.push(lead[1]);
  return [...new Set(out)];
}

const NAMED_ADMIN = /\b(Biden|Trump|Obama|Bush|Clinton)\b(?:\s+|-)?(?:admin\w*|White House)?/gi;
/** Administration named next to entry / release wording (not next to a removal). */
export function namedEntryAdmin(entered) {
  const s = String(entered || "");
  const found = new Set();
  for (const m of s.matchAll(NAMED_ADMIN)) {
    const before = s.slice(Math.max(0, m.index - 60), m.index);
    const after = s.slice(m.index + m[0].length, m.index + m[0].length + 25);
    if (/\b(?:by|under|during|in)\s+(?:the\s+)?$/i.test(before) || /^[-\s]*(?:admin\w*|era)/i.test(after)) {
      if (REMOVAL_WORD.test(before.slice(-40)) && !/\b(?:released|paroled|entered|let in|admitted)\b/i.test(before)) continue;
      const who = m[1][0].toUpperCase() + m[1].slice(1).toLowerCase();
      if (ENTRY_ADMINS.includes(who)) found.add(who);
    }
  }
  return found.size === 1 ? [...found][0] : null;
}

/** entryMethod from the row's own `entered` wording, or null when nothing unambiguous is stated. */
export function methodFromEntered(entered) {
  const s = String(entered || "");
  if (isBlankEntered(s)) return null;
  if (/\bCHNV\b|Cuban?,? Haitian?,? Nicaraguan?,? (?:and )?Venezuelan? parole/i.test(s)) return "CHNV parole";
  if (/\bCBP[\s-]?One\b|\bCBPOne\b/i.test(s)) return "CBP One";
  if (/\bgot[\s-]?away\b/i.test(s)) return "Gotaway";
  if (/\brefugees?\b/i.test(s)) return /\bBiden\b/i.test(s) ? "Biden refugee" : "Other";
  // Prior removal / reentry: a stated earlier removal/deportation or a reentry. A later "final removal order" after an
  // illegal entry is not a prior removal.
  const reentry = /\bre-?enter(?:ed|ing)?\b|\bre-?entr(?:y|ies)\b|\breentr\w*/i.test(s);
  const priorRemoval = /\b(?:previously|prior|previous(?:ly)?|earlier|before)\b[^.;]{0,30}\b(?:removed|deported|removal|deportation)|\b(?:removed|deported)\s+(?:(?:at least\s+)?(?:\w+|\d+)\s+times|twice|once|in|on|for the|earlier|from)|\bprior removals?\b|\bprevious deportations?\b|\bprior deportations?\b|\bdeported\b|\bremoved (?:at least|in|multiple)|(?:\b(?:final )?removal order\b|\bordered (?:removed|deported)\b)[^.;]{0,40}\breentry\b/i.test(s);
  const illegal = /\b(?:illegally|unlawfully) (?:entered|cross\w*|came)|\bentered\b[^.;]{0,60}\billegally\b|\bentered\b[^.;]{0,80}\bwithout inspection\b|\bwithout inspection\b|\billegal entry\b|\bcrossed the (?:southern )?border illegally\b|\billegal(?:ly)? (?:southern )?border crossing\b|\bentered without admission\b|\bport of entry inspection lane without stopping\b/i.test(s);
  if (reentry || priorRemoval || /\bentered (?:a |the )?(?:second|third|fourth|fifth|sixth) time\b/i.test(s)) return "Prior removal / reentry";
  if (/\boverstay\w*\b|\bvisa (?:had )?expired\b|\bexpired (?:\w+ )?visa\b|\bthereafter illegally present\b|\bremained (?:in the U\.?S\.? )?beyond\b|\bnever left\b|\bauthorized until\b/i.test(s)) return "Visa overstay";
  if (/\bDACA\b|Deferred Action for Childhood Arrivals/i.test(s) && !illegal) return "DACA";
  if (/\bTPS\b|Temporary Protected Status/i.test(s)) return "TPS";
  if (/\bLPR\b|\b(?:lawful|legal) permanent resident|\bpermanent resident\b|\bgreen card\b/i.test(s)) return "LPR";
  if (illegal) return "Illegal entry";
  if (/\boverstay\w*\b|\bvisa (?:had )?expired\b|\bexpired (?:\w+ )?visa\b|\bthereafter illegally present\b|\bremained (?:in the U\.?S\.? )?beyond\b|\bnever left\b|\bauthorized until\b/i.test(s)) return "Visa overstay";
  if (/\bDACA\b|Deferred Action for Childhood Arrivals/i.test(s) && !/\b(?:illegally|unlawfully) entered\b/i.test(s)) return "DACA";
  if (/\bTPS\b|Temporary Protected Status/i.test(s)) return "TPS";
  if (/\bLPR\b|\b(?:lawful|legal) permanent resident|\bpermanent resident\b|\bgreen card\b/i.test(s)) return "LPR";
  if (/\bDACA\b/i.test(s)) return "DACA";
  if (/\basylum\b/i.test(s)) return "Asylum / border release";
  if (/\bcatch(?: and | & )release|\bcaught (?:and|&) released\b|\breleased (?:in)?to the (?:U\.?S\.?|country|United States)\b|\bparoled\b/i.test(s)) {
    return /\bBiden\b/i.test(s) ? "Biden parole / release" : "Asylum / border release";
  }
  if (/\bvisa\b|\bentered (?:the U\.?S\.? |the United States )?legal(?:ly)?\b|\blawfully\b|\bapplied for admission\b|\bport of entry\b/i.test(s)) return "Other";
  return null;
}

/** entryAdmin from the row's own `entered` text: named administration, CHNV, or an unambiguous entry date. */
export function adminFromEntered(entered, dates = enteredEntryDates(entered)) {
  const s = String(entered || "");
  const named = namedEntryAdmin(s);
  if (named) return named;
  if (/\bCHNV\b/i.test(s)) return "Biden";
  const admins = new Set(dates.map(adminForDate).filter(Boolean));
  if (admins.size === 1 && dates.every((d) => adminForDate(d))) return [...admins][0];
  return null;
}

export function yearFromDates(dates) {
  const years = [...new Set(dates.map(yearOf).filter(Boolean))];
  return years.length ? Math.max(...years) : null; // most recent stated entry
}

const OFFICIAL_HOST = /(?:^|\.)(?:gov|mil)$|^www\.myfloridalegal\.com$/i;
const X_HOST = /(?:^|\.)(?:x|twitter)\.com$/i;

/** Source type of a URL: official (.gov/.mil, official agency X accounts), journalist_x (other X posts), else news. */
export function sourceTypeFor(url, row = {}) {
  const u = String(url || row.sourceUrl || "");
  let host = "", path = "";
  try { const p = new URL(u); host = p.hostname; path = p.pathname; } catch { /* not a URL */ }
  if (OFFICIAL_HOST.test(host)) return "official";
  if (X_HOST.test(host)) {
    const handle = path.split("/").filter(Boolean)[0] || "";
    if (/reporter/i.test(String(row.confirmedBy || "")) && (!row.office || handle.toLowerCase() === String(row.office).toLowerCase())) return "journalist_x";
    if (/^(?:BillMelugin_|nicksortor|AliBradleyTV|JennieSTaer)$/i.test(handle)) return "journalist_x";
    return "official";
  }
  if (/^(?:DHS|ICE|DOJ|CBP)/i.test(String(row.confirmedBy || "")) && !host) return "official";
  return "news";
}

export function validateEnrichment(doc, ids = null) {
  const problems = [];
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return ["entry-enrichment.json must be an object"];
  const entries = doc.entries;
  if (!entries || typeof entries !== "object" || Array.isArray(entries)) return ["entry-enrichment.json needs an \"entries\" object"];
  for (const [id, e] of Object.entries(entries)) {
    const at = `entries[${id}]`;
    if (!e || typeof e !== "object") { problems.push(`${at}: not an object`); continue; }
    if (ids && !ids.has(id)) problems.push(`${at}: no live row with this id`);
    if (e.entryMethod != null && !ENTRY_METHODS.includes(e.entryMethod)) problems.push(`${at}: entryMethod ${JSON.stringify(e.entryMethod)} not allowed`);
    if (e.entryAdmin != null && !ENTRY_ADMINS.includes(e.entryAdmin)) problems.push(`${at}: entryAdmin ${JSON.stringify(e.entryAdmin)} not allowed`);
    if (e.entryYear != null && !(Number.isInteger(e.entryYear) && e.entryYear >= 1900 && e.entryYear <= 2100)) problems.push(`${at}: entryYear must be a 4-digit integer`);
    if (!SOURCE_TYPES.includes(e.entrySourceType)) problems.push(`${at}: entrySourceType must be one of ${SOURCE_TYPES.join(" | ")}`);
    if (!isUrl(e.enteredSource)) problems.push(`${at}: enteredSource must be an https URL citing the source`);
    if (e.entered != null && typeof e.entered !== "string") problems.push(`${at}: entered must be text`);
    if (e.entryMethod == null && e.entryAdmin == null && e.entryYear == null && !e.entered) problems.push(`${at}: nothing stated`);
  }
  return problems;
}

const DERIVED = ["entryMethod", "entryAdmin", "entryYear", "entrySourceType", "entryBasis", "entrySourceUrl"];

/** Compute the entry fields for one row. Returns the row (mutated copy) . */
export function applyEntry(row, enrichment) {
  const out = { ...row };
  for (const k of DERIVED) delete out[k];
  // Undo a previous enrichment fill of `entered` only if it is still exactly that fill? No: fills are kept.
  const e = enrichment && enrichment[row.id];
  if (e) {
    if (e.entered && (isBlankEntered(out.entered) || String(out.entered).trim().length < e.entered.trim().length)) out.entered = e.entered.trim();
    if (isUrl(e.enteredSource)) {
      out.entrySourceUrl = e.enteredSource.trim();
      if (!out.enteredSource) out.enteredSource = e.enteredSource.trim();
    }
    if (e.entryMethod) out.entryMethod = e.entryMethod;
    if (e.entryAdmin) out.entryAdmin = e.entryAdmin;
    if (e.entryYear) out.entryYear = e.entryYear;
    out.entrySourceType = e.entrySourceType;
    out.entryBasis = "enrichment";
    return out;
  }
  if (isBlankEntered(row.entered)) return out;
  const method = methodFromEntered(row.entered);
  const dates = enteredEntryDates(row.entered);
  const admin = adminFromEntered(row.entered, dates);
  const year = yearFromDates(dates);
  if (!method && !admin && !year) return out;
  if (method) out.entryMethod = method;
  if (admin) out.entryAdmin = admin;
  if (year) out.entryYear = year;
  const src = isUrl(row.enteredSource) ? row.enteredSource : String(row.sourceUrl || "").trim().split(/\s+/)[0];
  if (isUrl(src)) out.entrySourceUrl = src;
  out.entrySourceType = sourceTypeFor(src, row);
  out.entryBasis = "entered";
  return out;
}

export function applyEntryRows(rows, enrichment) {
  let changed = 0;
  const next = rows.map((r) => {
    const n = applyEntry(r, enrichment);
    if (JSON.stringify(n) !== JSON.stringify(r)) changed++;
    return n;
  });
  return { rows: next, changed };
}

export function loadEnrichment(file = "data/entry-enrichment.json") {
  if (!existsSync(file)) return { entries: {} };
  return JSON.parse(readFileSync(file, "utf8"));
}

export function applyEntryFile(harvest = "data/harvest.json", enrichFile = "data/entry-enrichment.json", { write = true } = {}) {
  const rows = JSON.parse(readFileSync(harvest, "utf8"));
  const doc = loadEnrichment(enrichFile);
  const problems = validateEnrichment(doc, new Set(rows.map((r) => r.id)));
  if (problems.length) return { problems, changed: 0, rows: rows.length };
  const { rows: next, changed } = applyEntryRows(rows, doc.entries || {});
  if (write && changed) writeFileSync(harvest, `${JSON.stringify(next, null, 2)}\n`);
  return { problems: [], changed, ...counts(next) };
}

export function counts(rows) {
  const by = (k) => rows.filter((r) => r[k]).length;
  const tally = (k) => rows.reduce((m, r) => (r[k] ? { ...m, [r[k]]: (m[r[k]] || 0) + 1 } : m), {});
  return {
    rows: rows.length,
    entryMethod: by("entryMethod"),
    entryAdmin: by("entryAdmin"),
    entryYear: by("entryYear"),
    missingEntryMethod: rows.length - by("entryMethod"),
    methods: tally("entryMethod"),
    admins: tally("entryAdmin"),
    basis: tally("entryBasis"),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const harvest = process.env.HARVEST_FILE || "data/harvest.json";
  const enrichFile = process.env.ENTRY_ENRICHMENT_FILE || "data/entry-enrichment.json";
  if (process.argv.includes("--check")) {
    const res = applyEntryFile(harvest, enrichFile, { write: false });
    console.log(JSON.stringify(res));
    process.exit(res.problems.length || res.changed ? 1 : 0);
  }
  const res = applyEntryFile(harvest, enrichFile, { write: !process.argv.includes("--dry") });
  console.log(JSON.stringify(res, null, 1));
  process.exit(res.problems.length ? 1 : 0);
}
