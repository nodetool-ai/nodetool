/**
 * Midi tracks with a live instrument: the graph creates one device per track,
 * sends it each clip's notes on the context clock, withdraws a stopped clip's
 * notes, forwards the tempo, and applies an instrument edit made while the
 * device was still loading.
 */
import type { MidiInstrument, TimelineClip, TimelineTrack } from "@nodetool-ai/timeline";
import { AudioGraph } from "@nodetool-ai/timeline-editor/components/preview/AudioGraph";
import {
  type LiveDeviceFactory,
  type LiveInstrumentDevice,
  type LiveNoteEvent
} from "@nodetool-ai/timeline-editor/components/daw/devices/liveDevice";

function param() {
  return { value: 1, setTargetAtTime: jest.fn(), setValueAtTime: jest.fn(), cancelScheduledValues: jest.fn() };
}

class FakeContext {
  currentTime = 10;
  sampleRate = 48_000;
  destination = { connect: jest.fn(), disconnect: jest.fn() };
  private node(extra: Record<string, unknown> = {}) {
    return { connect: jest.fn(), disconnect: jest.fn(), ...extra };
  }
  createGain = jest.fn(() => this.node({ gain: param() }));
  createDynamicsCompressor = jest.fn(() => ({ connect: jest.fn(), disconnect: jest.fn(), threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 0 }, attack: { value: 0 }, release: { value: 0 } }));
  createStereoPanner = jest.fn(() => this.node({ pan: param() }));
  createAnalyser = jest.fn(() => this.node({ fftSize: 0 }));
  createChannelSplitter = jest.fn(() => this.node());
}

class FakeDevice implements LiveInstrumentDevice {
  output = { connect: jest.fn(), disconnect: jest.fn() } as unknown as AudioNode;
  scheduled: Array<{ tag: string; events: LiveNoteEvent[] }> = [];
  cleared: Array<string | undefined> = [];
  tempo: Array<[number, number]> = [];
  instruments: MidiInstrument[] = [];
  setInstrument = (instrument: MidiInstrument) => {
    this.instruments.push(instrument);
  };
  schedule = (events: LiveNoteEvent[], tag: string) => {
    this.scheduled.push({ tag, events });
  };
  clear = (tag?: string) => {
    this.cleared.push(tag);
  };
  noteOn = jest.fn();
  noteOff = jest.fn();
  setTempo = (bpm: number, beatZeroSec: number) => {
    this.tempo.push([bpm, beatZeroSec]);
  };
  dispose = jest.fn();
}

let devices: FakeDevice[] = [];
let release: (() => void) | null = null;
const makeDrum: LiveDeviceFactory = async () => {
  const device = new FakeDevice();
  devices.push(device);
  if (release === null) return device;
  await new Promise<void>((resolve) => {
    const prev = release;
    release = () => {
      prev?.();
      resolve();
    };
  });
  return device;
};

// A bass device is ready at once, so it can start before a slow drum device.
const bassDevices: FakeDevice[] = [];
const makeBass: LiveDeviceFactory = async () => {
  const device = new FakeDevice();
  bassDevices.push(device);
  return device;
};

const drum = (gainDb: number): MidiInstrument =>
  ({ type: "drum", baseNote: 36, pads: [], gainDb }) as MidiInstrument;

const track = (instrument: MidiInstrument): TimelineTrack => ({
  id: "t1",
  name: "Drums",
  type: "midi",
  index: 0,
  visible: true,
  locked: false,
  instrument
});

const clip = {
  id: "c1",
  trackId: "t1",
  name: "Beat",
  startMs: 1000,
  durationMs: 2000,
  mediaType: "midi",
  sourceType: "imported",
  status: "generated",
  locked: false,
  versions: [],
  // 120 BPM: beat two of the clip sits at 1500 ms.
  notes: [
    { id: "n1", pitch: 36, velocity: 100, startTick: 0, durationTick: 480 },
    { id: "n2", pitch: 38, velocity: 90, startTick: 960, durationTick: 480 }
  ]
} as TimelineClip;

function createGraph(ctx: FakeContext): AudioGraph {
  return new AudioGraph(ctx as unknown as BaseAudioContext, {
    liveDevices: { drum: makeDrum, bass: makeBass }
  });
}

beforeEach(() => {
  devices = [];
  bassDevices.length = 0;
  release = null;
});

