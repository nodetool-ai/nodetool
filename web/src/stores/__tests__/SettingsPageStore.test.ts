import { SETTINGS_SECTIONS, useSettingsPageStore } from "../SettingsPageStore";

beforeEach(() => useSettingsPageStore.setState({ section: "general" }));

describe("SettingsPageStore", () => {
  it("opens on the general section", () => {
    expect(useSettingsPageStore.getState().section).toBe("general");
  });

  it("selects a section", () => {
    useSettingsPageStore.getState().setSection("providers");
    expect(useSettingsPageStore.getState().section).toBe("providers");
  });

  it("keeps the legacy ?tab=<n> order, with newer sections appended", () => {
    expect(SETTINGS_SECTIONS.slice(0, 4)).toEqual([
      "general",
      "providers",
      "integrations",
      "about"
    ]);
    expect(SETTINGS_SECTIONS.slice(4)).toEqual(["privacy", "permissions"]);
  });
});
