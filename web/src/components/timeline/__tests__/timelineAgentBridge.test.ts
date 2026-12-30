import { createTimelineStore } from "../../../editor_host/timeline/TimelineStore";
import {
  setTimelineAgentHandler,
  bindTimelineAgentHandler,
  hasTimelineAgentHandler,
  getTimelineAgentHandler,
  listOpenTimelineSequenceIds
} from "../../../editor_host/timeline/timelineAgentBridge";
import type { TimelineAgentHandler } from "../../../editor_host/timeline/timelineAgentBridge";

const makeMockHandler = (): TimelineAgentHandler => ({
  applyOp: jest.fn(),
  undo: jest.fn(),
  getSnapshot: jest.fn(),
  retargetFormat: jest.fn(),
  setReframeSubject: jest.fn(),
  addReframeKeyframe: jest.fn(),
  clearReframe: jest.fn(),
  addTrack: jest.fn(),
  moveTrack: jest.fn(),
  deleteTrack: jest.fn(),
  addMediaClip: jest.fn(),
  addTextClip: jest.fn(),
  addShapeClip: jest.fn(),
  addModel3DClip: jest.fn(),
  setModel3DStyle: jest.fn(),
  bakeModel3DClip: jest.fn(),
  generateClip: jest.fn(),
  generativelyEditClip: jest.fn(),
  applyTake: jest.fn(),
  splitClip: jest.fn(),
  trimClip: jest.fn(),
  moveClip: jest.fn(),
  deleteClip: jest.fn(),
  duplicateClip: jest.fn(),
  setClipParams: jest.fn(),
  setClipBinding: jest.fn(),
  setClipAnimations: jest.fn(),
  staggerAnimations: jest.fn(),
  clearClipAnimations: jest.fn(),
  getClipFrames: jest.fn(),
  addGroup: jest.fn(),
  setParent: jest.fn(),
  setTransition: jest.fn(),
  setMask: jest.fn(),
  setMatte: jest.fn(),
  setEffects: jest.fn(),
  selectClip: jest.fn(),
  seek: jest.fn(),
  addMarker: jest.fn(),
  deleteMarker: jest.fn(),
  setTimeRemap: jest.fn(),
  addMidiClip: jest.fn(),
  setNotes: jest.fn(),
  setTempo: jest.fn(),
  setTrackInstrument: jest.fn(),
  transposeClip: jest.fn(),
  quantizeClip: jest.fn(),
  scaleClipVelocity: jest.fn(),
  setSetup: jest.fn(),
  planBeats: jest.fn(),
  updateBeat: jest.fn(),
  removeBeat: jest.fn(),
  generateFromBeats: jest.fn()
});

describe("timelineAgentBridge", () => {
  afterEach(() => {
    for (const id of listOpenTimelineSequenceIds()) {
      setTimelineAgentHandler(id, null);
    }
  });

  describe("hasTimelineAgentHandler", () => {
    it("returns false when no handler is registered for the id", () => {
      expect(hasTimelineAgentHandler("seq-1")).toBe(false);
    });

    it("returns true after a handler is registered", () => {
      setTimelineAgentHandler("seq-1", makeMockHandler());
      expect(hasTimelineAgentHandler("seq-1")).toBe(true);
    });

    it("returns false after handler is cleared", () => {
      setTimelineAgentHandler("seq-1", makeMockHandler());
      setTimelineAgentHandler("seq-1", null);
      expect(hasTimelineAgentHandler("seq-1")).toBe(false);
    });

    it("does not report other sequences as registered", () => {
      setTimelineAgentHandler("seq-1", makeMockHandler());
      expect(hasTimelineAgentHandler("seq-2")).toBe(false);
    });
  });

  describe("getTimelineAgentHandler", () => {
    it("throws and says nothing is open when no handler is registered", () => {
      expect(() => getTimelineAgentHandler("seq-1")).toThrow(
        'No timeline sequence "seq-1" is open. No timeline sequences are currently open.'
      );
    });

    it("throws and lists the open ids when the requested one is absent", () => {
      setTimelineAgentHandler("seq-a", makeMockHandler());
      setTimelineAgentHandler("seq-b", makeMockHandler());
      expect(() => getTimelineAgentHandler("seq-1")).toThrow(
        'No timeline sequence "seq-1" is open. Open sequences: seq-a, seq-b.'
      );
    });

    it("returns the handler registered for that id", () => {
      const handler = makeMockHandler();
      setTimelineAgentHandler("seq-1", handler);
      expect(getTimelineAgentHandler("seq-1")).toBe(handler);
    });

    it("accepts an exact unique 12-character prefix of an open sequence id (F41)", () => {
      const handler = makeMockHandler();
      const full = "0123456789abcdef0123456789abcdef";
      setTimelineAgentHandler(full, handler);
      expect(getTimelineAgentHandler(full.slice(0, 12))).toBe(handler);
      expect(hasTimelineAgentHandler(full.slice(0, 12))).toBe(true);
    });

    it("rejects an ambiguous 12-character sequence prefix (F41)", () => {
      setTimelineAgentHandler(
        "0123456789abcdef0123456789abcdef",
        makeMockHandler()
      );
      setTimelineAgentHandler(
        "0123456789abffffffffffffffffffff",
        makeMockHandler()
      );
      expect(() => getTimelineAgentHandler("0123456789ab")).toThrow(
        "Id prefix 0123456789ab matches 2 open documents"
      );
    });

    it("keeps concurrently open sequences independently addressable", () => {
      const first = makeMockHandler();
      const second = makeMockHandler();
      setTimelineAgentHandler("seq-1", first);
      setTimelineAgentHandler("seq-2", second);
      expect(getTimelineAgentHandler("seq-1")).toBe(first);
      expect(getTimelineAgentHandler("seq-2")).toBe(second);
    });
  });

  describe("setTimelineAgentHandler", () => {
    it("replaces a previously registered handler for the same id", () => {
      const first = makeMockHandler();
      const second = makeMockHandler();
      setTimelineAgentHandler("seq-1", first);
      setTimelineAgentHandler("seq-1", second);
      expect(getTimelineAgentHandler("seq-1")).toBe(second);
    });

    it("clearing one id leaves the others registered", () => {
      setTimelineAgentHandler("seq-1", makeMockHandler());
      setTimelineAgentHandler("seq-2", makeMockHandler());
      setTimelineAgentHandler("seq-1", null);
      expect(listOpenTimelineSequenceIds()).toEqual(["seq-2"]);
    });
  });
});

it("binds tools to a specific editor and restores the earlier ID registration when a duplicate closes", () => {
  const first = createTimelineStore();
  const second = createTimelineStore();
  const primary = makeMockHandler();
  const secondary = makeMockHandler();
  const releaseFirst = bindTimelineAgentHandler("shared", first, primary);
  const releaseSecond = bindTimelineAgentHandler("shared", second, secondary);
  expect(getTimelineAgentHandler(first)).toBe(primary);
  expect(getTimelineAgentHandler(second)).toBe(secondary);
  expect(getTimelineAgentHandler("shared")).toBe(secondary);
  releaseSecond();
  expect(() => getTimelineAgentHandler(second)).toThrow(/open/);
  expect(getTimelineAgentHandler("shared")).toBe(primary);
  releaseFirst();
  expect(hasTimelineAgentHandler("shared")).toBe(false);
});
