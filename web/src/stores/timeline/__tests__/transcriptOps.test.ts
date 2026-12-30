import { makeClip, splitClip } from "@nodetool-ai/timeline";
import type {
  CaptionWord,
  CaptionWordKind,
  TimelineClip,
  TranscriptLine
} from "@nodetool-ai/timeline";
import { timelineDocument } from "@nodetool-ai/protocol/api-schemas/timeline.js";

import {
  PLACEHOLDER_BEAT_MS,
  applyEditorEdits,
  buildTranscriptDoc,
  cutWordRange,
  hasWords,
  isFillerWord,
  isTranscriptClip,
  isVoiceoverBeat,
  migrateTranscriptToClips,
  pasteClipsAt,
  reconcileTranscript,
  reflowGenerated,
  relabelWord,
  removeFillers,
  resolveSelectionRange,
  rippleDeleteRange,
  snapshotSeededTranscript,
  voiceoverTrackId
} from "@nodetool-ai/timeline-editor/stores/transcriptOps";

// ── Fixtures ─────────────────────────────────────────────────────────────────

const beat = (
  id: string,
  opts: {
    startMs?: number;
    durationMs?: number;
    prompt?: string;
    words?: CaptionWord[];
    imported?: boolean;
    paragraphId?: string;
  } = {}
): TimelineClip =>
  makeClip({
    id,
    paragraphId: opts.paragraphId ?? id,
    trackId: "audio",
    mediaType: "audio",
    bindingKind: "text-to-audio",
    sourceType: opts.imported ? "imported" : "generated",
    startMs: opts.startMs ?? 0,
    durationMs: opts.durationMs ?? 0,
    prompt: opts.prompt,
    status: opts.words ? "generated" : "draft",
    currentAssetId: opts.words ? `${id}-asset` : undefined,
    caption: opts.words ? { words: opts.words } : undefined
  });

const words = (...pairs: Array<[string, number, number]>): CaptionWord[] =>
  pairs.map(([word, startMs, endMs]) => ({ word, startMs, endMs }));

// ── Clip classification ──────────────────────────────────────────────────────

describe("clip classification", () => {
  it("treats a draft voiceover beat as a transcript clip", () => {
    const c = beat("a", { prompt: "hi" });
    expect(isVoiceoverBeat(c)).toBe(true);
    expect(hasWords(c)).toBe(false);
    expect(isTranscriptClip(c)).toBe(true);
  });

  it("treats imported media with words as a transcript clip", () => {
    const c = makeClip({
      id: "v",
      mediaType: "video",
      sourceType: "imported",
      caption: { words: words(["hello", 0, 300]) }
    });
    expect(isVoiceoverBeat(c)).toBe(false);
    expect(isTranscriptClip(c)).toBe(true);
  });

  it("excludes plain media with no speech", () => {
    const music = makeClip({
      id: "m",
      mediaType: "audio",
      sourceType: "imported"
    });
    expect(isTranscriptClip(music)).toBe(false);
  });
});

// ── Projection ───────────────────────────────────────────────────────────────

describe("buildTranscriptDoc", () => {
  it("projects clips in timeline order into absolute-timed tokens", () => {
    const a = beat("a", {
      startMs: 0,
      durationMs: 1000,
      words: words(["one", 0, 400], ["two", 400, 900])
    });
    const b = beat("b", {
      startMs: 1000,
      durationMs: 800,
      words: words(["three", 0, 500])
    });
    const doc = buildTranscriptDoc([b, a]); // unsorted input

    expect(doc.segments.map((s) => s.clipIds)).toEqual([["a"], ["b"]]);
    expect(doc.durationMs).toBe(1800);

    // Tokens carry absolute timeline positions (clip.startMs + word time).
    expect(doc.segments[0].tokens.map((t) => [t.text, t.startMs, t.endMs])).toEqual([
      ["one", 0, 400],
      ["two", 400, 900]
    ]);
    expect(doc.segments[1].tokens[0]).toMatchObject({
      text: "three",
      startMs: 1000,
      endMs: 1500
    });
  });

  it("represents an un-voiced beat as a draft segment", () => {
    const draft = beat("d", { prompt: "to be spoken" });
    const doc = buildTranscriptDoc([draft]);
    expect(doc.segments[0].isDraft).toBe(true);
    expect(doc.segments[0].draftText).toBe("to be spoken");
    expect(doc.segments[0].tokens).toEqual([]);
  });

  it("classifies generated vs imported segments and excludes plain media", () => {
    const gen = beat("g", { durationMs: 1000, words: words(["hi", 0, 300]) });
    const imp = makeClip({
      id: "i",
      mediaType: "video",
      sourceType: "imported",
      startMs: 1000,
      durationMs: 500,
      caption: { words: words(["bye", 0, 200]) }
    });
    const music = makeClip({
      id: "m",
      mediaType: "audio",
      sourceType: "imported",
      startMs: 2000,
      durationMs: 4000
    });
    const doc = buildTranscriptDoc([gen, imp, music]);
    expect(doc.segments.map((s) => [s.clipIds[0], s.kind])).toEqual([
      ["g", "generated"],
      ["i", "imported"]
    ]);
  });

  it("groups consecutive clips that share a paragraphId into one paragraph", () => {
    // Two halves of a split beat share a paragraphId; a separate beat does not.
    const left = beat("L", {
      startMs: 0,
      durationMs: 400,
      words: words(["hello", 0, 400]),
      paragraphId: "p1"
    });
    const right = beat("R", {
      startMs: 400,
      durationMs: 500,
      words: words(["world", 0, 500]),
      paragraphId: "p1"
    });
    const other = beat("O", {
      startMs: 900,
      durationMs: 600,
      words: words(["again", 0, 600]),
      paragraphId: "p2"
    });
    const doc = buildTranscriptDoc([left, right, other]);
    expect(doc.segments.map((s) => s.clipIds)).toEqual([["L", "R"], ["O"]]);
    // The merged paragraph flows both clips' words in order.
    expect(doc.segments[0].tokens.map((t) => t.text)).toEqual(["hello", "world"]);
    expect(doc.segments[0].tokens[1]).toMatchObject({ clipId: "R", startMs: 400 });
  });
});

