/**
 * The acestep provider against a fake ace-server that reproduces the real
 * wire shapes (acestep-fake-server.ts). These tests reach the fake as a
 * remote server through ACESTEP_SERVER_URL; acestep-server.test.ts covers
 * the supervised local process.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { AceStepProvider, synthAudioParts } from "../../src/providers/acestep-provider.js";
import {
  ACESTEP_BASE_DIT,
  ACESTEP_TURBO_DIT,
  ACESTEP_XL_BASE_DIT,
  aceStepDitFor
} from "../../src/providers/acestep-models.js";
import type { TextToMusicParams } from "../../src/providers/types.js";
import { ACESTEP_DIT_MODELS } from "@nodetool-ai/config";
import { PROBE_MANIFEST, runProbes } from "../../src/providers/contract/index.js";
import { startFakeAceServer, wavFrames, type FakeAceServer } from "./acestep-fake-server.js";

const servers: FakeAceServer[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

async function fake(options: Parameters<typeof startFakeAceServer>[0] = {}): Promise<FakeAceServer> {
  // A remote operator starts ace-server with --max-batch for several candidates.
  const server = await startFakeAceServer({ maxBatch: 4, ...options });
  servers.push(server);
  return server;
}

function provider(server: FakeAceServer): AceStepProvider {
  return new AceStepProvider({ ACESTEP_SERVER_URL: server.baseUrl }, { pollIntervalMs: 5 });
}

/** A 48 kHz stereo float WAV of `frames` frames. */
function floatWav(frames: number): Uint8Array {
  const data = frames * 8;
  const out = Buffer.alloc(44 + data);
  out.write("RIFF", 0, "ascii");
  out.writeUInt32LE(36 + data, 4);
  out.write("WAVE", 8, "ascii");
  out.write("fmt ", 12, "ascii");
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(3, 20);
  out.writeUInt16LE(2, 22);
  out.writeUInt32LE(48000, 24);
  out.writeUInt32LE(48000 * 8, 28);
  out.writeUInt16LE(8, 32);
  out.writeUInt16LE(32, 34);
  out.write("data", 36, "ascii");
  out.writeUInt32LE(data, 40);
  for (let i = 0; i < frames * 2; i++) {
    out.writeFloatLE(Math.sin(i / 10) * 0.5, 44 + i * 4);
  }
  return new Uint8Array(out);
}

function fmtTag(bytes: Uint8Array): number {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).readUInt16LE(20);
}

const base: TextToMusicParams = {
  model: { id: ACESTEP_TURBO_DIT, name: "Turbo", provider: "acestep" },
  prompt: "warm lofi beat with rhodes",
  bpm: 120,
  key: "A minor",
  timeSignature: 4,
  durationSeconds: 16,
  seed: 42
};

const posts = (server: FakeAceServer, path: string) =>
  server.requests.filter((request) => request.method === "POST" && request.path === path);

