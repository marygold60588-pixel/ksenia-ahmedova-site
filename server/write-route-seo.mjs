import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { applyRouteSeo } from "./page-seo.mjs";
import {
  extractArticleLayoutParts,
  extractCustomArticlePage,
  escapeHtml,
  jsxExcerptToHtml,
} from "./jsx-excerpt-to-html.mjs";
import {
  LIBRARY_ARTICLE_HTML,
  LIBRARY_PAGE_SEO,
  LIBRARY_PRACTICE_CTA,
  LIBRARY_PUBLISHED_SLUGS,
  LIBRARY_RELATED_CARDS,
} from "./library-seo.generated.mjs";

const ROOT = process.cwd();
const DIST = path.resolve(ROOT, "dist");
const PAGES = path.resolve(ROOT, "src/pages");

const LEGACY_LAYOUT_PAGES = [
  "boyus-prosit",
  "strah-otkaza-i-ugozhdenie",
  "posle-otkaza-hochu-ischeznut",
  "pochemu-ya-uchityvayu-chuzhie-zhelaniya",
  "pochemu-ya-zhdu-ot-muzha",
];

const ROUTES = [
  "/articles",
  "/strah-otverzheniya",
  "/boyus-prosit",
  "/strah-otkaza-i-ugozhdenie",
  "/posle-otkaza-hochu-ischeznut",
  "/pochemu-ya-uchityvayu-chuzhie-zhelaniya",
  "/pochemu-ya-zhdu-ot-muzha",
  "/kogda-govoryat-net",
  "/praktika-ne-otkazyvatsya-ot-sebya",
  "/legal/privacy",
  "/legal/consent",
  "/admin",
  ...LIBRARY_PUBLISHED_SLUGS.map((slug) => `/${slug}`),
];

function injectBeforeRoot(html, ssr) {
  if (html.includes('id="route-ssr"') || html.includes('id="library-ssr"')) {
    return html
      .replace(/<article id="library-ssr"[\s\S]*?<\/article>/, "")
      .replace(/<(article|div|main|section) id="route-ssr"[\s\S]*?<\/\1>/, "")
      .replace('<div id="root"></div>', `${ssr}\n    <div id="root"></div>`);
  }
  return html.replace('<div id="root"></div>', `${ssr}\n    <div id="root"></div>`);
}

function relatedHtml(slug) {
  const cards = LIBRARY_RELATED_CARDS[slug] || [];
  if (!cards.length) return "";
  return `
    <section class="library-related" aria-label="Возможно, вам будет интересно">
      <p class="kicker">Возможно, вам будет интересно</p>
      <div class="library-related-grid">
        ${cards
          .map(
            (item) => `<a class="library-related-card" href="/${escapeHtml(item.slug)}/">
          <div class="library-related-cover">
            <img src="${escapeHtml(item.cover)}" alt="${escapeHtml(item.coverAlt || item.h1)}" width="640" height="360" />
          </div>
          <h3>${escapeHtml(item.h1)}</h3>
        </a>`,
          )
          .join("")}
      </div>
    </section>`;
}

function practiceHtml(slug) {
  const cta = LIBRARY_PRACTICE_CTA[slug];
  if (!cta) return "";
  if (cta.practice === "consultation") {
    return `
    <section class="article-next">
      <p class="kicker">Дальше</p>
      <h2>Консультация врача-психотерапевта</h2>
      <p>Если вы узнаёте в своих отношениях повторяющийся болезненный сценарий и хотите разобраться в его причинах, это можно исследовать в психотерапии.</p>
      <p class="article-next-cta">
        <a class="btn btn-solid" href="${escapeHtml(cta.href)}" target="_blank" rel="noopener noreferrer">Записаться на консультацию</a>
      </p>
    </section>`;
  }
  if (cta.practice === "karta-scenariev") {
    return `
    <section class="article-next">
      <p class="kicker">Дальше</p>
      <h2>Карта повторяющихся сценариев отношений</h2>
      <p>Небольшое исследование своей ситуации. Это не диагностический тест и не обещание мгновенных изменений.</p>
      <p class="article-next-cta">
        <a class="btn btn-solid" href="${escapeHtml(cta.href)}">Пройти бесплатное исследование</a>
      </p>
    </section>`;
  }
  return `
    <section class="article-next">
      <p class="kicker">Дальше</p>
      <h2>Пройти бесплатную практику</h2>
      <p class="article-next-cta">
        <a class="btn btn-solid" href="${escapeHtml(cta.href)}">Пройти бесплатную практику</a>
      </p>
    </section>`;
}

