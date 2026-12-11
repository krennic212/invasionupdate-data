import test from "node:test";
import assert from "node:assert/strict";
import { holdReasons, nonCitizenStated, unnegateCitizen } from "./guards.mjs";

// 2026-12-10 daily missed-cases check: "a non-U.S. citizen" is non-citizen wording (Eric Tano Tataw, USAO-MD / OPA Dec 10).
const MD = "Baltimore, Maryland – A non-U.S. citizen and Cameroonian national, living in Gaithersburg, Maryland, pled guilty in federal court, today, to conspiracy to provide material support to armed separatist militias in Cameroon. Eric Tano Tataw, 40, also known as the “Garri Master,” or “master of mutilation,” admitted to raising funds to supply weapons to separatist fighters and calling for the murder, maiming, and kidnapping of civilians.";
const OPA = "Eric Tataw, 40, a non-U.S. citizen from Cameroon living in Gaithersburg, Maryland, pleaded guilty today to conspiracy to provide material support to armed separatist militias in Cameroon.";

test("'non-U.S. citizen' / 'non-United States citizen' states non-citizen status", () => {
  assert.equal(nonCitizenStated(MD), true);
  assert.equal(nonCitizenStated(OPA), true);
  assert.equal(nonCitizenStated("Maria Lopez, a non-United States citizen, was charged."), true);
  assert.deepEqual(holdReasons({ name: "Eric Tano Tataw", sentence: MD, title: "Cameroonian National Pleads Guilty to Providing Material Support", label: "Pleaded guilty" }), []);
});

test("a plain U.S. citizen still blocks; the negation is not invented elsewhere", () => {
  assert.equal(nonCitizenStated("John Smith, a U.S. citizen, was arrested."), false);
  assert.equal(nonCitizenStated("The defendant is a United States citizen."), false);
  assert.ok(holdReasons({ name: "John Smith", sentence: "John Smith, a U.S. citizen, pleaded guilty.", label: "Pleaded guilty" }).includes("not stated to be a non-citizen"));
  // This person's own U.S.-citizen wording still wins even next to a negated phrase about someone else.
  assert.ok(holdReasons({ name: "John Smith", sentence: "John Smith, a U.S. citizen, helped a non-U.S. citizen vote.", label: "Pleaded guilty" }).includes("not stated to be a non-citizen"));
  assert.equal(unnegateCitizen("a non-U.S. citizen"), "a noncitizen");
  assert.equal(unnegateCitizen("a U.S. citizen"), "a U.S. citizen");
});
