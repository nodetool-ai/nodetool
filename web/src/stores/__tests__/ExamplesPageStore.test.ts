import {
  EXAMPLE_TABS,
  isExampleTab,
  useExamplesPageStore
} from "../ExamplesPageStore";

beforeEach(() => useExamplesPageStore.setState({ tab: "apps" }));

describe("ExamplesPageStore", () => {
  it("opens on the apps tab", () => {
    expect(useExamplesPageStore.getState().tab).toBe("apps");
  });

  it("switches tabs", () => {
    useExamplesPageStore.getState().setTab("timelines");
    expect(useExamplesPageStore.getState().tab).toBe("timelines");
  });

  it("accepts every listed tab and rejects other strings", () => {
    for (const tab of EXAMPLE_TABS) {
      expect(isExampleTab(tab)).toBe(true);
    }
    expect(isExampleTab("video")).toBe(false);
    expect(isExampleTab("")).toBe(false);
    expect(isExampleTab("Apps")).toBe(false);
  });
});