function injectLibraryArticle(html, slug) {
  const seo = LIBRARY_PAGE_SEO[`/${slug}`];
  const body = LIBRARY_ARTICLE_HTML[slug];
  if (!seo || !body) return html;

  const cover = seo.ogImage.replace("https://ksenia-ahmedova.ru", "");
  const ssr = `
<article id="library-ssr" class="article-page library-ssr" data-slug="${escapeHtml(slug)}">
  <header class="article-hero">
    <div class="article-hero-copy">
      <p class="kicker kicker-light">Статья</p>
      <h1 class="article-title">${escapeHtml(seo.jsonLd.headline)}</h1>
      <p class="article-byline">${escapeHtml(seo.jsonLd.author.name)} · врач-психотерапевт</p>
      <div class="article-lead"><p>${escapeHtml(seo.description)}</p></div>
    </div>
  </header>
  <div class="article-body">
    <figure class="library-cover"><img src="${escapeHtml(cover)}" alt="${escapeHtml(seo.coverAlt || "")}" width="1600" height="900" /></figure>
    <div class="library-article-body">${body}</div>
    ${relatedHtml(slug)}
    ${practiceHtml(slug)}
  </div>
</article>`;

  return injectBeforeRoot(html, ssr.trim());
}

function legacyArticleSsr(parts) {
  const next = parts.next
    ? `<section class="article-next">
      <p class="kicker">Дальше</p>
      <h2>${escapeHtml(parts.next.title)}</h2>
      ${parts.next.bodyHtml}
      <p class="article-next-cta"><a class="btn btn-solid" href="${escapeHtml(parts.next.href)}">${escapeHtml(parts.next.label)}</a></p>
    </section>`
    : parts.nextHtml || "";

  return `<article id="route-ssr" class="article-page library-ssr" data-route-ssr="1">
  <header class="article-hero">
    <div class="article-top">
      <a class="article-brand" href="/">Ксения <span class="article-brand-family">Ахмедова</span></a>
      <a class="article-home" href="/">На главную</a>
    </div>
    <div class="article-hero-copy">
      <p class="kicker kicker-light">Статья</p>
      <h1 class="article-title">${escapeHtml(parts.title)}</h1>
      <p class="article-byline">Ксения Ахмедова · врач-психотерапевт</p>
      <div class="article-lead">${parts.leadHtml}</div>
    </div>
  </header>
  <div class="article-body">
    ${parts.bodyHtml}
    ${next}
    ${parts.disclaimer ? `<p class="article-disclaimer">${escapeHtml(parts.disclaimer)}</p>` : ""}
  </div>
</article>`;
}

async function buildLegacySsr(slug) {
  const file =
    slug === "strah-otverzheniya"
      ? "StrahOtverzheniyaPage.tsx"
      : {
          "boyus-prosit": "BoyusPrositPage.tsx",
          "strah-otkaza-i-ugozhdenie": "StrahOtkazaIUgozhdeniePage.tsx",
          "posle-otkaza-hochu-ischeznut": "PosleOtkazaHochuIscheznutPage.tsx",
          "pochemu-ya-uchityvayu-chuzhie-zhelaniya": "PochemuYaUchityvayuChuzhieZhelaniyaPage.tsx",
          "pochemu-ya-zhdu-ot-muzha": "PochemuYaZhduOtMuzhaPage.tsx",
        }[slug];
  const source = await readFile(path.join(PAGES, file), "utf8");
  const parts =
    slug === "strah-otverzheniya"
      ? extractCustomArticlePage(source)
      : extractArticleLayoutParts(source);
  return legacyArticleSsr(parts);
}

