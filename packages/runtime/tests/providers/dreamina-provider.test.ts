import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDreaminaCliRunner, type DreaminaCliResult } from "../../src/providers/dreamina-cli.js";
import { memoryPendingStore, pendingJobKey, setDreaminaPendingStore, type DreaminaPendingStore } from "../../src/providers/dreamina-pending.js";
import { DreaminaProvider } from "../../src/providers/dreamina-provider.js";
import { WebProviderContractError } from "../../src/providers/web-provider-contract.js";
import { GenerationScopeError, runWithGenerationReceipt } from "../../src/generation-receipt.js";
import type { ImageModel, VideoModel } from "../../src/providers/types.js";

function isoBox(type: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, out.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(payload, 8);
  return out;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function ftypBox(major: string, compat: string[] = []): Uint8Array {
  return isoBox(
    "ftyp",
    concatBytes(
      Buffer.from(major, "ascii"),
      new Uint8Array(4),
      ...compat.map((brand) => Buffer.from(brand, "ascii"))
    )
  );
}

function hdlrBox(handler: string): Uint8Array {
  return isoBox("hdlr", concatBytes(new Uint8Array(8), Buffer.from(handler, "ascii"), new Uint8Array(12)));
}

function isoMedia(major: string, compat: string[], handlers: string[]): Uint8Array {
  const tracks = handlers.map((h) => isoBox("trak", isoBox("mdia", hdlrBox(h))));
  return concatBytes(
    ftypBox(major, compat),
    isoBox("moov", concatBytes(...tracks)),
    isoBox("mdat", new Uint8Array([1, 2, 3, 4]))
  );
}

const PNG = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAABAAAAAJCAIAAAC0SDtlAAAAEUlEQVR4nGNoIBEwjGoYFBoAGJ/YAfh07lQAAAAASUVORK5CYII=", "base64"));
const MP4 = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
const MP3 = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0, 0, 0, 0, 4, 5]);
const M4A = isoMedia("M4A ", ["isom", "iso2"], ["soun"]);

const imageModel = (id = "high_aes_general_v50p_large"): ImageModel => ({ id, name: id, provider: "dreamina" });
const videoModel = (id = "dreamina_seedance_45_pro"): VideoModel => ({ id, name: id, provider: "dreamina" });

const ok = (data: unknown): DreaminaCliResult => ({ exitCode: 0, stdout: JSON.stringify({ schemaVersion: "2", ok: true, data }), stderr: "" });
/** The real CLI prints a failure on stderr and leaves stdout empty. */
const fail = (exitCode: number, error: object, extra: object = {}): DreaminaCliResult => ({ exitCode, stdout: "", stderr: `\n${JSON.stringify({ schemaVersion: "2", ok: false, error, ...extra })}\n` });
const NO_RECORD = fail(20, { code: 40012, message: "The operation outcome could not be confirmed.", diagnostics: [{ detail: "The service has no current record of this submission; it may be absent or expired." }] });

interface FakeCli {
  /** Every command line, as given to the program. */
  calls: string[][];
  /** The `node create … --run` command lines. */
  submits: string[][];
  uploads: Array<{ kind: string; file: string; bytes: number[] }>;
}

interface FakeBehavior {
  loggedIn?: boolean;
  authStatus?: () => DreaminaCliResult;
  authAccount?: () => DreaminaCliResult;
  userId?: string;
  canvases?: Array<{ projectId: string; name: string }> | (() => Array<{ projectId: string; name: string }>);
  onCanvasLs?: () => Promise<void> | void;
  onUpload?: (args: string[], signal?: AbortSignal) => Promise<void> | void;
  submit?: (args: string[], signal?: AbortSignal) => DreaminaCliResult | Error | Promise<DreaminaCliResult | Error>;
  status?: (submitId: string) => DreaminaCliResult;
  wait?: (submitId: string, signal?: AbortSignal) => DreaminaCliResult | Promise<DreaminaCliResult>;
  result?: Uint8Array | (() => Uint8Array);
  download?: () => DreaminaCliResult | null;
}

const finished = (state = "completed"): DreaminaCliResult => ok({ state, resources: [{ resourceId: "result-1", state }] });

