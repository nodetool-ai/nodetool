import { createElement, type ReactNode } from "react";
import { act, renderHook } from "@testing-library/react";
import {
  useKeyPressedStore,
  useCombo,
  initKeyListeners,
  registerComboCallback,
  unregisterComboCallback
} from "../KeyPressedStore";
import KeyboardProvider from "../../components/KeyboardProvider";

const keyboardWrapper = ({ children }: { children: ReactNode }) =>
  createElement(KeyboardProvider, null, children);

describe("KeyPressedStore", () => {
  beforeEach(() => {
    // Reset store state before each test
    const { setKeysPressed, resetKeyPressCount, setPaused } =
      useKeyPressedStore.getState();
    const pressedKeys = useKeyPressedStore.getState().getPressedKeys();
    const keysToReset: Record<string, boolean> = {};
    pressedKeys.forEach((key) => {
      keysToReset[key] = false;
    });
    setKeysPressed(keysToReset);
    resetKeyPressCount();
    setPaused(false);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe("initial state", () => {
    it("has no pressed keys initially", () => {
      const state = useKeyPressedStore.getState();
      expect(state.getPressedKeys()).toEqual([]);
      expect(state.isAnyKeyPressed()).toBe(false);
    });

    it("has no last pressed key initially", () => {
      const state = useKeyPressedStore.getState();
      expect(state.lastPressedKey).toBeNull();
    });

    it("has empty key press count initially", () => {
      const state = useKeyPressedStore.getState();
      expect(state.getKeyPressCount("a")).toBe(0);
    });

    it("is not paused initially", () => {
      const state = useKeyPressedStore.getState();
      expect(state.isPaused).toBe(false);
    });
  });

  describe("setKeysPressed", () => {
    it("fires reachable Control+Alt+digit zoom chords from real key events", () => {
      const callback = jest.fn();
      const unregister = registerComboCallback("1+alt+control", { callback });
      const releaseListeners = initKeyListeners();

      act(() => {
        window.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "1",
            code: "Digit1",
            ctrlKey: true,
            altKey: true,
            bubbles: true
          })
        );
      });

      expect(callback).toHaveBeenCalledTimes(1);

      act(() => {
        window.dispatchEvent(
          new KeyboardEvent("keyup", {
            key: "1",
            code: "Digit1",
            ctrlKey: true,
            altKey: true,
            bubbles: true
          })
        );
      });
      releaseListeners();
      unregister();
    });

    it("releases keys held with Meta when Meta goes up, since macOS sends no keyup for them", () => {
      const callback = jest.fn();
      const unregister = registerComboCallback("f", {
        callback,
        scope: "canvas"
      });
      const releaseListeners = initKeyListeners();
      const input = document.createElement("input");
      document.body.appendChild(input);
      input.focus();

      act(() => {
        input.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Meta", metaKey: true, bubbles: true })
        );
        input.dispatchEvent(
          new KeyboardEvent("keydown", { key: "v", metaKey: true, bubbles: true })
        );
        // No keyup for "v": the browser drops it while Meta is held.
        input.dispatchEvent(
          new KeyboardEvent("keyup", { key: "Meta", metaKey: false, bubbles: true })
        );
      });
      expect(useKeyPressedStore.getState().getPressedKeys()).toEqual([]);

      input.blur();
      act(() => {
        window.dispatchEvent(
          new KeyboardEvent("keydown", { key: "f", bubbles: true })
        );
      });
      expect(callback).toHaveBeenCalledTimes(1);

      input.remove();
      releaseListeners();
      unregister();
    });

    it("fires a Shift+? combo from a real ? key event, but not while typing in an input", () => {
      const callback = jest.fn();
      const unregister = registerComboCallback("?+shift", {
        callback,
        scope: "canvas"
      });
      const releaseListeners = initKeyListeners();
      const press = () => {
        act(() => {
          window.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "?",
              code: "Slash",
              shiftKey: true,
              bubbles: true
            })
          );
        });
        act(() => {
          window.dispatchEvent(
            new KeyboardEvent("keyup", {
              key: "?",
              code: "Slash",
              shiftKey: false,
              bubbles: true
            })
          );
        });
      };

      press();
      expect(callback).toHaveBeenCalledTimes(1);

      const input = document.createElement("input");
      document.body.appendChild(input);
      input.focus();
      press();
      expect(callback).toHaveBeenCalledTimes(1);

      input.remove();
      releaseListeners();
      unregister();
    });

    it("adds a pressed key", () => {
      const { setKeysPressed } = useKeyPressedStore.getState();
      act(() => {
        setKeysPressed({ a: true });
      });

      const state = useKeyPressedStore.getState();
      expect(state.isKeyPressed("a")).toBe(true);
      expect(state.getPressedKeys()).toContain("a");
    });

    it("removes a pressed key", () => {
      const { setKeysPressed } = useKeyPressedStore.getState();
      act(() => {
        setKeysPressed({ a: true });
        setKeysPressed({ a: false });
      });

      const state = useKeyPressedStore.getState();
      expect(state.isKeyPressed("a")).toBe(false);
      expect(state.getPressedKeys()).not.toContain("a");
    });

    it("normalizes keys to lowercase", () => {
      const { setKeysPressed } = useKeyPressedStore.getState();
      act(() => {
        setKeysPressed({ A: true });
      });

      const state = useKeyPressedStore.getState();
      expect(state.isKeyPressed("a")).toBe(true);
      expect(state.isKeyPressed("A")).toBe(true);
    });

    it("sets last pressed key", () => {
      const { setKeysPressed } = useKeyPressedStore.getState();
      act(() => {
        setKeysPressed({ a: true });
      });

      expect(useKeyPressedStore.getState().lastPressedKey).toBe("a");
    });

    it("clears last pressed key when all keys are released", () => {
      const { setKeysPressed } = useKeyPressedStore.getState();
      act(() => {
        setKeysPressed({ a: true });
        setKeysPressed({ a: false });
      });

      expect(useKeyPressedStore.getState().lastPressedKey).toBeNull();
    });

    it("tracks multiple keys", () => {
      const { setKeysPressed } = useKeyPressedStore.getState();
      act(() => {
        setKeysPressed({ a: true, b: true });
      });

      const state = useKeyPressedStore.getState();
      expect(state.isKeyPressed("a")).toBe(true);
      expect(state.isKeyPressed("b")).toBe(true);
      expect(state.getPressedKeys()).toEqual(expect.arrayContaining(["a", "b"]));
    });
  });

  describe("key press count", () => {
    it("increments press count for a key", () => {
      const { setKeysPressed } = useKeyPressedStore.getState();
      act(() => {
        setKeysPressed({ a: true });
      });

      expect(useKeyPressedStore.getState().getKeyPressCount("a")).toBe(1);
    });

    it("increments press count on multiple presses", () => {
      const { setKeysPressed } = useKeyPressedStore.getState();
      act(() => {
        setKeysPressed({ a: true });
        setKeysPressed({ a: false });
        setKeysPressed({ a: true });
      });

      expect(useKeyPressedStore.getState().getKeyPressCount("a")).toBe(2);
    });

    it("resets specific key press count", () => {
      const { setKeysPressed, resetKeyPressCount } =
        useKeyPressedStore.getState();
      act(() => {
        setKeysPressed({ a: true, b: true });
        resetKeyPressCount("a");
      });

      expect(useKeyPressedStore.getState().getKeyPressCount("a")).toBe(0);
      expect(useKeyPressedStore.getState().getKeyPressCount("b")).toBe(1);
    });

    it("resets all key press counts", () => {
      const { setKeysPressed, resetKeyPressCount } =
        useKeyPressedStore.getState();
      act(() => {
        setKeysPressed({ a: true, b: true });
        resetKeyPressCount();
      });

      expect(useKeyPressedStore.getState().getKeyPressCount("a")).toBe(0);
      expect(useKeyPressedStore.getState().getKeyPressCount("b")).toBe(0);
    });
  });

  describe("isComboPressed", () => {
    it("returns true when combo is pressed", () => {
      const { setKeysPressed } = useKeyPressedStore.getState();
      act(() => {
        setKeysPressed({ control: true, s: true });
      });

      expect(useKeyPressedStore.getState().isComboPressed(["control", "s"])).toBe(
        true
      );
    });

    it("returns false when combo is not fully pressed", () => {
      const { setKeysPressed } = useKeyPressedStore.getState();
      act(() => {
        setKeysPressed({ control: true });
      });

      expect(useKeyPressedStore.getState().isComboPressed(["control", "s"])).toBe(
        false
      );
    });

    it("normalizes combo keys to lowercase", () => {
      const { setKeysPressed } = useKeyPressedStore.getState();
      act(() => {
        setKeysPressed({ control: true, s: true });
      });

      expect(useKeyPressedStore.getState().isComboPressed(["Control", "S"])).toBe(
        true
      );
    });
  });

  describe("pause state", () => {
    it("sets pause state", () => {
      const { setPaused } = useKeyPressedStore.getState();
      act(() => {
        setPaused(true);
      });

      expect(useKeyPressedStore.getState().isPaused).toBe(true);
    });

    it("resumes from paused state", () => {
      const { setPaused } = useKeyPressedStore.getState();
      act(() => {
        setPaused(true);
        setPaused(false);
      });

      expect(useKeyPressedStore.getState().isPaused).toBe(false);
    });
  });

  describe("combo callbacks", () => {
    it("registers combo callback", () => {
      const callback = jest.fn();
      registerComboCallback("control+s", { callback, preventDefault: true });

      const { setKeysPressed } = useKeyPressedStore.getState();
      act(() => {
        setKeysPressed({ control: true, s: true });
      });

      expect(callback).toHaveBeenCalled();
      unregisterComboCallback("control+s");
    });

    it("does not execute callback when paused", () => {
      const callback = jest.fn();
      registerComboCallback("control+s", { callback });

      const { setKeysPressed, setPaused } = useKeyPressedStore.getState();
      act(() => {
        setPaused(true);
        setKeysPressed({ control: true, s: true });
      });

      expect(callback).not.toHaveBeenCalled();
      unregisterComboCallback("control+s");
    });

    it("does not execute callback when inactive", () => {
      const callback = jest.fn();
      registerComboCallback("control+s", { callback, active: false });

      const { setKeysPressed } = useKeyPressedStore.getState();
      act(() => {
        setKeysPressed({ control: true, s: true });
      });

      expect(callback).not.toHaveBeenCalled();
      unregisterComboCallback("control+s");
    });

    it.each(["b", "delete"])(
      "gives a focused widget priority over the canvas %s shortcut",
      (key) => {
        const callback = jest.fn();
        const dispose = registerComboCallback(key, {
          callback,
          scope: "canvas"
        });
        const releaseListeners = initKeyListeners();
        const button = document.createElement("button");
        button.setAttribute("aria-label", "Inspector action");
        document.body.appendChild(button);
        button.focus();

        act(() => {
          window.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: key === "delete" ? "Delete" : key,
              bubbles: true
            })
          );
        });

        expect(callback).not.toHaveBeenCalled();

        act(() => {
          window.dispatchEvent(
            new KeyboardEvent("keyup", {
              key: key === "delete" ? "Delete" : key,
              bubbles: true
            })
          );
        });
        button.remove();
        releaseListeners();
        dispose();
      }
    );

    it.each([
      ["control+z", "page", { key: "z", ctrlKey: true }],
      ["delete", "editor", { key: "Delete", ctrlKey: false }]
    ] as const)(
      "lets the canvas %s shortcut through a focused %s button",
      (combo, where, init) => {
        const callback = jest.fn();
        const dispose = registerComboCallback(combo, {
          callback,
          scope: "canvas"
        });
        const releaseListeners = initKeyListeners();
        const host = document.createElement("div");
        if (where === "editor") {
          host.className = "node-editor";
        }
        const button = document.createElement("button");
        button.setAttribute("aria-label", "Duplicate");
        host.appendChild(button);
        document.body.appendChild(host);
        button.focus();

        act(() => {
          if (init.ctrlKey) {
            window.dispatchEvent(
              new KeyboardEvent("keydown", { key: "Control", ctrlKey: true, bubbles: true })
            );
          }
          window.dispatchEvent(
            new KeyboardEvent("keydown", { ...init, bubbles: true })
          );
        });

        expect(callback).toHaveBeenCalledTimes(1);

        act(() => {
          window.dispatchEvent(
            new KeyboardEvent("keyup", { ...init, bubbles: true })
          );
          window.dispatchEvent(
            new KeyboardEvent("keyup", { key: "Control", bubbles: true })
          );
        });
        host.remove();
        releaseListeners();
        dispose();
      }
    );

    it("lets a component-local Escape handler close its focused widget", () => {
      const callback = jest.fn();
      const canvasCallback = jest.fn();
      const dialog = document.createElement("div");
      const input = document.createElement("input");
      dialog.setAttribute("role", "dialog");
      dialog.appendChild(input);
      document.body.appendChild(dialog);
      input.focus();

      const { unmount } = renderHook(
        () => useCombo(["escape"], callback),
        { wrapper: keyboardWrapper }
      );
      const disposeCanvas = registerComboCallback("escape", {
        callback: canvasCallback,
        scope: "canvas"
      });

      act(() => {
        window.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
        );
      });

      expect(callback).toHaveBeenCalledTimes(1);
      expect(canvasCallback).not.toHaveBeenCalled();

      act(() => {
        window.dispatchEvent(
          new KeyboardEvent("keyup", { key: "Escape", bubbles: true })
        );
      });
      disposeCanvas();
      unmount();
      dialog.remove();
    });

    it.each([
      ["control", { ctrlKey: true }],
      ["meta", { metaKey: true }]
    ] as const)(
      "runs a component-local %s+Enter binding from a focused input",
      (modifier, modifierInit) => {
        const callback = jest.fn();
        const input = document.createElement("input");
        document.body.appendChild(input);
        input.focus();

        const { unmount } = renderHook(
          () =>
            useCombo([modifier, "enter"], callback, true, true, {
              allowInInputs: true
            }),
          { wrapper: keyboardWrapper }
        );

        act(() => {
          window.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Enter",
              bubbles: true,
              ...modifierInit
            })
          );
        });

        expect(callback).toHaveBeenCalledTimes(1);

        act(() => {
          window.dispatchEvent(
            new KeyboardEvent("keyup", {
              key: "Enter",
              bubbles: true,
              ...modifierInit
            })
          );
          window.dispatchEvent(
            new KeyboardEvent("keyup", {
              key: modifier === "control" ? "Control" : "Meta",
              bubbles: true
            })
          );
        });
        unmount();
        input.remove();
      }
    );

    it("unregisters combo callback", () => {
      const callback = jest.fn();
      registerComboCallback("control+s", { callback });
      unregisterComboCallback("control+s");

      const { setKeysPressed } = useKeyPressedStore.getState();
      act(() => {
        setKeysPressed({ control: true, s: true });
      });

      expect(callback).not.toHaveBeenCalled();
    });

    it("does not execute copy callback when an input element is focused", () => {
      const callback = jest.fn();
      registerComboCallback("c+control", { callback, preventDefault: false });

      // Create and focus an input element
      const input = document.createElement("input");
      document.body.appendChild(input);
      input.focus();

      const { setKeysPressed } = useKeyPressedStore.getState();
      const event = new KeyboardEvent("keydown", {
        key: "c",
        ctrlKey: true
      });
      act(() => {
        setKeysPressed({ control: true, c: true }, event);
      });

      // The global copy callback should NOT fire when input is focused
      expect(callback).not.toHaveBeenCalled();

      document.body.removeChild(input);
      unregisterComboCallback("c+control");
    });

    it("does not execute copy callback when a textarea is focused", () => {
      const callback = jest.fn();
      registerComboCallback("c+meta", { callback, preventDefault: false });

      // Create and focus a textarea element
      const textarea = document.createElement("textarea");
      document.body.appendChild(textarea);
      textarea.focus();

      const { setKeysPressed } = useKeyPressedStore.getState();
      const event = new KeyboardEvent("keydown", {
        key: "c",
        metaKey: true
      });
      act(() => {
        setKeysPressed({ meta: true, c: true }, event);
      });

      // The global copy callback should NOT fire when textarea is focused
      expect(callback).not.toHaveBeenCalled();

      document.body.removeChild(textarea);
      unregisterComboCallback("c+meta");
    });

    it("does not execute space callback when Monaco editor is focused", () => {
      const callback = jest.fn();
      registerComboCallback(" ", { callback, preventDefault: true });

      const monacoRoot = document.createElement("div");
      monacoRoot.className = "monaco-editor";
      const viewLine = document.createElement("div");
      const textarea = document.createElement("textarea");
      monacoRoot.appendChild(viewLine);
      monacoRoot.appendChild(textarea);
      document.body.appendChild(monacoRoot);
      textarea.focus();

      const { setKeysPressed } = useKeyPressedStore.getState();
      const event = new KeyboardEvent("keydown", { key: " " });
      Object.defineProperty(event, "target", { value: viewLine });

      act(() => {
        setKeysPressed({ " ": true }, event);
      });

      expect(callback).not.toHaveBeenCalled();

      document.body.removeChild(monacoRoot);
      unregisterComboCallback(" ");
    });

    it("executes copy callback when no input is focused", () => {
      const callback = jest.fn();
      registerComboCallback("c+control", { callback, preventDefault: false });

      // Ensure no input is focused (focus body)
      document.body.focus();

      const { setKeysPressed } = useKeyPressedStore.getState();
      const event = new KeyboardEvent("keydown", {
        key: "c",
        ctrlKey: true
      });
      act(() => {
        setKeysPressed({ control: true, c: true }, event);
      });

      // The global copy callback SHOULD fire when no input is focused
      expect(callback).toHaveBeenCalled();

      unregisterComboCallback("c+control");
    });

    it("allows escape callback when input is focused", () => {
      const callback = jest.fn();
      registerComboCallback("escape", { callback, preventDefault: true });

      // Create and focus an input element
      const input = document.createElement("input");
      document.body.appendChild(input);
      input.focus();

      const { setKeysPressed } = useKeyPressedStore.getState();
      const event = new KeyboardEvent("keydown", { key: "Escape" });
      act(() => {
        setKeysPressed({ escape: true }, event);
      });

      // Escape should still work even when input is focused
      expect(callback).toHaveBeenCalled();

      document.body.removeChild(input);
      unregisterComboCallback("escape");
    });

    it("suppresses delete callback when input is focused", () => {
      const callback = jest.fn();
      registerComboCallback("delete", { callback, preventDefault: true });

      // Create and focus an input element
      const input = document.createElement("input");
      document.body.appendChild(input);
      input.focus();

      const { setKeysPressed } = useKeyPressedStore.getState();
      const event = new KeyboardEvent("keydown", { key: "Delete" });
      act(() => {
        setKeysPressed({ delete: true }, event);
      });

      // Delete should be suppressed when input is focused (to allow text editing)
      expect(callback).not.toHaveBeenCalled();

      document.body.removeChild(input);
      unregisterComboCallback("delete");
    });

    it("suppresses backspace callback when input is focused", () => {
      const callback = jest.fn();
      registerComboCallback("backspace", { callback, preventDefault: true });

      // Create and focus an input element
      const input = document.createElement("input");
      document.body.appendChild(input);
      input.focus();

      const { setKeysPressed } = useKeyPressedStore.getState();
      const event = new KeyboardEvent("keydown", { key: "Backspace" });
      act(() => {
        setKeysPressed({ backspace: true }, event);
      });

      // Backspace should be suppressed when input is focused (to allow text editing)
      expect(callback).not.toHaveBeenCalled();

      document.body.removeChild(input);
      unregisterComboCallback("backspace");
    });

    it("allows delete callback when canvas is focused", () => {
      const callback = jest.fn();
      registerComboCallback("delete", { callback, preventDefault: true });

      // Create and focus a canvas element (simulating react-flow__pane)
      const canvas = document.createElement("div");
      canvas.classList.add("react-flow__pane");
      document.body.appendChild(canvas);
      canvas.focus();

      const { setKeysPressed } = useKeyPressedStore.getState();
      const event = new KeyboardEvent("keydown", { key: "Delete" });
      act(() => {
        setKeysPressed({ delete: true }, event);
      });

      // Delete should work when canvas is focused
      expect(callback).toHaveBeenCalled();

      document.body.removeChild(canvas);
      unregisterComboCallback("delete");
    });

    it("does not trigger single-key callback when modifier is released while key is held", () => {
      const singleKeyCallback = jest.fn();
      const comboCallback = jest.fn();
      registerComboCallback("1", {
        callback: singleKeyCallback,
        preventDefault: false
      });
      registerComboCallback("1+meta", {
        callback: comboCallback,
        preventDefault: false
      });

      document.body.focus();
      const { setKeysPressed } = useKeyPressedStore.getState();

      // Press Cmd+1
      const cmdDown = new KeyboardEvent("keydown", {
        key: "Meta",
        metaKey: true
      });
      const oneDown = new KeyboardEvent("keydown", {
        key: "1",
        metaKey: true
      });
      act(() => {
        setKeysPressed({ meta: true }, cmdDown);
        setKeysPressed(
          { "1": true, shift: false, control: false, alt: false, meta: true },
          oneDown
        );
      });

      expect(comboCallback).toHaveBeenCalledTimes(1);
      expect(singleKeyCallback).not.toHaveBeenCalled();

      // Release Cmd while "1" is still held - must NOT fire single-key "1"
      const cmdUp = new KeyboardEvent("keyup", {
        key: "Meta",
        metaKey: false
      });
      act(() => {
        setKeysPressed(
          { meta: false, shift: false, control: false, alt: false },
          cmdUp
        );
      });

      expect(singleKeyCallback).not.toHaveBeenCalled();

      unregisterComboCallback("1");
      unregisterComboCallback("1+meta");
    });

    it("ASTRA-27: releasing Shift before Z after Ctrl+Shift+Z or Meta+Shift+Z does not dispatch Undo", () => {
      const undoCtrl = jest.fn();
      const redoCtrl = jest.fn();
      const undoMeta = jest.fn();
      const redoMeta = jest.fn();
      const disposeUndoCtrl = registerComboCallback("control+z", {
        callback: undoCtrl,
        preventDefault: false
      });
      const disposeRedoCtrl = registerComboCallback("control+shift+z", {
        callback: redoCtrl,
        preventDefault: false
      });
      const disposeUndoMeta = registerComboCallback("meta+z", {
        callback: undoMeta,
        preventDefault: false
      });
      const disposeRedoMeta = registerComboCallback("meta+shift+z", {
        callback: redoMeta,
        preventDefault: false
      });
      const releaseListeners = initKeyListeners();
      document.body.focus();

      try {
        // Ctrl+Shift+Z followed by releasing Shift BEFORE Z (quick Redo).
        act(() => {
          window.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Control",
              ctrlKey: true,
              bubbles: true
            })
          );
          window.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Shift",
              ctrlKey: true,
              shiftKey: true,
              bubbles: true
            })
          );
          window.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Z",
              ctrlKey: true,
              shiftKey: true,
              bubbles: true
            })
          );
          window.dispatchEvent(
            new KeyboardEvent("keyup", {
              key: "Shift",
              ctrlKey: true,
              shiftKey: false,
              bubbles: true
            })
          );
          window.dispatchEvent(
            new KeyboardEvent("keyup", {
              key: "z",
              ctrlKey: true,
              shiftKey: false,
              bubbles: true
            })
          );
          window.dispatchEvent(
            new KeyboardEvent("keyup", {
              key: "Control",
              ctrlKey: false,
              shiftKey: false,
              bubbles: true
            })
          );
        });

        expect(redoCtrl).toHaveBeenCalledTimes(1);
        expect(undoCtrl).not.toHaveBeenCalled();

        // Meta+Shift+Z followed by releasing Shift BEFORE Z (macOS Redo).
        act(() => {
          window.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Meta",
              metaKey: true,
              bubbles: true
            })
          );
          window.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Shift",
              metaKey: true,
              shiftKey: true,
              bubbles: true
            })
          );
          window.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Z",
              metaKey: true,
              shiftKey: true,
              bubbles: true
            })
          );
          window.dispatchEvent(
            new KeyboardEvent("keyup", {
              key: "Shift",
              metaKey: true,
              shiftKey: false,
              bubbles: true
            })
          );
          window.dispatchEvent(
            new KeyboardEvent("keyup", {
              key: "z",
              metaKey: true,
              shiftKey: false,
              bubbles: true
            })
          );
          window.dispatchEvent(
            new KeyboardEvent("keyup", {
              key: "Meta",
              metaKey: false,
              shiftKey: false,
              bubbles: true
            })
          );
        });

        expect(redoMeta).toHaveBeenCalledTimes(1);
        expect(undoMeta).not.toHaveBeenCalled();

        // Pressing Shift while Ctrl+Z is still held must not fire Redo on modifier keydown.
        act(() => {
          window.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Control",
              ctrlKey: true,
              bubbles: true
            })
          );
          window.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "z",
              ctrlKey: true,
              bubbles: true
            })
          );
          window.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Shift",
              ctrlKey: true,
              shiftKey: true,
              bubbles: true
            })
          );
          window.dispatchEvent(
            new KeyboardEvent("keyup", {
              key: "Shift",
              ctrlKey: true,
              shiftKey: false,
              bubbles: true
            })
          );
          window.dispatchEvent(
            new KeyboardEvent("keyup", {
              key: "z",
              ctrlKey: true,
              shiftKey: false,
              bubbles: true
            })
          );
          window.dispatchEvent(
            new KeyboardEvent("keyup", {
              key: "Control",
              ctrlKey: false,
              shiftKey: false,
              bubbles: true
            })
          );
        });

        expect(undoCtrl).toHaveBeenCalledTimes(1);
        expect(redoCtrl).toHaveBeenCalledTimes(1);
      } finally {
        releaseListeners();
        disposeUndoCtrl();
        disposeRedoCtrl();
        disposeUndoMeta();
        disposeRedoMeta();
      }
    });

    it("allows backspace callback when canvas is focused", () => {
      const callback = jest.fn();
      registerComboCallback("backspace", { callback, preventDefault: true });

      // Create and focus a canvas element (simulating react-flow__renderer)
      const canvas = document.createElement("div");
      canvas.classList.add("react-flow__renderer");
      document.body.appendChild(canvas);
      canvas.focus();

      const { setKeysPressed } = useKeyPressedStore.getState();
      const event = new KeyboardEvent("keydown", { key: "Backspace" });
      act(() => {
        setKeysPressed({ backspace: true }, event);
      });

      // Backspace should work when canvas is focused
      expect(callback).toHaveBeenCalled();

      document.body.removeChild(canvas);
      unregisterComboCallback("backspace");
    });
  });

  describe("stacked combo registrations (scoping)", () => {
    // These cover the regression where a single shared slot per combo meant the
    // last mount overwrote earlier bindings and the first unmount deleted the
    // binding for every still-mounted component (e.g. several modals + the
    // toolbar all bind "escape"), so shortcuts intermittently stopped working.

    const pressEscape = () => {
      document.body.focus();
      const { setKeysPressed } = useKeyPressedStore.getState();
      act(() => {
        setKeysPressed(
          { escape: true },
          new KeyboardEvent("keydown", { key: "Escape" })
        );
        setKeysPressed({ escape: false });
      });
    };

    const pressSpace = () => {
      document.body.focus();
      const { setKeysPressed } = useKeyPressedStore.getState();
      act(() => {
        setKeysPressed(
          { " ": true },
          new KeyboardEvent("keydown", { key: " " })
        );
        setKeysPressed({ " ": false });
      });
    };

    it("fires the most recently registered binding for a shared combo", () => {
      const first = jest.fn();
      const second = jest.fn();
      const disposeFirst = registerComboCallback("escape", { callback: first });
      const disposeSecond = registerComboCallback("escape", {
        callback: second
      });

      pressEscape();

      expect(second).toHaveBeenCalledTimes(1);
      expect(first).not.toHaveBeenCalled();

      disposeFirst();
      disposeSecond();
    });

    it("keeps other bindings for the same combo when one is disposed", () => {
      const toolbar = jest.fn();
      const modal = jest.fn();
      const disposeToolbar = registerComboCallback("escape", {
        callback: toolbar
      });
      const disposeModal = registerComboCallback("escape", { callback: modal });

      // Modal (registered last) unmounts — the toolbar binding must survive.
      disposeModal();
      pressEscape();

      expect(toolbar).toHaveBeenCalledTimes(1);
      expect(modal).not.toHaveBeenCalled();

      disposeToolbar();
    });

    it("disposes the exact binding by identity, not the newest", () => {
      const a = jest.fn();
      const b = jest.fn();
      const disposeA = registerComboCallback("escape", { callback: a });
      const disposeB = registerComboCallback("escape", { callback: b });

      // Dispose the FIRST registration; the second (topmost) must still win.
      disposeA();
      pressEscape();

      expect(b).toHaveBeenCalledTimes(1);
      expect(a).not.toHaveBeenCalled();

      disposeB();
    });

    it("falls through to an active binding when the topmost is inactive", () => {
      const background = jest.fn();
      const foreground = jest.fn();
      const disposeBg = registerComboCallback("escape", {
        callback: background
      });
      const disposeFg = registerComboCallback("escape", {
        callback: foreground,
        active: false
      });

      pressEscape();

      expect(background).toHaveBeenCalledTimes(1);
      expect(foreground).not.toHaveBeenCalled();

      disposeBg();
      disposeFg();
    });

    it("falls through when the topmost binding's target cannot take focus", () => {
      // The regression: Space is bound by the node editor (open node menu) and
      // by the timeline (play/pause). Every open workspace tab stays mounted
      // and inactive ones are `inert`, so the background tab's binding sat on
      // top of the stack and swallowed Space for the visible editor.
      const visible = jest.fn();
      const background = jest.fn();

      const visibleEl = document.createElement("div");
      document.body.appendChild(visibleEl);
      const inertLayer = document.createElement("div");
      inertLayer.setAttribute("inert", "");
      const backgroundEl = document.createElement("div");
      inertLayer.appendChild(backgroundEl);
      document.body.appendChild(inertLayer);

      const disposeVisible = registerComboCallback(" ", {
        callback: visible,
        target: () => visibleEl
      });
      const disposeBackground = registerComboCallback(" ", {
        callback: background,
        target: () => backgroundEl
      });

      pressSpace();

      expect(visible).toHaveBeenCalledTimes(1);
      expect(background).not.toHaveBeenCalled();

      disposeVisible();
      disposeBackground();
      document.body.removeChild(visibleEl);
      document.body.removeChild(inertLayer);
    });

    it("fires nothing when every binding's target is unreachable", () => {
      const background = jest.fn();
      const detached = document.createElement("div");
      const dispose = registerComboCallback(" ", {
        callback: background,
        target: () => detached
      });

      pressSpace();

      expect(background).not.toHaveBeenCalled();
      dispose();
    });
  });

  describe("escape releases in-canvas editor focus", () => {
    // Regression: focus left in an in-node text editor (textarea, contentEditable,
    // Monaco) keeps every canvas/global shortcut suppressed, because suppression
    // keys off document.activeElement being editable. Native editors do not blur
    // themselves on Escape, so without this the only recovery was clicking the
    // empty pane. Escape now hands focus back to the canvas.

    const renderEditorInCanvas = (editable: HTMLElement) => {
      const renderer = document.createElement("div");
      renderer.classList.add("react-flow__renderer");
      renderer.appendChild(editable);
      document.body.appendChild(renderer);
      return renderer;
    };

    const pressEscape = (target: HTMLElement, defaultPrevented = false) => {
      const event = new KeyboardEvent("keydown", {
        key: "Escape",
        cancelable: true
      });
      Object.defineProperty(event, "target", { value: target });
      if (defaultPrevented) {
        event.preventDefault();
      }
      act(() => {
        useKeyPressedStore.getState().setKeysPressed({ escape: true }, event);
      });
    };

    it("blurs a focused in-canvas textarea so canvas shortcuts resume", () => {
      const textarea = document.createElement("textarea");
      const renderer = renderEditorInCanvas(textarea);
      textarea.focus();
      expect(document.activeElement).toBe(textarea);

      pressEscape(textarea);

      expect(document.activeElement).not.toBe(textarea);

      document.body.removeChild(renderer);
    });

    it("blurs a focused in-canvas Monaco editor on Escape", () => {
      const monacoRoot = document.createElement("div");
      monacoRoot.className = "monaco-editor";
      const textarea = document.createElement("textarea");
      monacoRoot.appendChild(textarea);
      const renderer = renderEditorInCanvas(monacoRoot);
      textarea.focus();

      pressEscape(textarea);

      expect(document.activeElement).not.toBe(textarea);

      document.body.removeChild(renderer);
    });

    it("keeps focus when the editor already handled Escape (defaultPrevented)", () => {
      const textarea = document.createElement("textarea");
      const renderer = renderEditorInCanvas(textarea);
      textarea.focus();

      pressEscape(textarea, true);

      expect(document.activeElement).toBe(textarea);

      document.body.removeChild(renderer);
    });

    it("does not blur inputs outside the workflow canvas", () => {
      const input = document.createElement("input");
      document.body.appendChild(input);
      input.focus();
      expect(document.activeElement).toBe(input);

      pressEscape(input);

      expect(document.activeElement).toBe(input);

      document.body.removeChild(input);
    });

    it("still fires the escape combo while blurring the editor", () => {
      const callback = jest.fn();
      const dispose = registerComboCallback("escape", { callback });
      const textarea = document.createElement("textarea");
      const renderer = renderEditorInCanvas(textarea);
      textarea.focus();

      pressEscape(textarea);

      expect(callback).toHaveBeenCalledTimes(1);
      expect(document.activeElement).not.toBe(textarea);

      dispose();
      document.body.removeChild(renderer);
    });

    it("does not treat a focused canvas-stage tile as a blocking widget for canvas combos", () => {
      const enterCb = jest.fn();
      const deleteCb = jest.fn();
      const disposeEnter = registerComboCallback("enter", {
        scope: "canvas",
        callback: enterCb
      });
      const disposeDelete = registerComboCallback("delete", {
        scope: "canvas",
        callback: deleteCb
      });

      const host = document.createElement("div");
      host.setAttribute("data-workflow-editor", "true");
      const tile = document.createElement("div");
      tile.setAttribute("data-stage-item-id", "item-1");
      tile.tabIndex = 0;
      const innerBtn = document.createElement("button");
      innerBtn.type = "button";
      tile.appendChild(innerBtn);
      host.appendChild(tile);
      document.body.appendChild(host);

      tile.focus();
      expect(document.activeElement).toBe(tile);

      const press = (key: string, target: HTMLElement) => {
        const down = new KeyboardEvent("keydown", { key, bubbles: true });
        Object.defineProperty(down, "target", { value: target });
        act(() => {
          useKeyPressedStore.getState().setKeysPressed({ [key.toLowerCase()]: true }, down);
          useKeyPressedStore.getState().setKeysPressed({ [key.toLowerCase()]: false });
        });
      };

      press("Enter", tile);
      press("Delete", tile);
      expect(enterCb).toHaveBeenCalledTimes(1);
      expect(deleteCb).toHaveBeenCalledTimes(1);

      // A focused button inside the tile still owns its activation key (Enter).
      innerBtn.focus();
      press("Enter", innerBtn);
      expect(enterCb).toHaveBeenCalledTimes(1);

      disposeEnter();
      disposeDelete();
      document.body.removeChild(host);
    });
  });

  describe("helper functions", () => {
    it("isKeyPressed returns correct value", () => {
      const { setKeysPressed, isKeyPressed } = useKeyPressedStore.getState();
      act(() => {
        setKeysPressed({ a: true });
      });

      expect(isKeyPressed("a")).toBe(true);
      expect(isKeyPressed("b")).toBe(false);
    });

    it("isAnyKeyPressed returns true when keys are pressed", () => {
      const { setKeysPressed, isAnyKeyPressed } = useKeyPressedStore.getState();
      act(() => {
        setKeysPressed({ a: true });
      });

      expect(isAnyKeyPressed()).toBe(true);
    });

    it("isAnyKeyPressed returns false when no keys are pressed", () => {
      const { isAnyKeyPressed } = useKeyPressedStore.getState();
      expect(isAnyKeyPressed()).toBe(false);
    });

    it("getPressedKeys returns all pressed keys", () => {
      const { setKeysPressed, getPressedKeys } = useKeyPressedStore.getState();
      act(() => {
        setKeysPressed({ a: true, b: true, c: true });
      });

      const pressedKeys = getPressedKeys();
      expect(pressedKeys).toHaveLength(3);
      expect(pressedKeys).toContain("a");
      expect(pressedKeys).toContain("b");
      expect(pressedKeys).toContain("c");
    });
  });
});