// ── Layout ───────────────────────────────────────────────────────────────────

describe("reflowGenerated", () => {
  it("lays voiceover beats end-to-end in timeline order", () => {
    const a = beat("a", { startMs: 0, durationMs: 1000 });
    const b = beat("b", { startMs: 1000, durationMs: 2000 });
    const out = reflowGenerated([a, b]);
    expect(out.clips.find((c) => c.id === "a")!.startMs).toBe(0);
    expect(out.clips.find((c) => c.id === "b")!.startMs).toBe(1000);
    expect(out.durationMs).toBe(3000);
  });

  it("reorders beats when given an explicit order", () => {
    const a = beat("a", { startMs: 0, durationMs: 1000 });
    const b = beat("b", { startMs: 1000, durationMs: 2000 });
    const out = reflowGenerated([a, b], ["b", "a"]);
    expect(out.clips.find((c) => c.id === "b")!.startMs).toBe(0);
    expect(out.clips.find((c) => c.id === "a")!.startMs).toBe(2000);
    expect(out.durationMs).toBe(3000);
  });

  it("uses a placeholder length for un-voiced beats", () => {
    const a = beat("a", { startMs: 0, durationMs: 0 });
    const out = reflowGenerated([a]);
    expect(out.clips[0].durationMs).toBe(PLACEHOLDER_BEAT_MS);
    expect(out.durationMs).toBe(PLACEHOLDER_BEAT_MS);
  });

  it("leaves non-beat clips in place and spans them in the duration", () => {
    const a = beat("a", { startMs: 0, durationMs: 1000 });
    const stray = makeClip({
      id: "stray",
      mediaType: "video",
      sourceType: "imported",
      startMs: 5000,
      durationMs: 500
    });
    const out = reflowGenerated([a, stray]);
    expect(out.clips.find((c) => c.id === "stray")!.startMs).toBe(5000);
    expect(out.durationMs).toBe(5500);
  });

  // A pre-recorded voiceover imported through the transcript panel: captioned,
  // but not a text-to-audio beat.
  const recording = (id: string, startMs: number, durationMs: number) =>
    makeClip({
      id,
      paragraphId: id,
      trackId: "audio",
      mediaType: "audio",
      sourceType: "imported",
      startMs,
      durationMs,
      currentAssetId: `${id}-asset`,
      caption: { words: words(["hello", 0, 400]) }
    });
  const startOf = (clips: TimelineClip[], id: string) =>
    clips.find((c) => c.id === id)!.startMs;

  it("keeps a new beat after an imported recording instead of on top of it", () => {
    const rec = recording("rec", 0, 5000);
    const draft = beat("draft", { startMs: 5000, durationMs: PLACEHOLDER_BEAT_MS });
    const out = reflowGenerated([rec, draft]);
    expect(startOf(out.clips, "rec")).toBe(0);
    expect(startOf(out.clips, "draft")).toBe(5000);
  });

  it("keeps a recording between two beats in its place", () => {
    const a = beat("a", { startMs: 0, durationMs: 1000 });
    const rec = recording("rec", 1000, 4000);
    const b = beat("b", { startMs: 5000, durationMs: 2000 });
    const out = reflowGenerated([a, rec, b]);
    expect(out.clips).toEqual([a, rec, b]);
  });

  it("keeps the pauses an assembled script put between its lines", () => {
    const a = beat("a", { startMs: 0, durationMs: 1000 });
    const b = beat("b", { startMs: 1500, durationMs: 1000 });
    const out = reflowGenerated([a, b]);
    expect(startOf(out.clips, "b")).toBe(1500);
  });

  it("moves a recording after a beat by the beat's change in length", () => {
    const a = beat("a", { startMs: 0, durationMs: 4200 });
    const rec = recording("rec", 3500, 4000);
    const out = reflowGenerated(
      [a, rec],
      undefined,
      new Map([["a", PLACEHOLDER_BEAT_MS]])
    );
    expect(startOf(out.clips, "a")).toBe(0);
    expect(startOf(out.clips, "rec")).toBe(4700);
    expect(out.durationMs).toBe(8700);
  });

  it("reorders a recording along with the beats", () => {
    const a = beat("a", { startMs: 0, durationMs: 1000 });
    const rec = recording("rec", 1000, 4000);
    const out = reflowGenerated([a, rec], ["rec", "a"]);
    expect(startOf(out.clips, "rec")).toBe(0);
    expect(startOf(out.clips, "a")).toBe(4000);
  });
});

