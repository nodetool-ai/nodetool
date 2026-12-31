import { afterEach, describe, expect, it } from "vitest";
import type { ExtensionTab } from "../../src/providers/extension-tab.js";
import {
  audioExtensionForMime,
  setSunoTab,
  uploadSunoAudio
} from "../../src/providers/suno-upload.js";

/** A suno.com tab that answers each upload step by the script's marker. */
function fakeTab(answers: {
  host?: string;
  started?: unknown;
  polls?: unknown[];
  initialized?: unknown;
  throwOn?: string;
}): { tab: ExtensionTab; scripts: string[]; navigations: string[] } {
  const scripts: string[] = [];
  const navigations: string[] = [];
  const polls = [...(answers.polls ?? [{ status: "complete" }])];
  const tab: ExtensionTab = {
    async evaluate(expression: string) {
      scripts.push(expression);
      if (answers.throwOn && expression.includes(answers.throwOn)) {
        throw new Error("NT_NOT_SIGNED_IN");
      }
      if (expression.includes("nt:suno-host")) return answers.host ?? "suno.com";
      if (expression.includes("nt:suno-audio-upload-poll")) return polls.shift() ?? { status: "complete" };
      if (expression.includes("nt:suno-audio-upload")) return answers.started;
      if (expression.includes("nt:suno-audio-init-clip")) return answers.initialized;
      return true;
    },
    async navigate(url: string) {
      navigations.push(url);
    },
    async download() {
      return new Uint8Array();
    }
  };
  return { tab, scripts, navigations };
}

afterEach(() => {
  setSunoTab(null);
});

describe("uploadSunoAudio", () => {
  it("stages the bytes, uploads them and returns the new clip id", async () => {
    const { tab, scripts, navigations } = fakeTab({
      host: "chatgpt.com",
      started: { httpStatus: 200, uploadId: "upl-1" },
      polls: [{ status: "processing" }, { status: "complete" }],
      initialized: { httpStatus: 200, clip_id: "clip-9" }
    });
    setSunoTab(tab);

    const clipId = await uploadSunoAudio(new Uint8Array([1, 2, 3]), "audio/mpeg");

    expect(clipId).toBe("clip-9");
    expect(navigations).toEqual(["https://suno.com/create"]);
    const staged = scripts.find((s) => s.includes("__ntStage[") && s.includes("+="));
    expect(staged).toContain(JSON.stringify(Buffer.from([1, 2, 3]).toString("base64")));
    const upload = scripts.find((s) => s.includes("nt:suno-audio-upload*/"));
    expect(upload).toContain('extension: "mp3"');
    expect(upload).not.toContain("AQID");
    expect(scripts.filter((s) => s.includes("nt:suno-audio-upload-poll"))).toHaveLength(2);
  });

  it("reports a rejected upload, a failed clip and a signed-out tab", async () => {
    setSunoTab(
      fakeTab({ started: { httpStatus: 402, error: "Upload limit reached" } }).tab
    );
    await expect(uploadSunoAudio(new Uint8Array([1]), "audio/wav")).rejects.toThrow(
      "Suno audio upload failed: Upload limit reached"
    );

    setSunoTab(
      fakeTab({
        started: { httpStatus: 200, uploadId: "u" },
        polls: [{ status: "error", error_message: "copyrighted" }]
      }).tab
    );
    await expect(uploadSunoAudio(new Uint8Array([1]), "audio/wav")).rejects.toThrow(
      "Suno rejected the uploaded audio: copyrighted"
    );

    setSunoTab(
      fakeTab({
        started: { httpStatus: 200, uploadId: "u" },
        initialized: { httpStatus: 400, detail: "bad clip" }
      }).tab
    );
    await expect(uploadSunoAudio(new Uint8Array([1]), "audio/wav")).rejects.toThrow(
      "Suno could not make a clip from the uploaded audio: bad clip"
    );

    setSunoTab(fakeTab({ throwOn: "nt:suno-audio-upload*/" }).tab);
    await expect(uploadSunoAudio(new Uint8Array([1]), "audio/wav")).rejects.toThrow(
      /needs suno\.com signed in in Chrome/
    );
  });

  it("refuses empty audio and maps MIME types to upload extensions", async () => {
    await expect(uploadSunoAudio(new Uint8Array(), "audio/wav")).rejects.toThrow(
      "non-empty audio"
    );
    expect(audioExtensionForMime("audio/mpeg")).toBe("mp3");
    expect(audioExtensionForMime("audio/x-flac")).toBe("flac");
    expect(audioExtensionForMime("audio/mp4; codecs=mp4a")).toBe("m4a");
    expect(audioExtensionForMime("application/octet-stream")).toBe("wav");
  });
});
