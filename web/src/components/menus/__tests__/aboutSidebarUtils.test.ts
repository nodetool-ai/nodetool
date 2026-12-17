/**
 * @jest-environment node
 */

let mockIsProduction = false;
jest.mock("../../../lib/env", () => ({
  get isProduction() {
    return mockIsProduction;
  }
}));

import { getAboutSidebarSections } from "../aboutSidebarUtils";

describe("getAboutSidebarSections", () => {
  beforeEach(() => {
    mockIsProduction = false;
  });

  it("returns two sections", () => {
    const sections = getAboutSidebarSections();
    expect(sections).toHaveLength(2);
    expect(sections[0].category).toBe("Application");
    expect(sections[1].category).toBe("Resources");
  });

  it("includes expected Application and Resources items when system info is available", () => {
    const sections = getAboutSidebarSections({ hasSystemInfo: true });
    const appIds = sections[0].items.map((i) => i.id);
    const resourceIds = sections[1].items.map((i) => i.id);
    expect(appIds).toEqual(["application", "operating-system"]);
    expect(resourceIds).toEqual(["installation-paths", "features", "links"]);
  });

  it("omits dead Electron-only links (features and installation-paths) in browser mode", () => {
    const sections = getAboutSidebarSections({
      hasSystemInfo: false,
      includeUpdates: false
    });
    const allIds = sections.flatMap((section) =>
      section.items.map((item) => item.id)
    );
    expect(allIds).toEqual(["application", "operating-system", "links"]);
    expect(allIds).not.toContain("features");
    expect(allIds).not.toContain("installation-paths");
    expect(allIds).not.toContain("updates");
  });

  it("prepends Updates when desktop updates are available", () => {
    const sections = getAboutSidebarSections({
      hasSystemInfo: true,
      includeUpdates: true
    });
    expect(sections[0].items.map((i) => i.id)).toEqual([
      "updates",
      "application",
      "operating-system"
    ]);
  });

  it("excludes installation-paths in production mode", () => {
    mockIsProduction = true;
    const sections = getAboutSidebarSections({ hasSystemInfo: true });
    const resourceIds = sections[1].items.map((i) => i.id);
    expect(resourceIds).not.toContain("installation-paths");
    expect(resourceIds).toContain("features");
    expect(resourceIds).toContain("links");
  });
});
