import { act, render, screen } from "@testing-library/react";
import { useTranslation } from "react-i18next";
import TranslationProvider from "../TranslationProvider";
import { useSettingsStore } from "../../stores/SettingsStore";

function TranslatedLabel() {
  const { t } = useTranslation();
  return <span>{t("common.save")}</span>;
}

afterEach(() => {
  act(() => useSettingsStore.getState().resetSettings());
  localStorage.clear();
});

it.each([
  ["zh-CN", "保存"],
  ["de", "Speichern"],
  ["fi", "Tallenna"],
  ["ru", "Сохранить"],
  ["ar", "حفظ"]
] as const)(
  "switches mounted consumers and document language and persists %s",
  (locale, saveLabel) => {
    render(
      <TranslationProvider>
        <TranslatedLabel />
      </TranslationProvider>
    );
    expect(screen.getByText("Save")).toBeTruthy();
    act(() => useSettingsStore.getState().updateSettings({ locale }));
    expect(screen.getByText(saveLabel)).toBeTruthy();
    expect(document.documentElement.lang).toBe(locale);
    expect(document.documentElement.dir).toBe(locale === "ar" ? "rtl" : "ltr");
    expect(
      JSON.parse(localStorage.getItem("settings-storage") ?? "{}").state
        .settings.locale
    ).toBe(locale);
    act(() => useSettingsStore.getState().resetSettings());
    expect(screen.getByText("Save")).toBeTruthy();
    expect(document.documentElement.lang).toBe("en");
    expect(document.documentElement.dir).toBe("ltr");
  }
);

it("provides initialized English translations to tests without a provider", () => {
  render(<TranslatedLabel />);
  expect(screen.getByText("Save")).toBeTruthy();
});

it.each([
  {},
  { locale: "invalid" },
  { locale: "zh-CN" },
  { locale: "de" },
  { locale: "fi" },
  { locale: "ru" },
  { locale: "ar" }
])(
  "rehydrates old and validated locale settings: %p",
  async (settings) => {
    localStorage.setItem(
      "settings-storage",
      JSON.stringify({ state: { settings }, version: 0 })
    );
    await useSettingsStore.persist.rehydrate();
    expect(useSettingsStore.getState().settings.locale).toBe(
      "locale" in settings && settings.locale !== "invalid"
        ? settings.locale
        : "en"
    );
  }
);
