/**
 * @jest-environment node
 */
import { PAGE_TAB_TITLES, isPageTabKey } from "../pageTabs";
import type { PageTabKey } from "../pageTabs";

describe("PAGE_TAB_TITLES", () => {
  it("has entries for all known page tab keys", () => {
    const expected: PageTabKey[] = [
      "documents",
      "tutorials",
      "apps",
      "workflows",
      "examples",
      "costs",
      "models",
      "packages",
      "collections",
      "effects",
      "settings",
      "scenes"
    ];
    for (const key of expected) {
      expect(PAGE_TAB_TITLES[key]).toBeDefined();
      expect(PAGE_TAB_TITLES[key].length).toBeGreaterThan(0);
    }
    expect(PAGE_TAB_TITLES.documents).toBe("Documents");
    expect(PAGE_TAB_TITLES.apps).toBe("Apps");
    expect(PAGE_TAB_TITLES.workflows).toBe("Workflows");
    expect(PAGE_TAB_TITLES.examples).toBe("Examples");
    expect(PAGE_TAB_TITLES.scenes).toBe("Scenes");
  });

  it("has unique titles", () => {
    const titles = Object.values(PAGE_TAB_TITLES);
    expect(new Set(titles).size).toBe(titles.length);
  });
});

describe("isPageTabKey", () => {
  it("returns true for valid page tab keys", () => {
    expect(isPageTabKey("documents")).toBe(true);
    expect(isPageTabKey("tutorials")).toBe(true);
    expect(isPageTabKey("apps")).toBe(true);
    expect(isPageTabKey("workflows")).toBe(true);
    expect(isPageTabKey("examples")).toBe(true);
    expect(isPageTabKey("settings")).toBe(true);
    expect(isPageTabKey("models")).toBe(true);
    expect(isPageTabKey("costs")).toBe(true);
    expect(isPageTabKey("effects")).toBe(true);
    expect(isPageTabKey("scenes")).toBe(true);
  });

  it("returns false for invalid keys", () => {
    expect(isPageTabKey("")).toBe(false);
    expect(isPageTabKey("invalid")).toBe(false);
    expect(isPageTabKey("TUTORIALS")).toBe(false);
    expect(isPageTabKey("dashboard")).toBe(false);
  });
});
