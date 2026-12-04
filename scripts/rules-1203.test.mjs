import test from "node:test";
import assert from "node:assert/strict";
import { holdReasons, titleNationalStated } from "./guards.mjs";

const LIST = "Charges are pending against the co-defendants: Kenet Barahona Salmeron, 36; Hector Geovany Perez, 45; Jose Alexander Rodriguez Murcia, 58; and Nancy Elizabeth Linares Alvarenga, 35, who have pleaded not guilty. Each is a Honduran national residing in Southern California.";
const NC = "not stated to be a non-citizen";

test("collective 'Each is a <Demonym> national' closing a ;-list covers every listed defendant (E.D. Cal. Dec 3, 2026)", () => {
  for (const n of ["Kenet Barahona Salmeron", "Hector Geovany Perez", "Jose Alexander Rodriguez Murcia", "Nancy Elizabeth Linares Alvarenga"])
    assert.ok(!holdReasons({ name: n, sentence: LIST, label: "Charged" }).includes(NC), n);
});

test("collective sentence with U.S.-citizen wording never counts", () => {
  const s = LIST.replace("Each is a Honduran national residing in Southern California.", "Each is a U.S. citizen residing in Southern California.");
  for (const n of ["Kenet Barahona Salmeron", "Hector Geovany Perez"]) assert.ok(holdReasons({ name: n, sentence: s, label: "Charged" }).includes(NC), n);
  const s2 = LIST.replace("Each is a Honduran national residing in Southern California.", "Each is a resident of Southern California.");
  assert.ok(holdReasons({ name: "Hector Geovany Perez", sentence: s2, label: "Charged" }).includes(NC));
});

test("ALL-CAPS single-defendant title '<DEMONYM> NATIONAL' reads like the title-case form (M.D. La. Dec 3, 2026)", () => {
  const sentence = "Wei-Chung Lo, age 27, of Taipei City, Taiwan, was sentenced to 16 months in federal prison following his conviction for making false statements to federal agents.";
  assert.ok(!holdReasons({ name: "Wei-Chung Lo", sentence, title: "TAIWANESE NATIONAL SENTENCED TO 16 MONTHS IN FEDERAL PRISON FOR LYING TO FEDERAL AGENTS", label: "Convicted", singleDefendant: true }).includes(NC));
  assert.equal(titleNationalStated("FORMER AIR NATIONAL GUARD MEMBER SENTENCED"), false);
  assert.equal(titleNationalStated("AMERICAN NATIONAL SENTENCED"), false);
  assert.equal(titleNationalStated("NATURALIZED MEXICAN NATIONAL SENTENCED"), false);
});
