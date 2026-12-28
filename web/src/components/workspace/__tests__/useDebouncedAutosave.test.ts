import { renderHook } from "@testing-library/react";
import {
  AUTOSAVE_DELAY_MS,
  useDebouncedAutosave
} from "../useDebouncedAutosave";

type Props = Parameters<typeof useDebouncedAutosave<string>>[0];

const setup = (initial: Partial<Props> = {}) => {
  const save = jest.fn();
  const props: Props = {
    value: "a",
    enabled: true,
    dirty: true,
    saving: false,
    failed: false,
    save,
    ...initial
  };
  const hook = renderHook((p: Props) => useDebouncedAutosave(p), {
    initialProps: props
  });
  return { save, props, ...hook };
};

describe("useDebouncedAutosave", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("saves once typing has paused", () => {
    const { save, props, rerender } = setup();
    jest.advanceTimersByTime(AUTOSAVE_DELAY_MS - 1);
    rerender({ ...props, value: "ab" });
    jest.advanceTimersByTime(AUTOSAVE_DELAY_MS - 1);
    expect(save).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("does nothing while disabled, clean or saving", () => {
    for (const initial of [
      { enabled: false },
      { dirty: false },
      { saving: true }
    ]) {
      const { save, unmount } = setup(initial);
      jest.advanceTimersByTime(AUTOSAVE_DELAY_MS * 2);
      unmount();
      expect(save).not.toHaveBeenCalled();
    }
  });

  it("does not retry a failed save until the content changes", () => {
    const { save, props, rerender } = setup();
    jest.advanceTimersByTime(AUTOSAVE_DELAY_MS);
    expect(save).toHaveBeenCalledTimes(1);
    rerender({ ...props, failed: true });
    jest.advanceTimersByTime(AUTOSAVE_DELAY_MS * 3);
    expect(save).toHaveBeenCalledTimes(1);
    rerender({ ...props, failed: true, value: "b" });
    jest.advanceTimersByTime(AUTOSAVE_DELAY_MS);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("saves pending edits when the editor closes", () => {
    const { save, unmount } = setup();
    unmount();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("ASTRA-WEB-UI-3: serializes edits made during an in-flight save and flushes them after unmount", async () => {
    let resolveFirst!: () => void;
    const savedValues: string[] = [];
    const save = jest.fn((val: string) => {
      savedValues.push(val);
      if (savedValues.length === 1) {
        return new Promise<void>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve();
    });

    const initialProps: Props = {
      value: "A",
      enabled: true,
      dirty: true,
      saving: false,
      failed: false,
      save
    };
    const { rerender, unmount } = renderHook((p: Props) => useDebouncedAutosave(p), {
      initialProps
    });

    // Start in-flight save for A.
    jest.advanceTimersByTime(AUTOSAVE_DELAY_MS);
    expect(savedValues).toEqual(["A"]);

    // Edit to B while A is still in flight, then unmount.
    rerender({ ...initialProps, value: "B", saving: true });
    unmount();

    // Must not start B concurrently while A is still running.
    expect(savedValues).toEqual(["A"]);

    // Once A completes, B is persisted against A's acknowledged baseline.
    resolveFirst();
    await Promise.resolve();
    await Promise.resolve();
    expect(savedValues).toEqual(["A", "B"]);
  });

  it("ASTRA-WEB-UI-3: flushes pending edits when switching out of edit mode before debounce expires", () => {
    const { save, props, rerender } = setup({ value: "draft-1" });
    jest.advanceTimersByTime(AUTOSAVE_DELAY_MS / 2);
    expect(save).not.toHaveBeenCalled();

    rerender({ ...props, value: "draft-1", enabled: false });
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith("draft-1");
  });

  it("ASTRA-WEB-UI-3: does not flush when blocked by a conflict", () => {
    const { save, props, rerender, unmount } = setup({
      value: "conflicted",
      blocked: true
    });
    jest.advanceTimersByTime(AUTOSAVE_DELAY_MS * 2);
    rerender({ ...props, value: "conflicted", blocked: true, enabled: false });
    unmount();
    expect(save).not.toHaveBeenCalled();
  });

  it("ASTRA-R2-WEB-13: flushes a revert back to the original baseline when switching to View during an in-flight save", async () => {
    let resolveFirst!: () => void;
    const savedValues: string[] = [];
    const save = jest.fn((val: string) => {
      savedValues.push(val);
      if (savedValues.length === 1) {
        return new Promise<void>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve();
    });

    const baseProps: Props = {
      value: "B",
      enabled: true,
      dirty: true,
      saving: false,
      failed: false,
      save
    };
    const { rerender } = renderHook((p: Props) => useDebouncedAutosave(p), {
      initialProps: baseProps
    });

    // Save for B starts and remains in flight.
    jest.advanceTimersByTime(AUTOSAVE_DELAY_MS);
    expect(savedValues).toEqual(["B"]);

    // User reverts back to original A while B is still saving -> dirty becomes false!
    rerender({ ...baseProps, value: "A", dirty: false, saving: true });
    // User switches to View (enabled: false) before B resolves.
    rerender({ ...baseProps, value: "A", dirty: false, saving: true, enabled: false });

    // B finishes -> follow-up flush MUST persist A so storage matches the final visible value.
    resolveFirst();
    await Promise.resolve();
    await Promise.resolve();
    expect(savedValues).toEqual(["B", "A"]);
  });
});
