import {
  HOME_ENTRY,
  popSheetEntry,
  pushSheetEntry,
  recordTabEntry,
  sheetOfEntry,
  tabOfEntry
} from "../historyEntries";

describe("historyEntries", () => {
  beforeEach(() => {
    window.history.replaceState({ idx: 0 }, "");
  });

  it("replaces the first entry, then pushes one entry per tab and keeps the router state", () => {
    const start = window.history.length;
    recordTabEntry(HOME_ENTRY);
    expect(window.history.length).toBe(start);
    recordTabEntry("workflow:a");
    recordTabEntry("workflow:a");
    expect(window.history.length).toBe(start + 1);
    expect(tabOfEntry(window.history.state)).toBe("workflow:a");
    expect(window.history.state.idx).toBe(0);
  });

  it("lets a tab picked in a sheet take over the sheet's entry", () => {
    recordTabEntry("workflow:a");
    pushSheetEntry("sheet");
    expect(sheetOfEntry(window.history.state)).toBe("sheet");
    const length = window.history.length;
    recordTabEntry("workflow:b");
    expect(window.history.length).toBe(length);
    expect(sheetOfEntry(window.history.state)).toBeNull();
    const back = jest.spyOn(window.history, "back").mockImplementation(() => {});
    popSheetEntry("sheet");
    expect(back).not.toHaveBeenCalled();
    back.mockRestore();
  });
});