async function buildArticlesCatalogSsr() {
  const { libraryArticles, LIBRARY_CLUSTER_LABELS } = await import(
    pathToFileURL(path.join(ROOT, "src/content/library/index.generated.ts")).href
  );
  const { legacyArticles } = await import(
    pathToFileURL(path.join(ROOT, "src/content/library/legacy.ts")).href
  );

  const library = libraryArticles.map((article) => ({
    href: `/${article.slug}/`,
    title: article.h1,
    description: article.description,
    cluster: article.cluster,
    clusterLabel: article.clusterLabel,
    image: article.cover,
    imageAlt: article.coverAlt,
    date: article.date,
  }));
  const legacy = legacyArticles.map((item) => ({
    ...item,
    href: item.href.endsWith("/") ? item.href : `${item.href}/`,
  }));
  const items = [...library, ...legacy].sort((a, b) =>
    String(b.date || "").localeCompare(String(a.date || "")),
  );

  const cards = items
    .map(
      (article) => `<a class="library-card" href="${escapeHtml(article.href)}">
        <div class="library-card-cover">
          ${
            article.image
              ? `<img src="${escapeHtml(article.image)}" alt="${escapeHtml(article.imageAlt || article.title)}" width="1600" height="900" loading="lazy" />`
              : `<div class="library-card-cover-fallback" aria-hidden="true"></div>`
          }
        </div>
        <span class="library-card-kicker">Статья</span>
        <h2>${escapeHtml(article.title)}</h2>
        <p>${escapeHtml(article.description)}</p>
        <span class="library-card-more">Читать статью →</span>
      </a>`,
    )
    .join("");

  const clusters = Object.entries(LIBRARY_CLUSTER_LABELS)
    .map(([id, label]) => `<span class="library-filter-static">${escapeHtml(label)}</span>`)
    .join("");

  return `<main id="route-ssr" class="article-page library-ssr" data-route-ssr="1">
  <section class="article-hero library-catalog-hero">
    <div class="article-top">
      <a class="article-brand" href="/">Ксения <span class="article-brand-family">Ахмедова</span></a>
      <a class="article-home" href="/">На главную</a>
    </div>
    <div class="article-hero-copy">
      <p class="kicker kicker-light">Библиотека</p>
      <h1 class="article-title">Статьи о психологии отношений</h1>
      <p>О том, как складываются повторяющиеся сценарии, почему трудно просить, отказывать и оставаться собой рядом с другим человеком.</p>
    </div>
  </section>
  <section class="library-catalog" aria-label="Список статей">
    <p class="kicker">Темы</p>
    <div class="library-filters" aria-hidden="true">${clusters}</div>
    <div class="library-grid">${cards}</div>
  </section>
</main>`;
}

