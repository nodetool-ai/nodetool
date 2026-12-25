import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import {
  FLOW_AGENT_CONTRACT,
  FlowAgentClient,
  FlowAgentError,
  type FlowBatchRequest,
  type PreparedFlowBatch
} from "../../src/providers/google-flow-agent-client.js";
import { WebProviderContractError } from "../../src/providers/web-provider-contract.js";
import {
  flowImageDownloadUrl,
  flowVideoDownloadUrl,
  GoogleFlowProvider,
  isProjectCreationAuthoritativelyVerified,
  resolveAspectRatio,
  setGoogleFlowBatchCoalesceMs,
  setGoogleFlowMaxConcurrency,
  setGoogleFlowTab,
  setGoogleFlowTabFactory,
  stripFlowMediaSuffix,
  trustedClick,
  type FlowProjectCreateNetworkRecord
} from "../../src/providers/google-flow-provider.js";
import type { ExtensionTab } from "../../src/providers/extension-tab.js";
import type { ImageModel, VideoModel } from "../../src/providers/types.js";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46]);
const AVIF = new Uint8Array([
  0, 0, 0, 0x1c, 0x66, 0x74, 0x79, 0x70, // size=28, "ftyp"
  0x61, 0x76, 0x69, 0x66, // major brand "avif"
  0, 0, 0, 0, // minor version
  0x6d, 0x69, 0x66, 0x31, // compatible "mif1"
  0x61, 0x76, 0x69, 0x66, // compatible "avif"
  0, 0, 0, 0
]);
const MP4 = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]);
const makePromptImageBytes = (prompt: string): Uint8Array =>
  new Uint8Array(Buffer.concat([Buffer.from(JPEG), Buffer.from(`FLOW:${prompt}`)]));
const promptTagOf = (bytes: Uint8Array): string =>
  Buffer.from(bytes.subarray(JPEG.length)).toString();
const IMAGE_BASE = "https://flow.google.com/asb/img-token-new";
const VIDEO_BASE = "https://flow.google.com/asb/vid-token-new";
const PRIOR_IMAGE_BASE = "https://flow.google.com/asb/img-token-old";

const imageModel = (id: string): ImageModel => ({ id, name: id, provider: "google_flow" });
const videoModel = (id: string): VideoModel => ({ id, name: id, provider: "google_flow" });

interface FakeTile {
  kind: "image" | "video";
  mediaId: string | null;
  baseUrl: string | null;
  pending: boolean;
  failedText: string | null;
}

interface FakeFlowState {
  signedIn?: boolean;
  pathname?: string;
  firstProjectHref?: string | null;
  agentOn?: boolean;
  currentModelLabel?: string;
  availableModels?: string[];
  captchaOnPoll?: number;
  dialogOnUpload?: string | null;
  failedText?: string | null;
  pendingPolls?: number;
  resultKind?: "image" | "video";
  resultUrl?: string;
  downloadBytes?: Uint8Array;
  existingTiles?: FakeTile[];
  /** Grid reads before submit, in order. The last one repeats. Defaults to `existingTiles`. */
  preSubmitGrids?: FakeTile[][];
  /** What the earlier tiles look like once this request has submitted. Defaults to `existingTiles`. */
  earlierTilesAfterSubmit?: FakeTile[];
  /** Use Flow's new image aspect ratio dropdown menu instead of legacy radios. */
  aspectDropdown?: {
    current: string;
    items: string[];
  };
  /** Simulate Angular enabling "Add to prompt" one poll after selecting the uploaded tile. */
  delayedAddToPrompt?: boolean;
  /** Resolution radio labels exposed in the open settings overlay (defaults to all). */
  availableResolutions?: string[];
}

interface FakeFlowRecorder {
  navigations: string[];
  radios: string[];
  pickedModels: string[];
  pickedAspects: string[];
  typedPrompts: string[];
  clicks: Array<{ x: number; y: number }>;
  downloads: string[];
  uploadedFiles: number;
  uploadedMimes: string[];
  uploadedNames: string[];
  addToPromptClicks: number;
  releases: number;
  scripts: string[];
  sliderClickXs: number[];
}

