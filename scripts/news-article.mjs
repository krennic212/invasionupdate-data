/** Public text of a news article shared by an official government account. Plain fetch only; no images. */
import { htmlBlocks, decode } from "./parse.mjs";
import { newsArticleLink, hostOf } from "./rules.mjs";
import { titleOf, dateOf, bodyOnly } from "./harvest.mjs";

export async function fetchNewsHtml(url, fetchFn = fetch) {
  let current = url;
  for (let hop = 0; hop <= 5; hop++) {
    if (!newsArticleLink(current)) throw new Error("not a public news article URL: " + current);
    const res = await fetchFn(current, {
      headers: { "user-agent": "InvasionUpdateHarvest/2.0 (+https://github.com/krennic212/invasionupdate-data)", accept: "text/html,application/xhtml+xml" },
      redirect: "manual",
      signal: AbortSignal.timeout(25000),
    });
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get("location");
      if (!loc) throw new Error("redirect without location: " + current);
      const next = new URL(loc, current).href;
      if (hostOf(next) !== hostOf(url)) throw new Error("article redirected to another site: " + next);
      current = next;
      continue;
    }
    if (!res.ok) throw new Error(res.status + " " + current);
    const type = res.headers.get("content-type") || "";
    if (type && !/text\/html|application\/xhtml\+xml/i.test(type)) throw new Error("not an HTML article: " + type);
    return await res.text();
  }
  throw new Error("too many redirects: " + url);
}

function elements(html, tag, attrTest = () => true) {
  const out = [];
  const re = new RegExp("<\\/?" + tag + "\\b[^>]*>", "gi");
  const tokens = [...html.matchAll(re)];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t[0].startsWith("</") || !attrTest(t[0])) continue;
    let depth = 1;
    for (let j = i + 1; j < tokens.length; j++) {
      depth += tokens[j][0].startsWith("</") ? -1 : 1;
      if (!depth) {
        out.push(html.slice(t.index, tokens[j].index + tokens[j][0].length));
        break;
      }
    }
  }
  return out;
}

function structuredArticles(html) {
  const found = [];
  const walk = (v) => {
    if (!v || typeof v !== "object") return;
    if (Array.isArray(v)) { v.forEach(walk); return; }
    const types = [].concat(v["@type"] || []);
    if (types.some((t) => /^(NewsArticle|Article|ReportageNewsArticle|BlogPosting)$/i.test(String(t)))) found.push(v);
    if (v["@graph"]) walk(v["@graph"]);
  };
  for (const m of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { walk(JSON.parse(m[1])); } catch { /* ignore malformed page metadata */ }
  }
  return found;
}

export function newsArticleFromHtml(link, html) {
  const clean = String(html || "").replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(aside|nav|footer)\b[\s\S]*?<\/\1>/gi, " ");
  const ld = structuredArticles(String(html || ""))[0];
  const title = titleOf(html) || decode(String(ld?.headline || "")) || link.title || "";
  let region = "";
  region = elements(clean, "div", (t) => /(?:class|id|itemprop)=["'][^"']*\b(?:article-content|article__body|article-body|articleBody|entry-content|story-body|story__content|post-content|article-body-content)\b/i.test(t))[0] || "";
  if (!region) {
    const articles = elements(clean, "article");
    const first = (x) => htmlBlocks(x).join(" ");
    const titled = title.toLowerCase().slice(0, 50);
    region = articles.find((a) => titled && first(a).toLowerCase().includes(titled)) || "";
    if (!region && articles.length === 1) region = articles[0];
    if (!region && articles.length > 1) {
      region = [...articles].sort((a, b) => first(b).length - first(a).length)[0];
    }
  }
  let blocks = region ? htmlBlocks(region) : [];
  if (ld && typeof ld.articleBody === "string") {
    const body = ld.articleBody;
    const ldBlocks = /<\/?(p|div|br)\b/i.test(body)
      ? htmlBlocks(body)
      : decode(body).split(/\n+/).map((x) => x.replace(/\s+/g, " ").trim()).filter(Boolean);
    if (ldBlocks.join(" ").length > blocks.filter((b) => b.length > 80).join(" ").length && ldBlocks.length > 1) blocks = [...ldBlocks, ...blocks.filter((b) => !ldBlocks.includes(b))];
  }
  if (!blocks.length) {
    // Without an article container, use the page's paragraphs and photo captions, not unrelated headline lists.
    const main = bodyOnly(clean);
    blocks = [...main.matchAll(/<(p|figcaption)\b[^>]*>([\s\S]*?)<\/\1>/gi)]
      .flatMap((m) => htmlBlocks(m[2]));
  }
  if (region) {
    for (const m of region.matchAll(/<figcaption\b[^>]*>([\s\S]*?)<\/figcaption>/gi)) {
      for (const b of htmlBlocks(m[1])) if (!blocks.some((x) => x.includes(b))) blocks.push(b);
    }
  }
  blocks = [...new Set(blocks)];
  let date = dateOf(link.url, html);
  if (!date && ld?.datePublished) date = (String(ld.datePublished).match(/^\d{4}-\d{2}-\d{2}/) || [""])[0];
  let dateFromPost = false;
  if (!date && link.created_at) {
    const d = new Date(link.created_at);
    if (!Number.isNaN(d.getTime())) {
      date = d.toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
      dateFromPost = true;
    }
  }
  return { office: hostOf(link.url), url: link.url, date, dateFromPost, title, blocks, news: true };
}