async function buildHomeSsr() {
  const { site } = await import(pathToFileURL(path.join(ROOT, "src/content/site.ts")).href);
  const { getProduct } = await import(pathToFileURL(path.join(ROOT, "src/content/products.ts")).href);
  const consult = getProduct("consultation");
  const { hero, expert, freePractice, consultation, form, identity } = site;

  const tracesSource = await readFile(path.join(ROOT, "src/components/sections/Traces.tsx"), "utf8");
  const traces = [...tracesSource.matchAll(/name:\s*"([^"]+)"[\s\S]*?paragraphs:\s*\[([\s\S]*?)\]/g)].map(
    (match) => {
      const paragraphs = [...match[2].matchAll(/"([^"]+)"/g)].map((item) => item[1]);
      return { name: match[1], paragraphs };
    },
  );

  const tracesHtml = traces
    .map(
      (trace) => `<li class="traces-item">
      <p class="traces-name">${escapeHtml(trace.name)}</p>
      <blockquote class="traces-quote">${trace.paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join("")}</blockquote>
    </li>`,
    )
    .join("");

  return `<div id="route-ssr" class="home-ssr" data-route-ssr="1">
  <header class="site-header-ssr">
    <p class="hero-name">${escapeHtml(identity.fullName)}</p>
    <p>${escapeHtml(identity.role)}</p>
  </header>
  <main>
    <section class="hero" id="top">
      <div class="hero-copy">
        <p class="hero-name">${escapeHtml(identity.fullName)}</p>
        <h1 class="hero-title">${escapeHtml(hero.lineOne)} ${escapeHtml(hero.lineTwo)} ${escapeHtml(hero.lineThree)}</h1>
        <p class="hero-lead">${escapeHtml(hero.lead)}</p>
        <p><a class="btn btn-light" href="${escapeHtml(hero.primaryCta.href)}">${escapeHtml(hero.primaryCta.label)}</a>
        <a class="btn btn-ghost" href="${escapeHtml(hero.secondaryCta.href)}">${escapeHtml(hero.secondaryCta.label)}</a></p>
      </div>
      <figure class="hero-media">
        <img class="hero-photo" src="${escapeHtml(hero.image)}" alt="${escapeHtml(hero.imageAlt)}" width="900" height="1200" />
      </figure>
    </section>
    <section class="section expert" id="expert">
      <p class="kicker">${escapeHtml(expert.kicker)}</p>
      <h2 class="section-title">${escapeHtml(expert.title)}</h2>
      <p class="expert-name">${escapeHtml(expert.name)}</p>
      <ul class="credential-list">${expert.credentials.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>
      <p class="section-lead">${escapeHtml(expert.statement)}</p>
      <p class="expert-note">${escapeHtml(expert.forWhom)}</p>
    </section>
    <section class="section consult" id="consult">
      <p class="kicker">${escapeHtml(consultation.kicker)}</p>
      <h2 class="section-title">${escapeHtml(consult?.name || consultation.title)}</h2>
      <p class="consult-lead">${escapeHtml(consult?.description || consultation.lead)}</p>
      <p class="consult-closing">${escapeHtml(consultation.closing)}</p>
      <p><a class="btn btn-solid" href="${escapeHtml(form.assistantHref)}">Связаться с ассистентом в Telegram</a>
      <a class="btn btn-ghost" href="#request">${escapeHtml(consultation.cta)}</a></p>
    </section>
    <section class="section traces" id="traces">
      <h2 class="traces-title">Следы изменений</h2>
      <p class="traces-lead">Истории людей, которые смогли увидеть свой сценарий и начать выбирать иначе.</p>
      <ol class="traces-list">${tracesHtml}</ol>
    </section>
    <section class="section home-practice" id="free-practice">
      <p class="kicker">${escapeHtml(freePractice.kicker)}</p>
      <h2>${escapeHtml(freePractice.title)}</h2>
      <p class="section-lead">${escapeHtml(freePractice.lead)}</p>
      <p><a class="btn btn-ghost" href="${escapeHtml(freePractice.href.endsWith("/") ? freePractice.href : `${freePractice.href}/`)}">${escapeHtml(freePractice.cta)}</a></p>
      <h3>Почему я снова отказываюсь от себя?</h3>
      <p class="section-lead">Иногда кажется, что ситуации совершенно разные. Но в какой-то момент вы замечаете: снова промолчали, уступили, отложили своё желание.</p>
      <p><a class="btn btn-ghost" href="/praktika-ne-otkazyvatsya-ot-sebya/">Пройти бесплатно</a></p>
    </section>
    <section class="section request" id="request">
      <p class="kicker">${escapeHtml(form.kicker)}</p>
      <h2 class="section-title">${escapeHtml(form.title)}</h2>
      <p class="section-lead">${escapeHtml(form.lead)}</p>
      <p><a class="btn btn-solid" href="${escapeHtml(form.assistantHref)}">${escapeHtml(form.assistantLabel)}</a></p>
    </section>
  </main>
</div>`;
}

