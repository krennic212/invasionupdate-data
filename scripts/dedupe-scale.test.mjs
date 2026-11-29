import test from "node:test";
import assert from "node:assert/strict";
import { dedupeRows, urlKey, findLikelyDuplicates, leadingGivenNameVariant, countryKey } from "./dedupe.mjs";
import { nameKey } from "./rules.mjs";

test("dhs.gov/wow deep links: the query is part of the identity (same name in two states stays two rows)", () => {
  const base = { when: "1 Oct 2026", photo: "" };
  const a = { ...base, name: "Kiet Nguyen", sourceUrl: "https://www.dhs.gov/wow?combine=KIET+NGUYEN&field_state_value=Texas" };
  const b = { ...base, name: "Kiet Nguyen", sourceUrl: "https://www.dhs.gov/wow?combine=KIET+NGUYEN&field_state_value=Ohio" };
  assert.equal(dedupeRows([a, b]).rows.length, 2);
  assert.equal(dedupeRows([a, { ...a }]).rows.length, 1);
  assert.notEqual(urlKey(a.sourceUrl), urlKey(b.sourceUrl));
});

test("urlKey still ignores the query on every other page", () => {
  assert.equal(urlKey("https://www.justice.gov/usao-mn/pr/x?foo=1"), urlKey("https://www.justice.gov/usao-mn/pr/x"));
  assert.equal(urlKey("https://www.dhs.gov/news/2026/09/30/a?x=1"), urlKey("https://www.dhs.gov/news/2026/09/30/a"));
});

// The original all-pairs version, kept here as the reference.
const fold = (n) => String(n || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/['’`]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
function brute(rows) {
  const flat = rows.map((r) => ({ row: r, name: nameKey(r.name), country: countryKey(r) })).filter((f) => f.name);
  const out = [];
  const src = (r) => String(r?.sourceUrl || "").trim().toLowerCase();
  for (let i = 0; i < flat.length; i++) for (let j = i + 1; j < flat.length; j++) {
    const a = flat[i], b = flat[j];
    let ok = false;
    if (a.name === b.name) { ok = !(a.row.duplicateOf || b.row.duplicateOf) && !(src(a.row) && src(a.row) === src(b.row)) && !(a.country && b.country && a.country !== b.country); }
    else if (fold(a.row.name) && fold(a.row.name) === fold(b.row.name)) ok = true;
    else ok = Boolean(a.country && a.country === b.country && leadingGivenNameVariant(a.row.name, b.row.name));
    if (ok) out.push([a.row.id, b.row.id].sort().join("|"));
  }
  return out.sort();
}

test("bucketed likely-duplicate search finds exactly the pairs the all-pairs search finds", () => {
  const given = ["Jose", "Juan", "Maria", "Jose Luis", "Carlos", "D'Angelo", "Dangelo", "Nguyen", "O'Brien", "Obrien"];
  const last = ["Garcia", "Lopez-Rivera", "Lopez Rivera", "Perez", "Nguyen", "O'Brien", "Obrien", "Brien"];
  const countries = ["Mexico", "Honduras", "", "Cuba"];
  const rows = [];
  let seed = 7; const rnd = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  for (let i = 0; i < 400; i++) rows.push({ id: `r${i}`, name: `${given[rnd(given.length)]} ${last[rnd(last.length)]}`, origin: countries[rnd(countries.length)], sourceUrl: `https://x.com/a/status/${rnd(250)}`, duplicateOf: rnd(40) === 0 ? "z" : undefined });
  const got = findLikelyDuplicates([{ file: "a", rows: rows.slice(0, 200) }, { file: "b", rows: rows.slice(200) }]).map((p) => [p.a.id, p.b.id].sort().join("|")).sort();
  assert.deepEqual(got, brute(rows));
  assert.ok(got.length > 50);
});
