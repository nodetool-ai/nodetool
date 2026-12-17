import type { Metadata } from "next";
import type { Storyboard } from "@/data/storyboards";
import { STORYBOARD_SEO_KIND } from "@/data/storyboardSeo";
import type { AdRecipe } from "@/data/adLibrary";
import type { RecipeEntry } from "@/data/recipes";
import { DEFAULT_OG_IMAGES, shareImages } from "@/lib/defaultOgImage";
import { LOCALE_KEYWORDS } from "@/i18n/keywords";
import { fmt } from "@/i18n/detailLabels";
import {
  adLabels,
  localizedAd,
  localizedRecipe,
  localizedStoryboard,
  recipeLabels,
  storyboardLabels,
} from "@/i18n/detailPages";
import { LOCALES, languageAlternates, type Locale } from "@/i18n/routes";

/*
 * Metadata of a storyboard, ad concept or recipe page in English (locale
 * null) or a translation. Both list the other through hreflang.
 */

const BASE_URL = "https://nodetool.ai";

/** A translation's keywords; without them it inherits the English list. */
function localeKeywords(locale: Locale | null): Pick<Metadata, "keywords"> {
  return locale ? { keywords: [...LOCALE_KEYWORDS[locale]] } : {};
}

function urls(locale: Locale | null, route: string) {
  const path = locale ? `/${locale}${route}` : route;
  return {
    url: `${BASE_URL}${path}`,
    languages: languageAlternates(route),
    ...(locale ? { locale: LOCALES[locale].ogLocale, alternateLocale: ["en_US"] } : {}),
  };
}

/**
 * English storyboard pages name the kind of film in the title and lead the
 * description with "AI storyboard example", so a result says what the page is
 * and not only the story's name. Translations keep their labels.
 */
function englishStoryboardSnippet(board: Storyboard): { title: string; description: string } | null {
  const kind = STORYBOARD_SEO_KIND[board.slug];
  if (!kind) {
    return null;
  }
  return {
    title: `${board.title}: ${kind} AI storyboard example | NodeTool`,
    description: `AI storyboard example: ${board.description} ${board.shots.length} shots and the finished film, ready to edit in NodeTool.`,
  };
}

export function storyboardMetadata(locale: Locale | null, english: Storyboard): Metadata {
  const board = localizedStoryboard(locale, english);
  const snippet = locale ? null : englishStoryboardSnippet(english);
  const title = snippet?.title ?? fmt(storyboardLabels(locale).metaTitle, { title: board.title });
  const description = snippet?.description ?? board.description;
  const { url, languages, ...og } = urls(locale, board.route);
  return {
    title: locale ? { absolute: title } : title,
    description,
    alternates: { canonical: url, languages },
    ...localeKeywords(locale),
    openGraph: {
      title,
      description,
      url,
      type: "video.other",
      images: [`${BASE_URL}${board.video.poster.src}`],
      ...og,
    },
  };
}

export function adMetadata(locale: Locale | null, english: AdRecipe): Metadata {
  const ad = localizedAd(locale, english);
  const title = fmt(adLabels(locale).metaTitle, { title: ad.title });
  const { url, languages, ...og } = urls(locale, ad.route);
  return {
    title: locale ? { absolute: title } : title,
    description: ad.objective,
    alternates: { canonical: url, languages },
    ...localeKeywords(locale),
    openGraph: {
      images: locale ? shareImages(locale) : DEFAULT_OG_IMAGES,
      title: ad.title,
      description: ad.objective,
      url,
      type: "article",
      ...og,
    },
  };
}

/**
 * The English recipe page keeps its catalog title and description and its own
 * opengraph-image route. A translation titles itself with the recipe's name.
 */
export function recipeMetadata(locale: Locale | null, english: RecipeEntry): Metadata {
  const { url, languages, ...og } = urls(locale, english.route);
  if (!locale) {
    return {
      title: english.title,
      description: english.description,
      alternates: { canonical: url, languages },
      openGraph: { title: english.title, description: english.description, url, type: "article" },
    };
  }
  const recipe = localizedRecipe(locale, english);
  const title = `${recipe.name} | ${recipeLabels(locale).kicker}`;
  const image = english.productionRun?.ogImage;
  return {
    title: { absolute: title },
    description: recipe.outcome,
    alternates: { canonical: url, languages },
    ...localeKeywords(locale),
    openGraph: {
      title,
      description: recipe.outcome,
      url,
      type: "article",
      images: image ? [`${BASE_URL}${image}`] : shareImages(locale),
      ...og,
    },
  };
}
