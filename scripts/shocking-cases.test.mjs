import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("shocking cases: curated entries have a title, unique ids, headlines, and reasons", () => {
  const d = JSON.parse(readFileSync(new URL("../data/shocking-cases.json", import.meta.url), "utf8"));
  assert.equal(typeof d.title, "string");
  assert.ok(d.title.trim());
  assert.ok(Array.isArray(d.cases));
  const ids = new Set();
  for (const e of d.cases) {
    for (const k of ["id", "headline", "reason"]) assert.ok(typeof e[k] === "string" && e[k].trim(), k + " missing");
    assert.ok(!ids.has(e.id), "duplicate id " + e.id);
    ids.add(e.id);
  }
});

test("shocking cases: the Pages workflow publishes the curated file", () => {
  const y = readFileSync(new URL("../.github/workflows/hourly-harvest.yml", import.meta.url), "utf8");
  const line = y.split("\n").find((l) => l.includes("run: mkdir -p _site/photos"));
  assert.ok(line && line.includes("data/shocking-cases.json"));
});
