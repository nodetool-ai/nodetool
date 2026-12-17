import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import {
  flowImageDownloadUrl,
  flowVideoDownloadUrl,
  GoogleFlowProvider,
  resolveAspectRatio,
  setGoogleFlowMaxConcurrency,
  setGoogleFlowTab,
  setGoogleFlowTabFactory,
  stripFlowMediaSuffix,
  trustedClick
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

      const bytesForPrompt = (prompt: string): Uint8Array =>
        new Uint8Array(Buffer.from(`FLOW:${prompt}`));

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
    expect(results.map((b) => Buffer.from(b).toString())).toEqual([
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

    expect(results.map((b) => Buffer.from(b).toString())).toEqual(prompts.map((p) => `FLOW:${p}`));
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

    expect(outcomes[0]).toEqual({ status: "fulfilled", value: new Uint8Array(Buffer.from("FLOW:healthy-1")) });
    expect(outcomes[1].status).toBe("rejected");
    expect((outcomes[1] as PromiseRejectedResult).reason.message).toMatch(/Failed: boom-shot/);
    expect(outcomes[2].status).toBe("rejected");
    expect((outcomes[2] as PromiseRejectedResult).reason.message).toMatch(/CAPTCHA verification/i);
    expect(outcomes[3].status).toBe("rejected");
    expect((outcomes[3] as PromiseRejectedResult).reason.message).toMatch(/user cancelled shot/);
    expect(outcomes[4]).toEqual({ status: "fulfilled", value: new Uint8Array(Buffer.from("FLOW:healthy-2")) });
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
          return new Uint8Array(Buffer.from(`FLOW:${decoded}`));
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

    expect(Buffer.from(r0).toString()).toBe("FLOW:after-stale");
    expect(Buffer.from(r1).toString()).toBe("FLOW:fast-sibling");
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
});