async function buildKogdaSsr() {
  const source = await readFile(path.join(PAGES, "KogdaGovoryatNetPage.tsx"), "utf8");
  const reactionsSource = await readFile(
    path.join(ROOT, "src/content/lead-magnets/kogda-govoryat-net.ts"),
    "utf8",
  );

  const heroLead = source.match(/<div className="article-lead">\s*([\s\S]*?)\s*<\/div>/)?.[1];
  const preview = source.match(/<ul className="magnet-preview">\s*([\s\S]*?)\s*<\/ul>/)?.[1];
  if (!heroLead || !preview) throw new Error("kogda-govoryat-net: missing static blocks");

  const reactions = [
    ...reactionsSource.matchAll(/title:\s*"([^"]+)"\s*,\s*hint:\s*"([^"]*)"/g),
  ].map((match) => ({ title: match[1], hint: match[2] }));
  if (!reactions.length) throw new Error("kogda reactions not found");

  const reactionList = reactions
    .map((item) => `<li><strong>${escapeHtml(item.title)}</strong>${item.hint ? ` — ${escapeHtml(item.hint)}` : ""}</li>`)
    .join("");

  return `<main id="route-ssr" class="article-page magnet-page library-ssr" data-route-ssr="1">
  <header class="article-hero magnet-hero">
    <div class="article-top">
      <a class="article-brand" href="/">Ксения <span class="article-brand-family">Ахмедова</span></a>
      <a class="article-home" href="/">На главную</a>
    </div>
    <div class="article-hero-copy">
      <h1 class="article-title">Когда мне говорят „нет“</h1>
      <div class="article-lead">${jsxExcerptToHtml(heroLead)}</div>
      <p class="magnet-hero-note">Без обещаний избавиться от страха за пять минут. С возможностью лучше понять собственную реакцию.</p>
      <p><a class="btn btn-solid" href="#magnet-gate-title">Открыть бесплатную карту</a></p>
    </div>
  </header>
  <div class="article-body magnet-body">
    <p>Знакомое «нет» часто оставляет не только отказ в просьбе — а мысль, что отвергли вас. Здесь можно разобрать, <em>как именно</em> это устроено у вас в одной конкретной сцене.</p>
    <p>Материал не ставит диагноз и не обещает, что страх исчезнет. Он помогает заметить цепочку, пока она ещё не стала «моим характером».</p>
    <h2>Что вы получите</h2>
    <ul class="magnet-preview">${jsxExcerptToHtml(preview)}</ul>
    <h2>Типичные автоматизмы</h2>
    <ul>${reactionList}</ul>
    <section class="magnet-gate" aria-labelledby="magnet-gate-title">
      <h2 id="magnet-gate-title">Чтобы открыть карту</h2>
      <p>Карта открывается на этой странице после короткой заявки. Форма доступна в интерактивной версии страницы.</p>
      <p><a class="btn btn-solid" href="#root">Перейти к форме</a></p>
    </section>
  </div>
</main>`;
}

