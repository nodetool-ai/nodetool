import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { DreaminaProvider, setDreaminaPageRunner, setDreaminaPendingStore } from "../../src/providers/dreamina-provider.js";
import { memoryPendingStore } from "../../src/providers/dreamina-pending.js";
import { WebProviderContractError } from "../../src/providers/web-provider-contract.js";
import { GenerationScopeError, runWithGenerationReceipt } from "../../src/generation-receipt.js";
import type { ImageModel, MusicModel, VideoModel } from "../../src/providers/types.js";

interface CapturedCall { url: URL; headers: Record<string, string>; body: Record<string, any> }

const CONFIG = {
  model_list: [
    {
      model_req_key: "high_aes_general_v40",
      model_name: "Seedream 4.0",
      feats: ["t2i", "byte_edit"],
      resolution_map: {
        "2k": { image_ratio_sizes: [{ ratio_type: 1, width: 2048, height: 2048 }, { ratio_type: 3, width: 2560, height: 1440 }] }
      }
    },
    { model_req_key: "edit_only", model_name: "Edit", feats: ["i2i"] }
  ]
};

const VIDEO_CONFIG = {
  model_list: [
    {
      model_req_key: "dreamina_seedance_40_mini",
      model_name: "Dreamina Seedance 2.0 Mini",
      options: [
        { key: "resolution", enum_val: { string_value: ["720p", "1080p"], default_val_idx: 0 } },
        { key: "frames", enum_val: { int_value: [96, 120, 144], default_val_idx: 0 } },
        { key: "video_aspect_ratio", enum_val: { string_value: ["21:9", "16:9", "9:16"], default_val_idx: 1 } },
        { key: "input_media_type", enum_val: { string_value: ["unified_edit", "prompt", "first_frame", "end_frame"], default_val_idx: 0 } },
        { key: "unified_edit" }
      ]
    },
    {
      model_req_key: "dreamina_seedance_45_pro_draft",
      model_name: "Dreamina Seedance 2.5 (for preview)",
      options: [
        { key: "resolution", enum_val: { string_value: ["480p"], default_val_idx: 0 } },
        { key: "frames", enum_val: { int_value: [96], default_val_idx: 0 } },
        { key: "video_aspect_ratio", enum_val: { string_value: ["16:9"], default_val_idx: 0 } },
        { key: "input_media_type", enum_val: { string_value: ["unified_edit", "prompt", "first_frame", "end_frame"], default_val_idx: 0 } },
        { key: "unified_edit" }
      ]
    },
    {
      model_req_key: "legacy_model",
      model_name: "Legacy",
      options: [
        { key: "input_media_type", enum_val: { string_value: ["prompt", "first_frame"], default_val_idx: 0 } },
        { key: "resolution", enum_val: { string_value: ["1080p"], default_val_idx: 0 } },
        { key: "frames", enum_val: { int_value: [120], default_val_idx: 0 } },
        { key: "video_aspect_ratio", enum_val: { string_value: ["16:9"], default_val_idx: 0 } }
      ]
    }
  ]
};

const IMAGE_MODEL: ImageModel = { id: "high_aes_general_v40", name: "Seedream 4.0", provider: "dreamina" };
const INSTRUMENTAL: MusicModel = { id: "instrumental", name: "Dreamina Instrumental", provider: "dreamina" };
const videoModel = (id: string): VideoModel => ({ id, name: id, provider: "dreamina" });

const VALID_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const VALID_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const VALID_MP4 = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
const VALID_MP3 = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0, 0, 0, 0, 4, 5]);
const VALID_WAV = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]);

/** A meta list as the editor shows it: `<image 0>` for a mention, the text as is. */
const metaShape = (meta: Array<{ meta_type: string; text: string; material_ref?: { material_idx: number } }>): string =>
  meta.map((part) => (part.meta_type === "text" ? part.text : `<${part.meta_type} ${part.material_ref!.material_idx}>`)).join("");

/** The account lookup the provider runs before each generation and upload. */
const LOGIN_CHECK = "/passport/web/account/info/";
const LOGGED_IN = { data: { user_id_str: "7000000000000000001" } };

const AUDIO_CONFIG = { song: { model_list: [{ model_req_key: "song_v1", model_name: "Song One", model_status: 0 }] } };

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
      if (url.pathname.includes("video_generate")) return { ret: "0", data: VIDEO_CONFIG };
      if (url.pathname.endsWith("get_common_config")) return { ret: "0", data: CONFIG };
      if (url.pathname.endsWith("aigc_draft/generate")) return { ret: "0", data: {} };
      const submitId = calls.at(-1)!.body.submit_ids[0];
      return { ret: "0", data: { [submitId]: history[Math.min(polls++, history.length - 1)] } };
    }
  });
  return { calls };
}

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

