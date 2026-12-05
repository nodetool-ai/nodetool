import { describe, expect, it, vi } from "vitest";
import { DREAMINA_SEED_AUDIO_MODELS, generateSeedAudio } from "../../src/providers/dreamina-audio.js";
import type { DreaminaMusicApi, DreaminaMusicRecord } from "../../src/providers/dreamina-music.js";

const RECORD: DreaminaMusicRecord = {
  item_list: [{ audio: { origin_audio: { url: "https://cdn.example/track.mp3", format: "mp3", duration_ms: 8000 } } }]
};

function setup(record: DreaminaMusicRecord = RECORD) {
  const submits: Array<{ body: Record<string, any>; submitId: string; timeoutMs: number }> = [];
  const api: DreaminaMusicApi = {
    appId: 513641,
    daVersion: "3.3.28",
    callApi: vi.fn(async () => {
      throw new Error("Seed Audio needs no config call");
    }),
    submitAndAwait: vi.fn(async (body, submitId, timeoutMs) => {
      submits.push({ body, submitId, timeoutMs });
      return record;
    }),
    download: vi.fn(async () => new Uint8Array([1, 2, 3]))
  };
  return { api, submits };
}

const draftOf = (submit: { body: Record<string, any> }) => JSON.parse(submit.body.draft_content as string);

describe("Dreamina Seed Audio models", () => {
  it("lists Seed Audio 1.5 and 1.0 by their Dreamina model keys", () => {
    expect(DREAMINA_SEED_AUDIO_MODELS.map((m) => [m.id, m.name, m.provider])).toEqual([
      ["seed_audio_1.5", "Seed Audio 1.5", "dreamina"],
      ["seed_audio", "Seed Audio 1.0", "dreamina"]
    ]);
  });
});

describe("Dreamina Seed Audio generation", () => {
  it.each(["seed_audio_1.5", "seed_audio"])("submits a unified-edit text_to_speech draft for %s and returns the track", async (model) => {
    const { api, submits } = setup();
    const result = await generateSeedAudio(api, { model, text: " waves and a narrator " });
    expect(result).toEqual({ data: new Uint8Array([1, 2, 3]), mimeType: "audio/mpeg" });
    expect(api.download).toHaveBeenCalledWith("https://cdn.example/track.mp3", undefined);

    const [submit] = submits;
    expect(submit.body.submit_id).toBe(submit.submitId);
    expect(submit.body.extend).toEqual({ root_model: model });
    expect(submit.body.http_common_info).toEqual({ aid: 513641 });
    expect(submit.timeoutMs).toBe(300_000);

    const draft = draftOf(submit);
    expect(draft).toMatchObject({ type: "draft", min_version: "3.3.27", version: "3.3.28" });
    const component = draft.component_list[0];
    expect(draft.main_component_id).toBe(component.id);
    expect(component).toMatchObject({ type: "audio_base_component", aigc_mode: "workbench", generate_type: "generate_tts" });
    const ability = component.abilities.text_to_speech;
    expect(ability).toMatchObject({ mode: "unified_edit", model_req_key: model, text: "", voice_name: "" });
    expect(ability.unified_edit_input.material_list).toEqual([]);
    expect(ability.unified_edit_input.meta_list).toEqual([expect.objectContaining({ meta_type: "text", text: "waves and a narrator" })]);
  });

  it("passes the abort signal to the job and the download", async () => {
    const { api } = setup();
    const signal = new AbortController().signal;
    await generateSeedAudio(api, { model: "seed_audio", text: "rain", signal });
    expect(api.submitAndAwait).toHaveBeenCalledWith(expect.any(Object), expect.any(String), 300_000, signal);
    expect(api.download).toHaveBeenCalledWith("https://cdn.example/track.mp3", signal);
  });

  it("rejects an unknown model, an empty prompt and a prompt over the model's limit before submitting", async () => {
    const { api } = setup();
    await expect(generateSeedAudio(api, { model: "seed_tts", text: "hi" })).rejects.toThrow(/Unknown Dreamina audio model: seed_tts/);
    await expect(generateSeedAudio(api, { model: "seed_audio", text: "   " })).rejects.toThrow(/text must not be empty/);
    await expect(generateSeedAudio(api, { model: "seed_audio", text: "a".repeat(2001) })).rejects.toThrow(/Seed Audio 1.0 takes at most 2000 characters, not 2001/);
    await expect(generateSeedAudio(api, { model: "seed_audio_1.5", text: "a".repeat(2001) })).resolves.toBeDefined();
    expect(api.submitAndAwait).toHaveBeenCalledTimes(1);
  });

  it("fails when the finished record holds no audio", async () => {
    const { api } = setup({ item_list: [{}] });
    await expect(generateSeedAudio(api, { model: "seed_audio", text: "rain" })).rejects.toThrow("Dreamina finished without audio");
  });
});
