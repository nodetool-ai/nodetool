import type { Metadata } from "next";
import { notFound } from "next/navigation";
import BlogPostView from "@/components/BlogPostView";
import { getTranslatedPost, translatedPosts } from "@/data/blogEntries";
import { LOCALE_KEYWORDS } from "@/i18n/keywords";
import { LOCALES, languageAlternates, type Locale } from "@/i18n/routes";
import { shareImages } from "@/lib/defaultOgImage";

/**
 * The route functions of a translated blog post, /<locale>/blog/<slug>.
 * `app/<locale>/blog/[slug]/page.tsx` re-exports these for its locale.
 */
export function translatedPostRoute(locale: Locale) {
  return {
    generateStaticParams: () => translatedPosts(locale).map((post) => ({ slug: post.slug })),

    generateMetadata: async ({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> => {
      const post = getTranslatedPost(locale, (await params).slug);
      if (!post) return {};
      const title = `${post.title} | NodeTool`;
      return {
        title: { absolute: title },
        description: post.description,
        keywords: [...LOCALE_KEYWORDS[locale]],
        alternates: { canonical: post.route, languages: languageAlternates(`/blog/${post.slug}`) },
        openGraph: {
          title: post.headline,
          description: post.description,
          url: `https://nodetool.ai${post.route}`,
          siteName: "NodeTool",
          locale: LOCALES[locale].ogLocale,
          alternateLocale: ["en_US"],
          type: "article",
          publishedTime: post.date,
          modifiedTime: post.updated ?? post.date,
          images: shareImages(locale),
        },
        twitter: { card: "summary_large_image", title: post.headline, description: post.description },
      };
    },

    Page: async function TranslatedPostPage({ params }: { params: Promise<{ slug: string }> }) {
      const post = getTranslatedPost(locale, (await params).slug);
      if (!post) notFound();
      return <BlogPostView post={post} locale={locale} />;
    },
  };
}
