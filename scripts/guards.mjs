/**
 * Hard guard rules. They hold even when AUTO_APPROVE is "true": a row that trips
 * any of them is written with status "pending" and a holdReason, and the site
 * does not show it until a person approves it.
 *
 *  1. minor     - the release indicates the person is a minor / juvenile.
 *  2. stage     - the label would say Convicted (or Removed) but the source's own wording for
 *                 this person is only charged / indicted / arrested. The stage is never escalated.
 *  3. at-large  - the person is described as a suspect still at large / not yet in custody.
 *  4. status    - the sentence does not state the person is a non-citizen (denaturalized, or deported,
 *                 anywhere in the sentence or post/release text also counts; Krennic 2026-10-16 / 2026-10-19).
 *  5. place     - the "name" is a place (state, city-geo city, "City, State", County, or the
 *                 release headline's "in <Place>"), not a person. Covers every writer (release
 *                 harvest, X scan picks, pending intake).
 */
import { stripPriors, CONVICT_WORDS, CHARGE_WORDS, isPlaceName, NOT_NAME, WILL_DEPORT } from "./parse.mjs";
import { suspiciousName } from "./names.mjs";
import { DEMONYMS, COUNTRIES } from "./country.mjs";

const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function isMinor(name, sentence, title = "") {
  const s = String(sentence || "");
  const age = s.match(new RegExp(`${esc(name)},\\s+(\\d{1,2}),`));
  if (age && Number(age[1]) < 18) return true;
  if (new RegExp(`${esc(name)},\\s+(?:a|an)\\s+(?:\\w+[\\s-]+){0,3}?(?:minor|juvenile|teen|teenager|boy|girl|child)\\b`, "i").test(s)) return true;
  if (/\b(\d{1,2})[- ]year[- ]old\b/i.test(s)) {
    const n = Number(s.match(/\b(\d{1,2})[- ]year[- ]old\b/i)[1]);
    if (n < 18 && new RegExp(`${esc(name)}[^.]{0,40}\\b${n}[- ]year[- ]old`, "i").test(s)) return true;
  }
  if (/\bjuvenile\b|\bunaccompanied (alien )?(child|children|minor)\b|\bas a minor\b|\bwhile a minor\b|\b(is|was) a minor\b/i.test(s)) return true;
  if (/\b(juvenile|teen|teenager|minor) (alien|suspect|defendant|offender|national)\b/i.test(title)) return true;
  return false;
}

/** Label must not be a later stage than the source's own words for this person. */
export function stageOk(label, sentence, title = "") {
  const s = stripPriors(sentence);
  const t = stripPriors(title);
  if (label === "Convicted") {
    if (CONVICT_WORDS.test(s)) return true;
    // No conviction word in the sentence: only a conviction-only title may carry it.
    return !CHARGE_WORDS.test(s) && CONVICT_WORDS.test(t) && !CHARGE_WORDS.test(t);
  }
  if (label === "Pleaded guilty") {
    if (CONVICT_WORDS.test(s)) return true;
    return !CHARGE_WORDS.test(s) && CONVICT_WORDS.test(t) && !CHARGE_WORDS.test(t);
  }
  if (label === "Removed") {
    if (/\b(removed|deported|repatriated)\b/i.test(s)) return true;
    return !CHARGE_WORDS.test(s) && !CONVICT_WORDS.test(s) && /\b(deports|removes|deported|removed)\b/i.test(t) && !CHARGE_WORDS.test(t);
  }
  return true;
}

// Krennic 2026-11-06: "on the loose" (ICE wording) holds like "at large".
const AT_LARGE_STRONG = /\bat[- ]large\b|\bon the loose\b|\bstill on the run\b|\bremains? (a )?fugitive\b|\bstill (being )?sought\b|\b(has|have) not (yet )?been (arrested|apprehended|located|found)\b|\bnot yet (been )?(arrested|apprehended|located)\b|\bwhereabouts (?:are|is|remain|remains) (?:still )?unknown\b|\bunknown whereabouts\b|\binformation (?:about|on|regarding) (?:his|her|their) whereabouts\b|\bdo not attempt to apprehend\b/i;
const AT_LARGE_SENTENCE = /\bon the run\b|\bescaped\b|\bfled\b/i;

/** Sentence: strong or weak wording. Rest of the release: strong wording only (fail-safe: holds the whole release). */
// ICE jargon: an "at-large arrest / at-large targeted enforcement (action) / at-large operation" is an arrest made out in
// the community, not a fugitive (Krennic 2026-10-16). Strip it before testing; real fugitive wording still holds.
// Also ICE community-arrest phrasing: "arrested him/her at large" / "arrested <name> at-large" (Krennic 2026-10-19).
const AT_LARGE_JARGON = /\bat[- ]large\s+(?:(?:targeted\s+)?(?:enforcement\s+)?(?:arrests?|actions?|operations?|enforcement)|targeted\s+(?:enforcement|arrests?|operations?)(?:\s+(?:actions?|operations?))?)|\barrested\s+(?:him|her|them)\s+at[- ]large|\barrested(?:\s+\S+){0,6}\s+at[- ]large\b/gi;
const dejargon = (t) => String(t || "").replace(AT_LARGE_JARGON, " ");

export function atLarge(sentence, releaseText = "", name = "") {
  sentence = dejargon(sentence); releaseText = dejargon(releaseText);
  return AT_LARGE_STRONG.test(sentence) || AT_LARGE_SENTENCE.test(sentence) || releaseAtLargeFor(name, releaseText);
}

/**
 * Krennic 2026-10-31: strong at-large wording elsewhere in the release holds THIS person only when that sentence
 * names them (full name or surname). "Marianny Lucia Lopez-Torres and Frandy Aragon-Diaz are at large." does not
 * hold their sentenced co-defendants.
 * Krennic 2026-11-17: a pronoun / nameless at-large sentence ("He is currently at large.", "He currently remains
 * at large.") holds only the nearest preceding named person, not everyone else on the same DHS page. With no name
 * (old callers) the whole release still holds everyone.
 */
