import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { scan, normalizePosts } from "./x-scan.mjs";
import { allLinksFrom, linkedRows, readLinkedRelease } from "./x-linked.mjs";
import { fetchNewsHtml, newsArticleFromHtml } from "./news-article.mjs";
import { isLiveSourceRow, isOfficialRow } from "./rules.mjs";
import { photoProblem, PHOTO_PREFIX } from "./photo-rules.mjs";
import { dedupeRows } from "./dedupe.mjs";

const URL1 = "https://www.bostonherald.com/2026/12/29/ice-arrests-example/";
const POST = "https://x.com/ICEgov/status/2138013025030602986";
const today = new Date().toISOString();
const article = (body) => "<html><head><title>News</title></head><body><main>" +
  '<article class="breaking"><p>Unrelated headline.</p></article>' +
  '<div class="article-content"><div>' + body + "</div></div>" +
  "<aside><p>Mario Other Person, an illegal alien from Peru, was arrested.</p></aside></main></body></html>";

function scanOf(username = "ICEgov", text = "Read more about our latest arrests.", url = URL1, extra = {}) {
  return scan(normalizePosts([{ id: "2138013025030602986", username, created_at: today, text,
    note_tweet: { text, entities: { urls: [{ expanded_url: url }] } }, ...extra }]));
}
function link() {
  const links = allLinksFrom([scanOf()]);
  assert.equal(links.length, 1);
  return links[0];
}
function rows(body, existing = []) {
  const l = link();
  return linkedRows([{ link: l, rel: newsArticleFromHtml(l, article(body)) }], existing);
}

test("official government post: linked news article is read and attributed, with no photo", async () => {
  const l = link();
  const html = article("<p>ICE arrested Juan Carlos Ramirez, an illegal alien from Mexico, on a charge of burglary.</p><figcaption>ICE Boston photo.</figcaption>");
  const rel = await readLinkedRelease(l, { fetchHtml: async (u) => { assert.equal(u, URL1); return html; } });
  const res = linkedRows([{ link: l, rel }], []);
  assert.equal(res.rows.length, 1);
  const r = res.rows[0];
  assert.equal(r.name, "Juan Carlos Ramirez");
  assert.equal(r.status, "approved");
  assert.equal(r.sourceUrl, URL1);
  assert.equal(r.linkedByOfficialPost, POST);
  assert.equal(r.photo, "");
  assert.match(r.confirmedBy, /News \(bostonherald\.com\)/);
  assert.equal(isLiveSourceRow(r), true);
  assert.equal(isOfficialRow(r), false);
  assert.match(photoProblem({ ...r, photo: PHOTO_PREFIX + "x.jpg" }, { counts: new Map(), checks: {}, fileBytes: () => 1 }), /linked news article/);

  const { linkedByOfficialPost, ...missing } = r;
  assert.equal(isLiveSourceRow(missing), false);
  assert.equal(isLiveSourceRow({ ...r, linkedByOfficialPost: "https://x.com/FoxNews/status/123" }), false);
  assert.equal(isLiveSourceRow({ ...r, linkedByOfficialPost: "https://x.com/BillMelugin_/status/123" }), false);
  assert.equal(isLiveSourceRow({ ...r, sourceUrl: "https://www.bostonherald.com/2026/12/29/another-story/" }), false);
  assert.equal(isLiveSourceRow({ name: "Other Person", sourceUrl: URL1 }), false);
});

test("reporters, trusted reporters, news accounts, retweets and social links do not create news-link intake", () => {
  for (const h of ["BillMelugin_", "FoxNews", "UnknownPerson"]) assert.deepEqual(scanOf(h).linkedNews, [], h);
  assert.deepEqual(scanOf("ICEgov", "RT @ICEgov: Read more.").linkedNews, []);
  for (const u of ["https://x.com/ICEgov/status/1/photo/1", "https://www.youtube.com/watch?v=1", "http://www.bostonherald.com/a/b", "https://www.ice.gov/news/releases/x", "https://127.0.0.1/a/b"]) {
    assert.deepEqual(scanOf("ICEgov", "Read more.", u).linkedNews, [], u);
  }
  const l = link();
  assert.deepEqual(allLinksFrom([{ linkedNews: [{ ...l, postUrl: "https://x.com/FoxNews/status/2138013025030602986", handle: "FoxNews" }] }]), []);
  assert.deepEqual(allLinksFrom([{ linkedNews: [{ ...l, postId: "999" }] }]), []);
});

test("linked news keeps status, minor, at-large, stage, victim and dedupe guards", () => {
  const status = rows("<p>Carlos Mendez Lopez, a Mexican native, was arrested by police.</p>");
  for (const r of status.rows) assert.equal(r.status, "pending");

  const minor = rows("<p>ICE arrested Diego Alvarez Cruz, a 16-year-old illegal alien from Honduras, for burglary.</p>").rows;
  assert.equal(minor.some((r) => r.status === "approved"), false);

  const large = rows("<p>Pedro Castillo Reyes, an illegal alien from Guatemala, is wanted for murder and remains at large.</p>").rows;
  assert.equal(large.some((r) => r.status === "approved"), false);

  const l = link();
  const sentence = "Luis Romero Diaz, an illegal alien from Cuba, was arrested by ICE on suspicion of theft.";
  const staged = linkedRows([{ link: l, rel: newsArticleFromHtml(l, '<meta property="og:title" content="Illegal alien convicted">' + article("<p>" + sentence + "</p>")) }], []).rows;
  assert.equal(staged.length, 1);
  assert.notEqual(staged[0].crime.split(":")[0], "Convicted");

  const victim = rows("<p>Andres Molina Perez, an illegal alien from Mexico, was arrested by ICE and charged with the murder of 19-year-old Ana Maria Soto.</p>").rows;
  assert.equal(victim.length, 1);
  assert.equal(JSON.stringify(victim).includes("Ana Maria Soto"), false);

  const body = "<p>ICE arrested Juan Carlos Ramirez, an illegal alien from Mexico, on a charge of burglary.</p>";
  assert.equal(rows(body, [{ id: "existing", name: "Juan Carlos Ramirez" }]).rows.length, 0);
});

test("news fetching refuses redirects to another host and HTTP failures", async () => {
  const redirect = async () => new Response("", { status: 302, headers: { location: "https://x.com/ICEgov/status/1" } });
  await assert.rejects(() => fetchNewsHtml(URL1, redirect), /another site/);
  const fail = async () => new Response("", { status: 403 });
  await assert.rejects(() => fetchNewsHtml(URL1, fail), /403/);
  const ok = async () => new Response("<p>Article</p>", { status: 200, headers: { "content-type": "text/html" } });
  assert.equal(await fetchNewsHtml(URL1, ok), "<p>Article</p>");
});

test("published linked-news rows remain valid and pass through dedupe", () => {
  const feed = JSON.parse(fs.readFileSync(new URL("../data/harvest.json", import.meta.url), "utf8"));
  const news = feed.filter((r) => r.linkedByOfficialPost);
  for (const r of news) assert.equal(isLiveSourceRow(r), true, r.name);
  const sample = rows("<p>ICE arrested Juan Carlos Ramirez, an illegal alien from Mexico, on a charge of burglary.</p><p>ICE arrested Omar Silva Torres, an illegal alien from Brazil, on a charge of theft.</p>").rows;
  const d = dedupeRows(sample);
  const kept = Array.isArray(d) ? d : d.rows || d.kept;
  assert.deepEqual(kept.map((r) => r.name), sample.map((r) => r.name));
});