// ── Ripple delete ────────────────────────────────────────────────────────────

describe("voiceoverTrackId", () => {
  const tracks = [
    { id: "shots", type: "video", name: "Shots" },
    { id: "shot-audio", type: "audio", name: "Shot audio" },
    { id: "vo", type: "audio", name: "Voiceover" }
  ];

  it("picks the track the voiceover already sits on", () => {
    const line = { ...beat("a", { durationMs: 1000 }), trackId: "shot-audio" };
    expect(voiceoverTrackId([line], tracks)).toBe("shot-audio");
  });

  it("picks the Voiceover track over a linked cut's shot audio", () => {
    expect(voiceoverTrackId([], tracks)).toBe("vo");
  });

  it("falls back to the first empty audio track, and to none without one", () => {
    expect(voiceoverTrackId([], [{ id: "m", type: "audio", name: "Music" }])).toBe("m");
    expect(voiceoverTrackId([], [{ id: "v", type: "video", name: "Video" }])).toBeUndefined();
  });

  it("does not put a new beat on a track that holds music", () => {
    const music = { ...beat("song", { durationMs: 8000 }), trackId: "m", bindingKind: undefined };
    expect(voiceoverTrackId([music], [{ id: "m", type: "audio", name: "Music" }])).toBeUndefined();
  });
});

describe("rippleDeleteRange", () => {
  it("excises an interior span, splitting the clip and rebasing the tail words", () => {
    const c = beat("c", {
      startMs: 0,
      durationMs: 900,
      words: words(["hello", 0, 300], ["um", 300, 500], ["world", 500, 900])
    });
    const out = rippleDeleteRange([c], 300, 500);
    expect(out.clips).toHaveLength(2);
    const [head, tail] = out.clips;
    expect(head.id).toBe("c"); // head keeps the original id + paragraphId
    expect(head).toMatchObject({ startMs: 0, durationMs: 300, inPointMs: 0 });
    expect(head.caption!.words).toEqual([{ word: "hello", startMs: 0, endMs: 300 }]);
    expect(tail).toMatchObject({ startMs: 300, durationMs: 400, inPointMs: 500 });
    expect(tail.paragraphId).toBe("c"); // tail stays in the same paragraph
    expect(tail.caption!.words).toEqual([{ word: "world", startMs: 0, endMs: 400 }]);
    expect(out.durationMs).toBe(700);
  });

  it("ripples clips after the cut left by the span length", () => {
    const a = beat("a", { startMs: 0, durationMs: 1000, words: words(["x", 0, 1000]) });
    const b = beat("b", { startMs: 1000, durationMs: 1000, words: words(["y", 0, 1000]) });
    const out = rippleDeleteRange([a, b], 200, 500); // span 300
    expect(out.clips.find((c) => c.id === "b")!.startMs).toBe(700);
    expect(out.durationMs).toBe(1700);
  });

  it("drops a fully-covered clip", () => {
    const c = beat("c", { startMs: 0, durationMs: 500, words: words(["x", 0, 500]) });
    const out = rippleDeleteRange([c], 0, 500);
    expect(out.clips).toHaveLength(0);
    expect(out.durationMs).toBe(0);
  });

  it("links the head remnants and the tail remnants of a linked pair separately (S4)", () => {
    const audio = {
      ...beat("a", { startMs: 0, durationMs: 900, words: words(["x", 0, 300], ["y", 600, 900]) }),
      linkId: "L"
    };
    const video: TimelineClip = makeClip({
      id: "v",
      trackId: "video",
      mediaType: "video",
      sourceType: "imported",
      startMs: 0,
      durationMs: 900,
      linkId: "L"
    });
    const out = rippleDeleteRange([audio, video], 300, 600);
    expect(out.clips).toHaveLength(4);
    const heads = out.clips.filter((c) => c.startMs === 0);
    const tails = out.clips.filter((c) => c.startMs === 300);
    expect(heads).toHaveLength(2);
    expect(tails).toHaveLength(2);
    expect(heads[0].linkId).toBeDefined();
    expect(heads[0].linkId).toBe(heads[1].linkId);
    expect(tails[0].linkId).toBe(tails[1].linkId);
    expect(heads[0].linkId).not.toBe(tails[0].linkId);
    expect(heads[0].linkId).not.toBe("L");
  });
});

describe("relabelWord", () => {
  it("rewrites a word's text without changing its timing or duration", () => {
    const c = beat("c", {
      startMs: 0,
      durationMs: 900,
      words: words(["helo", 0, 300], ["world", 300, 900])
    });
    const out = relabelWord([c], "c", 0, "hello");
    expect(out[0].caption!.words[0]).toEqual({ word: "hello", startMs: 0, endMs: 300 });
    expect(out[0].durationMs).toBe(900);
  });
});

