import { useNewTabMenuStore } from "../NewTabMenuStore";

const state = () => useNewTabMenuStore.getState();

beforeEach(() => useNewTabMenuStore.setState({ open: false }));

describe("NewTabMenuStore", () => {
  it("starts closed", () => {
    expect(state().open).toBe(false);
  });

  it("opens and closes explicitly", () => {
    state().setOpen(true);
    expect(state().open).toBe(true);
    state().setOpen(false);
    expect(state().open).toBe(false);
  });

  it("toggles", () => {
    state().toggle();
    expect(state().open).toBe(true);
    state().toggle();
    expect(state().open).toBe(false);
  });
});