/** A stand-in for the `dreamina-canvas` program. */
function fakeCli(behavior: FakeBehavior = {}): FakeCli {
  const cli: FakeCli = { calls: [], submits: [], uploads: [] };
  const canvases = Array.isArray(behavior.canvases) ? behavior.canvases : [{ projectId: "canvas-1", name: "NodeTool" }];
  setDreaminaCliRunner(async (args, options) => {
    const { readFile, writeFile } = await import("node:fs/promises");
    cli.calls.push(args);
    expect(args.slice(-3)).toEqual(["--non-interactive", "--format", "json"]);
    const value = (flagName: string): string => args[args.indexOf(flagName) + 1];
    switch (args.slice(0, 2).join(" ")) {
      case "auth status": return behavior.authStatus?.() ?? ok({ loggedIn: behavior.loggedIn ?? true });
      case "auth account": return behavior.authAccount?.() ?? ok({ userId: behavior.userId ?? "user-1" });
      case "canvas ls": {
        await behavior.onCanvasLs?.();
        const items = typeof behavior.canvases === "function" ? behavior.canvases() : canvases;
        return ok({ items, hasMore: false });
      }
      case "canvas create": {
        const list = typeof behavior.canvases === "function" ? behavior.canvases() : canvases;
        list.push({ projectId: `canvas-${list.length + 1}`, name: args[2] });
        return ok({ project: list.at(-1) });
      }
      case "resource upload": {
        await behavior.onUpload?.(args, options.signal);
        cli.uploads.push({ kind: value("--type"), file: value("--file"), bytes: [...(await readFile(value("--file")))] });
        return ok({ resourceId: `res-${cli.uploads.length}` });
      }
      case "node create": {
        cli.submits.push(args);
        const answer = (await behavior.submit?.(args, options.signal)) ?? ok({ submission: { state: "accepted", submitId: value("--submit-id") } });
        if (answer instanceof Error) throw answer;
        return answer;
      }
      case "operation status": return behavior.status?.(args[2]) ?? ok({ state: "running", resources: [] });
      case "operation wait": return (await behavior.wait?.(args[2], options.signal)) ?? finished();
      case "resource download": {
        const failure = behavior.download?.();
        if (failure) return failure;
        const payload = typeof behavior.result === "function" ? behavior.result() : (behavior.result ?? MP4);
        await writeFile(value("--output"), payload);
        return ok({ resourceId: args[2] });
      }
      default: throw new Error(`Unexpected command: ${args.join(" ")}`);
    }
  });
  return cli;
}

/** The value of `--name` on a command line, or undefined when it is not there. */
const flag = (args: string[], name: string): string | undefined => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined);
const refs = (args: string[]): string[] => args.flatMap((arg, i) => (arg === "--ref" ? [args[i + 1]] : []));

beforeEach(() => {
  vi.stubEnv("DREAMINA_CREDIT_LIMIT", "");
  setDreaminaPendingStore(memoryPendingStore());
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  setDreaminaCliRunner(null);
  setDreaminaPendingStore(null);
});

