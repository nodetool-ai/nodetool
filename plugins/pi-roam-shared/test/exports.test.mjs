import assert from "node:assert/strict";
import { it } from "node:test";
import { validateTimelineSequence } from "@nodetool-ai/execution/timeline-debug";

import { applyEdits, emptyCut, insertMedia } from "../../pi-roam-timeline/sequence/edit.ts";
import { asTimeline } from "../../pi-roam-timeline/sequence/export.ts";

const id = () => crypto.randomUUID().replaceAll("-", "");

it("validates a trimmed clip and title without dropping fields on save", () => {
  const title = applyEdits(emptyCut(), [{
    op: "addText", id: id(), trackId: "titles", startMs: 150, durationMs: 2000, text: "Canyon", position: "bottom"
  }]);
  const cut = insertMedia(title, {
    id: id(), startMs: 0, durationMs: 2500, trackId: "picture",
    body: { kind: "video", name: "Canyon", mediaId: id(), inPointMs: 500, sourceDurationMs: 5000, byteLength: 1024 }
  });
  const { document, ...meta } = JSON.parse(JSON.stringify(asTimeline(cut, "Canyon")));
  assert.deepEqual(validateTimelineSequence(document, meta), { ok: true, errors: [], warnings: [] });
  assert.equal(document.clips.length, 2);
  assert.equal(document.clips[0].outPointMs, 3000);
  assert.equal(meta.durationMs, 2500);
});
