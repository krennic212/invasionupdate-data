import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { titleName, titleCountry, buildRow, guardsFor, stateKey, wowOrder } from "./import-wow.mjs";
import { wowProblems } from "./validate-wow.mjs";
import { parsePage } from "./wow-scrape.mjs";

const card = (o = {}) => ({ country: "MEXICO", countryTitle: "Mexico", name: "JOSE ALBERTO MENDOZA", arrested: "San Jose, California", crimes: "Assault, Weapon Offense", gang: "", photo: "/x/wow-mugshot-a.jpg", href: "", ...o });
const REL_UNDATED = { dated: false, url: "https://www.dhs.gov/wow", when: null, picked: "Date not posted", long: "", title: "Arrested: Worst of the Worst" };
const REL_DATED = { dated: true, url: "u", when: "30 Sep 2026", picked: "9/30/2026", long: "Sep 30, 2026", title: "T" };

test("names and countries are title-cased the way the feed writes them", () => {
  assert.equal(titleName("JOSE ALBERTO MENDOZA"), "Jose Alberto Mendoza");
  assert.equal(titleName("MARIA DE LA CRUZ-LOPEZ"), "Maria de la Cruz-Lopez");
  assert.equal(titleName("MIKE O'BRIEN JR"), "Mike O'Brien Jr");
  assert.equal(titleCountry("DEM REP OF THE CONGO"), "Democratic Republic of the Congo");
  assert.equal(titleCountry("EL SALVADOR"), "El Salvador");
});

test("a card with no release link is undated: when null + dateNotPosted, never a read date", () => {
  const { row } = buildRow(card(), REL_UNDATED);
  assert.equal(row.when, null);
  assert.equal(row.dateNotPosted, true);
  assert.match(row.picked, /Date not posted/);
  assert.doesNotMatch(JSON.stringify(row), /2026-11-28|28 Nov 2026/);
  assert.equal(row.photo, "");
  assert.match(row.sourceUrl, /^https:\/\/www\.dhs\.gov\/wow\?combine=JOSE\+ALBERTO\+MENDOZA&field_state_value=California$/);
});

test("a card that links a DHS release keeps that release's date", () => {
  const { row } = buildRow(card(), REL_DATED);
  assert.equal(row.when, "30 Sep 2026");
  assert.equal(row.dateNotPosted, undefined);
});

test("label is always 'As posted' and the non-citizen wording is the page's own", () => {
  const { row, sentence, label } = buildRow(card(), REL_UNDATED);
  assert.equal(label, "As posted");
  assert.match(row.crime, /^As posted: DHS Worst of the Worst lists Jose Alberto Mendoza, a criminal alien from Mexico arrested by ICE in San Jose, California: /);
  assert.deepEqual(guardsFor(card(), row, sentence, label), []);
});

test("guards: crime text about a minor victim is held, a United States origin is held, a place name is held", () => {
  const c1 = card({ crimes: "Procure for Prostitute Who Is a Minor" });
  const b1 = buildRow(c1, REL_UNDATED);
  assert.ok(guardsFor(c1, b1.row, b1.sentence, b1.label).some((w) => /minor/.test(w)));
  const c2 = card({ country: "UNITED STATES", countryTitle: "United States" });
  const b2 = buildRow(c2, REL_UNDATED);
  assert.ok(guardsFor(c2, b2.row, b2.sentence, b2.label).some((w) => /United States/.test(w)));
  const c3 = card({ name: "TEXAS" });
  const b3 = buildRow(c3, REL_UNDATED);
  assert.ok(guardsFor(c3, b3.row, b3.sentence, b3.label).length > 0);
});

test("order: dated newest first, then undated; shard key is the state code", () => {
  const rows = [{ name: "B", when: null, severity: 9 }, { name: "A", when: "1 Jan 2026", severity: 1 }, { name: "C", when: "5 Sep 2026", severity: 1 }, { name: "D", when: null, severity: 50 }];
  assert.deepEqual(rows.sort(wowOrder).map((r) => r.name), ["C", "A", "D", "B"]);
  assert.equal(stateKey("Dallas, TX"), "TX");
  assert.equal(stateKey("Not stated"), "other");
});