describe("DreaminaProvider through the CLI", () => {
  it("lists every catalog without starting the program", async () => {
    const cli = fakeCli();
    const provider = new DreaminaProvider();
    const videos = await provider.getAvailableVideoModels();
    expect((await provider.getAvailableImageModels()).map((m) => m.id)).toContain("high_aes_general_v50p_large");
    expect(videos.find((m) => m.id === "dreamina_seedance_40")!.resolutions).toEqual(["480p", "720p"]);
    expect(videos.find((m) => m.id === "dreamina_seedance_45_pro")!.durations).toHaveLength(27);
    expect((await provider.getAvailableTTSModels()).map((m) => m.id)).toEqual(["seed_audio_1.5", "seed_audio"]);
    expect(cli.calls).toEqual([]);
  });

  it("renders an image as one node on the NodeTool canvas and records the submit id", async () => {
    const cli = fakeCli({ result: PNG });
    const { value: result, receipt } = await runWithGenerationReceipt(() => new DreaminaProvider().textToImage({ model: imageModel(), prompt: "an apple", aspectRatio: "16:9", resolution: "4K" }));
    expect(Array.from(result)).toEqual(Array.from(PNG));
    expect(cli.submits).toHaveLength(1);
    const [submit] = cli.submits;
    expect(submit.slice(0, 3)).toEqual(["node", "create", "image"]);
    expect(submit).toContain("--run");
    expect(["project-id", "mode", "model", "ratio", "resolution", "prompt", "credit-ceiling"].map((name) => flag(submit, name))).toEqual(["canvas-1", "t2i", "seedream_5.0_pro", "16:9", "4K", "an apple", "500"]);
    expect(receipt?.provider_request_id).toBe(flag(submit, "submit-id"));
  });

  it("creates the canvas once for generations that start together", async () => {
    const cli = fakeCli({ canvases: [{ projectId: "mine", name: "My film" }], result: PNG });
    const provider = new DreaminaProvider();
    await Promise.all(["a", "b", "c"].map((prompt) => provider.textToImage({ model: imageModel(), prompt })));
    expect(cli.calls.filter((args) => args[1] === "create" && args[0] === "canvas")).toHaveLength(1);
    expect(cli.submits.map((args) => flag(args, "project-id"))).toEqual(["canvas-2", "canvas-2", "canvas-2"]);
  });

  it("stops before any upload when the CLI is signed out", async () => {
    const cli = fakeCli({ loggedIn: false });
    await expect(new DreaminaProvider().imageToImage([PNG], { model: imageModel(), prompt: "x" })).rejects.toThrow("dreamina-canvas auth login");
    expect(cli.calls.map((args) => args[0])).toEqual(["auth"]);
  });

  it("follows the first source image and sends the sources as references", async () => {
    const cli = fakeCli({ result: PNG });
    await new DreaminaProvider().imageToImage([PNG, PNG], { model: imageModel(), prompt: "at night" });
    expect(cli.uploads.map(({ kind, bytes }) => [kind, bytes.length])).toEqual([["image", PNG.length], ["image", PNG.length]]);
    expect(cli.uploads[0].file).toMatch(/\.png$/);
    expect([flag(cli.submits[0], "mode"), flag(cli.submits[0], "ratio"), refs(cli.submits[0])]).toEqual(["i2i", "16:9", ["res:res-1", "res:res-2"]]);
  });

  it("rejects what a model cannot do before it starts the program", async () => {
    const cli = fakeCli();
    const provider = new DreaminaProvider();
    await expect(provider.textToImage({ model: imageModel("high_aes_general_v40"), prompt: "x" })).rejects.toThrow("Dreamina's CLI offers Seedream 5.0 Pro");
    await expect(provider.textToImage({ model: imageModel(), prompt: "x", aspectRatio: "5:1" })).rejects.toThrow("aspect ratio 5:1");
    await expect(provider.imageToImage(Array(7).fill(PNG), { model: imageModel("gpt_image_2"), prompt: "x" })).rejects.toThrow("at most 6 source images");
    await expect(provider.textToVideo({ model: videoModel(), prompt: "x", durationSeconds: 31 })).rejects.toThrow("4 to 30 whole seconds");
    await expect(provider.textToVideo({ model: videoModel("dreamina_seedance_40"), prompt: "x", resolution: "1080p" })).rejects.toThrow("Use one of 480p, 720p");
    await expect(provider.referenceToVideo({ images: Array(10).fill(PNG), videos: [] }, { model: videoModel("dreamina_seedance_40_pro"), prompt: "x" })).rejects.toThrow("at most 9 reference images");
    await expect(provider.referenceToVideo({ images: [], videos: [], audios: [MP3] }, { model: videoModel(), prompt: "x" })).rejects.toThrow("beside it");
    await expect(provider.referenceToVideo({ images: [PNG], videos: [] }, { model: videoModel(), prompt: "see [Image 2]" })).rejects.toThrow("only 1 reference image(s)");
    await expect(provider.referenceToVideo({ images: [PNG], videos: [] }, { model: videoModel("dreamina_ic_generate_video_model_vgfm_3.0_fast"), prompt: "x" })).rejects.toThrow("does not take reference images");
    expect(cli.calls).toEqual([]);
  });

  describe("video references", () => {
    it("places each uploaded reference where its marker stands and keeps other braces literal", async () => {
      const cli = fakeCli();
      await new DreaminaProvider().referenceToVideo(
        { images: [PNG], videos: [MP4], audios: [MP3] },
        { model: videoModel(), prompt: "Keep [Image 1] in {{style}} with the motion of [Video 1] to [Audio 1]. [Image 1] waves.", durationSeconds: 8, resolution: "1080P", aspectRatio: "9:16" }
      );
      const [submit] = cli.submits;
      expect(cli.uploads.map(({ kind, file }) => `${kind} ${file.split(".").at(-1)}`)).toEqual(["image png", "video mp4", "audio mp3"]);
      expect(flag(submit, "prompt")).toBe("Keep {{res:res-1}} in \\{{style}} with the motion of {{res:res-2}} to {{res:res-3}}. {{res:res-1}} waves.");
      expect(refs(submit)).toEqual(["res:res-1", "res:res-2", "res:res-3"]);
      expect(["mode", "model", "ratio", "resolution", "duration"].map((name) => flag(submit, name))).toEqual(["m2v", "seedance_2.5", "9:16", "1080p", "8"]);
    });

    it("names the start frame, the end frame and the cast in the prompt", async () => {
      const cli = fakeCli();
      await new DreaminaProvider().imageToVideo(PNG, { model: videoModel(), prompt: "She turns.", endImage: PNG, references: [{ name: "Mara", image: PNG }] });
      expect(flag(cli.submits[0], "mode")).toBe("m2v");
      expect(flag(cli.submits[0], "prompt")).toBe("{{res:res-1}} is the first frame. {{res:res-2}} is the last frame. {{res:res-3}} is Mara.\n\nShe turns.");
    });

    it("starts an older model on the frame and leaves the ratio to that frame", async () => {
      const cli = fakeCli();
      const model = videoModel("dreamina_ic_generate_video_model_vgfm_3.0_fast");
      await new DreaminaProvider().imageToVideo(PNG, { model, prompt: "push in", references: [{ name: "Mara", image: PNG }] });
      expect([flag(cli.submits[0], "mode"), flag(cli.submits[0], "ratio"), refs(cli.submits[0])]).toEqual(["first_last_frame", undefined, ["res:res-1"]]);
      await expect(new DreaminaProvider().imageToVideo(PNG, { model, endImage: PNG })).rejects.toThrow("does not take a last frame image");
    });
  });

  describe("Seed Audio", () => {
    it("renders Seed Audio as speech in the omni-dubbing scenario and accepts valid M4A", async () => {
      const cli = fakeCli({ result: M4A });
      const { data, mimeType } = await new DreaminaProvider().textToSpeechEncoded({ model: "seed_audio_1.5", text: "rain on a tin roof" });
      expect([Array.from(data), mimeType]).toEqual([Array.from(M4A), "audio/mp4"]);
      expect(cli.submits[0].slice(0, 3)).toEqual(["node", "create", "audio"]);
      expect(["mode", "model", "scenario"].map((name) => flag(cli.submits[0], name))).toEqual(["tts", "seed_audio_v1_5", "omni-dubbing"]);
      await expect(new DreaminaProvider().textToSpeechEncoded({ model: "seed_audio", text: "x".repeat(3001) })).rejects.toThrow("at most 3000 characters");
    });

    it("rejects AVIF, video-only MP4, and truncated ftyp headers on textToSpeechEncoded", async () => {
      const avifImage = concatBytes(ftypBox("avif", ["mif1"]), isoBox("mdat", new Uint8Array([1, 2, 3, 4])));
      const videoOnlyMp4 = isoMedia("isom", ["iso2", "mp41"], ["vide"]);
      const videoWithM4aBrand = isoMedia("M4A ", ["isom"], ["vide"]);
      const truncatedFtyp = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]);
      const emptyMdatM4a = concatBytes(
        ftypBox("M4A ", ["isom", "iso2"]),
        isoBox("moov", isoBox("trak", isoBox("mdia", hdlrBox("soun")))),
        isoBox("mdat", new Uint8Array(0))
      );

      for (const [index, badAudio] of [avifImage, videoOnlyMp4, videoWithM4aBrand, truncatedFtyp, emptyMdatM4a].entries()) {
        fakeCli({ result: badAudio });
        const err = await new DreaminaProvider()
          .textToSpeechEncoded({ model: "seed_audio_1.5", text: `bad audio ${index}` })
          .catch((e: unknown) => e);
        expect(err).toBeInstanceOf(WebProviderContractError);
        expect(err).toMatchObject({
          provider: "dreamina",
          code: "POSTCONDITION_FAILED",
          phase: "download",
          drift: false
        });
      }
    });
  });

  describe("credits", () => {
    const refused = fail(10, { code: 40018, message: "This operation does not have the required approval." }, { creditConfirmation: { reason: "ceiling_exceeded", minimumCreditCeiling: 1440 } });

    it("stops above the limit, names the price and the setting, and spends nothing", async () => {
      const cli = fakeCli({ submit: () => refused });
      const pending = runWithGenerationReceipt(() => new DreaminaProvider().textToVideo({ model: videoModel(), prompt: "x" }));
      const error = await pending.then(() => null, (reason: unknown) => reason);
      expect(String((error as GenerationScopeError).cause ?? error)).toMatch(/can cost 1440 Dreamina credits, and the limit is 500\. Nothing was spent\. Change DREAMINA_CREDIT_LIMIT/);
      expect((error as GenerationScopeError).receipt).toBeNull();
      expect(cli.submits).toHaveLength(1);
      expect(cli.calls.some((args) => args[0] === "operation")).toBe(false);
    });

    it("sends the user's own limit and refuses one that is not a number", async () => {
      const cli = fakeCli({ result: PNG });
      await new DreaminaProvider({ DREAMINA_CREDIT_LIMIT: "2000" }).textToImage({ model: imageModel(), prompt: "x" });
      expect(flag(cli.submits[0], "credit-ceiling")).toBe("2000");
      await expect(new DreaminaProvider({ DREAMINA_CREDIT_LIMIT: "lots" }).textToImage({ model: imageModel(), prompt: "x" })).rejects.toThrow("whole number of credits");
      expect(cli.submits).toHaveLength(1);
    });
  });

  describe("a job is never paid for twice", () => {
    const request = { model: videoModel(), prompt: "a lake at night", timeoutSeconds: 60 };
    const lost: Array<[string, DreaminaCliResult | Error]> = [
      ["exit 20", fail(20, { code: 40011, message: "No final result was observed." })],
      ["exit 1", fail(1, { code: 1, message: "connection reset" })],
      ["a killed process", { exitCode: null, stdout: "", stderr: "" }],
      ["a process that did not start cleanly", new Error("spawn EIO")]
    ];

    it.each(lost)("finds the job by its id after %s", async (_name, answer) => {
      const cli = fakeCli({ submit: () => answer });
      const { value: result, receipt } = await runWithGenerationReceipt(() => new DreaminaProvider().textToVideo(request));
      expect(Array.from(result)).toEqual(Array.from(MP4));
      expect(cli.submits).toHaveLength(1);
      expect(cli.calls.find((args) => args[1] === "status" && args[0] === "operation")![2]).toBe(receipt?.provider_request_id);
    });

    it("retains the pending record on lost submit with no record so retry reconciles instead of double-spending", async () => {
      vi.useFakeTimers();
      let known = false;
      const cli = fakeCli({
        submit: () => fail(1, { code: 1, message: "connection reset" }),
        status: () => (known ? ok({ state: "running", resources: [] }) : NO_RECORD)
      });
      const provider = new DreaminaProvider();
      const first = runWithGenerationReceipt(() => provider.textToVideo(request)).then(() => null, (reason: unknown) => reason);
      await vi.advanceTimersByTimeAsync(40_000);
      const error = (await first) as GenerationScopeError;
      expect(String(error.cause ?? error)).toMatch(/connection reset.*no record of the job.*NodeTool canvas/);
      expect(error.receipt).toBeNull();
      expect(cli.submits).toHaveLength(1);
      const firstSubmitId = flag(cli.submits[0], "submit-id")!;

      // A retry while Dreamina still reports no record re-checks the recorded submitId without submitting again.
      await expect(provider.textToVideo(request)).rejects.toThrow(firstSubmitId);
      expect(cli.submits).toHaveLength(1);

      // Once Dreamina recognizes the submitId, retry collects it without a second submit.
      known = true;
      expect(Array.from(await provider.textToVideo(request))).toEqual(Array.from(MP4));
      expect(cli.submits).toHaveLength(1);
      expect(cli.calls.filter((args) => args[0] === "operation" && args[1] === "status").every((args) => args[2] === firstSubmitId)).toBe(true);
    });

    it("reports the CLI's reason when the node was saved but never submitted", async () => {
      fakeCli({ submit: () => fail(1, { code: 1, message: "price service down" }), status: () => ok({ state: "awaiting_confirmation", resources: [], submission: { state: "absent", resubmittable: true } }) });
      await expect(new DreaminaProvider().textToVideo(request)).rejects.toThrow("price service down");
    });

    it("picks up a job that ran past the timeout on the next identical request", async () => {
      vi.useFakeTimers();
      let done = false;
      const cli = fakeCli({
        wait: async () => {
          if (done) return finished();
          await new Promise((resolve) => setTimeout(resolve, 60_000));
          return fail(20, { code: 40011, message: "No final result was observed." });
        }
      });
      const provider = new DreaminaProvider();
      const first = expect(provider.textToVideo(request)).rejects.toThrow("keeps running on Dreamina; the same request picks it up again");
      await vi.waitFor(() => expect(cli.calls.at(-1)![1]).toBe("wait"));
      await vi.advanceTimersByTimeAsync(61_000);
      await first;
      done = true;
      expect(Array.from(await provider.textToVideo(request))).toEqual(Array.from(MP4));
      expect(cli.submits).toHaveLength(1);
      // Collected, so the next request is a new job.
      await provider.textToVideo(request);
      expect(cli.submits).toHaveLength(2);
      expect(cli.uploads).toEqual([]);
    });

    it("shares one pending video job across retries with different ignored seeds", async () => {
      let downloadBroken = true;
      const cli = fakeCli({ download: () => (downloadBroken ? fail(1, { message: "connection reset" }) : null) });
      const provider = new DreaminaProvider();

      await expect(provider.textToVideo({ model: videoModel(), prompt: "seed test", seed: 1 })).rejects.toThrow("connection reset");
      expect(cli.submits).toHaveLength(1);

      downloadBroken = false;
      expect(Array.from(await provider.textToVideo({ model: videoModel(), prompt: "seed test", seed: 999 }))).toEqual(Array.from(MP4));
      expect(cli.submits).toHaveLength(1);
    });

    it("recovers textToImage, imageToImage, and textToSpeechEncoded after download failure without paying again", async () => {
      let downloadBroken = true;
      let payload: Uint8Array = PNG;
      const cli = fakeCli({
        download: () => (downloadBroken ? fail(1, { message: "connection reset" }) : null),
        result: () => payload
      });
      const provider = new DreaminaProvider();

      // textToImage recovery validates PNG as image (not video) and ignores seed/negativePrompt
      await expect(provider.textToImage({ model: imageModel(), prompt: "red pear", seed: 1, negativePrompt: "blur" })).rejects.toThrow("connection reset");
      expect(cli.submits).toHaveLength(1);
      downloadBroken = false;
      expect(Array.from(await provider.textToImage({ model: imageModel(), prompt: "red pear", seed: 99, negativePrompt: "grain" }))).toEqual(Array.from(PNG));
      expect(cli.submits).toHaveLength(1);

      // imageToImage recovery validates PNG as image without re-uploading or resubmitting
      downloadBroken = true;
      await expect(provider.imageToImage([PNG], { model: imageModel(), prompt: "golden hour", strength: 0.2 })).rejects.toThrow("connection reset");
      expect(cli.submits).toHaveLength(2);
      expect(cli.uploads).toHaveLength(1);
      downloadBroken = false;
      expect(Array.from(await provider.imageToImage([PNG], { model: imageModel(), prompt: "golden hour", strength: 0.9 }))).toEqual(Array.from(PNG));
      expect(cli.submits).toHaveLength(2);
      expect(cli.uploads).toHaveLength(1);

      // textToSpeechEncoded recovery validates M4A as audio without resubmitting
      payload = M4A;
      downloadBroken = true;
      await expect(provider.textToSpeechEncoded({ model: "seed_audio_1.5", text: "wind chimes" })).rejects.toThrow("connection reset");
      expect(cli.submits).toHaveLength(3);
      downloadBroken = false;
      const audio = await provider.textToSpeechEncoded({ model: "seed_audio_1.5", text: "wind chimes" });
      expect([Array.from(audio.data), audio.mimeType]).toEqual([Array.from(M4A), "audio/mp4"]);
      expect(cli.submits).toHaveLength(3);
    });

    it("keeps an earlier job that Dreamina has no record of so retries re-check instead of double-spending", async () => {
      const store = memoryPendingStore();
      setDreaminaPendingStore(store);
      const abort = new AbortController();
      let known = false;
      const cli = fakeCli({
        submit: () => {
          abort.abort();
          return fail(1, { message: "killed" });
        },
        status: () => (known ? ok({ state: "running", resources: [] }) : NO_RECORD)
      });
      const provider = new DreaminaProvider();
      await expect(provider.textToVideo({ ...request, signal: abort.signal })).rejects.toThrow("aborted");
      const firstSubmitId = flag(cli.submits[0], "submit-id")!;

      await expect(provider.textToVideo(request)).rejects.toThrow(firstSubmitId);
      await expect(provider.textToVideo(request)).rejects.toThrow(firstSubmitId);
      expect(cli.submits).toHaveLength(1);

      known = true;
      expect(Array.from(await provider.textToVideo(request))).toEqual(Array.from(MP4));
      expect(cli.submits).toHaveLength(1);
    });

    it("keeps a job whose outcome Dreamina does not know (code 20089) so retries reconcile without paying twice", async () => {
      let unknown = true;
      const cli = fakeCli({
        wait: () => (unknown ? ok({ state: "completed", resources: [{ resourceId: "r", state: "unknown", serviceCode: 20089 }] }) : finished())
      });
      const provider = new DreaminaProvider();
      await expect(provider.textToVideo({ model: videoModel(), prompt: "fog" })).rejects.toThrow(/does not know the result.*NodeTool canvas/);
      expect(cli.submits).toHaveLength(1);
      const firstSubmitId = flag(cli.submits[0], "submit-id")!;

      // Still unknown on retry: re-checks recorded submitId, no second submit.
      await expect(provider.textToVideo({ model: videoModel(), prompt: "fog" })).rejects.toThrow(firstSubmitId);
      expect(cli.submits).toHaveLength(1);

      // Once resolved, collects the same job without submitting again.
      unknown = false;
      expect(Array.from(await provider.textToVideo({ model: videoModel(), prompt: "fog" }))).toEqual(Array.from(MP4));
      expect(cli.submits).toHaveLength(1);
      expect(cli.calls.filter((args) => args[0] === "operation" && args[1] === "status").map((args) => args[2])).toEqual([firstSubmitId, firstSubmitId]);
    });

    it("isolates canvas lookup and pending jobs when switching Dreamina accounts", async () => {
      let activeAccount = {
        userId: "acct-a",
        expiresAt: "2026-12-25T00:00:00Z",
        canvases: [{ projectId: "canvas-a", name: "NodeTool" }]
      };
      let downloadBroken = true;
      const cli = fakeCli({
        authStatus: () => ok({ loggedIn: true, expiresAt: activeAccount.expiresAt }),
        authAccount: () => ok({ userId: activeAccount.userId }),
        canvases: () => activeAccount.canvases,
        download: () => (downloadBroken ? fail(1, { message: "connection reset" }) : null),
        result: PNG
      });
      const provider = new DreaminaProvider();
      const params = { model: imageModel(), prompt: "shared prompt across accounts" };

      // Account A submits on canvas-a and leaves a pending job after download failure.
      await expect(provider.textToImage(params)).rejects.toThrow("connection reset");
      expect(cli.submits).toHaveLength(1);
      expect(flag(cli.submits[0], "project-id")).toBe("canvas-a");
      expect(cli.calls.filter((args) => args[0] === "canvas" && args[1] === "ls")).toHaveLength(1);

      // Switch to Account B: must look up canvas-b fresh and must NOT reuse Account A's pending job.
      activeAccount = {
        userId: "acct-b",
        expiresAt: "2026-12-26T00:00:00Z",
        canvases: [{ projectId: "canvas-b", name: "NodeTool" }]
      };
      downloadBroken = false;
      expect(Array.from(await provider.textToImage(params))).toEqual(Array.from(PNG));
      expect(cli.calls.filter((args) => args[0] === "canvas" && args[1] === "ls")).toHaveLength(2);
      expect(cli.calls.some((args) => args[0] === "operation" && args[1] === "status")).toBe(false);
      expect(cli.submits).toHaveLength(2);
      expect(flag(cli.submits[1], "project-id")).toBe("canvas-b");

      // Switch back to Account A: resumes Account A's pending job on canvas-a without submitting again.
      activeAccount = {
        userId: "acct-a",
        expiresAt: "2026-12-25T00:00:00Z",
        canvases: [{ projectId: "canvas-a", name: "NodeTool" }]
      };
      expect(Array.from(await provider.textToImage(params))).toEqual(Array.from(PNG));
      expect(cli.submits).toHaveLength(2);
      expect(cli.calls.filter((args) => args[0] === "operation" && args[1] === "status")[0][2]).toBe(flag(cli.submits[0], "submit-id"));
    });

    it("coalesces concurrent identical requests into one submission and keeps running if one waiter aborts", async () => {
      let releaseFirst!: () => void;
      let canvasGateResolve!: () => void;
      const canvasGate = new Promise<void>((r) => { canvasGateResolve = r; });
      const cli = fakeCli({
        onCanvasLs: async () => {
          canvasGateResolve();
          await new Promise<void>((resolve) => { releaseFirst = resolve; });
        },
        result: PNG
      });

      const provider = new DreaminaProvider();
      const params = { model: imageModel(), prompt: "concurrent shot" };
      const first = runWithGenerationReceipt(() => provider.imageToImage([PNG], params));
      const second = runWithGenerationReceipt(() => provider.imageToImage([PNG], params));
      await canvasGate;
      await vi.waitFor(() => expect(cli.calls.filter((args) => args[0] === "auth" && args[1] === "status")).toHaveLength(2));
      await new Promise((r) => setImmediate(r));
      releaseFirst();

      const [res1, res2] = await Promise.all([first, second]);
      expect(Array.from(res1.value)).toEqual(Array.from(PNG));
      expect(Array.from(res2.value)).toEqual(Array.from(PNG));
      expect(cli.uploads).toHaveLength(1);
      expect(cli.submits).toHaveLength(1);
      expect(res1.receipt?.provider_request_id).toBe(flag(cli.submits[0], "submit-id"));
      expect(res2.receipt?.provider_request_id).toBe(flag(cli.submits[0], "submit-id"));

      // Two identical callers paused during upload: aborting the first does not abort the shared flight.
      let releaseSecond!: () => void;
      let secondUploadEntered!: () => void;
      const secondUploadGate = new Promise<void>((r) => { secondUploadEntered = r; });
      let sharedSignalAborted = false;
      const cli2 = fakeCli({
        onUpload: async (_args, signal) => {
          signal?.addEventListener("abort", () => { sharedSignalAborted = true; }, { once: true });
          secondUploadEntered();
          await new Promise<void>((resolve) => { releaseSecond = resolve; });
        },
        result: PNG
      });

      const abort1 = new AbortController();
      const abort2 = new AbortController();
      const params2 = { model: imageModel(), prompt: "abort one waiter" };
      const waiter1 = runWithGenerationReceipt(() => provider.imageToImage([PNG], { ...params2, signal: abort1.signal }));
      const waiter2 = runWithGenerationReceipt(() => provider.imageToImage([PNG], { ...params2, signal: abort2.signal }));
      await secondUploadGate;
      await vi.waitFor(() => expect(cli2.calls.filter((args) => args[0] === "auth" && args[1] === "status")).toHaveLength(2));
      await new Promise((r) => setImmediate(r));

      abort1.abort();
      const err1 = await waiter1.then(() => null, (reason: unknown) => reason);
      expect(err1).toBeInstanceOf(GenerationScopeError);
      expect(String((err1 as GenerationScopeError).cause)).toContain("aborted");
      expect((err1 as GenerationScopeError).receipt).toBeNull();
      expect(sharedSignalAborted).toBe(false);

      releaseSecond();
      const resWaiter2 = await waiter2;
      expect(Array.from(resWaiter2.value)).toEqual(Array.from(PNG));
      expect(cli2.submits).toHaveLength(1);
      expect(cli2.uploads).toHaveLength(1);
      expect(resWaiter2.receipt?.provider_request_id).toBe(flag(cli2.submits[0], "submit-id"));
    });

    it("refuses to submit when recording the pending job fails", async () => {
      const brokenStore: DreaminaPendingStore = {
        find: () => null,
        add: () => {
          throw new Error("Could not record Dreamina pending job before submit: ENOTDIR");
        },
        remove: () => undefined
      };
      setDreaminaPendingStore(brokenStore);
      const cli = fakeCli({ result: PNG });

      await expect(new DreaminaProvider().textToImage({ model: imageModel(), prompt: "no durable store" })).rejects.toThrow(
        "Could not record Dreamina pending job before submit"
      );
      expect(cli.submits).toHaveLength(0);
    });

    it("refuses to double-submit when a legacy pre-CLI browser pending video record exists", async () => {
      const store = memoryPendingStore();
      setDreaminaPendingStore(store);
      const legacyKey = pendingJobKey(
        {
          kind: "video",
          model: "dreamina_seedance_45_pro",
          prompt: "a legacy lake",
          ratio: "16:9",
          resolution: "720p",
          seconds: 5,
          seed: 42,
          counts: [0, 0, 0]
        },
        [undefined, undefined]
      );
      store.add(legacyKey, { submitId: "legacy-123" });

      const cli = fakeCli();
      const provider = new DreaminaProvider();
      await expect(
        provider.textToVideo({ model: videoModel(), prompt: "a legacy lake", seed: 42 })
      ).rejects.toThrow(/legacy-123.*Dreamina history/i);
      expect(cli.submits).toHaveLength(0);

      // Record stays intact on retry so a second attempt also refuses to double-submit.
      await expect(
        provider.textToVideo({ model: videoModel(), prompt: "a legacy lake", seed: 42 })
      ).rejects.toThrow("legacy-123");
      expect(cli.submits).toHaveLength(0);
    });
  });

  it("reports why Dreamina failed the job and forgets it", async () => {
    const failed = ok({ state: "failed", resources: [{ resourceId: "r", state: "failed", serviceCode: 2052, message: "The output was blocked.", diagnostics: [{ detail: "Audio copyright." }] }] });
    let broken = true;
    const cli = fakeCli({ wait: () => (broken ? failed : finished()) });
    const provider = new DreaminaProvider();
    await expect(provider.textToVideo({ model: videoModel(), prompt: "x" })).rejects.toThrow("Dreamina generation failed: The output was blocked. Audio copyright. (code 2052)");
    broken = false;
    await provider.textToVideo({ model: videoModel(), prompt: "x" });
    expect(cli.submits).toHaveLength(2);
  });

  it("downloads a paid result again after a failed download", async () => {
    let attempts = 0;
    const cli = fakeCli({ download: () => (++attempts < 3 ? fail(1, { message: "connection reset" }) : null) });
    expect(Array.from(await new DreaminaProvider().textToVideo({ model: videoModel(), prompt: "x" }))).toEqual(Array.from(MP4));
    expect(attempts).toBe(3);
    expect(cli.submits).toHaveLength(1);
  });

  it("refuses a result that is not the requested media", async () => {
    fakeCli({ result: new Uint8Array(Buffer.from("<!doctype html><html></html>")) });
    await expect(new DreaminaProvider().textToVideo({ model: videoModel(), prompt: "x" })).rejects.toThrow("HTML page instead of video");
  });

  it("submits nothing after a cancel", async () => {
    const abort = new AbortController();
    abort.abort();
    const cli = fakeCli();
    await expect(new DreaminaProvider().textToImage({ model: imageModel(), prompt: "x", signal: abort.signal })).rejects.toThrow("aborted");
    expect(cli.calls).toEqual([]);
  });

  it("replaces an earlier job that failed or never submitted", async () => {
    const store = memoryPendingStore();
    setDreaminaPendingStore(store);
    const provider = new DreaminaProvider();
    const request = { model: videoModel(), prompt: "waves", timeoutSeconds: 60 };
    const abort = new AbortController();
    fakeCli({ submit: () => { abort.abort(); return fail(1, { message: "killed" }); } });
    await expect(provider.textToVideo({ ...request, signal: abort.signal })).rejects.toThrow("aborted");

    const cli = fakeCli({ status: () => ok({ state: "awaiting_confirmation", resources: [] }) });
    expect(Array.from(await provider.textToVideo(request))).toEqual(Array.from(MP4));
    expect(cli.submits).toHaveLength(1);
  });
});