describe("DreaminaProvider", () => {
  it("lists the image catalog without touching the browser", async () => {
    setDreaminaPageRunner({ evaluate: () => { throw new Error("listing must not reach the tab"); } });
    const models = await new DreaminaProvider().getAvailableImageModels();
    expect(models.length).toBeGreaterThan(0);
    expect(models.find((m) => m.id === "high_aes_general_v40")).toMatchObject({ resolutions: ["2k", "4k"], supportedTasks: ["text_to_image", "image_to_image"] });
    expect(models.find((m) => m.id === "high_aes_general_v30l_art:general_v3.0_18b")?.supportedTasks).toEqual(["text_to_image"]);
  });

  it("signs the request, submits the draft, polls, and downloads the image", async () => {
    vi.useFakeTimers();
    const { calls } = fakeRunner([
      { task: { status: 20 } },
      { task: { status: 50 }, item_list: [{ image: { large_images: [{ image_url: "https://example.com/a.png" }] } }] }
    ]);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(VALID_PNG)));
    const provider = new DreaminaProvider();
    const models = [IMAGE_MODEL];

    const pending = provider.textToImage({ model: models[0], prompt: "an apple", aspectRatio: "16:9", seed: 7 });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(Array.from(await pending)).toEqual(Array.from(VALID_PNG));

    const generate = calls.find((c) => c.url.pathname.endsWith("aigc_draft/generate"))!;
    const { sign, "device-time": deviceTime } = generate.headers;
    expect(sign).toBe(createHash("md5").update(`9e2c|enerate|7|8.4.0|${deviceTime}||11ac`).digest("hex"));
    const core = JSON.parse(generate.body.draft_content).component_list[0].abilities.generate.core_param;
    expect(core).toMatchObject({ model: "high_aes_general_v40", prompt: "an apple", seed: 7, image_ratio: 3 });
    expect(core.large_image_info).toMatchObject({ width: 2560, height: 1440, resolution_type: "2k" });
    expect(generate.body.extend.root_model).toBe("high_aes_general_v40");
    expect(calls.filter((c) => c.url.pathname.endsWith("get_history_by_ids"))).toHaveLength(2);
  });

  it("survives a status request that never answers", async () => {
    vi.useFakeTimers();
    const done = { task: { status: 50 }, item_list: [{ image: { large_images: [{ image_url: "https://example.com/a.png" }] } }] };
    let polls = 0;
    setDreaminaPageRunner({
      async evaluate(expression: string) {
        if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
        const request = JSON.parse(/const a = (\{.*?\});\n/s.exec(expression)![1]);
        const url = new URL(request.url);
        if (url.pathname.endsWith("get_common_config")) return { ret: "0", data: CONFIG };
        if (url.pathname.endsWith("aigc_draft/generate")) return { ret: "0", data: {} };
        // The first poll hangs forever, as a stalled request in the tab did.
        if (polls++ === 0) return new Promise(() => undefined);
        return { ret: "0", data: { [JSON.parse(request.body).submit_ids[0]]: done } };
      }
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(VALID_JPEG)));
    const pending = new DreaminaProvider().textToImage({ model: IMAGE_MODEL, prompt: "x" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(Array.from(await pending)).toEqual(Array.from(VALID_JPEG));
    expect(polls).toBe(2);
  });

  it("downloads through the tab when the direct download keeps failing", async () => {
    vi.useFakeTimers();
    const done = { task: { status: 50 }, item_list: [{ image: { large_images: [{ image_url: "https://example.com/a.png" }] } }] };
    let tabDownloads = 0;
    setDreaminaPageRunner({
      async evaluate(expression: string) {
        if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
        if (expression.includes("btoa(")) {
          tabDownloads++;
          return Buffer.from(VALID_PNG).toString("base64");
        }
        const request = JSON.parse(/const a = (\{.*?\});\n/s.exec(expression)![1]);
        const url = new URL(request.url);
        if (url.pathname.endsWith("get_common_config")) return { ret: "0", data: CONFIG };
        if (url.pathname.endsWith("aigc_draft/generate")) return { ret: "0", data: {} };
        return { ret: "0", data: { [JSON.parse(request.body).submit_ids[0]]: done } };
      }
    });
    const fetchMock = vi.fn(async () => { throw new TypeError("terminated"); });
    vi.stubGlobal("fetch", fetchMock);
    const pending = new DreaminaProvider().textToImage({ model: IMAGE_MODEL, prompt: "x" });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(Array.from(await pending)).toEqual(Array.from(VALID_PNG));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(tabDownloads).toBe(1);
  });

  it("reports a failed task", async () => {
    vi.useFakeTimers();
    fakeRunner([{ task: { status: 30 }, fail_code: "1234", fail_msg: "Bad prompt" }]);
    const provider = new DreaminaProvider();
    const models = [IMAGE_MODEL];
    const pending = provider.textToImage({ model: models[0], prompt: "x" });
    const settled = expect(pending).rejects.toThrow("Bad prompt (fail_code 1234)");
    await vi.advanceTimersByTimeAsync(5_000);
    await settled;
  });

  it("rejects a ratio the model does not offer", async () => {
    fakeRunner([]);
    const provider = new DreaminaProvider();
    const models = [IMAGE_MODEL];
    await expect(provider.textToImage({ model: models[0], prompt: "x", aspectRatio: "21:9" })).rejects.toThrow("does not offer 21:9");
  });

  describe("before anything is submitted", () => {
    /** A tab that answers the login check with `login` and records every other call. */
    function tabAnsweringLogin(login: () => unknown): { requests: string[] } {
      const requests: string[] = [];
      setDreaminaPageRunner({
        async evaluate(expression: string) {
          if (expression.includes(LOGIN_CHECK)) return login();
          requests.push(expression);
          return { ret: "0", data: CONFIG };
        }
      });
      return { requests };
    }

    it("stops when the tab is not logged in", async () => {
      const { requests } = tabAnsweringLogin(() => ({ data: {} }));
      await expect(new DreaminaProvider().textToImage({ model: IMAGE_MODEL, prompt: "x" })).rejects.toThrow("The Dreamina tab is not logged in");
      expect(requests).toEqual([]);
    });

    it("stops within seconds when the tab does not answer", async () => {
      vi.useFakeTimers();
      // A frozen tab runs the script, but the page never settles its request.
      const { requests } = tabAnsweringLogin(() => new Promise(() => undefined));
      const pending = new DreaminaProvider().textToVideo({ model: videoModel("dreamina_seedance_40_mini"), prompt: "x" });
      const settled = expect(pending).rejects.toThrow("The Dreamina tab does not answer");
      await vi.advanceTimersByTimeAsync(15_000);
      await settled;
      expect(requests).toEqual([]);
    });
  });

  it("records the submit id as the request id once Dreamina accepts the job", async () => {
    vi.useFakeTimers();
    const { calls } = fakeRunner([{ task: { status: 50 }, item_list: [{ image: { large_images: [{ image_url: "https://example.com/a.png" }] } }] }]);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(VALID_PNG)));
    const pending = runWithGenerationReceipt(() => new DreaminaProvider().textToImage({ model: IMAGE_MODEL, prompt: "x" }));
    await vi.advanceTimersByTimeAsync(5_000);
    const { receipt } = await pending;
    const submitId = calls.find((c) => c.url.pathname.endsWith("aigc_draft/generate"))!.body.submit_id;
    expect(receipt?.provider_request_id).toBe(submitId);
  });

  it("explains the missing extension", async () => {
    await expect(new DreaminaProvider().textToImage({ model: { id: "m", name: "m", provider: "dreamina" }, prompt: "x" })).rejects.toThrow("Settings → Integrations → Browser extension");
  });

  describe("video", () => {
    const videoRecord = { task: { status: 50 }, item_list: [{ video: { transcoded_video: { origin: { video_url: "https://example.com/v.mp4" } } } }] };

    it("lists the video catalog without touching the browser", async () => {
      setDreaminaPageRunner({ evaluate: () => { throw new Error("listing must not reach the tab"); } });
      const models = await new DreaminaProvider().getAvailableVideoModels();
      expect(models.find((m) => m.id === "dreamina_seedance_40_mini")).toEqual({
        id: "dreamina_seedance_40_mini",
        name: "Dreamina Seedance 2.0 Mini",
        provider: "dreamina",
        supportedTasks: ["text_to_video", "image_to_video", "reference_to_video"],
        durations: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
        resolutions: ["720p", "1080p", "2K", "4k"],
        aspectRatios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"]
      });
      expect(models.find((m) => m.id === "dreamina_ic_generate_video_model_vgfm_3.0_fast")?.supportedTasks).toEqual(["text_to_video", "image_to_video"]);
    });

    it("submits a video draft and downloads the result", async () => {
      vi.useFakeTimers();
      const { calls } = fakeRunner([{ task: { status: 20 } }, videoRecord]);
      vi.stubGlobal("fetch", vi.fn(async () => new Response(VALID_MP4)));
      const provider = new DreaminaProvider();
      const model = videoModel("dreamina_seedance_40_mini");

      const pending = provider.textToVideo({ model, prompt: "a teapot", durationSeconds: 5, aspectRatio: "9:16", resolution: "1080P", seed: 3 });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(Array.from(await pending)).toEqual(Array.from(VALID_MP4));

      const generate = calls.find((c) => c.url.pathname.endsWith("aigc_draft/generate"))!;
      const component = JSON.parse(generate.body.draft_content).component_list[0];
      expect(component).toMatchObject({ type: "video_base_component", generate_type: "gen_video", process_type: 1 });
      const params = component.abilities.gen_video.text_to_video_params;
      expect(params).toMatchObject({ model_req_key: "dreamina_seedance_40_mini", video_aspect_ratio: "9:16", seed: 3 });
      expect(params.video_gen_inputs[0]).toMatchObject({ prompt: "a teapot", duration_ms: 5000, resolution: "1080p", fps: 24, video_mode: 2 });
      expect(generate.body.extend.root_model).toBe("dreamina_seedance_40_mini");
    });

    it("uses the model defaults when nothing is requested", async () => {
      vi.useFakeTimers();
      const { calls } = fakeRunner([videoRecord]);
      vi.stubGlobal("fetch", vi.fn(async () => new Response(VALID_MP4)));
      const provider = new DreaminaProvider();
      const model = videoModel("dreamina_seedance_40_mini");
      const pending = provider.textToVideo({ model, prompt: "x" });
      await vi.advanceTimersByTimeAsync(5_000);
      await pending;
      const generate = calls.find((c) => c.url.pathname.endsWith("aigc_draft/generate"))!;
      const params = JSON.parse(generate.body.draft_content).component_list[0].abilities.gen_video.text_to_video_params;
      expect(params.video_aspect_ratio).toBe("16:9");
      expect(params.video_gen_inputs[0]).toMatchObject({ duration_ms: 4000, resolution: "720p" });
    });

    it("rejects a duration the model does not offer", async () => {
      fakeRunner([]);
      const provider = new DreaminaProvider();
      const model = videoModel("dreamina_seedance_40_mini");
      await expect(provider.textToVideo({ model, prompt: "x", durationSeconds: 10 })).rejects.toThrow("offers 4, 5, 6 second clips");
    });

    it("reports why Dreamina rejected the output", async () => {
      vi.useFakeTimers();
      fakeRunner([{ task: { status: 30 }, fail_code: "2052", fail_msg: "OutputAudioCopyright" }]);
      const provider = new DreaminaProvider();
      const model = videoModel("dreamina_seedance_40_mini");
      const pending = provider.textToVideo({ model, prompt: "x" });
      const settled = expect(pending).rejects.toThrow("OutputAudioCopyright");
      await vi.advanceTimersByTimeAsync(5_000);
      await settled;
    });

    it("keeps polling through a transient history error", async () => {
      vi.useFakeTimers();
      let polls = 0;
      setDreaminaPageRunner({
        async evaluate(expression: string) {
          if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
          const request = JSON.parse(/const a = (\{.*?\});\n/s.exec(expression)![1]);
          const path = new URL(request.url).pathname;
          if (path.includes("video_generate")) return { ret: "0", data: VIDEO_CONFIG };
          if (path.endsWith("aigc_draft/generate")) return { ret: "0", data: {} };
          const submitId = JSON.parse(request.body).submit_ids[0];
          if (polls++ === 0) return { ret: "2008", errmsg: "get history failed" };
          return { ret: "0", data: { [submitId]: videoRecord } };
        }
      });
      vi.stubGlobal("fetch", vi.fn(async () => new Response(VALID_MP4)));
      const provider = new DreaminaProvider();
      const model = videoModel("dreamina_seedance_40_mini");
      const pending = provider.textToVideo({ model, prompt: "x" });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(Array.from(await pending)).toEqual(Array.from(VALID_MP4));
    });

    describe("when nobody collects a job", () => {
      /** A tab whose jobs stay queued until `finished` is set, counting the submits. */
      function queuedRunner(state: { finished: boolean; submits: string[] }): void {
        setDreaminaPageRunner({
          async evaluate(expression: string) {
            if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
            const request = JSON.parse(/const a = (\{.*?\});\n/s.exec(expression)![1]);
            const path = new URL(request.url).pathname;
            if (path.includes("video_generate")) return { ret: "0", data: VIDEO_CONFIG };
            if (path.endsWith("aigc_draft/generate")) {
              state.submits.push(JSON.parse(request.body).submit_id);
              return { ret: "0", data: {} };
            }
            const submitId = JSON.parse(request.body).submit_ids[0];
            return { ret: "0", data: { [submitId]: state.finished ? videoRecord : { task: { status: 20 } } } };
          }
        });
      }

      it("picks up the timed-out job on the next identical request instead of paying again", async () => {
        vi.useFakeTimers();
        const state = { finished: false, submits: [] as string[] };
        queuedRunner(state);
        vi.stubGlobal("fetch", vi.fn(async () => new Response(VALID_MP4)));
        const provider = new DreaminaProvider();
        const model = videoModel("dreamina_seedance_40_mini");
        const first = provider.textToVideo({ model, prompt: "a lake at night", timeoutSeconds: 60 });
        const timedOut = expect(first).rejects.toThrow("keeps running on Dreamina");
        await vi.advanceTimersByTimeAsync(70_000);
        await timedOut;

        state.finished = true;
        const second = provider.textToVideo({ model, prompt: "a lake at night", timeoutSeconds: 60 });
        await vi.advanceTimersByTimeAsync(5_000);
        expect(Array.from(await second)).toEqual(Array.from(VALID_MP4));
        expect(state.submits).toHaveLength(1);

        // Collected, so the next request is a new job.
        const third = provider.textToVideo({ model, prompt: "a lake at night", timeoutSeconds: 60 });
        await vi.advanceTimersByTimeAsync(5_000);
        await third;
        expect(state.submits).toHaveLength(2);
      });

      it("submits again when the request differs", async () => {
        vi.useFakeTimers();
        const state = { finished: false, submits: [] as string[] };
        queuedRunner(state);
        vi.stubGlobal("fetch", vi.fn(async () => new Response(VALID_MP4)));
        const provider = new DreaminaProvider();
        const model = videoModel("dreamina_seedance_40_mini");
        const first = provider.textToVideo({ model, prompt: "a lake at night", timeoutSeconds: 60 });
        const timedOut = expect(first).rejects.toThrow("timed out");
        await vi.advanceTimersByTimeAsync(70_000);
        await timedOut;
        state.finished = true;
        const other = provider.textToVideo({ model, prompt: "a lake at dawn", timeoutSeconds: 60 });
        await vi.advanceTimersByTimeAsync(5_000);
        await other;
        expect(state.submits).toHaveLength(2);
      });

      it("forgets a job that Dreamina rejected", async () => {
        vi.useFakeTimers();
        const store = memoryPendingStore();
        setDreaminaPendingStore(store);
        fakeRunner([{ task: { status: 30 }, fail_code: "2052", fail_msg: "OutputAudioCopyright" }]);
        const pending = new DreaminaProvider().textToVideo({ model: videoModel("dreamina_seedance_40_mini"), prompt: "x" });
        const settled = expect(pending).rejects.toThrow("OutputAudioCopyright");
        await vi.advanceTimersByTimeAsync(5_000);
        await settled;
        const remove = vi.spyOn(store, "find");
        fakeRunner([videoRecord]);
        vi.stubGlobal("fetch", vi.fn(async () => new Response(VALID_MP4)));
        const again = new DreaminaProvider().textToVideo({ model: videoModel("dreamina_seedance_40_mini"), prompt: "x" });
        await vi.advanceTimersByTimeAsync(5_000);
        await again;
        expect(remove).toHaveReturnedWith(null);
      });
    });

    describe("when the Dreamina tab detaches", () => {
      const DETACHED = "Detached while handling command.";

      /**
       * A tab that detaches once, on the first call to `detachOn`. `submitLands`
       * says whether the generate request reached Dreamina before the tab went.
       */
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
            if (path.includes("video_generate")) return { ret: "0", data: VIDEO_CONFIG };
            if (path.endsWith("aigc_draft/generate")) { submitted = true; return { ret: "0", data: {} }; }
            const submitId = JSON.parse(request.body).submit_ids[0];
            return { ret: "0", data: submitted ? { [submitId]: videoRecord } : {} };
          }
        });
        vi.stubGlobal("fetch", vi.fn(async () => new Response(VALID_MP4)));
        return { paths };
      }

      const submits = (paths: string[]) => paths.filter((p) => p.endsWith("aigc_draft/generate")).length;

      it("retries a free call once on a fresh attach", async () => {
        vi.useFakeTimers();
        const { paths } = detachingRunner("video_generate/get_common_config", false);
        const pending = new DreaminaProvider().textToVideo({ model: videoModel("dreamina_seedance_40_mini"), prompt: "x" });
        await vi.advanceTimersByTimeAsync(10_000);
        expect(Array.from(await pending)).toEqual(Array.from(VALID_MP4));
        expect(paths.filter((p) => p.endsWith("get_common_config"))).toHaveLength(2);
        expect(submits(paths)).toBe(1);
      });

      it("finds a submit that landed by its id instead of submitting again", async () => {
        vi.useFakeTimers();
        const { paths } = detachingRunner("aigc_draft/generate", true);
        const pending = new DreaminaProvider().textToVideo({ model: videoModel("dreamina_seedance_40_mini"), prompt: "x" });
        await vi.advanceTimersByTimeAsync(10_000);
        expect(Array.from(await pending)).toEqual(Array.from(VALID_MP4));
        expect(submits(paths)).toBe(1);
      });

      it("records the request id of a lost submit once the history shows it", async () => {
        vi.useFakeTimers();
        detachingRunner("aigc_draft/generate", true);
        const pending = runWithGenerationReceipt(() => new DreaminaProvider().textToVideo({ model: videoModel("dreamina_seedance_40_mini"), prompt: "x" }));
        await vi.advanceTimersByTimeAsync(10_000);
        expect((await pending).receipt?.provider_request_id).toMatch(/^[0-9a-f-]{36}$/);
      });

      it("records no request id for a submit that never reached Dreamina", async () => {
        vi.useFakeTimers();
        detachingRunner("aigc_draft/generate", false);
        const pending = runWithGenerationReceipt(() => new DreaminaProvider().textToVideo({ model: videoModel("dreamina_seedance_40_mini"), prompt: "x" }));
        const settled = pending.then(() => null, (error: unknown) => error);
        await vi.advanceTimersByTimeAsync(60_000);
        const error = await settled;
        expect(error).toBeInstanceOf(GenerationScopeError);
        expect((error as GenerationScopeError).receipt).toBeNull();
      });

      it("fails without resubmitting when the submit never reached Dreamina", async () => {
        vi.useFakeTimers();
        const { paths } = detachingRunner("aigc_draft/generate", false);
        const pending = new DreaminaProvider().textToVideo({ model: videoModel("dreamina_seedance_40_mini"), prompt: "x" });
        const settled = expect(pending).rejects.toThrow(/did not reach Dreamina/);
        await vi.advanceTimersByTimeAsync(60_000);
        await settled;
        expect(submits(paths)).toBe(1);
      });
    });
  });

  describe("reference images", () => {
    const videoRecord = { task: { status: 50 }, item_list: [{ video: { transcoded_video: { origin: { video_url: "https://example.com/v.mp4" } } } }] };

    interface Seen { path: string; url: URL; headers: Record<string, string>; body: unknown }

    function referenceRunner(audit: number[] = [1, 1]): { seen: Seen[] } {
      const seen: Seen[] = [];
      setDreaminaPageRunner({
        async evaluate(expression: string) {
          if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
          if (expression.includes("window.__ntUp ??=")) return true;
          if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
          const request = JSON.parse(/const a = (\{.*?\});\n/s.exec(expression)![1]);
          const url = new URL(request.url);
          const body = typeof request.body === "string" ? JSON.parse(request.body) : request.body;
          seen.push({ path: url.pathname, url, headers: request.headers, body });
          if (url.host.startsWith("imagex")) {
            return url.searchParams.get("Action") === "ApplyImageUpload"
              ? { status: 200, text: JSON.stringify({ Result: { UploadAddress: { StoreInfos: [{ StoreUri: "tos/abc", Auth: "store-auth" }], UploadHosts: ["upload.example.com"], SessionKey: "session" } } }) }
              : { status: 200, text: JSON.stringify({ Result: { PluginResult: [{ ImageUri: `tos/img-${seen.length}`, ImageWidth: 1280, ImageHeight: 720 }] } }) };
          }
          if (url.host === "upload.example.com") return { status: 200, text: "{}" };
          if (url.pathname.includes("video_generate")) return { ret: "0", data: VIDEO_CONFIG };
          if (url.pathname.endsWith("get_upload_token")) return { ret: "0", data: { access_key_id: "AK", secret_access_key: "SK", session_token: "TOKEN", space_name: "space", upload_domain: "imagex.example.com", region: "sg" } };
          if (url.pathname.endsWith("submit_audit_job")) return { ret: "", errmsg: "" };
          if (url.pathname.endsWith("execute_generate_audit")) return { ret: "0", data: { result_list: audit.map((audit_decision) => ({ audit_decision })) } };
          if (url.pathname.endsWith("aigc_draft/generate")) return { ret: "0", data: {} };
          const submitId = (body as { submit_ids: string[] }).submit_ids[0];
          return { ret: "0", data: { [submitId]: videoRecord } };
        }
      });
      vi.stubGlobal("fetch", vi.fn(async () => new Response(VALID_MP4)));
      return { seen };
    }

    async function render(prompt: string, images = 2, modelId = "dreamina_seedance_40_mini"): Promise<unknown> {
      const provider = new DreaminaProvider();
      const model = videoModel(modelId);
      const pending = provider.referenceToVideo({ images: Array.from({ length: images }, (_, i) => new Uint8Array([i, 1, 2, 3])), videos: [] }, { model, prompt, durationSeconds: modelId === "legacy_model" ? 5 : 4 });
      const settled = pending.then((v) => v, (e: unknown) => e);
      await vi.advanceTimersByTimeAsync(10_000);
      return settled;
    }

    it("uploads each image with signed requests and places it in the prompt", async () => {
      vi.useFakeTimers();
      const { seen } = referenceRunner();
      const result = await render("Open on [Image 1] then cut to [Image 2] slowly.");
      expect(Array.from(result as Uint8Array)).toEqual(Array.from(VALID_MP4));

      const apply = seen.find((c) => c.url.searchParams.get("Action") === "ApplyImageUpload")!;
      expect(apply.headers.Authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AK\/\d{8}\/ap-singapore-1\/imagex\/aws4_request, SignedHeaders=x-amz-date;x-amz-security-token, Signature=[0-9a-f]{64}$/);
      expect(apply.url.searchParams.get("FileSize")).toBe("4");
      const commit = seen.find((c) => c.url.searchParams.get("Action") === "CommitImageUpload")!;
      expect(commit.headers.Authorization).toContain("SignedHeaders=x-amz-content-sha256;x-amz-date;x-amz-security-token");
      const upload = seen.find((c) => c.url.host === "upload.example.com")!;
      expect(upload.headers).toMatchObject({ Authorization: "store-auth", "X-Storage-U": "7000000000000000001" });
      expect(upload.headers["Content-CRC32"]).toMatch(/^[0-9a-f]{8}$/);
      expect(seen.filter((c) => c.path.endsWith("submit_audit_job"))).toHaveLength(2);

      const generate = seen.find((c) => c.path.endsWith("aigc_draft/generate"))!;
      const input = JSON.parse((generate.body as { draft_content: string }).draft_content).component_list[0].abilities.gen_video.text_to_video_params.video_gen_inputs[0];
      expect(input.prompt).toBe("");
      expect(input.unified_edit_input.material_list.map((m: { image_info: { uri: string; width: number } }) => m.image_info.width)).toEqual([1280, 1280]);
      // Captured from the web app: every material leads, then the prompt
      // mentions them inline.
      expect(metaShape(input.unified_edit_input.meta_list)).toBe(
        "<image 0><image 1>Open on <image 0> then cut to <image 1> slowly."
      );
    });

    it("leads with the images when the prompt has no markers", async () => {
      vi.useFakeTimers();
      const { seen } = referenceRunner();
      await render("A calm scene.");
      const generate = seen.find((c) => c.path.endsWith("aigc_draft/generate"))!;
      const input = JSON.parse((generate.body as { draft_content: string }).draft_content).component_list[0].abilities.gen_video.text_to_video_params.video_gen_inputs[0];
      expect(input.unified_edit_input.meta_list.map((m: { meta_type: string }) => m.meta_type)).toEqual(["image", "image", "text"]);
    });

    it("names entity references after the picked images", async () => {
      vi.useFakeTimers();
      const { seen } = referenceRunner();
      const provider = new DreaminaProvider();
      const pending = provider.referenceToVideo(
        { images: [new Uint8Array([0, 1, 2, 3])], videos: [] },
        {
          model: videoModel("dreamina_seedance_40_mini"),
          prompt: "Open on [Image 1].",
          durationSeconds: 4,
          references: [{ name: "Mara", image: new Uint8Array([9, 1, 2, 3]) }]
        }
      );
      const settled = pending.then((v) => v, (e: unknown) => e);
      await vi.advanceTimersByTimeAsync(10_000);
      await settled;
      const generate = seen.find((c) => c.path.endsWith("aigc_draft/generate"))!;
      const input = JSON.parse((generate.body as { draft_content: string }).draft_content).component_list[0].abilities.gen_video.text_to_video_params.video_gen_inputs[0];
      expect(metaShape(input.unified_edit_input.meta_list)).toBe(
        "<image 0><image 1><image 1> is Mara.\n\nOpen on <image 0>."
      );
    });

    it("stops when Dreamina's review rejects a reference", async () => {
      vi.useFakeTimers();
      const { seen } = referenceRunner([1, 2]);
      expect(String(await render("x"))).toContain("rejected reference image 2");
      expect(seen.some((c) => c.path.endsWith("aigc_draft/generate"))).toBe(false);
    });

    it("rejects a marker that points past the given images", async () => {
      vi.useFakeTimers();
      referenceRunner();
      expect(String(await render("see [Image 3]"))).toContain("only 2 reference image(s)");
    });

    it("rejects references on a model that does not take them", async () => {
      vi.useFakeTimers();
      referenceRunner();
      expect(String(await render("x", 1, "legacy_model"))).toContain("does not take reference images");
    });

    it("rejects more than nine references and reference videos", async () => {
      referenceRunner();
      const provider = new DreaminaProvider();
      const model = videoModel("dreamina_seedance_40_mini");
      const png = new Uint8Array([1]);
      await expect(provider.referenceToVideo({ images: Array(10).fill(png), videos: [] }, { model, prompt: "x" })).rejects.toThrow("at most 9");
      await expect(provider.referenceToVideo({ images: [png], videos: Array(4).fill(png) }, { model, prompt: "x" })).rejects.toThrow("at most 3");
      await expect(provider.referenceToVideo({ images: [png], videos: [], audios: Array(4).fill(png) }, { model, prompt: "x" })).rejects.toThrow("at most 3 reference audios");
      await expect(provider.referenceToVideo({ images: [], videos: [], audios: [png] }, { model, prompt: "x" })).rejects.toThrow("beside it");
      await expect(provider.referenceToVideo({ images: [], videos: [] }, { model, prompt: "x" })).rejects.toThrow("at least one");
    });
  });

  describe("image to video and image to image", () => {
    const videoRecord = { task: { status: 50 }, item_list: [{ video: { transcoded_video: { origin: { video_url: "https://example.com/v.mp4" } } } }] };
    const imageRecord = { task: { status: 50 }, item_list: [{ image: { large_images: [{ image_url: "https://example.com/i.jpg" }] } }] };

    interface Seen { path: string; url: URL; body: any }

    function runner(record: unknown): { seen: Seen[] } {
      const seen: Seen[] = [];
      setDreaminaPageRunner({
        async evaluate(expression: string) {
          if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
          if (expression.includes("window.__ntUp ??=")) return true;
          if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
          const request = JSON.parse(/const a = (\{.*?\});\n/s.exec(expression)![1]);
          const url = new URL(request.url);
          const body = typeof request.body === "string" ? JSON.parse(request.body) : request.body;
          seen.push({ path: url.pathname, url, body });
          if (url.host.startsWith("imagex")) {
            const action = url.searchParams.get("Action");
            if (action === "ApplyUploadInner") return { status: 200, text: JSON.stringify({ Result: { InnerUploadAddress: { UploadNodes: [{ Vid: "v-pending", UploadHost: "upload.example.com", SessionKey: "vs", StoreInfos: [{ StoreUri: "tos/vid", Auth: "va" }] }] } } }) };
            if (action === "CommitUploadInner") return { status: 200, text: JSON.stringify({ Result: { Results: [{ Vid: `v-${seen.length}`, VideoMeta: { Width: 1280, Height: 720, Duration: 2.5 } }] } }) };
            return action === "ApplyImageUpload"
              ? { status: 200, text: JSON.stringify({ Result: { UploadAddress: { StoreInfos: [{ StoreUri: "tos/abc", Auth: "a" }], UploadHosts: ["upload.example.com"], SessionKey: "s" } } }) }
              : { status: 200, text: JSON.stringify({ Result: { PluginResult: [{ ImageUri: `tos/img-${seen.length}`, ImageWidth: 1920, ImageHeight: 1080 }] } }) };
          }
          if (url.host === "upload.example.com") return { status: 200, text: "{}" };
          if (url.pathname.includes("video_generate")) return { ret: "0", data: VIDEO_CONFIG };
          if (url.pathname.endsWith("get_common_config")) return { ret: "0", data: CONFIG };
          if (url.pathname.endsWith("get_upload_token")) return { ret: "0", data: { access_key_id: "AK", secret_access_key: "SK", session_token: "T", space_name: "space", upload_domain: "imagex.example.com", region: "sg" } };
          if (url.pathname.endsWith("submit_audit_job")) return { ret: "", errmsg: "" };
          if (url.pathname.endsWith("execute_generate_audit")) return { ret: "0", data: { result_list: body.material_list.map(() => ({ audit_decision: 1 })) } };
          if (url.pathname.endsWith("aigc_draft/generate")) return { ret: "0", data: {} };
          return { ret: "0", data: { [body.submit_ids[0]]: record } };
        }
      });
      vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => new Response(String(input).endsWith(".mp4") ? VALID_MP4 : VALID_JPEG)));
      return { seen };
    }

    async function settle<T>(pending: Promise<T>): Promise<T | unknown> {
      const settled = pending.then((v) => v, (e: unknown) => e);
      await vi.advanceTimersByTimeAsync(10_000);
      return settled;
    }

    const draftOf = (seen: Seen[]) => JSON.parse(seen.find((c) => c.path.endsWith("aigc_draft/generate"))!.body.draft_content).component_list[0];

    it("blends source images into a new image", async () => {
      vi.useFakeTimers();
      const { seen } = runner(imageRecord);
      const provider = new DreaminaProvider();
      const model = IMAGE_MODEL;
      const out = await settle(provider.imageToImage([new Uint8Array([1]), new Uint8Array([2])], { model, prompt: "same scene at night", strength: 0.8, seed: 5 }));
      expect(Array.from(out as Uint8Array)).toEqual(Array.from(VALID_JPEG));

      const component = draftOf(seen);
      expect(component.generate_type).toBe("blend");
      const blend = component.abilities.blend;
      expect(blend.core_param).toMatchObject({ model: "high_aes_general_v40", prompt: "##same scene at night", sample_strength: 0.8, seed: 5, image_ratio: 3, intelligent_ratio: false });
      expect(blend.core_param.large_image_info).toMatchObject({ width: 2560, height: 1440, resolution_type: "2k" });
      expect(blend.ability_list).toHaveLength(1);
      expect(blend.ability_list[0]).toMatchObject({ name: "byte_edit", strength: 0.8, image_uri_list: ["tos/img-4", "tos/img-12"].map((u) => expect.stringMatching(/^tos\/img-/)) });
      expect(blend.ability_list[0].image_list).toHaveLength(2);
      expect(blend.prompt_placeholder_info_list).toMatchObject([{ ability_index: 0 }]);
      expect(seen.filter((c) => c.path.endsWith("execute_generate_audit"))).toHaveLength(1);
    });

    it("follows the first source image when no ratio is given", async () => {
      vi.useFakeTimers();
      const { seen } = runner(imageRecord);
      const provider = new DreaminaProvider();
      const model = IMAGE_MODEL;
      await settle(provider.imageToImage([new Uint8Array([1])], { model, prompt: "x" }));
      expect(draftOf(seen).abilities.blend.core_param.image_ratio).toBe(3);
    });

    it("rejects image-to-image without sources or on a model without byte_edit", async () => {
      vi.useFakeTimers();
      runner(imageRecord);
      const provider = new DreaminaProvider();
      const model = IMAGE_MODEL;
      await expect(provider.imageToImage([], { model, prompt: "x" })).rejects.toThrow("at least one source image");
      await expect(provider.imageToImage([new Uint8Array([1])], { model: { ...model, id: "edit_only" }, prompt: "x" })).rejects.toThrow("Unknown Dreamina image model");
    });

    it("renders a Seedance 2.x clip in omni-reference mode and names every image in the prompt", async () => {
      vi.useFakeTimers();
      const { seen } = runner(videoRecord);
      const provider = new DreaminaProvider();
      const model = videoModel("dreamina_seedance_40_mini");
      const out = await settle(provider.imageToVideo(new Uint8Array([1]), {
        model,
        prompt: "push in",
        endImage: new Uint8Array([2]),
        references: [{ name: "Mara", image: new Uint8Array([3]) }],
        durationSeconds: 4
      }));
      expect(Array.from(out as Uint8Array)).toEqual(Array.from(VALID_MP4));

      const component = draftOf(seen);
      const input = component.abilities.gen_video.text_to_video_params.video_gen_inputs[0];
      expect(input.first_frame_image).toBeUndefined();
      expect(input.end_frame_image).toBeUndefined();
      expect(input.unified_edit_input.material_list).toHaveLength(3);
      expect(metaShape(input.unified_edit_input.meta_list)).toBe(
        "<image 0><image 1><image 2><image 0> is the first frame. <image 1> is the last frame. <image 2> is Mara.\n\npush in"
      );
      expect(JSON.parse(seen.find((c) => c.path.endsWith("aigc_draft/generate"))!.body.draft_content)).toMatchObject({
        min_version: "3.3.9",
        min_features: ["AIGC_Video_UnifiedEdit"]
      });
      expect(JSON.parse(component.abilities.gen_video.video_task_extra)).toMatchObject({ functionMode: "omni_reference" });
      expect(seen.find((c) => c.path.endsWith("execute_generate_audit"))!.body.material_list).toHaveLength(3);
    });

    it("conditions a text-to-video render on named references", async () => {
      vi.useFakeTimers();
      const { seen } = runner(videoRecord);
      const provider = new DreaminaProvider();
      await settle(provider.textToVideo({
        model: videoModel("dreamina_seedance_40_mini"),
        prompt: "she walks in",
        references: [{ name: "Mara", image: new Uint8Array([3]) }],
        durationSeconds: 4
      }));
      const input = draftOf(seen).abilities.gen_video.text_to_video_params.video_gen_inputs[0];
      expect(input.unified_edit_input.material_list).toHaveLength(1);
      expect(input.unified_edit_input.meta_list.at(-1).text).toBe(" is Mara.\n\nshe walks in");
    });

    it("keeps first-frame mode and ignores references on a model without them", async () => {
      vi.useFakeTimers();
      const { seen } = runner(videoRecord);
      const provider = new DreaminaProvider();
      await settle(provider.imageToVideo(new Uint8Array([1]), {
        model: videoModel("legacy_model"),
        prompt: "push in",
        references: [{ name: "Mara", image: new Uint8Array([3]) }],
        durationSeconds: 5
      }));
      const input = draftOf(seen).abilities.gen_video.text_to_video_params.video_gen_inputs[0];
      expect(input.first_frame_image).toBeDefined();
      expect(input.unified_edit_input).toBeUndefined();
      expect(input.prompt).toBe("push in");
    });

    // Shape captured from the Dreamina web app submitting a first-frame clip on
    // the 480p preview model. Without `is_draft_mode` it answers ret 1000.
    it("marks a preview model's clip as a draft", async () => {
      vi.useFakeTimers();
      const { seen } = runner(videoRecord);
      const provider = new DreaminaProvider();
      await settle(provider.imageToVideo(new Uint8Array([1]), { model: videoModel("dreamina_seedance_45_pro_draft"), prompt: "push in", durationSeconds: 4 }));
      const draft = JSON.parse(seen.find((c) => c.path.endsWith("aigc_draft/generate"))!.body.draft_content);
      const input = draft.component_list[0].abilities.gen_video.text_to_video_params.video_gen_inputs[0];
      expect(input).toMatchObject({ is_draft_mode: true, min_version: "3.3.28", resolution: "480p" });
      // A preview clip goes in as a reference, so it declares unified edit too.
      expect(draft).toMatchObject({ min_version: "3.3.28", min_features: ["AIGC_Video_UnifiedEdit", "AIGC_Video_Seedance25ResultAction"] });
    });

    it("leaves a full model's clip out of draft mode", async () => {
      vi.useFakeTimers();
      const { seen } = runner(videoRecord);
      const provider = new DreaminaProvider();
      await settle(provider.imageToVideo(new Uint8Array([1]), { model: videoModel("dreamina_seedance_40_mini"), durationSeconds: 4 }));
      const input = draftOf(seen).abilities.gen_video.text_to_video_params.video_gen_inputs[0];
      expect(input.is_draft_mode).toBeUndefined();
    });

    it("sends only a first frame when no last frame is given", async () => {
      vi.useFakeTimers();
      const { seen } = runner(videoRecord);
      const provider = new DreaminaProvider();
      const model = videoModel("legacy_model");
      await settle(provider.imageToVideo(new Uint8Array([1]), { model, durationSeconds: 5 }));
      const input = draftOf(seen).abilities.gen_video.text_to_video_params.video_gen_inputs[0];
      expect(input.prompt).toBe("");
      expect(input.first_frame_image).toBeDefined();
      expect(input.end_frame_image).toBeUndefined();
      expect(input.ending_control).toBeUndefined();
    });

    it("uploads reference videos through VOD and places them in the prompt", async () => {
      vi.useFakeTimers();
      const { seen } = runner(videoRecord);
      const provider = new DreaminaProvider();
      const model = videoModel("dreamina_seedance_40_mini");
      const out = await settle(provider.referenceToVideo(
        { images: [new Uint8Array([1])], videos: [new Uint8Array([2, 2]), new Uint8Array([3, 3, 3])] },
        { model, prompt: "Keep [Image 1] and copy the motion of [Video 2] then [Video 1].", durationSeconds: 4 }
      ));
      expect(Array.from(out as Uint8Array)).toEqual(Array.from(VALID_MP4));

      const apply = seen.filter((c) => c.url.searchParams.get("Action") === "ApplyUploadInner");
      expect(apply).toHaveLength(2);
      expect(apply[0].url.searchParams.get("FileType")).toBe("video");
      expect(apply[0].url.searchParams.get("SpaceName")).toBe("space");
      expect(apply[0].url.searchParams.get("FileSize")).toBe("2");
      expect(seen.filter((c) => c.url.searchParams.get("Action") === "CommitUploadInner")).toHaveLength(2);
      expect(seen.filter((c) => c.path.endsWith("get_upload_token")).map((c) => c.body.scene)).toEqual([2, 1, 1]);

      const audit = seen.find((c) => c.path.endsWith("execute_generate_audit"))!.body.material_list;
      expect(audit.map((m: { material_type: number }) => m.material_type)).toEqual([1, 2, 2]);
      expect(audit[1].vid).toMatch(/^v-/);

      const input = draftOf(seen).abilities.gen_video.text_to_video_params.video_gen_inputs[0];
      expect(input.prompt).toBe("");
      expect(input.min_version).toBe("3.3.9");
      expect(input.unified_edit_input.material_list.map((m: { material_type: string }) => m.material_type)).toEqual(["image", "video", "video"]);
      expect(input.unified_edit_input.material_list[1].video_info).toMatchObject({ type: "video", source_from: "upload", width: 1280, height: 720, duration: 2500 });
      expect(metaShape(input.unified_edit_input.meta_list)).toBe(
        "<image 0><video 1><video 2>Keep <image 0> and copy the motion of <video 2> then <video 1>."
      );
    });

    it("uploads reference audio through VOD and places it in the prompt", async () => {
      vi.useFakeTimers();
      const { seen } = runner(videoRecord);
      const provider = new DreaminaProvider();
      const model = videoModel("dreamina_seedance_40_mini");
      const out = await settle(provider.referenceToVideo(
        { images: [new Uint8Array([1])], videos: [new Uint8Array([2])], audios: [new Uint8Array([3, 3, 3])] },
        { model, prompt: "Show [Image 1] to the beat of [Audio 1] with the motion of [Video 1].", durationSeconds: 4 }
      ));
      expect(Array.from(out as Uint8Array)).toEqual(Array.from(VALID_MP4));

      expect(seen.filter((c) => c.url.searchParams.get("Action") === "ApplyUploadInner").map((c) => c.url.searchParams.get("FileType"))).toEqual(["video", "video"]);
      const audit = seen.find((c) => c.path.endsWith("execute_generate_audit"))!.body.material_list;
      expect(audit.map((m: { material_type: number }) => m.material_type)).toEqual([1, 2, 3]);

      const input = draftOf(seen).abilities.gen_video.text_to_video_params.video_gen_inputs[0];
      const materials = input.unified_edit_input.material_list;
      expect(materials.map((m: { material_type: string }) => m.material_type)).toEqual(["image", "video", "audio"]);
      expect(materials[2].audio_info).toMatchObject({ type: "audio", source_from: "upload", duration: 2500 });
      expect(materials[2].audio_info.vid).toMatch(/^v-/);
      expect(metaShape(input.unified_edit_input.meta_list.filter((m: { meta_type: string }) => m.meta_type !== "text"))).toBe(
        "<image 0><video 1><audio 2><image 0><audio 2><video 1>"
      );
    });

    it("rejects an audio marker that points past the given audios", async () => {
      vi.useFakeTimers();
      runner(videoRecord);
      const provider = new DreaminaProvider();
      const model = videoModel("dreamina_seedance_40_mini");
      expect(String(await settle(provider.referenceToVideo({ images: [new Uint8Array([1])], videos: [], audios: [new Uint8Array([3])] }, { model, prompt: "see [Audio 2]", durationSeconds: 4 })))).toContain("only 1 reference audio(s)");
    });

    it("leads with the videos when the prompt has no markers", async () => {
      vi.useFakeTimers();
      const { seen } = runner(videoRecord);
      const provider = new DreaminaProvider();
      const model = videoModel("dreamina_seedance_40_mini");
      await settle(provider.referenceToVideo({ images: [], videos: [new Uint8Array([2])] }, { model, prompt: "A calm lake.", durationSeconds: 4 }));
      const input = draftOf(seen).abilities.gen_video.text_to_video_params.video_gen_inputs[0];
      expect(input.unified_edit_input.meta_list.map((m: { meta_type: string }) => m.meta_type)).toEqual(["video", "text"]);
    });

    it("submits a motion transfer recreate with the source video and subject images", async () => {
      vi.useFakeTimers();
      const { seen } = runner(videoRecord);
      const provider = new DreaminaProvider();
      const out = await settle(provider.videoToVideo(new Uint8Array([2]), { model: videoModel("dreamina_seedance_45_pro_recast"), mode: "motion_transfer", prompt: "She dances.", referenceImages: [new Uint8Array([1])] }));
      expect(out).toBeInstanceOf(Uint8Array);
      const generate = seen.find((c) => c.path.endsWith("aigc_draft/generate"))!;
      expect(generate.body.extend.m_video_commerce_info.benefit_type).toBe("recreat_high_720p_mars");
      const component = draftOf(seen);
      expect(component.generate_type).toBe("scenario_tool_gen_video");
      const scenario = component.abilities.scenario;
      expect(scenario.scene).toBe("motion_transfer");
      expect(scenario.material_list.map((m: { material_type: string }) => m.material_type)).toEqual(["video", "image"]);
      expect(scenario.material_bindings).toEqual([{ slot_id: "source", role: "source", material_idxs: [0] }, { slot_id: "reference", role: "reference", material_idxs: [1] }]);
      expect(scenario.text_inputs[0].meta_list[0].text).toBe("She dances.");
      expect(scenario.params).toEqual({ duration_ms: 2500, resolution: "720p", model_req_key: "dreamina_seedance_45_pro_recast" });
    });

    it("maps creative remix to the ad_replicate scene and allows no images", async () => {
      vi.useFakeTimers();
      const { seen } = runner(videoRecord);
      const provider = new DreaminaProvider();
      await settle(provider.videoToVideo(new Uint8Array([2]), { model: videoModel("dreamina_seedance_45_pro_recast"), mode: "creative_remix", prompt: "Same ad, my product." }));
      const scenario = draftOf(seen).abilities.scenario;
      expect(scenario.scene).toBe("ad_replicate");
      expect(scenario.material_bindings).toEqual([{ slot_id: "source", role: "source", material_idxs: [0] }]);
    });

    it("reports a recreate job that failed its input review without a failed status", async () => {
      vi.useFakeTimers();
      runner({ task: { status: 10 }, finish_time: 1, fail_code: "2039", fail_msg: "InputImageRisk", item_list: [] });
      const provider = new DreaminaProvider();
      const out = await settle(provider.videoToVideo(new Uint8Array([2]), { model: videoModel("dreamina_seedance_45_pro_recast"), mode: "motion_transfer", referenceImages: [new Uint8Array([1])] }));
      expect(String(out)).toContain("InputImageRisk (fail_code 2039)");
    });

    it("rejects recreate requests the model cannot serve", async () => {
      vi.useFakeTimers();
      runner(videoRecord);
      const provider = new DreaminaProvider();
      const video = new Uint8Array([2]);
      expect(String(await settle(provider.videoToVideo(video, { model: videoModel("dreamina_seedance_40_mini"), mode: "object_swap" })))).toContain("does not recreate videos");
      expect(String(await settle(provider.videoToVideo(video, { model: videoModel("dreamina_wan_30_recast"), mode: "creative_remix" })))).toContain("not creative_remix");
      expect(String(await settle(provider.videoToVideo(video, { model: videoModel("dreamina_seedance_45_pro_recast"), mode: "object_swap" })))).toContain("at least one reference image");
      expect(String(await settle(provider.videoToVideo(video, { model: videoModel("dreamina_seedance_45_pro_recast"), mode: "motion_transfer", referenceImages: [new Uint8Array([1])], resolution: "4k" })))).toContain("480p, 720p, 1080p");
    });

    it("rejects a video marker that points past the given videos", async () => {
      vi.useFakeTimers();
      runner(videoRecord);
      const provider = new DreaminaProvider();
      const model = videoModel("dreamina_seedance_40_mini");
      expect(String(await settle(provider.referenceToVideo({ images: [], videos: [new Uint8Array([2])] }, { model, prompt: "see [Video 2]", durationSeconds: 4 })))).toContain("only 1 reference video(s)");
    });

    it("rejects a last frame on a model without end_frame", async () => {
      vi.useFakeTimers();
      runner(videoRecord);
      const provider = new DreaminaProvider();
      const model = videoModel("legacy_model");
      await expect(provider.imageToVideo(new Uint8Array([1]), { model, endImage: new Uint8Array([2]), durationSeconds: 5 })).rejects.toThrow("does not take a last frame image");
    });
  });

  describe("Seed Audio", () => {
    it("declares text_to_speech and lists Seed Audio 1.5 and 1.0", async () => {
      const provider = new DreaminaProvider();
      expect(provider.getCapabilities()).toContain("text_to_speech");
      expect((await provider.getAvailableTTSModels()).map((m) => m.id)).toEqual(["seed_audio_1.5", "seed_audio"]);
    });

    it("submits the prompt as a unified-edit text_to_speech draft and downloads the track", async () => {
      vi.useFakeTimers();
      const { calls } = fakeRunner([
        { task: { status: 20 } },
        { task: { status: 50 }, item_list: [{ audio: { origin_audio: { url: "https://example.com/a.mp3", format: "mp3" } } }] }
      ]);
      vi.stubGlobal("fetch", vi.fn(async () => new Response(VALID_MP3)));
      const provider = new DreaminaProvider();

      const pending = provider.textToSpeechEncoded({ model: "seed_audio_1.5", text: "rain on a tin roof" });
      await vi.advanceTimersByTimeAsync(10_000);
      const result = await pending;
      expect(Array.from(result.data)).toEqual(Array.from(VALID_MP3));
      expect(result.mimeType).toBe("audio/mpeg");

      const generate = calls.find((c) => c.url.pathname.endsWith("aigc_draft/generate"))!;
      expect(generate.body.extend).toEqual({ root_model: "seed_audio_1.5" });
      const component = JSON.parse(generate.body.draft_content).component_list[0];
      expect(component.generate_type).toBe("generate_tts");
      expect(component.abilities.text_to_speech).toMatchObject({ mode: "unified_edit", model_req_key: "seed_audio_1.5" });
      expect(component.abilities.text_to_speech.unified_edit_input.meta_list[0]).toMatchObject({ meta_type: "text", text: "rain on a tin roof" });
    });
  });

  describe("music", () => {
    it("declares text_to_music and lists the instrumental model and each music model in song and instrumental mode", async () => {
      const provider = new DreaminaProvider();
      expect(provider.getCapabilities()).toContain("text_to_music");
      expect((await provider.getAvailableMusicModels()).map((m) => m.id)).toEqual(["instrumental", "minimax_music_3", "minimax_music_3:instrumental", "mureka_music_8", "mureka_music_8:instrumental"]);
    });

    it("signs the draft, polls the history, and downloads the track", async () => {
      vi.useFakeTimers();
      const { calls } = fakeRunner([
        { task: { status: 20 } },
        { task: { status: 50 }, item_list: [{ audio: { origin_audio: { url: "https://example.com/t.wav", format: "wav" } } }] }
      ]);
      vi.stubGlobal("fetch", vi.fn(async () => new Response(VALID_WAV)));
      const provider = new DreaminaProvider();
      const model = INSTRUMENTAL;

      const pending = provider.textToMusic({ model, prompt: "calm piano", durationSeconds: 12 });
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
      const provider = new DreaminaProvider();
      const model = INSTRUMENTAL;
      const pending = provider.textToMusic({ model, prompt: "x" });
      const assertion = expect(pending).rejects.toThrow("Param");
      await vi.advanceTimersByTimeAsync(10_000);
      await assertion;
    });
  });

  describe("concurrent generation", () => {
    it("coalesces cold config fetches, submits 4 concurrent images in parallel without mixing outputs, and isolates errors/aborts", async () => {
      vi.useFakeTimers();
      let configCalls = 0;
      const jobs = new Map<string, { prompt: string; pollsRemaining: number }>();

      setDreaminaPageRunner({
        async evaluate(expression: string) {
          if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
          const request = JSON.parse(/const a = (\{.*?\});\n/s.exec(expression)![1]);
          const url = new URL(request.url);
          const body = JSON.parse(request.body);
          if (url.pathname.endsWith("get_common_config")) {
            configCalls += 1;
            return { ret: "0", data: CONFIG };
          }
          if (url.pathname.endsWith("aigc_draft/generate")) {
            const prompt = JSON.parse(body.draft_content).component_list[0].abilities.generate.core_param.prompt;
            jobs.set(body.submit_id, { prompt, pollsRemaining: 2 });
            return { ret: "0", data: {} };
          }
          const submitId = body.submit_ids[0] as string;
          const job = jobs.get(submitId)!;
          if (job.prompt === "fail-me") {
            return { ret: "0", data: { [submitId]: { task: { status: 30 }, fail_code: "4001", fail_msg: "Rejected prompt" } } };
          }
          if (job.pollsRemaining > 0) {
            job.pollsRemaining -= 1;
            return { ret: "0", data: { [submitId]: { task: { status: 20 } } } };
          }
          return {
            ret: "0",
            data: {
              [submitId]: {
                task: { status: 50 },
                item_list: [{ image: { large_images: [{ image_url: `https://example.com/${encodeURIComponent(job.prompt)}.png` }] } }]
              }
            }
          };
        }
      });

      const taggedPng = (name: string): Uint8Array =>
        new Uint8Array(Buffer.concat([VALID_PNG, Buffer.from(`:DREAMINA:${name}`)]));

      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL) => {
          const url = String(input);
          const name = decodeURIComponent(url.slice(url.lastIndexOf("/") + 1, -4));
          return new Response(taggedPng(name));
        })
      );

      const provider = new DreaminaProvider();
      const abortController = new AbortController();

      const p1 = provider.textToImage({ model: IMAGE_MODEL, prompt: "shot-a" });
      const p2 = provider.textToImage({ model: IMAGE_MODEL, prompt: "fail-me" });
      const p3 = provider.textToImage({ model: IMAGE_MODEL, prompt: "abort-me", signal: abortController.signal });
      const p4 = provider.textToImage({ model: IMAGE_MODEL, prompt: "shot-d" });

      setTimeout(() => abortController.abort(new Error("stop")), 1_000);

      const settled = Promise.allSettled([p1, p2, p3, p4]);
      await vi.advanceTimersByTimeAsync(20_000);
      const outcomes = await settled;

      expect(configCalls).toBe(1);
      expect(jobs.size).toBe(4);
      expect(outcomes[0]).toEqual({ status: "fulfilled", value: taggedPng("shot-a") });
      expect(outcomes[1].status).toBe("rejected");
      expect((outcomes[1] as PromiseRejectedResult).reason.message).toMatch(/Rejected prompt/);
      expect(outcomes[2].status).toBe("rejected");
      expect((outcomes[2] as PromiseRejectedResult).reason.message).toMatch(/aborted/i);
      expect(outcomes[3]).toEqual({ status: "fulfilled", value: taggedPng("shot-d") });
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
          if (url.pathname.endsWith("get_common_config")) {
            await new Promise<void>((r) => { releaseConfig = r; });
            return { ret: "0", data: CONFIG };
          }
          if (url.pathname.endsWith("aigc_draft/generate")) {
            generateCalls += 1;
            return { ret: "0", data: {} };
          }
          // Stall history poll forever.
          return new Promise(() => undefined);
        }
      });

      const provider = new DreaminaProvider();
      const preCtrl = new AbortController();
      const preAborted = provider.textToImage({ model: IMAGE_MODEL, prompt: "skip-submit", signal: preCtrl.signal });
      await vi.waitFor(() => expect(releaseConfig).toBeDefined());
      preCtrl.abort(new Error("stop before submit"));
      releaseConfig();
      await expect(preAborted).rejects.toThrow(/aborted/i);
      expect(generateCalls).toBe(0);

      // Now submit succeeds, then history poll stalls; abort rejects immediately without waiting 45s.
      const pollCtrl = new AbortController();
      const stalledPoll = provider.textToImage({ model: IMAGE_MODEL, prompt: "stall-poll", signal: pollCtrl.signal });
      const pollAssertion = expect(stalledPoll).rejects.toThrow(/aborted/i);
      await vi.advanceTimersByTimeAsync(2_600);
      expect(generateCalls).toBe(1);
      pollCtrl.abort(new Error("stop during stalled poll"));
      await pollAssertion;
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
          return { ret: "0", data: CONFIG };
        }
      });

      const err = await new DreaminaProvider()
        .textToImage({ model: IMAGE_MODEL, prompt: "x" })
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
        .textToImage({ model: IMAGE_MODEL, prompt: "x" })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(WebProviderContractError);
      expect(err).toMatchObject({
        provider: "dreamina",
        code: "CHALLENGE_DETECTED",
        phase: "/mweb/v1/get_common_config",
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
        .textToImage({ model: IMAGE_MODEL, prompt: "x" })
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
        .textToImage({ model: IMAGE_MODEL, prompt: "x" })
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
          const request = JSON.parse(/const a = (\{.*?\});\n/s.exec(expression)![1]);
          const url = new URL(request.url);
          if (url.pathname.endsWith("get_common_config")) return { ret: "0", data: CONFIG };
          if (url.pathname.endsWith("get_upload_token")) {
            return {
              ret: "0",
              data: {
                access_key_id: "AK",
                secret_access_key: "SK",
                session_token: "TOKEN",
                space_name: "space",
                upload_domain: "imagex.example.com",
                region: "sg"
              }
            };
          }
          if (url.host.startsWith("imagex")) {
            return { status: 200, text: "not-valid-json{{" };
          }
          return { ret: "0", data: {} };
        }
      });

      const err = await new DreaminaProvider()
        .imageToImage([new Uint8Array([1, 2, 3])], { model: IMAGE_MODEL, prompt: "edit" })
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
          if (url.pathname.endsWith("get_common_config")) return { ret: "0", data: CONFIG };
          if (url.pathname.endsWith("get_upload_token")) {
            return {
              ret: "0",
              data: {
                access_key_id: "AK",
                secret_access_key: "SK",
                session_token: "TOKEN",
                space_name: "space",
                upload_domain: "imagex.example.com",
                region: "sg"
              }
            };
          }
          if (url.host.startsWith("imagex")) {
            return {
              status: 200,
              text: JSON.stringify({
                Result: {
                  UploadAddress: {
                    StoreInfos: [{ StoreUri: "tos/abc", Auth: "auth" }],
                    UploadHosts: ["upload.example.com"],
                    SessionKey: "sess"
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
        new DreaminaProvider().imageToImage([new Uint8Array([1, 2, 3])], { model: IMAGE_MODEL, prompt: "edit" })
      ).rejects.toThrow("upload network aborted");
      expect(stagedDeletes).toHaveLength(1);
    });

    it("detects empty model_list config drift and does not cache the broken config", async () => {
      let configAttempt = 0;
      setDreaminaPageRunner({
        async evaluate(expression: string) {
          if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
          const request = JSON.parse(/const a = (\{.*?\});\n/s.exec(expression)![1]);
          const url = new URL(request.url);
          if (url.pathname.endsWith("get_common_config")) {
            configAttempt += 1;
            return configAttempt === 1 ? { ret: "0", data: { model_list: [] } } : { ret: "0", data: CONFIG };
          }
          return { ret: "0", data: {} };
        }
      });

      const provider = new DreaminaProvider();
      const firstErr = await provider
        .textToImage({ model: IMAGE_MODEL, prompt: "x" })
        .catch((e: unknown) => e);
      expect(firstErr).toBeInstanceOf(WebProviderContractError);
      expect(firstErr).toMatchObject({
        provider: "dreamina",
        code: "API_CONTRACT_DRIFT",
        phase: "/mweb/v1/get_common_config",
        drift: true
      });

      // Next call retries config fetch rather than reading a cached empty list.
      await expect(
        provider.textToImage({ model: IMAGE_MODEL, prompt: "x", aspectRatio: "21:9" })
      ).rejects.toThrow("does not offer 21:9");
      expect(configAttempt).toBe(2);
    });

    it("guards against non-object history payload during polling as API_CONTRACT_DRIFT", async () => {
      vi.useFakeTimers();
      setDreaminaPageRunner({
        async evaluate(expression: string) {
          if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
          const request = JSON.parse(/const a = (\{.*?\});\n/s.exec(expression)![1]);
          const url = new URL(request.url);
          if (url.pathname.endsWith("get_common_config")) return { ret: "0", data: CONFIG };
          if (url.pathname.endsWith("aigc_draft/generate")) return { ret: "0", data: {} };
          return { ret: "0", data: null };
        }
      });

      const pending = new DreaminaProvider()
        .textToImage({ model: IMAGE_MODEL, prompt: "x" })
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
      const videoRecord = {
        task: { status: 50 },
        item_list: [{ video: { transcoded_video: { origin: { video_url: "https://example.com/v.mp4" } } } }]
      };
      const paths: string[] = [];
      let dropped = false;
      setDreaminaPageRunner({
        async evaluate(expression: string) {
          if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
          const request = JSON.parse(/const a = (\{.*?\});\n/s.exec(expression)![1]);
          const path = new URL(request.url).pathname;
          paths.push(path);
          if (path.includes("video_generate")) return { ret: "0", data: VIDEO_CONFIG };
          if (path.endsWith("aigc_draft/generate") && !dropped) {
            dropped = true;
            throw new Error("Native bridge connection closed");
          }
          const submitId = JSON.parse(request.body).submit_ids[0];
          return { ret: "0", data: { [submitId]: videoRecord } };
        }
      });
      vi.stubGlobal("fetch", vi.fn(async () => new Response(VALID_MP4)));

      const pending = runWithGenerationReceipt(() =>
        new DreaminaProvider().textToVideo({ model: videoModel("dreamina_seedance_40_mini"), prompt: "ocean" })
      );
      await vi.advanceTimersByTimeAsync(10_000);
      const { value, receipt } = await pending;
      expect(Array.from(value)).toEqual(Array.from(VALID_MP4));
      expect(receipt?.provider_request_id).toMatch(/^[0-9a-f-]{36}$/);
      expect(paths.filter((p) => p.endsWith("aigc_draft/generate"))).toHaveLength(1);
    });

    it("rejects empty and HTML downloaded media responses with POSTCONDITION_FAILED and CHALLENGE_DETECTED", async () => {
      vi.useFakeTimers();
      const done = {
        task: { status: 50 },
        item_list: [{ image: { large_images: [{ image_url: "https://example.com/a.png" }] } }]
      };
      const setupTab = (tabDownloadBytes: Uint8Array) => {
        setDreaminaPageRunner({
          async evaluate(expression: string) {
            if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
            if (expression.includes("btoa(")) return Buffer.from(tabDownloadBytes).toString("base64");
            const request = JSON.parse(/const a = (\{.*?\});\n/s.exec(expression)![1]);
            const url = new URL(request.url);
            if (url.pathname.endsWith("get_common_config")) return { ret: "0", data: CONFIG };
            if (url.pathname.endsWith("aigc_draft/generate")) return { ret: "0", data: {} };
            return { ret: "0", data: { [JSON.parse(request.body).submit_ids[0]]: done } };
          }
        });
      };

      // Empty download payload -> POSTCONDITION_FAILED
      setupTab(new Uint8Array(0));
      vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array(0))));
      const emptyPending = new DreaminaProvider()
        .textToImage({ model: IMAGE_MODEL, prompt: "empty" })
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
        .textToImage({ model: IMAGE_MODEL, prompt: "html" })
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
        .textToImage({ model: IMAGE_MODEL, prompt: "captcha" })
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

    it("propagates abort signal to checkTab across video, recreate, music, and TTS", async () => {
      const evaluate = vi.fn(async () => LOGGED_IN);
      setDreaminaPageRunner({ evaluate });
      const ctrl = new AbortController();
      ctrl.abort(new Error("stop"));
      const provider = new DreaminaProvider();

      await expect(
        provider.textToVideo({ model: videoModel("dreamina_seedance_40_mini"), prompt: "x", signal: ctrl.signal })
      ).rejects.toThrow(/aborted/i);
      await expect(
        provider.videoToVideo(new Uint8Array([2]), {
          model: videoModel("dreamina_seedance_45_pro_recast"),
          mode: "creative_remix",
          signal: ctrl.signal
        })
      ).rejects.toThrow(/aborted/i);
      await expect(
        provider.textToMusic({ model: INSTRUMENTAL, prompt: "piano", signal: ctrl.signal })
      ).rejects.toThrow(/aborted/i);
      await expect(
        provider.textToSpeechEncoded({ model: "seed_audio_1.5", text: "rain", signal: ctrl.signal })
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
          if (url.pathname.endsWith("get_common_config")) return { ret: "0", data: CONFIG };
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
        .imageToImage([VALID_PNG], { model: IMAGE_MODEL, prompt: "edit" })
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
          const request = JSON.parse(/const a = (\{.*?\});\n/s.exec(expression)![1]);
          const url = new URL(request.url);
          if (url.pathname.endsWith("get_common_config")) return { ret: "0", data: CONFIG };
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
          return { ret: "0", data: {} };
        }
      });

      const applyErr = await new DreaminaProvider()
        .imageToImage([VALID_PNG], { model: IMAGE_MODEL, prompt: "edit" })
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
          if (url.pathname.includes("video_generate")) return { ret: "0", data: VIDEO_CONFIG };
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
        .referenceToVideo(
          { images: [], videos: [VALID_MP4] },
          { model: videoModel("dreamina_seedance_40_mini"), prompt: "clip", durationSeconds: 4 }
        )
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
          if (url.pathname.endsWith("get_common_config")) return { ret: "0", data: CONFIG };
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
        .imageToImage([VALID_PNG], { model: IMAGE_MODEL, prompt: "edit" })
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
          if (url.pathname.endsWith("get_common_config")) return { ret: "0", data: CONFIG };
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
        .imageToImage([VALID_PNG], { model: IMAGE_MODEL, prompt: "edit" })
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
      const done = {
        task: { status: 50 },
        item_list: [{ image: { large_images: [{ image_url: "https://example.com/a.png" }] } }]
      };
      let historyPolls = 0;
      setDreaminaPageRunner({
        async evaluate(expression: string) {
          if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
          const request = JSON.parse(/const a = (\{.*?\});\n/s.exec(expression)![1]);
          const url = new URL(request.url);
          if (url.pathname.endsWith("get_common_config")) return { ret: "0", data: CONFIG };
          if (url.pathname.endsWith("aigc_draft/generate")) return { ret: "0", data: {} };
          historyPolls += 1;
          if (historyPolls <= 2) {
            return { status: 503, text: "Service Temporarily Unavailable" };
          }
          return { ret: "0", data: { [JSON.parse(request.body).submit_ids[0]]: done } };
        }
      });
      vi.stubGlobal("fetch", vi.fn(async () => new Response(VALID_PNG)));

      const pending = new DreaminaProvider().textToImage({ model: IMAGE_MODEL, prompt: "recover 503" });
      await vi.advanceTimersByTimeAsync(15_000);
      expect(Array.from(await pending)).toEqual(Array.from(VALID_PNG));
      expect(historyPolls).toBe(3);

      // Persistent 503 fails after bounded retries with TRANSIENT_HTTP_ERROR (drift: false).
      setDreaminaPageRunner({
        async evaluate(expression: string) {
          if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
          const request = JSON.parse(/const a = (\{.*?\});\n/s.exec(expression)![1]);
          const url = new URL(request.url);
          if (url.pathname.endsWith("get_common_config")) return { ret: "0", data: CONFIG };
          if (url.pathname.endsWith("aigc_draft/generate")) return { ret: "0", data: {} };
          return { status: 503, text: "Service Temporarily Unavailable" };
        }
      });

      const failed = new DreaminaProvider()
        .textToImage({ model: IMAGE_MODEL, prompt: "persistent 503" })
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
      const done = {
        task: { status: 50 },
        item_list: [{ image: { large_images: [{ image_url: "https://example.com/a.png" }] } }]
      };
      const setupPayload = (bytes: Uint8Array) => {
        setDreaminaPageRunner({
          async evaluate(expression: string) {
            if (expression.includes(LOGIN_CHECK)) return LOGGED_IN;
            if (expression.includes("btoa(")) return Buffer.from(bytes).toString("base64");
            const request = JSON.parse(/const a = (\{.*?\});\n/s.exec(expression)![1]);
            const url = new URL(request.url);
            if (url.pathname.endsWith("get_common_config")) return { ret: "0", data: CONFIG };
            if (url.pathname.endsWith("aigc_draft/generate")) return { ret: "0", data: {} };
            return { ret: "0", data: { [JSON.parse(request.body).submit_ids[0]]: done } };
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
          .textToImage({ model: IMAGE_MODEL, prompt: "bad payload" })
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
          .textToSpeechEncoded({ model: "seed_audio_1.5", text: "test audio" })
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
        const okPending = new DreaminaProvider().textToSpeechEncoded({
          model: "seed_audio_1.5",
          text: "valid m4a"
        });
        await vi.advanceTimersByTimeAsync(5_000);
        const okResult = await okPending;
        expect(Array.from(okResult.data)).toEqual(Array.from(goodAudio));
        expect(okResult.mimeType).toBe("audio/mp4");
      }
    });
  });
});
