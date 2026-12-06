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
});