function installFakeFlowTab(options: FakeFlowState = {}): FakeFlowRecorder {
  const rec: FakeFlowRecorder = {
    navigations: [],
    radios: [],
    pickedModels: [],
    pickedAspects: [],
    typedPrompts: [],
    clicks: [],
    downloads: [],
    uploadedFiles: 0,
    uploadedMimes: [],
    uploadedNames: [],
    addToPromptClicks: 0,
    releases: 0,
    scripts: [],
    sliderClickXs: []
  };

  let pathname = options.pathname ?? "/project/proj-123";
  let currentModel = options.currentModelLabel ?? "🍌 Nano Banana 2.1";
  let currentAspect = options.aspectDropdown?.current ?? null;
  let agentOn = options.agentOn ?? false;
  let boxImages = 0;
  let submitted = false;
  let gridReadsAfterSubmit = 0;
  let uploadTriggered = false;
  let tileSelected = false;
  let pendingPollsRemaining = options.pendingPolls ?? 1;
  const resultKind = options.resultKind ?? "image";
  const resultUrl = options.resultUrl ?? (resultKind === "video" ? VIDEO_BASE : IMAGE_BASE);
  const beforeTiles: FakeTile[] = options.existingTiles ?? [
    { kind: "image", mediaId: "old-id-1", baseUrl: PRIOR_IMAGE_BASE, pending: false, failedText: null }
  ];
  const preSubmitGrids = [...(options.preSubmitGrids ?? [beforeTiles])];
  const existingTiles = options.earlierTilesAfterSubmit ?? beforeTiles;
  const models = options.availableModels ?? [
    "🍌 Nano Banana 3",
    "🍌 Nano Banana Pro",
    "🍌 Nano Banana 2 Lite",
    "🍌 Nano Banana 2.1",
    "Omni 1.2 Flash",
    "Omni 1.1 Flash Leaving Dec 5",
    "Veo 3.1 - Lite",
    "Veo 3.1 - Fast Leaving Dec 5",
    "Veo 3.1 - Quality Leaving Dec 5"
  ];
  const stage: Record<string, string> = {};

  const tab: ExtensionTab = {
    async release() {
      rec.releases += 1;
    },
    async navigate(url) {
      rec.navigations.push(url);
      pathname = new URL(url).pathname;
    },
    async download(url) {
      rec.downloads.push(url);
      return options.downloadBytes ?? (resultKind === "video" ? MP4 : JPEG);
    },
    async clickAt(x, y) {
      rec.clicks.push({ x, y });
      // Slider sits at y === 520; submit button sits at y === 840.
      if (y === 520) {
        rec.sliderClickXs.push(x);
      } else {
        submitted = true;
      }
    },
    async evaluate(expression: string) {
      // Handle byte staging calls from stageBytesInTab.
      const initStage = /window\.__ntStage\[("[^"]+")\] = ""/.exec(expression);
      if (initStage) {
        stage[JSON.parse(initStage[1]) as string] = "";
        return true;
      }
      const appendStage = /window\.__ntStage\[("[^"]+")\] \+= ("[^"]*")/.exec(expression);
      if (appendStage) {
        stage[JSON.parse(appendStage[1]) as string] += JSON.parse(appendStage[2]) as string;
        return true;
      }

      const tag = /^\/\*nt:flow:([^*]+)\*\//.exec(expression)?.[1] ?? "unknown";
      rec.scripts.push(tag);

      switch (tag) {
        case "status":
          return {
            href: `https://flow.google.com${pathname}`,
            pathname,
            signedIn: options.signedIn ?? true,
            firstProjectHref: options.firstProjectHref ?? "https://flow.google.com/project/proj-first",
            hasNewProjectButton: true
          };
        case "project-ready":
        case "composer":
        case "all-media":
        case "settings-open":
        case "settings-ready":
        case "close-overlays":
        case "clear-attachments":
        case "model-open":
        case "ingredients-open":
        case "ingredients-ready":
        case "frame-chip":
        case "frame-picker":
        case "submit-ready":
          return true;
        case "disable-agent":
          return agentOn;
        case "direct-mode":
          if (agentOn) {
            agentOn = false;
            return "toggled";
          }
          return "already-direct";
        case "check-block": {
          const captcha =
            submitted &&
            options.captchaOnPoll !== undefined &&
            gridReadsAfterSubmit >= options.captchaOnPoll;
          const dialog = uploadTriggered && options.dialogOnUpload ? options.dialogOnUpload : null;
          return { captcha, dialog, snackbar: null };
        }
        case "model-current":
          return currentModel;
        case "model-items":
          return models;
        case "model-pick": {
          const wanted = /includes\(("[^"]+")\)/.exec(expression)?.[1];
          const label = wanted ? (JSON.parse(wanted) as string) : "";
          const match = models.find((m) => m.includes(label));
          if (!match) return false;
          currentModel = match;
          rec.pickedModels.push(label);
          return true;
        }
        case "aspect-current":
          return options.aspectDropdown
            ? { present: true, current: currentAspect }
            : { present: false, current: null };
        case "aspect-open":
          return Boolean(options.aspectDropdown);
        case "aspect-items":
          return options.aspectDropdown?.items ?? null;
        case "aspect-pick": {
          const wanted = /const wanted = ("[^"]+");/.exec(expression)?.[1];
          const ratio = wanted ? (JSON.parse(wanted) as string) : "";
          const match = options.aspectDropdown?.items.find((item) => {
            const m = /\b(\d+:\d+)\b/.exec(item);
            return m && m[1] === ratio;
          });
          if (!match) return false;
          currentAspect = ratio;
          rec.pickedAspects.push(ratio);
          return true;
        }
        case "slider-info":
          return { min: 0, max: 12, current: 5, x: 400, y: 520, width: 200 };
        case "box-imgs":
          return boxImages;
        case "picker-before":
          return [];
        case "upload-failed":
          return { count: 0, texts: [] };
        case "upload-trigger": {
          uploadTriggered = true;
          tileSelected = false;
          rec.uploadedFiles += 1;
          const fileMatch = /new File\(\[data\], ("[^"]+"), \{ type: ("[^"]+") \}\)/.exec(expression);
          if (fileMatch) {
            rec.uploadedNames.push(JSON.parse(fileMatch[1]) as string);
            rec.uploadedMimes.push(JSON.parse(fileMatch[2]) as string);
          }
          if (!options.dialogOnUpload && !options.delayedAddToPrompt) boxImages += 1;
          return { ok: true };
        }
        case "pick-uploaded":
          if (options.delayedAddToPrompt) {
            tileSelected = true;
            return { selected: true, added: false };
          }
          return { selected: false, added: false };
        case "add-to-prompt":
          if (options.delayedAddToPrompt && tileSelected) {
            rec.addToPromptClicks += 1;
            boxImages += 1;
            return true;
          }
          return false;
        case "type": {
          const inserted = /insertText", false, ("(?:[^"\\]|\\.)*")/.exec(expression)?.[1];
          rec.typedPrompts.push(inserted ? (JSON.parse(inserted) as string) : "");
          return true;
        }
        case "rect":
          return { x: 937, y: 840 };
        case "click-fallback":
          return false;
        case "started":
          return submitted;
        case "grid": {
          if (!submitted) {
            const tiles = preSubmitGrids.length > 1 ? preSubmitGrids.shift()! : preSubmitGrids[0]!;
            return { tiles, pendingCount: tiles.filter((t) => t.pending).length, snackbar: null };
          }
          gridReadsAfterSubmit += 1;
          if (options.failedText) {
            return {
              tiles: [
                ...existingTiles,
                { kind: resultKind, mediaId: null, baseUrl: null, pending: false, failedText: options.failedText }
              ],
              pendingCount: 0,
              snackbar: null
            };
          }
          if (pendingPollsRemaining > 0) {
            pendingPollsRemaining -= 1;
            return {
              tiles: [
                ...existingTiles,
                { kind: resultKind, mediaId: null, baseUrl: null, pending: true, failedText: null }
              ],
              pendingCount: 1,
              snackbar: null
            };
          }
          return {
            tiles: [
              ...existingTiles,
              {
                kind: resultKind,
                mediaId: "fresh-media-id",
                baseUrl: resultUrl,
                pending: false,
                failedText: null
              }
            ],
            pendingCount: 0,
            snackbar: null
          };
        }
        default:
          if (tag.startsWith("radio:")) {
            const radioName = tag.slice("radio:".length);
            if (radioName === "resolution" && options.availableResolutions) {
              const wanted = /===\s*("[^"]+")|startsWith\(("[^"]+")\)/.exec(expression);
              const rawWanted = wanted?.[1] ?? wanted?.[2];
              const target = rawWanted ? (JSON.parse(rawWanted) as string).toLowerCase() : "";
              const found = options.availableResolutions.some(
                (label) => label.toLowerCase() === target || label.toLowerCase().startsWith(target)
              );
              if (!found) return false;
            }
            rec.radios.push(radioName);
            return true;
          }
          throw new Error(`Unhandled fake Flow script: ${tag}`);
      }
    }
  };

  setGoogleFlowTab(tab);
  return rec;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  setGoogleFlowTab(null);
  setGoogleFlowTabFactory(null);
  setGoogleFlowMaxConcurrency(null);
  vi.useRealTimers();
});

describe("GoogleFlowProvider URL and aspect helpers", () => {
  it("strips FIFE suffixes and appends full-res image or MP4 suffixes", () => {
    const raw = "https://flow.google.com/asb/abc123=s512-rw";
    expect(stripFlowMediaSuffix(raw)).toBe("https://flow.google.com/asb/abc123");
    expect(flowImageDownloadUrl(raw)).toBe("https://flow.google.com/asb/abc123=s0");
    expect(flowVideoDownloadUrl("https://flow.google.com/asb/vid999")).toBe(
      "https://flow.google.com/asb/vid999=mm,22,15"
    );
  });

  it("resolves explicit ratios, normalized ratios, auto, nearest dimensions, and rejects unsupported ratios", () => {
    const ratios = ["16:9", "21:9", "4:3", "1:1", "3:4", "9:16"];
    expect(resolveAspectRatio(ratios, "1:1")).toBe("1:1");
    expect(resolveAspectRatio(ratios, "21:9")).toBe("21:9");
    expect(resolveAspectRatio(ratios, "16 / 9")).toBe("16:9");
    expect(resolveAspectRatio(ratios, "auto", 1080, 1920)).toBe("9:16");
    expect(resolveAspectRatio(ratios, "auto")).toBe("16:9");
    expect(resolveAspectRatio(ratios, null, 1080, 1920)).toBe("9:16");
    expect(resolveAspectRatio(ratios, null, 1024, 1024)).toBe("1:1");
    expect(() => resolveAspectRatio(["16:9", "9:16"], "1:1")).toThrow(/aspect ratio 1:1/i);
  });
});

describe("GoogleFlowProvider catalog and chat rejection", () => {
  it("lists static image and video models without attaching to Chrome", async () => {
    const provider = new GoogleFlowProvider();
    expect(GoogleFlowProvider.requiredSecrets()).toEqual([]);

    const images = await provider.getAvailableImageModels();
    const videos = await provider.getAvailableVideoModels();

    expect(images.map((m) => m.id)).toEqual([
      "nano-banana-3",
      "nano-banana-2.1",
      "nano-banana-pro",
      "nano-banana-2-lite"
    ]);
    expect(videos.map((m) => m.id)).toEqual([
      "omni-1.2-flash",
      "omni-1.1-flash",
      "veo-3.1-lite",
      "veo-3.1-fast",
      "veo-3.1-quality"
    ]);
    expect(images.every((m) => m.provider === "google_flow")).toBe(true);
    expect(videos.every((m) => m.provider === "google_flow")).toBe(true);
  });

  it("rejects chat methods cleanly", async () => {
    const provider = new GoogleFlowProvider();
    await expect(
      provider.generateMessage({ messages: [{ role: "user", content: "hi" }], model: "any" })
    ).rejects.toThrow(/does not support chat/);
    await expect(
      (async () => {
        for await (const _ of provider.generateMessages({
          messages: [{ role: "user", content: "hi" }],
          model: "any"
        })) {
          // unreachable
        }
      })()
    ).rejects.toThrow(/does not support chat/);
  });
});

describe("GoogleFlowProvider image and video generation", () => {
  it("opens the first project from home, runs textToImage with x1, and downloads =s0", async () => {
    const rec = installFakeFlowTab({
      pathname: "/",
      agentOn: true,
      currentModelLabel: "🍌 Nano Banana Pro",
      resultKind: "image",
      downloadBytes: JPEG
    });
    const provider = new GoogleFlowProvider();

    const promise = provider.textToImage({
      model: imageModel("nano-banana-2.1"),
      prompt: "Red ceramic coffee mug",
      aspectRatio: "1:1"
    });
    await vi.runAllTimersAsync();
    const bytes = await promise;

    expect(bytes).toEqual(JPEG);
    expect(rec.navigations).toEqual(["https://flow.google.com/project/proj-first"]);
    expect(rec.pickedModels).toEqual(["Nano Banana 2.1"]);
    expect(rec.radios).toEqual(["mode-image", "aspect", "count-1"]);
    expect(rec.typedPrompts).toEqual(["Red ceramic coffee mug"]);
    expect(rec.clicks).toEqual([{ x: 937, y: 840 }]);
    expect(rec.downloads).toEqual([`${IMAGE_BASE}=s0`]);
    expect(rec.releases).toBe(1);
  });

  it("uploads source images in imageToImage and appends negativePrompt", async () => {
    const rec = installFakeFlowTab({ resultKind: "image", downloadBytes: JPEG });
    const provider = new GoogleFlowProvider();

    const promise = provider.imageToImage([PNG, JPEG], {
      model: imageModel("nano-banana-pro"),
      prompt: "Place the bottle on marble",
      negativePrompt: "text watermark",
      aspectRatio: "4:3"
    });
    await vi.runAllTimersAsync();
    const bytes = await promise;

    expect(bytes).toEqual(JPEG);
    expect(rec.uploadedFiles).toBe(2);
    expect(rec.pickedModels).toEqual(["Nano Banana Pro"]);
    expect(rec.typedPrompts).toEqual(["Place the bottle on marble\n\nAvoid: text watermark"]);
    expect(rec.downloads).toEqual([`${IMAGE_BASE}=s0`]);
  });

  it("selects 21:9 through Flow's aspect ratio dropdown menu and supports Nano Banana 3", async () => {
    const rec = installFakeFlowTab({
      currentModelLabel: "🍌 Nano Banana 2.1",
      aspectDropdown: {
        current: "16:9",
        items: ["8:1 Wide banner", "4:1 Panoramic", "21:9 Cinematic", "16:9 Widescreen", "1:1 Profile"]
      },
      resultKind: "image",
      downloadBytes: JPEG
    });
    const provider = new GoogleFlowProvider();

    const promise = provider.textToImage({
      model: imageModel("nano-banana-3"),
      prompt: "Wide desert horizon",
      aspectRatio: "21:9",
      resolution: "1K"
    });
    await vi.runAllTimersAsync();
    const bytes = await promise;

    expect(bytes).toEqual(JPEG);
    expect(rec.pickedModels).toEqual(["Nano Banana 3"]);
    expect(rec.pickedAspects).toEqual(["21:9"]);
    expect(rec.radios).toEqual(["mode-image", "resolution", "count-1"]);
    expect(rec.downloads).toEqual([`${IMAGE_BASE}=s0`]);
  });

  it("skips opening the aspect ratio dropdown when Flow is already set to the requested ratio", async () => {
    const rec = installFakeFlowTab({
      currentModelLabel: "🍌 Nano Banana 3",
      aspectDropdown: {
        current: "16:9",
        items: ["21:9 Cinematic", "16:9 Widescreen", "9:16 Stories"]
      },
      resultKind: "image",
      downloadBytes: JPEG
    });
    const provider = new GoogleFlowProvider();

    const promise = provider.textToImage({
      model: imageModel("nano-banana-3"),
      prompt: "Sunset pier",
      aspectRatio: "16:9"
    });
    await vi.runAllTimersAsync();
    await expect(promise).resolves.toEqual(JPEG);
    expect(rec.pickedAspects).toEqual([]);
    expect(rec.scripts).not.toContain("aspect-open");
  });

  it("retries clicking Add to prompt on a subsequent poll when Angular enables it after tile selection", async () => {
    const rec = installFakeFlowTab({
      delayedAddToPrompt: true,
      resultKind: "image",
      downloadBytes: JPEG
    });
    const provider = new GoogleFlowProvider();

    const promise = provider.imageToImage([PNG], {
      model: imageModel("nano-banana-3"),
      prompt: "Keep the character consistent",
      aspectRatio: "16:9"
    });
    await vi.runAllTimersAsync();
    await expect(promise).resolves.toEqual(JPEG);
    expect(rec.uploadedFiles).toBe(1);
    expect(rec.addToPromptClicks).toBe(1);
  });

  it("uploads AVIF reference images with image/avif MIME type and .avif extension", async () => {
    const rec = installFakeFlowTab({ resultKind: "image", downloadBytes: JPEG });
    const provider = new GoogleFlowProvider();

    const promise = provider.imageToImage([AVIF], {
      model: imageModel("nano-banana-3"),
      prompt: "Preserve the jacket",
      aspectRatio: "16:9"
    });
    await vi.runAllTimersAsync();
    await expect(promise).resolves.toEqual(JPEG);
    expect(rec.uploadedNames).toHaveLength(1);
    expect(rec.uploadedNames[0]).toMatch(/^reference-1-[a-z0-9]+\.avif$/);
    expect(rec.uploadedMimes).toEqual(["image/avif"]);
  });

  it("rejects unsupported resolutions and missing resolution controls on Nano Banana 3", async () => {
    installFakeFlowTab({
      currentModelLabel: "🍌 Nano Banana 3",
      availableResolutions: ["1k"],
      resultKind: "image",
      downloadBytes: JPEG
    });
    const provider = new GoogleFlowProvider();

    const unsupported = provider.textToImage({
      model: imageModel("nano-banana-3"),
      prompt: "Mountain lake",
      aspectRatio: "16:9",
      resolution: "4K"
    });
    const unsupportedAssertion = expect(unsupported).rejects.toThrow(
      /does not offer resolution 4K/i
    );
    await vi.runAllTimersAsync();
    await unsupportedAssertion;

    const missingControl = provider.textToImage({
      model: imageModel("nano-banana-3"),
      prompt: "Mountain lake",
      aspectRatio: "16:9",
      resolution: "2K"
    });
    const missingAssertion = expect(missingControl).rejects.toThrow(/no "2K" option/i);
    await vi.runAllTimersAsync();
    await missingAssertion;
  });

  it("runs textToVideo with Veo 3.1 Lite and downloads =mm,22,15 MP4", async () => {
    const rec = installFakeFlowTab({ resultKind: "video", downloadBytes: MP4, pendingPolls: 2 });
    const provider = new GoogleFlowProvider();

    const promise = provider.textToVideo({
      model: videoModel("veo-3.1-lite"),
      prompt: "Steam rising from a coffee mug",
      aspectRatio: "16:9",
      durationSeconds: 4
    });
    await vi.runAllTimersAsync();
    const bytes = await promise;

    expect(bytes).toEqual(MP4);
    expect(rec.pickedModels).toEqual(["Veo 3.1 - Lite"]);
    expect(rec.radios).toEqual(["mode-video", "submode", "aspect", "duration", "count-1"]);
    expect(rec.downloads).toEqual([`${VIDEO_BASE}=mm,22,15`]);
  });

  it("drives Omni 1.2 Flash resolution and length slider via trusted clickAt", async () => {
    const rec = installFakeFlowTab({ resultKind: "video", downloadBytes: MP4 });
    const provider = new GoogleFlowProvider();

    const promise = provider.textToVideo({
      model: videoModel("omni-1.2-flash"),
      prompt: "Ocean waves at dusk",
      aspectRatio: "9:16",
      resolution: "720p",
      durationSeconds: 15
    });
    await vi.runAllTimersAsync();
    const bytes = await promise;

    expect(bytes).toEqual(MP4);
    expect(rec.pickedModels).toEqual(["Omni 1.2 Flash"]);
    expect(rec.radios).toContain("resolution");
    expect(rec.sliderClickXs).toHaveLength(1);
    expect(rec.sliderClickXs[0]).toBeGreaterThan(590);
  });

  it("uploads start and end frames in imageToVideo Frames mode", async () => {
    const rec = installFakeFlowTab({ resultKind: "video", downloadBytes: MP4 });
    const provider = new GoogleFlowProvider();

    const promise = provider.imageToVideo(PNG, {
      model: videoModel("veo-3.1-fast"),
      prompt: "Slow dolly forward",
      endImage: JPEG,
      aspectRatio: "16:9",
      durationSeconds: 6
    });
    await vi.runAllTimersAsync();
    const bytes = await promise;

    expect(bytes).toEqual(MP4);
    expect(rec.uploadedFiles).toBe(2);
    expect(rec.scripts.filter((s) => s === "frame-chip")).toHaveLength(2);
    expect(rec.downloads).toEqual([`${VIDEO_BASE}=mm,22,15`]);
  });

  it("routes imageToVideo through Ingredients mode when params.references is non-empty", async () => {
    const rec = installFakeFlowTab({ resultKind: "video", downloadBytes: MP4 });
    const provider = new GoogleFlowProvider();

    const promise = provider.imageToVideo(PNG, {
      model: videoModel("veo-3.1-fast"),
      prompt: "Orbit around the fox",
      references: [{ name: "Fox", image: JPEG }],
      aspectRatio: "16:9",
      durationSeconds: 4
    });
    await vi.runAllTimersAsync();
    const bytes = await promise;

    expect(bytes).toEqual(MP4);
    expect(rec.uploadedFiles).toBe(2);
    expect(rec.scripts.filter((s) => s === "ingredients-open")).toHaveLength(2);
    expect(rec.scripts.filter((s) => s === "frame-chip")).toHaveLength(0);
    expect(rec.downloads).toEqual([`${VIDEO_BASE}=mm,22,15`]);
  });

  it("uploads reference images in referenceToVideo and rejects video/audio references", async () => {
    const rec = installFakeFlowTab({ resultKind: "video", downloadBytes: MP4 });
    const provider = new GoogleFlowProvider();

    await expect(
      provider.referenceToVideo(
        { images: [], videos: [MP4] },
        { model: videoModel("veo-3.1-lite"), prompt: "match motion" }
      )
    ).rejects.toThrow(/reference images only/i);

    const promise = provider.referenceToVideo(
      { images: [PNG], videos: [] },
      { model: videoModel("veo-3.1-lite"), prompt: "character walking" }
    );
    await vi.runAllTimersAsync();
    const bytes = await promise;

    expect(bytes).toEqual(MP4);
    expect(rec.uploadedFiles).toBe(1);
  });
});

describe("GoogleFlowProvider reused project grid", () => {
  const OLDER_JOB_BASE = "https://flow.google.com/asb/img-token-older-job";
  const oldDone: FakeTile = {
    kind: "image",
    mediaId: "old-id-1",
    baseUrl: PRIOR_IMAGE_BASE,
    pending: false,
    failedText: null
  };
  const run = async (provider: GoogleFlowProvider): Promise<Uint8Array> => {
    const promise = provider.textToImage({ model: imageModel("nano-banana-2.1"), prompt: "test" });
    await vi.runAllTimersAsync();
    return promise;
  };

  it("ignores a failed tile an earlier request left in the project", async () => {
    const staleFailed: FakeTile = {
      kind: "image",
      mediaId: null,
      baseUrl: null,
      pending: false,
      failedText: "Something went wrong with your request"
    };
    const rec = installFakeFlowTab({ existingTiles: [staleFailed, oldDone] });
    await expect(run(new GoogleFlowProvider())).resolves.toEqual(JPEG);
    expect(rec.downloads).toEqual([`${IMAGE_BASE}=s0`]);
  });

  it("still fails when a second tile fails with the same text as a stale one", async () => {
    const staleFailed: FakeTile = {
      kind: "image",
      mediaId: null,
      baseUrl: null,
      pending: false,
      failedText: "Something went wrong with your request"
    };
    installFakeFlowTab({
      existingTiles: [staleFailed],
      failedText: "Something went wrong with your request"
    });
    const promise = new GoogleFlowProvider().textToImage({
      model: imageModel("nano-banana-2.1"),
      prompt: "test"
    });
    const failed = expect(promise).rejects.toThrow(/Something went wrong/);
    await vi.runAllTimersAsync();
    await failed;
  });

  it("does not return an earlier job that finishes while this request waits", async () => {
    const earlierPending: FakeTile = {
      kind: "image",
      mediaId: "older-job-id",
      baseUrl: null,
      pending: true,
      failedText: null
    };
    const rec = installFakeFlowTab({
      existingTiles: [earlierPending, oldDone],
      earlierTilesAfterSubmit: [
        { ...earlierPending, baseUrl: OLDER_JOB_BASE, pending: false },
        oldDone
      ],
      pendingPolls: 2
    });
    await expect(run(new GoogleFlowProvider())).resolves.toEqual(JPEG);
    expect(rec.downloads).toEqual([`${IMAGE_BASE}=s0`]);
  });

  it("waits for an earlier pending tile with no media ID before it submits", async () => {
    const anonymous: FakeTile = { kind: "image", mediaId: null, baseUrl: null, pending: true, failedText: null };
    const settled: FakeTile = { ...anonymous, mediaId: "older-job-id", baseUrl: OLDER_JOB_BASE, pending: false };
    const rec = installFakeFlowTab({
      preSubmitGrids: [[anonymous, oldDone], [anonymous, oldDone], [settled, oldDone]],
      earlierTilesAfterSubmit: [settled, oldDone]
    });
    await expect(run(new GoogleFlowProvider())).resolves.toEqual(JPEG);
    expect(rec.downloads).toEqual([`${IMAGE_BASE}=s0`]);
    const firstType = rec.scripts.indexOf("type");
    expect(rec.scripts.slice(0, firstType).filter((tag) => tag === "grid")).toHaveLength(3);
  });

  it("fails before submitting when an earlier pending tile never settles", async () => {
    const anonymous: FakeTile = { kind: "image", mediaId: null, baseUrl: null, pending: true, failedText: null };
    const rec = installFakeFlowTab({ existingTiles: [anonymous] });
    const promise = new GoogleFlowProvider().textToImage({
      model: imageModel("nano-banana-2.1"),
      prompt: "test"
    });
    const failed = expect(promise).rejects.toThrow(/earlier generation/);
    await vi.runAllTimersAsync();
    await failed;
    expect(rec.typedPrompts).toEqual([]);
    expect(rec.clicks).toEqual([]);
  });
});

describe("GoogleFlowProvider safety, CAPTCHA, dialog, and error handling", () => {
  it("stops immediately with an actionable error when a visible reCAPTCHA challenge appears", async () => {
    installFakeFlowTab({ captchaOnPoll: 0, pendingPolls: 5 });
    const provider = new GoogleFlowProvider();

    const promise = provider.textToImage({
      model: imageModel("nano-banana-2.1"),
      prompt: "a blue cube"
    });
    const assertion = expect(promise).rejects.toThrow(/CAPTCHA verification.*flow\.google\.com/i);
    await vi.runAllTimersAsync();
    await assertion;
  });

  it("stops without auto-accepting when Flow shows the Rights to use this image modal", async () => {
    installFakeFlowTab({
      dialogOnUpload: "Rights to use this image\nMake sure you have the necessary rights..."
    });
    const provider = new GoogleFlowProvider();

    const promise = provider.imageToImage([PNG], {
      model: imageModel("nano-banana-2.1"),
      prompt: "change lighting"
    });
    const assertion = expect(promise).rejects.toThrow(/Rights to use this image/i);
    await vi.runAllTimersAsync();
    await assertion;
  });

  it("fails clearly when not signed in, on unknown model, or when Flow reports a tile error", async () => {
    const provider = new GoogleFlowProvider();

    await expect(
      provider.textToImage({ model: imageModel("nonexistent"), prompt: "test" })
    ).rejects.toThrow(/Unknown Google Flow image model/);

    installFakeFlowTab({ signedIn: false });
    await expect(
      provider.textToImage({ model: imageModel("nano-banana-2.1"), prompt: "test" })
    ).rejects.toThrow(/not signed in/i);

    installFakeFlowTab({ failedText: "Something went wrong with your request" });
    const failPromise = provider.textToImage({
      model: imageModel("nano-banana-2.1"),
      prompt: "test"
    });
    const failAssert = expect(failPromise).rejects.toThrow(/Something went wrong/);
    await vi.runAllTimersAsync();
    await failAssert;
  });
});

describe("GoogleFlowProvider concurrent multi-tab generation", () => {
  interface ConcurrentSlotTracker {
    slotIndex: number;
    projectPath: string;
    typedPrompts: string[];
    downloads: string[];
    releases: number;
    closed: boolean;
  }

  function createConcurrentFlowRig(options: {
    initialPathname?: string;
    pendingPollsPerJob?: number;
    failPromptMatch?: RegExp;
    captchaPromptMatch?: RegExp;
  } = {}) {
    const events: Array<{ type: string; slot: number; prompt?: string }> = [];
    const trackers: ConcurrentSlotTracker[] = [];
    let activeSubmits = 0;
    let peakSubmits = 0;
    let activeWaits = 0;
    let peakWaits = 0;
    let nextProjectNum = 100;
    let nextMediaNum = 1;

    setGoogleFlowTabFactory((slotIndex) => {
      let pathname = options.initialPathname ?? "/project/proj-shared";
      let currentModel = "🍌 Nano Banana 3";
      let boxImages = 0;
      let submitted = false;
      let activePrompt = "";
      let pendingRemaining = 0;
      let waitingForJob = false;
      let activeJobUrl = "";
      let activeJobMediaId = "";
      let inSubmitPhase = false;
      const completedTiles: FakeTile[] = [];
      const tracker: ConcurrentSlotTracker = {
        slotIndex,
        projectPath: pathname,
        typedPrompts: [],
        downloads: [],
        releases: 0,
        closed: false
      };
      trackers.push(tracker);

      const bytesForPrompt = (prompt: string): Uint8Array => makePromptImageBytes(prompt);

      const tab: ExtensionTab = {
        async release() {
          tracker.releases += 1;
        },
        async close() {
          tracker.closed = true;
        },
        async navigate(url) {
          pathname = new URL(url).pathname;
          tracker.projectPath = pathname;
        },
        async clickAt() {
          submitted = true;
          if (inSubmitPhase) {
            inSubmitPhase = false;
            activeSubmits -= 1;
          }
          waitingForJob = true;
          activeWaits += 1;
          peakWaits = Math.max(peakWaits, activeWaits);
          events.push({ type: "submit-clicked", slot: slotIndex, prompt: activePrompt });
        },
        async download(url) {
          tracker.downloads.push(url);
          const match = /\/asb\/job-([^=]+)=s0$/.exec(url);
          const decoded = match ? decodeURIComponent(match[1]!) : "unknown";
          return bytesForPrompt(decoded);
        },
        async evaluate(expression: string) {
          if (!/^\/\*nt:flow:/.test(expression) && /window\.__ntStage\[/.test(expression)) return true;
          const tag = /^\/\*nt:flow:([^*]+)\*\//.exec(expression)?.[1] ?? "unknown";
          switch (tag) {
            case "status":
              if (!inSubmitPhase) {
                inSubmitPhase = true;
                activeSubmits += 1;
                peakSubmits = Math.max(peakSubmits, activeSubmits);
                events.push({ type: "submit-start", slot: slotIndex });
              }
              return {
                href: `https://flow.google.com${pathname}`,
                pathname,
                signedIn: true,
                firstProjectHref: "https://flow.google.com/project/proj-shared",
                projectHrefs: ["https://flow.google.com/project/proj-shared"],
                hasNewProjectButton: true
              };
            case "new-project":
              pathname = `/project/proj-isolated-${nextProjectNum++}`;
              tracker.projectPath = pathname;
              return true;
            case "project-url":
              return /^\/project\/[^/]+/.test(pathname) ? pathname : null;
            case "project-ready":
            case "composer":
            case "all-media":
            case "settings-open":
            case "settings-ready":
            case "close-overlays":
            case "clear-attachments":
            case "model-open":
            case "ingredients-open":
            case "ingredients-ready":
            case "submit-ready":
              return true;
            case "disable-agent":
              return false;
            case "direct-mode":
              return "already-direct";
            case "check-block": {
              const captcha =
                submitted &&
                Boolean(options.captchaPromptMatch?.test(activePrompt));
              return { captcha, dialog: null, snackbar: null };
            }
            case "model-current":
              return currentModel;
            case "model-items":
              return ["🍌 Nano Banana 3", "🍌 Nano Banana 2.1"];
            case "model-pick":
              currentModel = "🍌 Nano Banana 3";
              return true;
            case "aspect-current":
              return { present: true, current: "16:9" };
            case "box-imgs":
              return boxImages;
            case "picker-before":
              return [];
            case "upload-failed":
              return { count: 0, texts: [] };
            case "upload-trigger":
              boxImages += 1;
              return { ok: true };
            case "type": {
              const inserted = /insertText", false, ("(?:[^"\\]|\\.)*")/.exec(expression)?.[1];
              activePrompt = inserted ? (JSON.parse(inserted) as string) : "";
              tracker.typedPrompts.push(activePrompt);
              pendingRemaining = options.pendingPollsPerJob ?? 3;
              activeJobMediaId = `media-${nextMediaNum++}`;
              activeJobUrl = `https://flow.google.com/asb/job-${encodeURIComponent(activePrompt)}`;
              return true;
            }
            case "rect":
              return { x: 937, y: 840 };
            case "click-fallback":
              return false;
            case "started":
              return submitted;
            case "grid": {
              if (!submitted) {
                return { tiles: [...completedTiles], pendingCount: 0, snackbar: null };
              }
              events.push({ type: "poll", slot: slotIndex, prompt: activePrompt });
              if (options.failPromptMatch?.test(activePrompt)) {
                if (waitingForJob) {
                  waitingForJob = false;
                  activeWaits -= 1;
                }
                submitted = false;
                return {
                  tiles: [
                    ...completedTiles,
                    { kind: "image", mediaId: null, baseUrl: null, pending: false, failedText: `Failed: ${activePrompt}` }
                  ],
                  pendingCount: 0,
                  snackbar: null
                };
              }
              if (pendingRemaining > 0) {
                pendingRemaining -= 1;
                return {
                  tiles: [
                    ...completedTiles,
                    { kind: "image", mediaId: activeJobMediaId, baseUrl: null, pending: true, failedText: null }
                  ],
                  pendingCount: 1,
                  snackbar: null
                };
              }
              const doneTile: FakeTile = {
                kind: "image",
                mediaId: activeJobMediaId,
                baseUrl: activeJobUrl,
                pending: false,
                failedText: null
              };
              completedTiles.push(doneTile);
              submitted = false;
              if (waitingForJob) {
                waitingForJob = false;
                activeWaits -= 1;
              }
              return { tiles: [...completedTiles], pendingCount: 0, snackbar: null };
            }
            default:
              if (tag.startsWith("radio:")) return true;
              throw new Error(`Unhandled concurrent fake Flow script: ${tag}`);
          }
        }
      };
      return tab;
    });

    return {
      events,
      trackers,
      getPeakSubmits: () => peakSubmits,
      getPeakWaits: () => peakWaits
    };
  }

  it("submits 4 concurrent textToImage and imageToImage prompts back-to-back on isolated projects, polls in parallel, and returns exact images with zero cross-shot mixing", async () => {
    const rig = createConcurrentFlowRig({ initialPathname: "/project/proj-shared", pendingPollsPerJob: 4 });
    const provider = new GoogleFlowProvider();

    const p1 = provider.textToImage({ model: imageModel("nano-banana-3"), prompt: "shot-1-sunrise", aspectRatio: "16:9" });
    const p2 = provider.imageToImage([PNG], { model: imageModel("nano-banana-3"), prompt: "shot-2-alley", aspectRatio: "16:9" });
    const p3 = provider.textToImage({ model: imageModel("nano-banana-3"), prompt: "shot-3-ocean", aspectRatio: "16:9" });
    const p4 = provider.imageToImage([JPEG], { model: imageModel("nano-banana-3"), prompt: "shot-4-forest", aspectRatio: "16:9" });

    await vi.runAllTimersAsync();
    const results = await Promise.all([p1, p2, p3, p4]);

    // Exact 1:1 prompt-to-bytes mapping (zero cross-shot swaps).
    expect(results.map(promptTagOf)).toEqual([
      "FLOW:shot-1-sunrise",
      "FLOW:shot-2-alley",
      "FLOW:shot-3-ocean",
      "FLOW:shot-4-forest"
    ]);

    // Interactive composer steps NEVER overlapped, while generation waits overlapped across all 4 tabs.
    expect(rig.getPeakSubmits()).toBe(1);
    expect(rig.getPeakWaits()).toBe(4);

    // Every concurrent tab isolated onto its own distinct Flow project URL.
    expect(rig.trackers).toHaveLength(4);
    const distinctProjects = new Set(rig.trackers.map((t) => t.projectPath));
    expect(distinctProjects.size).toBe(4);

    // All 4 tabs released cleanly once the batch became idle.
    expect(rig.trackers.every((t) => t.releases === 1)).toBe(true);
  });

  it("caps concurrent tabs to MAX_CONCURRENT_IMAGE_TABS and reuses warm slots for a 6-shot batch", async () => {
    const rig = createConcurrentFlowRig({ pendingPollsPerJob: 3 });
    const provider = new GoogleFlowProvider();
    const prompts = ["s1", "s2", "s3", "s4", "s5", "s6"];

    const pending = prompts.map((prompt) =>
      provider.textToImage({ model: imageModel("nano-banana-3"), prompt, aspectRatio: "16:9" })
    );
    await vi.runAllTimersAsync();
    const results = await Promise.all(pending);

    expect(results.map(promptTagOf)).toEqual(prompts.map((p) => `FLOW:${p}`));
    expect(rig.trackers).toHaveLength(4);
    expect(rig.getPeakWaits()).toBe(4);
    expect(rig.getPeakSubmits()).toBe(1);
  });

  it("isolates CAPTCHA, tile failure, and AbortSignal on one slot without breaking sibling generations", async () => {
    const rig = createConcurrentFlowRig({
      pendingPollsPerJob: 3,
      failPromptMatch: /boom/,
      captchaPromptMatch: /captcha-shot/
    });
    const provider = new GoogleFlowProvider();
    const abortController = new AbortController();

    const ok1 = provider.textToImage({ model: imageModel("nano-banana-3"), prompt: "healthy-1", aspectRatio: "16:9" });
    const failing = provider.textToImage({ model: imageModel("nano-banana-3"), prompt: "boom-shot", aspectRatio: "16:9" });
    const captcha = provider.textToImage({ model: imageModel("nano-banana-3"), prompt: "captcha-shot", aspectRatio: "16:9" });
    const aborted = provider.textToImage({
      model: imageModel("nano-banana-3"),
      prompt: "abort-shot",
      aspectRatio: "16:9",
      signal: abortController.signal
    });
    const ok2 = provider.textToImage({ model: imageModel("nano-banana-3"), prompt: "healthy-2", aspectRatio: "16:9" });

    // Abort slot 4 after all 4 submits have finished and slot 4 is actively polling.
    setTimeout(() => abortController.abort(new Error("user cancelled shot")), 9_000);

    const settled = Promise.allSettled([ok1, failing, captcha, aborted, ok2]);
    await vi.runAllTimersAsync();
    const outcomes = await settled;

    expect(outcomes[0]).toEqual({ status: "fulfilled", value: makePromptImageBytes("healthy-1") });
    expect(outcomes[1].status).toBe("rejected");
    expect((outcomes[1] as PromiseRejectedResult).reason.message).toMatch(/Failed: boom-shot/);
    expect(outcomes[2].status).toBe("rejected");
    expect((outcomes[2] as PromiseRejectedResult).reason.message).toMatch(/CAPTCHA verification/i);
    expect(outcomes[3].status).toBe("rejected");
    expect((outcomes[3] as PromiseRejectedResult).reason.message).toMatch(/user cancelled shot/);
    expect(outcomes[4]).toEqual({ status: "fulfilled", value: makePromptImageBytes("healthy-2") });
    // Aborted slot was invalidated & closed so it does not leave an abandoned pending tile for later callers.
    expect(rig.trackers.some((t) => t.closed)).toBe(true);
  });

  it("canonicalizes trailing-slash project URLs, fails fast on detached tabs during polling, and yields submitLock while waiting on a stale pending tile", async () => {
    const seenProjects = new Set<string>();
    const submitOrder: string[] = [];
    let slot0AnonymousPolls = 2;

    setGoogleFlowTabFactory((slotIndex) => {
      // Slot 0 starts on /project/same, slot 1 starts on /project/same/ (trailing slash must collide and isolate!).
      let pathname = slotIndex === 0 ? "/project/same" : "/project/same/";
      let submitted = false;
      let activePrompt = "";
      let polls = 0;
      let closed = false;

      return {
        async release() {},
        async close() {
          closed = true;
        },
        async navigate(url) {
          pathname = new URL(url).pathname;
        },
        async clickAt() {
          submitted = true;
          submitOrder.push(`slot-${slotIndex}:${activePrompt}`);
        },
        async download(url) {
          const decoded = decodeURIComponent(/\/asb\/job-([^=]+)=s0$/.exec(url)![1]!);
          return makePromptImageBytes(decoded);
        },
        async evaluate(expression) {
          const tag = /^\/\*nt:flow:([^*]+)\*\//.exec(expression)?.[1] ?? "unknown";
          switch (tag) {
            case "status":
              return {
                href: `https://flow.google.com${pathname}`,
                pathname,
                signedIn: true,
                firstProjectHref: "https://flow.google.com/project/same/",
                projectHrefs: ["https://flow.google.com/project/same/"],
                hasNewProjectButton: true
              };
            case "new-project":
              pathname = `/project/fresh-${slotIndex}`;
              return true;
            case "project-url":
              return /^\/project\/[^/]+/.test(pathname) ? pathname : null;
            case "project-ready":
            case "composer":
            case "all-media":
            case "settings-open":
            case "settings-ready":
            case "close-overlays":
            case "clear-attachments":
            case "model-open":
            case "submit-ready":
              return true;
            case "disable-agent":
              return false;
            case "direct-mode":
              return "already-direct";
            case "check-block":
              return { captcha: false, dialog: null, snackbar: null };
            case "model-current":
              return "🍌 Nano Banana 3";
            case "aspect-current":
              return { present: true, current: "16:9" };
            case "type": {
              const inserted = /insertText", false, ("(?:[^"\\]|\\.)*")/.exec(expression)?.[1];
              activePrompt = inserted ? (JSON.parse(inserted) as string) : "";
              seenProjects.add(pathname.replace(/\/+$/, ""));
              return true;
            }
            case "rect":
              return { x: 937, y: 840 };
            case "click-fallback":
              return false;
            case "started":
              return submitted;
            case "grid": {
              if (!submitted) {
                if (slotIndex === 0 && slot0AnonymousPolls > 0) {
                  slot0AnonymousPolls -= 1;
                  return {
                    tiles: [{ kind: "image", mediaId: null, baseUrl: null, pending: true, failedText: null }],
                    pendingCount: 1,
                    snackbar: null
                  };
                }
                return { tiles: [], pendingCount: 0, snackbar: null };
              }
              polls += 1;
              if (activePrompt === "detach-me") {
                throw new Error("Extension detached: target_closed");
              }
              return {
                tiles: [
                  {
                    kind: "image",
                    mediaId: `m-${slotIndex}-${polls}`,
                    baseUrl: `https://flow.google.com/asb/job-${encodeURIComponent(activePrompt)}`,
                    pending: false,
                    failedText: null
                  }
                ],
                pendingCount: 0,
                snackbar: null
              };
            }
            default:
              if (tag.startsWith("radio:")) return true;
              throw new Error(`Unhandled script: ${tag}`);
          }
        }
      };
    });

    const provider = new GoogleFlowProvider();
    // Slot 0 encounters a stale anonymous pending tile and yields submitLock so slot 1 submits FIRST!
    const p0 = provider.textToImage({ model: imageModel("nano-banana-3"), prompt: "after-stale", aspectRatio: "16:9" });
    const p1 = provider.textToImage({ model: imageModel("nano-banana-3"), prompt: "fast-sibling", aspectRatio: "16:9" });
    await vi.runAllTimersAsync();
    const [r0, r1] = await Promise.all([p0, p1]);

    expect(promptTagOf(r0)).toBe("FLOW:after-stale");
    expect(promptTagOf(r1)).toBe("FLOW:fast-sibling");
    expect(submitOrder[0]).toBe("slot-1:fast-sibling");
    expect(seenProjects.size).toBe(2);

    // Detached tab during polling must fail immediately (single poll attempt, no reattach retry).
    const detached = provider.textToImage({ model: imageModel("nano-banana-3"), prompt: "detach-me", aspectRatio: "16:9" });
    const detachedAssert = expect(detached).rejects.toThrow(/Extension detached: target_closed/);
    await vi.runAllTimersAsync();
    await detachedAssert;
  });
});

describe("GoogleFlowProvider real DOM execution (jsdom)", () => {
  interface JsdomFlowOptions {
    pickerAsDialog?: boolean;
    asyncFileInput?: boolean;
    appendInputToBody?: boolean;
    preExistingHiddenFileInput?: boolean;
    noFileInputOnUpload?: boolean;
    lazyExistingTile?: boolean;
    deduplicatedUpload?: boolean;
    rightsDialogOnUpload?: boolean;
    startOnHomeQuickFlows?: boolean;
    /** Simulate SSR HTML exposing WIZ_global_data before Angular hydrates <flow-home-page>. */
    hydrateHomeAfterMs?: number;
    allMediaPressed?: "true" | "false";
    frozenLoadingPage?: "remove-on-animationend" | "sticky";
    preSelectedStaleBuzzer?: boolean;
    uploadDelayMs?: number;
    oneClickAssetAttach?: boolean;
    /** Simulate live Flow's Uploading -> icon-only placeholder button.asset-item with no <img>. */
    noImgPlaceholderUpload?: "attach-on-click" | "needs-reopen";
    /** Simulate Flow refreshing an existing named item's thumbnail URL (ANqvLO -> AEOJRH) mid-upload. */
    refreshExistingNamedUrlMidUpload?: boolean;
    /** Simulate Flow rejecting the upload with a failed grid tile ("high demand"). */
    failedTileOnUpload?: string;
    /** Simulate Chrome dropping CDP Input.dispatchMouseEvent on a hidden background tab. */
    dropClickAtEvents?: boolean;
    /** Simulate an inactive background tab (tab.active === false) that drops clickAt until bringToFront runs. */
    dropClickAtUntilBringToFront?: boolean;
    /** Initial document.visibilityState for testing trustedClick bringToFront behavior. */
    visibilityState?: "visible" | "hidden";
  }

  function installJsdomFlowTab(options: JsdomFlowOptions = {}) {
    const projectBodyHtml = `
        <flow-header-user-icon></flow-header-user-icon>
        ${
          options.frozenLoadingPage
            ? `<flow-loading-page class="loading-page-fade-out"></flow-loading-page><div class="unrelated-overlay"></div>`
            : ""
        }
        ${
          options.allMediaPressed !== undefined
            ? `<flow-media-filter-bar><button type="button" aria-label="All media" aria-pressed="${options.allMediaPressed}"><mat-icon>dashboard</mat-icon> All media</button></flow-media-filter-bar>`
            : ""
        }
        <flow-prompt-box>
          <flow-ingredient-bar></flow-ingredient-bar>
          <div class="ProseMirror" role="textbox" contenteditable="true"><p>stale previous prompt</p></div>
          <div class="bottom-controls">
            <button type="button" aria-label="Add ingredients to the prompt box">+</button>
            <button type="button" class="settings-trigger-button">🍌 Nano Banana 3 x1 16:9</button>
            <button type="button" class="generate-icon-button" aria-label="Start generation">Generate</button>
          </div>
        </flow-prompt-box>
        <div class="cdk-overlay-container"></div>
        <div id="grid"></div>
      `;
    const homeBodyHtml = `
        <flow-header-user-icon></flow-header-user-icon>
        <flow-home-page>
          <button type="button" role="tab" class="home-tab-pill" aria-selected="true"><mat-icon>spark</mat-icon> Quick Flows</button>
          <button type="button" role="tab" class="home-tab-pill" aria-selected="false"><mat-icon>grid_view</mat-icon> Projects</button>
          <div id="home-content"></div>
        </flow-home-page>
      `;

    const startsOnHome = Boolean(
      options.startOnHomeQuickFlows || options.hydrateHomeAfterMs !== undefined
    );
    const initialBodyHtml =
      options.hydrateHomeAfterMs !== undefined
        ? ""
        : options.startOnHomeQuickFlows
          ? homeBodyHtml
          : projectBodyHtml;

    const dom = new JSDOM(
      `<!doctype html><html><body>${initialBodyHtml}</body></html>`,
      {
        url: startsOnHome
          ? "https://flow.google.com/"
          : "https://flow.google.com/project/p-jsdom",
        runScripts: "outside-only"
      }
    );
    const win = dom.window as unknown as Window & typeof globalThis & {
      DataTransfer?: unknown;
      WIZ_global_data?: { oPEP7c?: string; SNlM0e?: string };
      __ntStage?: Record<string, string>;
      __ntUploadState?: unknown;
      __ntTrustedClick?: unknown;
    };
    const doc = win.document;
    if (options.hydrateHomeAfterMs !== undefined) {
      win.WIZ_global_data = { oPEP7c: "user@example.com" };
    }

    let inPageSetTimeoutCalls = 0;
    // Share Vitest fake timers and Date with the JSDOM window so async waits resolve deterministically,
    // while counting any setTimeout invoked by evaluated provider scripts.
    win.setTimeout = ((...args: Parameters<typeof globalThis.setTimeout>) => {
      inPageSetTimeoutCalls += 1;
      return globalThis.setTimeout(...args);
    }) as typeof win.setTimeout;
    win.clearTimeout = globalThis.clearTimeout;
    win.Date = globalThis.Date;
    const origInputClick = win.HTMLInputElement.prototype.click;

    // JSDOM does not implement innerText; expose textContent so scripts reading innerText match Chrome.
    Object.defineProperty(win.HTMLElement.prototype, "innerText", {
      configurable: true,
      get(this: HTMLElement) {
        return this.textContent ?? "";
      }
    });

    // Polyfill DataTransfer and HTMLInputElement.files for FileList assignment in jsdom.
    const inputFiles = new WeakMap<HTMLInputElement, File[]>();
    Object.defineProperty(win.HTMLInputElement.prototype, "files", {
      configurable: true,
      get(this: HTMLInputElement) {
        return (inputFiles.get(this) ?? []) as unknown as FileList;
      },
      set(this: HTMLInputElement, value: FileList) {
        inputFiles.set(this, Array.from(value ?? []));
      }
    });
    class FakeDataTransfer {
      private readonly list: File[] = [];
      readonly items = {
        add: (file: File) => {
          this.list.push(file);
        }
      };
      get files(): FileList {
        return this.list as unknown as FileList;
      }
    }
    win.DataTransfer = FakeDataTransfer;

    // Give visible elements a non-zero bounding rect so visibility guards behave like Chrome.
    Object.defineProperty(win.HTMLElement.prototype, "getBoundingClientRect", {
      configurable: true,
      value: function (this: HTMLElement) {
        if (this.hidden || this.style.display === "none") {
          return { x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 };
        }
        return { x: 100, y: 100, width: 120, height: 40, top: 100, left: 100, right: 220, bottom: 140 };
      }
    });

    // JSDOM defaults img.complete to false without a network loader; treat src-bearing imgs as loaded.
    Object.defineProperty(win.HTMLImageElement.prototype, "complete", {
      configurable: true,
      get(this: HTMLImageElement) {
        return Boolean(this.getAttribute("src"));
      }
    });

    // Faithfully model Chrome execCommand("selectAll" / "delete" / "insertText") against the live DOM:
    // selectAll + delete WILL wipe inline chips inside .ProseMirror if called on them!
    (doc as unknown as { execCommand: (cmd: string, ui?: boolean, val?: string) => boolean }).execCommand = (
      cmd: string,
      _ui?: boolean,
      val?: string
    ) => {
      const active = doc.activeElement;
      if (!active) return false;
      const sel = win.getSelection();
      if (!sel) return false;
      if (cmd === "selectAll") {
        const range = doc.createRange();
        range.selectNodeContents(active);
        sel.removeAllRanges();
        sel.addRange(range);
        return true;
      }
      if (cmd === "delete") {
        if (sel.rangeCount > 0) {
          sel.getRangeAt(0).deleteContents();
        }
        return true;
      }
      if (cmd === "insertText" && typeof val === "string") {
        const range = sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
        if (range) {
          range.deleteContents();
          const textNode = doc.createTextNode(val);
          range.insertNode(textNode);
          range.setStartAfter(textNode);
          range.collapse(true);
        } else {
          active.appendChild(doc.createTextNode(val));
        }
        active.dispatchEvent(new win.Event("input", { bubbles: true }));
        return true;
      }
      return false;
    };

    let currentVisibility: "visible" | "hidden" = options.visibilityState ?? "visible";
    Object.defineProperty(doc, "visibilityState", {
      configurable: true,
      get() {
        return currentVisibility;
      }
    });

    const uploadedFiles: Array<{ name: string; type: string; size: number }> = [];
    const navigations: string[] = [];
    const attachedChipSrcs: string[] = [];
    const clickOrder: string[] = [];
    let projectsTabClicks = 0;
    let allMediaClicks = 0;
    let addToPromptClickCount = 0;
    let loadingPageAnimationEndCount = 0;
    let uploadingItemClicks = 0;
    let finishedPlaceholderClicks = 0;
    let staleRefreshedClicks = 0;
    let generateClickCount = 0;
    let pickerOpenCount = 0;
    let lastUploadedFilename: string | null = null;
    let submitSnapshot: { chipCount: number; text: string } | null = null;
    let uploadCounter = 0;
    let overlay: Element | null = null;
    let generateBtn: HTMLButtonElement | null = null;

    const closeOverlay = () => {
      if (overlay) {
        overlay.innerHTML = "";
      }
    };

    const wireProjectDom = () => {
      overlay = doc.querySelector(".cdk-overlay-container");
      const pm = doc.querySelector(".ProseMirror")!;
      const grid = doc.querySelector("#grid")!;
      const settingsBtn = doc.querySelector(".settings-trigger-button") as HTMLButtonElement;
      const addIngredientsBtn = doc.querySelector(
        'button[aria-label="Add ingredients to the prompt box"]'
      ) as HTMLButtonElement;
      generateBtn = doc.querySelector(
        "button.generate-icon-button"
      ) as HTMLButtonElement;
      const allMediaBtn = doc.querySelector(
        'button[aria-label="All media"]'
      ) as HTMLButtonElement | null;
      allMediaBtn?.addEventListener("click", () => {
        allMediaClicks += 1;
        allMediaBtn.setAttribute("aria-pressed", "true");
      });
      const loadingPage = doc.querySelector(
        "flow-loading-page.loading-page-fade-out"
      ) as HTMLElement | null;
      loadingPage?.addEventListener("animationend", () => {
        loadingPageAnimationEndCount += 1;
        if (options.frozenLoadingPage === "remove-on-animationend") {
          loadingPage.remove();
        }
      });

      const appendAttachedChip = (src: string) => {
        attachedChipSrcs.push(src);
        const ingredientBar = doc.querySelector("flow-ingredient-bar");
        if (options.noImgPlaceholderUpload && ingredientBar) {
          const chip = doc.createElement("flow-ingredient-chip");
          chip.className = "reference-ingredient-chip";
          const btn = doc.createElement("button");
          btn.className = "chip-container";
          btn.setAttribute("aria-label", "Ingredient");
          const img = doc.createElement("img");
          img.src = src;
          btn.appendChild(img);
          chip.appendChild(btn);
          ingredientBar.appendChild(chip);
          closeOverlay();
          return;
        }
        const p = pm.querySelector("p") ?? pm;
        const chip = doc.createElement("span");
        chip.setAttribute("contenteditable", "false");
        chip.setAttribute("data-media-id", `chip-${uploadCounter}`);
        const chipImg = doc.createElement("img");
        chipImg.src = src;
        chip.appendChild(chipImg);
        p.insertBefore(chip, p.firstChild);
        closeOverlay();
      };

      if (options.failedTileOnUpload) {
        // Seed one pre-existing failed tile to prove baseline counting ignores earlier failures.
        const baselineTile = doc.createElement("flow-tile-container");
        baselineTile.innerHTML = `<mat-icon>warning</mat-icon> Earlier unrelated failure`;
        grid.appendChild(baselineTile);
      }

      settingsBtn.addEventListener("click", () => {
        if (!overlay) return;
        overlay.innerHTML = `
          <div class="settings-panel">
            <button type="button" role="radio" aria-checked="true"><mat-icon>image</mat-icon>Image</button>
            <button type="button" role="radio" aria-checked="false"><mat-icon>videocam</mat-icon>Video</button>
            <button type="button" role="radio" aria-checked="true">x1</button>
            <button type="button" role="radio" aria-checked="true"><mat-icon>crop_16_9</mat-icon>16:9</button>
            <button type="button" aria-label="Select model family">🍌 Nano Banana 3 arrow_drop_down</button>
          </div>
        `;
      });

      const wireUploadInput = (input: HTMLInputElement, pickerRoot: HTMLElement) => {
        input.addEventListener("change", () => {
          const file = input.files?.[0];
          if (!file) return;
          uploadCounter += 1;
          uploadedFiles.push({ name: file.name, type: file.type, size: file.size });

          if (options.rightsDialogOnUpload) {
            const modal = doc.createElement("div");
            modal.setAttribute("role", "dialog");
            modal.textContent = "Rights to use this image\nConfirm you have rights to upload this media";
            overlay?.appendChild(modal);
            return;
          }

          if (options.failedTileOnUpload) {
            globalThis.setTimeout(() => {
              const failedTile = doc.createElement("flow-tile-container");
              failedTile.innerHTML = `<mat-icon>warning</mat-icon> ${options.failedTileOnUpload}`;
              grid.insertBefore(failedTile, grid.firstChild);
            }, 200);
            return;
          }

          if (options.noImgPlaceholderUpload) {
            lastUploadedFilename = file.name;
            let uploading = true;
            const optBtn = doc.createElement("button");
            optBtn.type = "button";
            optBtn.setAttribute("role", "option");
            optBtn.className = "asset-item";
            optBtn.textContent = `Uploading ${file.name} Image`;
            optBtn.addEventListener("click", () => {
              if (uploading) {
                uploadingItemClicks += 1;
                return;
              }
              finishedPlaceholderClicks += 1;
              if (options.noImgPlaceholderUpload === "attach-on-click") {
                appendAttachedChip("https://flow.google.com/asb/uploaded-placeholder-dog");
              }
            });
            pickerRoot.insertBefore(optBtn, pickerRoot.firstChild);
            globalThis.setTimeout(() => {
              if (!optBtn.isConnected) return;
              uploading = false;
              optBtn.innerHTML = `<mat-icon>image</mat-icon> ${file.name} Image`;
            }, 1_200);
            return;
          }

          const finishUpload = () => {
            if (!pickerRoot.isConnected) return;
            if (options.deduplicatedUpload) {
              // Deduplicated upload reuses an existing thumbnail URL already present in the picker
              // while reflecting the uploaded filename in the picker option label.
              const existing = pickerRoot.querySelector('button[role="option"]');
              if (existing) {
                existing.appendChild(doc.createTextNode(` ${file.name}`));
              }
              return;
            }

            const optBtn = doc.createElement("button");
            optBtn.type = "button";
            optBtn.setAttribute("role", "option");
            optBtn.className = "asset-item";
            const img = doc.createElement("img");
            const freshSrc = `https://flow.google.com/upload/fresh-${uploadCounter}.png`;
            img.src = freshSrc;
            optBtn.appendChild(img);
            optBtn.appendChild(doc.createTextNode(` ${file.name} Image`));
            optBtn.addEventListener("click", () => {
              if (options.oneClickAssetAttach) {
                appendAttachedChip(freshSrc);
                return;
              }
              for (const other of pickerRoot.querySelectorAll('button[role="option"]')) {
                other.setAttribute("aria-selected", "false");
              }
              optBtn.setAttribute("aria-selected", "true");
              const addBtn = pickerRoot.querySelector(".add-to-prompt") as HTMLButtonElement | null;
              if (addBtn) addBtn.disabled = false;
            });
            pickerRoot.insertBefore(optBtn, pickerRoot.firstChild);
          };

          if (options.uploadDelayMs && options.uploadDelayMs > 0) {
            globalThis.setTimeout(finishUpload, options.uploadDelayMs);
          } else {
            finishUpload();
          }
        });
      };

      addIngredientsBtn.addEventListener("click", () => {
        if (!overlay) return;
        pickerOpenCount += 1;
        overlay.innerHTML = "";
        const pickerRoot = doc.createElement("div");
        if (options.pickerAsDialog) {
          pickerRoot.setAttribute("role", "dialog");
        }

        if (
          options.noImgPlaceholderUpload === "needs-reopen" &&
          pickerOpenCount >= 2 &&
          lastUploadedFilename
        ) {
          const reopenedOpt = doc.createElement("button");
          reopenedOpt.type = "button";
          reopenedOpt.setAttribute("role", "option");
          reopenedOpt.className = "asset-item";
          const img = doc.createElement("img");
          img.src = "https://flow.google.com/asb/reopened-dog-thumb";
          reopenedOpt.appendChild(img);
          reopenedOpt.appendChild(doc.createTextNode(` ${lastUploadedFilename} Image`));
          reopenedOpt.addEventListener("click", () => {
            appendAttachedChip("https://flow.google.com/asb/reopened-dog-thumb");
          });
          pickerRoot.appendChild(reopenedOpt);
        }

        if (options.refreshExistingNamedUrlMidUpload) {
          const namedStaleOpt = doc.createElement("button");
          namedStaleOpt.type = "button";
          namedStaleOpt.setAttribute("role", "option");
          namedStaleOpt.className = "asset-item";
          const staleImg = doc.createElement("img");
          staleImg.src = "https://flow.google.com/asb/ANqvLO_old_thumb";
          namedStaleOpt.appendChild(staleImg);
          namedStaleOpt.appendChild(doc.createTextNode(" probe-dog-old.jpg Image"));
          namedStaleOpt.addEventListener("click", () => {
            staleRefreshedClicks += 1;
            appendAttachedChip(staleImg.src);
          });
          pickerRoot.appendChild(namedStaleOpt);
          // Simulate Flow asynchronously swapping ANqvLO... -> AEOJRH... after picker opens.
          globalThis.setTimeout(() => {
            if (!namedStaleOpt.isConnected) return;
            staleImg.src = "https://flow.google.com/asb/AEOJRH_refreshed_thumb";
          }, 200);
        }

        const existingOpt = doc.createElement("button");
        existingOpt.type = "button";
        existingOpt.setAttribute("role", "option");
        existingOpt.className = options.preSelectedStaleBuzzer
          ? "asset-item asset-item-active"
          : "asset-item";
        if (options.preSelectedStaleBuzzer) {
          existingOpt.setAttribute("aria-selected", "true");
        }
        const existingImg = doc.createElement("img");
        existingImg.src = options.preSelectedStaleBuzzer
          ? "https://flow.google.com/upload/stale-buzzer.png"
          : "https://flow.google.com/upload/existing-prior.png";
        existingOpt.appendChild(existingImg);
        if (options.preSelectedStaleBuzzer) {
          existingOpt.appendChild(doc.createTextNode(" buzzer Image"));
        }
        existingOpt.addEventListener("click", () => {
          for (const other of pickerRoot.querySelectorAll('button[role="option"]')) {
            other.setAttribute("aria-selected", "false");
          }
          existingOpt.setAttribute("aria-selected", "true");
          const addBtn = pickerRoot.querySelector(".add-to-prompt") as HTMLButtonElement | null;
          if (addBtn) addBtn.disabled = false;
        });
        pickerRoot.appendChild(existingOpt);

        if (options.lazyExistingTile) {
          globalThis.setTimeout(() => {
            if (!pickerRoot.isConnected) return;
            const lazyOpt = doc.createElement("button");
            lazyOpt.type = "button";
            lazyOpt.setAttribute("role", "option");
            const lazyImg = doc.createElement("img");
            lazyImg.src = "https://flow.google.com/upload/existing-lazy.png";
            lazyOpt.appendChild(lazyImg);
            pickerRoot.appendChild(lazyOpt);
          }, 60);
        }

        let persistentInput: HTMLInputElement | null = null;
        if (options.preExistingHiddenFileInput) {
          persistentInput = doc.createElement("input");
          persistentInput.type = "file";
          persistentInput.style.display = "none";
          wireUploadInput(persistentInput, pickerRoot);
          if (options.appendInputToBody) {
            doc.body.appendChild(persistentInput);
          } else {
            pickerRoot.appendChild(persistentInput);
          }
        }

        const uploadBtn = doc.createElement("button");
        uploadBtn.type = "button";
        uploadBtn.textContent = "Upload media";
        uploadBtn.addEventListener("click", () => {
          if (options.preExistingHiddenFileInput || options.noFileInputOnUpload) {
            return;
          }
          const openInput = () => {
            const input = doc.createElement("input");
            input.type = "file";
            wireUploadInput(input, pickerRoot);
            if (options.appendInputToBody) {
              doc.body.appendChild(input);
            } else {
              pickerRoot.appendChild(input);
            }
            input.click();
          };
          if (options.asyncFileInput) {
            globalThis.setTimeout(openInput, 40);
          } else {
            openInput();
          }
        });
        pickerRoot.appendChild(uploadBtn);

        const addBtn = doc.createElement("button");
        addBtn.type = "button";
        addBtn.className = "add-to-prompt";
        addBtn.textContent = "Add to prompt";
        addBtn.disabled = !options.preSelectedStaleBuzzer;
        addBtn.addEventListener("click", () => {
          addToPromptClickCount += 1;
          const selectedImg = pickerRoot.querySelector('button[aria-selected="true"] img') as HTMLImageElement | null;
          appendAttachedChip(selectedImg?.src ?? "https://flow.google.com/upload/attached.png");
        });
        pickerRoot.appendChild(addBtn);

        overlay.appendChild(pickerRoot);
      });

      generateBtn.addEventListener("click", () => {
        generateClickCount += 1;
        submitSnapshot = {
          chipCount: pm.querySelectorAll('span[contenteditable="false"][data-media-id] img').length,
          text: (pm.textContent || "").trim()
        };
        grid.innerHTML = `
          <flow-tile-container>
            <flow-image-tile data-media-id="dom-gen-1">
              <img src="${IMAGE_BASE}=w1024" />
            </flow-image-tile>
          </flow-tile-container>
        `;
      });
    };

    const wireHomeDom = () => {
      const tabs = Array.from(doc.querySelectorAll('button[role="tab"]')) as HTMLButtonElement[];
      const quickFlowsTab = tabs[0]!;
      const projectsTab = tabs[1]!;
      const homeContent = doc.querySelector("#home-content")!;
      projectsTab.addEventListener("click", () => {
        projectsTabClicks += 1;
        quickFlowsTab.setAttribute("aria-selected", "false");
        projectsTab.setAttribute("aria-selected", "true");
        homeContent.innerHTML = `
          <flow-projects-grid>
            <a aria-label="Open project" href="https://flow.google.com/project/p-from-projects-tab">My Project</a>
            <button type="button" class="projects-grid-new-project-button"><mat-icon>add</mat-icon> New project</button>
          </flow-projects-grid>
        `;
      });
    };

    if (options.hydrateHomeAfterMs !== undefined) {
      globalThis.setTimeout(() => {
        doc.body.innerHTML = homeBodyHtml;
        wireHomeDom();
      }, options.hydrateHomeAfterMs);
    } else if (options.startOnHomeQuickFlows) {
      wireHomeDom();
    } else {
      wireProjectDom();
    }

    const tab = {
      isConnected: () => true,
      getUrl: async () => win.location.href,
      navigate: async (url: string) => {
        navigations.push(url);
        dom.reconfigure({ url });
        doc.body.innerHTML = projectBodyHtml;
        wireProjectDom();
      },
      evaluate: async <T>(expression: string): Promise<T> => {
        if (expression.includes("/*nt:flow:rect*/")) {
          clickOrder.push("rect");
        }
        if (expression.includes("/*nt:flow:close-overlays*/")) {
          closeOverlay();
          return true as T;
        }
        return (await win.eval(expression)) as T;
      },
      bringToFront: async () => {
        clickOrder.push("bringToFront");
        currentVisibility = "visible";
      },
      clickAt: async () => {
        clickOrder.push("clickAt");
        const droppedByInactive =
          Boolean(options.dropClickAtUntilBringToFront) && currentVisibility === "hidden";
        if (!options.dropClickAtEvents && !droppedByInactive) {
          generateBtn?.click();
        }
      },
      download: async () => JPEG,
      release: async () => undefined,
      close: async () => {
        dom.window.close();
      }
    } as unknown as ExtensionTab;

    setGoogleFlowTab(tab);
    return {
      uploadedFiles,
      navigations,
      attachedChipSrcs,
      getProjectsTabClicks: () => projectsTabClicks,
      getAllMediaClicks: () => allMediaClicks,
      getAddToPromptClickCount: () => addToPromptClickCount,
      getUploadingItemClicks: () => uploadingItemClicks,
      getFinishedPlaceholderClicks: () => finishedPlaceholderClicks,
      getStaleRefreshedClicks: () => staleRefreshedClicks,
      getGenerateClickCount: () => generateClickCount,
      getClickOrder: () => [...clickOrder],
      hasLeakedTrustedClick: () => win.__ntTrustedClick !== undefined,
      getPickerOpenCount: () => pickerOpenCount,
      getLoadingPageAnimationEndCount: () => loadingPageAnimationEndCount,
      getLoadingPageState: () => {
        const lp = doc.querySelector("flow-loading-page.loading-page-fade-out") as HTMLElement | null;
        const unrelated = doc.querySelector(".unrelated-overlay") as HTMLElement | null;
        return {
          present: Boolean(lp),
          pointerEvents: lp?.style.pointerEvents ?? null,
          unrelatedPointerEvents: unrelated?.style.pointerEvents ?? null
        };
      },
      getInPageSetTimeoutCalls: () => inPageSetTimeoutCalls,
      isClickHookRestored: () => win.HTMLInputElement.prototype.click === origInputClick,
      hasLeakedUploadState: () =>
        win.__ntUploadState !== undefined ||
        Object.keys(win.__ntStage ?? {}).length > 0,
      getSubmitSnapshot: () => submitSnapshot,
      cleanup: () => dom.window.close()
    };
  }

  it("preserves inline ProseMirror ingredient chips while replacing stale text and handles dialog picker + async file input", async () => {
    const rec = installJsdomFlowTab({
      pickerAsDialog: true,
      asyncFileInput: true,
      lazyExistingTile: true
    });
    const provider = new GoogleFlowProvider();

    const promise = provider.imageToImage([PNG], {
      model: imageModel("nano-banana-3"),
      prompt: "Paint the hero under northern lights",
      aspectRatio: "16:9"
    });
    await vi.runAllTimersAsync();
    const out = await promise;
    rec.cleanup();

    expect(out).toEqual(JPEG);
    expect(rec.uploadedFiles).toHaveLength(1);
    expect(rec.uploadedFiles[0].name).toMatch(/^reference-1-[a-z0-9]+\.png$/);
    expect(rec.getSubmitSnapshot()).toEqual({
      chipCount: 1,
      text: "Paint the hero under northern lights"
    });
  });

  it("attaches deduplicated re-uploads via pre-existing hidden file input without timing out", async () => {
    const rec = installJsdomFlowTab({
      pickerAsDialog: true,
      preExistingHiddenFileInput: true,
      deduplicatedUpload: true
    });
    const provider = new GoogleFlowProvider();

    const promise = provider.imageToImage([PNG], {
      model: imageModel("nano-banana-3"),
      prompt: "Reuse the uploaded reference",
      aspectRatio: "16:9"
    });
    await vi.runAllTimersAsync();
    const out = await promise;
    rec.cleanup();

    expect(out).toEqual(JPEG);
    expect(rec.uploadedFiles).toHaveLength(1);
    expect(rec.getSubmitSnapshot()).toEqual({
      chipCount: 1,
      text: "Reuse the uploaded reference"
    });
  });

  it("still aborts immediately when Flow renders a Rights to use this image dialog inside the open picker", async () => {
    const rec = installJsdomFlowTab({
      pickerAsDialog: true,
      rightsDialogOnUpload: true
    });
    const provider = new GoogleFlowProvider();

    const promise = provider.imageToImage([PNG], {
      model: imageModel("nano-banana-3"),
      prompt: "Change lighting",
      aspectRatio: "16:9"
    });
    const assertion = expect(promise).rejects.toThrow(/Rights to use this image/i);
    await vi.runAllTimersAsync();
    await assertion;
    rec.cleanup();
  });

  it("switches from Flow home Quick Flows tab to Projects tab and opens a project cleanly", async () => {
    const rec = installJsdomFlowTab({
      startOnHomeQuickFlows: true,
      allMediaPressed: "true"
    });
    const provider = new GoogleFlowProvider();

    const promise = provider.textToImage({
      model: imageModel("nano-banana-3"),
      prompt: "Red sailboat at dusk",
      aspectRatio: "16:9"
    });
    await vi.runAllTimersAsync();
    const out = await promise;
    rec.cleanup();

    expect(out).toEqual(JPEG);
    expect(rec.getProjectsTabClicks()).toBe(1);
    expect(rec.navigations).toEqual([
      "https://flow.google.com/project/p-from-projects-tab"
    ]);
    expect(rec.getAllMediaClicks()).toBe(0);
  });

  it("uploads via async document.body file input with zero in-page setTimeout and restores click hook cleanly", async () => {
    const rec = installJsdomFlowTab({
      asyncFileInput: true,
      appendInputToBody: true
    });
    const provider = new GoogleFlowProvider();

    const promise = provider.imageToImage([PNG], {
      model: imageModel("nano-banana-3"),
      prompt: "Match studio lighting",
      aspectRatio: "16:9"
    });
    await vi.runAllTimersAsync();
    const out = await promise;

    expect(out).toEqual(JPEG);
    expect(rec.getInPageSetTimeoutCalls()).toBe(0);
    expect(rec.uploadedFiles).toHaveLength(1);
    expect(rec.uploadedFiles[0].name).toMatch(/^reference-1-[a-z0-9]+\.png$/);
    expect(rec.isClickHookRestored()).toBe(true);
    expect(rec.hasLeakedUploadState()).toBe(false);
    rec.cleanup();
  });

  it("restores HTMLInputElement.prototype.click and clears staged state when Upload media fails to open a file input", async () => {
    const rec = installJsdomFlowTab({
      noFileInputOnUpload: true
    });
    const provider = new GoogleFlowProvider();

    const promise = provider.imageToImage([PNG], {
      model: imageModel("nano-banana-3"),
      prompt: "Should fail cleanly",
      aspectRatio: "16:9"
    });
    const assertion = expect(promise).rejects.toThrow(
      /Upload media did not open a file input/i
    );
    await vi.runAllTimersAsync();
    await assertion;

    expect(rec.getInPageSetTimeoutCalls()).toBe(0);
    expect(rec.isClickHookRestored()).toBe(true);
    expect(rec.hasLeakedUploadState()).toBe(false);
    rec.cleanup();
  });

  it("clicks All media inside flow-media-filter-bar only when aria-pressed is false", async () => {
    const recNotPressed = installJsdomFlowTab({ allMediaPressed: "false" });
    const provider = new GoogleFlowProvider();

    const first = provider.textToImage({
      model: imageModel("nano-banana-3"),
      prompt: "First pass",
      aspectRatio: "16:9"
    });
    await vi.runAllTimersAsync();
    await first;
    expect(recNotPressed.getAllMediaClicks()).toBe(1);
    recNotPressed.cleanup();

    const recPressed = installJsdomFlowTab({ allMediaPressed: "true" });
    const second = provider.textToImage({
      model: imageModel("nano-banana-3"),
      prompt: "Second pass",
      aspectRatio: "16:9"
    });
    await vi.runAllTimersAsync();
    await second;
    expect(recPressed.getAllMediaClicks()).toBe(0);
    recPressed.cleanup();
  });

  it("clears frozen flow-loading-page.loading-page-fade-out curtains before trustedClick without touching unrelated overlays", async () => {
    const provider = new GoogleFlowProvider();

    const recRemoved = installJsdomFlowTab({
      frozenLoadingPage: "remove-on-animationend"
    });
    const first = provider.textToImage({
      model: imageModel("nano-banana-3"),
      prompt: "Clear fading loading curtain",
      aspectRatio: "16:9"
    });
    await vi.runAllTimersAsync();
    await expect(first).resolves.toEqual(JPEG);
    expect(recRemoved.getLoadingPageAnimationEndCount()).toBeGreaterThanOrEqual(1);
    expect(recRemoved.getLoadingPageState()).toEqual({
      present: false,
      pointerEvents: null,
      unrelatedPointerEvents: ""
    });
    recRemoved.cleanup();

    const recSticky = installJsdomFlowTab({
      frozenLoadingPage: "sticky"
    });
    const second = provider.textToImage({
      model: imageModel("nano-banana-3"),
      prompt: "Disable pointer-events on sticky curtain",
      aspectRatio: "16:9"
    });
    await vi.runAllTimersAsync();
    await expect(second).resolves.toEqual(JPEG);
    expect(recSticky.getLoadingPageAnimationEndCount()).toBeGreaterThanOrEqual(1);
    expect(recSticky.getLoadingPageState()).toEqual({
      present: true,
      pointerEvents: "none",
      unrelatedPointerEvents: ""
    });
    recSticky.cleanup();
  });

  it("waits for a slow upload instead of attaching a pre-selected stale asset in both 1-click and 2-step picker flows", async () => {
    const provider = new GoogleFlowProvider();

    // 1-click live Flow behavior: clicking the fresh asset-item immediately attaches it without clicking Add to prompt.
    const recOneClick = installJsdomFlowTab({
      preSelectedStaleBuzzer: true,
      uploadDelayMs: 3_500,
      oneClickAssetAttach: true
    });
    const first = provider.imageToImage([PNG], {
      model: imageModel("nano-banana-3"),
      prompt: "Place the dog on a snowy peak",
      aspectRatio: "16:9"
    });
    await vi.runAllTimersAsync();
    await expect(first).resolves.toEqual(JPEG);
    expect(recOneClick.attachedChipSrcs).toEqual([
      "https://flow.google.com/upload/fresh-1.png"
    ]);
    expect(recOneClick.getAddToPromptClickCount()).toBe(0);
    recOneClick.cleanup();

    // 2-step detail-pane behavior: clicks only the fresh asset-item first, then clicks Add to prompt on the next tick.
    const recTwoStep = installJsdomFlowTab({
      preSelectedStaleBuzzer: true,
      uploadDelayMs: 3_500,
      oneClickAssetAttach: false
    });
    const second = provider.imageToImage([PNG], {
      model: imageModel("nano-banana-3"),
      prompt: "Place the dog on a sunlit beach",
      aspectRatio: "16:9"
    });
    await vi.runAllTimersAsync();
    await expect(second).resolves.toEqual(JPEG);
    expect(recTwoStep.attachedChipSrcs).toEqual([
      "https://flow.google.com/upload/fresh-1.png"
    ]);
    expect(recTwoStep.getAddToPromptClickCount()).toBe(1);
    recTwoStep.cleanup();
  });

  it("ignores Uploading items, clicks finished icon-only asset-item without <img>, and refreshes picker once if placeholder click does not attach", async () => {
    const provider = new GoogleFlowProvider();

    const recAttach = installJsdomFlowTab({
      noImgPlaceholderUpload: "attach-on-click"
    });
    const first = provider.imageToImage([PNG], {
      model: imageModel("nano-banana-3"),
      prompt: "Attach icon-only finished upload",
      aspectRatio: "16:9"
    });
    await vi.runAllTimersAsync();
    await expect(first).resolves.toEqual(JPEG);
    expect(recAttach.getUploadingItemClicks()).toBe(0);
    expect(recAttach.getFinishedPlaceholderClicks()).toBe(1);
    expect(recAttach.attachedChipSrcs).toEqual([
      "https://flow.google.com/asb/uploaded-placeholder-dog"
    ]);
    recAttach.cleanup();

    const recReopen = installJsdomFlowTab({
      noImgPlaceholderUpload: "needs-reopen"
    });
    const second = provider.imageToImage([PNG], {
      model: imageModel("nano-banana-3"),
      prompt: "Refresh picker once to mount live img",
      aspectRatio: "16:9"
    });
    await vi.runAllTimersAsync();
    await expect(second).resolves.toEqual(JPEG);
    expect(recReopen.getUploadingItemClicks()).toBe(0);
    expect(recReopen.getFinishedPlaceholderClicks()).toBe(1);
    expect(recReopen.getPickerOpenCount()).toBe(2);
    expect(recReopen.attachedChipSrcs).toEqual([
      "https://flow.google.com/asb/reopened-dog-thumb"
    ]);
    recReopen.cleanup();
  });

  it("fails fast during upload when a new failed grid tile appears instead of waiting 45s", async () => {
    const rec = installJsdomFlowTab({
      failedTileOnUpload: "Failed Flow is experiencing high demand. Please try again later."
    });
    const provider = new GoogleFlowProvider();
    const startedAt = Date.now();

    const promise = provider.imageToImage([PNG], {
      model: imageModel("nano-banana-3"),
      prompt: "Should abort immediately on high demand",
      aspectRatio: "16:9"
    });
    const assertion = expect(promise).rejects.toThrow(
      /Google Flow upload failed:.*Flow is experiencing high demand/i
    );
    await vi.runAllTimersAsync();
    await assertion;
    expect(Date.now() - startedAt).toBeLessThan(5_000);
    rec.cleanup();
  });

  it("ignores URL-swapped named picker items while uploading and attaches only the newly uploaded asset", async () => {
    const rec = installJsdomFlowTab({
      noImgPlaceholderUpload: "attach-on-click",
      refreshExistingNamedUrlMidUpload: true
    });
    const provider = new GoogleFlowProvider();

    const promise = provider.imageToImage([PNG], {
      model: imageModel("nano-banana-3"),
      prompt: "Ignore URL-refreshed stale asset mid-upload",
      aspectRatio: "16:9"
    });
    await vi.runAllTimersAsync();
    await expect(promise).resolves.toEqual(JPEG);
    expect(rec.getStaleRefreshedClicks()).toBe(0);
    expect(rec.getUploadingItemClicks()).toBe(0);
    expect(rec.getFinishedPlaceholderClicks()).toBe(1);
    expect(rec.attachedChipSrcs).toEqual([
      "https://flow.google.com/asb/uploaded-placeholder-dog"
    ]);
    rec.cleanup();
  });

  it("falls back to el.click() in trustedClick when Chrome drops clickAt on a hidden tab and never double-clicks when delivered", async () => {
    const provider = new GoogleFlowProvider();

    const recDropped = installJsdomFlowTab({ dropClickAtEvents: true });
    const first = provider.textToImage({
      model: imageModel("nano-banana-3"),
      prompt: "Background tab dropped clickAt",
      aspectRatio: "16:9"
    });
    await vi.runAllTimersAsync();
    await expect(first).resolves.toEqual(JPEG);
    expect(recDropped.getGenerateClickCount()).toBe(1);
    expect(recDropped.hasLeakedTrustedClick()).toBe(false);
    recDropped.cleanup();

    const recDelivered = installJsdomFlowTab({ dropClickAtEvents: false });
    const second = provider.textToImage({
      model: imageModel("nano-banana-3"),
      prompt: "Foreground tab delivered clickAt",
      aspectRatio: "16:9"
    });
    await vi.runAllTimersAsync();
    await expect(second).resolves.toEqual(JPEG);
    expect(recDelivered.getGenerateClickCount()).toBe(1);
    expect(recDelivered.hasLeakedTrustedClick()).toBe(false);
    recDelivered.cleanup();
  });

  it("skips bringToFront when a hidden occluded tab already accepts clickAt, and activates + retries clickAt only when clickAt is dropped", async () => {
    const provider = new GoogleFlowProvider();

    // Active tab in an unfocused/occluded Chrome window (visibilityState === "hidden", tab.active === true):
    // Attempt 1 delivers the trusted click directly without ever calling bringToFront().
    const recOccludedActive = installJsdomFlowTab({ visibilityState: "hidden" });
    const first = provider.textToImage({
      model: imageModel("nano-banana-3"),
      prompt: "Occluded active Flow tab submits without bringToFront",
      aspectRatio: "16:9"
    });
    await vi.runAllTimersAsync();
    await expect(first).resolves.toEqual(JPEG);
    expect(recOccludedActive.getClickOrder()).toEqual(["rect", "clickAt"]);
    expect(recOccludedActive.getGenerateClickCount()).toBe(1);
    recOccludedActive.cleanup();

    // Inactive background tab (tab.active === false): Attempt 1 clickAt is dropped,
    // so trustedClick activates the tab via bringToFront(), re-measures rect, and retries clickAt cleanly.
    const recInactive = installJsdomFlowTab({
      visibilityState: "hidden",
      dropClickAtUntilBringToFront: true
    });
    const second = provider.textToImage({
      model: imageModel("nano-banana-3"),
      prompt: "Inactive Flow tab activates via bringToFront and retries clickAt",
      aspectRatio: "16:9"
    });
    await vi.runAllTimersAsync();
    await expect(second).resolves.toEqual(JPEG);
    expect(recInactive.getClickOrder()).toEqual([
      "rect",
      "clickAt",
      "bringToFront",
      "rect",
      "clickAt"
    ]);
    expect(recInactive.getGenerateClickCount()).toBe(1);
    expect(recInactive.hasLeakedTrustedClick()).toBe(false);
    recInactive.cleanup();
  });

  it("waits for SSR Flow home tabs to hydrate before switching to Projects and opening a project", async () => {
    const rec = installJsdomFlowTab({
      hydrateHomeAfterMs: 300,
      allMediaPressed: "true"
    });
    const provider = new GoogleFlowProvider();

    const promise = provider.textToImage({
      model: imageModel("nano-banana-3"),
      prompt: "Hydrated concurrent background Flow tab",
      aspectRatio: "16:9"
    });
    await vi.runAllTimersAsync();
    await expect(promise).resolves.toEqual(JPEG);
    expect(rec.getProjectsTabClicks()).toBe(1);
    expect(rec.navigations).toEqual([
      "https://flow.google.com/project/p-from-projects-tab"
    ]);
    rec.cleanup();
  });

  it("serializes concurrent hidden-tab trustedClick calls via the submit-focus mutex without wedging on abort", async () => {
    const events: string[] = [];
    const makeHiddenClickCtx = (label: string, signal?: AbortSignal) => {
      const dom = new JSDOM(
        `<!doctype html><html><body><button class="generate-icon-button">Go</button></body></html>`,
        { url: `https://flow.google.com/project/p-${label}`, runScripts: "outside-only" }
      );
      const win = dom.window as unknown as Window & typeof globalThis;
      const doc = win.document;
      let vis: "visible" | "hidden" = "hidden";
      Object.defineProperty(doc, "visibilityState", {
        configurable: true,
        get: () => vis
      });
      Object.defineProperty(win.HTMLElement.prototype, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ x: 100, y: 100, width: 40, height: 40, top: 100, left: 100, right: 140, bottom: 140 })
      });
      const btn = doc.querySelector("button.generate-icon-button") as HTMLButtonElement;
      const tab: ExtensionTab = {
        evaluate: async (expr: string) => win.eval(expr),
        navigate: async () => undefined,
        download: async () => JPEG,
        bringToFront: async () => {
          events.push(`${label}:bringToFront`);
          vis = "visible";
        },
        clickAt: async () => {
          events.push(`${label}:clickAt`);
          if (vis === "visible") {
            btn.click();
          }
        }
      };
      return {
        ctx: {
          slot: {
            id: label === "A" ? 1 : label === "M" ? 2 : 3,
            tab,
            invalidate: () => undefined,
            yieldSubmitLock: async <T>(fn: () => Promise<T>) => fn()
          },
          signal
        },
        cleanup: () => dom.window.close()
      };
    };

    const a = makeHiddenClickCtx("A");
    const abortMid = new AbortController();
    const m = makeHiddenClickCtx("M", abortMid.signal);
    const b = makeHiddenClickCtx("B");

    const pA = trustedClick(a.ctx, "button.generate-icon-button", "submit A");
    const pM = trustedClick(m.ctx, "button.generate-icon-button", "submit M");
    const pB = trustedClick(b.ctx, "button.generate-icon-button", "submit B");

    // Abort middle waiter while A is inside its 150ms settle window; B must still wait for A.
    abortMid.abort(new Error("cancelled M"));
    const mRejected = expect(pM).rejects.toThrow("cancelled M");

    await vi.runAllTimersAsync();
    await Promise.all([pA, mRejected, pB]);

    expect(events).toEqual([
      "A:clickAt",
      "A:bringToFront",
      "A:clickAt",
      "B:clickAt",
      "B:bringToFront",
      "B:clickAt"
    ]);
    a.cleanup();
    m.cleanup();
    b.cleanup();
  });

  it("coalesces concurrent imageToImage calls sharing a batchScope into one FlowAgentClient batch with SHA-256 reference deduplication", async () => {
    const prepareSpy = vi
      .spyOn(FlowAgentClient.prototype, "prepareAndSubmitBatch")
      .mockImplementation(async (req: FlowBatchRequest): Promise<PreparedFlowBatch> => {
        req.onSubmitted?.();
        return {
          request: req,
          projectId: "proj-1",
          flowBuildLabel: "boq_test",
          uploadedReferences: (req.references ?? []).map((r, i) => ({
            key: r.key,
            label: r.label ?? r.key,
            mediaId: `00000000-0000-4000-8000-00000000000${i + 1}`,
            projectId: "proj-1",
            workflowId: `wf-${i + 1}`,
            fileName: `${r.key}.png`
          })),
          composed: {
            batchTag: "NTB_COALESCE",
            html: "<p></p>",
            plainText: "",
            itemMarkers: req.items.map((_, idx) => `[NTB_COALESCE#${idx + 1}/${req.items.length}]`),
            expectedMentions: []
          },
          startCursor: 0,
          settingsChange: { previousConfirm: "never", changedConfirm: false },
          submitted: true
        };
      });
    const observeSpy = vi
      .spyOn(FlowAgentClient.prototype, "observeAndDownloadBatch")
      .mockImplementation(async (prepared: PreparedFlowBatch) => ({
        batchTag: prepared.composed.batchTag,
        projectId: prepared.projectId,
        flowBuildLabel: prepared.flowBuildLabel,
        uploadedReferences: prepared.uploadedReferences,
        items: prepared.request.items.map((item, idx) => ({
          itemIndex: idx,
          itemId: item.id ?? `item-${idx + 1}`,
          requestedPrompt: item.prompt,
          expectedReferenceMediaIds: [],
          status: "succeeded",
          matchConfidence: "exact-marker",
          mediaId: `11111111-1111-4111-8111-11111111110${idx + 1}`,
          workflowId: `wf-out-${idx + 1}`,
          generatedPrompt: item.prompt,
          observedReferenceMediaIds: [],
          referenceMismatch: false,
          downloadUrl: `https://flow-content.google/image/out-${idx + 1}?Signature=ok`,
          errorMessage: null,
          bytes: new Uint8Array([...JPEG.slice(0, 6), idx + 1]),
          mimeType: "image/jpeg"
        })),
        unexpectedMediaIds: [],
        warnings: []
      }));

    const agentTab: ExtensionTab = {
      async navigate() {},
      async download() { return JPEG; },
      async evaluate(expr) {
        if (expr.includes("nt:flow:status")) {
          return { href: "https://flow.google.com/project/proj-1", pathname: "/project/proj-1", signedIn: true, firstProjectHref: null, projectHrefs: [], hasNewProjectButton: false };
        }
        if (expr.includes("nt:flow:agent-ready") || expr.includes(FLOW_AGENT_CONTRACT.composerRoot)) {
          return true;
        }
        if (expr.includes("nt:flow:check-block")) {
          return { captcha: false, dialog: null, snackbar: null };
        }
        return true;
      }
    };

    try {
      setGoogleFlowTab(agentTab);
      setGoogleFlowBatchCoalesceMs(50);

      const sharedRef = new Uint8Array(PNG);
      const uniqueRef = new Uint8Array([...PNG, 0x42]);
      const provider = new GoogleFlowProvider();

      const p1 = provider.imageToImage([sharedRef], {
        model: imageModel("nano-banana-3"),
        prompt: "Shot 1 hero",
        aspectRatio: "16:9",
        batchScope: "board-1:batch-1"
      });
      const p2 = provider.imageToImage([sharedRef, uniqueRef], {
        model: imageModel("nano-banana-3"),
        prompt: "Shot 2 hero + castle",
        aspectRatio: "16:9",
        batchScope: "board-1:batch-1"
      });
      const p3 = provider.textToImage({
        model: imageModel("nano-banana-3"),
        prompt: "Shot 3 establishing",
        aspectRatio: "16:9",
        batchScope: "board-1:batch-1"
      });

      await vi.advanceTimersByTimeAsync(100);
      const [b1, b2, b3] = await Promise.all([p1, p2, p3]);

      expect(prepareSpy).toHaveBeenCalledTimes(1);
      expect(observeSpy).toHaveBeenCalledTimes(1);
      const batchArg = prepareSpy.mock.calls[0]![0];
      expect(batchArg.allowResetComposer).toBe(false);
      expect(batchArg.settings?.allowDisableConfirmation).toBeUndefined();
      expect(batchArg.items).toHaveLength(3);
      expect(batchArg.references).toHaveLength(2);
      expect(batchArg.items[0]!.referenceKeys).toEqual(["ref-1"]);
      expect(batchArg.items[1]!.referenceKeys).toEqual(["ref-1", "ref-2"]);
      expect(batchArg.items[2]!.referenceKeys).toEqual([]);
      expect(b1[6]).toBe(1);
      expect(b2[6]).toBe(2);
      expect(b3[6]).toBe(3);
    } finally {
      prepareSpy.mockRestore();
      observeSpy.mockRestore();
      setGoogleFlowBatchCoalesceMs(null);
      setGoogleFlowTab(null);
    }
  });
});

describe("GoogleFlowProvider security, isolation, abort, and validation regressions (F1, F2, F4, F5, F8, F9, F14)", () => {
  function makeAgentTab(opts?: {
    projectPath?: string;
    captchaAtPrep?: boolean;
    dialogAtPrep?: string | null;
    signedIn?: boolean;
    projectHrefs?: string[];
    hasNewProjectButton?: boolean;
    navigateDelayMs?: number;
    navigateRedirectPath?: string | null;
  }): ExtensionTab & { directEvaluateCount: () => number; navigations: string[] } {
    let pathname = opts?.projectPath ?? "/project/proj-agent-1";
    let directCalls = 0;
    const navigations: string[] = [];

    return {
      navigations,
      directEvaluateCount: () => directCalls,
      async navigate(url: string) {
        navigations.push(url);
        if (opts?.navigateDelayMs) {
          await new Promise((r) => setTimeout(r, opts.navigateDelayMs));
        }
        pathname = opts?.navigateRedirectPath ?? new URL(url).pathname;
      },
      async download() {
        return JPEG;
      },
      async evaluate(expr: string) {
        if (expr.includes("nt:flow:disable-agent") || expr.includes("nt:flow:direct-mode") || expr.includes("nt:flow:type")) {
          directCalls += 1;
        }
        if (expr.includes("nt:flow:status")) {
          return {
            href: `https://flow.google.com${pathname}`,
            pathname,
            signedIn: opts?.signedIn ?? true,
            firstProjectHref: opts?.projectHrefs?.[0] ?? null,
            projectHrefs: opts?.projectHrefs ?? [],
            hasNewProjectButton: opts?.hasNewProjectButton ?? false
          };
        }
        if (expr.includes("nt:flow:agent-ready")) {
          return true;
        }
        if (expr.includes("nt:flow:check-block")) {
          return {
            captcha: Boolean(opts?.captchaAtPrep),
            dialog: opts?.dialogAtPrep ?? null,
            snackbar: null
          };
        }
        if (expr.includes("nt:flow:home-ready")) {
          return false;
        }
        if (expr.includes("nt:flow-agent:probe")) {
          return {
            href: `https://flow.google.com${pathname}`,
            hostname: "flow.google.com",
            pathname,
            signedIn: opts?.signedIn ?? true,
            flowBuildLabel: "b1",
            captchaVisible: Boolean(opts?.captchaAtPrep),
            blockingDialog: opts?.dialogAtPrep ?? null,
            snackbar: null,
            selectors: {
              composerRoot: true,
              editor: true,
              addButton: true,
              settingsButton: true,
              submitOrStopButton: true
            },
            editorPlaceholder: "Describe",
            legacyAgentSwitchPresent: false,
            isStreaming: false,
            composerText: "",
            ingredientCount: 0,
            unexpectedCards: []
          };
        }
        return true;
      }
    };
  }

  function makePreparedStub(req: FlowBatchRequest, projectId = "proj-agent-1"): PreparedFlowBatch {
    return {
      request: req,
      projectId,
      flowBuildLabel: "boq_test",
      uploadedReferences: [],
      composed: {
        batchTag: "NTB_TEST",
        html: "<p></p>",
        plainText: "",
        itemMarkers: req.items.map((_, idx) => `[NTB_TEST#${idx + 1}/${req.items.length}]`),
        expectedMentions: []
      },
      startCursor: 0,
      settingsChange: { previousConfirm: "never", changedConfirm: false },
      submitted: true
    };
  }

  // F1: challenge/auth/card at prep, upload, submit, and observe -> 0 direct calls
  it("never falls back to direct generation on CAPTCHA, dialog, sign-in loss, or stall card at any phase (F1)", async () => {
    const provider = new GoogleFlowProvider();
    const directSpy = vi.spyOn(
      provider as unknown as { runDirectImageGeneration: (...args: unknown[]) => Promise<Uint8Array> },
      "runDirectImageGeneration"
    );

    try {
      // 1. Challenge during project prep (assertNoBlockingChallenge throws typed WebProviderContractError)
      const prepCaptchaTab = makeAgentTab({ captchaAtPrep: true });
      setGoogleFlowTab(prepCaptchaTab);
      try {
        await provider.generateImageBatch([{ prompt: "Shot 1" }], { modelId: "nano-banana-3", fallbackToDirect: true });
        expect.unreachable("expected CHALLENGE_DETECTED");
      } catch (err) {
        expect(err).toBeInstanceOf(WebProviderContractError);
        expect((err as WebProviderContractError).code).toBe("CHALLENGE_DETECTED");
      }
      expect(directSpy).not.toHaveBeenCalled();

      // 2. Blocking confirmation dialog during project prep
      const prepDialogTab = makeAgentTab({ dialogAtPrep: "Confirm terms of service" });
      setGoogleFlowTab(prepDialogTab);
      try {
        await provider.generateImageBatch([{ prompt: "Shot 1" }], { modelId: "nano-banana-3", fallbackToDirect: true });
        expect.unreachable("expected CHALLENGE_DETECTED");
      } catch (err) {
        expect(err).toBeInstanceOf(WebProviderContractError);
        expect((err as WebProviderContractError).code).toBe("CHALLENGE_DETECTED");
      }
      expect(directSpy).not.toHaveBeenCalled();

      // 3. Not signed in during project prep
      const signedOutTab = makeAgentTab({ signedIn: false });
      setGoogleFlowTab(signedOutTab);
      try {
        await provider.generateImageBatch([{ prompt: "Shot 1" }], { modelId: "nano-banana-3", fallbackToDirect: true });
        expect.unreachable("expected NOT_SIGNED_IN");
      } catch (err) {
        expect(err).toBeInstanceOf(WebProviderContractError);
        expect((err as WebProviderContractError).code).toBe("NOT_SIGNED_IN");
      }
      expect(directSpy).not.toHaveBeenCalled();

      // 4. Challenge during upload, submit, observe, and stall card during observe -> 0 direct calls
      const healthyTab = makeAgentTab();
      setGoogleFlowTab(healthyTab);
      for (const err of [
        new FlowAgentError("FLOW_CHALLENGE_DETECTED", "upload", "CAPTCHA during upload"),
        new FlowAgentError("FLOW_CHALLENGE_DETECTED", "submit", "CAPTCHA during submit", { submitted: true }),
        new FlowAgentError("FLOW_CHALLENGE_DETECTED", "observe", "CAPTCHA during observe", { submitted: true }),
        new FlowAgentError("FLOW_AGENT_STALLED_ON_CARD", "observe", "Permission card", { submitted: true })
      ]) {
        const prepSpy = vi
          .spyOn(FlowAgentClient.prototype, "prepareAndSubmitBatch")
          .mockImplementation(async (req) => {
            if (err.phase === "upload") throw err;
            req.onSubmitted?.();
            if (err.phase === "submit") throw err;
            return makePreparedStub(req);
          });
        const obsSpy = vi
          .spyOn(FlowAgentClient.prototype, "observeAndDownloadBatch")
          .mockImplementation(async () => {
            throw err;
          });
        try {
          await expect(
            provider.generateImageBatch([{ prompt: "Shot 1" }], { modelId: "nano-banana-3", fallbackToDirect: true })
          ).rejects.toBe(err);
          expect(directSpy).not.toHaveBeenCalled();
        } finally {
          prepSpy.mockRestore();
          obsSpy.mockRestore();
        }
      }

      // 5. Safe pre-submission FLOW_DOM_CHANGED(probe) DOES fall back to direct generation!
      directSpy.mockResolvedValueOnce(JPEG);
      const domDriftSpy = vi
        .spyOn(FlowAgentClient.prototype, "prepareAndSubmitBatch")
        .mockRejectedValueOnce(new FlowAgentError("FLOW_DOM_CHANGED", "probe", "Missing agent composer"));
      try {
        const outcomes = await provider.generateImageBatch([{ prompt: "Shot 1" }], {
          modelId: "nano-banana-3",
          fallbackToDirect: true
        });
        expect(directSpy).toHaveBeenCalledTimes(1);
        expect(outcomes[0]).toMatchObject({ ok: true, via: "direct-fallback", bytes: JPEG });
      } finally {
        domDriftSpy.mockRestore();
      }
    } finally {
      directSpy.mockRestore();
    }
  });

  // F2 & F4: 24 items generated, item 24 download fails -> 23 survive, 0 direct fallback; referenceMismatch/unmatched rejected post-submit without regeneration
  it("preserves 23 succeeded items on final download failure and rejects referenceMismatch/unmatched without post-submit regeneration (F2, F4)", async () => {
    const tab = makeAgentTab();
    setGoogleFlowTab(tab);
    const provider = new GoogleFlowProvider();
    const directSpy = vi.spyOn(
      provider as unknown as { runDirectImageGeneration: (...args: unknown[]) => Promise<Uint8Array> },
      "runDirectImageGeneration"
    );

    const prepSpy = vi
      .spyOn(FlowAgentClient.prototype, "prepareAndSubmitBatch")
      .mockImplementation(async (req) => {
        req.onSubmitted?.();
        return makePreparedStub(req);
      });
    const obsSpy = vi
      .spyOn(FlowAgentClient.prototype, "observeAndDownloadBatch")
      .mockImplementationOnce(async (prepared) => ({
        batchTag: prepared.composed.batchTag,
        projectId: prepared.projectId,
        flowBuildLabel: prepared.flowBuildLabel,
        uploadedReferences: [],
        items: prepared.request.items.map((item, idx) => ({
          itemIndex: idx,
          itemId: item.id ?? `item-${idx + 1}`,
          requestedPrompt: item.prompt,
          expectedReferenceMediaIds: [],
          status: idx === 23 ? "failed" : "succeeded",
          matchConfidence: "exact-marker",
          mediaId: `media-${idx + 1}`,
          workflowId: `wf-${idx + 1}`,
          generatedPrompt: item.prompt,
          observedReferenceMediaIds: [],
          referenceMismatch: false,
          downloadUrl: `https://lh3.googleusercontent.com/asb/IMG_${idx + 1}=s0`,
          errorMessage: idx === 23 ? "Download failed for generated media media-24" : null,
          bytes: idx === 23 ? undefined : PNG,
          mimeType: idx === 23 ? undefined : "image/png"
        })),
        unexpectedMediaIds: [],
        warnings: ["Item 24 download failed"]
      }))
      .mockImplementationOnce(async (prepared) => ({
        batchTag: prepared.composed.batchTag,
        projectId: prepared.projectId,
        flowBuildLabel: prepared.flowBuildLabel,
        uploadedReferences: [],
        items: [
          {
            itemIndex: 0,
            itemId: "item-1",
            requestedPrompt: "Shot 1",
            expectedReferenceMediaIds: ["ref-1"],
            status: "succeeded",
            matchConfidence: "exact-marker",
            mediaId: "media-mismatch",
            workflowId: "wf-1",
            generatedPrompt: "Shot 1",
            observedReferenceMediaIds: ["ref-1", "ref-extra"],
            referenceMismatch: true,
            downloadUrl: "https://lh3.googleusercontent.com/asb/M1=s0",
            errorMessage: null,
            bytes: PNG,
            mimeType: "image/png"
          },
          {
            itemIndex: 1,
            itemId: "item-2",
            requestedPrompt: "Shot 2",
            expectedReferenceMediaIds: [],
            status: "succeeded",
            matchConfidence: "unmatched",
            mediaId: "media-unmatched",
            workflowId: "wf-2",
            generatedPrompt: "Shot 2",
            observedReferenceMediaIds: [],
            referenceMismatch: false,
            downloadUrl: "https://lh3.googleusercontent.com/asb/M2=s0",
            errorMessage: null,
            bytes: PNG,
            mimeType: "image/png"
          }
        ],
        unexpectedMediaIds: [],
        warnings: []
      }));

    try {
      const items24 = Array.from({ length: 24 }, (_, i) => ({ id: `shot-${i + 1}`, prompt: `Shot ${i + 1}` }));
      const outcomes24 = await provider.generateImageBatch(items24, {
        modelId: "nano-banana-3",
        fallbackToDirect: true
      });
      expect(outcomes24.slice(0, 23).every((o) => o.ok && o.bytes === PNG && o.via === "agent-batch")).toBe(true);
      expect(outcomes24[23]).toMatchObject({
        ok: false,
        mediaId: "media-24",
        via: "agent-batch"
      });
      expect(directSpy).not.toHaveBeenCalled();

      // F4: referenceMismatch and unmatched are NOT accepted as ok:true and do NOT trigger direct fallback
      const outcomesF4 = await provider.generateImageBatch(
        [{ prompt: "Shot 1" }, { prompt: "Shot 2" }],
        { modelId: "nano-banana-3", fallbackToDirect: true }
      );
      expect(outcomesF4[0]).toMatchObject({ ok: false, mediaId: "media-mismatch", via: "agent-batch" });
      expect(outcomesF4[1]).toMatchObject({ ok: false, mediaId: "media-unmatched", via: "agent-batch" });
      expect(directSpy).not.toHaveBeenCalled();
    } finally {
      prepSpy.mockRestore();
      obsSpy.mockRestore();
      directSpy.mockRestore();
    }
  });

  // F5: concurrent identical requests from 2 different batchScopes -> separate submissions; unscoped -> direct
  it("isolates coalesced Agent batches by batchScope and keeps unscoped calls independent on direct path (F5)", async () => {
    const tab = makeAgentTab();
    setGoogleFlowTab(tab);
    setGoogleFlowBatchCoalesceMs(50);

    const provider = new GoogleFlowProvider();
    const submittedBatches: FlowBatchRequest[] = [];
    const prepSpy = vi
      .spyOn(FlowAgentClient.prototype, "prepareAndSubmitBatch")
      .mockImplementation(async (req) => {
        submittedBatches.push(req);
        req.onSubmitted?.();
        return makePreparedStub(req);
      });
    const obsSpy = vi
      .spyOn(FlowAgentClient.prototype, "observeAndDownloadBatch")
      .mockImplementation(async (prepared) => ({
        batchTag: prepared.composed.batchTag,
        projectId: prepared.projectId,
        flowBuildLabel: prepared.flowBuildLabel,
        uploadedReferences: [],
        items: prepared.request.items.map((item, idx) => ({
          itemIndex: idx,
          itemId: item.id ?? `item-${idx + 1}`,
          requestedPrompt: item.prompt,
          expectedReferenceMediaIds: [],
          status: "succeeded",
          matchConfidence: "exact-marker",
          mediaId: `m-${idx + 1}`,
          workflowId: `w-${idx + 1}`,
          generatedPrompt: item.prompt,
          observedReferenceMediaIds: [],
          referenceMismatch: false,
          downloadUrl: "https://lh3.googleusercontent.com/asb/OK=s0",
          errorMessage: null,
          bytes: makePromptImageBytes(item.prompt),
          mimeType: "image/jpeg"
        })),
        unexpectedMediaIds: [],
        warnings: []
      }));
    const directSpy = vi
      .spyOn(
        provider as unknown as { runDirectImageGeneration: (...args: unknown[]) => Promise<Uint8Array> },
        "runDirectImageGeneration"
      )
      .mockImplementation(async (_model, prompt) => makePromptImageBytes(String(prompt)));

    try {
      const refA = new Uint8Array([...PNG, 0xaa]);
      const refB = new Uint8Array([...PNG, 0xbb]);

      // Two boards with identical model/aspect/resolution but different batchScope:
      const a1 = provider.imageToImage([refA], { model: imageModel("nano-banana-3"), prompt: "Board A shot 1", aspectRatio: "16:9", batchScope: "board-A:batch-1" });
      const a2 = provider.textToImage({ model: imageModel("nano-banana-3"), prompt: "Board A shot 2", aspectRatio: "16:9", batchScope: "board-A:batch-1" });
      const b1 = provider.imageToImage([refB], { model: imageModel("nano-banana-3"), prompt: "Board B shot 1", aspectRatio: "16:9", batchScope: "board-B:batch-1" });
      const b2 = provider.textToImage({ model: imageModel("nano-banana-3"), prompt: "Board B shot 2", aspectRatio: "16:9", batchScope: "board-B:batch-1" });

      // Two unscoped concurrent requests (no batchScope) -> MUST run direct, never share an Agent batch!
      const u1 = provider.textToImage({ model: imageModel("nano-banana-3"), prompt: "Unscoped 1", aspectRatio: "16:9" });
      const u2 = provider.textToImage({ model: imageModel("nano-banana-3"), prompt: "Unscoped 2", aspectRatio: "16:9" });

      await vi.advanceTimersByTimeAsync(100);
      await Promise.all([a1, a2, b1, b2, u1, u2]);

      expect(submittedBatches).toHaveLength(2);
      expect(submittedBatches[0]!.items.map((i) => i.prompt)).toEqual(["Board A shot 1", "Board A shot 2"]);
      expect(submittedBatches[0]!.references).toHaveLength(1);
      expect(submittedBatches[0]!.references![0]!.bytes).toEqual(refA);
      expect(submittedBatches[1]!.items.map((i) => i.prompt)).toEqual(["Board B shot 1", "Board B shot 2"]);
      expect(submittedBatches[1]!.references).toHaveLength(1);
      expect(submittedBatches[1]!.references![0]!.bytes).toEqual(refB);
      expect(directSpy).toHaveBeenCalledTimes(2);
    } finally {
      prepSpy.mockRestore();
      obsSpy.mockRestore();
      directSpy.mockRestore();
      setGoogleFlowBatchCoalesceMs(null);
    }
  });

  // F8: cancel 1 item after dispatch while sibling completes -> immediate rejection, sibling continues, no direct retry of cancelled item, and batch abort rethrown in fallback
  it("immediately rejects a cancelled coalesced item while keeping sibling alive and skipping direct retry of cancelled items (F8)", async () => {
    const tab = makeAgentTab();
    setGoogleFlowTab(tab);
    setGoogleFlowBatchCoalesceMs(50);

    const provider = new GoogleFlowProvider();
    let releaseObserve!: () => void;
    let observeSignalAborted = false;

    const prepSpy = vi
      .spyOn(FlowAgentClient.prototype, "prepareAndSubmitBatch")
      .mockImplementation(async (req) => {
        req.onSubmitted?.();
        return makePreparedStub(req);
      });
    const obsSpy = vi
      .spyOn(FlowAgentClient.prototype, "observeAndDownloadBatch")
      .mockImplementation(async (prepared, signal) => {
        await new Promise<void>((resolve) => {
          releaseObserve = resolve;
        });
        observeSignalAborted = Boolean(signal?.aborted);
        return {
          batchTag: prepared.composed.batchTag,
          projectId: prepared.projectId,
          flowBuildLabel: prepared.flowBuildLabel,
          uploadedReferences: [],
          items: prepared.request.items.map((item, idx) => ({
            itemIndex: idx,
            itemId: item.id ?? `item-${idx + 1}`,
            requestedPrompt: item.prompt,
            expectedReferenceMediaIds: [],
            status: "succeeded",
            matchConfidence: "exact-marker",
            mediaId: `m-${idx + 1}`,
            workflowId: `w-${idx + 1}`,
            generatedPrompt: item.prompt,
            observedReferenceMediaIds: [],
            referenceMismatch: false,
            downloadUrl: "https://lh3.googleusercontent.com/asb/OK=s0",
            errorMessage: null,
            bytes: makePromptImageBytes(item.prompt),
            mimeType: "image/jpeg"
          })),
          unexpectedMediaIds: [],
          warnings: []
        };
      });
    const directSpy = vi
      .spyOn(
        provider as unknown as { runDirectImageGeneration: (...args: unknown[]) => Promise<Uint8Array> },
        "runDirectImageGeneration"
      )
      .mockImplementation(async (_model, prompt, _images, opts: unknown) => {
        const sig = (opts as { signal?: AbortSignal } | undefined)?.signal;
        sig?.throwIfAborted();
        return makePromptImageBytes(String(prompt));
      });

    try {
      const c1 = new AbortController();
      const c2 = new AbortController();
      const p1 = provider.textToImage({
        model: imageModel("nano-banana-3"),
        prompt: "Cancelled after dispatch",
        aspectRatio: "16:9",
        batchScope: "board-f8:b1",
        signal: c1.signal
      });
      const p2 = provider.textToImage({
        model: imageModel("nano-banana-3"),
        prompt: "Sibling keeps going",
        aspectRatio: "16:9",
        batchScope: "board-f8:b1",
        signal: c2.signal
      });

      // Flush bucket so batch is dispatched and waiting in observeAndDownloadBatch.
      await vi.advanceTimersByTimeAsync(60);
      expect(prepSpy).toHaveBeenCalledTimes(1);

      // Abort item 1 while observe is still blocked: p1 must reject IMMEDIATELY before releaseObserve()!
      let p1RejectedBeforeObserveFinished = false;
      const p1Handled = p1.catch((err: unknown) => {
        p1RejectedBeforeObserveFinished = true;
        return err;
      });
      c1.abort(new Error("user cancelled shot 1"));
      const p1Err = await p1Handled;
      expect(p1RejectedBeforeObserveFinished).toBe(true);
      expect((p1Err as Error).message).toBe("user cancelled shot 1");

      // Now finish observation: shared batch was NOT aborted and sibling p2 resolves cleanly.
      releaseObserve();
      const b2 = await p2;
      expect(observeSignalAborted).toBe(false);
      expect(promptTagOf(b2)).toBe("FLOW:Sibling keeps going");
      expect(directSpy).not.toHaveBeenCalled();

      // Verify cancelled item is NOT retried via direct fallback on pre-submit FLOW_DOM_CHANGED,
      // and batch AbortSignal abort during fallback rethrows AbortError.
      const preItemAbort = new AbortController();
      prepSpy.mockImplementationOnce(async () => {
        preItemAbort.abort(new Error("item-1 aborted before fallback"));
        throw new FlowAgentError("FLOW_DOM_CHANGED", "probe", "Missing composer");
      });
      const fallbackOutcomes = await provider.generateImageBatch(
        [
          { id: "i1", prompt: "Cancelled item", signal: preItemAbort.signal },
          { id: "i2", prompt: "Active item" }
        ],
        { modelId: "nano-banana-3", fallbackToDirect: true }
      );
      expect(directSpy).toHaveBeenCalledTimes(1);
      expect(directSpy.mock.calls[0]![1]).toBe("Active item");
      expect(fallbackOutcomes[0]!.ok).toBe(false);
      expect(fallbackOutcomes[1]!.ok).toBe(true);

      // Batch abort during direct fallback must reject with AbortError (not return ok:false).
      const batchAbort = new AbortController();
      prepSpy.mockRejectedValueOnce(new FlowAgentError("FLOW_DOM_CHANGED", "probe", "Missing composer"));
      directSpy.mockImplementationOnce(async () => {
        const abortErr = new Error("Batch aborted");
        abortErr.name = "AbortError";
        batchAbort.abort(abortErr);
        throw abortErr;
      });
      await expect(
        provider.generateImageBatch([{ prompt: "Shot" }], {
          modelId: "nano-banana-3",
          signal: batchAbort.signal,
          fallbackToDirect: true
        })
      ).rejects.toMatchObject({ name: "AbortError" });
    } finally {
      prepSpy.mockRestore();
      obsSpy.mockRestore();
      directSpy.mockRestore();
      setGoogleFlowBatchCoalesceMs(null);
    }
  });

  // F9: 2 slots competing for same project + overlapping Agent submit serialization vs parallel observe
  it("isolates competing Agent slots onto exclusive projects and serializes submit while observing in parallel (F9)", async () => {
    let activeSubmits = 0;
    let peakSubmits = 0;
    let activeObserves = 0;
    let peakObserves = 0;
    const createdTabs: Array<ReturnType<typeof makeAgentTab>> = [];

    setGoogleFlowTabFactory((slotIndex) => {
      const t = makeAgentTab({
        projectPath: "/project/proj-shared",
        projectHrefs: [
          "https://flow.google.com/project/proj-shared",
          "https://flow.google.com/project/proj-second"
        ],
        hasNewProjectButton: false,
        navigateDelayMs: slotIndex === 1 ? 50 : 0
      });
      createdTabs.push(t);
      return t;
    });

    const prepSpy = vi
      .spyOn(FlowAgentClient.prototype, "prepareAndSubmitBatch")
      .mockImplementation(async (req) => {
        activeSubmits += 1;
        peakSubmits = Math.max(peakSubmits, activeSubmits);
        await new Promise((r) => setTimeout(r, 40));
        req.onSubmitted?.();
        activeSubmits -= 1;
        return makePreparedStub(req, `proj-${createdTabs.length}`);
      });
    const obsSpy = vi
      .spyOn(FlowAgentClient.prototype, "observeAndDownloadBatch")
      .mockImplementation(async (prepared) => {
        activeObserves += 1;
        peakObserves = Math.max(peakObserves, activeObserves);
        await new Promise((r) => setTimeout(r, 120));
        activeObserves -= 1;
        return {
          batchTag: prepared.composed.batchTag,
          projectId: prepared.projectId,
          flowBuildLabel: prepared.flowBuildLabel,
          uploadedReferences: [],
          items: prepared.request.items.map((item, idx) => ({
            itemIndex: idx,
            itemId: item.id ?? `item-${idx + 1}`,
            requestedPrompt: item.prompt,
            expectedReferenceMediaIds: [],
            status: "succeeded",
            matchConfidence: "exact-marker",
            mediaId: `m-${idx + 1}`,
            workflowId: `w-${idx + 1}`,
            generatedPrompt: item.prompt,
            observedReferenceMediaIds: [],
            referenceMismatch: false,
            downloadUrl: "https://lh3.googleusercontent.com/asb/OK=s0",
            errorMessage: null,
            bytes: PNG,
            mimeType: "image/png"
          })),
          unexpectedMediaIds: [],
          warnings: []
        };
      });

    try {
      const provider = new GoogleFlowProvider();
      const b1 = provider.generateImageBatch([{ prompt: "Batch 1" }], { modelId: "nano-banana-3", fallbackToDirect: false });
      const b2 = provider.generateImageBatch([{ prompt: "Batch 2" }], { modelId: "nano-banana-3", fallbackToDirect: false });

      await vi.runAllTimersAsync();
      const [r1, r2] = await Promise.all([b1, b2]);
      expect(r1[0]!.ok).toBe(true);
      expect(r2[0]!.ok).toBe(true);
      expect(peakSubmits).toBe(1);
      expect(peakObserves).toBe(2);
      expect(createdTabs).toHaveLength(2);
      expect(createdTabs[0]!.navigations).toEqual([]);
      expect(createdTabs[1]!.navigations).toEqual(["https://flow.google.com/project/proj-second"]);

      // When 2 slots compete and NO second project exists, slot 2 MUST fail instead of sharing proj-only!
      setGoogleFlowTabFactory(() =>
        makeAgentTab({
          projectPath: "/project/proj-only",
          projectHrefs: ["https://flow.google.com/project/proj-only"],
          hasNewProjectButton: false
        })
      );
      const pA = provider.generateImageBatch([{ prompt: "First slot" }], { modelId: "nano-banana-3", fallbackToDirect: false });
      const pB = provider.generateImageBatch([{ prompt: "Second slot" }], { modelId: "nano-banana-3", fallbackToDirect: false });
      const settled = Promise.allSettled([pA, pB]);
      await vi.runAllTimersAsync();
      const [sA, sB] = await settled;
      expect(sA.status).toBe("fulfilled");
      expect(sB.status).toBe("rejected");
      expect((sB as PromiseRejectedResult).reason.message).toMatch(/isolated Google Flow project/i);
    } finally {
      prepSpy.mockRestore();
      obsSpy.mockRestore();
    }
  });

  // F14: direct image & video downloads unconditionally reject short text, JSON, HTML with leading newlines
  it("unconditionally validates downloaded image and video bytes on the direct path (F14)", async () => {
    const provider = new GoogleFlowProvider();
    const badPayloads = [
      new TextEncoder().encode("error"),
      new TextEncoder().encode('{"error":"not found"}'),
      new TextEncoder().encode("\n\n  <!DOCTYPE html><html><body>Access denied</body></html>")
    ];

    for (const payload of badPayloads) {
      installFakeFlowTab({ resultKind: "image", downloadBytes: payload });
      const p = provider.textToImage({ model: imageModel("nano-banana-3"), prompt: "test" });
      const assertion = expect(p).rejects.toBeInstanceOf(WebProviderContractError);
      await vi.runAllTimersAsync();
      await assertion;
    }

    // Video direct download rejects non-video payloads (short text and PNG bytes).
    for (const payload of [new TextEncoder().encode("bad"), PNG]) {
      installFakeFlowTab({ resultKind: "video", downloadBytes: payload });
      const p = provider.textToVideo({ model: videoModel("veo-3.1-lite"), prompt: "test video" });
      const assertion = expect(p).rejects.toBeInstanceOf(WebProviderContractError);
      await vi.runAllTimersAsync();
      await assertion;
    }
  });

  // F2: multi-chunk batch preserves chunk 1's 24 succeeded items when chunk 2 hits a blocker; partial download blocker preserves earlier items
  it("preserves earlier succeeded chunks and partial download items on terminal blockers without running further chunks or fallback (F2)", async () => {
    const tab = makeAgentTab();
    setGoogleFlowTab(tab);
    const provider = new GoogleFlowProvider();
    const directSpy = vi.spyOn(
      provider as unknown as { runDirectImageGeneration: (...args: unknown[]) => Promise<Uint8Array> },
      "runDirectImageGeneration"
    );

    let chunkCall = 0;
    const prepSpy = vi
      .spyOn(FlowAgentClient.prototype, "prepareAndSubmitBatch")
      .mockImplementation(async (req) => {
        chunkCall += 1;
        if (chunkCall === 2) {
          throw new FlowAgentError("FLOW_CHALLENGE_DETECTED", "probe", "CAPTCHA on chunk 2");
        }
        req.onSubmitted?.();
        return makePreparedStub(req);
      });
    const obsSpy = vi
      .spyOn(FlowAgentClient.prototype, "observeAndDownloadBatch")
      .mockImplementationOnce(async (prepared) => ({
        batchTag: prepared.composed.batchTag,
        projectId: prepared.projectId,
        flowBuildLabel: prepared.flowBuildLabel,
        uploadedReferences: [],
        items: prepared.request.items.map((item, idx) => ({
          itemIndex: idx,
          itemId: item.id ?? `item-${idx + 1}`,
          requestedPrompt: item.prompt,
          expectedReferenceMediaIds: [],
          status: "succeeded",
          matchConfidence: "exact-marker",
          mediaId: `c1-media-${idx + 1}`,
          workflowId: `wf-${idx + 1}`,
          generatedPrompt: item.prompt,
          observedReferenceMediaIds: [],
          referenceMismatch: false,
          downloadUrl: "https://lh3.googleusercontent.com/asb/C1=s0",
          errorMessage: null,
          bytes: PNG,
          mimeType: "image/png"
        })),
        unexpectedMediaIds: [],
        warnings: []
      }));

    try {
      // 26 items -> 2 chunks (24 + 2). Chunk 1 succeeds; chunk 2 hits CAPTCHA -> chunk 1's 24 items MUST survive!
      const items26 = Array.from({ length: 26 }, (_, i) => ({ id: `s-${i + 1}`, prompt: `Shot ${i + 1}` }));
      const outcomes = await provider.generateImageBatch(items26, {
        modelId: "nano-banana-3",
        fallbackToDirect: true
      });
      expect(outcomes).toHaveLength(26);
      expect(outcomes.slice(0, 24).every((o) => o.ok && o.bytes === PNG)).toBe(true);
      expect(outcomes[24]).toMatchObject({ ok: false, via: "agent-batch" });
      expect(outcomes[25]).toMatchObject({ ok: false, via: "agent-batch" });
      expect(outcomes[24]!.errorCause).toBeInstanceOf(FlowAgentError);
      expect(directSpy).not.toHaveBeenCalled();

      // Partial download challenge inside a single chunk preserves item 1 bytes and item 2 mediaId.
      chunkCall = 0;
      prepSpy.mockImplementationOnce(async (req) => {
        req.onSubmitted?.();
        return makePreparedStub(req);
      });
      obsSpy.mockRejectedValueOnce(
        new FlowAgentError("FLOW_CHALLENGE_DETECTED", "download", "CAPTCHA on download 2", {
          submitted: true,
          partialItems: [
            {
              itemIndex: 0,
              itemId: "item-1",
              requestedPrompt: "Shot 1",
              expectedReferenceMediaIds: [],
              status: "succeeded",
              matchConfidence: "exact-marker",
              mediaId: "dl-ok-1",
              workflowId: "wf-1",
              generatedPrompt: "Shot 1",
              observedReferenceMediaIds: [],
              referenceMismatch: false,
              downloadUrl: "https://lh3.googleusercontent.com/asb/D1=s0",
              errorMessage: null,
              bytes: PNG,
              mimeType: "image/png"
            },
            {
              itemIndex: 1,
              itemId: "item-2",
              requestedPrompt: "Shot 2",
              expectedReferenceMediaIds: [],
              status: "failed",
              matchConfidence: "exact-marker",
              mediaId: "dl-blocked-2",
              workflowId: "wf-2",
              generatedPrompt: "Shot 2",
              observedReferenceMediaIds: [],
              referenceMismatch: false,
              downloadUrl: "https://lh3.googleusercontent.com/asb/D2=s0",
              errorMessage: "CAPTCHA on download 2"
            }
          ]
        })
      );
      const partialOutcomes = await provider.generateImageBatch(
        [{ prompt: "Shot 1" }, { prompt: "Shot 2" }],
        { modelId: "nano-banana-3", fallbackToDirect: true }
      );
      expect(partialOutcomes[0]).toMatchObject({ ok: true, bytes: PNG, mediaId: "dl-ok-1" });
      expect(partialOutcomes[1]).toMatchObject({ ok: false, mediaId: "dl-blocked-2" });
      expect(directSpy).not.toHaveBeenCalled();
    } finally {
      prepSpy.mockRestore();
      obsSpy.mockRestore();
      directSpy.mockRestore();
    }
  });

  // F6: direct-path closeOverlays must never click generic .cdk-overlay-backdrop or dispatch Escape when an unrelated dialog is visible
  it("aborts without clicking generic backdrops or dispatching Escape when an unrelated dialog appears in direct mode (F6)", async () => {
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <flow-header-user-icon></flow-header-user-icon>
        <flow-prompt-box>
          <div class="ProseMirror" role="textbox" contenteditable="true"></div>
          <button type="button" class="settings-trigger-button">Settings</button>
          <button type="button" class="generate-icon-button">Go</button>
        </flow-prompt-box>
        <div class="cdk-overlay-container">
          <div class="cdk-overlay-backdrop"></div>
          <div role="dialog" class="unrelated-consent-modal">Please accept updated policy</div>
        </div>
      </body></html>`,
      { url: "https://flow.google.com/project/p-f6", runScripts: "outside-only" }
    );
    const win = dom.window as unknown as Window & typeof globalThis;
    const doc = win.document;
    Object.defineProperty(win.HTMLElement.prototype, "innerText", {
      configurable: true,
      get(this: HTMLElement) {
        return this.textContent ?? "";
      }
    });
    Object.defineProperty(win.HTMLElement.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ x: 10, y: 10, width: 300, height: 200, top: 10, left: 10, right: 310, bottom: 210 })
    });

    let backdropClicks = 0;
    let escapeEvents = 0;
    doc.querySelector(".cdk-overlay-backdrop")!.addEventListener("click", () => {
      backdropClicks += 1;
    });
    doc.addEventListener("keydown", (ev: KeyboardEvent) => {
      if (ev.key === "Escape") escapeEvents += 1;
    });

    // Simulate dialog appearing right after assertNoBlockingChallenge, just as closeOverlays runs.
    let blockChecks = 0;
    const tab: ExtensionTab = {
      navigate: async () => undefined,
      download: async () => JPEG,
      evaluate: async (expr: string) => {
        if (expr.includes("nt:flow:check-block")) {
          blockChecks += 1;
          return { captcha: false, dialog: null, snackbar: null };
        }
        return win.eval(expr);
      }
    };
    setGoogleFlowTab(tab);

    const provider = new GoogleFlowProvider();
    const p = provider.textToImage({ model: imageModel("nano-banana-3"), prompt: "Test" });
    const rejected = expect(p).rejects.toBeInstanceOf(WebProviderContractError);
    await vi.runAllTimersAsync();
    await rejected;

    expect(blockChecks).toBeGreaterThanOrEqual(1);
    expect(backdropClicks).toBe(0);
    expect(escapeEvents).toBe(0);
    dom.window.close();
  });

  // F8: item cancelled while waiting for pool slot / submit lock is excluded before prepareAndSubmitBatch runs
  it("recomputes active items and references after acquiring the submit lock so items aborted while queued are never uploaded or submitted (F8)", async () => {
    const tab = makeAgentTab();
    setGoogleFlowTab(tab);
    const provider = new GoogleFlowProvider();
    const item1Abort = new AbortController();
    let seenReq: FlowBatchRequest | null = null;

    // Abort item 1 asynchronously during ensureProjectPageForAgent (after generateImageBatch starts, before prepareAndSubmitBatch).
    const origEval = tab.evaluate;
    tab.evaluate = async (expr: string) => {
      if (expr.includes("nt:flow:agent-ready")) {
        item1Abort.abort(new Error("aborted while waiting for slot"));
      }
      return origEval(expr);
    };

    const prepSpy = vi
      .spyOn(FlowAgentClient.prototype, "prepareAndSubmitBatch")
      .mockImplementation(async (req) => {
        seenReq = req;
        req.onSubmitted?.();
        return makePreparedStub(req);
      });
    const obsSpy = vi
      .spyOn(FlowAgentClient.prototype, "observeAndDownloadBatch")
      .mockImplementation(async (prepared) => ({
        batchTag: prepared.composed.batchTag,
        projectId: prepared.projectId,
        flowBuildLabel: prepared.flowBuildLabel,
        uploadedReferences: [],
        items: prepared.request.items.map((item, idx) => ({
          itemIndex: idx,
          itemId: item.id ?? `item-${idx + 1}`,
          requestedPrompt: item.prompt,
          expectedReferenceMediaIds: [],
          status: "succeeded",
          matchConfidence: "exact-marker",
          mediaId: `m-${idx + 1}`,
          workflowId: `w-${idx + 1}`,
          generatedPrompt: item.prompt,
          observedReferenceMediaIds: [],
          referenceMismatch: false,
          downloadUrl: "https://lh3.googleusercontent.com/asb/OK=s0",
          errorMessage: null,
          bytes: PNG,
          mimeType: "image/png"
        })),
        unexpectedMediaIds: [],
        warnings: []
      }));

    try {
      const ref1 = new Uint8Array([...PNG, 0x01]);
      const ref2 = new Uint8Array([...PNG, 0x02]);
      const outcomes = await provider.generateImageBatch(
        [
          { id: "cancelled", prompt: "Cancelled shot", images: [ref1], signal: item1Abort.signal },
          { id: "kept", prompt: "Kept shot", images: [ref2] }
        ],
        { modelId: "nano-banana-3", fallbackToDirect: false }
      );
      expect(seenReq).not.toBeNull();
      expect(seenReq!.items.map((i) => i.id)).toEqual(["kept"]);
      expect(seenReq!.references).toHaveLength(1);
      expect(seenReq!.references![0]!.bytes).toEqual(ref2);
      expect(outcomes[0]).toMatchObject({ index: 0, id: "cancelled", ok: false });
      expect(outcomes[1]).toMatchObject({ index: 1, id: "kept", ok: true, bytes: PNG });
    } finally {
      prepSpy.mockRestore();
      obsSpy.mockRestore();
    }
  });

  const confirmProjectId = (n: number): string => `00000000-0000-4000-8000-00000000000${n}`;

  /**
   * A Flow Agent tab that keeps `Confirm before generating` for each project, as
   * Flow does. `neverProjects` holds the projects set to `Never`; any other
   * project is on `Always`. Slot N opens on project N+1 unless `startProject` says otherwise.
   */
  const makeStatefulConfirmTab = (
    slotIndex: number,
    state: {
      neverProjects: Set<string>;
      timeline: string[];
      startProject?: string;
      projectHrefs?: string[];
      newProject?: string;
      /** Simulate concurrent navigation/redirect to another project after clicking New project. */
      redirectedToProject?: string;
      /** Whether clicking New project produces an authoritative create-project RPC response (defaults to true when `newProject` is set). */
      emitCreateResponse?: boolean;
      isRestoreBlocked?: () => boolean;
    }
  ): ExtensionTab => {
    const { neverProjects, timeline } = state;
    let projectId = state.startProject ?? confirmProjectId(slotIndex + 1);
    let pathname = `/project/${projectId}`;
    let seq = 0;
    const records: { seq: number; kind: string; streamId?: number; url: string; status: number; body: string; ts: number }[] = [];
    let createAttemptToken: string | null = null;
    let createStartPathname = "";
    let createRecords: Array<{
      method: string;
      url: string;
      sentPathname: string;
      requestBody: string;
      requestBodyReadable: boolean;
      status: number;
      responseBody: string;
      completed: boolean;
      initiatedDuringClick?: boolean;
    }> = [];
    let markers: string[] = [];
    let lastPastedNormalized = "";
    let streaming = false;

    return {
      async navigate(url: string) {
        pathname = new URL(url).pathname;
        projectId = /^\/project\/([^/]+)/.exec(pathname)?.[1] ?? "";
      },
      async download() {
        timeline.push(`slot-${slotIndex}:download`);
        return PNG;
      },
      async clickAt(x: number, y: number) {
        if (x === 940 && y === 448) {
          timeline.push(`slot-${slotIndex}:set-never`);
          neverProjects.add(projectId);
        } else if (x === 746 && y === 448) {
          timeline.push(`slot-${slotIndex}:restore-always`);
          if (!state.isRestoreBlocked?.()) neverProjects.delete(projectId);
        } else if (x === 1071 && y === 840) {
          timeline.push(`slot-${slotIndex}:submit`);
          streaming = true;
          seq += 1;
          const outId = `aaaaaaaa-0000-4000-8000-00000000000${slotIndex + 1}`;
          const jca = ["turn-1", true, [(() => {
            const muc: unknown[] = new Array(20).fill(null);
            muc[0] = outId;
            muc[1] = 3;
            muc[2] = 1;
            muc[13] = `${markers[0] ?? "[M#1/1]"} Batch ${slotIndex}`;
            const puc: unknown[] = new Array(28).fill(null);
            puc[0] = `evt-${slotIndex}`;
            puc[19] = muc;
            return puc;
          })()]];
          const channel = JSON.stringify([[1, [jca]]]);
          records.push({
            seq,
            kind: "stream",
            streamId: 1,
            url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
            status: 200,
            body: `${channel.length}\n${channel}\n`,
            ts: Date.now()
          });
          seq += 1;
          const inner = JSON.stringify([outId, projectId, "wf-1", null, null, [null, null, null, null, null, null, null, null, null, null, "https://lh3.googleusercontent.com/asb/F18=s512-rw"]]);
          records.push({
            seq,
            kind: "as29s",
            url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.mediaRpcId}`,
            status: 200,
            body: `)]}'\n\n200\n${JSON.stringify([["wrb.fr", "as29s", inner, null, null, null, "generic"]])}\n`,
            ts: Date.now()
          });
        }
      },
      async evaluate(expr: string) {
        if (expr.includes("nt:flow:status")) {
          const hrefs = state.projectHrefs ?? [];
          return {
            href: `https://flow.google.com${pathname}`,
            pathname,
            signedIn: true,
            firstProjectHref: hrefs[0] ?? null,
            projectHrefs: hrefs,
            hasNewProjectButton: state.newProject !== undefined || state.redirectedToProject !== undefined
          };
        }
        if (expr.includes("nt:flow:new-project")) {
          const tokenMatch = /const token = ("(?:\\.|[^"\\])*")/.exec(expr);
          createAttemptToken = tokenMatch ? (JSON.parse(tokenMatch[1]!) as string) : null;
          createStartPathname = pathname;
          createRecords = [];
          const shouldEmitCreate = state.newProject !== undefined && state.emitCreateResponse !== false;
          if (shouldEmitCreate && state.newProject) {
            const inner = JSON.stringify([state.newProject, "Dec 24 - 15:30"]);
            createRecords.push({
              method: "POST",
              url: "https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=CrPj1",
              sentPathname: createStartPathname,
              requestBody: 'f.req=[[["CrPj1","[]",null,"generic"]]]',
              requestBodyReadable: true,
              status: 200,
              responseBody: `)]}'\n\n120\n${JSON.stringify([["wrb.fr", "CrPj1", inner, null, null, null, "generic"]])}\n`,
              completed: true,
              initiatedDuringClick: true
            });
          }
          const landedProject = state.redirectedToProject ?? state.newProject!;
          projectId = landedProject;
          pathname = `/project/${projectId}`;
          return { clicked: true, startPathname: createStartPathname, observerInstalled: true };
        }
        if (expr.includes("nt:flow:read-project-create")) {
          return {
            installed: createAttemptToken !== null,
            token: createAttemptToken,
            startPathname: createStartPathname,
            pendingBodyReads: 0,
            records: createRecords
          };
        }
        if (expr.includes("nt:flow:release-project-create")) {
          createAttemptToken = null;
          createRecords = [];
          return true;
        }
        if (expr.includes("nt:flow:project-url")) return projectId ? pathname : null;
        if (expr.includes("nt:flow:agent-ready")) return true;
        if (expr.includes("nt:flow:check-block")) return { captcha: false, dialog: null, snackbar: null };
        if (expr.includes("nt:flow-agent:probe")) {
          return {
            href: `https://flow.google.com${pathname}`,
            hostname: "flow.google.com",
            pathname,
            signedIn: true,
            flowBuildLabel: "b1",
            captchaVisible: false,
            blockingDialog: null,
            snackbar: null,
            selectors: { composerRoot: true, editor: true, addButton: true, settingsButton: true, submitOrStopButton: true },
            editorPlaceholder: "Describe",
            legacyAgentSwitchPresent: false,
            isStreaming: streaming,
            composerText: "",
            ingredientCount: 0,
            unexpectedCards: []
          };
        }
        if (expr.includes("nt:flow-agent:install-observer")) return { installed: true, seq, buildLabel: "b1" };
        if (expr.includes("nt:flow-agent:release-observer")) return true;
        if (expr.includes("nt:flow-agent:read-observer")) {
          const m = /r\.seq > (\d+)/.exec(expr);
          const since = m ? Number(m[1]) : 0;
          return { installed: true, buildLabel: "b1", records: records.filter((r) => r.seq > since), activeStreams: 0 };
        }
        if (expr.includes("nt:flow-agent:dialog-guard")) return { captchaVisible: false, blockingDialog: null };
        if (expr.includes("nt:flow-agent:close-add-menu")) return false;
        if (expr.includes("nt:flow-agent:close-owned-defaults")) return false;
        if (expr.includes("nt:flow-agent:settings-btn")) return { x: 1000, y: 840, expanded: false };
        if (expr.includes("nt:flow-agent:read-popover")) {
          timeline.push(`slot-${slotIndex}:read-confirm(${neverProjects.has(projectId) ? "never" : "always"})`);
          return {
            opened: true,
            confirmButtons: [
              { label: "Always info", checked: !neverProjects.has(projectId), x: 746, y: 448 },
              { label: "Never info", checked: neverProjects.has(projectId), x: 940, y: 448 }
            ],
            defaultsRow: { text: "Image defaults Nano Banana 3, 16:9, 1 output", x: 843, y: 525 },
            modeOptions: [],
            pageTitle: "Google Flow - Dec 22 - 21:38"
          };
        }
        if (expr.includes("nt:flow-agent:verify-confirm")) {
          return expr.includes("verify-confirm:always") ? !neverProjects.has(projectId) : neverProjects.has(projectId);
        }
        if (expr.includes("nt:flow-agent:read-defaults-dlg")) {
          return {
            opened: true,
            unexpectedDialog: null,
            radios: [
              { text: "Nano Banana 3", checked: true, x: 650, y: 350 },
              { text: "x1", checked: true, x: 594, y: 574 }
            ],
            aspectTrigger: { aria: "Aspect ratio: 16:9", text: "16:9", x: 718, y: 505 },
            closeBtn: { x: 884, y: 199 }
          };
        }
        if (expr.includes("nt:flow-agent:verify-x1")) return true;
        if (expr.includes("nt:flow-agent:verify-dlg-closed")) return { stillOpen: false, unexpectedDialog: null };
        if (expr.includes("nt:flow-agent:compose-batch")) {
          const plainM = /dt\.setData\("text\/plain", ("(?:\\.|[^"\\])*")\)/.exec(expr);
          const plainText = plainM ? (JSON.parse(plainM[1]!) as string) : expr;
          lastPastedNormalized = plainText.replace(/\s+/g, " ").trim();
          markers = [...new Set(plainText.match(/\[NTB_[A-Z0-9]+#\d+\/\d+\]/g) ?? [])];
          return { editorFound: true, isStreaming: false, existingTextLength: 0 };
        }
        if (expr.includes("nt:flow-agent:verify-compose")) {
          return { editorFound: true, chips: [], submitDisabled: false, editorTextLength: lastPastedNormalized.length || 100, normalizedText: lastPastedNormalized };
        }
        if (expr.includes("nt:flow-agent:submit-rect")) return { x: 1071, y: 840, disabled: false, isStreaming: false };
        if (expr.includes("nt:flow-agent:start-check")) {
          return { isStreaming: streaming, captchaVisible: false, blockingDialog: null, snackbar: null };
        }
        if (expr.includes("nt:flow-agent:poll-dom")) {
          streaming = false;
          return { isStreaming: false, captchaVisible: false, unexpectedCards: [], galleryMediaUrls: {} };
        }
        return true;
      }
    };
  };

  // F18: opted-in batch restores Always confirmation under the submit-focus lock before a concurrent ordinary batch prepares
  it("restores temporary confirmation preference under the submit lock before an interleaved ordinary batch prepares (F18)", async () => {
    const neverProjects = new Set<string>();
    const timeline: string[] = [];

    setGoogleFlowTabFactory((slot) => makeStatefulConfirmTab(slot, { neverProjects, timeline }));
    const provider = new GoogleFlowProvider();

    // Batch A explicitly opts in; Batch B runs concurrently WITHOUT opt-in.
    const batchA = provider.generateImageBatch([{ prompt: "Opted-in shot" }], {
      modelId: "nano-banana-3",
      allowDisableConfirmation: true,
      fallbackToDirect: false
    });
    const batchB = provider.generateImageBatch([{ prompt: "Ordinary shot" }], {
      modelId: "nano-banana-3",
      allowDisableConfirmation: false,
      fallbackToDirect: false
    });

    const settled = Promise.allSettled([batchA, batchB]);
    await vi.runAllTimersAsync();
    const [resA, resB] = await settled;

    // Batch A succeeds and restores Always BEFORE Batch B reads settings.
    expect(resA.status).toBe("fulfilled");
    expect((resA as PromiseFulfilledResult<Awaited<typeof batchA>>).value[0]!.ok).toBe(true);
    // Batch B MUST observe Always (NOT Never!) and refuse with FLOW_CHALLENGE_DETECTED.
    expect(resB.status).toBe("rejected");
    expect((resB as PromiseRejectedResult).reason).toBeInstanceOf(FlowAgentError);
    expect(((resB as PromiseRejectedResult).reason as FlowAgentError).code).toBe("FLOW_CHALLENGE_DETECTED");
    expect(neverProjects.size).toBe(0);

    const restoreIdx = timeline.indexOf("slot-0:restore-always");
    const slot1ReadIdx = timeline.indexOf("slot-1:read-confirm(always)");
    expect(restoreIdx).toBeGreaterThan(-1);
    expect(slot1ReadIdx).toBeGreaterThan(restoreIdx);
  });

  it("sets Never in a project that it creates, so a parallel tab does not fail on Flow's default", async () => {
    // The user's project is on Never. The second tab lands on it, must isolate, and creates a project on Always.
    const userProject = confirmProjectId(1);
    const createdProject = confirmProjectId(9);
    const neverProjects = new Set([userProject]);
    const timeline: string[] = [];
    setGoogleFlowTabFactory((slot) =>
      makeStatefulConfirmTab(slot, { neverProjects, timeline, startProject: userProject, newProject: createdProject })
    );
    const provider = new GoogleFlowProvider();
    const run = (prompt: string) =>
      provider.generateImageBatch([{ prompt }], { modelId: "nano-banana-3", fallbackToDirect: false });

    const settled = Promise.all([run("Shot one"), run("Shot two")]);
    await vi.runAllTimersAsync();
    const outcomes = (await settled).flat();

    expect(outcomes.map((outcome) => outcome.ok)).toEqual([true, true]);
    expect(timeline).toContain("slot-1:set-never");
    // It stays on Never for the next shot; nothing switches it back.
    expect(neverProjects).toEqual(new Set([userProject, createdProject]));
    expect(timeline.some((ev) => ev.includes("restore-always"))).toBe(false);
  });

  it("leaves Always alone in a project of the user and names that project in the error", async () => {
    const neverProjects = new Set<string>();
    const timeline: string[] = [];
    setGoogleFlowTabFactory((slot) => makeStatefulConfirmTab(slot, { neverProjects, timeline }));
    const settled = Promise.allSettled([
      new GoogleFlowProvider().generateImageBatch([{ prompt: "Shot" }], {
        modelId: "nano-banana-3",
        fallbackToDirect: false
      })
    ]);
    await vi.runAllTimersAsync();
    const [result] = await settled;

    const reason = (result as PromiseRejectedResult).reason as FlowAgentError;
    expect(reason.code).toBe("FLOW_CHALLENGE_DETECTED");
    expect(reason.message).toContain(
      `in the project "Dec 22 - 21:38" (https://flow.google.com/project/${confirmProjectId(1)})`
    );
    expect(neverProjects.size).toBe(0);
    expect(timeline.some((ev) => /set-never|submit/.test(ev))).toBe(false);
  });

  // F16: concurrent navigation to an unlisted existing project after clicking New project must NOT mark it NodeTool-created
  it("does not mark an unlisted existing project as NodeTool-created or disable its Always confirmation without an authoritative create response (F16)", async () => {
    const userProject = confirmProjectId(1);
    const unlistedExistingProject = confirmProjectId(7);
    const neverProjects = new Set([userProject]);
    const timeline: string[] = [];
    setGoogleFlowTabFactory((slot) =>
      makeStatefulConfirmTab(slot, {
        neverProjects,
        timeline,
        startProject: userProject,
        // Initial DOM links only include userProject; unlistedExistingProject is offscreen/unlisted.
        projectHrefs: [`https://flow.google.com/project/${userProject}`],
        redirectedToProject: unlistedExistingProject,
        emitCreateResponse: false
      })
    );
    const provider = new GoogleFlowProvider();
    const run = (prompt: string) =>
      provider.generateImageBatch([{ prompt }], { modelId: "nano-banana-3", fallbackToDirect: false });

    const settled = Promise.allSettled([run("Shot one"), run("Shot two")]);
    await vi.runAllTimersAsync();
    const [resA, resB] = await settled;

    expect(resA.status).toBe("fulfilled");
    expect((resA as PromiseFulfilledResult<Awaited<ReturnType<typeof run>>>).value[0]!.ok).toBe(true);
    expect(resB.status).toBe("rejected");
    const reason = (resB as PromiseRejectedResult).reason as FlowAgentError;
    expect(reason).toBeInstanceOf(FlowAgentError);
    expect(reason.code).toBe("FLOW_CHALLENGE_DETECTED");
    expect(reason.message).toContain(`https://flow.google.com/project/${unlistedExistingProject}`);
    // Unlisted existing project MUST keep Always confirmation and never be mutated or submitted!
    expect(neverProjects).toEqual(new Set([userProject]));
    expect(timeline.some((ev) => ev.startsWith("slot-1:set-never") || ev.startsWith("slot-1:submit"))).toBe(false);
  });

  // F16: mismatched create-project response ID must NOT authorize an unrelated unlisted project that the tab landed on
  it("does not mark an unlisted existing project as NodeTool-created when the create response minted a different project ID (F16)", async () => {
    const userProject = confirmProjectId(1);
    const createdProject = confirmProjectId(9);
    const unlistedExistingProject = confirmProjectId(8);
    const neverProjects = new Set([userProject]);
    const timeline: string[] = [];
    setGoogleFlowTabFactory((slot) =>
      makeStatefulConfirmTab(slot, {
        neverProjects,
        timeline,
        startProject: userProject,
        projectHrefs: [`https://flow.google.com/project/${userProject}`],
        newProject: createdProject,
        redirectedToProject: unlistedExistingProject,
        emitCreateResponse: true
      })
    );
    const provider = new GoogleFlowProvider();
    const run = (prompt: string) =>
      provider.generateImageBatch([{ prompt }], { modelId: "nano-banana-3", fallbackToDirect: false });

    const settled = Promise.allSettled([run("Shot one"), run("Shot two")]);
    await vi.runAllTimersAsync();
    const [resA, resB] = await settled;

    expect(resA.status).toBe("fulfilled");
    expect(resB.status).toBe("rejected");
    const reason = (resB as PromiseRejectedResult).reason as FlowAgentError;
    expect(reason).toBeInstanceOf(FlowAgentError);
    expect(reason.code).toBe("FLOW_CHALLENGE_DETECTED");
    expect(reason.message).toContain(`https://flow.google.com/project/${unlistedExistingProject}`);
    expect(neverProjects).toEqual(new Set([userProject]));
    expect(timeline.some((ev) => ev.startsWith("slot-1:set-never") || ev.startsWith("slot-1:submit"))).toBe(false);
  });

  // F16 (real jsdom): verify injected fetch/XHR project-create observer end-to-end and confirm clean global teardown
  it("verifies create-project ownership via injected fetch/XHR observers in jsdom, rejects spoofed/existing loads, and restores globals (F16)", async () => {
    const runJsdomCreateScenario = async (scenario: {
      readonly onClickNew: (win: Window) => void;
      readonly fetchHandler?: (input: unknown, init?: RequestInit) => Promise<{
        status: number;
        clone(): { text(): Promise<string> };
        text(): Promise<string>;
      }>;
      readonly expectedCreated: boolean;
      readonly expectedTargetProject?: string;
      readonly expectTimeout?: boolean;
    }): Promise<void> => {
      const userProject = confirmProjectId(1);
      const neverProjects = new Set([userProject]);
      const timeline: string[] = [];

      const dom = new JSDOM(
        `<!doctype html><html><head><title>Google Flow - Existing</title></head><body>
          <a aria-label="Google Account" href="#">acct</a>
          <a aria-label="Open project" href="https://flow.google.com/project/${userProject}">Mine</a>
          <button type="button" class="projects-grid-new-project-button"><mat-icon>add</mat-icon> New project</button>
        </body></html>`,
        { url: "https://flow.google.com/", runScripts: "outside-only" }
      );
      const win = dom.window as unknown as Window & {
        fetch: typeof fetch;
        XMLHttpRequest: typeof XMLHttpRequest;
        __ntFlowProjectCreate?: unknown;
      };
      const baseFetch = (async (input: unknown, init?: RequestInit) => {
        if (scenario.fetchHandler) {
          return await scenario.fetchHandler(input, init);
        }
        return {
          status: 200,
          clone() {
            return { text: async () => "" };
          },
          text: async () => ""
        };
      }) as unknown as typeof fetch;
      win.fetch = baseFetch;
      const origOpen = win.XMLHttpRequest.prototype.open;
      const origSend = win.XMLHttpRequest.prototype.send;
      const newBtn = dom.window.document.querySelector("button.projects-grid-new-project-button")!;
      newBtn.addEventListener("click", () => {
        scenario.onClickNew(win);
      });

      let slot1Seq = 0;
      const slot1Records: { seq: number; kind: string; streamId?: number; url: string; status: number; body: string; ts: number }[] = [];
      let slot1Markers: string[] = [];
      let slot1PastedNormalized = "";
      let slot1Streaming = false;

      const baseAgentTab = makeStatefulConfirmTab(0, { neverProjects, timeline, startProject: userProject });
      const slot1Tab: ExtensionTab = {
        async navigate(url: string) {
          dom.reconfigure({ url });
        },
        async download() {
          timeline.push("slot-1:download");
          return PNG;
        },
        async clickAt(x: number, y: number) {
          const liveId = /^\/project\/([^/]+)/.exec(win.location.pathname)?.[1] ?? "";
          if (x === 940 && y === 448) {
            timeline.push("slot-1:set-never");
            neverProjects.add(liveId);
          } else if (x === 746 && y === 448) {
            timeline.push("slot-1:restore-always");
            neverProjects.delete(liveId);
          } else if (x === 1071 && y === 840) {
            timeline.push("slot-1:submit");
            slot1Streaming = true;
            slot1Seq += 1;
            const outId = "aaaaaaaa-0000-4000-8000-000000000099";
            const jca = ["turn-1", true, [(() => {
              const muc: unknown[] = new Array(20).fill(null);
              muc[0] = outId;
              muc[1] = 3;
              muc[2] = 1;
              muc[13] = `${slot1Markers[0] ?? "[M#1/1]"} Batch 1`;
              const puc: unknown[] = new Array(28).fill(null);
              puc[0] = "evt-1";
              puc[19] = muc;
              return puc;
            })()]];
            const channel = JSON.stringify([[1, [jca]]]);
            slot1Records.push({
              seq: slot1Seq,
              kind: "stream",
              streamId: 1,
              url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
              status: 200,
              body: `${channel.length}\n${channel}\n`,
              ts: Date.now()
            });
            slot1Seq += 1;
            const inner = JSON.stringify([outId, liveId, "wf-1", null, null, [null, null, null, null, null, null, null, null, null, null, "https://lh3.googleusercontent.com/asb/F16=s512-rw"]]);
            slot1Records.push({
              seq: slot1Seq,
              kind: "as29s",
              url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.mediaRpcId}`,
              status: 200,
              body: `)]}'\n\n200\n${JSON.stringify([["wrb.fr", "as29s", inner, null, null, null, "generic"]])}\n`,
              ts: Date.now()
            });
          }
        },
        async evaluate(expr: string) {
          if (
            expr.includes("nt:flow:status") ||
            expr.includes("nt:flow:new-project") ||
            expr.includes("nt:flow:project-url") ||
            expr.includes("nt:flow:read-project-create") ||
            expr.includes("nt:flow:release-project-create")
          ) {
            return await (dom.window.eval(expr) as unknown);
          }
          const livePath = win.location.pathname;
          const liveId = /^\/project\/([^/]+)/.exec(livePath)?.[1] ?? "";
          if (expr.includes("nt:flow:agent-ready")) return true;
          if (expr.includes("nt:flow:check-block")) return { captcha: false, dialog: null, snackbar: null };
          if (expr.includes("nt:flow-agent:probe")) {
            return {
              href: `https://flow.google.com${livePath}`,
              hostname: "flow.google.com",
              pathname: livePath,
              signedIn: true,
              flowBuildLabel: "b1",
              captchaVisible: false,
              blockingDialog: null,
              snackbar: null,
              selectors: { composerRoot: true, editor: true, addButton: true, settingsButton: true, submitOrStopButton: true },
              editorPlaceholder: "Describe",
              legacyAgentSwitchPresent: false,
              isStreaming: slot1Streaming,
              composerText: "",
              ingredientCount: 0,
              unexpectedCards: []
            };
          }
          if (expr.includes("nt:flow-agent:install-observer")) return { installed: true, seq: slot1Seq, buildLabel: "b1" };
          if (expr.includes("nt:flow-agent:release-observer")) return true;
          if (expr.includes("nt:flow-agent:read-observer")) {
            const m = /r\.seq > (\d+)/.exec(expr);
            const since = m ? Number(m[1]) : 0;
            return { installed: true, buildLabel: "b1", records: slot1Records.filter((r) => r.seq > since), activeStreams: 0 };
          }
          if (expr.includes("nt:flow-agent:dialog-guard")) return { captchaVisible: false, blockingDialog: null };
          if (expr.includes("nt:flow-agent:close-add-menu")) return false;
          if (expr.includes("nt:flow-agent:close-owned-defaults")) return false;
          if (expr.includes("nt:flow-agent:settings-btn")) return { x: 1000, y: 840, expanded: false };
          if (expr.includes("nt:flow-agent:read-popover")) {
            return {
              opened: true,
              confirmButtons: [
                { label: "Always info", checked: !neverProjects.has(liveId), x: 746, y: 448 },
                { label: "Never info", checked: neverProjects.has(liveId), x: 940, y: 448 }
              ],
              defaultsRow: { text: "Image defaults Nano Banana 3, 16:9, 1 output", x: 843, y: 525 },
              modeOptions: [],
              pageTitle: "Google Flow - Existing"
            };
          }
          if (expr.includes("nt:flow-agent:verify-confirm")) {
            return expr.includes("verify-confirm:always") ? !neverProjects.has(liveId) : neverProjects.has(liveId);
          }
          if (expr.includes("nt:flow-agent:read-defaults-dlg")) {
            return {
              opened: true,
              unexpectedDialog: null,
              radios: [
                { text: "Nano Banana 3", checked: true, x: 650, y: 350 },
                { text: "x1", checked: true, x: 594, y: 574 }
              ],
              aspectTrigger: { aria: "Aspect ratio: 16:9", text: "16:9", x: 718, y: 505 },
              closeBtn: { x: 884, y: 199 }
            };
          }
          if (expr.includes("nt:flow-agent:verify-x1")) return true;
          if (expr.includes("nt:flow-agent:verify-dlg-closed")) return { stillOpen: false, unexpectedDialog: null };
          if (expr.includes("nt:flow-agent:compose-batch")) {
            const plainM = /dt\.setData\("text\/plain", ("(?:\\.|[^"\\])*")\)/.exec(expr);
            const plainText = plainM ? (JSON.parse(plainM[1]!) as string) : expr;
            slot1PastedNormalized = plainText.replace(/\s+/g, " ").trim();
            slot1Markers = [...new Set(plainText.match(/\[NTB_[A-Z0-9]+#\d+\/\d+\]/g) ?? [])];
            return { editorFound: true, isStreaming: false, existingTextLength: 0 };
          }
          if (expr.includes("nt:flow-agent:verify-compose")) {
            return { editorFound: true, chips: [], submitDisabled: false, editorTextLength: slot1PastedNormalized.length || 100, normalizedText: slot1PastedNormalized };
          }
          if (expr.includes("nt:flow-agent:submit-rect")) return { x: 1071, y: 840, disabled: false, isStreaming: false };
          if (expr.includes("nt:flow-agent:start-check")) return { isStreaming: slot1Streaming, captchaVisible: false, blockingDialog: null, snackbar: null };
          if (expr.includes("nt:flow-agent:poll-dom")) {
            slot1Streaming = false;
            return { isStreaming: false, captchaVisible: false, unexpectedCards: [], galleryMediaUrls: {} };
          }
          return true;
        }
      };

      try {
        setGoogleFlowTabFactory((slot) => (slot === 0 ? baseAgentTab : slot1Tab));
        const provider = new GoogleFlowProvider();
        const run = (prompt: string) =>
          provider.generateImageBatch([{ prompt }], { modelId: "nano-banana-3", fallbackToDirect: false });

        const settled = Promise.allSettled([run("Shot one"), run("Shot two")]);
        await vi.runAllTimersAsync();
        const [, resB] = await settled;

        if (scenario.expectTimeout) {
          expect(resB.status).toBe("rejected");
        } else if (scenario.expectedCreated) {
          expect(resB.status).toBe("fulfilled");
          expect(timeline).toContain("slot-1:set-never");
          expect(neverProjects.has(scenario.expectedTargetProject!)).toBe(true);
        } else {
          expect(resB.status).toBe("rejected");
          expect((resB as PromiseRejectedResult).reason).toBeInstanceOf(FlowAgentError);
          expect(((resB as PromiseRejectedResult).reason as FlowAgentError).code).toBe("FLOW_CHALLENGE_DETECTED");
          expect(neverProjects).toEqual(new Set([userProject]));
          expect(timeline.some((ev) => ev.startsWith("slot-1:set-never") || ev.startsWith("slot-1:submit"))).toBe(false);
        }

        // Globals MUST be cleanly restored and observer deleted after every scenario (success, rejection, or timeout).
        expect(win.fetch).toBe(baseFetch);
        expect(win.XMLHttpRequest.prototype.open).toBe(origOpen);
        expect(win.XMLHttpRequest.prototype.send).toBe(origSend);
        expect(win.__ntFlowProjectCreate).toBeUndefined();
      } finally {
        setGoogleFlowTabFactory(null);
        dom.window.close();
      }
    };

    const createdViaFetch = confirmProjectId(9);
    const createdViaXhr = "00000000-0000-4000-8000-00000000000a";
    const unlistedExisting = confirmProjectId(6);

    // 1. Authoritative fetch() batchexecute create-project response (with async clone.text()) -> marks created and switches to Never.
    await runJsdomCreateScenario({
      expectedCreated: true,
      expectedTargetProject: createdViaFetch,
      fetchHandler: async () => {
        const inner = JSON.stringify([createdViaFetch, "Dec 24 - 16:00"]);
        const body = `)]}'\n\n120\n${JSON.stringify([["wrb.fr", "CrPj1", inner, null, null, null, "generic"]])}\n`;
        return {
          status: 200,
          clone() {
            return {
              text: () =>
                new Promise<string>((resolve) => {
                  setTimeout(() => resolve(body), 80);
                })
            };
          },
          text: async () => body
        };
      },
      onClickNew: (win) => {
        void win
          .fetch("/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=CrPj1", {
            method: "POST",
            body: 'f.req=[[["CrPj1","[]",null,"generic"]]]'
          })
          .then(async (resp) => {
            await resp.text();
            win.history.pushState({}, "", `/project/${createdViaFetch}`);
          });
      }
    });

    // 2. Authoritative XHR nested tuple [[uuid, ...]] create-project response -> marks created and switches to Never.
    await runJsdomCreateScenario({
      expectedCreated: true,
      expectedTargetProject: createdViaXhr,
      onClickNew: (win) => {
        const inner = JSON.stringify([[createdViaXhr, "Dec 24 - 16:05"]]);
        const body = `)]}'\n\n120\n${JSON.stringify([["wrb.fr", "CrPj2", inner, null, null, null, "generic"]])}\n`;
        const xhr = new win.XMLHttpRequest();
        xhr.open("POST", "/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=CrPj2");
        xhr.send('f.req=[[["CrPj2","[]",null,"generic"]]]');
        Object.defineProperty(xhr, "status", { configurable: true, value: 200 });
        Object.defineProperty(xhr, "readyState", { configurable: true, value: 4 });
        Object.defineProperty(xhr, "responseText", { configurable: true, value: body });
        xhr.dispatchEvent(new win.Event("loadend"));
        win.history.pushState({}, "", `/project/${createdViaXhr}`);
      }
    });

    // 3. Adversarial: SPA navigation to unlisted existing project + post-navigation batchexecute load echoing that ID -> MUST NOT mark created!
    await runJsdomCreateScenario({
      expectedCreated: false,
      onClickNew: (win) => {
        win.history.pushState({}, "", `/project/${unlistedExisting}`);
        const inner = JSON.stringify([unlistedExisting, "User Existing Project"]);
        const body = `)]}'\n\n120\n${JSON.stringify([["wrb.fr", "LdPj1", inner, null, null, null, "generic"]])}\n`;
        const xhr = new win.XMLHttpRequest();
        xhr.open("POST", "/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=LdPj1");
        xhr.send(`f.req=[[["LdPj1","[\\"${unlistedExisting}\\"]",null,"generic"]]]`);
        Object.defineProperty(xhr, "status", { configurable: true, value: 200 });
        Object.defineProperty(xhr, "readyState", { configurable: true, value: 4 });
        Object.defineProperty(xhr, "responseText", { configurable: true, value: body });
        xhr.dispatchEvent(new win.Event("loadend"));
      }
    });

    // 4. Adversarial: Pre-navigation route-resolver POST on "/" whose request body contains percent-encoded uppercase existing ID -> MUST NOT mark created!
    await runJsdomCreateScenario({
      expectedCreated: false,
      onClickNew: (win) => {
        const inner = JSON.stringify([unlistedExisting, "User Existing Project"]);
        const body = `)]}'\n\n120\n${JSON.stringify([["wrb.fr", "GetP1", inner, null, null, null, "generic"]])}\n`;
        const encodedUpper = unlistedExisting.toUpperCase().replace(/-/g, "%2D");
        const xhr = new win.XMLHttpRequest();
        xhr.open("POST", "/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=GetP1");
        xhr.send(`f.req=${encodeURIComponent(`[[["GetP1","[\\"${encodedUpper}\\"]",null,"generic"]]]`)}`);
        Object.defineProperty(xhr, "status", { configurable: true, value: 200 });
        Object.defineProperty(xhr, "readyState", { configurable: true, value: 4 });
        Object.defineProperty(xhr, "responseText", { configurable: true, value: body });
        xhr.dispatchEvent(new win.Event("loadend"));
        win.history.pushState({}, "", `/project/${unlistedExisting}`);
      }
    });

    // 5. Adversarial: Background listProjects POST on "/" with rotated RPC ID returning depth-3 [[[existingId, ...]]] -> MUST NOT mark created!
    await runJsdomCreateScenario({
      expectedCreated: false,
      onClickNew: (win) => {
        const inner = JSON.stringify([[[unlistedExisting, "User Existing Project"]]]);
        const body = `)]}'\n\n120\n${JSON.stringify([["wrb.fr", "Lst99", inner, null, null, null, "generic"]])}\n`;
        const xhr = new win.XMLHttpRequest();
        xhr.open("POST", "/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=Lst99");
        xhr.send('f.req=[[["Lst99","[]",null,"generic"]]]');
        Object.defineProperty(xhr, "status", { configurable: true, value: 200 });
        Object.defineProperty(xhr, "readyState", { configurable: true, value: 4 });
        Object.defineProperty(xhr, "responseText", { configurable: true, value: body });
        xhr.dispatchEvent(new win.Event("loadend"));
        win.history.pushState({}, "", `/project/${unlistedExisting}`);
      }
    });

    // 6. Failure/timeout cleanup: when navigation never happens, observer teardown STILL restores globals.
    await runJsdomCreateScenario({
      expectedCreated: false,
      expectTimeout: true,
      onClickNew: () => {
        // Click fails to navigate.
      }
    });
  });

  // F16 (unit): direct verification matrix for isProjectCreationAuthoritativelyVerified
  it("validates authoritative create-project records strictly and fails closed on every ambiguous or spoofed case (F16)", () => {
    const freshId = "00000000-0000-4000-8000-000000000099";
    const otherId = "00000000-0000-4000-8000-000000000088";
    const listedId = "00000000-0000-4000-8000-000000000011";
    const batchBody = (rpcId: string, payload: unknown, errorTuple: unknown = null): string =>
      `)]}'\n\n120\n${JSON.stringify([["wrb.fr", rpcId, JSON.stringify(payload), null, null, errorTuple, "generic"]])}\n`;
    const baseRec = (overrides: Partial<FlowProjectCreateNetworkRecord> = {}): FlowProjectCreateNetworkRecord => ({
      method: "POST",
      url: "https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=CrPj1",
      sentPathname: "/",
      requestBody: 'f.req=[[["CrPj1","[]",null,"generic"]]]',
      requestBodyReadable: true,
      status: 200,
      responseBody: batchBody("CrPj1", [freshId, "New Project"]),
      completed: true,
      ...overrides
    });

    // Positive shapes
    expect(
      isProjectCreationAuthoritativelyVerified({
        candidateProjectId: freshId,
        clickedNew: true,
        startPathname: "/",
        records: [baseRec()]
      })
    ).toBe(true);
    expect(
      isProjectCreationAuthoritativelyVerified({
        candidateProjectId: freshId.toUpperCase(),
        clickedNew: true,
        startPathname: "/",
        records: [baseRec({ responseBody: batchBody("CrPj1", [[freshId, "New Project"]]) })]
      })
    ).toBe(true);
    expect(
      isProjectCreationAuthoritativelyVerified({
        candidateProjectId: freshId,
        clickedNew: true,
        startPathname: "/",
        records: [
          baseRec({
            url: "https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=Zzl0ze%2CCrPj1",
            responseBody:
              `)]}'\n\n200\n${JSON.stringify([
                ["wrb.fr", "Zzl0ze", JSON.stringify([[[listedId, "Existing"]]]), null, null, null, "generic"],
                ["wrb.fr", "CrPj1", JSON.stringify([freshId, "Created"]), null, null, null, "generic"]
              ])}\n`
          })
        ],
        listedBeforeIds: [listedId]
      })
    ).toBe(true);
    expect(
      isProjectCreationAuthoritativelyVerified({
        candidateProjectId: freshId,
        clickedNew: true,
        startPathname: "/",
        records: [
          baseRec({
            url: "https://flow.google.com/api/trpc/project.createProject",
            requestBody: '{"json":{"projectTitle":"Untitled"}}',
            responseBody: JSON.stringify({ result: { data: { json: { projectId: freshId } } } })
          })
        ]
      })
    ).toBe(true);
    expect(
      isProjectCreationAuthoritativelyVerified({
        candidateProjectId: freshId,
        clickedNew: true,
        startPathname: "/",
        records: [
          baseRec({
            url: "https://flow.google.com/v1/projects",
            requestBody: '{"title":"Untitled"}',
            responseBody: JSON.stringify({ id: freshId })
          })
        ]
      })
    ).toBe(true);

    // Negative / fail-closed cases
    expect(
      isProjectCreationAuthoritativelyVerified({
        candidateProjectId: freshId,
        clickedNew: false,
        startPathname: "/",
        records: [baseRec()]
      })
    ).toBe(false);
    expect(
      isProjectCreationAuthoritativelyVerified({
        candidateProjectId: freshId,
        clickedNew: true,
        startPathname: "/",
        records: [baseRec()],
        listedBeforeIds: [freshId]
      })
    ).toBe(false);
    expect(
      isProjectCreationAuthoritativelyVerified({
        candidateProjectId: freshId,
        clickedNew: true,
        startPathname: "/",
        records: [baseRec({ sentPathname: `/project/${freshId}` })]
      })
    ).toBe(false);
    expect(
      isProjectCreationAuthoritativelyVerified({
        candidateProjectId: freshId,
        clickedNew: true,
        startPathname: "/",
        records: [baseRec({ method: "GET" })]
      })
    ).toBe(false);
    expect(
      isProjectCreationAuthoritativelyVerified({
        candidateProjectId: freshId,
        clickedNew: true,
        startPathname: "/",
        records: [baseRec({ status: 500 })]
      })
    ).toBe(false);
    expect(
      isProjectCreationAuthoritativelyVerified({
        candidateProjectId: freshId,
        clickedNew: true,
        startPathname: "/",
        records: [baseRec({ responseBody: batchBody("CrPj1", [freshId], [7, "PERMISSION_DENIED"]) })]
      })
    ).toBe(false);
    expect(
      isProjectCreationAuthoritativelyVerified({
        candidateProjectId: freshId,
        clickedNew: true,
        startPathname: "/",
        records: [baseRec({ url: "https://evil.example/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=CrPj1" })]
      })
    ).toBe(false);
    // Request body containing candidate (raw, %2D encoded, or \u002d escaped) -> rejected!
    expect(
      isProjectCreationAuthoritativelyVerified({
        candidateProjectId: freshId,
        clickedNew: true,
        startPathname: "/",
        records: [baseRec({ requestBody: `f.req=[[["CrPj1","[\\"${freshId}\\"]"]]]` })]
      })
    ).toBe(false);
    expect(
      isProjectCreationAuthoritativelyVerified({
        candidateProjectId: freshId,
        clickedNew: true,
        startPathname: "/",
        records: [baseRec({ requestBody: `f.req=${freshId.replace(/-/g, "%252D")}` })]
      })
    ).toBe(false);
    expect(
      isProjectCreationAuthoritativelyVerified({
        candidateProjectId: freshId,
        clickedNew: true,
        startPathname: "/",
        records: [baseRec({ requestBody: `f.req="${freshId.replace(/-/g, "\\u002d")}"` })]
      })
    ).toBe(false);
    // Unreadable or truncated request/response bodies -> fail closed!
    expect(
      isProjectCreationAuthoritativelyVerified({
        candidateProjectId: freshId,
        clickedNew: true,
        startPathname: "/",
        records: [baseRec({ requestBodyReadable: false })]
      })
    ).toBe(false);
    expect(
      isProjectCreationAuthoritativelyVerified({
        candidateProjectId: freshId,
        clickedNew: true,
        startPathname: "/",
        records: [baseRec({ requestBodyTruncated: true })]
      })
    ).toBe(false);
    expect(
      isProjectCreationAuthoritativelyVerified({
        candidateProjectId: freshId,
        clickedNew: true,
        startPathname: "/",
        records: [baseRec({ truncated: true })]
      })
    ).toBe(false);
    expect(
      isProjectCreationAuthoritativelyVerified({
        candidateProjectId: freshId,
        clickedNew: true,
        startPathname: "/",
        records: [baseRec({ completed: false })]
      })
    ).toBe(false);
    // Known non-create RPCs (Zzl0ze, as29s, maseQ) -> rejected!
    for (const nonCreateRpc of ["Zzl0ze", FLOW_AGENT_CONTRACT.mediaRpcId, FLOW_AGENT_CONTRACT.uploadRpcId]) {
      expect(
        isProjectCreationAuthoritativelyVerified({
          candidateProjectId: freshId,
          clickedNew: true,
          startPathname: "/",
          records: [
            baseRec({
              url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${nonCreateRpc}`,
              responseBody: batchBody(nonCreateRpc, [freshId, "Not create"])
            })
          ]
        })
      ).toBe(false);
    }
    // Depth-3 list response, multi-project list, flat UUID list, duplicate RPC frames, and JSON list wrapper -> rejected!
    expect(
      isProjectCreationAuthoritativelyVerified({
        candidateProjectId: freshId,
        clickedNew: true,
        startPathname: "/",
        records: [baseRec({ responseBody: batchBody("CrPj1", [[[freshId, "Old"]]]) })]
      })
    ).toBe(false);
    expect(
      isProjectCreationAuthoritativelyVerified({
        candidateProjectId: freshId,
        clickedNew: true,
        startPathname: "/",
        records: [baseRec({ responseBody: batchBody("CrPj1", [[freshId, "A"], [otherId, "B"]]) })]
      })
    ).toBe(false);
    expect(
      isProjectCreationAuthoritativelyVerified({
        candidateProjectId: freshId,
        clickedNew: true,
        startPathname: "/",
        records: [baseRec({ responseBody: batchBody("CrPj1", [freshId, otherId]) })]
      })
    ).toBe(false);
    expect(
      isProjectCreationAuthoritativelyVerified({
        candidateProjectId: freshId,
        clickedNew: true,
        startPathname: "/",
        records: [
          baseRec({
            responseBody:
              `)]}'\n\n200\n${JSON.stringify([
                ["wrb.fr", "CrPj1", JSON.stringify([freshId, "A"]), null, null, null, "generic"],
                ["wrb.fr", "CrPj1", JSON.stringify([otherId, "B"]), null, null, null, "generic"]
              ])}\n`
          })
        ]
      })
    ).toBe(false);
    expect(
      isProjectCreationAuthoritativelyVerified({
        candidateProjectId: freshId,
        clickedNew: true,
        startPathname: "/",
        records: [
          baseRec({
            url: "https://flow.google.com/v1/projects",
            responseBody: JSON.stringify({ projects: [{ id: freshId }] })
          })
        ]
      })
    ).toBe(false);
    // Payload containing a listed existing project ID -> rejected!
    expect(
      isProjectCreationAuthoritativelyVerified({
        candidateProjectId: freshId,
        clickedNew: true,
        startPathname: "/",
        records: [baseRec({ responseBody: batchBody("CrPj1", [freshId, listedId]) })],
        listedBeforeIds: [listedId]
      })
    ).toBe(false);
  });

  // F2 (Round 3): preserve generated mediaIds from chunk 1 even when 0 downloads succeeded and chunk 2 hits a terminal blocker
  it("preserves chunk 1 generated mediaIds with zero completed downloads when chunk 2 hits a terminal blocker (F2)", async () => {
    const tab = makeAgentTab();
    setGoogleFlowTab(tab);
    const provider = new GoogleFlowProvider();
    const directSpy = vi.spyOn(
      provider as unknown as { runDirectImageGeneration: (...args: unknown[]) => Promise<Uint8Array> },
      "runDirectImageGeneration"
    );

    let chunkCall = 0;
    const prepSpy = vi
      .spyOn(FlowAgentClient.prototype, "prepareAndSubmitBatch")
      .mockImplementation(async (req) => {
        chunkCall += 1;
        if (chunkCall === 2) {
          throw new FlowAgentError("FLOW_CHALLENGE_DETECTED", "probe", "CAPTCHA before chunk 2");
        }
        req.onSubmitted?.();
        return makePreparedStub(req);
      });
    const obsSpy = vi
      .spyOn(FlowAgentClient.prototype, "observeAndDownloadBatch")
      .mockImplementationOnce(async (prepared) => ({
        batchTag: prepared.composed.batchTag,
        projectId: prepared.projectId,
        flowBuildLabel: prepared.flowBuildLabel,
        uploadedReferences: [],
        items: prepared.request.items.map((item, idx) => ({
          itemIndex: idx,
          itemId: item.id ?? `item-${idx + 1}`,
          requestedPrompt: item.prompt,
          expectedReferenceMediaIds: [],
          status: "failed",
          matchConfidence: "exact-marker",
          mediaId: `c1-undownloaded-${idx + 1}`,
          workflowId: `wf-${idx + 1}`,
          generatedPrompt: item.prompt,
          observedReferenceMediaIds: [],
          referenceMismatch: false,
          downloadUrl: `https://lh3.googleusercontent.com/asb/UD_${idx + 1}=s0`,
          errorMessage: "CDN 503 on download"
        })),
        unexpectedMediaIds: [],
        warnings: []
      }));

    try {
      const items25 = Array.from({ length: 25 }, (_, i) => ({ id: `s-${i + 1}`, prompt: `Shot ${i + 1}` }));
      const outcomes = await provider.generateImageBatch(items25, {
        modelId: "nano-banana-3",
        fallbackToDirect: true
      });
      expect(outcomes).toHaveLength(25);
      expect(chunkCall).toBe(2);
      for (let i = 0; i < 24; i += 1) {
        expect(outcomes[i]).toMatchObject({
          index: i,
          ok: false,
          mediaId: `c1-undownloaded-${i + 1}`,
          via: "agent-batch"
        });
      }
      expect(outcomes[24]).toMatchObject({ index: 24, ok: false, mediaId: null, via: "agent-batch" });
      expect(outcomes[24]!.errorCause).toBeInstanceOf(FlowAgentError);
      expect(directSpy).not.toHaveBeenCalled();
    } finally {
      prepSpy.mockRestore();
      obsSpy.mockRestore();
      directSpy.mockRestore();
    }
  });

  // F18 (Round 3): failed locked confirmation restoration quarantines ordinary batches and never performs unlocked restore clicks
  it("quarantines ordinary submissions without unlocked restore clicks when locked confirmation restoration fails (F18)", async () => {
    const neverProjects = new Set<string>();
    let restoreBlocked = true;
    const timeline: string[] = [];

    setGoogleFlowTabFactory((slot) =>
      makeStatefulConfirmTab(slot, { neverProjects, timeline, isRestoreBlocked: () => restoreBlocked })
    );
    const provider = new GoogleFlowProvider();

    // Batch A opts in; restoration fails under lock -> Batch A STILL completes its already-submitted download,
    // and ZERO unlocked restore clicks occur after download!
    const batchA = provider.generateImageBatch([{ prompt: "Opted-in shot" }], {
      modelId: "nano-banana-3",
      allowDisableConfirmation: true,
      fallbackToDirect: false
    });
    // Batch B runs concurrently in its own project WITHOUT opt-in -> that project is still on Always, so it refuses.
    const batchB = provider.generateImageBatch([{ prompt: "Ordinary shot" }], {
      modelId: "nano-banana-3",
      allowDisableConfirmation: false,
      fallbackToDirect: false
    });
    const settledAB = Promise.allSettled([batchA, batchB]);
    await vi.runAllTimersAsync();
    const [resA, resB] = await settledAB;

    expect(resA.status).toBe("fulfilled");
    expect((resA as PromiseFulfilledResult<Awaited<typeof batchA>>).value[0]!.ok).toBe(true);
    expect(resB.status).toBe("rejected");
    expect((resB as PromiseRejectedResult).reason).toBeInstanceOf(FlowAgentError);
    expect(((resB as PromiseRejectedResult).reason as FlowAgentError).code).toBe("FLOW_CHALLENGE_DETECTED");
    expect(timeline.includes("slot-1:submit")).toBe(false);
    // The unrestored project is slot 0's. Slot 1's project must not be touched for it.
    expect([...neverProjects]).toEqual([confirmProjectId(1)]);
    expect(timeline.some((ev) => ev.startsWith("slot-1:restore-always"))).toBe(false);
    // Slot 0 must NOT perform any unlocked restore clicks after its download!
    const slot0DownloadIdx = timeline.indexOf("slot-0:download");
    expect(slot0DownloadIdx).toBeGreaterThan(-1);
    expect(
      timeline.slice(slot0DownloadIdx + 1).some((ev) => ev.startsWith("slot-0:restore-always"))
    ).toBe(false);

    // Once UI recovers, the next ordinary batch in that project reconciles Always under lock.
    restoreBlocked = false;
    const batchC = provider.generateImageBatch([{ prompt: "After recovery" }], {
      modelId: "nano-banana-3",
      allowDisableConfirmation: false,
      fallbackToDirect: false
    });
    const settledC = Promise.allSettled([batchC]);
    await vi.runAllTimersAsync();
    const [resC] = await settledC;
    expect(resC.status).toBe("rejected");
    expect(((resC as PromiseRejectedResult).reason as FlowAgentError).code).toBe("FLOW_CHALLENGE_DETECTED");
    expect(neverProjects.size).toBe(0);
  });

  // F18 (Round 4): malformed confirmation radio state (neither checked) refuses mutation; null previousConfirm still arms quarantine
  it("refuses to mutate indeterminate confirmation radios and still quarantines when confirmRestorationPending has null previousConfirm (F18)", async () => {
    let neverClicks = 0;
    let submitClicks = 0;
    const projectId = "00000000-0000-4000-8000-000000000201";
    const malformedTab: ExtensionTab = {
      async navigate() {
        return undefined;
      },
      async download() {
        return PNG;
      },
      async clickAt(x: number, y: number) {
        if (x === 940 && y === 448) neverClicks += 1;
        if (x === 1071 && y === 840) submitClicks += 1;
      },
      async evaluate(expr: string) {
        if (expr.includes("nt:flow:status")) {
          return { href: `https://flow.google.com/project/${projectId}`, pathname: `/project/${projectId}`, signedIn: true, firstProjectHref: null, projectHrefs: [], hasNewProjectButton: false };
        }
        if (expr.includes("nt:flow:agent-ready")) return true;
        if (expr.includes("nt:flow:check-block")) return { captcha: false, dialog: null, snackbar: null };
        if (expr.includes("nt:flow-agent:probe")) {
          return {
            href: `https://flow.google.com/project/${projectId}`,
            hostname: "flow.google.com",
            pathname: `/project/${projectId}`,
            signedIn: true,
            flowBuildLabel: "b1",
            captchaVisible: false,
            blockingDialog: null,
            snackbar: null,
            selectors: { composerRoot: true, editor: true, addButton: true, settingsButton: true, submitOrStopButton: true },
            editorPlaceholder: "Describe",
            legacyAgentSwitchPresent: false,
            isStreaming: false,
            composerText: "",
            ingredientCount: 0,
            unexpectedCards: []
          };
        }
        if (expr.includes("nt:flow-agent:install-observer")) return { installed: true, seq: 0, buildLabel: "b1" };
        if (expr.includes("nt:flow-agent:release-observer")) return true;
        if (expr.includes("nt:flow-agent:dialog-guard")) return { captchaVisible: false, blockingDialog: null };
        if (expr.includes("nt:flow-agent:close-add-menu")) return false;
        if (expr.includes("nt:flow-agent:settings-btn")) return { x: 1000, y: 840, expanded: false };
        if (expr.includes("nt:flow-agent:read-popover")) {
          // Neither Always nor Never has aria-checked="true"!
          return {
            opened: true,
            confirmButtons: [
              { label: "Always info", checked: false, x: 746, y: 448 },
              { label: "Never info", checked: false, x: 940, y: 448 }
            ],
            defaultsRow: { text: "Image defaults Nano Banana 3, 16:9, 1 output", x: 843, y: 525 },
            modeOptions: []
          };
        }
        return true;
      }
    };

    setGoogleFlowTab(malformedTab);
    const provider = new GoogleFlowProvider();
    const directSpy = vi.spyOn(
      provider as unknown as { runDirectImageGeneration: (...args: unknown[]) => Promise<Uint8Array> },
      "runDirectImageGeneration"
    );
    const p1 = provider.generateImageBatch([{ prompt: "Malformed radio test" }], {
      modelId: "nano-banana-3",
      allowDisableConfirmation: true,
      fallbackToDirect: true
    });
    const settled1 = Promise.allSettled([p1]);
    await vi.runAllTimersAsync();
    const [r1] = await settled1;
    expect(r1.status).toBe("rejected");
    expect((r1 as PromiseRejectedResult).reason).toBeInstanceOf(FlowAgentError);
    expect(((r1 as PromiseRejectedResult).reason as FlowAgentError).code).toBe("PRECONDITION_FAILED");
    expect(neverClicks).toBe(0);
    expect(submitClicks).toBe(0);
    expect(directSpy).not.toHaveBeenCalled();
    directSpy.mockRestore();

    // Also verify conservative quarantine when confirmRestorationPending=true with previousConfirm=null.
    const qProjectId = "00000000-0000-4000-8000-000000000202";
    const tab2 = makeAgentTab({ projectPath: `/project/${qProjectId}` });
    setGoogleFlowTab(tab2);
    const prepSpy = vi.spyOn(FlowAgentClient.prototype, "prepareAndSubmitBatch").mockImplementationOnce(async (req) => {
      req.onSubmitted?.();
      return {
        ...makePreparedStub(req, qProjectId),
        settingsChange: { previousConfirm: null, changedConfirm: true },
        confirmRestorationPending: true
      };
    });
    const obsSpy = vi.spyOn(FlowAgentClient.prototype, "observeAndDownloadBatch").mockImplementationOnce(async (prepared) => ({
      batchTag: prepared.composed.batchTag,
      projectId: prepared.projectId,
      flowBuildLabel: prepared.flowBuildLabel,
      uploadedReferences: [],
      items: prepared.request.items.map((item, idx) => ({
        itemIndex: idx,
        itemId: item.id ?? `item-${idx + 1}`,
        requestedPrompt: item.prompt,
        expectedReferenceMediaIds: [],
        status: "succeeded",
        matchConfidence: "exact-marker",
        mediaId: `m-q-${idx + 1}`,
        workflowId: `w-${idx + 1}`,
        generatedPrompt: item.prompt,
        observedReferenceMediaIds: [],
        referenceMismatch: false,
        downloadUrl: "https://lh3.googleusercontent.com/asb/Q=s0",
        errorMessage: null,
        bytes: PNG,
        mimeType: "image/png"
      })),
      unexpectedMediaIds: [],
      warnings: []
    }));
    const restoreSpy = vi.spyOn(FlowAgentClient.prototype, "restoreSettings").mockResolvedValueOnce(false);
    try {
      const okRes = await provider.generateImageBatch([{ prompt: "Arms quarantine" }], {
        modelId: "nano-banana-3",
        allowDisableConfirmation: true,
        fallbackToDirect: false
      });
      expect(okRes[0]!.ok).toBe(true);

      // Next ordinary batch MUST reconcile under lock and block with FLOW_CHALLENGE_DETECTED when restore returns false!
      const blocked = provider.generateImageBatch([{ prompt: "Ordinary after null-prev quarantine" }], {
        modelId: "nano-banana-3",
        allowDisableConfirmation: false,
        fallbackToDirect: false
      });
      const settledBlocked = Promise.allSettled([blocked]);
      await vi.runAllTimersAsync();
      const [rb] = await settledBlocked;
      expect(rb.status).toBe("rejected");
      expect((rb as PromiseRejectedResult).reason).toBeInstanceOf(FlowAgentError);
      expect(((rb as PromiseRejectedResult).reason as FlowAgentError).code).toBe("FLOW_CHALLENGE_DETECTED");
      expect(restoreSpy).toHaveBeenCalledWith(
        { previousConfirm: "always", changedConfirm: true },
        { expectedProjectId: qProjectId }
      );
    } finally {
      prepSpy.mockRestore();
      obsSpy.mockRestore();
      restoreSpy.mockRestore();
    }
  });

  // F23: cancellation mid-upload + stream drift preserves B's mediaId on B and never attributes it to cancelled A
  it("never attributes sibling B's generated mediaId to cancelled shot A on partial stream drift errors (F23)", async () => {
    const tab = makeAgentTab();
    setGoogleFlowTab(tab);
    const provider = new GoogleFlowProvider();
    const abortA = new AbortController();

    const prepSpy = vi.spyOn(FlowAgentClient.prototype, "prepareAndSubmitBatch").mockImplementationOnce(async (req) => {
      // Simulate A cancelling mid-upload (after provider acquired submit lock and passed [A, B]).
      abortA.abort(new Error("A cancelled mid-upload"));
      req.onSubmitted?.();
      return { ...makePreparedStub(req), activeItemIndexMap: [1] };
    });
    // Even if a compacted [B]-only partialItems array reaches provider (or expanded [A, B]),
    // provider itemId validation guarantees B's mediaId lands ONLY on shot-B and NEVER on shot-A!
    const obsSpy = vi.spyOn(FlowAgentClient.prototype, "observeAndDownloadBatch").mockRejectedValueOnce(
      new FlowAgentError("FLOW_STREAM_CHANGED", "observe", "Stream drift during observation", {
        submitted: true,
        partialItems: [
          {
            itemIndex: 0,
            itemId: "shot-B",
            requestedPrompt: "Shot B",
            expectedReferenceMediaIds: [],
            status: "succeeded",
            matchConfidence: "exact-marker",
            mediaId: "media-for-B",
            workflowId: "wf-B",
            generatedPrompt: "Shot B",
            observedReferenceMediaIds: [],
            referenceMismatch: false,
            downloadUrl: "https://lh3.googleusercontent.com/asb/B=s0",
            errorMessage: null
          }
        ]
      })
    );

    try {
      const outcomes = await provider.generateImageBatch(
        [
          { id: "shot-A", prompt: "Shot A", signal: abortA.signal },
          { id: "shot-B", prompt: "Shot B" }
        ],
        { modelId: "nano-banana-3", fallbackToDirect: true }
      );
      expect(outcomes).toHaveLength(2);
      expect(outcomes[0]).toMatchObject({ index: 0, id: "shot-A", ok: false, mediaId: null });
      expect(outcomes[1]).toMatchObject({ index: 1, id: "shot-B", ok: false, mediaId: "media-for-B" });
    } finally {
      prepSpy.mockRestore();
      obsSpy.mockRestore();
    }
  });

  // F2 (Round 4): transport AbortError during download preserves completed sibling bytes and remaining mediaIds without direct fallback
  it("preserves completed bytes and remaining mediaIds when a download throws a transport AbortError (F2)", async () => {
    const tab = makeAgentTab();
    setGoogleFlowTab(tab);
    const provider = new GoogleFlowProvider();
    const directSpy = vi.spyOn(
      provider as unknown as { runDirectImageGeneration: (...args: unknown[]) => Promise<Uint8Array> },
      "runDirectImageGeneration"
    );
    const prepSpy = vi.spyOn(FlowAgentClient.prototype, "prepareAndSubmitBatch").mockImplementationOnce(async (req) => {
      req.onSubmitted?.();
      return makePreparedStub(req);
    });
    const obsSpy = vi.spyOn(FlowAgentClient.prototype, "observeAndDownloadBatch").mockRejectedValueOnce(
      new FlowAgentError("POSTCONDITION_FAILED", "download", "Download transport aborted", {
        submitted: true,
        partialItems: [
          {
            itemIndex: 0,
            itemId: "item-1",
            requestedPrompt: "Shot 1",
            expectedReferenceMediaIds: [],
            status: "succeeded",
            matchConfidence: "exact-marker",
            mediaId: "ta-media-1",
            workflowId: "wf-1",
            generatedPrompt: "Shot 1",
            observedReferenceMediaIds: [],
            referenceMismatch: false,
            downloadUrl: "https://lh3.googleusercontent.com/asb/TA1=s0",
            errorMessage: null,
            bytes: PNG,
            mimeType: "image/png"
          },
          {
            itemIndex: 1,
            itemId: "item-2",
            requestedPrompt: "Shot 2",
            expectedReferenceMediaIds: [],
            status: "failed",
            matchConfidence: "exact-marker",
            mediaId: "ta-media-2",
            workflowId: "wf-2",
            generatedPrompt: "Shot 2",
            observedReferenceMediaIds: [],
            referenceMismatch: false,
            downloadUrl: "https://lh3.googleusercontent.com/asb/TA2=s0",
            errorMessage: "Download transport aborted"
          }
        ]
      })
    );
    try {
      const outcomes = await provider.generateImageBatch(
        [{ prompt: "Shot 1" }, { prompt: "Shot 2" }],
        { modelId: "nano-banana-3", fallbackToDirect: true }
      );
      expect(outcomes[0]).toMatchObject({ ok: true, bytes: PNG, mediaId: "ta-media-1" });
      expect(outcomes[1]).toMatchObject({ ok: false, mediaId: "ta-media-2" });
      expect(directSpy).not.toHaveBeenCalled();
    } finally {
      prepSpy.mockRestore();
      obsSpy.mockRestore();
      directSpy.mockRestore();
    }
  });

  // F18 (Round 5): missing Never, missing both controls, and both-checked during restore never trigger direct fallback or clear quarantine
  it("never falls back to direct mode on missing confirmation controls and keeps quarantine when both radios stay checked (F18)", async () => {
    const projectId = "00000000-0000-4000-8000-000000000301";
    const makePopoverTab = (confirmButtons: { label: string; checked: boolean; x: number; y: number }[]): ExtensionTab => ({
      async navigate() {
        return undefined;
      },
      async download() {
        return PNG;
      },
      async clickAt() {
        return undefined;
      },
      async evaluate(expr: string) {
        if (expr.includes("nt:flow:status")) {
          return { href: `https://flow.google.com/project/${projectId}`, pathname: `/project/${projectId}`, signedIn: true, firstProjectHref: null, projectHrefs: [], hasNewProjectButton: false };
        }
        if (expr.includes("nt:flow:agent-ready")) return true;
        if (expr.includes("nt:flow:check-block")) return { captcha: false, dialog: null, snackbar: null };
        if (expr.includes("nt:flow-agent:probe")) {
          return {
            href: `https://flow.google.com/project/${projectId}`,
            hostname: "flow.google.com",
            pathname: `/project/${projectId}`,
            signedIn: true,
            flowBuildLabel: "b1",
            captchaVisible: false,
            blockingDialog: null,
            snackbar: null,
            selectors: { composerRoot: true, editor: true, addButton: true, settingsButton: true, submitOrStopButton: true },
            editorPlaceholder: "Describe",
            legacyAgentSwitchPresent: false,
            isStreaming: false,
            composerText: "",
            ingredientCount: 0,
            unexpectedCards: []
          };
        }
        if (expr.includes("nt:flow-agent:install-observer")) return { installed: true, seq: 0, buildLabel: "b1" };
        if (expr.includes("nt:flow-agent:release-observer")) return true;
        if (expr.includes("nt:flow-agent:dialog-guard")) return { captchaVisible: false, blockingDialog: null };
        if (expr.includes("nt:flow-agent:close-add-menu")) return false;
        if (expr.includes("nt:flow-agent:settings-btn")) return { x: 1000, y: 840, expanded: false };
        if (expr.includes("nt:flow-agent:read-popover")) {
          return {
            opened: true,
            confirmButtons,
            defaultsRow: { text: "Image defaults Nano Banana 3, 16:9, 1 output", x: 843, y: 525 },
            modeOptions: []
          };
        }
        return true;
      }
    });

    const provider = new GoogleFlowProvider();
    const directSpy = vi.spyOn(
      provider as unknown as { runDirectImageGeneration: (...args: unknown[]) => Promise<Uint8Array> },
      "runDirectImageGeneration"
    );

    try {
      for (const buttons of [
        [{ label: "Always info", checked: true, x: 746, y: 448 }], // Missing Never
        [] // Missing both controls
      ]) {
        setGoogleFlowTab(makePopoverTab(buttons));
        const p = provider.generateImageBatch([{ prompt: "Missing confirm control" }], {
          modelId: "nano-banana-3",
          allowDisableConfirmation: true,
          fallbackToDirect: true
        });
        const settled = Promise.allSettled([p]);
        await vi.runAllTimersAsync();
        const [res] = await settled;
        expect(res.status).toBe("rejected");
        expect((res as PromiseRejectedResult).reason).toBeInstanceOf(FlowAgentError);
        expect(((res as PromiseRejectedResult).reason as FlowAgentError).code).toBe("PRECONDITION_FAILED");
        expect(directSpy).not.toHaveBeenCalled();
      }
    } finally {
      directSpy.mockRestore();
    }
  });

  // F27: project switch during preparation fails with PRECONDITION_FAILED, zero submit clicks, and zero direct fallbacks
  it("aborts with PRECONDITION_FAILED, zero submit clicks, and zero direct fallbacks when project switches before submit (F27)", async () => {
    const initialProject = "00000000-0000-4000-8000-000000000401";
    const switchedProject = "00000000-0000-4000-8000-000000000402";
    let submitClicks = 0;
    let submitRectChecked = false;
    let lastPasted = "";
    const tab: ExtensionTab = {
      async navigate() {
        return undefined;
      },
      async download() {
        return PNG;
      },
      async clickAt(x: number, y: number) {
        if (x === 1071 && y === 840) submitClicks += 1;
      },
      async evaluate(expr: string) {
        if (expr.includes("nt:flow:status")) {
          return { href: `https://flow.google.com/project/${initialProject}`, pathname: `/project/${initialProject}`, signedIn: true, firstProjectHref: null, projectHrefs: [], hasNewProjectButton: false };
        }
        if (expr.includes("nt:flow:agent-ready")) return true;
        if (expr.includes("nt:flow:check-block")) return { captcha: false, dialog: null, snackbar: null };
        if (expr.includes("nt:flow-agent:probe")) {
          return {
            href: `https://flow.google.com/project/${initialProject}`,
            hostname: "flow.google.com",
            pathname: `/project/${initialProject}`,
            signedIn: true,
            flowBuildLabel: "b1",
            captchaVisible: false,
            blockingDialog: null,
            snackbar: null,
            selectors: { composerRoot: true, editor: true, addButton: true, settingsButton: true, submitOrStopButton: true },
            editorPlaceholder: "Describe",
            legacyAgentSwitchPresent: false,
            isStreaming: false,
            composerText: "",
            ingredientCount: 0,
            unexpectedCards: []
          };
        }
        if (expr.includes("nt:flow-agent:install-observer")) return { installed: true, seq: 0, buildLabel: "b1" };
        if (expr.includes("nt:flow-agent:release-observer")) return true;
        if (expr.includes("nt:flow-agent:read-observer")) return { installed: true, buildLabel: "b1", records: [], activeStreams: 0 };
        if (expr.includes("nt:flow-agent:dialog-guard")) return { captchaVisible: false, blockingDialog: null };
        if (expr.includes("nt:flow-agent:close-add-menu")) return false;
        if (expr.includes("nt:flow-agent:settings-btn")) return { x: 1000, y: 840, expanded: false };
        if (expr.includes("nt:flow-agent:read-popover")) {
          return {
            opened: true,
            confirmButtons: [
              { label: "Always info", checked: false, x: 746, y: 448 },
              { label: "Never info", checked: true, x: 940, y: 448 }
            ],
            defaultsRow: { text: "Image defaults Nano Banana 3, 16:9, 1 output", x: 843, y: 525 },
            modeOptions: []
          };
        }
        if (expr.includes("nt:flow-agent:read-defaults-dlg")) {
          return {
            opened: true,
            unexpectedDialog: null,
            radios: [
              { text: "Nano Banana 3", checked: true, x: 650, y: 350 },
              { text: "x1", checked: true, x: 594, y: 574 }
            ],
            aspectTrigger: { aria: "Aspect ratio: 16:9", text: "16:9", x: 718, y: 505 },
            closeBtn: { x: 884, y: 199 }
          };
        }
        if (expr.includes("nt:flow-agent:verify-x1")) return true;
        if (expr.includes("nt:flow-agent:verify-dlg-closed")) return { stillOpen: false, unexpectedDialog: null };
        if (expr.includes("nt:flow-agent:compose-batch")) {
          const plainM = /dt\.setData\("text\/plain", ("(?:\\.|[^"\\])*")\)/.exec(expr);
          const plainText = plainM ? (JSON.parse(plainM[1]!) as string) : expr;
          lastPasted = plainText.replace(/\s+/g, " ").trim();
          return { editorFound: true, isStreaming: false, existingTextLength: 0 };
        }
        if (expr.includes("nt:flow-agent:verify-compose")) {
          return { editorFound: true, chips: [], submitDisabled: false, editorTextLength: lastPasted.length || 100, normalizedText: lastPasted };
        }
        if (expr.includes("nt:flow-agent:submit-rect")) {
          submitRectChecked = true;
          // Tab switched to another project right before click!
          return { x: 0, y: 0, disabled: true, isStreaming: false, projectMismatch: true, liveProjectId: switchedProject };
        }
        return true;
      }
    };

    setGoogleFlowTab(tab);
    const provider = new GoogleFlowProvider();
    const directSpy = vi.spyOn(
      provider as unknown as { runDirectImageGeneration: (...args: unknown[]) => Promise<Uint8Array> },
      "runDirectImageGeneration"
    );
    try {
      const p = provider.generateImageBatch([{ prompt: "Project switch test" }], {
        modelId: "nano-banana-3",
        fallbackToDirect: true
      });
      const settled = Promise.allSettled([p]);
      await vi.runAllTimersAsync();
      const [res] = await settled;
      expect(res.status).toBe("rejected");
      expect((res as PromiseRejectedResult).reason).toBeInstanceOf(FlowAgentError);
      expect(((res as PromiseRejectedResult).reason as FlowAgentError).code).toBe("PRECONDITION_FAILED");
      expect(submitRectChecked).toBe(true);
      expect(submitClicks).toBe(0);
      expect(directSpy).not.toHaveBeenCalled();
    } finally {
      directSpy.mockRestore();
    }
  });

  // F18 (Round 6): opened popover with confirmButtons: [] AND defaultsRow: null rejects with PRECONDITION_FAILED and 0 direct fallback calls
  it("fails with PRECONDITION_FAILED and zero direct fallbacks when settings popover opens with missing confirmButtons and null defaultsRow (F18)", async () => {
    const projectId = "00000000-0000-4000-8000-000000000501";
    const tab: ExtensionTab = {
      async navigate() {
        return undefined;
      },
      async download() {
        return PNG;
      },
      async clickAt() {
        return undefined;
      },
      async evaluate(expr: string) {
        if (expr.includes("nt:flow:status")) {
          return { href: `https://flow.google.com/project/${projectId}`, pathname: `/project/${projectId}`, signedIn: true, firstProjectHref: null, projectHrefs: [], hasNewProjectButton: false };
        }
        if (expr.includes("nt:flow:agent-ready")) return true;
        if (expr.includes("nt:flow:check-block")) return { captcha: false, dialog: null, snackbar: null };
        if (expr.includes("nt:flow-agent:probe")) {
          return {
            href: `https://flow.google.com/project/${projectId}`,
            hostname: "flow.google.com",
            pathname: `/project/${projectId}`,
            signedIn: true,
            flowBuildLabel: "b1",
            captchaVisible: false,
            blockingDialog: null,
            snackbar: null,
            selectors: { composerRoot: true, editor: true, addButton: true, settingsButton: true, submitOrStopButton: true },
            editorPlaceholder: "Describe",
            legacyAgentSwitchPresent: false,
            isStreaming: false,
            composerText: "",
            ingredientCount: 0,
            unexpectedCards: []
          };
        }
        if (expr.includes("nt:flow-agent:install-observer")) return { installed: true, seq: 0, buildLabel: "b1" };
        if (expr.includes("nt:flow-agent:release-observer")) return true;
        if (expr.includes("nt:flow-agent:dialog-guard")) return { captchaVisible: false, blockingDialog: null };
        if (expr.includes("nt:flow-agent:close-add-menu")) return false;
        if (expr.includes("nt:flow-agent:settings-btn")) return { x: 1000, y: 840, expanded: false };
        if (expr.includes("nt:flow-agent:read-popover")) {
          return {
            opened: true,
            confirmButtons: [],
            defaultsRow: null,
            modeOptions: []
          };
        }
        return true;
      }
    };

    setGoogleFlowTab(tab);
    const provider = new GoogleFlowProvider();
    const directSpy = vi.spyOn(
      provider as unknown as { runDirectImageGeneration: (...args: unknown[]) => Promise<Uint8Array> },
      "runDirectImageGeneration"
    );
    try {
      const p = provider.generateImageBatch([{ prompt: "Missing confirm and defaultsRow" }], {
        modelId: "nano-banana-3",
        allowDisableConfirmation: true,
        fallbackToDirect: true
      });
      const settled = Promise.allSettled([p]);
      await vi.runAllTimersAsync();
      const [res] = await settled;
      expect(res.status).toBe("rejected");
      expect((res as PromiseRejectedResult).reason).toBeInstanceOf(FlowAgentError);
      expect(((res as PromiseRejectedResult).reason as FlowAgentError).code).toBe("PRECONDITION_FAILED");
      expect(directSpy).not.toHaveBeenCalled();
    } finally {
      directSpy.mockRestore();
    }
  });

  // F27 (Round 6): project switch combined with missing editor/submit selectors during submit probe -> PRECONDITION_FAILED, 0 clicks, 0 direct fallbacks
  it("fails with PRECONDITION_FAILED and zero direct fallbacks when project switches onto a page with missing composer selectors (F27)", async () => {
    const initialProject = "00000000-0000-4000-8000-000000000601";
    const switchedProject = "00000000-0000-4000-8000-000000000602";
    let probeCalls = 0;
    let submitClicks = 0;
    let lastPasted = "";
    const tab: ExtensionTab = {
      async navigate() {
        return undefined;
      },
      async download() {
        return PNG;
      },
      async clickAt(x: number, y: number) {
        if (x === 1071 && y === 840) submitClicks += 1;
      },
      async evaluate(expr: string) {
        if (expr.includes("nt:flow:status")) {
          return { href: `https://flow.google.com/project/${initialProject}`, pathname: `/project/${initialProject}`, signedIn: true, firstProjectHref: null, projectHrefs: [], hasNewProjectButton: false };
        }
        if (expr.includes("nt:flow:agent-ready")) return true;
        if (expr.includes("nt:flow:check-block")) return { captcha: false, dialog: null, snackbar: null };
        if (expr.includes("nt:flow-agent:probe")) {
          probeCalls += 1;
          if (probeCalls >= 3) {
            return {
              href: `https://flow.google.com/project/${switchedProject}`,
              hostname: "flow.google.com",
              pathname: `/project/${switchedProject}`,
              signedIn: true,
              flowBuildLabel: "b1",
              captchaVisible: false,
              blockingDialog: null,
              snackbar: null,
              selectors: { composerRoot: false, editor: false, addButton: false, settingsButton: false, submitOrStopButton: false },
              editorPlaceholder: null,
              legacyAgentSwitchPresent: false,
              isStreaming: false,
              composerText: "",
              ingredientCount: 0,
              unexpectedCards: []
            };
          }
          return {
            href: `https://flow.google.com/project/${initialProject}`,
            hostname: "flow.google.com",
            pathname: `/project/${initialProject}`,
            signedIn: true,
            flowBuildLabel: "b1",
            captchaVisible: false,
            blockingDialog: null,
            snackbar: null,
            selectors: { composerRoot: true, editor: true, addButton: true, settingsButton: true, submitOrStopButton: true },
            editorPlaceholder: "Describe",
            legacyAgentSwitchPresent: false,
            isStreaming: false,
            composerText: "",
            ingredientCount: 0,
            unexpectedCards: []
          };
        }
        if (expr.includes("nt:flow-agent:install-observer")) return { installed: true, seq: 0, buildLabel: "b1" };
        if (expr.includes("nt:flow-agent:release-observer")) return true;
        if (expr.includes("nt:flow-agent:read-observer")) return { installed: true, buildLabel: "b1", records: [], activeStreams: 0 };
        if (expr.includes("nt:flow-agent:dialog-guard")) return { captchaVisible: false, blockingDialog: null };
        if (expr.includes("nt:flow-agent:close-add-menu")) return false;
        if (expr.includes("nt:flow-agent:settings-btn")) return { x: 1000, y: 840, expanded: false };
        if (expr.includes("nt:flow-agent:read-popover")) {
          return {
            opened: true,
            confirmButtons: [
              { label: "Always info", checked: false, x: 746, y: 448 },
              { label: "Never info", checked: true, x: 940, y: 448 }
            ],
            defaultsRow: { text: "Image defaults Nano Banana 3, 16:9, 1 output", x: 843, y: 525 },
            modeOptions: []
          };
        }
        if (expr.includes("nt:flow-agent:read-defaults-dlg")) {
          return {
            opened: true,
            unexpectedDialog: null,
            radios: [
              { text: "Nano Banana 3", checked: true, x: 650, y: 350 },
              { text: "x1", checked: true, x: 594, y: 574 }
            ],
            aspectTrigger: { aria: "Aspect ratio: 16:9", text: "16:9", x: 718, y: 505 },
            closeBtn: { x: 884, y: 199 }
          };
        }
        if (expr.includes("nt:flow-agent:verify-x1")) return true;
        if (expr.includes("nt:flow-agent:verify-dlg-closed")) return { stillOpen: false, unexpectedDialog: null };
        if (expr.includes("nt:flow-agent:compose-batch")) {
          const plainM = /dt\.setData\("text\/plain", ("(?:\\.|[^"\\])*")\)/.exec(expr);
          const plainText = plainM ? (JSON.parse(plainM[1]!) as string) : expr;
          lastPasted = plainText.replace(/\s+/g, " ").trim();
          return { editorFound: true, isStreaming: false, existingTextLength: 0 };
        }
        if (expr.includes("nt:flow-agent:verify-compose")) {
          return { editorFound: true, chips: [], submitDisabled: false, editorTextLength: lastPasted.length || 100, normalizedText: lastPasted };
        }
        return true;
      }
    };

    setGoogleFlowTab(tab);
    const provider = new GoogleFlowProvider();
    const directSpy = vi.spyOn(
      provider as unknown as { runDirectImageGeneration: (...args: unknown[]) => Promise<Uint8Array> },
      "runDirectImageGeneration"
    );
    try {
      const p = provider.generateImageBatch([{ prompt: "Project switch + missing selectors" }], {
        modelId: "nano-banana-3",
        fallbackToDirect: true
      });
      const settled = Promise.allSettled([p]);
      await vi.runAllTimersAsync();
      const [res] = await settled;
      expect(res.status).toBe("rejected");
      expect((res as PromiseRejectedResult).reason).toBeInstanceOf(FlowAgentError);
      expect(((res as PromiseRejectedResult).reason as FlowAgentError).code).toBe("PRECONDITION_FAILED");
      expect(submitClicks).toBe(0);
      expect(directSpy).not.toHaveBeenCalled();
    } finally {
      directSpy.mockRestore();
    }
  });

  // F27 (Round 7): project switch between initial probe (probe 1) and configureSettings probe (probe 2) with missing selectors -> PRECONDITION_FAILED, 0 direct calls
  it("fails with PRECONDITION_FAILED and zero direct fallbacks when project switches between initial probe and settings probe (F27)", async () => {
    const initialProject = "00000000-0000-4000-8000-000000000701";
    const switchedProject = "00000000-0000-4000-8000-000000000702";
    let probeCalls = 0;
    const tab: ExtensionTab = {
      async navigate() {
        return undefined;
      },
      async download() {
        return PNG;
      },
      async clickAt() {
        return undefined;
      },
      async evaluate(expr: string) {
        if (expr.includes("nt:flow:status")) {
          return { href: `https://flow.google.com/project/${initialProject}`, pathname: `/project/${initialProject}`, signedIn: true, firstProjectHref: null, projectHrefs: [], hasNewProjectButton: false };
        }
        if (expr.includes("nt:flow:agent-ready")) return true;
        if (expr.includes("nt:flow:check-block")) return { captcha: false, dialog: null, snackbar: null };
        if (expr.includes("nt:flow-agent:probe")) {
          probeCalls += 1;
          if (probeCalls === 2) {
            // Second probe (inside configureSettingsInternal) sees switched project + missing composer selectors!
            return {
              href: `https://flow.google.com/project/${switchedProject}`,
              hostname: "flow.google.com",
              pathname: `/project/${switchedProject}`,
              signedIn: true,
              flowBuildLabel: "b1",
              captchaVisible: false,
              blockingDialog: null,
              snackbar: null,
              selectors: { composerRoot: false, editor: false, addButton: false, settingsButton: false, submitOrStopButton: false },
              editorPlaceholder: null,
              legacyAgentSwitchPresent: false,
              isStreaming: false,
              composerText: "",
              ingredientCount: 0,
              unexpectedCards: []
            };
          }
          return {
            href: `https://flow.google.com/project/${initialProject}`,
            hostname: "flow.google.com",
            pathname: `/project/${initialProject}`,
            signedIn: true,
            flowBuildLabel: "b1",
            captchaVisible: false,
            blockingDialog: null,
            snackbar: null,
            selectors: { composerRoot: true, editor: true, addButton: true, settingsButton: true, submitOrStopButton: true },
            editorPlaceholder: "Describe",
            legacyAgentSwitchPresent: false,
            isStreaming: false,
            composerText: "",
            ingredientCount: 0,
            unexpectedCards: []
          };
        }
        if (expr.includes("nt:flow-agent:install-observer")) return { installed: true, seq: 0, buildLabel: "b1" };
        if (expr.includes("nt:flow-agent:release-observer")) return true;
        return true;
      }
    };

    setGoogleFlowTab(tab);
    const provider = new GoogleFlowProvider();
    const directSpy = vi.spyOn(
      provider as unknown as { runDirectImageGeneration: (...args: unknown[]) => Promise<Uint8Array> },
      "runDirectImageGeneration"
    );
    try {
      const p = provider.generateImageBatch([{ prompt: "Second-probe switch test" }], {
        modelId: "nano-banana-3",
        fallbackToDirect: true
      });
      const settled = Promise.allSettled([p]);
      await vi.runAllTimersAsync();
      const [res] = await settled;
      expect(probeCalls).toBe(2);
      expect(res.status).toBe("rejected");
      expect((res as PromiseRejectedResult).reason).toBeInstanceOf(FlowAgentError);
      expect(((res as PromiseRejectedResult).reason as FlowAgentError).code).toBe("PRECONDITION_FAILED");
      expect(directSpy).not.toHaveBeenCalled();
    } finally {
      directSpy.mockRestore();
    }
  });

  // L3: unified Flow Agent UI (flow-creative-agent-prompt-box present, flow-prompt-box absent) routes single-shot textToImage through 1-item FlowAgentClient
  it("routes single-shot textToImage through a 1-item FlowAgentClient turn when only flow-creative-agent-prompt-box is present (L3)", async () => {
    const projectId = "00000000-0000-4000-8000-000000000801";
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <flow-header-user-icon></flow-header-user-icon>
        <flow-creative-agent-prompt-box>
          <div class="ProseMirror" role="textbox" contenteditable="true"></div>
          <button type="button" class="add-menu-trigger" aria-label="Add ingredients to the prompt box"></button>
          <button type="button" class="agent-settings-button">Settings</button>
          <button type="button" class="generate-icon-button" aria-label="Start generation">Go</button>
        </flow-creative-agent-prompt-box>
      </body></html>`,
      { url: `https://flow.google.com/project/${projectId}`, runScripts: "outside-only" }
    );
    const win = dom.window as unknown as Window & typeof globalThis;
    Object.defineProperty(win.HTMLElement.prototype, "innerText", {
      configurable: true,
      get(this: HTMLElement) {
        return this.textContent ?? "";
      }
    });
    Object.defineProperty(win.HTMLElement.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ x: 100, y: 100, width: 120, height: 40, top: 100, left: 100, right: 220, bottom: 140 })
    });

    const unifiedTab: ExtensionTab = {
      async navigate() {
        return undefined;
      },
      async download() {
        return PNG;
      },
      async evaluate(expr: string) {
        if (expr.includes("nt:flow:status")) {
          return {
            href: `https://flow.google.com/project/${projectId}`,
            pathname: `/project/${projectId}`,
            signedIn: true,
            firstProjectHref: null,
            projectHrefs: [],
            hasNewProjectButton: false
          };
        }
        return win.eval(expr);
      }
    };

    const prepSpy = vi.spyOn(FlowAgentClient.prototype, "prepareAndSubmitBatch").mockImplementationOnce(async (req) => {
      req.onSubmitted?.();
      return makePreparedStub(req);
    });
    const obsSpy = vi.spyOn(FlowAgentClient.prototype, "observeAndDownloadBatch").mockImplementationOnce(async (prepared) => ({
      batchTag: prepared.composed.batchTag,
      projectId: prepared.projectId,
      flowBuildLabel: prepared.flowBuildLabel,
      uploadedReferences: [],
      items: [
        {
          itemIndex: 0,
          itemId: "single-1",
          requestedPrompt: prepared.request.items[0]!.prompt,
          expectedReferenceMediaIds: [],
          status: "succeeded",
          matchConfidence: "exact-marker",
          mediaId: "unified-single-media-1",
          workflowId: "wf-1",
          generatedPrompt: prepared.request.items[0]!.prompt,
          observedReferenceMediaIds: [],
          referenceMismatch: false,
          downloadUrl: "https://lh3.googleusercontent.com/asb/SINGLE=s0",
          errorMessage: null,
          bytes: PNG,
          mimeType: "image/png"
        }
      ],
      unexpectedMediaIds: [],
      warnings: []
    }));

    setGoogleFlowTab(unifiedTab);
    const provider = new GoogleFlowProvider();
    try {
      const p = provider.textToImage({
        model: imageModel("nano-banana-3"),
        prompt: "Single-shot unified agent image"
      });
      await vi.runAllTimersAsync();
      const bytes = await p;
      expect(bytes).toEqual(PNG);
      expect(prepSpy).toHaveBeenCalledTimes(1);
      expect(prepSpy.mock.calls[0]![0].items).toHaveLength(1);
      expect(prepSpy.mock.calls[0]![0].expectedProjectId).toBe(projectId);
      expect(obsSpy).toHaveBeenCalledTimes(1);
    } finally {
      prepSpy.mockRestore();
      obsSpy.mockRestore();
      dom.window.close();
    }
  });

  // F40: unified single-shot mode carries claimed projectId into Agent probe and aborts with PRECONDITION_FAILED if tab switches projects before lock acquisition
  it("fails unified-mode textToImage with PRECONDITION_FAILED, zero submit clicks, and zero fallbacks if project switches between readiness and lock acquisition (F40)", async () => {
    const projectA = "00000000-0000-4000-8000-000000000811";
    const projectB = "00000000-0000-4000-8000-000000000812";
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <flow-header-user-icon></flow-header-user-icon>
        <flow-creative-agent-prompt-box>
          <div class="ProseMirror" role="textbox" contenteditable="true"></div>
          <button type="button" class="add-menu-trigger" aria-label="Add ingredients to the prompt box"></button>
          <button type="button" class="agent-settings-button">Settings</button>
          <button type="button" class="generate-icon-button" aria-label="Start generation">Go</button>
        </flow-creative-agent-prompt-box>
      </body></html>`,
      { url: `https://flow.google.com/project/${projectA}`, runScripts: "outside-only" }
    );
    const win = dom.window as unknown as Window & typeof globalThis;
    Object.defineProperty(win.HTMLElement.prototype, "innerText", {
      configurable: true,
      get(this: HTMLElement) {
        return this.textContent ?? "";
      }
    });
    Object.defineProperty(win.HTMLElement.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ x: 100, y: 100, width: 120, height: 40, top: 100, left: 100, right: 220, bottom: 140 })
    });

    let submitClicks = 0;
    let directFallbackCalls = 0;
    let switchedAfterReady = false;
    const submitBtn = win.document.querySelector("button.generate-icon-button") as HTMLButtonElement;
    submitBtn.addEventListener("click", () => {
      submitClicks += 1;
    });

    const tab: ExtensionTab = {
      async navigate() {
        return undefined;
      },
      async download() {
        return PNG;
      },
      async clickAt() {
        submitClicks += 1;
      },
      async evaluate(expr: string) {
        if (expr.includes("nt:flow:status")) {
          return {
            href: win.location.href,
            pathname: win.location.pathname,
            signedIn: true,
            firstProjectHref: null,
            projectHrefs: [],
            hasNewProjectButton: false
          };
        }
        if (expr.includes("nt:flow:composer") || expr.includes("nt:flow:submit")) {
          directFallbackCalls += 1;
        }
        const result = win.eval(expr);
        if (expr.includes("nt:flow:project-ready") && result === "unified-agent" && !switchedAfterReady) {
          switchedAfterReady = true;
          // Tab switches from claimed projectA to projectB before focus-lock / Agent probe!
          win.history.pushState({}, "", `/project/${projectB}`);
        }
        return result;
      }
    };

    setGoogleFlowTab(tab);
    const provider = new GoogleFlowProvider();
    try {
      const p = provider.textToImage({
        model: imageModel("nano-banana-3"),
        prompt: "Unified mode project switch test"
      });
      const settled = Promise.allSettled([p]);
      await vi.runAllTimersAsync();
      const [res] = await settled;
      expect(switchedAfterReady).toBe(true);
      expect(res.status).toBe("rejected");
      expect((res as PromiseRejectedResult).reason).toBeInstanceOf(FlowAgentError);
      expect(((res as PromiseRejectedResult).reason as FlowAgentError).code).toBe("PRECONDITION_FAILED");
      expect(((res as PromiseRejectedResult).reason as FlowAgentError).phase).toBe("probe");
      expect(submitClicks).toBe(0);
      expect(directFallbackCalls).toBe(0);
    } finally {
      dom.window.close();
    }
  });

  // F42: unified composer precedence over hidden/visible legacy Agent controls, while actual flow-prompt-box retains direct precedence
  it("prefers unified Agent composer over hidden or visible legacy controls when flow-prompt-box is absent, and prefers direct when both exist (F42)", async () => {
    const runUnifiedLayout = async (projectId: string, bodyHtml: string) => {
      const dom = new JSDOM(`<!doctype html><html><body>${bodyHtml}</body></html>`, {
        url: `https://flow.google.com/project/${projectId}`,
        runScripts: "outside-only"
      });
      const win = dom.window as unknown as Window & typeof globalThis;
      Object.defineProperty(win.HTMLElement.prototype, "innerText", {
        configurable: true,
        get(this: HTMLElement) {
          return this.textContent ?? "";
        }
      });
      Object.defineProperty(win.HTMLElement.prototype, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ x: 100, y: 100, width: 120, height: 40, top: 100, left: 100, right: 220, bottom: 140 })
      });

      const directScripts: string[] = [];
      const tab: ExtensionTab = {
        async navigate() {
          return undefined;
        },
        async download() {
          return PNG;
        },
        async evaluate(expr: string) {
          const tag = /^\/\*nt:flow:([^*]+)\*\//.exec(expr)?.[1];
          if (tag === "disable-agent" || tag === "direct-mode" || tag === "composer") {
            directScripts.push(tag);
          }
          if (tag === "status") {
            return {
              href: `https://flow.google.com/project/${projectId}`,
              pathname: `/project/${projectId}`,
              signedIn: true,
              firstProjectHref: null,
              projectHrefs: [],
              hasNewProjectButton: false
            };
          }
          return win.eval(expr);
        }
      };

      const prepSpy = vi.spyOn(FlowAgentClient.prototype, "prepareAndSubmitBatch").mockImplementationOnce(async (req) => {
        req.onSubmitted?.();
        return makePreparedStub(req, req.expectedProjectId ?? projectId);
      });
      const obsSpy = vi.spyOn(FlowAgentClient.prototype, "observeAndDownloadBatch").mockImplementationOnce(async (prepared) => ({
        batchTag: prepared.composed.batchTag,
        projectId: prepared.projectId,
        flowBuildLabel: prepared.flowBuildLabel,
        uploadedReferences: [],
        items: [
          {
            itemIndex: 0,
            itemId: "single-1",
            requestedPrompt: prepared.request.items[0]!.prompt,
            expectedReferenceMediaIds: [],
            status: "succeeded",
            matchConfidence: "exact-marker",
            mediaId: "f42-media-1",
            workflowId: "wf-1",
            generatedPrompt: prepared.request.items[0]!.prompt,
            observedReferenceMediaIds: [],
            referenceMismatch: false,
            downloadUrl: "https://lh3.googleusercontent.com/asb/F42=s0",
            errorMessage: null,
            bytes: PNG,
            mimeType: "image/png"
          }
        ],
        unexpectedMediaIds: [],
        warnings: []
      }));

      setGoogleFlowTab(tab);
      const provider = new GoogleFlowProvider();
      try {
        const p = provider.textToImage({
          model: imageModel("nano-banana-3"),
          prompt: "F42 unified precedence test"
        });
        await vi.runAllTimersAsync();
        const bytes = await p;
        expect(bytes).toEqual(PNG);
        expect(prepSpy).toHaveBeenCalledTimes(1);
        expect(prepSpy.mock.calls[0]![0].expectedProjectId).toBe(projectId);
        expect(obsSpy).toHaveBeenCalledTimes(1);
        expect(directScripts).toEqual([]);
      } finally {
        prepSpy.mockRestore();
        obsSpy.mockRestore();
        dom.window.close();
      }
    };

    // 1. Unified composer with HIDDEN legacy controls -> unified-agent!
    await runUnifiedLayout(
      "00000000-0000-4000-8000-000000000821",
      `<flow-header-user-icon></flow-header-user-icon>
       <button aria-label="Flow Agent" style="display:none">Flow Agent</button>
       <button aria-label="Close Flow Agent" hidden>Close</button>
       <flow-creative-agent-prompt-box>
         <div class="ProseMirror" role="textbox" contenteditable="true"></div>
       </flow-creative-agent-prompt-box>`
    );

    // 2. Unified composer with VISIBLE legacy controls and NO flow-prompt-box -> unified-agent!
    await runUnifiedLayout(
      "00000000-0000-4000-8000-000000000822",
      `<flow-header-user-icon></flow-header-user-icon>
       <button aria-label="Flow Agent">Flow Agent</button>
       <button aria-label="Close Flow Agent">Close</button>
       <flow-creative-agent-prompt-box>
         <div class="ProseMirror" role="textbox" contenteditable="true"></div>
       </flow-creative-agent-prompt-box>`
    );

    // 3. BOTH flow-prompt-box AND flow-creative-agent-prompt-box present -> direct prompt box takes precedence!
    {
      const projectId = "00000000-0000-4000-8000-000000000823";
      const dom = new JSDOM(
        `<!doctype html><html><body>
          <flow-header-user-icon></flow-header-user-icon>
          <flow-prompt-box></flow-prompt-box>
          <flow-creative-agent-prompt-box>
            <div class="ProseMirror" role="textbox" contenteditable="true"></div>
          </flow-creative-agent-prompt-box>
        </body></html>`,
        { url: `https://flow.google.com/project/${projectId}`, runScripts: "outside-only" }
      );
      const win = dom.window as unknown as Window & typeof globalThis;
      let readinessResult: unknown = null;
      let submitted = false;
      const directScripts: string[] = [];

      const bothTab: ExtensionTab = {
        async navigate() {
          return undefined;
        },
        async download() {
          return JPEG;
        },
        async clickAt() {
          submitted = true;
        },
        async evaluate(expr: string) {
          const tag = /^\/\*nt:flow:([^*]+)\*\//.exec(expr)?.[1] ?? "unknown";
          directScripts.push(tag);
          switch (tag) {
            case "status":
              return {
                href: `https://flow.google.com/project/${projectId}`,
                pathname: `/project/${projectId}`,
                signedIn: true,
                firstProjectHref: null,
                projectHrefs: [],
                hasNewProjectButton: false
              };
            case "project-ready":
              readinessResult = win.eval(expr);
              return readinessResult;
            case "check-block":
              return { captcha: false, dialog: null, snackbar: null };
            case "close-overlays":
            case "disable-agent":
            case "direct-mode":
            case "composer":
            case "all-media":
            case "settings-open":
            case "settings-ready":
            case "clear-attachments":
            case "model-open":
            case "model-pick":
            case "submit-ready":
            case "type":
              return true;
            case "model-current":
              return "🍌 Nano Banana 3";
            case "model-items":
              return ["🍌 Nano Banana 3"];
            case "aspect-current":
              return { present: false, current: null };
            case "rect":
              return { x: 937, y: 840 };
            case "click-fallback":
              return false;
            case "started":
              return submitted;
            case "grid":
              if (!submitted) {
                return { tiles: [], pendingCount: 0, snackbar: null };
              }
              return {
                tiles: [
                  {
                    kind: "image",
                    mediaId: "direct-media-f42",
                    baseUrl: IMAGE_BASE,
                    pending: false,
                    failedText: null
                  }
                ],
                pendingCount: 0,
                snackbar: null
              };
            default:
              if (tag.startsWith("radio:")) return true;
              throw new Error(`Unhandled F42 direct script: ${tag}`);
          }
        }
      };

      const prepSpy = vi.spyOn(FlowAgentClient.prototype, "prepareAndSubmitBatch");
      setGoogleFlowTab(bothTab);
      const provider = new GoogleFlowProvider();
      try {
        const p = provider.textToImage({
          model: imageModel("nano-banana-3"),
          prompt: "Both composers present"
        });
        await vi.runAllTimersAsync();
        const bytes = await p;
        expect(readinessResult).toBe("direct");
        expect(bytes).toEqual(JPEG);
        expect(prepSpy).not.toHaveBeenCalled();
        expect(directScripts).toContain("composer");
      } finally {
        prepSpy.mockRestore();
        dom.window.close();
      }
    }
  });

  // L10 (provider-side): generateImageBatch on an idle, clean /project/<id>/chat/<uuid> navigates to /project/<id>
  // while preserving atomic project ownership, and skips navigation when streaming or dirty
  it("resets an idle clean existing chat route to /project/<id> before Flow Agent batch while preserving project claims (L10)", async () => {
    const projectId = "00000000-0000-4000-8000-000000000831";
    let currentPath = `/project/${projectId}/chat/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa`;
    const navigatedUrls: string[] = [];

    const tab: ExtensionTab = {
      async navigate(url: string) {
        navigatedUrls.push(url);
        currentPath = new URL(url).pathname;
      },
      async download() {
        return PNG;
      },
      async evaluate(expr: string) {
        if (expr.includes("nt:flow:status")) {
          return {
            href: `https://flow.google.com${currentPath}`,
            pathname: currentPath,
            signedIn: true,
            firstProjectHref: null,
            projectHrefs: [],
            hasNewProjectButton: false
          };
        }
        if (expr.includes("nt:flow:agent-ready")) return true;
        if (expr.includes("nt:flow:agent-chat-state")) {
          return {
            pathname: currentPath,
            liveProjectId: projectId,
            editorReady: true,
            submitOrStopReady: true,
            isStreaming: false,
            composerDirty: false
          };
        }
        if (expr.includes("nt:flow:check-block")) return { captcha: false, dialog: null, snackbar: null };
        return true;
      }
    };

    const prepSpy = vi.spyOn(FlowAgentClient.prototype, "prepareAndSubmitBatch").mockImplementation(async (req) => ({
      request: req,
      activeRequest: req,
      indexMap: [0],
      projectId,
      uploadedReferences: [],
      composed: {
        batchTag: "NTB_L10",
        html: "<p>[NTB_L10#1/1] Fresh shot</p>",
        plainText: "[NTB_L10#1/1] Fresh shot",
        itemMarkers: ["[NTB_L10#1/1]"],
        expectedMentions: [],
        expectedNormalizedTexts: ["[NTB_L10#1/1] Fresh shot"]
      },
      settingsChange: { previousConfirm: null, changedConfirm: false, projectId },
      confirmRestorationPending: false
    }));
    const obsSpy = vi.spyOn(FlowAgentClient.prototype, "observeAndDownloadBatch").mockImplementation(async () => ({
      mediaType: "image",
      projectId,
      settingsChange: { previousConfirm: null, changedConfirm: false, projectId },
      uploadedReferences: [],
      items: [
        {
          itemIndex: 0,
          itemId: "shot-1",
          requestedPrompt: "Fresh shot",
          expectedReferenceMediaIds: [],
          status: "succeeded",
          matchConfidence: "exact-marker",
          mediaId: "00000000-0000-4000-8000-000000000832",
          workflowId: null,
          generatedPrompt: "[NTB_L10#1/1] Fresh shot",
          observedReferenceMediaIds: [],
          referenceMismatch: false,
          downloadUrl: `${IMAGE_BASE}=s0`,
          errorMessage: null,
          bytes: PNG,
          mimeType: "image/png"
        }
      ],
      unexpectedMediaIds: [],
      warnings: []
    }));

    setGoogleFlowTab(tab);
    const provider = new GoogleFlowProvider();
    try {
      const p = provider.generateImageBatch([{ id: "shot-1", prompt: "Fresh shot" }], {
        modelId: "nano-banana-3",
        aspectRatio: "16:9",
        fallbackToDirect: false
      });
      await vi.runAllTimersAsync();
      const outcomes = await p;
      expect(outcomes[0]?.ok).toBe(true);
      expect(navigatedUrls).toEqual([`https://flow.google.com/project/${projectId}/chat/new`]);
      expect(prepSpy).toHaveBeenCalledTimes(1);
      expect(prepSpy.mock.calls[0]![0].expectedProjectId).toBe(projectId);
    } finally {
      prepSpy.mockRestore();
      obsSpy.mockRestore();
    }
  });

  // Flow Video L3: textToVideo, imageToVideo (start+end frames & start+refs), and referenceToVideo
  // route cleanly through FlowAgentClient on unified Flow UI without requiring legacy flow-prompt-box
  it("routes textToVideo, imageToVideo (start/end frames + refs), and referenceToVideo through FlowAgentClient on unified Flow UI (L3)", async () => {
    const projectId = "00000000-0000-4000-8000-000000000841";
    const startFrame = new Uint8Array([...PNG, 1]);
    const endFrame = new Uint8Array([...PNG, 2]);
    const extraRef = new Uint8Array([...PNG, 3]);

    const tab: ExtensionTab = {
      async navigate() {},
      async download() {
        return MP4;
      },
      async evaluate(expr: string) {
        if (expr.includes("nt:flow:status")) {
          return {
            href: `https://flow.google.com/project/${projectId}`,
            pathname: `/project/${projectId}`,
            signedIn: true,
            firstProjectHref: null,
            projectHrefs: [],
            hasNewProjectButton: false
          };
        }
        if (expr.includes("nt:flow:project-ready")) return "unified-agent";
        if (expr.includes("nt:flow:agent-chat-state")) {
          return {
            pathname: `/project/${projectId}`,
            liveProjectId: projectId,
            isStreaming: false,
            composerDirty: false
          };
        }
        if (expr.includes("nt:flow:check-block")) return { captcha: false, dialog: null, snackbar: null };
        throw new Error(`Unexpected legacy direct script on unified video tab: ${expr.slice(0, 80)}`);
      }
    };

    const capturedReqs: Parameters<FlowAgentClient["prepareAndSubmitBatch"]>[0][] = [];
    const prepSpy = vi.spyOn(FlowAgentClient.prototype, "prepareAndSubmitBatch").mockImplementation(async (req) => {
      capturedReqs.push(req);
      return {
        request: req,
        activeRequest: req,
        indexMap: [0],
        projectId,
        uploadedReferences: [],
        composed: {
          batchTag: "NTB_VID",
          html: "<p>[NTB_VID#1/1] Video</p>",
          plainText: "[NTB_VID#1/1] Video",
          itemMarkers: ["[NTB_VID#1/1]"],
          expectedMentions: [],
          expectedNormalizedTexts: ["[NTB_VID#1/1] Video"]
        },
        settingsChange: { previousConfirm: null, changedConfirm: false, projectId },
        confirmRestorationPending: false
      };
    });
    const obsSpy = vi.spyOn(FlowAgentClient.prototype, "observeAndDownloadBatch").mockImplementation(async () => ({
      mediaType: "video",
      projectId,
      settingsChange: { previousConfirm: null, changedConfirm: false, projectId },
      uploadedReferences: [],
      items: [
        {
          itemIndex: 0,
          itemId: "single-video-1",
          requestedPrompt: "Video",
          expectedReferenceMediaIds: [],
          status: "succeeded",
          matchConfidence: "exact-marker",
          mediaId: "00000000-0000-4000-8000-000000000842",
          workflowId: null,
          generatedPrompt: "[NTB_VID#1/1] Video",
          observedReferenceMediaIds: [],
          referenceMismatch: false,
          downloadUrl: `${VIDEO_BASE}=mm,22,15`,
          errorMessage: null,
          bytes: MP4,
          mimeType: "video/mp4"
        }
      ],
      unexpectedMediaIds: [],
      warnings: []
    }));

    setGoogleFlowTab(tab);
    const provider = new GoogleFlowProvider();
    try {
      // 1. textToVideo
      const t2vP = provider.textToVideo({
        model: videoModel("omni-1.2-flash"),
        prompt: "Neon rain over Tokyo alley",
        aspectRatio: "16:9",
        durationSeconds: 5,
        resolution: "720p"
      });
      await vi.runAllTimersAsync();
      expect(await t2vP).toEqual(MP4);

      // 2. imageToVideo with startFrame + endFrame (frames mode)
      const i2vFramesP = provider.imageToVideo(startFrame, {
        model: videoModel("veo-3.1-lite"),
        prompt: "Smooth camera push into the doorway",
        endImage: endFrame,
        aspectRatio: "9:16"
      });
      await vi.runAllTimersAsync();
      expect(await i2vFramesP).toEqual(MP4);

      // 3. imageToVideo with startFrame + endFrame + extra reference
      const i2vRefsP = provider.imageToVideo(startFrame, {
        model: videoModel("omni-1.2-flash"),
        prompt: "Keep the jacket style consistent",
        endImage: endFrame,
        references: [{ name: "jacket", image: extraRef }]
      });
      await vi.runAllTimersAsync();
      expect(await i2vRefsP).toEqual(MP4);

      // 4. referenceToVideo
      const r2vP = provider.referenceToVideo(
        { images: [extraRef], videos: [] },
        {
          model: videoModel("omni-1.2-flash"),
          prompt: "Character walks across the bridge",
          aspectRatio: "16:9"
        }
      );
      await vi.runAllTimersAsync();
      expect(await r2vP).toEqual(MP4);

      expect(capturedReqs).toHaveLength(4);
      // Verify textToVideo: video mediaType, modelLabel, aspectRatio, NO resolution in Video defaults settings, duration/resolution in prompt!
      expect(capturedReqs[0]!.mediaType).toBe("video");
      expect(capturedReqs[0]!.settings).toMatchObject({
        modelLabel: "Omni 1.2 Flash",
        aspectRatio: "16:9",
        outputCount: 1,
        confirmBeforeGenerating: "never"
      });
      expect(capturedReqs[0]!.settings?.resolution).toBeUndefined();
      expect(capturedReqs[0]!.items[0]!.prompt).toContain("Duration: 5 seconds.");
      expect(capturedReqs[0]!.items[0]!.prompt).toContain("Resolution: 720p.");

      // Verify imageToVideo frames mode: startFrameKey + endFrameKey bound distinctly!
      expect(capturedReqs[1]!.references).toHaveLength(2);
      expect(capturedReqs[1]!.items[0]!.startFrameKey).toBe("start-frame-1");
      expect(capturedReqs[1]!.items[0]!.endFrameKey).toBe("end-frame-2");
      expect(capturedReqs[1]!.items[0]!.referenceKeys).toEqual([]);
      expect(capturedReqs[1]!.settings?.modelLabel).toBe("Veo 3.1 - Lite");
      expect(capturedReqs[1]!.settings?.aspectRatio).toBe("9:16");

      // Verify imageToVideo with start + end + extra reference: all 3 distinct refs with startFrameKey, endFrameKey, referenceKeys!
      expect(capturedReqs[2]!.references).toHaveLength(3);
      expect(capturedReqs[2]!.items[0]!.startFrameKey).toBe("start-frame-1");
      expect(capturedReqs[2]!.items[0]!.endFrameKey).toBe("end-frame-2");
      expect(capturedReqs[2]!.items[0]!.referenceKeys).toEqual(["ref-3"]);

      // Verify referenceToVideo: referenceKeys populated, no start/end frame keys!
      expect(capturedReqs[3]!.references).toHaveLength(1);
      expect(capturedReqs[3]!.items[0]!.startFrameKey).toBeUndefined();
      expect(capturedReqs[3]!.items[0]!.endFrameKey).toBeUndefined();
      expect(capturedReqs[3]!.items[0]!.referenceKeys).toEqual(["ref-1"]);
    } finally {
      prepSpy.mockRestore();
      obsSpy.mockRestore();
    }
  });

  // F62 + F64: incomplete composer DOM refuses to navigate away from existing chat; agent-ready timeout fails closed;
  // post-navigation drift to another unclaimed project is rejected and original claim released
  it("fails closed on incomplete DOM during chat reset, agent-ready timeout, and post-navigation project drift (F62, F64)", async () => {
    const projectA = "00000000-0000-4000-8000-000000000851";
    const projectB = "00000000-0000-4000-8000-000000000852";

    // 1. F62: Incomplete DOM (editorReady=false OR submitOrStopReady=false) on /project/A/chat/<uuid> -> 0 navigate calls!
    {
      const navigated: string[] = [];
      const tab: ExtensionTab = {
        async navigate(url: string) {
          navigated.push(url);
        },
        async download() {
          return PNG;
        },
        async evaluate(expr: string) {
          if (expr.includes("nt:flow:status")) {
            return {
              href: `https://flow.google.com/project/${projectA}/chat/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb`,
              pathname: `/project/${projectA}/chat/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb`,
              signedIn: true,
              firstProjectHref: null,
              projectHrefs: [],
              hasNewProjectButton: false
            };
          }
          if (expr.includes("nt:flow:project-ready")) return "unified-agent";
          if (expr.includes("nt:flow:agent-chat-state")) {
            return {
              pathname: `/project/${projectA}/chat/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb`,
              liveProjectId: projectA,
              editorReady: false,
              submitOrStopReady: false,
              isStreaming: false,
              composerDirty: false
            };
          }
          if (expr.includes("nt:flow:check-block")) return { captcha: false, dialog: null, snackbar: null };
          return true;
        }
      };

      const prepSpy = vi
        .spyOn(FlowAgentClient.prototype, "prepareAndSubmitBatch")
        .mockRejectedValue(new FlowAgentError("PRECONDITION_FAILED", "probe", "Composer not ready"));
      setGoogleFlowTab(tab);
      const provider = new GoogleFlowProvider();
      try {
        const p = provider.textToImage({ model: imageModel("nano-banana-3"), prompt: "Do not navigate" });
        const settled = p.catch((e) => e);
        await vi.runAllTimersAsync();
        const err = await settled;
        expect(err).toBeInstanceOf(FlowAgentError);
        expect(navigated).toEqual([]);
      } finally {
        prepSpy.mockRestore();
      }
    }

    // 2. F62: agent-ready timeout in ensureProjectPageForAgent fails closed before prepareAndSubmitBatch!
    {
      const tab: ExtensionTab = {
        async navigate() {},
        async download() {
          return PNG;
        },
        async evaluate(expr: string) {
          if (expr.includes("nt:flow:status")) {
            return {
              href: `https://flow.google.com/project/${projectA}`,
              pathname: `/project/${projectA}`,
              signedIn: true,
              firstProjectHref: null,
              projectHrefs: [],
              hasNewProjectButton: false
            };
          }
          if (expr.includes("nt:flow:agent-ready")) return false;
          return true;
        }
      };
      const prepSpy = vi.spyOn(FlowAgentClient.prototype, "prepareAndSubmitBatch");
      setGoogleFlowTab(tab);
      const provider = new GoogleFlowProvider();
      try {
        const p = provider.generateImageBatch([{ id: "shot-1", prompt: "Never ready" }], {
          modelId: "nano-banana-3",
          fallbackToDirect: false
        });
        const settled = p.catch((e) => e);
        await vi.runAllTimersAsync();
        const err = await settled;
        expect(err).toBeInstanceOf(Error);
        expect((err as Error).message).toMatch(/did not finish loading/i);
        expect(prepSpy).not.toHaveBeenCalled();
      } finally {
        prepSpy.mockRestore();
      }
    }

    // 3. F64: Post-navigation drift from projectA to unclaimed projectB in ensureProjectPageForAgent is REJECTED!
    {
      let currentPath = `/project/${projectA}/chat/cccccccc-cccc-4ccc-8ccc-cccccccccccc`;
      const tab: ExtensionTab = {
        async navigate() {
          // Simulate Flow redirecting to a DIFFERENT unclaimed project B!
          currentPath = `/project/${projectB}`;
        },
        async download() {
          return PNG;
        },
        async evaluate(expr: string) {
          if (expr.includes("nt:flow:status")) {
            return {
              href: `https://flow.google.com${currentPath}`,
              pathname: currentPath,
              signedIn: true,
              firstProjectHref: null,
              projectHrefs: [],
              hasNewProjectButton: false
            };
          }
          if (expr.includes("nt:flow:agent-ready")) return true;
          if (expr.includes("nt:flow:agent-chat-state")) {
            return {
              pathname: currentPath,
              liveProjectId: projectA,
              editorReady: true,
              submitOrStopReady: true,
              isStreaming: false,
              composerDirty: false
            };
          }
          if (expr.includes("nt:flow:check-block")) return { captcha: false, dialog: null, snackbar: null };
          return true;
        }
      };
      const prepSpy = vi.spyOn(FlowAgentClient.prototype, "prepareAndSubmitBatch");
      setGoogleFlowTab(tab);
      const provider = new GoogleFlowProvider();
      try {
        const p = provider.generateImageBatch([{ id: "shot-1", prompt: "Drift test" }], {
          modelId: "nano-banana-3",
          fallbackToDirect: false
        });
        const settled = p.catch((e) => e);
        await vi.runAllTimersAsync();
        const err = await settled;
        expect(err).toBeInstanceOf(Error);
        expect((err as Error).message).toMatch(/Could not maintain an isolated Google Flow project/i);
        expect(prepSpy).not.toHaveBeenCalled();
      } finally {
        prepSpy.mockRestore();
      }
    }

    // 4. F62 (opacity: 0): real JSDOM Start button with non-zero rect and opacity: 0 fails submitOrStopReady -> 0 navigate calls!
    {
      const chatPath = `/project/${projectA}/chat/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee`;
      const dom = new JSDOM(
        `<!doctype html><html><body>
          <flow-header-user-icon></flow-header-user-icon>
          <flow-creative-agent-prompt-box>
            <div class="ProseMirror" role="textbox" contenteditable="true"></div>
            <button type="button" class="generate-icon-button" aria-label="Start generation" style="opacity: 0">Submit</button>
          </flow-creative-agent-prompt-box>
        </body></html>`,
        { url: `https://flow.google.com${chatPath}`, runScripts: "outside-only" }
      );
      const win = dom.window as unknown as Window & typeof globalThis;
      Object.defineProperty(win.HTMLElement.prototype, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ x: 100, y: 100, width: 40, height: 40, top: 100, left: 100, right: 140, bottom: 140 })
      });
      const navigated: string[] = [];
      const tab: ExtensionTab = {
        async navigate(url: string) {
          navigated.push(url);
        },
        async download() {
          return PNG;
        },
        async evaluate(expr: string) {
          if (expr.includes("nt:flow:status")) {
            return {
              href: `https://flow.google.com${chatPath}`,
              pathname: chatPath,
              signedIn: true,
              firstProjectHref: null,
              projectHrefs: [],
              hasNewProjectButton: false
            };
          }
          if (expr.includes("nt:flow:project-ready")) return "unified-agent";
          if (expr.includes("nt:flow:check-block")) return { captcha: false, dialog: null, snackbar: null };
          return win.eval(expr);
        }
      };

      const prepSpy = vi
        .spyOn(FlowAgentClient.prototype, "prepareAndSubmitBatch")
        .mockRejectedValue(new FlowAgentError("FLOW_DOM_CHANGED", "probe", "Hidden submit button"));
      setGoogleFlowTab(tab);
      const provider = new GoogleFlowProvider();
      try {
        const p = provider.textToImage({ model: imageModel("nano-banana-3"), prompt: "Opacity zero test" });
        const settled = p.catch((e) => e);
        await vi.runAllTimersAsync();
        const err = await settled;
        expect(err).toBeInstanceOf(FlowAgentError);
        expect(navigated).toEqual([]);
      } finally {
        prepSpy.mockRestore();
        dom.window.close();
      }
    }
  });

  // L14: live unified Flow on /project/<id> wraps <flow-creative-agent-prompt-box> INSIDE <flow-prompt-box>
  // without a direct .settings-trigger-button -> must route to unified-agent, NOT legacy direct mode
  it("routes to unified-agent when flow-prompt-box wraps flow-creative-agent-prompt-box without a direct settings trigger (L14)", async () => {
    const projectId = "00000000-0000-4000-8000-000000000861";
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <flow-header-user-icon></flow-header-user-icon>
        <flow-prompt-box>
          <flow-creative-agent-prompt-box>
            <div class="ProseMirror" role="textbox" contenteditable="true"></div>
            <button type="button" class="settings-trigger-button">Nested Agent Settings</button>
            <button type="button" class="generate-icon-button" aria-label="Start generation">Submit</button>
          </flow-creative-agent-prompt-box>
        </flow-prompt-box>
      </body></html>`,
      { url: `https://flow.google.com/project/${projectId}`, runScripts: "outside-only" }
    );
    const win = dom.window as unknown as Window & typeof globalThis;
    Object.defineProperty(win.HTMLElement.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ x: 100, y: 100, width: 660, height: 156, top: 100, left: 100, right: 760, bottom: 256 })
    });

    let readinessResult: unknown = null;
    const tab: ExtensionTab = {
      async navigate() {},
      async download() {
        return PNG;
      },
      async evaluate(expr: string) {
        if (expr.includes("nt:flow:status")) {
          return {
            href: `https://flow.google.com/project/${projectId}`,
            pathname: `/project/${projectId}`,
            signedIn: true,
            firstProjectHref: null,
            projectHrefs: [],
            hasNewProjectButton: false
          };
        }
        if (expr.includes("nt:flow:project-ready")) {
          readinessResult = win.eval(expr);
          return readinessResult;
        }
        if (expr.includes("nt:flow:check-block")) return { captcha: false, dialog: null, snackbar: null };
        return win.eval(expr);
      }
    };

    const prepSpy = vi.spyOn(FlowAgentClient.prototype, "prepareAndSubmitBatch").mockImplementation(async (req) => ({
      request: req,
      activeRequest: req,
      indexMap: [0],
      projectId,
      uploadedReferences: [],
      composed: {
        batchTag: "NTB_L14",
        html: "<p>[NTB_L14#1/1] Wrapped shot</p>",
        plainText: "[NTB_L14#1/1] Wrapped shot",
        itemMarkers: ["[NTB_L14#1/1]"],
        expectedMentions: [],
        expectedNormalizedTexts: ["[NTB_L14#1/1] Wrapped shot"]
      },
      settingsChange: { previousConfirm: null, changedConfirm: false, projectId },
      confirmRestorationPending: false
    }));
    const obsSpy = vi.spyOn(FlowAgentClient.prototype, "observeAndDownloadBatch").mockImplementation(async () => ({
      mediaType: "image",
      projectId,
      settingsChange: { previousConfirm: null, changedConfirm: false, projectId },
      uploadedReferences: [],
      items: [
        {
          itemIndex: 0,
          itemId: "single-1",
          requestedPrompt: "Wrapped shot",
          expectedReferenceMediaIds: [],
          status: "succeeded",
          matchConfidence: "exact-marker",
          mediaId: "00000000-0000-4000-8000-000000000862",
          workflowId: null,
          generatedPrompt: "[NTB_L14#1/1] Wrapped shot",
          observedReferenceMediaIds: [],
          referenceMismatch: false,
          downloadUrl: `${IMAGE_BASE}=s0`,
          errorMessage: null,
          bytes: PNG,
          mimeType: "image/png"
        }
      ],
      unexpectedMediaIds: [],
      warnings: []
    }));

    setGoogleFlowTab(tab);
    const provider = new GoogleFlowProvider();
    try {
      const p = provider.imageToImage([PNG], {
        model: imageModel("nano-banana-3"),
        prompt: "Wrapped shot"
      });
      await vi.runAllTimersAsync();
      const bytes = await p;
      expect(readinessResult).toBe("unified-agent");
      expect(bytes).toEqual(PNG);
      expect(prepSpy).toHaveBeenCalledTimes(1);
      expect(obsSpy).toHaveBeenCalledTimes(1);
    } finally {
      prepSpy.mockRestore();
      obsSpy.mockRestore();
      dom.window.close();
    }
  });
});
