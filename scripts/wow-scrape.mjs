// Polite, resumable scraper for DHS "Arrested: Worst of the Worst" (https://www.dhs.gov/wow).
// Writes parsed cards to an output dir (default /workspace/iu-wow/pages). Does NOT touch data/.
// Usage: node scripts/wow-scrape.mjs [--from 0] [--to 3829] [--delay 1200] [--out dir]
import fs from "node:fs";
import path from "node:path";

const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i > 0 ? process.argv[i + 1] : d; };
const FROM = +arg("from", 0), TO = +arg("to", -1), DELAY = +arg("delay", 1200);
const OUT = arg("out", "/workspace/iu-wow/pages");
const BASE = "https://www.dhs.gov/wow";
const UA = "Mozilla/5.0 (compatible; InvasionUpdate-research; +https://invasionupdate.grok.me)";

const ent = s => s.replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#0?39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&gt;/g, ">");
const clean = s => ent(s.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

export function parsePage(html) {
  const cards = [];
  const parts = html.split(/<li class="[^"]*usa-card\b[^"]*"[^>]*>/).slice(1);
  for (const p of parts) {
    const card = {};
    card.country = clean((p.match(/usa-card__heading">([\s\S]*?)<\/h2>/) || [])[1] || "");
    const img = p.match(/<img[^>]*src="([^"]+)"[^>]*alt="([^"]*)"/);
    card.photo = img ? img[1].split("?")[0] : "";
    card.imgAlt = img ? ent(img[2]) : "";
    // label/value pairs
    const re = /<div class="label usa-label">([\s\S]*?)<\/div>([\s\S]*?)<\/div>/g;
    let m;
    while ((m = re.exec(p))) {
      const k = clean(m[1]).replace(/:$/, "").toLowerCase();
      card[k] = clean(m[2]);
    }
    const href = p.match(/class="usa-card__more" href="([^"]+)"/);
    card.href = href ? href[1] : "";
    cards.push(card);
  }
  return cards;
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  let to = TO;
  let fails = 0;
  for (let n = FROM; to < 0 || n <= to; n++) {
    const f = path.join(OUT, `p${String(n).padStart(4, "0")}.json`);
    if (fs.existsSync(f)) continue;
    let res;
    try { res = await fetch(`${BASE}?page=${n}`, { headers: { "user-agent": UA } }); } catch (e) { res = { status: 0 }; }
    if (res.status !== 200) {
      fails++;
      console.error(`page ${n} status ${res.status} (fail ${fails})`);
      if (res.status === 403 || res.status === 429 || fails >= 3) { console.error("STOP: blocked or repeated failures"); process.exit(2); }
      await new Promise(r => setTimeout(r, 15000 * fails)); n--; continue;
    }
    fails = 0;
    const html = await res.text();
    if (to < 0) { const last = Math.max(...[...html.matchAll(/\?page=(\d+)/g)].map(x => +x[1])); to = last; console.log("last page", to); }
    const cards = parsePage(html);
    fs.writeFileSync(f, JSON.stringify({ page: n, cards }));
    if (n < 3 || n % 100 === 0) fs.writeFileSync(path.join(OUT, `raw-sample-p${n}.html`), html);
    if (n % 50 === 0) console.log(new Date().toISOString(), "page", n, "cards", cards.length);
    if (!cards.length) { console.error("empty page", n); }
    await new Promise(r => setTimeout(r, DELAY + Math.random() * 400));
  }
  console.log("done");
}
if (import.meta.url === `file://${process.argv[1]}`) main();
