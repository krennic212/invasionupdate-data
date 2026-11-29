#!/usr/bin/env node
/**
 * Geocode the places on DHS WoW cards that scripts/city-geo.json does not know yet.
 * Nominatim at 1 request / second (scripts/geo.mjs makeGeocoder), cached into scripts/city-geo.json and city-geo-misses.json.
 * Input: a JSON array of rows (default /workspace/iu-wow/dryrun/rows.json) or "City, ST" strings; only rows without lat/lon are used.
 * Saves the caches every 40 places, so an interrupted run loses nothing.
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fillGeo, makeGeocoder, serializeTable } from "./geo.mjs";

const GEO = new URL("./city-geo.json", import.meta.url), MISS = new URL("./city-geo-misses.json", import.meta.url);
const file = process.argv[2] || "/workspace/iu-wow/dryrun/rows.json";
const rows = JSON.parse(readFileSync(file, "utf8"));
const cities = [...new Set(rows.filter((r) => typeof r === "string" || (r.lat == null || r.lon == null)).map((r) => (typeof r === "string" ? r : r.city)))].filter(Boolean);
const table = JSON.parse(readFileSync(GEO, "utf8"));
const misses = existsSync(MISS) ? JSON.parse(readFileSync(MISS, "utf8")) : {};
const geocoder = makeGeocoder();
let found = 0, missed = 0, calls = 0;
const save = () => {
  writeFileSync(GEO, serializeTable(table));
  writeFileSync(MISS, `${JSON.stringify(Object.fromEntries(Object.keys(misses).sort().map((k) => [k, misses[k]])), null, 2)}\n`);
};
for (let i = 0; i < cities.length; i += 40) {
  const chunk = cities.slice(i, i + 40).map((city, j) => ({ id: `c${i + j}`, name: city, city }));
  const res = await fillGeo(chunk, { table, misses, geocoder });
  found += res.report.fromGeocoder.length; missed += res.report.stillMissing.length;
  save();
  console.log(JSON.stringify({ done: Math.min(i + 40, cities.length), of: cities.length, found, missed, calls: geocoder.calls() }));
}
console.log(JSON.stringify({ places: cities.length, found, missed, calls: geocoder.calls() }));
