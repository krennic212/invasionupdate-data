import test from "node:test";
import assert from "node:assert/strict";
import { nonCitizenStated, nonCitizenStatedFor } from "./guards.mjs";

test("possessive / impersonation victim wording is not the defendant's own citizenship (usao-ma Nov 30, 2026)", () => {
  assert.equal(nonCitizenStated("BOSTON – An illegal alien from the Dominican Republic who has been unlawfully residing in Boston pleaded guilty on Nov. 19, 2026 to stealing a U.S. citizen’s identity and using it to fraudulently obtain benefits."), true);
  assert.equal(nonCitizenStated("Gonzalez Melo, a citizen and national of the Dominican Republic, has been impersonating a U.S. citizen for more than 20 years."), true);
  assert.equal(nonCitizenStatedFor("Oscar Gonzalez Melo", "Oscar Gonzalez Melo, 60, pleaded guilty. Gonzalez Melo, a citizen and national of the Dominican Republic, has been impersonating a U.S. citizen for more than 20 years."), true);
});

test("own U.S.-citizen wording still blocks", () => {
  assert.equal(nonCitizenStated("John Doe, a U.S. citizen, used a U.S. citizen’s identity to vote."), false);
  assert.equal(nonCitizenStated("Jane Roe, 40, a naturalized U.S. citizen, was impersonating a U.S. citizen."), false);
  assert.equal(nonCitizenStated("He stole a U.S. citizen’s identity."), false); // no non-citizen wording at all
});
