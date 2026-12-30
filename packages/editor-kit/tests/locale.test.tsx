// @vitest-environment jsdom
import { createInstance } from "i18next";
import { I18nextProvider, useTranslation } from "react-i18next";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { uiLocale } from "@nodetool-ai/ui/locales";
import { EditorLocaleProvider } from "../src/locale.js";
import { dockLocale } from "../src/dockLocale.js";

afterEach(cleanup);

function Example({ label }: { label: string }) {
  const { t } = useTranslation();
  return <div data-testid={label}>{t("workspace")}/{t("name")}/{t("fallback")}</div>;
}

it("keeps app translations and sibling editors independent when the host changes language", async () => {
  const host = createInstance();
  await host.init({ lng: "de", resources: {
    de: { translation: { workspace: "Projekt" } },
    en: { translation: { workspace: "Project" } }
  } });
  render(
    <I18nextProvider i18n={host}>
      <EditorLocaleProvider english={{ name: "One", fallback: "Fallback" }}
        loadLocale={async () => ({ name: "Eins" })}>
        <Example label="one" />
      </EditorLocaleProvider>
      <EditorLocaleProvider language="en" english={{ name: "Two", fallback: "Fallback" }}>
        <Example label="two" />
      </EditorLocaleProvider>
    </I18nextProvider>
  );
  await waitFor(() => expect(screen.getByTestId("one").textContent).toBe("Projekt/Eins/Fallback"));
  expect(screen.getByTestId("two").textContent).toBe("Project/Two/Fallback");
  expect(host.getResourceBundle("de", "translation")).toEqual({ workspace: "Projekt" });
  await act(async () => { await host.changeLanguage("en"); });
  expect(screen.getByTestId("one").textContent).toBe("Project/One/Fallback");
});

it("falls back to English on a missing editor chunk and ignores a late locale", async () => {
  const pending = Promise.withResolvers<{ name: string }>();
  const loadLocale = vi.fn(async (language: string) => {
    if (language === "de") {
      return pending.promise;
    }
    throw new Error("Missing chunk");
  });
  const english = { name: "One", fallback: "Fallback", workspace: "Project" };
  const demo = (language: string) => (
    <EditorLocaleProvider language={language} english={english} loadLocale={loadLocale}>
      <Example label="one" />
    </EditorLocaleProvider>
  );
  const view = render(demo("de"));
  view.rerender(demo("es"));
  await act(async () => { pending.resolve({ name: "Eins" }); });
  expect(screen.getByTestId("one").textContent).toBe("Project/One/Fallback");
});

it("combines a namespaced editor with the optional dock translations", () => {
  function Dock() {
    const { t } = useTranslation("audio");
    const { t: translate } = useTranslation();
    return <span>{t("name")}/{translate("batch2_2.dock.thisGroup")}</span>;
  }
  render(
    <EditorLocaleProvider english={{ name: "Audio" }} namespace="audio" shared={dockLocale}>
      <Dock />
    </EditorLocaleProvider>
  );
  expect(screen.getByText(/^Audio\//).textContent).toBe(
    "Audio/" + dockLocale.english.batch2_2.dock.thisGroup
  );
});

it("loads UI messages for an isolated editor and preserves host overrides", async () => {
  const load = vi.spyOn(uiLocale, "loadLocale");
  function SearchLabel() {
    const { t } = useTranslation();
    return <span>{t("i18n-next85.uiPrimitives.search")}</span>;
  }
  const demo = (language: string) => (
    <EditorLocaleProvider language={language} english={{}} namespace="editor">
      <SearchLabel />
    </EditorLocaleProvider>
  );
  const view = render(demo("en"));
  expect(screen.getByText("Search")).toBeTruthy();
  expect(load).not.toHaveBeenCalled();
  view.rerender(demo("de"));
  expect(await screen.findByText("Suchen")).toBeTruthy();
  expect(load).toHaveBeenCalledExactlyOnceWith("de");
  const host = createInstance();
  const messages = await uiLocale.loadLocale("de");
  await host.init({ lng: "de", resources: {
    de: { translation: { ...messages, "i18n-next85": { uiPrimitives: { search: "Finden" } } } }
  } });
  load.mockClear();
  view.rerender(<I18nextProvider i18n={host}>{demo("de")}</I18nextProvider>);
  expect(screen.getByText("Finden")).toBeTruthy();
  expect(load).not.toHaveBeenCalled();
  expect(host.getResource("de", "translation", "i18n-next85.uiPrimitives.clearSearch")).toBeUndefined();
  load.mockRestore();
});
