import { createAppI18n } from "../i18n";
import { LOCALE_OPTIONS, resolveLocale } from "../locales";

describe("translation resources", () => {
  it("initializes bundled English, German, Finnish, Russian, and Chinese synchronously", () => {
    expect(createAppI18n().t("common.save")).toBe("Save");
    expect(createAppI18n("de").t("common.save")).toBe("Speichern");
    expect(createAppI18n("fi").t("common.save")).toBe("Tallenna");
    expect(createAppI18n("ru").t("common.save")).toBe("Сохранить");
    expect(createAppI18n("zh-CN").t("common.save")).toBe("保存");
  });

  it.each(
    LOCALE_OPTIONS.map(({ value }) => value).filter((value) => value !== "en")
  )("falls back to English when a %s message is missing", (locale) => {
    const instance = createAppI18n(locale);
    instance.removeResourceBundle(locale, "translation");
    expect(instance.t("common.save")).toBe("Save");
  });

  it.each([
    ["es", "Guardar"],
    ["pt", "Salvar"],
    ["fr", "Enregistrer"],
    ["it", "Salva"],
    ["pl", "Zapisz"],
    ["sv", "Spara"],
    ["nb", "Lagre"],
    ["nl", "Opslaan"],
    ["ko", "저장"],
    ["ja", "保存"],
    ["hi", "सहेजें"],
    ["ar", "حفظ"]
  ] as const)("loads and persists %s", (locale, save) => {
    expect(resolveLocale(locale)).toBe(locale);
    expect(createAppI18n(locale).t("common.save")).toBe(save);
  });

  it("accepts German as a persisted locale", () => {
    expect(resolveLocale("de")).toBe("de");
  });

  it("renders German messages with interpolation", () => {
    expect(
      createAppI18n("de").t("screen_editor.stepsProgress", {
        completed: 2,
        count: 5
      })
    ).toBe("2/5 Schritte");
  });

  it("uses singular and plural German collection labels", () => {
    const instance = createAppI18n("de");
    expect(instance.t("i18n-next30.collections.count", { count: 1 })).toBe(
      "1 Sammlung"
    );
    expect(instance.t("i18n-next30.collections.count", { count: 2 })).toBe(
      "2 Sammlungen"
    );
  });

  it.each([
    [1, "1 коллекция"],
    [3, "3 коллекции"],
    [5, "5 коллекций"],
    [21, "21 коллекция"]
  ])("uses the Russian plural form for %i collections", (count, label) => {
    expect(
      createAppI18n("ru").t("i18n-next30.collections.count", { count })
    ).toBe(label);
  });

  it.each([
    [1, "1 kolekcja"],
    [3, "3 kolekcje"],
    [5, "5 kolekcji"],
    [1.5, "1.5 kolekcji"]
  ])("uses the Polish plural form for %s collections", (count, label) => {
    expect(
      createAppI18n("pl").t("i18n-next30.collections.count", { count })
    ).toBe(label);
  });

  it("localizes storyboard generation controls in Arabic", () => {
    const instance = createAppI18n("ar");
    expect(instance.t("screens4_15.storyboard.shotCard.stopGeneration")).toBe(
      "إيقاف التوليد"
    );
    expect(instance.t("screens4_15.storyboard.shotCard.renderingStill")).toBe(
      "جارٍ توليد الصورة الثابتة…"
    );
    expect(instance.t("screens4_20.storyboardBoard.clearSelection")).toBe(
      "إلغاء التحديد"
    );
  });

  it.each([0, 1, 2, 3, 11, 100])(
    "localizes storyboard batch actions for Arabic count %i",
    (count) => {
      const instance = createAppI18n("ar");
      expect(
        instance.t("screens4_20.storyboardBoard.renderSelectedStills", { count })
      ).toBe(`توليد الصور الثابتة (${count})`);
      expect(
        instance.t("screens4_20.storyboardBoard.deleteSelectedTitle", { count })
      ).toBe(`حذف اللقطات (${count})`);
    }
  );

  it("supports interpolation and language-specific plural forms", () => {
    const instance = createAppI18n();
    instance.addResourceBundle("en", "test", {
      files_one: "{{count}} file for {{name}}",
      files_other: "{{count}} files for {{name}}"
    });
    instance.addResourceBundle("zh-CN", "test", {
      files_other: "{{name}}的 {{count}} 个文件"
    });
    // Exercise runtime catalogs without adding fixture messages to the app catalog.
    const translate = instance.getFixedT(null, "translation");
    const key = "test:files" as unknown as "common.save";
    expect(translate(key, { count: 1, name: "Ada" })).toBe("1 file for Ada");
    expect(translate(key, { count: 2, name: "Ada" })).toBe("2 files for Ada");
    void instance.changeLanguage("zh-CN");
    expect(translate(key, { count: 2, name: "Ada" })).toBe("Ada的 2 个文件");
  });

  it.each([undefined, null, "xx", "zh-TW", {}, 7])(
    "defaults unsupported persisted locale %p to English",
    (value) => expect(resolveLocale(value)).toBe("en")
  );
});
