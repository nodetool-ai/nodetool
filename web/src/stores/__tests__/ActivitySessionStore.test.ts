import { useActivitySessionStore } from "../ActivitySessionStore";

const state = () => useActivitySessionStore.getState();

beforeEach(() => state().reset());

describe("ActivitySessionStore", () => {
  it("starts empty so a new session shows no run tools", () => {
    expect(state().active).toBe(false);
    expect(state().unseenDone).toEqual([]);
    expect(state().unseenFailed).toEqual([]);
  });

  it("keeps the same state object when noteActive repeats", () => {
    state().noteActive();
    const after = useActivitySessionStore.getState();
    state().noteActive();
    expect(useActivitySessionStore.getState()).toBe(after);
    expect(after.active).toBe(true);
  });

  it("records finished and failed ids separately and marks the session active", () => {
    state().noteFinished("a", false);
    state().noteFinished("b", true);
    expect(state().active).toBe(true);
    expect(state().unseenDone).toEqual(["a"]);
    expect(state().unseenFailed).toEqual(["b"]);
  });

  it("does not record the same id twice in one list", () => {
    state().noteFinished("a", false);
    state().noteFinished("a", false);
    expect(state().unseenDone).toEqual(["a"]);
  });

  it("clears unseen lists on markSeen but stays active", () => {
    state().noteFinished("a", false);
    state().noteFinished("b", true);
    state().markSeen();
    expect(state().unseenDone).toEqual([]);
    expect(state().unseenFailed).toEqual([]);
    expect(state().active).toBe(true);
  });

  it("leaves the state object untouched when markSeen has nothing to clear", () => {
    state().noteActive();
    const before = useActivitySessionStore.getState();
    state().markSeen();
    expect(useActivitySessionStore.getState()).toBe(before);
  });

  it("reset returns to the initial state", () => {
    state().noteFinished("a", true);
    state().reset();
    expect(state().active).toBe(false);
    expect(state().unseenFailed).toEqual([]);
  });
});
