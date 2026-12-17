import { useEffect, useMemo, type ReactNode } from "react";
import { I18nextProvider } from "react-i18next";
import { useSettingsStore } from "../stores/SettingsStore";
import { createAppI18n } from "../i18n/i18n";
import { resolveLocale } from "../i18n/locales";

interface TranslationProviderProps {
  children?: ReactNode;
}

export default function TranslationProvider({ children }: TranslationProviderProps) {
  const locale = useSettingsStore((state) => resolveLocale(state.settings.locale));
  const instance = useMemo(() => createAppI18n(locale), [locale]);

  useEffect(() => {
    const root = document.documentElement;
    const previousLanguage = root.lang;
    const previousDirection = root.getAttribute("dir");
    root.lang = locale;
    root.dir = instance.dir(locale);
    return () => {
      root.lang = previousLanguage;
      if (previousDirection === null) {
        root.removeAttribute("dir");
      } else {
        root.dir = previousDirection;
      }
    };
  }, [instance, locale]);

  return <I18nextProvider i18n={instance}>{children}</I18nextProvider>;
}
