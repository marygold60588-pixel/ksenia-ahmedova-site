/** Convert a limited subset of article JSX markup into HTML for prerender. */

export function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function collectStringConsts(source) {
  const map = new Map();
  const re =
    /const\s+([A-Z0-9_]+)\s*=\s*(?:("(?:\\.|[^"\\])*")|('(?:\\.|[^'\\])*')|(`(?:\\.|[^`\\])*`))\s*;/g;
  let match;
  while ((match = re.exec(source))) {
    map.set(match[1], Function(`return (${match[2]});`)());
  }
  // Multi-line string const: const X =\n  "...."
  const multi =
    /const\s+([A-Z0-9_]+)\s*=\s*\n\s*("(?:\\.|[^"\\])*")\s*;/g;
  while ((match = multi.exec(source))) {
    map.set(match[1], Function(`return (${match[2]});`)());
  }
  return map;
}

export function jsxExcerptToHtml(excerpt, consts = new Map()) {
  let html = String(excerpt);

  html = html.replace(/\{\/\*[\s\S]*?\*\/\}/g, "");
  html = html.replace(/<>|<\/>/g, "");
  html = html.replace(/\{\s*\}/g, "");
  html = html.replace(/\{" "\}/g, " ");
  html = html.replace(/\{\s*' '\s*\}/g, " ");
  html = html.replace(/\{\s*`([^`]*)`\s*\}/g, "$1");

  // Drop inline style objects — layout CSS already covers covers.
  html = html.replace(/\sstyle=\{\{[\s\S]*?\}\}/g, "");

  html = html.replace(/\bclassName=/g, "class=");
  html = html.replace(/\bhtmlFor=/g, "for=");
  html = html.replace(/\sitemScope\b/g, " itemscope");
  html = html.replace(/\sitemType="([^"]+)"/g, ' itemtype="$1"');
  html = html.replace(/\sitemProp=/g, " itemprop=");

  html = html.replace(/\{"([^"]*)"\}/g, "$1");
  html = html.replace(/\{'([^']*)'\}/g, "$1");

  html = html.replace(/\s(width|height|rows|maxLength|colSpan|rowSpan)=\{(\d+)\}/g, ' $1="$2"');
  html = html.replace(/\s(href|src|alt|id|itemprop)=\{"([^"]*)"\}/g, ' $1="$2"');
  html = html.replace(/\s(href|src|alt|id|itemprop)=\{'([^']*)'\}/g, ' $1="$2"');

  // Resolve simple const identifiers: src={COVER_SRC}
  html = html.replace(/\s(href|src|alt|id)=\{([A-Z0-9_]+)\}/g, (_, attr, name) => {
    if (!consts.has(name)) throw new Error(`Unknown const in JSX: ${name}`);
    return ` ${attr}="${escapeHtml(consts.get(name))}"`;
  });

  const leftover = (html.match(/\{[^}]+\}/g) || []).filter((token) => token.trim() !== "{}");
  if (leftover.length) {
    throw new Error(`Unresolved JSX expressions: ${leftover.slice(0, 8).join(", ")}`);
  }

  html = html.replace(/\r\n/g, "\n");
  html = html.replace(/[ \t]+\n/g, "\n");
  html = html.replace(/\n{3,}/g, "\n\n");
  return html.trim();
}

export function extractArticleLayoutParts(tsxSource) {
  const consts = collectStringConsts(tsxSource);
  const titleMatch = tsxSource.match(/\btitle="([^"]+)"/);
  if (!titleMatch) throw new Error("Missing title= on ArticleLayout");

  const leadMatch = tsxSource.match(/\blead=\{\s*<>\s*([\s\S]*?)\s*<\/>\s*\}/);
  if (!leadMatch) throw new Error("Missing lead={<>...</>} on ArticleLayout");

  const disclaimerMatch = tsxSource.match(/\bdisclaimer="([^"]+)"/);
  const disclaimer = disclaimerMatch ? disclaimerMatch[1] : "";

  const nextTitleMatch = tsxSource.match(/<ArticleNext[\s\S]*?\btitle="([^"]+)"/);
  const nextHrefMatch = tsxSource.match(/<ArticleNext[\s\S]*?\bhref="([^"]+)"/);
  const nextLabelMatch = tsxSource.match(/<ArticleNext[\s\S]*?\blinkLabel="([^"]+)"/);
  const nextBodyMatch = tsxSource.match(/<ArticleNext[\s\S]*?>\s*([\s\S]*?)\s*<\/ArticleNext>/);

  const childrenMatch = tsxSource.match(
    /\bdisclaimer=(?:"[^"]*"|\{[\s\S]*?\})\s*>\s*([\s\S]*?)\s*<\/ArticleLayout>/,
  );
  if (!childrenMatch) throw new Error("Missing ArticleLayout children");

  return {
    title: titleMatch[1],
    leadHtml: jsxExcerptToHtml(leadMatch[1], consts),
    bodyHtml: jsxExcerptToHtml(childrenMatch[1], consts),
    disclaimer,
    next: nextTitleMatch
      ? {
          title: nextTitleMatch[1],
          href: nextHrefMatch?.[1] || "",
          label: nextLabelMatch?.[1] || "Далее",
          bodyHtml: nextBodyMatch ? jsxExcerptToHtml(nextBodyMatch[1], consts) : "",
        }
      : null,
  };
}

export function extractCustomArticlePage(tsxSource) {
  const consts = collectStringConsts(tsxSource);
  const h1Match = tsxSource.match(/<h1[^>]*>\s*([\s\S]*?)\s*<\/h1>/);
  if (!h1Match) throw new Error("Missing h1");
  const title = jsxExcerptToHtml(h1Match[1], consts).replace(/<[^>]+>/g, "").trim();

  const leadMatch = tsxSource.match(/<div className="article-lead">\s*([\s\S]*?)\s*<\/div>/);
  if (!leadMatch) throw new Error("Missing article-lead");

  const bodyMatch = tsxSource.match(
    /<div className="article-body"[^>]*>\s*([\s\S]*?)\s*<\/div>\s*(?:<section className="article-next"|<\/article>)/,
  );
  if (!bodyMatch) throw new Error("Missing article-body");

  const nextMatch = tsxSource.match(/<section className="article-next"[\s\S]*?<\/section>/);
  const disclaimerMatch = tsxSource.match(/className="article-disclaimer"[^>]*>\s*([\s\S]*?)\s*<\/p>/);

  return {
    title,
    leadHtml: jsxExcerptToHtml(leadMatch[1], consts),
    bodyHtml: jsxExcerptToHtml(bodyMatch[1], consts),
    disclaimer: disclaimerMatch ? jsxExcerptToHtml(disclaimerMatch[1], consts).replace(/<[^>]+>/g, "").trim() : "",
    nextHtml: nextMatch ? jsxExcerptToHtml(nextMatch[0], consts) : "",
  };
}