describe("resolveSelectionRange", () => {
  const a = beat("a", {
    startMs: 0,
    durationMs: 900,
    words: words(["hello", 0, 300], ["um", 300, 500], ["world", 500, 900])
  });
  const doc = buildTranscriptDoc([a]);

  it("resolves a collapsed selection to one word's span", () => {
    const range = resolveSelectionRange(
      doc,
      { clipId: "a", wordIndex: 1 },
      { clipId: "a", wordIndex: 1 }
    );
    expect(range).toMatchObject({ startMs: 300, endMs: 500 });
    expect(range!.tokens.map((t) => t.text)).toEqual(["um"]);
  });

  it("normalizes reversed endpoints", () => {
    const range = resolveSelectionRange(
      doc,
      { clipId: "a", wordIndex: 2 },
      { clipId: "a", wordIndex: 0 }
    );
    expect(range).toMatchObject({ startMs: 0, endMs: 900 });
    expect(range!.tokens.map((t) => t.text)).toEqual(["hello", "um", "world"]);
  });

  it("returns null when an endpoint is gone", () => {
    expect(
      resolveSelectionRange(
        doc,
        { clipId: "a", wordIndex: 0 },
        { clipId: "missing", wordIndex: 0 }
      )
    ).toBeNull();
  });
});

// ── Reconcile (freeform edit → media) ────────────────────────────────────────

describe("reconcileTranscript", () => {
  const make = () =>
    beat("c", {
      startMs: 0,
      durationMs: 900,
      words: words(["a", 0, 300], ["b", 300, 600], ["c", 600, 900])
    });

  it("relabels words whose text changed, without moving media", () => {
    const out = reconcileTranscript([make()], [
      { clipId: "c", wordIndex: 0, text: "A" },
      { clipId: "c", wordIndex: 1, text: "b" },
      { clipId: "c", wordIndex: 2, text: "c" }
    ]);
    expect(out.clips[0].caption!.words.map((w) => w.word)).toEqual(["A", "b", "c"]);
    expect(out.durationMs).toBe(900);
  });

  it("ripple-cuts words deleted from the text", () => {
    const out = reconcileTranscript([make()], [
      { clipId: "c", wordIndex: 0, text: "a" },
      { clipId: "c", wordIndex: 2, text: "c" }
    ]);
    const texts = buildTranscriptDoc(out.clips)
      .segments.flatMap((s) => s.tokens)
      .map((t) => t.text);
    expect(texts).toEqual(["a", "c"]);
    expect(out.durationMs).toBe(600);
  });

  it("relabels and cuts in the same edit", () => {
    const out = reconcileTranscript([make()], [
      { clipId: "c", wordIndex: 0, text: "AA" },
      { clipId: "c", wordIndex: 2, text: "c" }
    ]);
    const texts = buildTranscriptDoc(out.clips)
      .segments.flatMap((s) => s.tokens)
      .map((t) => t.text);
    expect(texts).toEqual(["AA", "c"]);
  });
});

describe("applyEditorEdits", () => {
  it("creates a draft beat from a newly-typed line", () => {
    const out = applyEditorEdits(
      [],
      { survivors: [], draftUpdates: [], newDraftTexts: ["hello world"] },
      "audio"
    );
    expect(out.clips).toHaveLength(1);
    expect(out.clips[0]).toMatchObject({
      bindingKind: "text-to-audio",
      prompt: "hello world",
      status: "draft",
      trackId: "audio"
    });
  });

  it("updates a kept draft and removes a draft whose text is gone", () => {
    const d1 = beat("d1", { prompt: "one" });
    const d2 = beat("d2", { prompt: "two" });
    const out = applyEditorEdits(
      [d1, d2],
      { survivors: [], draftUpdates: [{ clipId: "d1", text: "ONE" }], newDraftTexts: [] },
      "audio"
    );
    expect(out.clips.find((c) => c.id === "d1")?.prompt).toBe("ONE");
    expect(out.clips.find((c) => c.id === "d2")).toBeUndefined();
  });

  it("reconciles voiced words alongside drafts", () => {
    const v = beat("v", {
      startMs: 0,
      durationMs: 600,
      words: words(["a", 0, 300], ["b", 300, 600])
    });
    const out = applyEditorEdits(
      [v],
      { survivors: [{ clipId: "v", wordIndex: 0, text: "a" }], draftUpdates: [], newDraftTexts: [] },
      "audio"
    );
    const texts = buildTranscriptDoc(out.clips)
      .segments.flatMap((s) => s.tokens)
      .map((t) => t.text);
    expect(texts).toEqual(["a"]);
  });

  it("appends a typed line after the last paragraph, not after a music bed", () => {
    const v = beat("v", { startMs: 0, durationMs: 2000, words: words(["hi", 0, 300]) });
    const music = makeClip({
      id: "music",
      trackId: "music",
      mediaType: "audio",
      sourceType: "imported",
      startMs: 0,
      durationMs: 60000
    });
    const out = applyEditorEdits(
      [v, music],
      { survivors: [{ clipId: "v", wordIndex: 0, text: "hi" }], draftUpdates: [], newDraftTexts: ["next"] },
      "audio"
    );
    expect(out.clips.find((c) => c.prompt === "next")?.startMs).toBe(2000);
  });

  describe("keeps the layout of beats the edit did not add or remove (S1)", () => {
    const spaced = (): TimelineClip[] => [
      beat("a", { startMs: 0, durationMs: 1000, words: words(["helo", 0, 500]) }),
      beat("b", { startMs: 2500, durationMs: 1000, words: words(["there", 0, 500]) }),
      beat("c", { startMs: 6000, durationMs: 1000, words: words(["friend", 0, 500]) })
    ];
    const starts = (clips: TimelineClip[]): Array<[string, number]> =>
      clips.map((c) => [c.id, c.startMs]);
    const all = (text: string) => [
      { clipId: "a", wordIndex: 0, text },
      { clipId: "b", wordIndex: 0, text: "there" },
      { clipId: "c", wordIndex: 0, text: "friend" }
    ];

    it("does not move any beat when a word is relabeled", () => {
      const out = applyEditorEdits(
        spaced(),
        { survivors: all("hello"), draftUpdates: [], newDraftTexts: [] },
        "audio"
      );
      expect(out.clips[0].caption?.words[0].word).toBe("hello");
      expect(starts(out.clips)).toEqual([
        ["a", 0],
        ["b", 2500],
        ["c", 6000]
      ]);
      expect(out.durationMs).toBe(7000);
    });

    it("ripples a cut word without re-laying the remaining gaps", () => {
      const out = applyEditorEdits(
        spaced(),
        {
          survivors: all("helo").filter((w) => w.clipId !== "b"),
          draftUpdates: [],
          newDraftTexts: []
        },
        "audio"
      );
      // The tail remnant of "b" (a fresh id) stays at 2500, "c" moves by the cut.
      expect(out.clips.map((c) => c.startMs)).toEqual([0, 2500, 5500]);
    });

    it("appends a new line after the last clip and keeps existing gaps", () => {
      const out = applyEditorEdits(
        spaced(),
        { survivors: all("helo"), draftUpdates: [], newDraftTexts: ["more"] },
        "audio"
      );
      expect(starts(out.clips).slice(0, 3)).toEqual([
        ["a", 0],
        ["b", 2500],
        ["c", 6000]
      ]);
      expect(out.clips[3]).toMatchObject({ prompt: "more", startMs: 7000 });
    });

    it("closes only the gap a removed draft leaves", () => {
      const clips = [
        beat("a", { startMs: 0, durationMs: 1000, words: words(["one", 0, 500]) }),
        beat("d", { startMs: 2000, durationMs: PLACEHOLDER_BEAT_MS, prompt: "draft" }),
        beat("c", { startMs: 6000, durationMs: 1000, words: words(["two", 0, 500]) })
      ];
      const out = applyEditorEdits(
        clips,
        {
          survivors: [
            { clipId: "a", wordIndex: 0, text: "one" },
            { clipId: "c", wordIndex: 0, text: "two" }
          ],
          draftUpdates: [],
          newDraftTexts: []
        },
        "audio"
      );
      expect(starts(out.clips)).toEqual([
        ["a", 0],
        ["c", 3000]
      ]);
    });
  });
});