describe("AudioGraph live devices", () => {
  it("uses the instrument factories supplied to each graph independently", async () => {
    const makeA = jest.fn(async () => new FakeDevice());
    const makeB = jest.fn(async () => new FakeDevice());
    const graph = (make: typeof makeA) =>
      new AudioGraph(new FakeContext() as unknown as BaseAudioContext, {
        liveDevices: { drum: make }
      });
    const a = graph(makeA);
    const b = graph(makeB);
    await a.scheduleClips([{ clip, live: { bpm: 120 } }], [track(drum(0))], 500);
    expect(makeA).toHaveBeenCalledTimes(1);
    expect(makeB).not.toHaveBeenCalled();
    await b.scheduleClips([{ clip, live: { bpm: 120 } }], [track(drum(0))], 500);
    expect(makeA).toHaveBeenCalledTimes(1);
    expect(makeB).toHaveBeenCalledTimes(1);
  });

  it("schedules a clip's notes on the context clock from the playhead", async () => {
    const ctx = new FakeContext();
    const graph = createGraph(ctx);
    await graph.scheduleClips([{ clip, live: { bpm: 120 } }], [track(drum(0))], 500);
    expect(devices).toHaveLength(1);
    const [{ tag, events }] = devices[0].scheduled;
    expect(tag).toBe("c1");
    // Clip starts 500 ms after the playhead, at context time 10.
    expect(events.map((e) => [e.timeSec, e.pitch, e.on])).toEqual([
      [10.5, 36, true],
      [10.75, 36, false],
      [11, 38, true],
      [11.25, 38, false]
    ]);
    expect(devices[0].tempo.at(-1)).toEqual([120, 9.5]);
  });

  it("withdraws a stopped clip's notes and clears everything on stopAll", async () => {
    const ctx = new FakeContext();
    const graph = createGraph(ctx);
    await graph.scheduleClips([{ clip, live: { bpm: 120 } }], [track(drum(0))], 0);
    graph.stopClips(["c1"]);
    expect(devices[0].cleared).toEqual(["c1"]);
    await graph.scheduleClips([{ clip, live: { bpm: 120 } }], [track(drum(0))], 0);
    graph.stopAll();
    expect(devices[0].cleared).toEqual(["c1", undefined]);
  });

  it("forwards tempo changes to running devices", async () => {
    const ctx = new FakeContext();
    const graph = createGraph(ctx);
    await graph.ensureTrackDevice(track(drum(0)));
    graph.setTempo(90);
    expect(devices[0].tempo.at(-1)?.[0]).toBe(90);
  });

  it("applies an instrument edited while the device was loading", async () => {
    release = () => undefined;
    const ctx = new FakeContext();
    const graph = createGraph(ctx);
    const pending = graph.ensureTrackDevice(track(drum(0)));
    graph.updateTracks([track(drum(-6))]);
    release();
    await pending;
    expect(devices).toHaveLength(1);
    expect(devices[0].instruments.at(-1)).toEqual(drum(-6));
  });

  it("starts every track on one clock reading when a device loads slowly", async () => {
    release = () => undefined;
    const ctx = new FakeContext();
    const graph = createGraph(ctx);
    const bassTrack: TimelineTrack = {
      ...track({ type: "bass" } as MidiInstrument),
      id: "t2",
      name: "Bass"
    };
    const bassClip = { ...clip, id: "c2", trackId: "t2" } as TimelineClip;
    const pending = graph.scheduleClips(
      [
        { clip, live: { bpm: 120 } },
        { clip: bassClip, live: { bpm: 120 } }
      ],
      [track(drum(0)), bassTrack],
      500
    );
    // The bass device is ready. The drum device loads for 300 ms more.
    await new Promise((resolve) => setTimeout(resolve, 0));
    ctx.currentTime = 10.3;
    release();
    const anchorSec = await pending;
    const firstOn = (device: FakeDevice) => device.scheduled[0].events[0].timeSec;
    expect(firstOn(devices[0])).toBeCloseTo(firstOn(bassDevices[0]), 9);
    // The clips start 500 ms after the playhead, on the returned anchor.
    expect(anchorSec).toBeCloseTo(10.3, 9);
    expect(firstOn(devices[0])).toBeCloseTo(10.8, 9);
    expect(devices[0].tempo.at(-1)).toEqual(bassDevices[0].tempo.at(-1));
  });
});
