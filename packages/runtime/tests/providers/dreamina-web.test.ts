import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { memoryPendingStore, setDreaminaPendingStore } from "../../src/providers/dreamina-pending.js";
import { DreaminaProvider } from "../../src/providers/dreamina-provider.js";
import { setDreaminaPageRunner } from "../../src/providers/dreamina-web.js";
import { WebProviderContractError } from "../../src/providers/web-provider-contract.js";
import { GenerationScopeError, runWithGenerationReceipt } from "../../src/generation-receipt.js";
import type { MusicModel, VideoModel } from "../../src/providers/types.js";

interface CapturedCall { url: URL; headers: Record<string, string>; body: Record<string, any> }

const INSTRUMENTAL: MusicModel = { id: "instrumental", name: "Dreamina Instrumental", provider: "dreamina" };
const SONG_MODEL: MusicModel = { id: "song_v1", name: "Song One", provider: "dreamina" };
const RECAST_MODEL: VideoModel = { id: "dreamina_seedance_45_pro_recast", name: "Dreamina Seedance 2.5 Recreate", provider: "dreamina" };
const videoModel = (id: string): VideoModel => ({ id, name: id, provider: "dreamina" });

const VALID_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const VALID_MP4 = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
const VALID_WAV = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]);

/** The account lookup the tab path runs before each generation and upload. */
const LOGIN_CHECK = "/passport/web/account/info/";
const LOGGED_IN = { data: { user_id_str: "7000000000000000001" } };

const AUDIO_CONFIG = { song: { model_list: [{ model_req_key: "song_v1", model_name: "Song One", model_status: 0 }] } };
const WAV_DONE = { task: { status: 50 }, item_list: [{ audio: { origin_audio: { url: "https://example.com/t.wav", format: "wav" } } }] };
const VIDEO_DONE = { task: { status: 50 }, item_list: [{ video: { transcoded_video: { origin: { video_url: "https://example.com/v.mp4" } } } }] };

const UPLOAD_TOKEN = {
  access_key_id: "AK",
  secret_access_key: "SK",
  session_token: "T",
  space_name: "space",
  upload_domain: "imagex.example.com",
  region: "sg"
};

function fakeRunner(history: unknown[]): { calls: CapturedCall[] } {
  const calls: CapturedCall[] = [];
  let polls = 0;
  setDreaminaPageRunner({
    async evaluate(expression: string) {
      if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
      const request = JSON.parse(/const a = (\{.*?\});\n/s.exec(expression)![1]);
      const url = new URL(request.url);
      calls.push({ url, headers: request.headers, body: JSON.parse(request.body) });
      if (url.pathname.includes("audio_generate")) return { ret: "0", data: AUDIO_CONFIG };
      if (url.pathname.endsWith("aigc_draft/generate")) return { ret: "0", data: {} };
      const submitId = calls.at(-1)!.body.submit_ids[0];
      return { ret: "0", data: { [submitId]: history[Math.min(polls++, history.length - 1)] } };
    }
  });
  return { calls };
}

interface SeenUploadCall { path: string; url: URL; body: any }

function recreateRunner(record: unknown): { seen: SeenUploadCall[] } {
  const seen: SeenUploadCall[] = [];
  setDreaminaPageRunner({
    async evaluate(expression: string) {
      if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
      if (expression.includes("window.__ntUp ??=")) return true;
      const request = JSON.parse(/const a = (\{.*?\});\n/s.exec(expression)![1]);
      const url = new URL(request.url);
      const body = typeof request.body === "string" ? JSON.parse(request.body) : request.body;
      seen.push({ path: url.pathname, url, body });
      if (url.host.startsWith("imagex")) {
        const action = url.searchParams.get("Action");
        if (action === "ApplyUploadInner") {
          return { status: 200, text: JSON.stringify({ Result: { InnerUploadAddress: { UploadNodes: [{ Vid: "v-pending", UploadHost: "upload.example.com", SessionKey: "vs", StoreInfos: [{ StoreUri: "tos/vid", Auth: "va" }] }] } } }) };
        }
        if (action === "CommitUploadInner") {
          return { status: 200, text: JSON.stringify({ Result: { Results: [{ Vid: `v-${seen.length}`, VideoMeta: { Width: 1280, Height: 720, Duration: 2.5 } }] } }) };
        }
        return action === "ApplyImageUpload"
          ? { status: 200, text: JSON.stringify({ Result: { UploadAddress: { StoreInfos: [{ StoreUri: "tos/abc", Auth: "a" }], UploadHosts: ["upload.example.com"], SessionKey: "s" } } }) }
          : { status: 200, text: JSON.stringify({ Result: { PluginResult: [{ ImageUri: `tos/img-${seen.length}`, ImageWidth: 1920, ImageHeight: 1080 }] } }) };
      }
      if (url.host === "upload.example.com") return { status: 200, text: "{}" };
      if (url.pathname.endsWith("get_upload_token")) return { ret: "0", data: UPLOAD_TOKEN };
      if (url.pathname.endsWith("submit_audit_job")) return { ret: "", errmsg: "" };
      if (url.pathname.endsWith("aigc_draft/generate")) return { ret: "0", data: {} };
      return { ret: "0", data: { [body.submit_ids[0]]: record } };
    }
  });
  vi.stubGlobal("fetch", vi.fn(async () => new Response(VALID_MP4)));
  return { seen };
}

async function settle<T>(pending: Promise<T>): Promise<T | unknown> {
  const settled = pending.then((v) => v, (e: unknown) => e);
  await vi.advanceTimersByTimeAsync(10_000);
  return settled;
}

const draftOf = (seen: SeenUploadCall[]) =>
  JSON.parse(seen.find((c) => c.path.endsWith("aigc_draft/generate"))!.body.draft_content).component_list[0];

beforeEach(() => {
  // The default runner reaches a real browser; point it at a socket nobody serves.
  vi.stubEnv("NODETOOL_BROWSER_BRIDGE_SOCKET", "/nonexistent/nodetool-test.sock");
  // The default store writes to the user's data directory.
  setDreaminaPendingStore(memoryPendingStore());
});