// ── Move (cut / paste) ───────────────────────────────────────────────────────

describe("cutWordRange", () => {
  it("removes a span (ripple) and returns it as a 0-based block", () => {
    const c = beat("c", {
      startMs: 0,
      durationMs: 900,
      words: words(["a", 0, 300], ["b", 300, 600], ["c", 600, 900])
    });
    const cut = cutWordRange([c], 300, 600); // cut "b"
    expect(cut.extracted).toHaveLength(1);
    expect(cut.extracted[0]).toMatchObject({
      startMs: 0,
      durationMs: 300,
      inPointMs: 300
    });
    expect(cut.extracted[0].caption!.words).toEqual([
      { word: "b", startMs: 0, endMs: 300 }
    ]);
    // What remains reads "a c" and the gap is closed.
    const texts = buildTranscriptDoc(cut.clips)
      .segments.flatMap((s) => s.tokens)
      .map((t) => t.text);
    expect(texts).toEqual(["a", "c"]);
    expect(cut.durationMs).toBe(600);
  });
});

describe("pasteClipsAt", () => {
  it("opens a gap at the target and drops the block in", () => {
    const c = beat("c", {
      startMs: 0,
      durationMs: 600,
      words: words(["a", 0, 300], ["b", 300, 600])
    });
    const block = [
      beat("x", {
        startMs: 0,
        durationMs: 300,
        words: words(["x", 0, 300]),
        paragraphId: "px"
      })
    ];
    const out = pasteClipsAt([c], 300, block);
    const xClip = out.clips.find((cl) => cl.caption?.words[0]?.word === "x")!;
    expect(xClip.startMs).toBe(300);
    expect(out.durationMs).toBe(900);
  });

  it("links the split halves of a linked pair per side (S4)", () => {
    const pair = ["a", "v"].map((id) => ({
      ...beat(id, { startMs: 0, durationMs: 600, words: words([id, 0, 600]) }),
      linkId: "L"
    }));
    const block = [beat("x", { durationMs: 300, words: words(["x", 0, 300]) })];
    const out = pasteClipsAt(pair, 300, block);
    const heads = out.clips.filter((c) => c.startMs === 0);
    const tails = out.clips.filter((c) => c.startMs === 600);
    expect(heads.map((c) => c.linkId)).toEqual([heads[0].linkId, heads[0].linkId]);
    expect(tails.map((c) => c.linkId)).toEqual([tails[0].linkId, tails[0].linkId]);
    expect(new Set([heads[0].linkId, tails[0].linkId, "L"]).size).toBe(3);
  });
});

// ── Filler words ─────────────────────────────────────────────────────────────

