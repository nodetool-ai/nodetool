import { runCommandAndClose, useCommandMenuStore } from "../CommandMenuStore";

const reset = () =>
  useCommandMenuStore.setState({
    open: false,
    editorClaims: 0,
    contextGroups: []
  });

beforeEach(reset);

describe("CommandMenuStore", () => {
  it("opens, closes and toggles", () => {
    const { setOpen, toggle } = useCommandMenuStore.getState();
    setOpen(true);
    expect(useCommandMenuStore.getState().open).toBe(true);
    toggle();
    expect(useCommandMenuStore.getState().open).toBe(false);
    toggle();
    expect(useCommandMenuStore.getState().open).toBe(true);
  });

  describe("claimForEditor", () => {
    it("counts claims from several editors", () => {
      const { claimForEditor } = useCommandMenuStore.getState();
      const releaseA = claimForEditor();
      const releaseB = claimForEditor();
      expect(useCommandMenuStore.getState().editorClaims).toBe(2);
      releaseA();
      expect(useCommandMenuStore.getState().editorClaims).toBe(1);
      releaseB();
      expect(useCommandMenuStore.getState().editorClaims).toBe(0);
    });

    it("releases a claim only once", () => {
      const { claimForEditor } = useCommandMenuStore.getState();
      const releaseA = claimForEditor();
      claimForEditor();
      releaseA();
      releaseA();
      expect(useCommandMenuStore.getState().editorClaims).toBe(1);
    });
  });

  describe("registerContextGroup", () => {
    const command = (id: string) => ({ id, label: id, run: jest.fn() });

    it("keeps groups in registration order with unique ids", () => {
      const { registerContextGroup } = useCommandMenuStore.getState();
      registerContextGroup("First", [command("a")]);
      registerContextGroup("Second", [command("b")]);
      const groups = useCommandMenuStore.getState().contextGroups;
      expect(groups.map((g) => g.heading)).toEqual(["First", "Second"]);
      expect(groups[0].id).not.toBe(groups[1].id);
      expect(groups[1].commands[0].id).toBe("b");
    });

    it("removes only its own group when unregistered", () => {
      const { registerContextGroup } = useCommandMenuStore.getState();
      const removeFirst = registerContextGroup("First", [command("a")]);
      registerContextGroup("Second", [command("b")]);
      removeFirst();
      expect(
        useCommandMenuStore.getState().contextGroups.map((g) => g.heading)
      ).toEqual(["Second"]);
    });

    it("treats a repeated unregister as a no-op", () => {
      const { registerContextGroup } = useCommandMenuStore.getState();
      const removeFirst = registerContextGroup("First", [command("a")]);
      registerContextGroup("Second", [command("b")]);
      removeFirst();
      removeFirst();
      expect(useCommandMenuStore.getState().contextGroups).toHaveLength(1);
    });
  });

  describe("runCommandAndClose", () => {
    it("closes the menu and runs the action", () => {
      useCommandMenuStore.setState({ open: true });
      const action = jest.fn();
      runCommandAndClose(action);
      expect(useCommandMenuStore.getState().open).toBe(false);
      expect(action).toHaveBeenCalledTimes(1);
    });

    it("closes before the action runs", () => {
      useCommandMenuStore.setState({ open: true });
      let openDuringRun: boolean | null = null;
      runCommandAndClose(() => {
        openDuringRun = useCommandMenuStore.getState().open;
      });
      expect(openDuringRun).toBe(false);
    });
  });
});