afterEach(() => {
  vi.unstubAllEnvs();
  setDreaminaPageRunner(null);
  setDreaminaPendingStore(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("DreaminaProvider browser-tab paths (recreate and music)", () => {
  describe("before anything is submitted", () => {
    function tabAnsweringLogin(login: () => unknown): { requests: string[] } {
      const requests: string[] = [];
      setDreaminaPageRunner({
        async evaluate(expression: string) {
          if (expression.includes(LOGIN_CHECK)) return login();
          requests.push(expression);
          return { ret: "0", data: AUDIO_CONFIG };
        }
      });
      return { requests };
    }

    it("stops when the tab is not logged in", async () => {
      const { requests } = tabAnsweringLogin(() => ({ data: {} }));
      await expect(new DreaminaProvider().textToMusic({ model: INSTRUMENTAL, prompt: "x" })).rejects.toThrow("The Dreamina tab is not logged in");
      expect(requests).toEqual([]);
    });

    it("stops within seconds when the tab does not answer", async () => {
      vi.useFakeTimers();
      const { requests } = tabAnsweringLogin(() => new Promise(() => undefined));
      const pending = new DreaminaProvider().videoToVideo(VALID_MP4, { model: RECAST_MODEL, mode: "creative_remix", prompt: "x" });
      const settled = expect(pending).rejects.toThrow("The Dreamina tab does not answer");
      await vi.advanceTimersByTimeAsync(15_000);
      await settled;
      expect(requests).toEqual([]);
    });

    it("explains the missing extension", async () => {
      await expect(new DreaminaProvider().textToMusic({ model: INSTRUMENTAL, prompt: "x" })).rejects.toThrow("Settings → Integrations → Browser extension");
    });
  });

  describe("music", () => {
    it("declares text_to_music and lists the instrumental model and each music model in song and instrumental mode", async () => {
      const provider = new DreaminaProvider();
      expect(provider.getCapabilities()).toContain("text_to_music");
      expect((await provider.getAvailableMusicModels()).map((m) => m.id)).toEqual([
        "instrumental",
        "minimax_music_3",
        "minimax_music_3:instrumental",
        "mureka_music_8",
        "mureka_music_8:instrumental"
      ]);
    });

    it("signs the draft, polls the history, and downloads the track", async () => {
      vi.useFakeTimers();
      const { calls } = fakeRunner([{ task: { status: 20 } }, WAV_DONE]);
      vi.stubGlobal("fetch", vi.fn(async () => new Response(VALID_WAV)));
      const provider = new DreaminaProvider();

      const pending = provider.textToMusic({ model: INSTRUMENTAL, prompt: "calm piano", durationSeconds: 12 });
      await vi.advanceTimersByTimeAsync(10_000);
      const result = await pending;
      expect(Array.from(result.data)).toEqual(Array.from(VALID_WAV));
      expect(result.mimeType).toBe("audio/wav");

      const generate = calls.find((c) => c.url.pathname.endsWith("aigc_draft/generate"))!;
      const { sign, "device-time": deviceTime } = generate.headers;
      expect(sign).toBe(createHash("md5").update(`9e2c|enerate|7|8.4.0|${deviceTime}||11ac`).digest("hex"));
      const component = JSON.parse(generate.body.draft_content).component_list[0];
      expect(component.generate_type).toBe("generate_instrumental");
      expect(component.abilities.generate_instrumental).toMatchObject({ prompt: "calm piano", duration: 12 });
    });

    it("reports a failed music task with Dreamina's reason", async () => {
      vi.useFakeTimers();
      fakeRunner([{ task: { status: 30 }, fail_code: "1001", fail_msg: "Param" }]);
      const pending = new DreaminaProvider().textToMusic({ model: INSTRUMENTAL, prompt: "x" });
      const assertion = expect(pending).rejects.toThrow("Param (fail_code 1001)");
      await vi.advanceTimersByTimeAsync(10_000);
      await assertion;
    });

    it("survives a status request that never answers", async () => {
      vi.useFakeTimers();
      let polls = 0;
      setDreaminaPageRunner({
        async evaluate(expression: string) {
          if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
          const request = JSON.parse(/const a = (\{.*?\});\n/s.exec(expression)![1]);
          const url = new URL(request.url);
          if (url.pathname.endsWith("aigc_draft/generate")) return { ret: "0", data: {} };
          if (polls++ === 0) return new Promise(() => undefined);
          return { ret: "0", data: { [JSON.parse(request.body).submit_ids[0]]: WAV_DONE } };
        }
      });
      vi.stubGlobal("fetch", vi.fn(async () => new Response(VALID_WAV)));
      const pending = new DreaminaProvider().textToMusic({ model: INSTRUMENTAL, prompt: "x" });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(Array.from((await pending).data)).toEqual(Array.from(VALID_WAV));
      expect(polls).toBe(2);
    });

    it("downloads through the tab when the direct download keeps failing", async () => {
      vi.useFakeTimers();
      let tabDownloads = 0;
      setDreaminaPageRunner({
        async evaluate(expression: string) {
          if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
          if (expression.includes("btoa(")) {
            tabDownloads++;
            return Buffer.from(VALID_WAV).toString("base64");
          }
          const request = JSON.parse(/const a = (\{.*?\});\n/s.exec(expression)![1]);
          const url = new URL(request.url);
          if (url.pathname.endsWith("aigc_draft/generate")) return { ret: "0", data: {} };
          return { ret: "0", data: { [JSON.parse(request.body).submit_ids[0]]: WAV_DONE } };
        }
      });
      const fetchMock = vi.fn(async () => { throw new TypeError("terminated"); });
      vi.stubGlobal("fetch", fetchMock);
      const pending = new DreaminaProvider().textToMusic({ model: INSTRUMENTAL, prompt: "x" });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(Array.from((await pending).data)).toEqual(Array.from(VALID_WAV));
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(tabDownloads).toBe(1);
    });

    it("records the submit id as the request id once Dreamina accepts the job", async () => {
      vi.useFakeTimers();
      const { calls } = fakeRunner([WAV_DONE]);
      vi.stubGlobal("fetch", vi.fn(async () => new Response(VALID_WAV)));
      const pending = runWithGenerationReceipt(() => new DreaminaProvider().textToMusic({ model: INSTRUMENTAL, prompt: "x" }));
      await vi.advanceTimersByTimeAsync(5_000);
      const { receipt } = await pending;
      const submitId = calls.find((c) => c.url.pathname.endsWith("aigc_draft/generate"))!.body.submit_id;
      expect(receipt?.provider_request_id).toBe(submitId);
    });

    it("keeps polling through a transient history error", async () => {
      vi.useFakeTimers();
      let polls = 0;
      setDreaminaPageRunner({
        async evaluate(expression: string) {
          if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
          const request = JSON.parse(/const a = (\{.*?\});\n/s.exec(expression)![1]);
          const url = new URL(request.url);
          if (url.pathname.endsWith("aigc_draft/generate")) return { ret: "0", data: {} };
          if (polls++ === 0) return { ret: "5001", errmsg: "temporary" };
          return { ret: "0", data: { [JSON.parse(request.body).submit_ids[0]]: WAV_DONE } };
        }
      });
      vi.stubGlobal("fetch", vi.fn(async () => new Response(VALID_WAV)));
      const pending = new DreaminaProvider().textToMusic({ model: INSTRUMENTAL, prompt: "x" });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(Array.from((await pending).data)).toEqual(Array.from(VALID_WAV));
      expect(polls).toBe(2);
    });

    it("cancels before paid submission and during a stalled history poll without waiting for request timeout", async () => {
      vi.useFakeTimers();
      let generateCalls = 0;
      let releaseConfig!: () => void;
      setDreaminaPageRunner({
        async evaluate(expression: string) {
          if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
          const request = JSON.parse(/const a = (\{.*?\});\n/s.exec(expression)![1]);
          const url = new URL(request.url);
          if (url.pathname.includes("audio_generate")) {
            await new Promise<void>((r) => { releaseConfig = r; });
            return { ret: "0", data: AUDIO_CONFIG };
          }
          if (url.pathname.endsWith("aigc_draft/generate")) {
            generateCalls += 1;
            return { ret: "0", data: {} };
          }
          return new Promise(() => undefined);
        }
      });

      const provider = new DreaminaProvider();
      const preCtrl = new AbortController();
      const preAborted = provider.textToMusic({ model: SONG_MODEL, prompt: "skip-submit", signal: preCtrl.signal });
      await vi.waitFor(() => expect(releaseConfig).toBeDefined());
      preCtrl.abort(new Error("stop before submit"));
      releaseConfig();
      await expect(preAborted).rejects.toThrow(/aborted/i);
      expect(generateCalls).toBe(0);

      const pollCtrl = new AbortController();
      const stalledPoll = provider.textToMusic({ model: INSTRUMENTAL, prompt: "stall-poll", signal: pollCtrl.signal });
      const pollAssertion = expect(stalledPoll).rejects.toThrow(/aborted/i);
      await vi.advanceTimersByTimeAsync(2_600);
      expect(generateCalls).toBe(1);
      pollCtrl.abort(new Error("stop during stalled poll"));
      await pollAssertion;
    });
  });

  describe("recreate", () => {
    it("submits a motion transfer recreate with the source video and subject images", async () => {
      vi.useFakeTimers();
      const { seen } = recreateRunner(VIDEO_DONE);
      const provider = new DreaminaProvider();
      const out = await settle(provider.videoToVideo(new Uint8Array([2]), { model: RECAST_MODEL, mode: "motion_transfer", prompt: "She dances.", referenceImages: [new Uint8Array([1])] }));
      expect(out).toBeInstanceOf(Uint8Array);
      const generate = seen.find((c) => c.path.endsWith("aigc_draft/generate"))!;
      expect(generate.body.extend.m_video_commerce_info.benefit_type).toBe("recreat_high_720p_mars");
      const component = draftOf(seen);
      expect(component.generate_type).toBe("scenario_tool_gen_video");
      const scenario = component.abilities.scenario;
      expect(scenario.scene).toBe("motion_transfer");
      expect(scenario.material_list.map((m: { material_type: string }) => m.material_type)).toEqual(["video", "image"]);
      expect(scenario.material_bindings).toEqual([
        { slot_id: "source", role: "source", material_idxs: [0] },
        { slot_id: "reference", role: "reference", material_idxs: [1] }
      ]);
      expect(scenario.text_inputs[0].meta_list[0].text).toBe("She dances.");
      expect(scenario.params).toEqual({ duration_ms: 2500, resolution: "720p", model_req_key: "dreamina_seedance_45_pro_recast" });
    });

    it("maps creative remix to the ad_replicate scene and allows no images", async () => {
      vi.useFakeTimers();
      const { seen } = recreateRunner(VIDEO_DONE);
      const provider = new DreaminaProvider();
      await settle(provider.videoToVideo(new Uint8Array([2]), { model: RECAST_MODEL, mode: "creative_remix", prompt: "Same ad, my product." }));
      const scenario = draftOf(seen).abilities.scenario;
      expect(scenario.scene).toBe("ad_replicate");
      expect(scenario.material_bindings).toEqual([{ slot_id: "source", role: "source", material_idxs: [0] }]);
    });

    it("reports a recreate job that failed its input review without a failed status", async () => {
      vi.useFakeTimers();
      recreateRunner({ task: { status: 10 }, finish_time: 1, fail_code: "2039", fail_msg: "InputImageRisk", item_list: [] });
      const provider = new DreaminaProvider();
      const out = await settle(provider.videoToVideo(new Uint8Array([2]), { model: RECAST_MODEL, mode: "motion_transfer", referenceImages: [new Uint8Array([1])] }));
      expect(String(out)).toContain("InputImageRisk (fail_code 2039)");
    });

    it("rejects recreate requests the model cannot serve", async () => {
      vi.useFakeTimers();
      recreateRunner(VIDEO_DONE);
      const provider = new DreaminaProvider();
      const video = new Uint8Array([2]);
      expect(String(await settle(provider.videoToVideo(video, { model: videoModel("dreamina_seedance_40_mini"), mode: "object_swap" })))).toContain("does not recreate videos");
      expect(String(await settle(provider.videoToVideo(video, { model: videoModel("dreamina_wan_30_recast"), mode: "creative_remix" })))).toContain("not creative_remix");
      expect(String(await settle(provider.videoToVideo(video, { model: RECAST_MODEL, mode: "object_swap" })))).toContain("at least one reference image");
      expect(String(await settle(provider.videoToVideo(video, { model: RECAST_MODEL, mode: "motion_transfer", referenceImages: [new Uint8Array([1])], resolution: "4k" })))).toContain("480p, 720p, 1080p");
    });

    describe("when nobody collects a job", () => {
      function queuedRecreateRunner(state: { finished: boolean; submits: string[] }): void {
        setDreaminaPageRunner({
          async evaluate(expression: string) {
            if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
            if (expression.includes("window.__ntUp ??=")) return true;
            const request = JSON.parse(/const a = (\{.*?\});\n/s.exec(expression)![1]);
            const url = new URL(request.url);
            if (url.host.startsWith("imagex")) {
              const action = url.searchParams.get("Action");
              if (action === "ApplyUploadInner") {
                return { status: 200, text: JSON.stringify({ Result: { InnerUploadAddress: { UploadNodes: [{ Vid: "v-pending", UploadHost: "upload.example.com", SessionKey: "vs", StoreInfos: [{ StoreUri: "tos/vid", Auth: "va" }] }] } } }) };
              }
              return { status: 200, text: JSON.stringify({ Result: { Results: [{ Vid: "v-1", VideoMeta: { Width: 1280, Height: 720, Duration: 2.5 } }] } }) };
            }
            if (url.host === "upload.example.com") return { status: 200, text: "{}" };
            if (url.pathname.endsWith("get_upload_token")) return { ret: "0", data: UPLOAD_TOKEN };
            if (url.pathname.endsWith("aigc_draft/generate")) {
              state.submits.push(JSON.parse(request.body).submit_id);
              return { ret: "0", data: {} };
            }
            const submitId = JSON.parse(request.body).submit_ids[0];
            return { ret: "0", data: { [submitId]: state.finished ? VIDEO_DONE : { task: { status: 20 } } } };
          }
        });
      }

      it("picks up the timed-out job on the next identical request instead of paying again", async () => {
        vi.useFakeTimers();
        const state = { finished: false, submits: [] as string[] };
        queuedRecreateRunner(state);
        vi.stubGlobal("fetch", vi.fn(async () => new Response(VALID_MP4)));
        const provider = new DreaminaProvider();
        const first = provider.videoToVideo(VALID_MP4, { model: RECAST_MODEL, mode: "creative_remix", prompt: "a lake at night" });
        const timedOut = expect(first).rejects.toThrow("keeps running on Dreamina");
        await vi.advanceTimersByTimeAsync(31 * 60_000);
        await timedOut;

        state.finished = true;
        const second = provider.videoToVideo(VALID_MP4, { model: RECAST_MODEL, mode: "creative_remix", prompt: "a lake at night" });
        await vi.advanceTimersByTimeAsync(5_000);
        expect(Array.from(await second)).toEqual(Array.from(VALID_MP4));
        expect(state.submits).toHaveLength(1);

        // Collected, so the next request is a new job.
        const third = provider.videoToVideo(VALID_MP4, { model: RECAST_MODEL, mode: "creative_remix", prompt: "a lake at night" });
        await vi.advanceTimersByTimeAsync(5_000);
        await third;
        expect(state.submits).toHaveLength(2);
      });

      it("submits again when the request differs", async () => {
        vi.useFakeTimers();
        const state = { finished: false, submits: [] as string[] };
        queuedRecreateRunner(state);
        vi.stubGlobal("fetch", vi.fn(async () => new Response(VALID_MP4)));
        const provider = new DreaminaProvider();
        const first = provider.videoToVideo(VALID_MP4, { model: RECAST_MODEL, mode: "creative_remix", prompt: "a lake at night" });
        const timedOut = expect(first).rejects.toThrow("timed out");
        await vi.advanceTimersByTimeAsync(31 * 60_000);
        await timedOut;

        state.finished = true;
        const other = provider.videoToVideo(VALID_MP4, { model: RECAST_MODEL, mode: "creative_remix", prompt: "a lake at dawn" });
        await vi.advanceTimersByTimeAsync(5_000);
        await other;
        expect(state.submits).toHaveLength(2);
      });

      it("forgets a job that Dreamina rejected", async () => {
        vi.useFakeTimers();
        const store = memoryPendingStore();
        setDreaminaPendingStore(store);
        recreateRunner({ task: { status: 30 }, fail_code: "2052", fail_msg: "OutputAudioCopyright" });
        const pending = new DreaminaProvider().videoToVideo(VALID_MP4, { model: RECAST_MODEL, mode: "creative_remix", prompt: "x" });
        const settled = expect(pending).rejects.toThrow("OutputAudioCopyright");
        await vi.advanceTimersByTimeAsync(5_000);
        await settled;
        const find = vi.spyOn(store, "find");
        recreateRunner(VIDEO_DONE);
        const again = new DreaminaProvider().videoToVideo(VALID_MP4, { model: RECAST_MODEL, mode: "creative_remix", prompt: "x" });
        await vi.advanceTimersByTimeAsync(5_000);
        await again;
        expect(find).toHaveReturnedWith(null);
      });
    });

    describe("when the Dreamina tab detaches", () => {
      const DETACHED = "Detached while handling command.";

      function detachingRunner(detachOn: string, submitLands: boolean): { paths: string[] } {
        const paths: string[] = [];
        let detached = false;
        let submitted = false;
        setDreaminaPageRunner({
          async evaluate(expression: string) {
            if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
            const request = JSON.parse(/const a = (\{.*?\});\n/s.exec(expression)![1]);
            const path = new URL(request.url).pathname;
            paths.push(path);
            if (!detached && path.endsWith(detachOn)) {
              detached = true;
              if (path.endsWith("aigc_draft/generate")) submitted = submitLands;
              throw new Error(DETACHED);
            }
            if (path.includes("audio_generate")) return { ret: "0", data: AUDIO_CONFIG };
            if (path.endsWith("aigc_draft/generate")) { submitted = true; return { ret: "0", data: {} }; }
            const submitId = JSON.parse(request.body).submit_ids[0];
            return { ret: "0", data: submitted ? { [submitId]: WAV_DONE } : {} };
          }
        });
        vi.stubGlobal("fetch", vi.fn(async () => new Response(VALID_WAV)));
        return { paths };
      }

      const submits = (paths: string[]) => paths.filter((p) => p.endsWith("aigc_draft/generate")).length;

      it("retries a free call once on a fresh attach", async () => {
        vi.useFakeTimers();
        const { paths } = detachingRunner("audio_generate/get_common_config", false);
        const pending = new DreaminaProvider().textToMusic({ model: SONG_MODEL, prompt: "x" });
        await vi.advanceTimersByTimeAsync(10_000);
        expect(Array.from((await pending).data)).toEqual(Array.from(VALID_WAV));
        expect(paths.filter((p) => p.endsWith("get_common_config"))).toHaveLength(2);
        expect(submits(paths)).toBe(1);
      });

      it("finds a submit that landed by its id instead of submitting again", async () => {
        vi.useFakeTimers();
        const { paths } = detachingRunner("aigc_draft/generate", true);
        const pending = new DreaminaProvider().textToMusic({ model: INSTRUMENTAL, prompt: "x" });
        await vi.advanceTimersByTimeAsync(10_000);
        expect(Array.from((await pending).data)).toEqual(Array.from(VALID_WAV));
        expect(submits(paths)).toBe(1);
      });

      it("records the request id of a lost submit once the history shows it", async () => {
        vi.useFakeTimers();
        detachingRunner("aigc_draft/generate", true);
        const pending = runWithGenerationReceipt(() => new DreaminaProvider().textToMusic({ model: INSTRUMENTAL, prompt: "x" }));
        await vi.advanceTimersByTimeAsync(10_000);
        expect((await pending).receipt?.provider_request_id).toMatch(/^[0-9a-f-]{36}$/);
      });

      it("records no request id for a submit that never reached Dreamina", async () => {
        vi.useFakeTimers();
        detachingRunner("aigc_draft/generate", false);
        const pending = runWithGenerationReceipt(() => new DreaminaProvider().textToMusic({ model: INSTRUMENTAL, prompt: "x" }));
        const settled = pending.then(() => null, (error: unknown) => error);
        await vi.advanceTimersByTimeAsync(60_000);
        const error = await settled;
        expect(error).toBeInstanceOf(GenerationScopeError);
        expect((error as GenerationScopeError).receipt).toBeNull();
      });

      it("fails without resubmitting when the submit never reached Dreamina", async () => {
        vi.useFakeTimers();
        const { paths } = detachingRunner("aigc_draft/generate", false);
        const pending = new DreaminaProvider().textToMusic({ model: INSTRUMENTAL, prompt: "x" });
        const settled = expect(pending).rejects.toThrow(/did not reach Dreamina/);
        await vi.advanceTimersByTimeAsync(60_000);
        await settled;
        expect(submits(paths)).toBe(1);
      });
    });
  });

  describe("contract validation and drift detection", () => {
    const VERIFY_CENTER_HTML =
      "<!DOCTYPE html><html><head><title>Verification</title></head><body><div id='verify-center'>Please complete captcha verification</div></body></html>";

    it("classifies ByteDance verify-center HTML in accountUserId as CHALLENGE_DETECTED without drift", async () => {
      const calls: string[] = [];
      setDreaminaPageRunner({
        async evaluate(expression: string) {
          if (expression.includes(LOGIN_CHECK)) {
            return { status: 200, text: VERIFY_CENTER_HTML };
          }
          calls.push(expression);
          return { ret: "0", data: AUDIO_CONFIG };
        }
      });

      const err = await new DreaminaProvider()
        .textToMusic({ model: INSTRUMENTAL, prompt: "x" })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(WebProviderContractError);
      expect(err).toMatchObject({
        provider: "dreamina",
        code: "CHALLENGE_DETECTED",
        phase: "account-check",
        drift: false
      });
      expect(calls).toEqual([]);
    });

    it("classifies ByteDance verify-center HTML in callApiOnce as CHALLENGE_DETECTED without drift", async () => {
      setDreaminaPageRunner({
        async evaluate(expression: string) {
          if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
          return { status: 200, text: VERIFY_CENTER_HTML };
        }
      });

      const err = await new DreaminaProvider()
        .textToMusic({ model: SONG_MODEL, prompt: "x" })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(WebProviderContractError);
      expect(err).toMatchObject({
        provider: "dreamina",
        code: "CHALLENGE_DETECTED",
        phase: "/mweb/v1/audio_generate/get_common_config",
        drift: false
      });
    });

    it("detects upstream MWeb envelope drift when ret is missing or payload is non-object", async () => {
      setDreaminaPageRunner({
        async evaluate(expression: string) {
          if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
          return { ok: true, models: [] };
        }
      });

      const missingRetErr = await new DreaminaProvider()
        .textToMusic({ model: SONG_MODEL, prompt: "x" })
        .catch((e: unknown) => e);
      expect(missingRetErr).toBeInstanceOf(WebProviderContractError);
      expect(missingRetErr).toMatchObject({
        provider: "dreamina",
        code: "API_CONTRACT_DRIFT",
        drift: true
      });

      setDreaminaPageRunner({
        async evaluate(expression: string) {
          if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
          return null;
        }
      });

      const nullErr = await new DreaminaProvider()
        .textToMusic({ model: SONG_MODEL, prompt: "x" })
        .catch((e: unknown) => e);
      expect(nullErr).toBeInstanceOf(WebProviderContractError);
      expect(nullErr).toMatchObject({
        provider: "dreamina",
        code: "API_CONTRACT_DRIFT",
        drift: true
      });
    });

    it("detects malformed JSON on upload apply response as API_CONTRACT_DRIFT instead of SyntaxError", async () => {
      setDreaminaPageRunner({
        async evaluate(expression: string) {
          if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
          if (expression.includes("window.__ntUp ??=")) return true;
          const request = JSON.parse(/const a = (\{.*?\});\n/s.exec(expression)![1]);
          const url = new URL(request.url);
          if (url.pathname.endsWith("get_upload_token")) return { ret: "0", data: UPLOAD_TOKEN };
          if (url.host.startsWith("imagex")) {
            const action = url.searchParams.get("Action");
            if (action === "ApplyUploadInner") {
              return { status: 200, text: JSON.stringify({ Result: { InnerUploadAddress: { UploadNodes: [{ Vid: "v-1", UploadHost: "upload.example.com", SessionKey: "vs", StoreInfos: [{ StoreUri: "tos/vid", Auth: "va" }] }] } } }) };
            }
            if (action === "CommitUploadInner") {
              return { status: 200, text: JSON.stringify({ Result: { Results: [{ Vid: "v-1", VideoMeta: { Width: 1280, Height: 720, Duration: 2.5 } }] } }) };
            }
            return { status: 200, text: "not-valid-json{{" };
          }
          if (url.host === "upload.example.com") return { status: 200, text: "{}" };
          return { ret: "0", data: {} };
        }
      });

      const err = await new DreaminaProvider()
        .videoToVideo(VALID_MP4, { model: RECAST_MODEL, mode: "motion_transfer", referenceImages: [VALID_PNG] })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(WebProviderContractError);
      expect(err).toMatchObject({
        provider: "dreamina",
        code: "API_CONTRACT_DRIFT",
        phase: "ApplyImageUpload",
        drift: true
      });
    });

    it("cleans up staged upload buffer and includes body diagnostics when binary upload fails", async () => {
      const stagedDeletes: string[] = [];
      setDreaminaPageRunner({
        async evaluate(expression: string) {
          if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
          if (expression.includes("window.__ntUp ??=")) {
            if (expression.includes("delete window.__ntUp[")) stagedDeletes.push(expression);
            return true;
          }
          const request = JSON.parse(/const a = (\{.*?\});\n/s.exec(expression)![1]);
          const url = new URL(request.url);
          if (url.pathname.endsWith("get_upload_token")) return { ret: "0", data: UPLOAD_TOKEN };
          if (url.host.startsWith("imagex")) {
            return {
              status: 200,
              text: JSON.stringify({
                Result: {
                  InnerUploadAddress: {
                    UploadNodes: [{ Vid: "v-1", UploadHost: "upload.example.com", SessionKey: "vs", StoreInfos: [{ StoreUri: "tos/vid", Auth: "va" }] }]
                  }
                }
              })
            };
          }
          if (url.host === "upload.example.com") {
            throw new Error("upload network aborted");
          }
          return { ret: "0", data: {} };
        }
      });

      await expect(
        new DreaminaProvider().videoToVideo(VALID_MP4, { model: RECAST_MODEL, mode: "creative_remix" })
      ).rejects.toThrow("upload network aborted");
      expect(stagedDeletes).toHaveLength(1);
    });

    it("guards against non-object history payload during polling as API_CONTRACT_DRIFT", async () => {
      vi.useFakeTimers();
      setDreaminaPageRunner({
        async evaluate(expression: string) {
          if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
          const request = JSON.parse(/const a = (\{.*?\});\n/s.exec(expression)![1]);
          const url = new URL(request.url);
          if (url.pathname.endsWith("aigc_draft/generate")) return { ret: "0", data: {} };
          return { ret: "0", data: null };
        }
      });

      const pending = new DreaminaProvider()
        .textToMusic({ model: INSTRUMENTAL, prompt: "x" })
        .catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(5_000);
      const err = await pending;
      expect(err).toBeInstanceOf(WebProviderContractError);
      expect(err).toMatchObject({
        provider: "dreamina",
        code: "API_CONTRACT_DRIFT",
        phase: "/mweb/v1/get_history_by_ids",
        drift: true
      });
    });

    it("treats bridge connection closed during generate as unconfirmed to prevent double billing", async () => {
      vi.useFakeTimers();
      const paths: string[] = [];
      let dropped = false;
      setDreaminaPageRunner({
        async evaluate(expression: string) {
          if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
          const request = JSON.parse(/const a = (\{.*?\});\n/s.exec(expression)![1]);
          const path = new URL(request.url).pathname;
          paths.push(path);
          if (path.endsWith("aigc_draft/generate") && !dropped) {
            dropped = true;
            throw new Error("Native bridge connection closed");
          }
          const submitId = JSON.parse(request.body).submit_ids[0];
          return { ret: "0", data: { [submitId]: WAV_DONE } };
        }
      });
      vi.stubGlobal("fetch", vi.fn(async () => new Response(VALID_WAV)));

      const pending = runWithGenerationReceipt(() =>
        new DreaminaProvider().textToMusic({ model: INSTRUMENTAL, prompt: "ocean" })
      );
      await vi.advanceTimersByTimeAsync(10_000);
      const { value, receipt } = await pending;
      expect(Array.from(value.data)).toEqual(Array.from(VALID_WAV));
      expect(receipt?.provider_request_id).toMatch(/^[0-9a-f-]{36}$/);
      expect(paths.filter((p) => p.endsWith("aigc_draft/generate"))).toHaveLength(1);
    });

    it("rejects empty and HTML downloaded media responses with POSTCONDITION_FAILED and CHALLENGE_DETECTED", async () => {
      vi.useFakeTimers();
      const setupTab = (tabDownloadBytes: Uint8Array) => {
        setDreaminaPageRunner({
          async evaluate(expression: string) {
            if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
            if (expression.includes("btoa(")) return Buffer.from(tabDownloadBytes).toString("base64");
            const request = JSON.parse(/const a = (\{.*?\});\n/s.exec(expression)![1]);
            const url = new URL(request.url);
            if (url.pathname.endsWith("aigc_draft/generate")) return { ret: "0", data: {} };
            return { ret: "0", data: { [JSON.parse(request.body).submit_ids[0]]: WAV_DONE } };
          }
        });
      };

      // Empty download payload -> POSTCONDITION_FAILED
      setupTab(new Uint8Array(0));
      vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array(0))));
      const emptyPending = new DreaminaProvider()
        .textToMusic({ model: INSTRUMENTAL, prompt: "empty" })
        .catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(5_000);
      const emptyErr = await emptyPending;
      expect(emptyErr).toBeInstanceOf(WebProviderContractError);
      expect(emptyErr).toMatchObject({
        provider: "dreamina",
        code: "POSTCONDITION_FAILED",
        phase: "download",
        drift: false
      });

      // Generic HTML error page -> POSTCONDITION_FAILED
      const errorHtml = Buffer.from("<html><body>Access Denied</body></html>");
      setupTab(errorHtml);
      vi.stubGlobal("fetch", vi.fn(async () => new Response(errorHtml)));
      const htmlPending = new DreaminaProvider()
        .textToMusic({ model: INSTRUMENTAL, prompt: "html" })
        .catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(5_000);
      const htmlErr = await htmlPending;
      expect(htmlErr).toBeInstanceOf(WebProviderContractError);
      expect(htmlErr).toMatchObject({
        provider: "dreamina",
        code: "POSTCONDITION_FAILED",
        phase: "download",
        drift: false
      });

      // CAPTCHA HTML page -> CHALLENGE_DETECTED
      const captchaHtml = Buffer.from(VERIFY_CENTER_HTML);
      setupTab(captchaHtml);
      vi.stubGlobal("fetch", vi.fn(async () => new Response(captchaHtml)));
      const captchaPending = new DreaminaProvider()
        .textToMusic({ model: INSTRUMENTAL, prompt: "captcha" })
        .catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(5_000);
      const captchaErr = await captchaPending;
      expect(captchaErr).toBeInstanceOf(WebProviderContractError);
      expect(captchaErr).toMatchObject({
        provider: "dreamina",
        code: "CHALLENGE_DETECTED",
        phase: "download",
        drift: false
      });
    });

    it("propagates abort signal to checkTab across recreate and music", async () => {
      const evaluate = vi.fn(async () => LOGGED_IN);
      setDreaminaPageRunner({ evaluate });
      const ctrl = new AbortController();
      ctrl.abort(new Error("stop"));
      const provider = new DreaminaProvider();

      await expect(
        provider.videoToVideo(new Uint8Array([2]), {
          model: RECAST_MODEL,
          mode: "creative_remix",
          signal: ctrl.signal
        })
      ).rejects.toThrow(/aborted/i);
      await expect(
        provider.textToMusic({ model: INSTRUMENTAL, prompt: "piano", signal: ctrl.signal })
      ).rejects.toThrow(/aborted/i);
      expect(evaluate).not.toHaveBeenCalled();
    });

    it("never exposes upload token or apply-upload credential secrets in error messages or diagnostics (F7)", async () => {
      const akSentinel = "SENTINEL_DREAMINA_AK_111";
      const skSentinel = "SENTINEL_DREAMINA_SK_222";
      const sessSentinel = "SENTINEL_DREAMINA_SESSION_333";
      const authSentinel = "SENTINEL_IMAGEX_AUTH_444";
      const applySessKeySentinel = "SENTINEL_IMAGEX_SESSKEY_555";

      // 1) Incomplete upload token (missing upload_domain, but carries real AK/SK/session_token)
      setDreaminaPageRunner({
        async evaluate(expression: string) {
          if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
          const request = JSON.parse(/const a = (\{.*?\});\n/s.exec(expression)![1]);
          const url = new URL(request.url);
          if (url.pathname.endsWith("get_upload_token")) {
            return {
              ret: "0",
              data: {
                access_key_id: akSentinel,
                secret_access_key: skSentinel,
                session_token: sessSentinel,
                space_name: "space"
                // upload_domain intentionally missing
              }
            };
          }
          return { ret: "0", data: {} };
        }
      });

      const tokenErr = await new DreaminaProvider()
        .videoToVideo(VALID_MP4, { model: RECAST_MODEL, mode: "creative_remix" })
        .catch((e: unknown) => e);
      expect(tokenErr).toBeInstanceOf(WebProviderContractError);
      const tokenContractErr = tokenErr as WebProviderContractError;
      expect(tokenContractErr).toMatchObject({
        provider: "dreamina",
        code: "API_CONTRACT_DRIFT",
        phase: "get_upload_token",
        drift: true
      });
      expect(tokenContractErr.diagnostics.rawSample).toBeUndefined();
      expect(tokenContractErr.diagnostics.observed).toMatchObject({
        missingFields: ["upload_domain"],
        shape: {
          access_key_id: "string",
          secret_access_key: "string",
          session_token: "string",
          space_name: "string"
        }
      });
      const serializedTokenErr = JSON.stringify({
        message: tokenContractErr.message,
        diagnostics: tokenContractErr.diagnostics
      });
      for (const sentinel of [akSentinel, skSentinel, sessSentinel]) {
        expect(serializedTokenErr).not.toContain(sentinel);
      }

      // 2) Incomplete ApplyImageUpload response (missing UploadHosts, but carries Auth + SessionKey)
      setDreaminaPageRunner({
        async evaluate(expression: string) {
          if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
          if (expression.includes("window.__ntUp ??=")) return true;
          const request = JSON.parse(/const a = (\{.*?\});\n/s.exec(expression)![1]);
          const url = new URL(request.url);
          if (url.pathname.endsWith("get_upload_token")) {
            return {
              ret: "0",
              data: {
                access_key_id: akSentinel,
                secret_access_key: skSentinel,
                session_token: sessSentinel,
                space_name: "space",
                upload_domain: "imagex.example.com",
                region: "sg"
              }
            };
          }
          if (url.host.startsWith("imagex")) {
            const action = url.searchParams.get("Action");
            if (action === "ApplyUploadInner") {
              return { status: 200, text: JSON.stringify({ Result: { InnerUploadAddress: { UploadNodes: [{ Vid: "v-1", UploadHost: "upload.example.com", SessionKey: "vs", StoreInfos: [{ StoreUri: "tos/vid", Auth: "va" }] }] } } }) };
            }
            if (action === "CommitUploadInner") {
              return { status: 200, text: JSON.stringify({ Result: { Results: [{ Vid: "v-1", VideoMeta: { Width: 1280, Height: 720, Duration: 2.5 } }] } }) };
            }
            return {
              status: 200,
              text: JSON.stringify({
                Result: {
                  UploadAddress: {
                    StoreInfos: [{ StoreUri: "tos/abc", Auth: authSentinel }],
                    SessionKey: applySessKeySentinel
                    // UploadHosts intentionally missing
                  }
                }
              })
            };
          }
          if (url.host === "upload.example.com") return { status: 200, text: "{}" };
          return { ret: "0", data: {} };
        }
      });

      const applyErr = await new DreaminaProvider()
        .videoToVideo(VALID_MP4, { model: RECAST_MODEL, mode: "motion_transfer", referenceImages: [VALID_PNG] })
        .catch((e: unknown) => e);
      expect(applyErr).toBeInstanceOf(WebProviderContractError);
      const applyContractErr = applyErr as WebProviderContractError;
      expect(applyContractErr).toMatchObject({
        provider: "dreamina",
        code: "API_CONTRACT_DRIFT",
        phase: "ApplyImageUpload",
        drift: true
      });
      expect(applyContractErr.diagnostics.rawSample).toBeUndefined();
      expect(applyContractErr.diagnostics.url).toBe("https://imagex.example.com/");
      const serializedApplyErr = JSON.stringify({
        message: applyContractErr.message,
        diagnostics: applyContractErr.diagnostics
      });
      for (const sentinel of [akSentinel, skSentinel, sessSentinel, authSentinel, applySessKeySentinel]) {
        expect(serializedApplyErr).not.toContain(sentinel);
      }

      // 3) Malformed/non-JSON ApplyUploadInner carrying Auth/SessionKey must also omit rawSample
      setDreaminaPageRunner({
        async evaluate(expression: string) {
          if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
          const request = JSON.parse(/const a = (\{.*?\});\n/s.exec(expression)![1]);
          const url = new URL(request.url);
          if (url.pathname.endsWith("get_upload_token")) {
            return {
              ret: "0",
              data: {
                access_key_id: akSentinel,
                secret_access_key: skSentinel,
                session_token: sessSentinel,
                space_name: "space",
                upload_domain: "imagex.example.com",
                region: "sg"
              }
            };
          }
          if (url.host.startsWith("imagex")) {
            return {
              status: 200,
              text: `{"Result":{"InnerUploadAddress":{"UploadNodes":[{"Auth":"${authSentinel}","SessionKey":"${applySessKeySentinel}"`
            };
          }
          return { ret: "0", data: {} };
        }
      });

      const vodApplyErr = await new DreaminaProvider()
        .videoToVideo(VALID_MP4, { model: RECAST_MODEL, mode: "creative_remix" })
        .catch((e: unknown) => e);
      expect(vodApplyErr).toBeInstanceOf(WebProviderContractError);
      const vodContractErr = vodApplyErr as WebProviderContractError;
      expect(vodContractErr.diagnostics.rawSample).toBeUndefined();
      const serializedVodErr = JSON.stringify({
        message: vodContractErr.message,
        diagnostics: vodContractErr.diagnostics
      });
      expect(serializedVodErr).not.toContain(authSentinel);
      expect(serializedVodErr).not.toContain(applySessKeySentinel);

      // 4) HTTP 503 on get_upload_token containing Auth, SessionKey, and secret_access_key
      setDreaminaPageRunner({
        async evaluate(expression: string) {
          if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
          const request = JSON.parse(/const a = (\{.*?\});\n/s.exec(expression)![1]);
          const url = new URL(request.url);
          if (url.pathname.endsWith("get_upload_token")) {
            return {
              status: 503,
              text: JSON.stringify({
                Auth: authSentinel,
                SessionKey: applySessKeySentinel,
                secret_access_key: skSentinel
              })
            };
          }
          return { ret: "0", data: {} };
        }
      });

      const token503Err = await new DreaminaProvider()
        .videoToVideo(VALID_MP4, { model: RECAST_MODEL, mode: "creative_remix" })
        .catch((e: unknown) => e);
      expect(token503Err).toBeInstanceOf(WebProviderContractError);
      const token503ContractErr = token503Err as WebProviderContractError;
      expect(token503ContractErr).toMatchObject({
        provider: "dreamina",
        code: "TRANSIENT_HTTP_ERROR",
        phase: "/mweb/v1/get_upload_token",
        drift: false,
        diagnostics: { httpStatus: 503 }
      });
      expect(token503ContractErr.diagnostics.rawSample).toBeUndefined();
      const serialized503Err = JSON.stringify({
        message: token503ContractErr.message,
        diagnostics: token503ContractErr.diagnostics
      });
      for (const sentinel of [authSentinel, applySessKeySentinel, skSentinel]) {
        expect(serialized503Err).not.toContain(sentinel);
      }

      // 5) Application error (ret != "0") on get_upload_token whose errmsg embeds credentials
      setDreaminaPageRunner({
        async evaluate(expression: string) {
          if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
          const request = JSON.parse(/const a = (\{.*?\});\n/s.exec(expression)![1]);
          const url = new URL(request.url);
          if (url.pathname.endsWith("get_upload_token")) {
            return {
              ret: "2001",
              errmsg: `token error Auth=${authSentinel} SessionKey=${applySessKeySentinel} sk=${skSentinel}`,
              data: { secret_access_key: skSentinel }
            };
          }
          return { ret: "0", data: {} };
        }
      });

      const tokenRetErr = await new DreaminaProvider()
        .videoToVideo(VALID_MP4, { model: RECAST_MODEL, mode: "creative_remix" })
        .catch((e: unknown) => e);
      expect(tokenRetErr).toBeInstanceOf(WebProviderContractError);
      const tokenRetContractErr = tokenRetErr as WebProviderContractError;
      expect(tokenRetContractErr.diagnostics.rawSample).toBeUndefined();
      const serializedRetErr = JSON.stringify({
        message: tokenRetContractErr.message,
        diagnostics: tokenRetContractErr.diagnostics
      });
      for (const sentinel of [authSentinel, applySessKeySentinel, skSentinel]) {
        expect(serializedRetErr).not.toContain(sentinel);
      }
    });

    it("retries HTTP 503 during history polling as TRANSIENT_HTTP_ERROR instead of aborting as API_CONTRACT_DRIFT (F13)", async () => {
      vi.useFakeTimers();
      let historyPolls = 0;
      setDreaminaPageRunner({
        async evaluate(expression: string) {
          if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
          const request = JSON.parse(/const a = (\{.*?\});\n/s.exec(expression)![1]);
          const url = new URL(request.url);
          if (url.pathname.endsWith("aigc_draft/generate")) return { ret: "0", data: {} };
          historyPolls += 1;
          if (historyPolls <= 2) {
            return { status: 503, text: "Service Temporarily Unavailable" };
          }
          return { ret: "0", data: { [JSON.parse(request.body).submit_ids[0]]: WAV_DONE } };
        }
      });
      vi.stubGlobal("fetch", vi.fn(async () => new Response(VALID_WAV)));

      const pending = new DreaminaProvider().textToMusic({ model: INSTRUMENTAL, prompt: "recover 503" });
      await vi.advanceTimersByTimeAsync(15_000);
      expect(Array.from((await pending).data)).toEqual(Array.from(VALID_WAV));
      expect(historyPolls).toBe(3);

      // Persistent 503 fails after bounded retries with TRANSIENT_HTTP_ERROR (drift: false).
      setDreaminaPageRunner({
        async evaluate(expression: string) {
          if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
          const request = JSON.parse(/const a = (\{.*?\});\n/s.exec(expression)![1]);
          const url = new URL(request.url);
          if (url.pathname.endsWith("aigc_draft/generate")) return { ret: "0", data: {} };
          return { status: 503, text: "Service Temporarily Unavailable" };
        }
      });

      const failed = new DreaminaProvider()
        .textToMusic({ model: INSTRUMENTAL, prompt: "persistent 503" })
        .catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(30_000);
      const err = await failed;
      expect(err).toBeInstanceOf(WebProviderContractError);
      expect(err).toMatchObject({
        provider: "dreamina",
        code: "TRANSIENT_HTTP_ERROR",
        phase: "/mweb/v1/get_history_by_ids",
        drift: false,
        diagnostics: { httpStatus: 503 }
      });
    });

    it("unconditionally rejects short error text and JSON bodies masquerading as downloaded media (F14)", async () => {
      vi.useFakeTimers();
      const setupPayload = (bytes: Uint8Array) => {
        setDreaminaPageRunner({
          async evaluate(expression: string) {
            if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
            if (expression.includes("btoa(")) return Buffer.from(bytes).toString("base64");
            const request = JSON.parse(/const a = (\{.*?\});\n/s.exec(expression)![1]);
            const url = new URL(request.url);
            if (url.pathname.endsWith("aigc_draft/generate")) return { ret: "0", data: {} };
            return { ret: "0", data: { [JSON.parse(request.body).submit_ids[0]]: WAV_DONE } };
          }
        });
        vi.stubGlobal("fetch", vi.fn(async () => new Response(bytes)));
      };

      for (const badBytes of [
        new Uint8Array(Buffer.from("error")),
        new Uint8Array(Buffer.from('{"error":"denied"}')),
        new Uint8Array([1, 2, 3])
      ]) {
        setupPayload(badBytes);
        const pending = new DreaminaProvider()
          .textToMusic({ model: INSTRUMENTAL, prompt: "bad payload" })
          .catch((e: unknown) => e);
        await vi.advanceTimersByTimeAsync(5_000);
        const err = await pending;
        expect(err).toBeInstanceOf(WebProviderContractError);
        expect(err).toMatchObject({
          provider: "dreamina",
          code: "POSTCONDITION_FAILED",
          phase: "download",
          drift: false
        });
      }
    });

    it("rejects AVIF, video-only MP4, and fabricated/truncated ftyp headers on audio downloads while accepting valid M4A (F14)", async () => {
      vi.useFakeTimers();
      const isoBox = (type: string, payload: Uint8Array): Uint8Array => {
        const out = new Uint8Array(8 + payload.length);
        const view = new DataView(out.buffer);
        view.setUint32(0, out.length, false);
        for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
        out.set(payload, 8);
        return out;
      };
      const concatBytes = (...parts: Uint8Array[]): Uint8Array => {
        const total = parts.reduce((sum, p) => sum + p.length, 0);
        const out = new Uint8Array(total);
        let offset = 0;
        for (const p of parts) {
          out.set(p, offset);
          offset += p.length;
        }
        return out;
      };
      const ftypBox = (major: string, compat: string[] = []): Uint8Array =>
        isoBox(
          "ftyp",
          concatBytes(
            Buffer.from(major, "ascii"),
            new Uint8Array(4),
            ...compat.map((brand) => Buffer.from(brand, "ascii"))
          )
        );
      const hdlrBox = (handler: string): Uint8Array =>
        isoBox("hdlr", concatBytes(new Uint8Array(8), Buffer.from(handler, "ascii"), new Uint8Array(12)));
      const isoMedia = (major: string, compat: string[], handlers: string[]): Uint8Array => {
        const tracks = handlers.map((h) => isoBox("trak", isoBox("mdia", hdlrBox(h))));
        return concatBytes(
          ftypBox(major, compat),
          isoBox("moov", concatBytes(...tracks)),
          isoBox("mdat", new Uint8Array([1, 2, 3, 4]))
        );
      };

      const validM4a = isoMedia("M4A ", ["isom", "iso2"], ["soun"]);
      const validFragmentedM4a = concatBytes(
        ftypBox("M4A ", ["isom", "iso2"]),
        isoBox("moov", isoBox("trak", isoBox("mdia", hdlrBox("soun")))),
        isoBox("moof", new Uint8Array(16)),
        isoBox("mdat", new Uint8Array([1, 2, 3, 4]))
      );
      const avifImage = concatBytes(ftypBox("avif", ["mif1"]), isoBox("mdat", new Uint8Array([1, 2, 3, 4])));
      const videoOnlyMp4 = isoMedia("isom", ["iso2", "mp41"], ["vide"]);
      const videoWithM4aBrand = isoMedia("M4A ", ["isom"], ["vide"]);
      const fabricated12 = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]);
      const fabricatedFtypOnly = ftypBox("M4A ");
      const truncatedM4a = validM4a.subarray(0, validM4a.length - 5);
      const emptyMdatM4a = concatBytes(
        ftypBox("M4A ", ["isom", "iso2"]),
        isoBox("moov", isoBox("trak", isoBox("mdia", hdlrBox("soun")))),
        isoBox("mdat", new Uint8Array(0))
      );
      const metadataOnlyMoof = concatBytes(
        ftypBox("M4A ", ["isom", "iso2"]),
        isoBox("moov", isoBox("trak", isoBox("mdia", hdlrBox("soun")))),
        isoBox("moof", new Uint8Array(16))
      );
      const moofWithEmptyMdat = concatBytes(
        ftypBox("M4A ", ["isom", "iso2"]),
        isoBox("moov", isoBox("trak", isoBox("mdia", hdlrBox("soun")))),
        isoBox("moof", new Uint8Array(16)),
        isoBox("mdat", new Uint8Array(0))
      );

      const audioDone = {
        task: { status: 50 },
        item_list: [{ audio: { origin_audio: { url: "https://example.com/track.m4a", format: "m4a" } } }]
      };
      const setupAudioPayload = (bytes: Uint8Array) => {
        setDreaminaPageRunner({
          async evaluate(expression: string) {
            if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
            if (expression.includes("btoa(")) return Buffer.from(bytes).toString("base64");
            const request = JSON.parse(/const a = (\{.*?\});\n/s.exec(expression)![1]);
            const url = new URL(request.url);
            if (url.pathname.endsWith("aigc_draft/generate")) return { ret: "0", data: {} };
            return { ret: "0", data: { [JSON.parse(request.body).submit_ids[0]]: audioDone } };
          }
        });
        vi.stubGlobal("fetch", vi.fn(async () => new Response(bytes)));
      };

      for (const badAudio of [
        avifImage,
        videoOnlyMp4,
        videoWithM4aBrand,
        fabricated12,
        fabricatedFtypOnly,
        truncatedM4a,
        emptyMdatM4a,
        metadataOnlyMoof,
        moofWithEmptyMdat
      ]) {
        setupAudioPayload(badAudio);
        const pending = new DreaminaProvider()
          .textToMusic({ model: INSTRUMENTAL, prompt: "test audio" })
          .catch((e: unknown) => e);
        await vi.advanceTimersByTimeAsync(5_000);
        const err = await pending;
        expect(err).toBeInstanceOf(WebProviderContractError);
        expect(err).toMatchObject({
          provider: "dreamina",
          code: "POSTCONDITION_FAILED",
          phase: "download",
          drift: false
        });
      }

      // Valid M4A audio (regular and fragmented with non-empty mdat) succeeds.
      for (const goodAudio of [validM4a, validFragmentedM4a]) {
        setupAudioPayload(goodAudio);
        const okPending = new DreaminaProvider().textToMusic({
          model: INSTRUMENTAL,
          prompt: "valid m4a"
        });
        await vi.advanceTimersByTimeAsync(5_000);
        const okResult = await okPending;
        expect(Array.from(okResult.data)).toEqual(Array.from(goodAudio));
        expect(okResult.mimeType).toBe("audio/mp4");
      }
    });
  });
});