describe("filler words", () => {
  it("recognizes non-lexical fillers, ignoring case and trailing punctuation", () => {
    expect(isFillerWord("um")).toBe(true);
    expect(isFillerWord("Uh,")).toBe(true);
    expect(isFillerWord("world")).toBe(false);
    expect(isFillerWord("like")).toBe(false); // deliberately not a default filler
  });

  it("classifies filler tokens in the projection", () => {
    const c = beat("c", {
      startMs: 0,
      durationMs: 500,
      words: words(["um", 0, 200], ["hi", 200, 500])
    });
    const tokens = buildTranscriptDoc([c]).segments[0].tokens;
    expect(tokens.find((t) => t.text === "um")!.kind).toBe("filler");
    expect(tokens.find((t) => t.text === "hi")!.kind).toBe("word");
  });

  it("ripple-cuts every filler in one pass, keeping the rest in order", () => {
    const c = beat("c", {
      startMs: 0,
      durationMs: 1200,
      words: words(
        ["um", 0, 200],
        ["okay", 200, 500],
        ["uh", 500, 700],
        ["sure", 700, 1200]
      )
    });
    const out = removeFillers([c]);
    const texts = buildTranscriptDoc(out.clips)
      .segments.flatMap((s) => s.tokens)
      .map((t) => t.text);
    expect(texts).toEqual(["okay", "sure"]);
    expect(out.durationMs).toBe(800);
  });

  // F16: `kind` was missing from the Zod `captionWord`, so a save stripped it
  // and a filler the lexicon does not know — "like", "basically" — came back as
  // ordinary speech. The words below carry no lexicon fillers on purpose, so
  // removal finds them only if `kind` survived the round trip.
  it("still cuts tagged fillers after a save round trip", () => {
    const tagged = (
      word: string,
      startMs: number,
      endMs: number,
      kind: CaptionWordKind
    ): CaptionWord => ({ word, startMs, endMs, kind, confidence: 0.5 });

    const c = beat("c", {
      startMs: 0,
      durationMs: 1200,
      words: [
        tagged("like", 0, 200, "filler"),
        tagged("okay", 200, 500, "word"),
        tagged("basically", 500, 700, "filler"),
        tagged("sure", 700, 1200, "word")
      ]
    });

    const saved = timelineDocument.parse({
      tracks: [
        {
          id: "audio",
          name: "Voiceover",
          type: "audio",
          index: 0,
          visible: true,
          locked: false
        }
      ],
      clips: [c],
      markers: []
    });
    // The wire clip narrows nothing this test reads; the schema is the thing
    // under test, so the parse output is what removal must run on.
    const reloaded = saved.clips as unknown as TimelineClip[];

    expect(reloaded[0].caption?.words.map((w) => w.kind)).toEqual([
      "filler",
      "word",
      "filler",
      "word"
    ]);

    const out = removeFillers(reloaded);
    const texts = buildTranscriptDoc(out.clips)
      .segments.flatMap((s) => s.tokens)
      .map((t) => t.text);
    expect(texts).toEqual(["okay", "sure"]);
    expect(out.durationMs).toBe(800);
  });
});

// ── Migration ────────────────────────────────────────────────────────────────

describe("migrateTranscriptToClips", () => {
  const audioClip = (id: string, prompt?: string): TimelineClip =>
    makeClip({
      id,
      trackId: "audio",
      mediaType: "audio",
      bindingKind: "text-to-audio",
      durationMs: 1000,
      prompt,
      status: "generated",
      currentAssetId: `${id}-asset`
    });

  const captionClip = (id: string, ws: CaptionWord[]): TimelineClip =>
    makeClip({
      id,
      trackId: "subtitle",
      mediaType: "overlay",
      durationMs: 1000,
      caption: { words: ws }
    });

  it("folds caption words onto the voiceover clip and drops the caption clip", () => {
    const aud = audioClip("a-aud");
    const cap = captionClip("a-cap", words(["hello", 0, 300]));
    const line: TranscriptLine = {
      id: "l",
      text: "hello",
      beatStartMs: 0,
      clipIds: ["a-aud", "a-cap"]
    };
    const out = migrateTranscriptToClips([line], [aud, cap], "audio");
    expect(out.find((c) => c.id === "a-cap")).toBeUndefined();
    const merged = out.find((c) => c.id === "a-aud")!;
    expect(merged.caption?.words).toEqual(words(["hello", 0, 300]));
    expect(merged.paragraphId).toBe("a-aud");
  });

  it("preserves the authored text as the prompt when the clip lacks one", () => {
    const aud = audioClip("a-aud"); // no prompt
    const cap = captionClip("a-cap", words(["hi", 0, 200]));
    const line: TranscriptLine = {
      id: "l",
      text: "hi there",
      beatStartMs: 0,
      clipIds: ["a-aud", "a-cap"]
    };
    const out = migrateTranscriptToClips([line], [aud, cap], "audio");
    expect(out.find((c) => c.id === "a-aud")!.prompt).toBe("hi there");
  });

  it("creates a draft beat for a typed line that was never voiced", () => {
    const line: TranscriptLine = {
      id: "l",
      text: "unspoken",
      beatStartMs: 2000,
      clipIds: []
    };
    const out = migrateTranscriptToClips([line], [], "audio");
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      trackId: "audio",
      mediaType: "audio",
      bindingKind: "text-to-audio",
      prompt: "unspoken",
      startMs: 2000,
      status: "draft"
    });
    // A created draft beat is its own paragraph.
    expect(out[0].paragraphId).toBe(out[0].id);
  });

  it("is a no-op for an empty transcript", () => {
    const clips = [audioClip("a-aud")];
    expect(migrateTranscriptToClips([], clips, "audio")).toBe(clips);
  });

  it("keeps the voiceover clip when it carries the caption itself", () => {
    // The audio clip already has caption words (clip-sourced model). It must
    // not be mistaken for a redundant caption clip and removed.
    const aud: TimelineClip = {
      ...audioClip("a-aud", "hello"),
      caption: { words: words(["hello", 0, 300]) }
    };
    const line: TranscriptLine = {
      id: "l",
      text: "hello",
      beatStartMs: 0,
      clipIds: ["a-aud"]
    };
    const out = migrateTranscriptToClips([line], [aud], "audio");
    expect(out).toHaveLength(1);
    const kept = out.find((c) => c.id === "a-aud")!;
    expect(kept.mediaType).toBe("audio");
    expect(kept.caption?.words).toEqual(words(["hello", 0, 300]));
  });
});

