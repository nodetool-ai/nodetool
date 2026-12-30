import {
  useCallback, useContext, useEffect, useMemo, useSyncExternalStore,
  type ReactElement, type ReactNode
} from "react";
import { createInstance, type ResourceLanguage } from "i18next";
import { getI18n, I18nContext, I18nextProvider } from "react-i18next";
import { uiEnglish, uiLocale } from "@nodetool-ai/ui/locales";

export interface EditorLocaleSource {
  readonly english: ResourceLanguage;
  readonly loadLocale?: (language: string) => Promise<ResourceLanguage>;
}

export interface EditorLocaleProps extends EditorLocaleSource {
  readonly namespace?: string;
  readonly language?: string;
  readonly shared?: EditorLocaleSource;
  readonly children: ReactNode;
}

export function EditorLocaleProvider(props: EditorLocaleProps): ReactElement {
  return <EditorLocale {...props} ui={uiLocale} />;
}

const englishControls = { english: uiEnglish };

/** Fixed-language embeds can omit the UI and editor translation loaders. */
export function EnglishEditorLocaleProvider({
  english, children
}: Pick<EditorLocaleProps, "english" | "children">): ReactElement {
  return (
    <EditorLocale english={english} language="en" ui={englishControls}>
      {children}
    </EditorLocale>
  );
}

/** Share the host's labels while keeping resource registration local to this editor. */
function EditorLocale({
  english, language, namespace = "translation", loadLocale, shared, children, ui
}: EditorLocaleProps & { ui: EditorLocaleSource }): ReactElement {
  const parent = useContext(I18nContext)?.i18n ?? getI18n();
  const subscribe = useCallback((listener: () => void) => {
    parent?.on("languageChanged", listener);
    return () => { parent?.off("languageChanged", listener); };
  }, [parent]);
  const current = () => language ?? parent?.resolvedLanguage ?? parent?.language ?? "en";
  const locale = useSyncExternalStore(subscribe, current, current);
  const instance = useMemo(() => {
    const isolated = createInstance();
    void isolated.init({
      lng: locale, fallbackLng: "en", resources: {}, initAsync: false,
      interpolation: { escapeValue: false }, returnNull: false, returnEmptyString: false,
      react: { useSuspense: false }
    });
    isolated.addResourceBundle("en", "translation", ui.english, true, true);
    for (const code of new Set(["en", locale])) {
      if (parent?.isInitialized) {
        const inherited = parent.getResourceBundle(code, "translation");
        if (inherited) {
          isolated.addResourceBundle(code, "translation", inherited, true, true);
        }
      }
    }
    if (shared) {
      isolated.addResourceBundle("en", "translation", shared.english, true, true);
    }
    isolated.addResourceBundle("en", namespace, english, true, true);
    return isolated;
  }, [locale, parent, english, shared, namespace, ui]);

  useEffect(() => {
    if (locale === "en") {
      return;
    }
    let active = true;
    const load = async (target: string, loader?: EditorLocaleSource["loadLocale"], overwrite = true) => {
      if (!loader) {
        return;
      }
      try {
        const bundle = await loader(locale);
        if (active) {
          instance.addResourceBundle(locale, target, bundle, true, overwrite);
          await instance.changeLanguage(locale);
        }
      } catch {
        // A missing dynamic locale chunk leaves the bundled English fallback active.
      }
    };
    // A web host already supplies the shared labels. Partial host dictionaries
    // keep their overrides while an isolated editor loads the missing groups.
    const inherited = instance.getResourceBundle(locale, "translation");
    if (!inherited || Object.keys(ui.english).some((key) => !Object.hasOwn(inherited, key))) {
      void load("translation", ui.loadLocale, false);
    }
    void load("translation", shared?.loadLocale);
    void load(namespace, loadLocale);
    return () => { active = false; };
  }, [locale, namespace, instance, loadLocale, shared, ui]);
  return <I18nextProvider i18n={instance}>{children}</I18nextProvider>;
}
