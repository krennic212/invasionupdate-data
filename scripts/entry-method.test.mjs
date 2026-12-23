import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  methodFromEntered, adminFromEntered, enteredEntryDates, yearFromDates, adminForDate, applyEntry, applyEntryRows,
  validateEnrichment, sourceTypeFor, ENTRY_METHODS, ENTRY_ADMINS, counts,
} from "./entry-method.mjs";

const m = (s) => methodFromEntered(s);
const adm = (s) => adminFromEntered(s);
const yr = (s) => yearFromDates(enteredEntryDates(s));

test("entry method from the row's own entered text, only when unambiguous", () => {
  assert.equal(m("Visa overstay, as posted."), "Visa overstay");
  assert.equal(m("LPR as posted. LPR is not illegally present."), "LPR");
  assert.equal(m("DACA as posted."), "DACA");
  assert.equal(m("Former TPS recipient, as posted."), "TPS");
  assert.equal(m("Previously removed; reentry date not stated, as posted."), "Prior removal / reentry");
  assert.equal(m("Previously deported four times; reentry date not stated, as posted."), "Prior removal / reentry");
  assert.equal(m("Entered illegally May 2023, as posted."), "Illegal entry");
  assert.equal(m("Illegally entered at an unknown date and location; granted DACA in March 2015 (as posted)"), "Illegal entry");
  assert.equal(m("Entered illegally through Arizona September 2015; Border Patrol arrest then released (Obama administration). Final removal order 9/3/2019 (DOJ immigration judge)."), "Illegal entry");
  assert.equal(m("Entered the country illegally as a gotaway, as posted."), "Gotaway");
  assert.equal(m("Caught and released at the border in El Paso, TX by the Biden administration in May 2021, as posted."), "Biden parole / release");
  assert.equal(m("Refugee as posted."), "Other");
  assert.equal(m("Mexican national, as posted; presence not stated."), null);
  assert.equal(m("Not stated"), null);
  assert.equal(m("Not stated (DOJ: suspected illegal alien from Mexico)"), null);
});

test("entry year and administration only from an unambiguous entry date or named administration", () => {
  assert.equal(yr("Entered illegally May 2023, as posted."), 2023);
  assert.equal(adm("Entered illegally May 2023, as posted."), "Biden");
  assert.equal(adm("Entered illegally 2016, as posted."), "Obama");
  assert.equal(adm("Entered illegally 2019, as posted."), "Trump");
  assert.equal(adm("Entered illegally August 2025, as posted."), "Trump");
  // bare inauguration years straddle two administrations: never guessed
  for (const y of [2001, 2009, 2017, 2021, 2025]) assert.equal(adm("Entered illegally " + y + ", as posted."), null, String(y));
  assert.equal(yr("Entered illegally 2021, as posted."), 2021);
  assert.equal(adminForDate("January 2021"), null);
  assert.equal(adminForDate("February 2021"), "Biden");
  // removal dates never set the entry year / administration
  assert.equal(yr("Previously removed June 4, 2010; illegally reentered, date not stated, as posted."), null);
  assert.equal(adm("Previously removed January 2025; reentry date not stated, as posted."), null);
  // LPR grant dates are not entry dates
  assert.equal(yr("LPR since November 2024, as posted. LPR is not illegally present."), null);
  // a release after the entry is not the entry
  assert.equal(yr("Entered Sept 2016, removed Oct 2016; removed again March 2017; entered a third time Oct 2021 and released June 2022, as posted."), 2021);
  assert.equal(adm("Entered Sept 2016, removed Oct 2016; removed again March 2017; entered a third time Oct 2021 and released June 2022, as posted."), null);
  // named administration tied to the entry / release
  assert.equal(adm("Released into the U.S. under the Biden administration, as posted."), "Biden");
  assert.equal(yr("Caught and released at the border in El Paso, TX by the Biden administration in May 2021, as posted."), 2021);
  assert.equal(adm("Illegally entered through California in December 2015 while under 18; released by the Obama administration (as posted)"), "Obama");
});

