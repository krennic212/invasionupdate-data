import test from "node:test";
import assert from "node:assert/strict";
import { holdReasons, futureDeportationFor, prosecutedAbroadFor } from "./guards.mjs";
import { extractPeople } from "./parse.mjs";

const NC = "not stated to be a non-citizen";
const SC = "FLORENCE, S.C. – Rafael Contreras Ramos, 40, of Mexico, was sentenced to 14 years in federal prison after pleading guilty to conspiring to distribute controlled substances.";
const SC_DEP = "Contreras will be deported to Mexico following completion of his sentence.";

test("'<Surname> will be deported to <Country>' states non-citizen status (D.S.C. Dec 4, 2026, Contreras Ramos)", () => {
  assert.ok(futureDeportationFor("Rafael Contreras Ramos", `${SC} ${SC_DEP}`));
  assert.ok(!holdReasons({ name: "Rafael Contreras Ramos", sentence: `${SC} ${SC_DEP}`, label: "Convicted" }).includes(NC));
  const hits = extractPeople([`${SC} ${SC_DEP}`]);
  assert.deepEqual(hits.map((h) => [h.name, h.origin]), [["Rafael Contreras Ramos", "Mexico"]]);
});

test("'will face deportation / removal to <Country>' counts; 'He will be deported' only with one named person", () => {
  assert.ok(futureDeportationFor("Sabino Diaz-Silva", "Sabino Diaz-Silva, 63, was sentenced. Diaz-Silva will face deportation to Mexico once his sentence is completed."));
  assert.ok(futureDeportationFor("Jane Roe Doe", "Jane Roe Doe, 30, was sentenced. Doe will face removal to Honduras."));
  assert.ok(futureDeportationFor("Angel Cano-Meza", "Angel Cano-Meza, 36, was sentenced to time served. He will be deported to Mexico."));
  assert.ok(!futureDeportationFor("Angel Cano-Meza", "Angel Cano-Meza, 36, and Luis Perez Soto, 40, were sentenced. He will be deported to Mexico."));
});

test("still not enough: no country, could/may wording, another person's deportation, U.S.-citizen wording", () => {
  assert.ok(!futureDeportationFor("Rafael Contreras Ramos", `${SC} Contreras will be deported following his sentence.`));
  assert.ok(!futureDeportationFor("Rafael Contreras Ramos", `${SC} Contreras could be deported to Mexico.`));
  assert.ok(!futureDeportationFor("Rafael Contreras Ramos", `${SC} Lopez will be deported to Mexico.`));
  assert.ok(!futureDeportationFor("Rafael Contreras Ramos", `${SC} Contreras, a U.S. citizen, will be deported to Mexico.`));
  // Krennic policy 2026-12-31: nationality-wording-only ("of Mexico") now counts on its own.
  assert.ok(!holdReasons({ name: "Rafael Contreras Ramos", sentence: SC, label: "Convicted" }).includes(NC));
});

test("other guards still apply to a 'will be deported' row (minor, stage, at large)", () => {
  const s = "John Paul Doe, 16, was charged with robbery. Doe will be deported to Mexico.";
  assert.ok(holdReasons({ name: "John Paul Doe", sentence: s, label: "Charged" }).includes("possible minor / juvenile"));
  const c = "John Paul Doe, 30, was charged with robbery. Doe will be deported to Mexico.";
  assert.ok(holdReasons({ name: "John Paul Doe", sentence: c, label: "Convicted" }).some((r) => r.startsWith("stage")));
  const a = "John Paul Doe, 30, was charged with robbery and remains at large. Doe will be deported to Mexico.";
  assert.ok(holdReasons({ name: "John Paul Doe", sentence: a, label: "Charged" }).includes("suspect described as still at large"));
});

const CI = "The government of Côte d’Ivoire does not extradite its own citizens, so the Ivorian defendants have been or will be prosecuted in their own country under Ivorian cybercrime statutes.";
const P1 = "In September 2025, Rodrigue Herbert Koffi was arrested by Ivorian law enforcement. Additionally, Ivorian law enforcement arrested and prosecuted Bali Jean Michel Daboue and Diawara Mohamed Dit Douba, who were part of Koffi’s sextortion network. On July 24, 2026 all three men were sentenced to 10 years in prison in Cote d’Ivoire.";
const P3 = "On April 29, 2025, Ivorian law enforcement arrested Alfred Kassi. Additionally, Ivorian law enforcement arrested Oumarou Ouédraogo, a money launderer, as well as Moussa Diaby and Oumar Cisse, who were part of Kassi’s sextortion network and admitted to their own sextortion crimes. On Oct. 22, Kassi, Diaby, and Cisse were each sentenced to 20 years in prison in Cote d’Ivoire. Ouedraogo was sentenced to 10 years in prison.";

test("people prosecuted in their own country (OPA Dec 4, 2026, Côte d'Ivoire) are listed", () => {
  for (const n of ["Rodrigue Herbert Koffi", "Bali Jean Michel Daboue", "Diawara Mohamed Dit Douba"]) {
    assert.equal(prosecutedAbroadFor(n, P1, CI), "Ivory Coast", n);
    assert.deepEqual(holdReasons({ name: n, sentence: P1, releaseText: CI, label: "Convicted" }), [], n);
  }
  for (const n of ["Alfred Kassi", "Oumarou Ouédraogo", "Moussa Diaby", "Oumar Cisse"]) assert.equal(prosecutedAbroadFor(n, P3, CI), "Ivory Coast", n);
  const mory = "On Oct. 10, Ivorian law enforcement arrested Doumbia Mory as the person allegedly responsible for [the victim’s] death.";
  assert.equal(prosecutedAbroadFor("Doumbia Mory", mory, CI), "Ivory Coast");
  // Arrested only: never shown as convicted.
  assert.ok(holdReasons({ name: "Doumbia Mory", sentence: mory, releaseText: CI, label: "Convicted" }).some((r) => r.startsWith("stage")));
});

test("prosecuted-abroad rule stays narrow", () => {
  const usAccomplice = "A U.S.-based accomplice, Jonathan Kassi (unrelated to Alfred Kassi), was convicted in 2023 in a California State Court and sentenced to 18 months in prison.";
  assert.equal(prosecutedAbroadFor("Jonathan Kassi", usAccomplice, CI), "");
  assert.equal(prosecutedAbroadFor("Jonathan Kassi", `${P3} ${usAccomplice}`, CI), "");
  // No "does not extradite its own citizens" sentence -> nothing.
  assert.equal(prosecutedAbroadFor("Rodrigue Herbert Koffi", P1, ""), "");
  // Extradited to the U.S. is not prosecuted abroad.
  const ng = "In August 2026, Adebola Festus Adekunle, 26, of Lagos, Nigeria, was extradited to the United States from Nigeria to face prosecution.";
  assert.equal(prosecutedAbroadFor("Adebola Festus Adekunle", ng, CI), "");
  // U.S.-citizen wording wins.
  assert.equal(prosecutedAbroadFor("Rodrigue Herbert Koffi", `${P1} Koffi is a U.S. citizen.`, CI), "");
});
