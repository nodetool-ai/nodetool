import type { ResourceLanguage } from "i18next";
import { useTranslation } from "react-i18next";
import { dockLocale } from "@nodetool-ai/editor-kit/dockLocale";
import type { EditorLocaleSource } from "@nodetool-ai/editor-kit/locale";
import english from "./locales/en.js";

const loaders: Record<string, () => Promise<{ default: ResourceLanguage }>> = {
  "ar": () => import("./locales/ar.js"),
  "de": () => import("./locales/de.js"),
  "es": () => import("./locales/es.js"),
  "fi": () => import("./locales/fi.js"),
  "fr": () => import("./locales/fr.js"),
  "hi": () => import("./locales/hi.js"),
  "it": () => import("./locales/it.js"),
  "ja": () => import("./locales/ja.js"),
  "ko": () => import("./locales/ko.js"),
  "nb": () => import("./locales/nb.js"),
  "nl": () => import("./locales/nl.js"),
  "pl": () => import("./locales/pl.js"),
  "pt": () => import("./locales/pt.js"),
  "ru": () => import("./locales/ru.js"),
  "sv": () => import("./locales/sv.js"),
  "zh-CN": () => import("./locales/zh-CN.js")
};

export const sketchLocale = {
  english,
  shared: dockLocale,
  namespace: "sketch-editor",
  async loadLocale(language: string): Promise<ResourceLanguage> {
    const load = loaders[language] ?? loaders[language.split("-")[0]];
    return load ? (await load()).default : english;
  }
} satisfies EditorLocaleSource & { namespace: string; shared: EditorLocaleSource };

export function useSketchTranslation(): ReturnType<typeof useTranslation<"sketch-editor">> {
  return useTranslation("sketch-editor", { useSuspense: false });
}