describe("transcript ripple edit fidelity (F9, F42, F43)", () => {
  const words = (): CaptionWord[] => [
    { word: "a", startMs: 0, endMs: 300 },
    { word: "b", startMs: 300, endMs: 600 },
    { word: "c", startMs: 600, endMs: 1000 },
    { word: "d", startMs: 1000, endMs: 1200 }
  ];
  const clip = () =>
    beat("v", {
      durationMs: 1200,
      words: words()
    });

  it("F9: remnants drop the interior fade, like splitClip", () => {
    const c = { ...clip(), fadeInMs: 100, fadeOutMs: 100 };
    const { clips } = rippleDeleteRange([c], 300, 600);
    const [head, tail] = [...clips].sort((x, y) => x.startMs - y.startMs);
    expect(head.fadeInMs).toBe(100);
    expect(head.fadeOutMs).toBeUndefined();
    expect(tail.fadeInMs).toBeUndefined();
    expect(tail.fadeOutMs).toBe(100);
  });

  it("F9: leaves a time-remapped clip whole", () => {
    const c = {
      ...clip(),
      timeRemap: { keyframes: [] }
    } as unknown as TimelineClip;
    const { clips } = rippleDeleteRange([c], 300, 600);
    expect(clips).toHaveLength(1);
    expect(clips[0].durationMs).toBe(1200);
  });

  it("keeps the clips after a time-remapped clip on its track in place", () => {
    const remapped = {
      ...beat("r", { startMs: 0, durationMs: 1000 }),
      timeRemap: { keyframes: [] }
    } as unknown as TimelineClip;
    const after = beat("a", { startMs: 1000, durationMs: 500 });
    const other = { ...beat("o", { startMs: 1000, durationMs: 500 }), trackId: "music" };
    const { clips } = rippleDeleteRange([remapped, after, other], 300, 600);
    expect(clips.map((c) => [c.id, c.startMs, c.durationMs])).toEqual([
      ["r", 0, 1000],
      ["a", 1000, 500],
      ["o", 700, 500]
    ]);
  });

  it("keeps a track with a locked clip after the cut in place", () => {
    const cut = beat("c", { startMs: 0, durationMs: 1000 });
    const before = { ...beat("b", { startMs: 400, durationMs: 300 }), trackId: "music" };
    const lockedAfter = { ...beat("l", { startMs: 1200, durationMs: 300 }), trackId: "music" };
    const { clips } = rippleDeleteRange([cut, before, lockedAfter], 300, 600, {
      lockedClipIds: new Set(["l"])
    });
    expect(clips.filter((c) => c.trackId === "music").map((c) => [c.id, c.startMs])).toEqual([
      ["b", 400],
      ["l", 1200]
    ]);
  });

  it("shrinks a group over the cut instead of splitting it", () => {
    const group = makeClip({
      id: "g",
      trackId: "top",
      mediaType: "group",
      startMs: 0,
      durationMs: 1000
    });
    const child = { ...beat("c", { startMs: 0, durationMs: 1000 }), parentId: "g" };
    const { clips } = rippleDeleteRange([group, child], 300, 600);
    expect(clips.find((c) => c.id === "g")).toMatchObject({ startMs: 0, durationMs: 700 });
    expect(clips.filter((c) => c.parentId === "g")).toHaveLength(2);
  });

  it("removes a group inside the cut and moves its children to its parent", () => {
    const outer = makeClip({ id: "outer", trackId: "top", mediaType: "group", startMs: 0, durationMs: 2000 });
    const inner = { ...makeClip({ id: "inner", trackId: "mid", mediaType: "group", startMs: 400, durationMs: 200 }), parentId: "outer" };
    const kept = { ...beat("k", { startMs: 1000, durationMs: 500 }), trackId: "other", parentId: "inner" };
    const { clips } = rippleDeleteRange([outer, inner, kept], 300, 700);
    expect(clips.some((c) => c.id === "inner")).toBe(false);
    expect(clips.find((c) => c.id === "k")).toMatchObject({ startMs: 600, parentId: "outer" });
  });

  it("F42: consecutive deleted words leave no gap fragments", () => {
    const c = clip();
    const survivors = [
      { clipId: "v", wordIndex: 0, text: "a" },
      { clipId: "v", wordIndex: 3, text: "d" }
    ];
    const { clips, durationMs } = reconcileTranscript([c], survivors);
    expect(clips).toHaveLength(2);
    expect(durationMs).toBe(300 + 200);
  });

  it("F43: locked clips are neither cut nor moved", () => {
    const locked = { ...clip(), id: "l" };
    const other = { ...beat("o", { startMs: 1500, durationMs: 500 }) };
    const { clips } = rippleDeleteRange([locked, other], 300, 600, {
      lockedClipIds: new Set(["l", "o"])
    });
    expect(clips.map((c) => [c.id, c.startMs, c.durationMs])).toEqual([
      ["l", 0, 1200],
      ["o", 1500, 500]
    ]);
  });
});