async function waitFor(condition: () => boolean, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > deadline) {
      throw new Error("condition not met in time");
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("acestep provider requests", () => {
  it("lists every catalog DiT, 2B and XL, with the generic music tasks", async () => {
    const server = await fake();
    const ace = provider(server);
    const tasks = ["text_to_music", "music_cover", "music_inpaint"];
    expect(ace.getCapabilities()).toEqual(expect.arrayContaining(tasks));
    const models = await ace.getAvailableMusicModels();
    expect(models.map(model => model.id)).toEqual(ACESTEP_DIT_MODELS.map(model => model.file));
    expect(models.map(model => model.id)).toEqual(expect.arrayContaining([
      ACESTEP_TURBO_DIT, ACESTEP_BASE_DIT,
      "acestep-v15-xl-turbo-Q8_0.gguf", "acestep-v15-xl-sft-Q8_0.gguf", "acestep-v15-xl-base-Q8_0.gguf"
    ]));
    for (const model of models) {
      expect(model.supportedTasks).toEqual(tasks);
      expect(model.inpaintModes).toEqual(["replace", "layer", "extract"]);
      // A remote server manages its own files: no download state.
      expect(model.adapter).toBeUndefined();
    }
  });

  it("returns one float WAV and the seed and codes used for synthesis", async () => {
    const server = await fake();
    const onRunning = vi.fn();
    const result = await provider(server).textToMusic({ ...base, onRunning });
    expect(onRunning).toHaveBeenCalledOnce();
    expect(posts(server, "/lm")[0]?.json).toMatchObject({
      task_type: "text2music", duration: 16, bpm: 120, keyscale: "A minor", timesignature: "4", lm_batch_size: 1
    });
    expect(posts(server, "/synth")).toHaveLength(1);
    expect(posts(server, "/synth")[0]?.json).toMatchObject({
      seed: 42, audio_codes: expect.any(String), synth_batch_size: 1, output_format: "wav32"
    });
    expect(result).toMatchObject({ mimeType: "audio/wav", seed: 42, backend: "acestep.cpp@07abf07",
      providerData: { audio_codes: (posts(server, "/synth")[0]?.json as Record<string, unknown>).audio_codes } });
    expect(fmtTag(result.data)).toBe(3);
  });

  it.each([
    ["replace", "repaint", ACESTEP_TURBO_DIT], ["layer", "lego", ACESTEP_BASE_DIT],
    ["extract", "extract", ACESTEP_BASE_DIT], ["cover", "cover", ACESTEP_TURBO_DIT]
  ] as const)("maps %s and submits the source bytes", async (mode, task, dit) => {
    const server = await fake();
    const source = floatWav(9600);
    const ace = provider(server);
    const result = mode === "cover" ? await ace.musicCover(source, base) :
      await ace.musicInpaint(source, { ...base, mode, startSeconds: 0, endSeconds: 0.1, track: "bass" });
    const [post] = posts(server, "/synth");
    expect(post?.multipartRequest).toMatchObject({
      task_type: task, synth_model: dit, synth_batch_size: 1,
      ...(mode === "replace" && { repainting_start: 0, repainting_end: 0.1 }),
      ...((mode === "layer" || mode === "extract") && { track: "bass" })
    });
    expect(Buffer.from(post!.audio!)).toEqual(Buffer.from(source));
    expect(fmtTag(result.data)).toBe(3);
  });

  it("sends the requested cover strength", async () => {
    const server = await fake();
    const ace = provider(server);
    for (const strength of [0, 1]) {
      await ace.musicCover(floatWav(9600), { ...base, strength });
    }
    expect(posts(server, "/synth")).toMatchObject([
      { multipartRequest: { audio_cover_strength: 0 } },
      { multipartRequest: { audio_cover_strength: 1 } }
    ]);
  });

  it("replays stored codes without calling the language model", async () => {
    const server = await fake();
    const result = await provider(server).textToMusic({ ...base, providerOptions: { audio_codes: "11,22", steps: 8 } });
    expect(posts(server, "/lm")).toHaveLength(0);
    expect(posts(server, "/synth")[0]?.json).toMatchObject({ audio_codes: "11,22", inference_steps: 8 });
    expect(result.providerData).toEqual({ audio_codes: "11,22" });
  });

  it("picks a seed when none is given, so each take records the seed it used", async () => {
    const server = await fake();
    const result = await provider(server).textToMusic({ ...base, seed: undefined });
    const sent = (posts(server, "/lm")[0]!.json as Record<string, unknown>).seed as number;
    expect(Number.isInteger(sent)).toBe(true);
    expect(sent).toBeGreaterThanOrEqual(0);
    expect(sent).toBeLessThanOrEqual(0xffffffff);
    expect(result.seed).toBe(sent);
  });

  it("asks for whole seconds that cover the window, so the output is not short (F2)", async () => {
    // The language model sees the duration as whole seconds (src/prompt.h:253)
    // and /synth sizes the output from the codes it writes.
    const server = await fake({ lengthScale: 1 });
    const durationSec = 10.71;
    const result = await provider(server).textToMusic({ ...base, durationSeconds: durationSec });
    expect((posts(server, "/lm")[0]!.json as Record<string, unknown>).duration).toBe(11);
    expect(wavFrames(result.data)).toBeGreaterThanOrEqual(Math.ceil(durationSec * 48000));
  });

  it("fails a job whose model the server did not find at startup", async () => {
    // ace-server.cpp:735-743: the job fails, and only the log says why.
    const server = await fake({ models: ["Qwen3-Embedding-0.6B-Q8_0.gguf", "acestep-5Hz-lm-4B-Q8_0.gguf", ACESTEP_TURBO_DIT, "vae-BF16.gguf"] });
    await expect(provider(server).musicInpaint(floatWav(9600), { ...base, mode: "layer", track: "bass" })).rejects.toThrow(
      /ace-server job failed/
    );
    expect(posts(server, "/synth")).toHaveLength(1);
  });

  it("keeps a remote server's error body out of the message (item 9)", async () => {
    // Without a language model, POST /lm answers 501 (ace-server.cpp:625-628).
    const server = await fake({ models: ["Qwen3-Embedding-0.6B-Q8_0.gguf", ACESTEP_TURBO_DIT, "vae-BF16.gguf"] });
    const error = await provider(server).textToMusic(base).then(
      () => null,
      (reason: unknown) => reason as Error
    );
    expect(error?.message).toMatch(/ace-server HTTP 501/);
    expect(error?.message).not.toContain("No LM models");
  });

  it("reports the backend's error body", async () => {
    const server = await fake({ maxBatch: 1 });
    // --max-batch 1 refuses an array of two (ace-server.cpp:636-639). The
    // provider never sends one to /lm, so ask for one through a raw request.
    const response = await fetch(`${server.baseUrl}/lm`, {
      method: "POST",
      body: JSON.stringify([{ caption: "a" }, { caption: "b" }])
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Request array exceeds max_batch" });
    await expect(
      provider(server).textToMusic({ ...base, prompt: "   " })
    ).rejects.toThrow("ACE-Step needs a caption");
  });
});

describe("acestep provider job control", () => {
  it("cancels the backend job when the signal aborts (MM6 exit 4)", async () => {
    const server = await fake({ holdJobs: true });
    const controller = new AbortController();
    const pending = provider(server).textToMusic({ ...base, signal: controller.signal });
    await waitFor(() => server.started.length === 1);
    const jobId = server.started[0]!.id;
    const abortedAt = Date.now();
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(Date.now() - abortedAt).toBeLessThan(5000);
    const cancel = server.requests.find((request) => request.method === "POST" && request.path === "/job");
    expect(cancel?.query).toEqual({ id: jobId, cancel: "1" });
    expect(server.jobStatus(jobId)).toBe("cancelled");
    expect(posts(server, "/synth")).toHaveLength(0);
  });

  it("cancels a job whose submission was in flight when the signal aborted (item 7)", async () => {
    const server = await fake({ holdJobs: true, submitDelayMs: 300 });
    const controller = new AbortController();
    const pending = provider(server).textToMusic({ ...base, signal: controller.signal });
    // The job is queued; its id has not reached the provider yet.
    await waitFor(() => server.started.length === 1);
    const jobId = server.started[0]!.id;
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    const cancel = server.requests.find((request) => request.method === "POST" && request.path === "/job");
    expect(cancel?.query).toEqual({ id: jobId, cancel: "1" });
    expect(server.jobStatus(jobId)).toBe("cancelled");
  });

  it("keeps the third job queued behind the first after the second is cancelled", async () => {
    const server = await fake({ holdJobs: true });
    const ace = provider(server);
    const firstRunning = vi.fn();
    const secondRunning = vi.fn();
    const firstQueued = vi.fn();
    const secondQueued = vi.fn();
    const first = ace.textToMusic({ ...base, seed: 1, onQueued: firstQueued, onRunning: firstRunning });
    const cancelled = new AbortController();
    const waiter = ace.textToMusic({ ...base, signal: cancelled.signal });
    await waitFor(() => server.started.length === 1);
    cancelled.abort();
    await expect(waiter).rejects.toThrow();
    const second = ace.textToMusic({ ...base, seed: 500, onQueued: secondQueued, onRunning: secondRunning });
    // Only the second job waits, and it says so before the call returns.
    expect(firstQueued).not.toHaveBeenCalled();
    expect(secondQueued).toHaveBeenCalledTimes(1);

    await waitFor(() => server.started.length === 1);
    expect(firstRunning).toHaveBeenCalledTimes(1);
    expect(secondRunning).not.toHaveBeenCalled();
    // The second job is not sent while the first is unfinished, so its /lm
    // cannot run between the first job's /lm and /synth.
    expect(posts(server, "/lm")).toHaveLength(1);

    server.release();
    await waitFor(() => server.started.length === 2);
    expect(server.started[1]!.kind).toBe("synth");
    expect(secondRunning).not.toHaveBeenCalled();
    server.release();
    const firstResult = await first;
    await waitFor(() => secondRunning.mock.calls.length === 1);
    await waitFor(() => server.started.length === 3);
    server.release();
    await waitFor(() => server.started.length === 4);
    server.release();
    const secondResult = await second;

    expect(server.started.map((job) => job.kind)).toEqual(["lm", "synth", "lm", "synth"]);
    expect(firstResult.seed).toBe(1);
    expect(secondResult.seed).toBe(500);
  });

  it("resubmits a job the server no longer knows once, then fails", async () => {
    const server = await fake({ holdJobs: true });
    const ace = provider(server);
    const once = ace.textToMusic({ ...base });
    await waitFor(() => server.started.length === 1);
    server.forgetJobs();
    await waitFor(() => server.started.length === 2);
    expect(posts(server, "/lm")).toHaveLength(2);
    server.release();
    await waitFor(() => server.started.length === 3);
    server.release();
    await expect(once).resolves.toMatchObject({ seed: 42, mimeType: "audio/wav" });

    const twice = ace.textToMusic({ ...base });
    await waitFor(() => server.started.length === 4);
    server.forgetJobs();
    await waitFor(() => server.started.length === 5);
    server.forgetJobs();
    await expect(twice).rejects.toThrow(/lost the lm job twice/);
  });
});

describe("acestep result parsing", () => {
  it("refuses audio that is not 32-bit float WAV (MF4)", () => {
    const pcm16 = Buffer.alloc(44 + 8);
    pcm16.write("RIFF", 0, "ascii");
    pcm16.write("WAVE", 8, "ascii");
    pcm16.writeUInt16LE(1, 20);
    pcm16.writeUInt16LE(16, 34);
    const body = Buffer.concat([
      Buffer.from("--ace-batch-boundary\r\nContent-Type: audio/wav\r\n\r\n"),
      pcm16,
      Buffer.from("\r\n--ace-batch-boundary--\r\n")
    ]);
    expect(() => synthAudioParts(new Uint8Array(body), "multipart/mixed; boundary=ace-batch-boundary")).toThrow(
      /not the 32-bit float WAV/
    );
  });
});

describe("acestep contract probe", () => {
  const entries = PROBE_MANIFEST.filter((entry) => entry.provider === "acestep");

  it("passes against an ace-server and skips without one", async () => {
    const server = await fake();
    const live = await runProbes({ entries, env: { ACESTEP_PROBE_URL: server.baseUrl } });
    expect(live.results.map((result) => result.status)).toEqual(["passed"]);
    expect(server.requests.map((request) => `${request.method} ${request.path}`)).toEqual(["GET /job"]);

    const skipped = await runProbes({ entries, env: {} });
    expect(skipped.results.map((result) => [result.status, result.reason])).toEqual([
      ["skipped", "ACESTEP_PROBE_URL is not set"]
    ]);
  });
});

describe("acestep model routing (BE-3)", () => {
  it("uses the turbo DiT for text2music and repaint and the base DiT for lego", () => {
    expect(aceStepDitFor("text2music", "")).toBe(ACESTEP_TURBO_DIT);
    expect(aceStepDitFor("repaint", undefined)).toBe(ACESTEP_TURBO_DIT);
    expect(aceStepDitFor("lego", undefined)).toBe(ACESTEP_BASE_DIT);
    expect(aceStepDitFor("lego", ACESTEP_TURBO_DIT)).toBe(ACESTEP_BASE_DIT);
    expect(aceStepDitFor("lego", "acestep-v15-sft-Q8_0.gguf")).toBe("acestep-v15-sft-Q8_0.gguf");
    expect(aceStepDitFor("text2music", "acestep-v15-xl-turbo-Q8_0.gguf")).toBe("acestep-v15-xl-turbo-Q8_0.gguf");
  });

  it("adds an instrument with the base DiT of the chosen turbo's size", () => {
    const xlTurbo = "acestep-v15-xl-turbo-Q8_0.gguf";
    expect(aceStepDitFor("lego", xlTurbo)).toBe(ACESTEP_XL_BASE_DIT);
    expect(aceStepDitFor("extract", xlTurbo, new Set([ACESTEP_XL_BASE_DIT]))).toBe(ACESTEP_XL_BASE_DIT);
    // Without the XL base on disk, the 2B base runs the task.
    expect(aceStepDitFor("lego", xlTurbo, new Set([xlTurbo, ACESTEP_BASE_DIT]))).toBe(ACESTEP_BASE_DIT);
    expect(aceStepDitFor("lego", "acestep-v15-turbo-shift3-Q8_0.gguf")).toBe(ACESTEP_BASE_DIT);
    expect(aceStepDitFor("lego", "acestep-v15-xl-sft-Q8_0.gguf")).toBe("acestep-v15-xl-sft-Q8_0.gguf");
  });
});
