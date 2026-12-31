import { expect, it, vi } from "vitest";

import { createSectionActions } from "../src/components/Tracks/sectionRange.js";
import { createTimelineInstance } from "../src/stores/TimelineInstance.js";

const range = { fromMs: 100, toMs: 600 };

it("keeps a completed section edit from moving the selection on another sequence", async () => {
  const instance = createTimelineInstance();
  instance.doc.setState({ sequenceId: "first" });
  const actions = createSectionActions(instance, async () => ({}));
  const pending = actions.duplicateRange(range);
  instance.doc.setState({ sequenceId: "second" });
  instance.ui.getState().setSectionRange(range);
  await pending;
  expect(instance.ui.getState().sectionRange).toEqual(range);
});

it("selects the length that was pasted when the clipboard changes during the write", async () => {
  const instance = createTimelineInstance();
  instance.doc.setState({ sequenceId: "first" });
  const actions = createSectionActions(instance, async () => ({}));
  await actions.copyRange(range);
  const pending = actions.pasteAtPlayhead();
  await actions.copyRange({ fromMs: 0, toMs: 900 });
  await pending;
  expect(instance.ui.getState().sectionRange).toEqual({ fromMs: 0, toMs: 500 });
});

it("dispatches the cut to the same sequence it copied", async () => {
  const instance = createTimelineInstance();
  instance.doc.setState({ sequenceId: "first" });
  const apply = vi.fn(async () => {
    expect(instance.doc.getState().sequenceId).toBe("first");
    return {};
  });
  const pending = createSectionActions(instance, apply).cutRange(range);
  instance.doc.setState({ sequenceId: "second" });
  await pending;
  expect(apply).toHaveBeenCalledWith({ op: "delete_time", ...range });
});
