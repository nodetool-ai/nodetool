import { afterEach, describe, expect, it } from "vitest";
import { isCloudProvider, isSelfServeProvider, PROVIDER_IDS } from "@nodetool-ai/protocol";
import { BaseProvider } from "../../src/providers/base-provider.js";
import { dispatchCapability } from "../../src/node-context/provider-dispatch.js";
import type { ProviderCallHost } from "../../src/node-context/context-host.js";
import {
  buildSpeechTonePrompt,
  buildStylePrompt,
  clampSunoDuration,
  resolveSunoModelSpec,
  setSunoMaxConcurrency,
  setSunoTab,
  setSunoTabFactory,
  SunoProvider,
  type SunoClip
} from "../../src/providers/suno-provider.js";
import {
  SUNO_MODEL_SPECS,
  SUNO_SOUNDS_MODEL,
  SUNO_SPEECH_MODEL,
  SUNO_STEMS_ALL_MODEL,
  SUNO_STEMS_VOCALS_MODEL
} from "../../src/providers/suno-models.js";
import {
  resolveSunoVideoDuration,
  resolveSunoVisualAspect
} from "../../src/providers/suno-visuals.js";
import type { ExtensionTab } from "../../src/providers/extension-tab.js";
import type {
  ImageModel,
  MusicModel,
  SoundModel,
  VideoModel
} from "../../src/providers/types.js";

/** Minimal valid ID3-tagged MP3 header (`ID3...`). */
const MP3_BYTES = new Uint8Array([
  0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0xff, 0xfb, 0x90, 0x00
]);
/** Minimal valid ISO BMFF / M4A header (`ftypM4A `). */
const M4A_BYTES = new Uint8Array([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20, 0x00, 0x00, 0x00, 0x00
]);
/** Minimal valid RIFF WAVE header. */
const WAV_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20
]);
/** Minimal valid PNG signature. */
const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d
]);
/** Minimal valid JPEG signature. */
const JPEG_BYTES = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01
]);
/** Minimal valid MP4 header (`ftypisom`). */
const MP4_BYTES = new Uint8Array([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x00, 0x00
]);

const musicModel = (id: string): MusicModel => ({
  id,
  name: id,
  provider: PROVIDER_IDS.SUNO
});
const soundModel = (id = SUNO_SOUNDS_MODEL): SoundModel => ({
  id,
  name: id,
  provider: PROVIDER_IDS.SUNO
});
const imageModel = (id = "image-1"): ImageModel => ({
  id,
  name: id,
  provider: PROVIDER_IDS.SUNO
});
const videoModel = (id = "video-2"): VideoModel => ({
  id,
  name: id,
  provider: PROVIDER_IDS.SUNO
});

interface FakeSunoState {
  signedIn?: boolean;
  pathname?: string;
  credits?: number;
  downloadsRemaining?: number;
  currentModelLabel?: string;
  billingModels?: Array<{
    external_key: string;
    name: string;
    can_use?: boolean;
    is_default_model?: boolean;
    badges?: string[];
  }>;
  pickerModels?: string[];
  formDirty?: boolean;
  baselineClips?: SunoClip[];
  createdClips?: SunoClip[];
  clipPollStates?: SunoClip[][];
  uploadedClipDuration?: number;
  concatClipId?: string;
  stemClips?: SunoClip[];
  captchaVisible?: boolean;
  captchaAfterSubmit?: boolean;
  blockingDialog?: string | null;
  errorToastAfterSubmit?: string | null;
  authorizeFailure?: { reason?: string; message?: string } | null;
  prepareProcessingPolls?: number;
  wavUrl?: string;
  wavPollDelay?: number;
  downloadBytes?: Uint8Array;
  visualPollDelay?: number;
  visualOutputBytes?: Uint8Array;
  dropFirstClickAt?: boolean;
  onCreateClick?: () => SunoClip[];
}

interface FakeSunoRecorder {
  navigations: string[];
  remixUrls: string[];
  songUrls: string[];
  topTabs: number[];
  modes: string[];
  clearedForm: number;
  pickedModels: string[];
  styles: string[];
  lyrics: string[];
  simplePrompts: string[];
  excludeStyles: string[];
  titles: string[];
  genders: string[];
  durations: string[];
  audioInfluences: string[];
  soundFills: Array<{ prompt: string; radio: string; bpm: string }>;
  speechFills: Array<{ script: string; tone: string }>;
  stemModes: string[];
  audioUploads: number;
  concatCalls: Array<{ clipId: string; isInfill: boolean }>;
  visualUploads: Array<{ contentType: string }>;
  visualBodies: Array<Record<string, unknown>>;
  clicks: Array<{ x: number; y: number }>;
  bringToFrontCalls: number;
  authorizedClips: string[];
  preparedDownloads: Array<{ clipId: string; format: string }>;
  downloads: string[];
  wavConvertStarted: string[];
  releases: number;
}

function defaultBillingModels() {
  return SUNO_MODEL_SPECS.map((spec, index) => ({
    external_key: spec.id,
    name: spec.menuLabel,
    can_use: true,
    is_default_model: index === 0,
    badges: spec.requiresPro ? ["pro"] : []
  }));
}

