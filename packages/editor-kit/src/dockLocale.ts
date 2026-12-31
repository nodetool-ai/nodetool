import type { ResourceLanguage } from "i18next";
import english from "./dock/locales/en.js";
import type { EditorLocaleSource } from "./locale.js";

const loaders: Record<string, () => Promise<{ default: ResourceLanguage }>> = {
  "ar": () => import("./dock/locales/ar.js"),
  "de": () => import("./dock/locales/de.js"),
  "es": () => import("./dock/locales/es.js"),
  "fi": () => import("./dock/locales/fi.js"),
  "fr": () => import("./dock/locales/fr.js"),
  "hi": () => import("./dock/locales/hi.js"),
  "it": () => import("./dock/locales/it.js"),
  "ja": () => import("./dock/locales/ja.js"),
  "ko": () => import("./dock/locales/ko.js"),
  "nb": () => import("./dock/locales/nb.js"),
  "nl": () => import("./dock/locales/nl.js"),
  "pl": () => import("./dock/locales/pl.js"),
  "pt": () => import("./dock/locales/pt.js"),
  "ru": () => import("./dock/locales/ru.js"),
  "sv": () => import("./dock/locales/sv.js"),
  "zh-CN": () => import("./dock/locales/zh-CN.js")
};

/** Import this only for editors that mount the shared docking controls. */
export const dockLocale = {
  english,
  async loadLocale(language: string): Promise<ResourceLanguage> {
    const load = loaders[language] ?? loaders[language.split("-")[0]];
    return load ? (await load()).default : english;
  }
} satisfies EditorLocaleSource;