test("enrichment overrides the parser, fills a blank entered, and needs a cited https URL", () => {
  const row = { id: "x-1-a", name: "A", entered: "Not stated", sourceUrl: "https://x.com/DHSgov/status/1", confirmedBy: "DHS" };
  const enr = { "x-1-a": { entryMethod: "CHNV parole", entryAdmin: "Biden", entryYear: 2023, entered: "CHNV parole, 2023 (ICE)", enteredSource: "https://www.ice.gov/news/x", entrySourceType: "official" } };
  const out = applyEntry(row, enr);
  assert.equal(out.entered, "CHNV parole, 2023 (ICE)");
  assert.equal(out.entryMethod, "CHNV parole");
  assert.equal(out.entryBasis, "enrichment");
  assert.equal(out.entrySourceUrl, "https://www.ice.gov/news/x");
  assert.equal(out.enteredSource, "https://www.ice.gov/news/x");
  // an existing enteredSource quote is kept
  const q = applyEntry({ ...row, enteredSource: "Quoted sentence." }, enr);
  assert.equal(q.enteredSource, "Quoted sentence.");
  // idempotent
  assert.deepEqual(applyEntry(out, enr), out);
  const doc = { entries: { "x-1-a": { ...enr["x-1-a"], enteredSource: "ice.gov" } } };
  assert.ok(validateEnrichment(doc).some((p) => /https URL/.test(p)));
  assert.ok(validateEnrichment({ entries: { "x-1-a": { ...enr["x-1-a"], entryMethod: "Nope" } } }).length);
  assert.ok(validateEnrichment({ entries: { missing: enr["x-1-a"] } }, new Set(["x-1-a"])).length);
  assert.deepEqual(validateEnrichment({ entries: enr }, new Set(["x-1-a"])), []);
});

test("rows with entered Not stated and no enrichment get no entry fields; stale fields are cleared", () => {
  const out = applyEntry({ id: "a", entered: "Not stated", entryMethod: "LPR", entryBasis: "entered" }, {});
  assert.equal("entryMethod" in out, false);
  assert.equal("entryBasis" in out, false);
});

test("source type", () => {
  assert.equal(sourceTypeFor("https://www.justice.gov/x", {}), "official");
  assert.equal(sourceTypeFor("https://x.com/EROBoston/status/1", { confirmedBy: "ICE" }), "official");
  assert.equal(sourceTypeFor("https://x.com/BillMelugin_/status/1", { confirmedBy: "Reporter (@BillMelugin_)", office: "BillMelugin_" }), "journalist_x");
  assert.equal(sourceTypeFor("https://www.foxnews.com/x", {}), "news");
});

test("live harvest.json: entry fields are current, valid, and every row kept", () => {
  const rows = JSON.parse(readFileSync(new URL("../data/harvest.json", import.meta.url), "utf8"));
  const doc = JSON.parse(readFileSync(new URL("../data/entry-enrichment.json", import.meta.url), "utf8"));
  assert.deepEqual(validateEnrichment(doc, new Set(rows.map((r) => r.id))), []);
  const { rows: next, changed } = applyEntryRows(rows, doc.entries || {});
  assert.equal(changed, 0, "run node scripts/entry-method.mjs");
  assert.equal(next.length, rows.length);
  for (const r of rows) {
    if (r.entryMethod) assert.ok(ENTRY_METHODS.includes(r.entryMethod), r.id + ": " + r.entryMethod);
    if (r.entryAdmin) assert.ok(ENTRY_ADMINS.includes(r.entryAdmin), r.id + ": " + r.entryAdmin);
    if (r.entryYear) assert.ok(Number.isInteger(r.entryYear));
    if (/^not stated/i.test(r.entered) && !(doc.entries || {})[r.id]) assert.equal(r.entryMethod, undefined, r.id);
  }
  assert.ok(counts(rows).rows > 3000);
});
