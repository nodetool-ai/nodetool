import useRuntimeStatusStore from "../RuntimeStatusStore";

const state = () => useRuntimeStatusStore.getState();

beforeEach(() => useRuntimeStatusStore.setState({ statuses: null, loaded: false }));

describe("RuntimeStatusStore", () => {
  it("starts unloaded with no statuses", () => {
    expect(state().statuses).toBeNull();
    expect(state().loaded).toBe(false);
  });

  it("stores statuses and marks them loaded", () => {
    state().setStatuses({ "python/torch": true, "yt-dlp": false });
    expect(state().statuses).toEqual({ "python/torch": true, "yt-dlp": false });
    expect(state().loaded).toBe(true);
  });

  it("marks a failed load as attempted without inventing statuses", () => {
    state().markLoaded();
    expect(state().loaded).toBe(true);
    expect(state().statuses).toBeNull();
  });

  it("keeps earlier statuses when a later load fails", () => {
    state().setStatuses({ "yt-dlp": true });
    state().markLoaded();
    expect(state().statuses).toEqual({ "yt-dlp": true });
  });
});