describe("editor blur after clips changed while focused (F25)", () => {
  const voiced = () =>
    beat("v", {
      durationMs: 600,
      words: words(["a", 0, 300], ["b", 300, 600])
    });
  const texts = (clips: TimelineClip[]): string[] =>
    buildTranscriptDoc(clips)
      .segments.flatMap((s) => s.tokens)
      .map((t) => t.text);

  it("keeps the words of a clip split while the editor was focused", () => {
    const seeded = snapshotSeededTranscript([voiced()]);
    // The cut tool splits the clip: both halves get new ids.
    const split = splitClip(voiced(), 300);
    const edits = {
      survivors: [
        { clipId: "v", wordIndex: 0, text: "a" },
        { clipId: "v", wordIndex: 1, text: "b" }
      ],
      draftUpdates: [],
      newDraftTexts: []
    };
    const out = applyEditorEdits(split, edits, "audio", {}, seeded);
    expect(texts(out.clips)).toEqual(["a", "b"]);
    expect(out.durationMs).toBe(600);
  });

  it("still cuts a seeded word the user deleted", () => {
    const v = voiced();
    const out = applyEditorEdits(
      [v],
      {
        survivors: [{ clipId: "v", wordIndex: 0, text: "a" }],
        draftUpdates: [],
        newDraftTexts: []
      },
      "audio",
      {},
      snapshotSeededTranscript([v])
    );
    expect(texts(out.clips)).toEqual(["a"]);
  });

  it("keeps words rewritten by a transcription that landed while focused", () => {
    const seeded = snapshotSeededTranscript([voiced()]);
    const retimed = beat("v", {
      durationMs: 600,
      words: words(["x", 0, 200], ["y", 200, 400], ["z", 400, 600])
    });
    const out = applyEditorEdits(
      [retimed],
      {
        survivors: [
          { clipId: "v", wordIndex: 0, text: "a" },
          { clipId: "v", wordIndex: 1, text: "b" }
        ],
        draftUpdates: [],
        newDraftTexts: []
      },
      "audio",
      {},
      seeded
    );
    expect(texts(out.clips)).toEqual(["x", "y", "z"]);
  });

  it("keeps a draft added while focused and removes a seeded draft the user deleted", () => {
    const d1 = beat("d1", { prompt: "one" });
    const seeded = snapshotSeededTranscript([d1]);
    const d2 = beat("d2", { prompt: "two" });
    const out = applyEditorEdits(
      [d1, d2],
      { survivors: [], draftUpdates: [], newDraftTexts: [] },
      "audio",
      {},
      seeded
    );
    expect(out.clips.map((c) => c.id)).toEqual(["d2"]);
  });
});

describe("transcript deletes over locked words (F26)", () => {
  const locked = () =>
    beat("l", {
      durationMs: 600,
      words: words(["a", 0, 300], ["b", 300, 600])
    });
  const broll = (): TimelineClip =>
    makeClip({
      id: "broll",
      trackId: "video",
      mediaType: "video",
      startMs: 900,
      durationMs: 1000
    });
  const locks = { lockedClipIds: new Set(["l"]) };

  it("rippleDeleteRange leaves every track in place", () => {
    const clips = [locked(), broll()];
    const out = rippleDeleteRange(clips, 300, 600, locks);
    expect(out.clips).toBe(clips);
  });

  it("reconcileTranscript does not ripple other tracks for a locked word", () => {
    const out = reconcileTranscript(
      [locked(), broll()],
      [{ clipId: "l", wordIndex: 0, text: "a" }],
      locks
    );
    expect(out.clips.find((c) => c.id === "broll")?.startMs).toBe(900);
    expect(texts(out.clips)).toEqual(["a", "b"]);
  });

  it("removeFillers skips fillers inside a locked clip", () => {
    const l = beat("l", {
      durationMs: 600,
      words: words(["um", 0, 300], ["b", 300, 600])
    });
    const out = removeFillers([l, broll()], locks);
    expect(out.clips.find((c) => c.id === "broll")?.startMs).toBe(900);
  });

  it("cutWordRange extracts and moves nothing over a locked word", () => {
    const out = cutWordRange([locked(), broll()], 0, 300, locks);
    expect(out.extracted).toEqual([]);
    expect(out.clips.find((c) => c.id === "broll")?.startMs).toBe(900);
  });

  const texts = (clips: TimelineClip[]): string[] =>
    buildTranscriptDoc(clips)
      .segments.flatMap((s) => s.tokens)
      .map((t) => t.text);
});