const PERSONISH = /\b[A-ZÁÉÍÓÚÑÜ][a-záéíóúñü'’]+(?:-[A-ZÁÉÍÓÚÑÜ][a-záéíóúñü'’]+)?(?:\s+(?:(?:de|del|de la|la|los|y|van|von|da|dos)\s+)?[A-ZÁÉÍÓÚÑÜ][a-záéíóúñü'’]+(?:-[A-ZÁÉÍÓÚÑÜ][a-záéíóúñü'’]+)?){1,4}\b/g;
// Places / agencies that PERSONISH can also match ("San Diego Central Jail") are not a person antecedent.
const NOT_PERSON_ANTECEDENT = /\b(?:Jail|Prison|Penitentiary|Detention|Hospital|Clinic|Department|Police|Sheriff|Office|Offices|County|Court|District|City|State|University|College|School|Center|Centre|Agency|Bureau|Service|Facility|Complex|Island|Heights|Gang|Politicians?|Governor|Secretary|Image|Authorities)\b/;
const ANON_NAME_SKIP = /^(?:Anyone|Any|Those|They|He|She|His|Her|Both|All|Two|Three|Four|Five|Six)\b/;
const PRONOUN_AT_LARGE = /^(?:He|She|They|This (?:man|woman|person|defendant|suspect|alien|individual|felon)|The (?:defendant|suspect|alien|individual))\b/i;
function namedPeopleIn(s) {
  return (String(s).match(PERSONISH) || []).filter((x) => !NOT_NAME.test(x) && !NOT_PERSON_ANTECEDENT.test(x) && !ANON_NAME_SKIP.test(x) && !isPlaceName(x));
}
function releaseAtLargeFor(name, releaseText) {
  const n = String(name || "").trim();
  if (!n) return AT_LARGE_STRONG.test(releaseText);
  const last = n.split(/\s+/).slice(-1)[0];
  const parts = [n, last, ...last.split("-").filter((x) => x.length > 2)];
  const mine = new RegExp(`(?<![\\p{L}])(?:${parts.map(esc).join("|")})(?![\\p{L}])`, "iu");
  const sents = String(releaseText || "").split(/(?<=[.!?])\s+(?=[“"(]?[A-Z0-9])/);
  for (let i = 0; i < sents.length; i++) {
    const s = sents[i];
    if (!AT_LARGE_STRONG.test(s)) continue;
    if (mine.test(s)) return true;
    const others = namedPeopleIn(s);
    if (others.length) continue;
    // Pronoun at-large: attach to the nearest preceding named person only, never to the whole page.
    if (PRONOUN_AT_LARGE.test(s.trim())) {
      for (let j = i - 1; j >= 0; j--) {
        const prevPeople = namedPeopleIn(sents[j]);
        if (prevPeople.length) return mine.test(prevPeople[prevPeople.length - 1]);
        if (mine.test(sents[j])) return true; // surname-only mention ("RELEASED Hernandez back onto the streets")
      }
    }
    // Nameless wording ("the suspect remains at large") with no other person named in this release:
    // hold this person (single-defendant / old test). A multi-person page does not hold everyone.
    const peopleElsewhere = namedPeopleIn(sents.join(" "));
    if (peopleElsewhere.every((p) => mine.test(p))) return true;
  }
  return false;
}

// "undocumented immigrant(s)" / "an undocumented ..." counts like "illegal alien" (Krennic 2026-10-19).
// "lawful / legal permanent resident" and "green card holder" are non-citizen statuses by definition (2026-10-20).
// "<Nationality> national" ("a Brazilian national") counts through \bnationals?\b.
const OBJECT_ALIENS = /\b(?:alien|human)[- ]smuggl\w*|\b(?:smuggl\w*|transport\w*|harbou?r\w*|conceal\w*|shield\w*|induc\w*|encourag\w*|recruit\w*|bring\w*|brought|mov(?:e|ed|ing))\s+(?:(?:or\s+\w+\s+)?(?:the|of|in|into|to|for|more|than|over|at|least|about|dozens|hundreds|thousands|\d[\d,]*|undocumented|illegal|other|several|many|multiple|groups?|[A-Z][a-z]+)\s+){0,5}aliens?\b|\b(?:travel|entry|transportation|smuggling|harbou?ring|movement)\s+of\s+(?:\w+\s+){0,2}aliens?\b/gi;
/**
 * Krennic 2026-11-03: "American citizen" / "U.S. citizen" that describes the person whose identity was stolen or assumed
 * ("assumed the identity of “Tony Wayne Ortiz,” an American citizen", usao-edtn Oct 30, 2026) is the victim, not this
 * defendant. Only the "identity / name / birth certificate / Social Security number of <someone>, a U.S. citizen" shape
 * is blanked; any other U.S.-citizen wording still blocks.
 */
export const VICTIM_IDENTITY = /\b(?:identit(?:y|ies)|name|birth certificate|social security number|passport)\s+of\s+(?:an?\s+|another\s+)?(?:(?:“[^”]{1,60}”|"[^"]{1,60}")\s*,?\s+(?:an?\s+)?)?(?:real\s+|actual\s+|living\s+|deceased\s+)?(?:American|U\.S\.|United States)\s+citizen\b/gi;
/**
 * Krennic 2026-11-06: a U.S. citizen the defendant harmed or targeted is a victim, not this defendant ("a crash that left a
 * U.S. citizen hospitalized", DHS Nov 5, 2026, Sukhdev Singh). Only object shapes after a harm verb / "victim" are blanked;
 * "<Name>, a U.S. citizen," and every other own-citizen wording still blocks.
 */
export const VICTIM_CITIZEN = /\b(?:left|leaving|leaves|killed|killing|kills|injur(?:ed|ing|es)|struck|striking|strikes|hit(?:ting)?|assault(?:ed|ing|s)|attack(?:ed|ing|s)|rap(?:ed|ing)|murder(?:ed|ing|s)|robb(?:ed|ing)|kidnapp?(?:ed|ing)|stabb(?:ed|ing)|shot|shooting|harm(?:ed|ing)|victimiz(?:ed|ing)|defraud(?:ed|ing)|target(?:ed|ing)|endanger(?:ed|ing)|abus(?:ed|ing)|threaten(?:ed|ing)|molest(?:ed|ing)|groom(?:ed|ing)|sexually\s+\w+|(?:the\s+)?victims?,?(?:\s+(?:was|were|is|are|who\s+(?:is|was)))?)\s+(?:(?:a|an|one|two|three|four|five|several|multiple|\d+|another|other|innocent|young|elderly|female|male|woman|man|girl|boy|child|teen(?:age)?|\d+-year-old)\s+){0,3}(?:U\.S\.|United States|American)\s+citizens?(?:\s+(?:victims?|woman|man|girl|boy|child|children))?\b|\b(?:U\.S\.|United States|American)\s+citizen\s+victims?\b/gi;
/**
 * 2026-11-30 (daily missed-cases, standing OK for dry-run-clean fixes): the possessive and impersonation shapes of the
 * same victim wording ("stealing a U.S. citizen's identity", "has been impersonating a U.S. citizen", usao-ma Nov 30,
 * 2026, Oscar Gonzalez Melo) describe the person whose identity was taken, not this defendant. "<Name>, a U.S. citizen,"
 * and every other own-citizen wording still blocks.
 */
export const VICTIM_IDENTITY_POSSESSIVE = /\b(?:an?|another|the)\s+(?:real\s+|actual\s+|living\s+|deceased\s+)?(?:American|U\.S\.|United States)\s+citizen['\u2019]s\s+(?:identity|identities|name|birth certificate|social security number|passport)\b|\bimpersonat(?:e|es|ed|ing)\s+(?:an?\s+)?(?:American|U\.S\.|United States)\s+citizens?\b/gi;
export const stripVictimIdentity = (s) => String(s || "").replace(VICTIM_IDENTITY, " ").replace(VICTIM_CITIZEN, " ").replace(VICTIM_IDENTITY_POSSESSIVE, " ");
/** Krennic 2026-11-03: "with no United States citizenship" (usao-sdfl Apr 29, 2025), "no U.S. citizenship",
 *  "not a citizen of the United States" state non-citizen status. */
/**
 * 2026-12-10 (daily missed-cases check, standing OK for dry-run-clean rule fixes): "a non-U.S. citizen" /
 * "non-United States citizen" states non-citizen status. The U.S.-citizen override matched the "U.S. citizen" inside
 * "non-U.S. citizen" and held Eric Tano Tataw (USAO-MD / OPA Dec 10, 2026: "a non-U.S. citizen and Cameroonian national").
 * Only the negated form is rewritten to "noncitizen" before the citizen tests; a plain "U.S. citizen" still blocks.
 */
const NEGATED_US_CITIZEN = /\bnon[-\s\u2010-\u2015]?(?:U\.\s?S\.|US|United States)\s+citizens?\b/gi;
export const unnegateCitizen = (s) => String(s ?? "").replace(NEGATED_US_CITIZEN, "noncitizen");

const NO_US_CITIZENSHIP = /\bno\s+(?:United States|U\.S\.)\s+citizenship\b|\bnot\s+a\s+citizen\s+of\s+the\s+United States\b/i;

export function nonCitizenStated(sentence) {
  const s = unnegateCitizen(stripVictimIdentity(sentence));
  // Ignore "falsely claiming to be a U.S. citizen" so real foreign-citizen wording still counts.
  const stripped = s.replace(/\b(?:falsely\s+)?claim(?:ing|ed|s)?\s+to\s+be\s+(?:a\s+)?(?:U\.S\.|United States|American)\s+citizen\b/gi, " ");
  if (/\bdual (national|citizen)|\bnaturali[sz]ed\b|\bU\.S\. citizen\b|\bUnited States citizen\b|\bAmerican citizen\b/i.test(stripped)) return false;
  // Krennic 2026-11-02: smuggling / conspiracy wording about OTHER people ("conspiracy to smuggle aliens", "an alien
  // smuggling organization", "the travel of aliens", "induced thousands of Cuban aliens") is never this person's status.
  const own = s.replace(OBJECT_ALIENS, " ");
  return (
    NO_US_CITIZENSHIP.test(s) ||
    /\baliens?\b/i.test(own) ||
    /\bnon-?citizens?\b|\b(?:lawful|legal) permanent residen(?:t|ts|ce)\b|\bgreen[- ]card holders?\b|\b(illegally|unlawfully) (present|residing|in the United States|in the U\.S\.)|\bnationals?\b|\bcitizens? of\b|\bforeign national\b|\billegal (immigrant|migrant)s?\b|\bundocumented (?:immigrant|migrant|alien|noncitizen|non-citizen)s?\b|\ban undocumented\b/i.test(s) ||
    /\b[A-Z][a-z]+ citizens?\b/.test(s)
  );
}

/**
 * Krennic decision 2026-10-16: a person whose U.S. citizenship has ACTUALLY been revoked (denaturalized) counts like a
 * stated non-citizen. Only completed revocation counts; "faces denaturalization proceedings", "seeks to revoke",
 * "initiated proceedings to revoke", "could be denaturalized" do NOT (that person is still a U.S. citizen).
 * Checked against the sentence plus the whole post/release text (headlines often carry it).
 */
export function denaturalizedStated(text) {
  const s = String(text || "").replace(/\s+/g, " ");
  const pending = /\b(?:could|may|might|would|will|to|seek(?:s|ing)? to|move[sd]? to|faces?|facing)\s+(?:be\s+)?(?:denaturali[sz]ed|revoke|strip)/i;
  // Krennic policy 2026-12-31 (include denaturalization cases): completed DOJ forms
  // "secured the revocation of the U.S. citizenship of X" (Rocha, Dec 29, 2026) and
  // "entered an order/judgment revoking ... citizenship/naturalization" (Sheikh, Dec 30, 2026)
  // count; seeking/filing/moving for revocation does not.
  const completedForm =
    /\bsecured\s+(?:the\s+)?revocation\s+of\s+(?:the\s+|his\s+|her\s+|their\s+)?(?:U\.S\.\s+|United States\s+)?(?:citizenship|naturalization)\b/i.test(s) ||
    /\b(?:entered|issued|signed)\s+(?:an?\s+)?(?:order|judgment)\s+revoking\s+(?:the\s+|his\s+|her\s+|their\s+|[\p{L}'’-]+'s\s+)?(?:U\.S\.\s+|United States\s+)?(?:citizenship|naturalization)\b/iu.test(s) ||
    /\b(?:order|judgment)\s+revoking\s+(?:the\s+|his\s+|her\s+|their\s+|[\p{L}'’-]+'s\s+)?(?:U\.S\.\s+|United States\s+)?(?:citizenship|naturalization)\b/iu.test(s);
  const done =
    completedForm ||
    /\bcitizenship\s+(?:was\s+|has\s+been\s+|is\s+|been\s+)?(?:revoked|stripped|cancell?ed)\b/i.test(s) ||
    /\b(?:was|were|been|is|got|now|recently|officially|formally|has been|had been|and|who was)\s+denaturali[sz]ed\b/i.test(s) ||
    /^\s*denaturali[sz]ed\b/i.test(s) ||
    /\brevoked\s+(?:his|her|their)\s+(?:U\.S\.\s+|United States\s+)?citizenship\b/i.test(s) ||
    /\bstripped\s+of\s+(?:his|her|their)\s+(?:U\.S\.\s+|United States\s+)?citizenship\b/i.test(s) ||
    /\bdenaturali[sz]ation\s+order\b|\border(?:ed)?\s+(?:his|her|their)\s+denaturali[sz]ation\b/i.test(s);
  if (!done) return false;
  if (completedForm) return true;
  // If the only revocation wording is forward-looking, it is not done.
  return !(pending.test(s) && !/\bcitizenship\s+(?:was\s+|has\s+been\s+)?revoked\b|\b(?:was|has been|been)\s+denaturali[sz]ed\b/i.test(s));
}

/**
 * Krennic decision 2026-10-19 (11:42 AM CT, replaces the narrower 'deported + illegally reentered' rule): "deported"
 * means illegal alien. A post that says the person was deported counts as non-citizen wording on its own; no
 * illegal-reentry wording is needed. Counts: "deported" (incl. "deported to <country>", "DEPORTED:"), "deportation of
 * him/her/<name>", "(illegal reentry) after (a prior) deportation", "removed (him/her) to <Country>". Does NOT count: forward-looking wording ("will / could / may / to be
 * deported", "faces / facing / pending deportation", bare "deportation proceedings"). The U.S.-citizen override still
 * wins: if the text says the person is a U.S. / United States / American citizen, dual national or naturalized (other
 * than "falsely claiming to be a U.S. citizen"), this does not count. Denaturalization rules are separate and unchanged.
 * Checked against the sentence plus the whole post/release text.
 */
const CITIZEN_CLAIM = /\b(?:falsely\s+)?claim(?:ing|ed|s)?\s+to\s+be\s+(?:a\s+)?(?:U\.S\.|United States|American)\s+citizen\b/gi;
const CITIZEN_OVERRIDE = /\bdual (national|citizen)|\bnaturali[sz]ed\b|\bU\.S\. citizen\b|\bUnited States citizen\b|\bAmerican citizen\b/i;
export function deportedStated(text) {
  const s = String(text || "").replace(/\s+/g, " ");
  if (CITIZEN_OVERRIDE.test(unnegateCitizen(stripVictimIdentity(s)).replace(CITIZEN_CLAIM, " "))) return false;
  // Blank forward-looking wording first so "will be deported" never counts.
  const t = s.replace(/\b(?:will|would|could|can|may|might|shall|to|must|should)\s+(?:also\s+|then\s+|soon\s+|likely\s+)?(?:be|get)\s+deported\b/gi, " ")
    .replace(/\b(?:faces?|facing|pending|awaiting|await|avoid(?:ed|ing)?|fight(?:ing|s)?|seek(?:s|ing)?)\s+(?:possible\s+|his\s+|her\s+)?deportation\b/gi, " ");
  return (
    /\bdeported\b/i.test(t) ||
    /\bdeportation\s+of\s+(?:him|her)\b/i.test(t) ||
    /\b[Dd]eportation\s+of\s+[A-Z][\w'-]+/.test(t) ||
    /\b(?:after|following|since)\s+(?:his\s+|her\s+|a\s+|an\s+)?(?:prior\s+|previous\s+|earlier\s+)?deportation\b/i.test(t) ||
    /\b[Rr]emoved\s+(?:him\s+|her\s+)?to\s+(?:the\s+)?[A-Z][a-z]+/.test(t)
  );
}
/**
 * Krennic decision 2026-11-24 (t70u): "<Nationality> national" plus past removal wording counts as non-citizen wording
 * ("honduran national removed basically counts. we wont call him an illegal alien, but we definitely want him in the site").
 * Counts: "Honduran national ... ICE removed him", "was removed", "had been / previously removed", "removed from the U.S.".
 * Does NOT count: forward-looking removal ("will / to be / could be removed", "pending / facing / awaiting removal",
 * "removal proceedings"), and the citizen / dual-national / naturalized override still wins. The row keeps its own wording;
 * nothing adds "illegal alien".
 */
const FOREIGN_NATIONAL = /\b(?!American\b|United\b|States\b|U\.S\.)[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?\s+national\b/;
export function nationalRemovedStated(text) {
  const s = String(text || "").replace(/\s+/g, " ");
  if (CITIZEN_OVERRIDE.test(unnegateCitizen(stripVictimIdentity(s)).replace(CITIZEN_CLAIM, " "))) return false;
  const nat = [...s.matchAll(new RegExp(FOREIGN_NATIONAL.source, "g"))].map((m) => m[0]);
  if (!nat.some((m) => !/\b(?:American|United|States|U\.S)\b/.test(m))) return false;
  const t = s
    .replace(/\b(?:will|would|could|can|may|might|shall|to|must|should)\s+(?:also\s+|then\s+|soon\s+|likely\s+|eventually\s+)?(?:be|get)\s+removed\b/gi, " ")
    .replace(/\b(?:faces?|facing|pending|awaiting|await|avoid(?:ed|ing)?|fight(?:ing|s)?|seek(?:s|ing)?)\s+(?:possible\s+|his\s+|her\s+)?removal\b/gi, " ")
    .replace(/\bremoval\s+proceedings\b/gi, " ");
  return /\b(?:was|were|been|previously|ICE|ERO|CBP|officers?|agents?|they|we)\s+(?:previously\s+|later\s+|successfully\s+)?removed\b/i.test(t) ||
    /\bremoved\s+(?:him|her|them)\b/i.test(t) || /\bremoved\s+from\s+the\s+(?:U\.S\.|United States|country)/i.test(t);
}
/**
 * Krennic decision 2026-12-06 (card t199s1270, "Count 'will be deported' and add Contreras Ramos"): an official release
 * saying THIS person "will be deported to <Country>" or "will face deportation / removal to <Country>" states non-citizen
 * status (D.S.C. Dec 4, 2026, Rafael Contreras Ramos: "Contreras will be deported to Mexico following completion of his
 * sentence."). Narrow on purpose:
 *  - the destination must be a named foreign country (country.mjs COUNTRIES); bare "will be deported", "could / may be
 *    deported", "faces deportation", "removal proceedings" still do not count (deportedStated is unchanged);
 *  - the sentence's subject must be this person: the full name, or surname tokens of this name ("Contreras", "Contreras
 *    Ramos"); a "He / She will be deported ..." sentence counts only when the text names exactly one "<Name>, <age>,"
 *    person and it is this person;
 *  - any U.S.-citizen / naturalized / dual wording in the text still wins (same override as deportedStated).
 * Minors, stage, at-large and every other guard are unchanged.
 */
const AGED_NAME = /\b([A-Z\u00C0-\u00DE][\p{L}'\u2019.-]*(?:\s+(?:(?:de|del|de la|la|los|y|da|dos|van|von)\s+)?[A-Z\u00C0-\u00DE][\p{L}'\u2019.-]*){1,5}),\s+(?:age\s+)?\d{1,3},/gu;
export function futureDeportationFor(name, text) {
  const s = String(text || "").replace(/\s+/g, " ");
  const n = String(name || "").replace(/\b(?:Jr|Sr|II|III|IV)\.?$/i, "").trim();
  const toks = n.split(/\s+/).filter(Boolean);
  if (toks.length < 2) return false;
  if (CITIZEN_OVERRIDE.test(unnegateCitizen(stripVictimIdentity(s)).replace(CITIZEN_CLAIM, " "))) return false;
  const surnames = new Set(toks.slice(1).map((t) => t.toLowerCase()));
  const aged = () => [...new Set([...s.matchAll(AGED_NAME)].map((m) => m[1].replace(/^(?:The|On|In|At|Defendant)\s+/, "").toLowerCase()))];
  WILL_DEPORT.lastIndex = 0;
  let m;
  while ((m = WILL_DEPORT.exec(s))) {
    const subj = m[1];
    if (/^(?:He|She)$/.test(subj)) {
      const people = aged();
      if (people.length === 1 && people[0] === n.toLowerCase()) return true;
      continue;
    }
    if (subj.toLowerCase() === n.toLowerCase()) return true;
    const st = subj.split(/\s+/).map((t) => t.toLowerCase());
    if (st.every((t) => surnames.has(t))) return true;
  }
  return false;
}

/**
 * Krennic decision 2026-12-06 (card t199s1270, "List people prosecuted abroad"): people a DOJ release reports as arrested,
 * prosecuted or sentenced in their own country because that country "does not extradite its own citizens" are listed,
 * not excluded (OPA Dec 4, 2026: "The government of Côte d’Ivoire does not extradite its own citizens, so the Ivorian
 * defendants have been or will be prosecuted in their own country"). That sentence states their citizenship of that
 * country, which is the non-citizen wording. Narrow on purpose:
 *  - the text must carry "<Country> does not extradite its own citizens / nationals" AND, in the same sentence, "the
 *    <Demonym> defendants" of that same country "prosecuted in their own country";
 *  - this person's own sentence must tie them to that country's case: "<Demonym> law enforcement / authorities / police
 *    (also) arrested (and prosecuted) ... <Name>", "<Name> was arrested by <Demonym> law enforcement", or "<Name> ...
 *    sentenced ... in <Country>";
 *  - any U.S.-citizen / naturalized / dual wording in the text still wins; minors, stage (sentenced only when the release
 *    says so), at-large and every other guard are unchanged.
 * Returns the country of prosecution (country.mjs spelling) or "".
 */
const ABROAD_ALIAS = { "Cote d'Ivoire": "Ivory Coast", "Côte d'Ivoire": "Ivory Coast" };
const normAbroad = (t) => String(t || "").replace(/[\u2018\u2019]/g, "'").replace(/C\u00f4te/g, "Cote").replace(/\s+/g, " ");
const ABROAD_COUNTRY = `(?:${[...COUNTRIES].map((c) => normAbroad(c)).sort((a, b) => b.length - a.length).map(esc).join("|")})`;
const NO_EXTRADITE = new RegExp(`\\b(${ABROAD_COUNTRY}) does not extradite its own (?:citizens|nationals)\\b([^.]*)`);
/** Another person in the sentence shares one of this name's surname tokens ("Jonathan Kassi" next to "Alfred Kassi"). */
function sharedSurname(toks, own) {
  for (let i = 1; i < toks.length; i++) {
    if (toks[i].length < 3) continue;
    for (const m of own.matchAll(new RegExp(`(\\p{Lu}[\\p{L}'-]+)\\s+${esc(toks[i])}(?![\\p{L}])`, "gu"))) if (m[1] !== toks[i - 1]) return true;
  }
  return false;
}
export function prosecutedAbroadFor(name, sentence, text = "") {
  const all = normAbroad(`${sentence} ${text}`);
  if (CITIZEN_OVERRIDE.test(unnegateCitizen(stripVictimIdentity(all)).replace(CITIZEN_CLAIM, " "))) return "";
  const m = all.match(NO_EXTRADITE);
  if (!m) return "";
  const country = ABROAD_ALIAS[m[1]] || m[1];
  const dems = Object.keys(DEMONYMS).filter((d) => DEMONYMS[d] === country);
  if (!dems.length) return "";
  const D = `(?:${dems.map(esc).join("|")})`;
  if (!new RegExp(`\\b(?:the\\s+)?${D} defendants\\b[^.]*\\bprosecuted in their own country\\b`).test(m[2])) return "";
  const n = normAbroad(name).replace(/\b(?:Jr|Sr|II|III|IV)\.?$/i, "").trim();
  const toks = n.split(/\s+/).filter(Boolean);
  if (toks.length < 2) return "";
  const N = `(?:${esc(n)})`;
  const S = `(?:${[n, ...toks.slice(1).filter((t) => t.length > 2)].map(esc).join("|")})`;
  const C = `(?:${[country, ...Object.entries(ABROAD_ALIAS).filter(([, v]) => v === country).map(([k]) => normAbroad(k))].map(esc).join("|")})`;
  const own = normAbroad(sentence);
  const tied =
    new RegExp(`\\b${D} (?:law enforcement|authorities|police)(?: also)? arrested(?: and prosecuted)?\\b[^.]{0,160}?(?<![\\p{L}])${N}(?![\\p{L}])`, "u").test(own) ||
    new RegExp(`(?<![\\p{L}])${N}(?![\\p{L}]) was arrested by ${D} (?:law enforcement|authorities|police)\\b`, "u").test(own) ||
    (new RegExp(`(?<![\\p{L}])${N}(?![\\p{L}])`, "u").test(own) && !sharedSurname(toks, own) &&
      new RegExp(`(?<![\\p{L}])${S}(?![\\p{L}])[^.]{0,120}\\bsentenced\\b[^.]{0,80}\\bin ${C}\\b`, "u").test(own));
  return tied ? country : "";
}

/** Kept for callers of the 2026-10-19 morning rule; now the same as deportedStated (the wider rule). */
export const deportedReentryStated = deportedStated;

/**
 * Person-scoped check (2026-10-20, extended 2026-11-17). DOJ lists several defendants in one sentence separated by ";":
 * "Gabriel Cezar Menezes, 29, a Brazilian national, was sentenced to 94 months; Omar ... Correa, 34, a U.S. citizen,
 * was sentenced to 30 months; ...". The co-defendant's "U.S. citizen" must not cancel THIS person's own wording, and
 * this person's own "U.S. citizen" must still hold them. True when every ";" clause that names the person is free of
 * U.S.-citizen / naturalized / dual wording and at least one of them states non-citizen status.
 *
 * Krennic 2026-11-17: the same attachment rule applies inside a sentence that is not split by ";".
 * "Stanislav Chernyshov, 30, a Russian national illegally residing in the United States, and his brother
 * Vladislav Chernyshov, 35, a naturalized U.S. citizen, were arrested..." — the brother's citizenship does not
 * hold Stanislav. A release that calls the defendant himself a U.S. citizen still holds them. Citizen wording
 * only blocks the person it is attached to (nearest name, "U.S. citizen <Name>", or a his/her/their-relative
 * phrase); unattached wording in this person's clause still blocks them.
 */
const RELATIVE = /\b(?:his|her|their)\s+(?:brother|sister|son|daughter|father|mother|wife|husband|cousin|uncle|aunt|nephew|niece|sibling|parent|spouse|step(?:father|mother|brother|sister)|grandson|granddaughter)s?\b/i;
const CITIZEN_APPOS_LEAD = /(?:,\s+\d{1,3})?(?:\s*,|\s+(?:is|was|who\s+(?:is|was)))?\s+(?:a|an)\s+(?:(?:naturalized|dual(?:\s+(?:national|citizen))?)\s+)*$/i;

function normPersonName(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function looksLikePerson(found) {
  const s = String(found || "").trim();
  if (!s) return false;
  if (isPlaceName(s)) return false;
  if (NOT_NAME.test(s)) return false;
  if (COUNTRIES.has(s) || COUNTRIES.has(s.replace(/^the\s+/i, ""))) return false;
  // "Jefferson County", "Daly City", "House of Representatives", "North Macedonia" are not people.
  if (/\b(?:County|City|Cities|Township|Parish|Municipality|Province|Borough|Village|States?|Kingdom|Republic|District|Court|Department|Office|Offices|House|Representatives|Senate|Congress|University|College|Hospital|Agency|Bureau|Street|Avenue|Boulevard|Road|Park|Beach|Valley|Springs|Heights|Island|Islands|President|Governor)\b/i.test(s)) return false;
  return true;
}

/** True when `found` is this person (full name, 2+ token short form, or this person's given name). Not a shared surname alone. */
function nameRefersTo(person, found) {
  const a = normPersonName(person);
  const b = normPersonName(found);
  if (!a || !b) return false;
  if (a === b) return true;
  const at = a.split(" ").filter(Boolean);
  const bt = b.split(" ").filter(Boolean);
  if (at.length === bt.length) return false;
  const [long, short] = at.length > bt.length ? [at, bt] : [bt, at];
  if (short.length >= 2 && long.slice(-short.length).join(" ") === short.join(" ")) return true;
  // "Stanislav" refers to "Stanislav Chernyshov"; a lone shared surname does not.
  return short.length === 1 && long[0] === short[0];
}

/**
 * Clean a span the same way the override test does, but keep string length so match indexes stay valid.
 */
function cleanCitizenSpan(sentence) {
  return unnegateCitizen(stripVictimIdentity(sentence)).replace(CITIZEN_CLAIM, (m) => " ".repeat(m.length));
}

/**
 * True when this CITIZEN_OVERRIDE match is clearly about someone other than `person`: another named
 * person next to the wording, or a his/her/their-relative phrase (named or not) that is not this person.
 */
function citizenMatchAboutOther(person, sentence, m) {
  const before = sentence.slice(0, m.index);
  const after = sentence.slice(m.index + m[0].length);
  const afterName = after.match(new RegExp(`^\\s+(${PERSONISH.source})`));
  if (afterName && looksLikePerson(afterName[1])) return !nameRefersTo(person, afterName[1]);
  const head = before.replace(CITIZEN_APPOS_LEAD, "");
  const rel = head.match(new RegExp(`(?:${RELATIVE.source})(?:\\s+(${PERSONISH.source}))?\\s*$`, "i"));
  if (rel) return !(rel[1] && nameRefersTo(person, rel[1]));
  // Only a name immediately before the wording is attached (after stripping ", 35, a "). A place, charge title,
  // or earlier name in the sentence is not.
  const near = head.match(new RegExp(`(${PERSONISH.source})\\s*$`));
  return !!(near && looksLikePerson(near[1]) && !nameRefersTo(person, near[1]));
}

/** True when U.S.-citizen / naturalized / dual wording in this text is attached to `person` (or unattached in their clause). */
export function citizenWordingAbout(name, sentence) {
  const n = String(name || "").trim();
  const cleaned = cleanCitizenSpan(sentence);
  const re = new RegExp(CITIZEN_OVERRIDE.source, "gi");
  let found = false;
  let m;
  while ((m = re.exec(cleaned))) {
    found = true;
    if (!n || !citizenMatchAboutOther(n, cleaned, m)) return true;
  }
  return !n && found;
}

/** Blank citizen-wording matches that are about someone else, so this person's own foreign wording can still count. */
function scrubCitizenMatchesAboutOthers(name, sentence) {
  const cleaned = cleanCitizenSpan(sentence);
  const re = new RegExp(CITIZEN_OVERRIDE.source, "gi");
  const out = cleaned.split("");
  let m;
  while ((m = re.exec(cleaned))) {
    if (citizenMatchAboutOther(name, cleaned, m)) {
      for (let i = m.index; i < m.index + m[0].length; i++) out[i] = " ";
    }
  }
  return out.join("");
}

export function nonCitizenStatedFor(name, sentence) {
  const s = String(sentence || "");
  const n = String(name || "").trim();
  const statedIn = (span) => {
    if (citizenWordingAbout(n, span)) return false;
    return nonCitizenStated(n ? scrubCitizenMatchesAboutOthers(n, span) : span);
  };
  if (!n || !/;\s/.test(s)) return statedIn(s);
  const last = n.split(/\s+/).slice(-1)[0];
  const parts = s.split(/;\s+/);
  let mine = parts.filter((p) => p.includes(n));
  if (!mine.length) mine = parts.filter((p) => new RegExp(`(?<![A-Za-z'’-])${esc(last)}(?![A-Za-z'’-])`).test(p));
  if (!mine.length) return statedIn(s);
  if (mine.some((p) => citizenWordingAbout(n, p))) return false;
  // 2026-12-03 (standing OK for dry-run-clean rule fixes): a ";"-list of defendants closed by one collective status
  // sentence ("...; and Nancy Elizabeth Linares Alvarenga, 35, who have pleaded not guilty. Each is a Honduran national
  // residing in Southern California.", E.D. Cal. Dec 3, 2026) states that status for every person in the list.
  // Only "Each (defendant) is ..." / "All (N|of them|of the defendants) are ..." as the list's own last sentence.
  const each = s.match(/(?:^|[.!?]\s+)((?:Each(?: defendant| of them)? is|All (?:(?:two|three|four|five|six|seven|eight|nine|ten|\d+)|of them|of the(?: \w+)? defendants|(?:two|three|four|five|six|seven|eight|nine|ten|\d+) defendants) are) [^.;]{3,160}\.?)\s*$/);
  if (each && !CITIZEN_OVERRIDE.test(cleanCitizenSpan(each[1])) && nonCitizenStated(each[1])) return true;
  // Krennic 2026-11-03: a one-person list entry that ends with its own nameless status sentence ("... ; convicted again in
  // 2018 of ... Citizen of Mexico.", D. Or. Oct 30, 2026) states this person's status. Only that exact closing form.
  if (/^[^;]*\S\s+[—–-]\s+/.test(s) && /(?:^|\.\s+)(?:Citizen|National|Native and citizen) of [A-Z][A-Za-z .'’-]+\.$/.test(s.trim()) && !citizenWordingAbout(n, s)) return true;
  return mine.some((p) => statedIn(p));
}

/**
 * Krennic 2026-11-09 (card t125s776, "Yes, update that guard"): a foreign public office held by THIS defendant states their
 * non-citizen status: "Mexican judge", "a Mexican federal judge", "a district judge in Mexico City", "Honduran police officer",
 * "former Guatemalan official" (OPA Nov 5, 2026, Luis Benítez Alcántara). Narrow on purpose:
 *  - the office must be tied to the defendant's own name (full name or the surname form the release uses), right before or
 *    right after it ("<Name>, 49, was a district judge in Mexico City" / "former Guatemalan official <Name>"); a victim,
 *    witness or official named elsewhere never counts for this person;
 *  - the demonym must stand alone: "Mexican-American" never counts, nor American / U.S. offices, nor demonyms that can mean
 *    a U.S. person (Indian, Samoan, Georgian, Micronesian, Marshallese, Palauan);
 *  - "<office> in <Country>" is limited to offices a foreign government holds (judge, prosecutor, mayor, governor, police,
 *    legislator, minister, military officer), so a U.S. consular or embassy officer abroad never counts;
 *  - any U.S.-citizen / naturalized / dual wording about the person still wins (checked by the caller first).
 */
const OFFICE_NOT_DEMONYM = new Set(["Indian", "Samoan", "Georgian", "Micronesian", "Marshallese", "Palauan", "Cape"]);
const escG = (x) => String(x).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const altG = (list) => [...list].sort((a, b) => b.length - a.length).map(escG).join("|");
const OFFICE_DEM = `(?:${altG(Object.keys(DEMONYMS).filter((k) => DEMONYMS[k] && !OFFICE_NOT_DEMONYM.has(k)))})`;
const OFFICE_COUNTRY = `(?:${altG([...COUNTRIES].filter((c) => c !== "Georgia" && c !== "Samoa"))})`;
const OFFICE_MOD = "(?:(?:federal|state|municipal|local|district|circuit|criminal|civil|appeals|appellate|supreme court|high-ranking|senior|top|national|army|military|navy|naval|police|customs|immigration|prison|border|security|government|elected|public|tax|judicial|election|electoral)\\s+){0,3}";
const OFFICE_ANY = `${OFFICE_MOD}(?:judge|magistrate|justice|prosecutor|attorney general|police(?:\\s+(?:officer|chief|commander|official|agent|director))?|officer|official|agent|mayor|governor|senator|congress(?:man|woman)|legislator|lawmaker|minister|diplomat|consul|ambassador|general|colonel|commander|soldier|president|commissioner|director|chief|civil servant|public servant)s?`;
const OFFICE_GOV = `${OFFICE_MOD}(?:judge|magistrate|justice|prosecutor|attorney general|police\\s+(?:officer|chief|commander|official|director)|mayor|governor|senator|congress(?:man|woman)|legislator|lawmaker|minister|(?:army|military|navy|naval)\\s+(?:officer|general|colonel|commander))s?`;
const PREFIX = "(?:(?:a|an|the|former|then-|retired|ex-|sitting|one-time)\\s*)*";
export function foreignOfficeStated(name, sentence) {
  const s = String(sentence || "").replace(/\s+/g, " ");
  const toks = String(name || "").replace(/\b(?:Jr|Sr|II|III|IV)\.?$/i, "").trim().split(/\s+/).filter(Boolean);
  if (toks.length < 2) return false;
  const forms = [...new Set([toks.join(" "), toks.slice(1).join(" "), toks.slice(-2).join(" "), toks[toks.length - 1]].filter((f) => f.length > 2))];
  for (const f of forms) {
    const N = `(?<![\\p{L}'’-])${escG(f)}(?![\\p{L}'’-])`;
    const before = new RegExp(`(?<![\\p{L}-])${OFFICE_DEM}\\s+${OFFICE_ANY},?\\s+${N}`, "iu");
    const after = new RegExp(`${N}(?:,\\s+\\d{1,3})?(?:,\\s+(?:of|from)\\s+[^,]{1,40})?(?:,\\s+|\\s+(?:is|was|who\\s+(?:is|was)|has\\s+been|had\\s+been|served\\s+as)\\s+)${PREFIX}(?:(?<![\\p{L}-])${OFFICE_DEM}\\s+${OFFICE_ANY}|${OFFICE_GOV}\\s+(?:in|of|for)\\s+(?:the\\s+)?(?:(?<!New\\s)${OFFICE_COUNTRY}(?:\\s+City)?|[A-Z][\\p{L}. '’-]{1,40},\\s+${OFFICE_COUNTRY}))(?![\\p{L}-])`, "iu");
    // Case-sensitive demonym / country words; the "i" flag is only for the office words.
    for (const re of [before, after]) {
      const m = s.match(re);
      if (!m) continue;
      if (/-American\b/.test(s.slice(m.index, m.index + m[0].length + 10))) continue;
      if (!new RegExp(`(?<![\\p{L}-])(?:${OFFICE_DEM}|${OFFICE_COUNTRY})(?![\\p{L}]|-American)`, "u").test(m[0])) continue;
      if (/\bPanama City\b/.test(m[0])) continue;
      return true;
    }
  }
  return false;
}

/** Foreign office for this person, unless the person's own clause (or the sentence) has U.S.-citizen wording. */
export function foreignOfficeFor(name, sentence) {
  const s = String(sentence || "");
  const last = String(name || "").trim().split(/\s+/).slice(-1)[0] || "";
  const parts = /;\s/.test(s) ? s.split(/;\s+/).filter((p) => p.includes(name) || (last && p.includes(last))) : [s];
  const clauses = parts.length ? parts : [s];
  if (clauses.some((p) => citizenWordingAbout(name, p))) return false;
  return clauses.some((p) => foreignOfficeStated(name, p));
}

/**
 * Krennic 2026-11-24 (standing OK for rule fixes that pass a dry run): a single-defendant official
 * release TITLE of the form "<Demonym> National(s)" with a capital N ("Peruvian National Extradited
 * ...") states nationality / non-citizen status. Mirrors fraudtracker-data titleNationalStated.
 * Title only; multi-defendant releases do not use the title; U.S.-citizen wording anywhere still wins.
 * "Air National Guard", "First National Bank" and "National Fraud Enforcement Division" never count.
 */
const TITLE_NATIONAL =
  /(?<![\p{L}])(?!American\b|Native\b)(?:\p{Lu}\p{Ll}*(?:an|ian|ese|ish|i|ic|ch|ss)|Greek|Thai|Lao|Filipino|Kyrgyz)(?:[- ]\p{Lu}\p{Ll}+)? Nationals?\b(?! (?:Guard|Bank|Park|Forest|Security|Lab|Laboratory|Institutes?|Cent(?:er|re)|Association|Committee|Airport|Cemetery|Monument|League|Team)\b)/u;
const TITLE_CITIZEN_TOO = /\bdual (?:U\.S\. )?(?:national|citizen)|\bnaturali[sz]ed\b|\bU\.S\. citizen\b|\bUnited States citizen\b|\bAmerican citizen\b|\bnational of the United States\b/i;
export function titleNationalStated(title) {
  // Krennic 2026-11-24 standing OK (dry-run-clean rule fix, 2026-12-03): an ALL-CAPS release title
  // ("TAIWANESE NATIONAL SENTENCED ...", M.D. La.) is read in title case so its demonym is seen the same way.
  const raw = String(title || "");
  const t = /\p{Ll}/u.test(raw) ? raw : raw.toLowerCase().replace(/(^|[^\p{L}'’])(\p{Ll})/gu, (m, a, b) => a + b.toUpperCase());
  return TITLE_NATIONAL.test(t) && !TITLE_CITIZEN_TOO.test(t) && !/\bdual\b/i.test(t);
}

function isMultiDefendantRelease(title, sentence, releaseText) {
  const t = String(title || "");
  if (/\bNationals\b/.test(t)) return true;
  if (/\b(?:two|three|four|five|six|seven|eight|nine|ten|\d+)\s+(?:other\s+)?(?:people|persons|defendants|individuals|men|women|others|suspects|aliens|nationals)\b/i.test(t)) return true;
  if (/\b\d+\s+Others?\b/i.test(t)) return true;
  const blob = `${sentence || ""} ${releaseText || ""}`;
  const names = [...blob.matchAll(/\b([A-Z][\p{L}'’.-]*(?:\s+[A-Z][\p{L}'’.-]*){1,3}),\s+\d{1,3}\b/gu)].map((m) => m[1]);
  return new Set(names).size > 1;
}

/** Title "<Demonym> National" counts only for a single-defendant official release with no U.S.-citizen wording anywhere. */
export function titleNationalFor(name, title, sentence = "", releaseText = "", singleDefendant = null) {
  if (!titleNationalStated(title)) return false;
  if (singleDefendant === false) return false;
  if (singleDefendant !== true && isMultiDefendantRelease(title, sentence, releaseText)) return false;
  const all = `${title || ""} ${sentence || ""} ${releaseText || ""}`;
  const cleaned = unnegateCitizen(stripVictimIdentity(all)).replace(CITIZEN_CLAIM, " ");
  if (TITLE_CITIZEN_TOO.test(cleaned) || CITIZEN_OVERRIDE.test(cleaned)) return false;
  return true;
}

/**
 * Krennic policy 2026-12-31 (include nationality-wording-only cases): "<Name>, 38, of Venezuela,"
 * (El Hage, DOJ Dec 29, 2026) and "<Name>, 38, of Colombia," (Uribe-Tobar, DOJ Dec 30, 2026)
 * state nationality / non-citizen status. Narrow: the person's own name (or surname form),
 * optional age, then "of <foreign country>" from country.mjs COUNTRIES, comma-closed.
 * Georgia/Samoa excluded (U.S. state/territory ambiguity); "of Miami, Florida" never counts;
 * U.S.-citizen / naturalized / dual wording about this person still wins. Status unstated
 * (e.g. Calderon, Dec 30, 2026) still holds.
 */
const OF_COUNTRY = `(?:${[...COUNTRIES].filter((c) => c !== "Georgia" && c !== "Samoa").sort((a, b) => b.length - a.length).map(esc).join("|")})`;
export function nationalityOfFor(name, sentence = "") {
  const n = String(name || "").trim();
  const s = String(sentence || "");
  if (!n || citizenWordingAbout(n, s)) return false;
  const toks = n.split(/\s+/).filter(Boolean);
  const forms = [...new Set([n, ...toks.slice(1).filter((t) => t.length > 2)])];
  return forms.some((f) => new RegExp(`(?<![\\p{L}])${esc(f)}(?:,\\s+\\d{1,3})?,\\s+of\\s+(?:the\\s+)?${OF_COUNTRY}\\s*,`, "u").test(s));
}

/** All reasons a row must stay pending (empty array = may be auto-approved). */
export function holdReasons({ name, sentence, title = "", releaseText = "", label = "", mononym = false, singleDefendant = null }) {
  const out = [];
  // A one-word name passes only when the parser found it in a clearly structured list entry (parse.mjs MONONYM_ENTRY).
  if ((String(name || "").trim().split(/\s+/).length < 2 && !mononym) || isPlaceName(name, { title })) out.push("not a person: name is a place name or a single word");
  // Parser slips (Krennic 2026-10-27): "Pantaleon Chacon Madrid Oct", "Nevada.Mario Garcia", all-caps headline text.
  for (const r of suspiciousName(name)) if (r !== "single word" && r !== "empty name") out.push(`suspicious name: ${r}`);
  if (isMinor(name, sentence, title)) out.push("possible minor / juvenile");
  if (!stageOk(label, sentence, title)) out.push(`stage: label "${label}" is later than the source wording`);
  if (atLarge(sentence, releaseText, name)) out.push("suspect described as still at large");
  if (!nonCitizenStatedFor(name, sentence) && !nationalityOfFor(name, sentence) && !denaturalizedStated(`${sentence} ${releaseText}`) && !deportedStated(`${sentence} ${releaseText}`) && !nationalRemovedStated(`${sentence} ${releaseText}`) && !futureDeportationFor(name, `${sentence} ${releaseText}`) && !prosecutedAbroadFor(name, sentence, releaseText) && !foreignOfficeFor(name, sentence) && !titleNationalFor(name, title, sentence, releaseText, singleDefendant)) out.push("not stated to be a non-citizen");
  return out;
}

/** Re-check an existing row from its own fields (crime = "<Label>: <verbatim sentence>", usa = "... release <date>: <title>"). */
export function holdReasonsForRow(row) {
  const crime = String(row?.crime || "");
  const m = crime.match(/^(Removed|Convicted|Pleaded guilty|Charged|Arrested|As posted):\s*([\s\S]*)$/);
  const label = m ? m[1] : "";
  const sentence = m ? m[2] : crime;
  const title = String(row?.usa || "").replace(/^[^:]*release [A-Z][a-z]{2} \d{1,2}, \d{4}:\s*/, "");
  return holdReasons({ name: row?.name || "", sentence, title, releaseText: `${row?.text || ""}`, label });
}