async function buildPracticeSsr() {
  const source = await readFile(path.join(PAGES, "InteractivePracticePage.tsx"), "utf8");
  const stepsMatch = source.match(/const steps = \[([\s\S]*?)\] as const;/);
  if (!stepsMatch) throw new Error("practice steps not found");
  const steps = [...stepsMatch[1].matchAll(/title:\s*"([^"]+)"[\s\S]*?question:\s*"([^"]+)"[\s\S]*?hint:\s*"([^"]+)"/g)].map(
    (m) => ({ title: m[1], question: m[2], hint: m[3] }),
  );
  if (steps.length < 6) throw new Error(`expected 6 practice steps, got ${steps.length}`);

  const stepsHtml = steps
    .map(
      (step, index) => `<li>
      <h2>${escapeHtml(step.title)}</h2>
      <p>${escapeHtml(step.question)}</p>
      <p>${escapeHtml(step.hint)}</p>
      <p><em>Шаг ${index + 1} из ${steps.length}. Ответ заполняется в интерактивной версии практики.</em></p>
    </li>`,
    )
    .join("");

  return `<main id="route-ssr" class="pr-root library-ssr" data-route-ssr="1">
  <header class="pr-top"><a href="/" class="pr-brand">Ксения Ахмедова <span>· психологические практики</span></a></header>
  <div class="pr-shell">
    <div class="pr-eyebrow">ИНТЕРАКТИВНАЯ ПРАКТИКА · СВОБОДНЫЙ ДОСТУП</div>
    <h1>Почему я снова <em>отказываюсь от себя?</em></h1>
    <p class="pr-intro">От страха чужого «нет» — к вниманию к собственному желанию. Здесь нет правильных ответов и необходимости что-то менять прямо сейчас.</p>
    <p class="pr-hint">Шесть шагов. Ваши ответы постепенно соединятся в личную карту наблюдений. Участие бесплатно — 0 ₽. Звук необязателен.</p>
    <h2>Исследование: шесть шагов</h2>
    <ol>${stepsHtml}</ol>
    <h2>Дневник</h2>
    <p>За семь дней достаточно даже одной записи. Дневник не требует ежедневного заполнения: важнее заметить различие между ожиданием и тем, что действительно произошло.</p>
    <h2>Личная карта наблюдений</h2>
    <p>После ответов ваши слова складываются в последовательность. Это приглашение к размышлению, а не диагноз и не окончательный вывод о вас.</p>
    <p>Интерактивные поля, сохранение записей в браузере и заявка на личный письменный разбор доступны в полной версии на этой же странице.</p>
  </div>
</main>`;
}

function bibliotekaRedirectHtml() {
  return `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8" />
  <title>Каталог статей — Ксения Ахмедова</title>
  <link rel="canonical" href="https://ksenia-ahmedova.ru/articles/" />
  <meta http-equiv="refresh" content="0; url=https://ksenia-ahmedova.ru/articles/" />
  <meta name="robots" content="noindex, follow" />
  <script>location.replace("/articles/");</script>
</head>
<body>
  <p>Каталог статей доступен по адресу <a href="/articles/">https://ksenia-ahmedova.ru/articles/</a>.</p>
</body>
</html>`;
}

const html = await readFile(path.join(DIST, "index.html"), "utf8");

const homeSsr = await buildHomeSsr();
const homeHtml = injectBeforeRoot(html, homeSsr);
await writeFile(path.join(DIST, "index.html"), homeHtml, "utf8");

const articlesSsr = await buildArticlesCatalogSsr();
const kogdaSsr = await buildKogdaSsr();
const practiceSsr = await buildPracticeSsr();
const legacyCache = new Map();
for (const slug of [...LEGACY_LAYOUT_PAGES, "strah-otverzheniya"]) {
  legacyCache.set(slug, await buildLegacySsr(slug));
}

for (const route of ROUTES) {
  const slug = route.slice(1);
  const isLibrary = LIBRARY_PUBLISHED_SLUGS.includes(slug);
  let out = applyRouteSeo(html, route);

  if (isLibrary) {
    out = injectLibraryArticle(out, slug);
  } else if (legacyCache.has(slug)) {
    out = injectBeforeRoot(out, legacyCache.get(slug));
  } else if (route === "/articles") {
    out = injectBeforeRoot(out, articlesSsr);
  } else if (route === "/kogda-govoryat-net") {
    out = injectBeforeRoot(out, kogdaSsr);
  } else if (route === "/praktika-ne-otkazyvatsya-ot-sebya") {
    out = injectBeforeRoot(out, practiceSsr);
  }

  const dir = path.join(DIST, slug);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "index.html"), out, "utf8");
}

await mkdir(path.join(DIST, "biblioteka"), { recursive: true });
await writeFile(path.join(DIST, "biblioteka", "index.html"), bibliotekaRedirectHtml(), "utf8");

console.log(
  `Route SEO: home + ${ROUTES.length} routes prerendered; biblioteka → /articles/; library SSR auto for ${LIBRARY_PUBLISHED_SLUGS.length} articles`,
);