function createFakeSunoTab(options: FakeSunoState = {}): {
  tab: ExtensionTab;
  rec: FakeSunoRecorder;
} {
  const rec: FakeSunoRecorder = {
    navigations: [],
    remixUrls: [],
    songUrls: [],
    topTabs: [],
    modes: [],
    clearedForm: 0,
    pickedModels: [],
    styles: [],
    lyrics: [],
    simplePrompts: [],
    excludeStyles: [],
    titles: [],
    genders: [],
    durations: [],
    audioInfluences: [],
    soundFills: [],
    speechFills: [],
    stemModes: [],
    audioUploads: 0,
    concatCalls: [],
    visualUploads: [],
    visualBodies: [],
    clicks: [],
    bringToFrontCalls: 0,
    authorizedClips: [],
    preparedDownloads: [],
    downloads: [],
    wavConvertStarted: [],
    releases: 0
  };

  const signedIn = options.signedIn ?? true;
  let pathname = options.pathname ?? "/create";
  let currentModel = options.currentModelLabel ?? "v6.1";
  let formDirty = options.formDirty ?? false;
  let lyricsText = "";
  let submitted = false;
  let stemsSubmitted = false;
  let clipPolls = 0;
  let preparePolls = 0;
  let wavPolls = 0;
  let wavStarted = false;
  let visualPolls = 0;
  let visualAssetCounter = 0;
  let submittedClips: SunoClip[] = [];
  let submitCount = 0;
  let lastClickDelivered = true;
  let dropRemaining = options.dropFirstClickAt ? 1 : 0;

  const baselineClips: SunoClip[] = options.baselineClips ?? [
    { id: "old-clip-1", status: "complete" }
  ];

  const defaultCreatedClips: SunoClip[] = options.createdClips ?? [
    { id: "new-clip-1", status: "submitted", model_name: "chirp-junco" },
    { id: "new-clip-2", status: "submitted", model_name: "chirp-junco" }
  ];

  const defaultPollStates: SunoClip[][] = options.clipPollStates ?? [
    [
      { ...defaultCreatedClips[0], status: "streaming" },
      { ...defaultCreatedClips[1], status: "streaming" }
    ],
    [
      { ...defaultCreatedClips[0], status: "complete", is_download_unlocked: false },
      { ...defaultCreatedClips[1], status: "complete", is_download_unlocked: false }
    ]
  ];

  const billingModels = options.billingModels ?? defaultBillingModels();
  const pickerModels =
    options.pickerModels ?? billingModels.map((m) => m.name);

  const tab: ExtensionTab = {
    async release() {
      rec.releases += 1;
    },
    async navigate(url: string) {
      rec.navigations.push(url);
      pathname = new URL(url).pathname;
    },
    async bringToFront() {
      rec.bringToFrontCalls += 1;
    },
    async clickAt(x: number, y: number) {
      rec.clicks.push({ x, y });
      if (dropRemaining > 0) {
        dropRemaining -= 1;
        lastClickDelivered = false;
        return;
      }
      lastClickDelivered = true;
      if (x === 333 && y === 444) {
        stemsSubmitted = true;
        return;
      }
      if (x === 301 || x === 302 || x === 303 || x === 304) {
        return;
      }
      submitted = true;
      submitCount += 1;
      clipPolls = 0;
      submittedClips = options.onCreateClick
        ? options.onCreateClick()
        : submitCount === 1
          ? defaultCreatedClips
          : [
              { id: `new-clip-${submitCount}-a`, status: "submitted", model_name: "chirp-junco" },
              { id: `new-clip-${submitCount}-b`, status: "submitted", model_name: "chirp-junco" }
            ];
    },
    async download(url: string) {
      rec.downloads.push(url);
      if (options.downloadBytes) return options.downloadBytes;
      if (url.includes("/visual/")) {
        if (options.visualOutputBytes) return options.visualOutputBytes;
        return url.endsWith(".mp4") ? MP4_BYTES : JPEG_BYTES;
      }
      if (url.endsWith(".wav")) return WAV_BYTES;
      if (url.endsWith(".m4a")) return M4A_BYTES;
      return MP3_BYTES;
    },
    async evaluate(expression: string) {
      const tag = /^\/\*nt:([^*\s]+)\*\//.exec(expression)?.[1] ?? "";
      if (tag === "suno-click-arm") {
        const nums = expression.match(/elementFromPoint\((\d+),\s*(\d+)\)/);
        return nums ? { x: Number(nums[1]), y: Number(nums[2]) } : { x: 400, y: 760 };
      }
      if (tag === "suno-click-verify") return lastClickDelivered;
      if (tag === "suno-click-cleanup") return false;
      if (tag === "suno-host") return "suno.com";
      if (tag === "suno-session-check") return signedIn;
      if (tag === "suno-path") return pathname;
      if (tag === "suno-ready") {
        if (!signedIn) return "signed-out";
        return pathname.endsWith("/create") ? "ready" : null;
      }
      if (tag === "suno-billing") {
        if (!signedIn) throw new Error("NT_NOT_SIGNED_IN");
        const remaining = options.downloadsRemaining ?? 20;
        return {
          status: 200,
          credits: options.credits ?? 550,
          download_usage: {
            current_period_downloads_limit: 20,
            current_period_downloads_used: Math.max(0, 20 - remaining),
            additional_download_remaining: Math.max(0, remaining - 20)
          },
          models: billingModels
        };
      }
      if (tag === "suno-check-blocking") {
        const captcha = Boolean(
          options.captchaVisible || (submitted && options.captchaAfterSubmit)
        );
        const dialog = options.blockingDialog ?? null;
        const toast =
          submitted && expression.includes("true")
            ? (options.errorToastAfterSubmit ?? null)
            : null;
        return { captcha, dialog, toast };
      }
      if (tag === "suno-top-tab") {
        const idx = /\[role="tab"\]'\)\[(\d+)\]/.exec(expression)?.[1];
        rec.topTabs.push(Number(idx ?? 0));
        return true;
      }
      if (tag === "suno-mode") {
        const idx = /modeTabs\[(\d+)\]/.exec(expression)?.[1];
        rec.modes.push(idx === "0" ? "simple" : "custom");
        return { ok: true };
      }
      if (tag === "suno-mode-ready") return true;
      if (tag === "suno-reset-leftovers") {
        if (formDirty) {
          formDirty = false;
          rec.clearedForm += 1;
        }
        lyricsText = "";
        return true;
      }
      if (tag === "suno-model-current") return currentModel;
      if (tag === "suno-model-open") return true;
      if (tag === "suno-model-pick") {
        const target = /targetLower = ("[^"]+")/.exec(expression)?.[1];
        const targetLabel = target ? (JSON.parse(target) as string) : "";
        const match = pickerModels.find(
          (m) => m.toLowerCase() === targetLabel.toLowerCase()
        );
        if (match) {
          currentModel = match;
          rec.pickedModels.push(match);
          return { picked: true, available: pickerModels };
        }
        return { picked: false, available: pickerModels };
      }
      if (tag === "suno-model-close") return true;
      if (tag === "suno-model-confirm") {
        const target = /=== ("[^"]+")/.exec(expression)?.[1];
        const targetLabel = target ? (JSON.parse(target) as string) : "";
        return currentModel.toLowerCase() === targetLabel.toLowerCase();
      }
      if (tag === "suno-set-styles") {
        const m = /setter\.call\(el, (".*")\)/.exec(expression)?.[1];
        if (m) rec.styles.push(JSON.parse(m) as string);
        return true;
      }
      if (tag === "suno-paste-lyrics") {
        const m = /setData\("text\/plain", (".*")\)/.exec(expression)?.[1];
        if (m) {
          lyricsText = JSON.parse(m) as string;
          rec.lyrics.push(lyricsText);
        }
        return true;
      }
      if (tag === "suno-lyrics-ready") return lyricsText.trim().length > 0;
      if (tag === "suno-set-exclude") {
        const m = /setter\.call\(el, (".*")\)/.exec(expression)?.[1];
        if (m) rec.excludeStyles.push(JSON.parse(m) as string);
        return true;
      }
      if (tag === "suno-set-title") {
        const m = /setter\.call\(el, (".*")\)/.exec(expression)?.[1];
        if (m) rec.titles.push(JSON.parse(m) as string);
        return true;
      }
      if (tag === "suno-set-gender") {
        const idx = /genderButtons\[(\d+)\]/.exec(expression)?.[1];
        rec.genders.push(idx === "0" ? "male" : "female");
        return true;
      }
      if (tag === "suno-set-audio-influence") {
        const m = /setter\.call\(range, ("[^"]+")\)/.exec(expression)?.[1];
        if (m) rec.audioInfluences.push(JSON.parse(m) as string);
        return true;
      }
      if (tag === "suno-duration-custom") return true;
      if (tag === "suno-duration-range") return true;
      if (tag === "suno-set-duration") {
        const m = /setter\.call\(range, ("[^"]+")\)/.exec(expression)?.[1];
        if (m) rec.durations.push(JSON.parse(m) as string);
        return true;
      }
      if (tag === "suno-set-simple") {
        const m = /setter\.call\(el, (".*")\)/.exec(expression)?.[1];
        if (m) rec.simplePrompts.push(JSON.parse(m) as string);
        return true;
      }
      if (tag === "suno-sound-ready") return true;
      if (tag === "suno-fill-sound") {
        const promptM = /taSetter\.call\(ta, (".*")\)/.exec(expression)?.[1];
        const radioM = /radioVal = ("[^"]+")/.exec(expression)?.[1];
        const bpmM = /inSetter\?\.call\(bpmInput, ("[^"]*")\)/.exec(expression)?.[1];
        rec.soundFills.push({
          prompt: promptM ? (JSON.parse(promptM) as string) : "",
          radio: radioM ? (JSON.parse(radioM) as string) : "",
          bpm: bpmM ? (JSON.parse(bpmM) as string) : ""
        });
        return true;
      }
      if (tag === "suno-speech-ready") return true;
      if (tag === "suno-fill-speech") {
        const scriptM = /setter\.call\(scriptEl, (".*")\)/.exec(expression)?.[1];
        const toneM = /setter\.call\(toneEl, (".*")\)/.exec(expression)?.[1];
        rec.speechFills.push({
          script: scriptM ? (JSON.parse(scriptM) as string) : "",
          tone: toneM ? (JSON.parse(toneM) as string) : ""
        });
        return true;
      }
      if (tag === "suno-audio-upload") {
        rec.audioUploads += 1;
        return { httpStatus: 200, uploadId: `upload-${rec.audioUploads}` };
      }
      if (tag === "suno-audio-upload-poll") {
        return { status: "complete" };
      }
      if (tag === "suno-audio-init-clip") {
        return { httpStatus: 200, clip_id: "uploaded-clip-1" };
      }
      if (tag === "suno-remix-nav") {
        const urlM = /location\.assign\((".*")\)/.exec(expression)?.[1];
        if (urlM) {
          const url = JSON.parse(urlM) as string;
          rec.remixUrls.push(url);
          pathname = new URL(url).pathname;
        }
        return true;
      }
      if (tag === "suno-remix-ready") return true;
      if (tag === "suno-concat") {
        const idM = /clip_id: ("[^"]+")/.exec(expression)?.[1];
        const infM = /is_infill: (true|false)/.exec(expression)?.[1];
        rec.concatCalls.push({
          clipId: idM ? (JSON.parse(idM) as string) : "",
          isInfill: infM === "true"
        });
        return options.concatClipId
          ? { ok: true, id: options.concatClipId }
          : { ok: false };
      }
      if (tag === "suno-song-nav") {
        const urlM = /location\.assign\((".*")\)/.exec(expression)?.[1];
        if (urlM) {
          const url = JSON.parse(urlM) as string;
          rec.songUrls.push(url);
          pathname = new URL(url).pathname;
        }
        return true;
      }
      if (tag === "suno-song-more") return { x: 301, y: 200 };
      if (tag === "suno-song-edit") return { x: 302, y: 240 };
      if (tag === "suno-song-get-stems") return { x: 303, y: 280 };
      if (tag === "suno-stems-mode-btn") {
        const m = /\.includes\(("[^"]+")\)/.exec(expression)?.[1];
        if (m) rec.stemModes.push(JSON.parse(m) as string);
        return { x: 304, y: 360 };
      }
      if (tag === "suno-stems-extract-btn") {
        return { x: 333, y: 444 };
      }
      if (tag === "suno-clip-stems") {
        if (!stemsSubmitted) return [];
        return (
          options.stemClips ?? [
            {
              id: "stem-vocals",
              status: "complete",
              title: "Song (Lead Vocal)",
              metadata: { stem_task: "extract", stem_type_group_name: "Lead Vocal" }
            },
            {
              id: "stem-inst",
              status: "complete",
              title: "Song (Without Lead Vocal)",
              metadata: { stem_task: "remove", stem_type_group_name: "Lead Vocal" }
            },
            {
              id: "stem-silent",
              status: "complete",
              title: "Silent",
              metadata: { stem_name: "Brass", is_loudness_under_threshold: true }
            }
          ]
        );
      }
      if (tag === "suno-feed") {
        if (!signedIn) throw new Error("NT_NOT_SIGNED_IN");
        return submitted ? [...submittedClips, ...baselineClips] : baselineClips;
      }
      if (tag === "suno-submit-btn") {
        return { x: 480, y: 780 };
      }
      if (tag === "suno-clips") {
        if (!signedIn) throw new Error("NT_NOT_SIGNED_IN");
        const idsM = /const ids = (\[[^\]]*\])/.exec(expression)?.[1];
        const requestedIds = idsM ? (JSON.parse(idsM) as string[]) : [];
        if (requestedIds.length === 1 && requestedIds[0] === "uploaded-clip-1") {
          return [
            {
              id: "uploaded-clip-1",
              status: "complete",
              metadata: { duration: options.uploadedClipDuration ?? 24 }
            }
          ];
        }
        if (options.concatClipId && requestedIds.includes(options.concatClipId)) {
          return [{ id: options.concatClipId, status: "complete" }];
        }
        if (stemsSubmitted && requestedIds.some((id) => id.startsWith("stem-"))) {
          return (
            options.stemClips ?? [
              {
                id: "stem-vocals",
                status: "complete",
                title: "Song (Lead Vocal)",
                metadata: { stem_task: "extract", stem_type_group_name: "Lead Vocal" }
              },
              {
                id: "stem-inst",
                status: "complete",
                title: "Song (Without Lead Vocal)",
                metadata: { stem_task: "remove", stem_type_group_name: "Lead Vocal" }
              },
              {
                id: "stem-silent",
                status: "complete",
                title: "Silent",
                metadata: { stem_name: "Brass", is_loudness_under_threshold: true }
              }
            ]
          );
        }
        const stateIndex = Math.min(clipPolls++, defaultPollStates.length - 1);
        if (submitCount > 1 && !options.clipPollStates) {
          return submittedClips.map((c) => ({
            ...c,
            status: stateIndex === 0 ? "streaming" : "complete",
            is_download_unlocked: false
          }));
        }
        return defaultPollStates[stateIndex];
      }
      if (tag === "suno-dl-authorize") {
        const m = /item_id: ("[^"]+")/.exec(expression)?.[1];
        const clipId = m ? (JSON.parse(m) as string) : "";
        rec.authorizedClips.push(clipId);
        if (options.authorizeFailure) {
          return {
            httpStatus: 200,
            ok: false,
            reason: options.authorizeFailure.reason,
            message: options.authorizeFailure.message
          };
        }
        return { httpStatus: 200, ok: true };
      }
      if (tag === "suno-dl-prepare") {
        const idMatch = /encodeURIComponent\(("[^"]+")\)/.exec(expression)?.[1];
        const fmtMatch = /\?format=" \+ ("[^"]+")/.exec(expression)?.[1];
        const clipId = idMatch ? (JSON.parse(idMatch) as string) : "clip";
        const format = fmtMatch ? (JSON.parse(fmtMatch) as string) : "mp3";
        rec.preparedDownloads.push({ clipId, format });
        preparePolls += 1;
        if (preparePolls <= (options.prepareProcessingPolls ?? 0)) {
          return { httpStatus: 200, ok: true, status: "processing" };
        }
        return {
          httpStatus: 200,
          ok: true,
          status: "ready",
          download_url: `https://suno-data-uploads.s3.amazonaws.com/studio/uploads/${clipId}.${format}`
        };
      }
      if (tag === "suno-wav-get") return null;
      if (tag === "suno-wav-start") {
        wavStarted = true;
        const m = /encodeURIComponent\(("[^"]+")\)/.exec(expression)?.[1];
        if (m) rec.wavConvertStarted.push(JSON.parse(m) as string);
        return true;
      }
      if (tag === "suno-wav-poll") {
        wavPolls += 1;
        if (!wavStarted || wavPolls < (options.wavPollDelay ?? 1)) return null;
        return options.wavUrl ?? "https://cdn.suno.com/wav/new-clip-1.wav";
      }
      if (tag === "suno-visual-models") {
        return { status: 200, models: [] };
      }
      if (tag === "suno-visual-upload") {
        const ctM = /contentType: ("[^"]+")/.exec(expression)?.[1];
        const contentType = ctM ? (JSON.parse(ctM) as string) : "image/png";
        rec.visualUploads.push({ contentType });
        visualAssetCounter += 1;
        return {
          httpStatus: 200,
          assetId: `ast_upload_${visualAssetCounter}`,
          status: "ready"
        };
      }
      if (tag === "suno-visual-create") {
        const bodyM = /\.\.\.(\{[\s\S]*?\}),\s*idempotencyKey/.exec(expression)?.[1];
        if (bodyM) {
          rec.visualBodies.push(JSON.parse(bodyM) as Record<string, unknown>);
        }
        return { httpStatus: 201, id: "gen_visual_1" };
      }
      if (tag === "suno-visual-poll") {
        visualPolls += 1;
        if (visualPolls <= (options.visualPollDelay ?? 0)) {
          return {
            id: "gen_visual_1",
            status: "running",
            takes: [{ status: "pending" }]
          };
        }
        const lastBody = rec.visualBodies.at(-1);
        const isVideo =
          lastBody?.task === "text_to_video" ||
          lastBody?.task === "image_to_video" ||
          lastBody?.task === "extend";
        return {
          id: "gen_visual_1",
          status: "succeeded",
          takes: [
            {
              status: "succeeded",
              assetId: isVideo ? "ast_out_video" : "ast_out_image",
              asset: {
                id: isVideo ? "ast_out_video" : "ast_out_image",
                url: isVideo
                  ? "https://cdn1.suno.ai/visual/out.mp4"
                  : "https://cdn1.suno.ai/visual/out.jpg"
              }
            }
          ]
        };
      }
      if (tag === "suno-visual-dl-prep") {
        const isVideo = expression.includes("ast_out_video");
        return {
          httpStatus: 200,
          status: "ready",
          downloadUrl: isVideo
            ? "https://cdn1.suno.ai/visual/c2pa_out.mp4"
            : "https://cdn1.suno.ai/visual/c2pa_out.jpg"
        };
      }
      throw new Error(`Unhandled fake Suno evaluation tag: ${tag || expression.slice(0, 80)}`);
    }
  };

  return { tab, rec };
}

afterEach(() => {
  setSunoTab(null);
  setSunoTabFactory(null);
  setSunoMaxConcurrency(null);
});

describe("SunoProvider pure helpers", () => {
  it("clamps and rounds durations to 5-second steps within 10..360s", () => {
    expect(clampSunoDuration(4)).toBe(10);
    expect(clampSunoDuration(12)).toBe(10);
    expect(clampSunoDuration(13)).toBe(15);
    expect(clampSunoDuration(90)).toBe(90);
    expect(clampSunoDuration(500)).toBe(360);
  });

  it("appends conditioning metadata without duplicating already-present values", () => {
    expect(
      buildStylePrompt("synthwave", { bpm: 124, key: "A minor", timeSignature: 4 })
    ).toBe("synthwave, 124 BPM, A minor, 4/4");
    expect(
      buildStylePrompt("124 BPM A minor synthwave 4/4", {
        bpm: 124,
        key: "A minor",
        timeSignature: 4
      })
    ).toBe("124 BPM A minor synthwave 4/4");
  });

  it("builds speech tone prompt from voice, instructions, language, and speed", () => {
    expect(
      buildSpeechTonePrompt({
        text: "Hello",
        model: SUNO_SPEECH_MODEL,
        voice: "deep narrator",
        instructions: "warm studio mic",
        language: "English",
        speed: 0.7
      })
    ).toBe("deep narrator, warm studio mic, spoken in English, slow deliberate pacing");
  });

  it("skips invalid or non-positive conditioning values and trims the prompt", () => {
    expect(buildStylePrompt("  lofi  ", {})).toBe("lofi");
    expect(
      buildStylePrompt("lofi", { bpm: Number.NaN, key: "   ", timeSignature: 0 })
    ).toBe("lofi");
    expect(buildStylePrompt("lofi", { bpm: -3, timeSignature: Infinity })).toBe("lofi");
    expect(buildStylePrompt("", { bpm: 90.4, timeSignature: 3.6 })).toBe("90 BPM, 4/4");
    expect(buildStylePrompt("lofi 90 bpm", { bpm: 120 })).toBe("lofi 90 bpm");
    expect(buildStylePrompt("In C Major", { key: "c major" })).toBe("In C Major");
  });

  it("builds speech tone prompt with neutral speed, blanks, and the length cap", () => {
    const base = { text: "Hello", model: SUNO_SPEECH_MODEL };
    expect(buildSpeechTonePrompt({ ...base, speed: 1 })).toBe("");
    expect(buildSpeechTonePrompt({ ...base, speed: 0.85 })).toBe("");
    expect(buildSpeechTonePrompt({ ...base, speed: 1.15 })).toBe("");
    expect(buildSpeechTonePrompt({ ...base, speed: 1.2 })).toBe("brisk energetic pacing");
    expect(buildSpeechTonePrompt({ ...base, speed: 0 })).toBe("");
    expect(buildSpeechTonePrompt({ ...base, speed: Number.NaN })).toBe("");
    expect(
      buildSpeechTonePrompt({ ...base, voice: "  ", instructions: " calm ", language: " " })
    ).toBe("calm");
    expect(buildSpeechTonePrompt({ ...base, voice: "x".repeat(5000) }).length).toBeLessThan(5000);
  });

  it("resolves model ids case-insensitively, prefers the live default, and falls back to captured specs", () => {
    const [first, second] = SUNO_MODEL_SPECS;
    expect(resolveSunoModelSpec(first.id.toUpperCase())).toBe(first);
    expect(resolveSunoModelSpec(`  ${second.menuLabel.toUpperCase()} `)).toBe(second);
    expect(resolveSunoModelSpec(null)).toBe(SUNO_MODEL_SPECS[0]);
    expect(resolveSunoModelSpec("")).toBe(SUNO_MODEL_SPECS[0]);

    const live = [
      { ...first, id: "live-a", menuLabel: "A", isDefault: false },
      { ...second, id: "live-b", menuLabel: "B", isDefault: true }
    ];
    expect(resolveSunoModelSpec("auto", live).id).toBe("live-b");
    expect(resolveSunoModelSpec("", live.map((m) => ({ ...m, isDefault: false }))).id).toBe(
      "live-a"
    );
    expect(resolveSunoModelSpec("LIVE-A", live).id).toBe("live-a");
    expect(resolveSunoModelSpec(first.id, live)).toBe(first);
    expect(resolveSunoModelSpec("auto", [])).toBe(SUNO_MODEL_SPECS[0]);
    expect(() => resolveSunoModelSpec("nope", live)).toThrow(
      "Unknown Suno model: nope. Available: live-a, live-b"
    );
  });

  it("resolves canonical model ids, picker labels, auto, and rejects stem ids for songs", () => {
    expect(resolveSunoModelSpec("chirp-junco").menuLabel).toBe("v6.1");
    expect(resolveSunoModelSpec("v6-mini").id).toBe("chirp-goose");
    expect(resolveSunoModelSpec("auto").id).toBe("chirp-junco");
    expect(() => resolveSunoModelSpec(SUNO_STEMS_ALL_MODEL)).toThrow(/separates stems/);
    expect(() => resolveSunoModelSpec("nonexistent-model")).toThrow(/Unknown Suno model/);
  });

  it("resolves visual aspect ratios and clamps video durations", () => {
    expect(resolveSunoVisualAspect("16:9", ["1:1", "9:16", "16:9"], "1:1")).toBe("16:9");
    expect(resolveSunoVisualAspect(undefined, ["1:1", "9:16", "16:9"], "1:1", 1080, 1920)).toBe(
      "9:16"
    );
    expect(
      resolveSunoVideoDuration(22, {
        id: "video-2",
        name: "Suno Video Standard",
        aspectRatios: ["16:9"],
        durations: [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
        defaultDurationSec: 5,
        resolutions: ["720p"],
        defaultResolution: "720p",
        maxReferenceImages: 9,
        maxPromptChars: 30_000
      })
    ).toBe(15);
  });
});

describe("SunoProvider", () => {
  it("requires no secrets, stays off the cloud profile, exposes all 12 capabilities, and rejects chat cleanly", async () => {
    expect(SunoProvider.requiredSecrets()).toEqual([]);
    expect(isCloudProvider(PROVIDER_IDS.SUNO)).toBe(false);
    expect(isSelfServeProvider(PROVIDER_IDS.SUNO)).toBe(true);

    const provider = new SunoProvider();
    expect(provider.supportsStreamingTextToSpeech()).toBe(false);
    expect(provider.getCapabilities()).toEqual(
      expect.arrayContaining([
        "text_to_music",
        "text_to_sound",
        "text_to_speech",
        "music_cover",
        "music_extend",
        "music_inpaint",
        "stem_separation",
        "text_to_image",
        "image_to_image",
        "text_to_video",
        "image_to_video",
        "extend_video"
      ])
    );

    const musicModels = await provider.getAvailableMusicModels();
    expect(musicModels.map((m) => m.id)).toEqual([
      "chirp-junco",
      "chirp-junco-wild",
      "chirp-hawk",
      "chirp-hawk-wild",
      "chirp-goose",
      SUNO_STEMS_ALL_MODEL,
      SUNO_STEMS_VOCALS_MODEL
    ]);
    expect((await provider.getAvailableSoundModels()).map((m) => m.id)).toEqual([
      SUNO_SOUNDS_MODEL
    ]);
    expect((await provider.getAvailableTTSModels()).map((m) => m.id)).toEqual([
      SUNO_SPEECH_MODEL
    ]);
    expect((await provider.getAvailableImageModels()).map((m) => m.id)).toEqual([
      "image-1",
      "image-2",
      "image-4"
    ]);
    expect((await provider.getAvailableVideoModels()).map((m) => m.id)).toEqual([
      "video-1",
      "video-2"
    ]);

    await expect(
      provider.generateMessage({
        messages: [{ role: "user", content: "hi" }],
        model: "chirp-junco"
      })
    ).rejects.toThrow(/does not support chat generation/i);
    await expect(async () => {
      for await (const _ of provider.generateMessages({
        messages: [{ role: "user", content: "hi" }],
        model: "chirp-junco"
      })) {
        // unreachable
      }
    }).rejects.toThrow(/does not support chat generation/i);
  });

  it("generates instrumental music in Custom mode, authorizes, and downloads MP3", async () => {
    const { tab, rec } = createFakeSunoTab({
      pathname: "/discover",
      currentModelLabel: "v6-mini",
      formDirty: true,
      prepareProcessingPolls: 1
    });
    setSunoTab(tab);

    const provider = new SunoProvider();
    const result = await provider.textToMusic({
      model: musicModel("chirp-junco"),
      prompt: "ambient modular synth with warm analog pads"
    });

    expect(rec.navigations).toEqual(["https://suno.com/create"]);
    expect(rec.modes).toEqual(["custom"]);
    expect(rec.clearedForm).toBe(1);
    expect(rec.pickedModels).toEqual(["v6.1"]);
    expect(rec.styles).toEqual(["ambient modular synth with warm analog pads"]);
    expect(rec.lyrics).toEqual([]);
    expect(rec.clicks).toEqual([{ x: 480, y: 780 }]);
    expect(rec.authorizedClips).toEqual(["new-clip-1"]);
    expect(rec.preparedDownloads).toEqual([
      { clipId: "new-clip-1", format: "mp3" },
      { clipId: "new-clip-1", format: "mp3" }
    ]);
    expect(rec.downloads).toEqual([
      "https://suno-data-uploads.s3.amazonaws.com/studio/uploads/new-clip-1.mp3"
    ]);
    expect(result.mimeType).toBe("audio/mpeg");
    expect(result.data).toEqual(MP3_BYTES);
    expect(rec.releases).toBe(1);
  });

  it("fills lyrics, conditioning, options, clamped duration, and supports m4a export", async () => {
    const { tab, rec } = createFakeSunoTab({ currentModelLabel: "v6.1" });
    setSunoTab(tab);

    const provider = new SunoProvider();
    const result = await provider.textToMusic({
      model: musicModel("chirp-junco"),
      prompt: "indie rock",
      lyrics: "[Verse]\nCity lights glow in the rain",
      bpm: 118,
      key: "D minor",
      durationSeconds: 32,
      audioFormat: "m4a",
      providerOptions: {
        negativeTags: "heavy metal",
        title: "Rainy Lights",
        vocalGender: "female",
        clipIndex: 1
      }
    });

    expect(rec.pickedModels).toEqual([]);
    expect(rec.styles).toEqual(["indie rock, 118 BPM, D minor"]);
    expect(rec.lyrics).toEqual(["[Verse]\nCity lights glow in the rain"]);
    expect(rec.excludeStyles).toEqual(["heavy metal"]);
    expect(rec.titles).toEqual(["Rainy Lights"]);
    expect(rec.genders).toEqual(["female"]);
    expect(rec.durations).toEqual(["30"]);
    expect(rec.authorizedClips).toEqual(["new-clip-2"]);
    expect(rec.downloads).toEqual([
      "https://suno-data-uploads.s3.amazonaws.com/studio/uploads/new-clip-2.m4a"
    ]);
    expect(result.mimeType).toBe("audio/mp4");
    expect(result.data).toEqual(M4A_BYTES);
  });

  it("supports Simple mode when providerOptions.mode is 'simple'", async () => {
    const { tab, rec } = createFakeSunoTab({ currentModelLabel: "v6" });
    setSunoTab(tab);

    const provider = new SunoProvider();
    await provider.textToMusic({
      model: musicModel("chirp-hawk"),
      prompt: "an upbeat acoustic folk song about morning coffee",
      providerOptions: { mode: "simple" }
    });

    expect(rec.modes).toEqual(["simple"]);
    expect(rec.simplePrompts).toEqual([
      "an upbeat acoustic folk song about morning coffee"
    ]);
    expect(rec.styles).toEqual([]);
    expect(rec.lyrics).toEqual([]);
  });

  it("converts and downloads WAV when audioFormat is 'wav'", async () => {
    const { tab, rec } = createFakeSunoTab({
      wavUrl: "https://cdn.suno.com/wav/new-clip-1.wav"
    });
    setSunoTab(tab);

    const provider = new SunoProvider();
    const result = await provider.textToMusic({
      model: musicModel("chirp-junco"),
      prompt: "solo cello",
      audioFormat: "wav"
    });

    expect(rec.authorizedClips).toEqual(["new-clip-1"]);
    expect(rec.wavConvertStarted).toEqual(["new-clip-1"]);
    expect(rec.downloads).toEqual(["https://cdn.suno.com/wav/new-clip-1.wav"]);
    expect(result.mimeType).toBe("audio/wav");
    expect(result.data).toEqual(WAV_BYTES);
  });

  it("generates sound effects and loops via the Sounds tab and dispatches text_to_sound", async () => {
    const { tab, rec } = createFakeSunoTab();
    setSunoTab(tab);

    const provider = new SunoProvider();
    const host: ProviderCallHost = {
      getProvider: async () => provider as unknown as BaseProvider,
      resolveMessageMediaUris: async (m) => m,
      loadMediaRefBytes: async () => new Uint8Array(),
      resolveAssetBytes: async () => new Uint8Array()
    } as unknown as ProviderCallHost;

    const result = (await dispatchCapability(
      host,
      provider as unknown as BaseProvider,
      {
        provider: PROVIDER_IDS.SUNO,
        capability: "text_to_sound",
        model: SUNO_SOUNDS_MODEL,
        params: {
          prompt: "crisp wooden door knock with soft room reverb",
          loop: true,
          bpm: 120
        }
      }
    )) as { data: Uint8Array; mimeType: string };

    expect(rec.topTabs).toEqual([2]);
    expect(rec.soundFills).toEqual([
      {
        prompt: "crisp wooden door knock with soft room reverb",
        radio: "loop",
        bpm: "120"
      }
    ]);
    expect(result.mimeType).toBe("audio/mpeg");
    expect(result.data).toEqual(MP3_BYTES);

    await expect(
      provider.textToSound({ model: soundModel(), prompt: "   " })
    ).rejects.toThrow(/non-empty prompt/);
    await expect(
      provider.textToSound({ model: soundModel(), prompt: "x".repeat(501) })
    ).rejects.toThrow(/exceeds 500/);
  });

  it("generates speech via the Speech tab using textToSpeechEncoded", async () => {
    const { tab, rec } = createFakeSunoTab();
    setSunoTab(tab);

    const provider = new SunoProvider();
    const result = await provider.textToSpeechEncoded({
      model: SUNO_SPEECH_MODEL,
      text: "Welcome to the studio.",
      voice: "calm baritone",
      instructions: "close radio mic"
    });

    expect(rec.topTabs).toEqual([1]);
    expect(rec.speechFills).toEqual([
      {
        script: "Welcome to the studio.",
        tone: "calm baritone, close radio mic"
      }
    ]);
    expect(result?.mimeType).toBe("audio/mpeg");
    expect(result?.data).toEqual(MP3_BYTES);

    await expect(
      provider.textToSpeechEncoded({ model: SUNO_SPEECH_MODEL, text: "  " })
    ).rejects.toThrow(/non-empty text/);
  });

  it("uploads source audio and covers a track with Audio Influence strength", async () => {
    const { tab, rec } = createFakeSunoTab();
    setSunoTab(tab);

    const provider = new SunoProvider();
    const result = await provider.musicCover(WAV_BYTES, {
      model: musicModel("chirp-junco"),
      prompt: "bossa nova acoustic guitar",
      strength: 0.72,
      instrumental: true
    });

    expect(rec.audioUploads).toBe(1);
    expect(rec.remixUrls).toEqual([
      "https://suno.com/create?remix_clip=uploaded-clip-1&remix_type=cover"
    ]);
    expect(rec.styles).toEqual(["bossa nova acoustic guitar"]);
    expect(rec.audioInfluences).toEqual(["72"]);
    expect(rec.lyrics).toEqual([]);
    expect(result.data).toEqual(MP3_BYTES);
  });

  it("uploads source audio, extends forward, and concatenates the full song", async () => {
    const { tab, rec } = createFakeSunoTab({
      uploadedClipDuration: 30,
      concatClipId: "concat-clip-1"
    });
    setSunoTab(tab);

    const provider = new SunoProvider();
    await expect(
      provider.musicExtend(WAV_BYTES, {
        model: musicModel("chirp-junco"),
        extendBeforeSeconds: 10
      })
    ).rejects.toThrow(/forward only/);

    const result = await provider.musicExtend(WAV_BYTES, {
      model: musicModel("chirp-junco"),
      prompt: "soaring guitar solo outro",
      continueAtSeconds: 18,
      extendAfterSeconds: 20
    });

    expect(rec.audioUploads).toBe(1);
    expect(rec.remixUrls).toEqual([
      "https://suno.com/create?remix_clip=uploaded-clip-1&remix_type=extend&start=18&end=30"
    ]);
    expect(rec.durations).toEqual(["20"]);
    expect(rec.concatCalls).toEqual([{ clipId: "new-clip-1", isInfill: false }]);
    expect(rec.authorizedClips).toEqual(["concat-clip-1"]);
    expect(result.data).toEqual(MP3_BYTES);
  });

  it("inpaints with replace_section (+ concat) and layer modes (vocals & instrumental)", async () => {
    const { tab, rec } = createFakeSunoTab({
      uploadedClipDuration: 24,
      concatClipId: "infill-concat-1"
    });
    setSunoTab(tab);

    const provider = new SunoProvider();
    await expect(
      provider.musicInpaint(WAV_BYTES, {
        model: musicModel("chirp-junco"),
        mode: "extract"
      })
    ).rejects.toThrow(/separateStems/);

    const replaced = await provider.musicInpaint(WAV_BYTES, {
      model: musicModel("chirp-junco"),
      mode: "replace",
      startSeconds: 4,
      endSeconds: 12,
      prompt: "jazz saxophone bridge"
    });
    expect(rec.remixUrls[0]).toBe(
      "https://suno.com/create?remix_clip=uploaded-clip-1&remix_type=replace_section&start=4&end=12"
    );
    expect(rec.concatCalls).toEqual([{ clipId: "new-clip-1", isInfill: true }]);
    expect(replaced.data).toEqual(MP3_BYTES);

    const layeredVocals = await provider.musicInpaint(WAV_BYTES, {
      model: musicModel("chirp-junco"),
      mode: "layer",
      track: "vocals",
      prompt: "soulful lead vocal",
      lyrics: "[Chorus]\nShine on through the night"
    });
    expect(rec.remixUrls[1]).toBe(
      "https://suno.com/create?remix_clip=uploaded-clip-1&remix_type=add_vocal"
    );
    expect(layeredVocals.data).toEqual(MP3_BYTES);

    await provider.musicInpaint(WAV_BYTES, {
      model: musicModel("chirp-junco"),
      mode: "layer",
      track: "instrumental",
      prompt: "funk bass and tight drums"
    });
    expect(rec.remixUrls[2]).toBe(
      "https://suno.com/create?remix_clip=uploaded-clip-1&remix_type=add_instrumental"
    );
  });

  it("separates stems via Get stems dialog and filters silent stems", async () => {
    const { tab, rec } = createFakeSunoTab();
    setSunoTab(tab);

    const provider = new SunoProvider();
    const out = await provider.separateStems(WAV_BYTES, {
      model: musicModel(SUNO_STEMS_VOCALS_MODEL)
    });

    expect(rec.audioUploads).toBe(1);
    expect(rec.songUrls).toEqual(["https://suno.com/song/uploaded-clip-1"]);
    expect(rec.stemModes).toEqual(["split from mix"]);
    expect(out.stems.map((s) => s.name)).toEqual(["lead_vocal", "instrumental"]);
    expect(out.stems.every((s) => s.mimeType === "audio/mpeg")).toBe(true);
    expect(rec.authorizedClips).toEqual(["stem-vocals", "stem-inst"]);

    await expect(
      provider.separateStems(WAV_BYTES, { model: musicModel("chirp-junco") })
    ).rejects.toThrow(/Unknown Suno stem model/);
  });

  it("generates and edits images and videos via Suno Visuals REST API", async () => {
    const { tab, rec } = createFakeSunoTab({ visualPollDelay: 1 });
    setSunoTab(tab);

    const provider = new SunoProvider();

    const t2i = await provider.textToImage({
      model: imageModel("image-1"),
      prompt: "sunlit studio guitar",
      aspectRatio: "16:9"
    });
    expect(t2i).toEqual(JPEG_BYTES);
    expect(rec.visualBodies[0]).toMatchObject({
      task: "text_to_image",
      model: "image-1",
      prompt: "sunlit studio guitar",
      takes: 1,
      aspect: "16:9"
    });

    const i2i = await provider.imageToImage([PNG_BYTES], {
      model: imageModel("image-2"),
      prompt: "watercolor painting style"
    });
    expect(i2i).toEqual(JPEG_BYTES);
    expect(rec.visualUploads[0]).toEqual({ contentType: "image/png" });
    expect(rec.visualBodies[1]).toMatchObject({
      task: "image_edit",
      model: "image-2",
      inputs: [{ ref: "ast_upload_1", role: "reference" }]
    });

    const t2v = await provider.textToVideo({
      model: videoModel("video-1"),
      prompt: "slow pan across vinyl records",
      durationSeconds: 8,
      aspectRatio: "9:16"
    });
    expect(t2v).toEqual(MP4_BYTES);
    expect(rec.visualBodies[2]).toMatchObject({
      task: "text_to_video",
      model: "video-1",
      durationSec: 8,
      resolution: "480p",
      aspect: "9:16"
    });

    const i2v = await provider.imageToVideo(PNG_BYTES, {
      model: videoModel("video-2"),
      prompt: "gentle camera push in",
      endImage: JPEG_BYTES,
      durationSeconds: 10
    });
    expect(i2v).toEqual(MP4_BYTES);
    expect(rec.visualBodies[3]).toMatchObject({
      task: "image_to_video",
      model: "video-2",
      durationSec: 10,
      resolution: "720p",
      inputs: [
        { ref: "ast_upload_2", role: "first_frame" },
        { ref: "ast_upload_3", role: "last_frame" }
      ]
    });

    await expect(
      provider.extendVideo(MP4_BYTES, {
        model: videoModel("video-2"),
        prompt: "continue motion",
        mode: "start",
        durationSeconds: 5
      })
    ).rejects.toThrow(/forward only/);

    const extV = await provider.extendVideo(MP4_BYTES, {
      model: videoModel("video-2"),
      prompt: "continue smoothly",
      mode: "end",
      durationSeconds: 6
    });
    expect(extV).toEqual(MP4_BYTES);
    expect(rec.visualUploads.at(-1)).toEqual({ contentType: "video/mp4" });
    expect(rec.visualBodies[4]).toMatchObject({
      task: "extend",
      model: "video-2",
      durationSec: 6,
      inputs: [{ ref: "ast_upload_4", role: "source" }]
    });
  });

  it("falls back to the sibling clip if clip 0 fails", async () => {
    const { tab, rec } = createFakeSunoTab({
      clipPollStates: [
        [
          {
            id: "new-clip-1",
            status: "error",
            metadata: { error_message: "generation error" }
          },
          {
            id: "new-clip-2",
            status: "complete",
            is_download_unlocked: true
          }
        ]
      ]
    });
    setSunoTab(tab);

    const provider = new SunoProvider();
    const result = await provider.textToMusic({
      model: musicModel("chirp-junco"),
      prompt: "ambient piano"
    });

    expect(rec.authorizedClips).toEqual([]);
    expect(rec.downloads).toEqual([
      "https://suno-data-uploads.s3.amazonaws.com/studio/uploads/new-clip-2.mp3"
    ]);
    expect(result.data).toEqual(MP3_BYTES);
  });

  it("fails with the first clip's error detail when every clip errors", async () => {
    const { tab } = createFakeSunoTab({
      clipPollStates: [
        [
          { id: "new-clip-1", status: "error", metadata: { error_message: "bad lyrics" } },
          { id: "new-clip-2", status: "error", metadata: { error_type: "other" } }
        ]
      ]
    });
    setSunoTab(tab);

    await expect(
      new SunoProvider().textToMusic({
        model: musicModel("chirp-junco"),
        prompt: "ambient piano"
      })
    ).rejects.toThrow("Suno failed to generate the track: bad lyrics");
  });

  it("stops immediately on sign-out, visible CAPTCHA, blocking dialog, exhausted credits, or download quota", async () => {
    const provider = new SunoProvider();

    setSunoTab(createFakeSunoTab({ signedIn: false }).tab);
    await expect(
      provider.textToMusic({
        model: musicModel("chirp-junco"),
        prompt: "ambient piano"
      })
    ).rejects.toThrow(/Suno is not signed in/);

    setSunoTab(createFakeSunoTab({ captchaVisible: true }).tab);
    await expect(
      provider.textToMusic({
        model: musicModel("chirp-junco"),
        prompt: "ambient piano"
      })
    ).rejects.toThrow(/verification challenge \(CAPTCHA\)/i);

    setSunoTab(
      createFakeSunoTab({
        blockingDialog: "Copyright warning detected on lyrics"
      }).tab
    );
    await expect(
      provider.textToMusic({
        model: musicModel("chirp-junco"),
        prompt: "ambient piano"
      })
    ).rejects.toThrow(/Copyright warning/i);

    setSunoTab(createFakeSunoTab({ credits: 0 }).tab);
    await expect(
      provider.textToMusic({
        model: musicModel("chirp-junco"),
        prompt: "ambient piano"
      })
    ).rejects.toThrow(/no credits remaining/i);

    setSunoTab(createFakeSunoTab({ downloadsRemaining: 0 }).tab);
    await expect(
      provider.textToMusic({
        model: musicModel("chirp-junco"),
        prompt: "ambient piano"
      })
    ).rejects.toThrow(/download quota is exhausted/i);

    setSunoTab(
      createFakeSunoTab({
        errorToastAfterSubmit: "Wait for other generations to finish"
      }).tab
    );
    await expect(
      provider.textToMusic({
        model: musicModel("chirp-junco"),
        prompt: "ambient piano"
      })
    ).rejects.toThrow(/Wait for other generations/i);
  });

  it("validates empty or oversized inputs before attaching to the tab", async () => {
    const provider = new SunoProvider();
    await expect(
      provider.textToMusic({ model: musicModel("chirp-junco"), prompt: "   " })
    ).rejects.toThrow(/non-empty prompt/);
    await expect(
      provider.textToMusic({
        model: musicModel("chirp-junco"),
        prompt: "a".repeat(1001)
      })
    ).rejects.toThrow(/exceeds 1000 characters/);
    await expect(
      provider.textToMusic({
        model: musicModel("chirp-junco"),
        prompt: "jazz",
        lyrics: "a".repeat(5001)
      })
    ).rejects.toThrow(/exceed 5000 characters/);
  });

  it("runs concurrent requests across pooled tabs without colliding on clip IDs", async () => {
    const sharedFeed: SunoClip[] = [{ id: "old-clip-0", status: "complete" }];
    let counter = 0;

    setSunoMaxConcurrency(2);
    setSunoTabFactory(() => {
      let ownClipId = "";
      const { tab } = createFakeSunoTab({
        baselineClips: sharedFeed,
        onCreateClick: () => {
          counter += 1;
          ownClipId = `concurrent-clip-${counter}`;
          const created: SunoClip = { id: ownClipId, status: "submitted" };
          sharedFeed.unshift(created);
          return [created];
        },
        clipPollStates: [[{ id: "placeholder", status: "complete" }]]
      });
      const origEval = tab.evaluate.bind(tab);
      return {
        ...tab,
        async evaluate(expression: string, timeoutMs?: number, signal?: AbortSignal) {
          if (expression.startsWith("/*nt:suno-clips*/")) {
            return [{ id: ownClipId, status: "complete" }];
          }
          return origEval(expression, timeoutMs, signal);
        }
      };
    });

    const provider = new SunoProvider();
    const [a, b] = await Promise.all([
      provider.textToMusic({
        model: musicModel("chirp-junco"),
        prompt: "ambient track A"
      }),
      provider.textToMusic({
        model: musicModel("chirp-junco"),
        prompt: "ambient track B"
      })
    ]);
    expect(a.data).toEqual(MP3_BYTES);
    expect(b.data).toEqual(MP3_BYTES);
    expect(counter).toBe(2);
  });

  it("activates a background tab via bringToFront and retries clickAt when the first click is dropped", async () => {
    const { tab, rec } = createFakeSunoTab({ dropFirstClickAt: true });
    setSunoTab(tab);

    const provider = new SunoProvider();
    const res = await provider.textToSound({
      model: soundModel(),
      prompt: "wooden door knock",
      loop: false
    });
    expect(res.data).toEqual(MP3_BYTES);
    expect(rec.bringToFrontCalls).toBe(1);
    expect(rec.clicks).toHaveLength(2);
  });
});
