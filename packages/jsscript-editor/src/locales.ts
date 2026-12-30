import en from "./locales/en.js";
import type { ResourceLanguage } from "i18next";

export const english = en;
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

/** English ships in the main editor chunk. Additional locales load on demand. */
export async function loadJsScriptLocale(language: string): Promise<ResourceLanguage> {
  const load = loaders[language] ?? loaders[language.split("-")[0]];
  return load ? (await load()).default : en;
}
