import { test, expect } from "@playwright/test";
import { LOCALES, SWITCH_LABELS, type Locale } from "../../src/i18n/routes";
import { getPost, translatedPosts } from "../../src/data/blogEntries";

/*
 * Translated blog posts at /<locale>/blog/<slug> (content/blog/<locale>/).
 * `npm run gen:blog -- --check` already fails a translation whose English post
 * changed, or whose sections, links or FAQ count differ. These checks cover
 * the served pages: language, canonical, hreflang both ways, links, sitemap.
 */

const LOCALES_WITH_POSTS = ["zh", "ja"] as const satisfies readonly Locale[];

function alternates(html: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    if (!/rel=["']alternate["']/i.test(tag)) continue;
    const lang = tag.match(/hrefLang=["']([^"']+)["']/i)?.[1];
    const href = tag.match(/href=["']([^"']+)["']/i)?.[1];
    if (lang && href) out[lang.toLowerCase()] = href;
  }
  return out;
}

/** The post itself, without the shared header and footer. */
const articleOf = (html: string) => html.match(/<article\b[\s\S]*<\/article>/i)?.[0] ?? "";

const expected = (slug: string) => ({
  en: `https://nodetool.ai/blog/${slug}`,
  ...Object.fromEntries(
    (Object.keys(LOCALES) as Locale[])
      .filter((locale) => translatedPosts(locale).some((post) => post.slug === slug))
      .map((locale) => [LOCALES[locale].hreflang.toLowerCase(), `https://nodetool.ai/${locale}/blog/${slug}`])
  ),
  "x-default": `https://nodetool.ai/blog/${slug}`,
});

for (const locale of LOCALES_WITH_POSTS) {
  const posts = translatedPosts(locale);

  test(`${locale}: has translated posts, each of an English post`, () => {
    expect(posts.length).toBeGreaterThan(0);
    for (const post of posts) expect(getPost(post.slug), post.slug).toBeDefined();
  });

  test(`${locale}: each post is marked with its language and pairs with the English post`, async ({ request }) => {
    const lang = LOCALES[locale].hreflang;
    for (const post of posts) {
      const res = await request.get(post.route);
      expect(res.status(), post.route).toBe(200);
      const html = await res.text();
      expect(html, post.route).toMatch(new RegExp(`<main[^>]*\\blang="${lang}"`));
      expect(html, post.route).toContain(post.headline);
      expect(html, post.route).toContain(`<link rel="canonical" href="https://nodetool.ai${post.route}"`);
      expect(alternates(html), `${post.route} hreflang`).toEqual(expected(post.slug));
      // In-page contents links resolve to a heading id.
      const main = articleOf(html);
      for (const [, id] of main.matchAll(/<a href="#([^"]+)"/g)) {
        expect(main, `${post.route} #${id}`).toContain(`id="${id}"`);
      }

      const english = await (await request.get(`/blog/${post.slug}`)).text();
      expect(alternates(english), `/blog/${post.slug} hreflang`).toEqual(expected(post.slug));
      expect(english).toMatch(
        new RegExp(`<a href="${post.route}" hrefLang="${lang}" lang="${lang}"[^>]*>${SWITCH_LABELS[locale]}</a>`, "i")
      );
    }
  });

  test(`${locale}: links go to translated pages where they exist, the rest are marked English`, async ({ request }) => {
    for (const post of posts) {
      const main = articleOf(await (await request.get(post.route)).text());
      for (const [tag, href] of main.matchAll(/<a\b[^>]*href="(\/[^"#]*)"[^>]*>/g)) {
        if (href.startsWith(`/${locale}`)) continue;
        expect(tag, `${post.route} → ${href}`).toMatch(/hrefLang="en"/);
      }
    }
  });

  test(`${locale}: the sitemap lists each post with its language versions`, async ({ request }) => {
    const xml = await (await request.get("/sitemap.xml")).text();
    for (const post of posts) {
      const block =
        xml.match(new RegExp(`<url>\\s*<loc>https://nodetool\\.ai${post.route}</loc>[\\s\\S]*?</url>`))?.[0] ?? "";
      expect(block, `${post.route} in sitemap`).not.toBe("");
      for (const lang of Object.keys(expected(post.slug))) {
        expect(block, `${post.route} sitemap ${lang}`).toMatch(new RegExp(`hreflang="${lang}"`, "i"));
      }
    }
  });
}