test("scraper parses a DHS card", () => {
  const html = `<ul><li class="tabletgrid-col-6 usa-card  show-button"><div><header><h2 class="usa-card__heading">CUBA</h2></header>
  <img loading="lazy" src="/sites/default/files/styles/mugshot/public/wow_mugshots/wow-mugshot-1.jpg?itok=x" width="200" alt="ANA PEREZ" />
  <div class="usa-card__crime"><div class="label usa-label">Crimes: </div> Burglary, Larceny</div>
  <div class="usa-card__location"><div class="label usa-label"> Arrested: </div>Tampa,&nbsp;Florida</div>
  <div class="usa-card_name"><div class="label usa-label">Name: </div>ANA PEREZ</div></div></li></ul>`;
  const [c] = parsePage(html);
  assert.equal(c.country, "CUBA"); assert.equal(c.name, "ANA PEREZ"); assert.equal(c.arrested, "Tampa, Florida"); assert.equal(c.crimes, "Burglary, Larceny");
  assert.equal(c.photo, "/sites/default/files/styles/mugshot/public/wow_mugshots/wow-mugshot-1.jpg");
});

function fixture(rows, tweak = (m) => m) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wow-"));
  fs.mkdirSync(path.join(dir, "wow"));
  const by = {};
  for (const r of rows) (by[stateKey(r.city)] ||= []).push(r);
  const shards = {};
  for (const [k, v] of Object.entries(by)) { const t = JSON.stringify(v); fs.writeFileSync(path.join(dir, "wow", `${k}.json`), t); shards[k] = { rows: v.length, bytes: Buffer.byteLength(t) }; }
  const idx = JSON.stringify({ fields: [], rows: rows.map((r) => [r.id, r.name, r.origin, r.city, stateKey(r.city), r.when ? 1 : 0]) });
  fs.writeFileSync(path.join(dir, "wow-index.json"), idx);
  const dated = rows.filter((r) => r.when).length;
  fs.writeFileSync(path.join(dir, "wow-meta.json"), JSON.stringify(tweak({ rows: rows.length, dated, dateNotPosted: rows.length - dated, shards, indexBytes: Buffer.byteLength(idx) })));
  return dir;
}
const good = (o = {}) => { const { row } = buildRow(card({ name: "ANA PEREZ", arrested: "Dallas, Texas" }), REL_UNDATED); return { ...row, id: "dhs-undated-ana-perez", ...o }; };

test("validate-wow: a clean feed passes", () => {
  assert.deepEqual(wowProblems(fixture([good(), good({ id: "dhs-undated-b", name: "Bo Diaz", sourceUrl: "https://www.dhs.gov/wow?combine=BO+DIAZ&field_state_value=Texas" })])), []);
});

test("validate-wow: fake read date, photo, Convicted label, wrong shard, duplicate id and meta mismatch are all caught", () => {
  const p = (rows, tweak) => wowProblems(fixture(rows, tweak)).join("\n");
  assert.match(p([good({ when: "28 Nov 2026" })]), /bad date or dateNotPosted/);
  assert.match(p([good({ when: null, dateNotPosted: false })]), /undated row needs/);
  assert.match(p([good({ photo: "https://x/y.jpg" })]), /photo must be empty/);
  assert.match(p([good({ crime: "Convicted: x" })]), /label must be "As posted"/);
  assert.match(p([good({ origin: "United States" })]), /no usable origin/);
  assert.match(p([good(), good()]), /duplicate id/);
  assert.match(p([good({ sourceUrl: "https://x.com/a/status/1" })]), /deep link/);
  assert.match(p([good()], (m) => ({ ...m, rows: 5 })), /counts/);
});

test("validate-wow: same id as a harvest or review row is rejected", () => {
  const dir = fixture([good()]);
  assert.match(wowProblems(dir, { harvest: [{ id: "dhs-undated-ana-perez", name: "x" }] }).join("\n"), /also used in harvest/);
});
