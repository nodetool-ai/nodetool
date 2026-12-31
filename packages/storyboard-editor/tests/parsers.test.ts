import { describe, expect, it } from "vitest";
import {
  applyCameraPass,
  boardRenderContext,
  buildCameraPassPrompt,
  buildCameraPassSchema,
  parseShotlistCsv,
  verifyImportedText,
  type FdxImport
} from "../src/parsers/index.js";

describe("@nodetool-ai/storyboard-editor/parsers", () => {
  it("parses shotlist CSV and reports rejected vocabulary values", () => {
    const csv = [
      "Scene,Shot,Description,Size,Duration_Seconds",
      "INT. STUDIO - DAY,2,Close up on lens,Close-up,4",
      "INT. STUDIO - DAY,1,Wide opening frame,InvalidSize,3"
    ].join("\n");

    const parsed = parseShotlistCsv(csv);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    expect(parsed.result.scenes).toHaveLength(1);
    expect(parsed.result.scenes[0]?.slugline).toBe("INT. STUDIO - DAY");
    expect(parsed.result.shots.map((shot) => shot.action)).toEqual([
      "Wide opening frame",
      "Close up on lens"
    ]);
    expect(parsed.result.shots[1]?.camera?.framing).toBe("close-up");
    expect(parsed.result.report).toHaveLength(1);
    expect(parsed.result.report[0]?.column).toBe("size");
  });

  it("builds camera pass prompts/schemas and restores drifted FDX words", () => {
    const fdx: FdxImport = {
      scenes: [{ type: "scene", id: "fdx-scene-1", slugline: "INT. LAB - NIGHT" }],
      shots: [
        {
          type: "shot",
          id: "fdx-shot-1",
          index: 0,
          action: "ALEX",
          dialogue: "ALEX\nCheck the gauge.",
          status: "planned",
          scene_id: "fdx-scene-1"
        }
      ],
      text: "INT. LAB - NIGHT\n\nALEX\nCheck the gauge."
    };

    const prompt = buildCameraPassPrompt(fdx, "sci-fi", "neon");
    expect(prompt).toContain("Genre: sci-fi.");
    expect(prompt).toContain("[fdx-shot-1]");
    const schema = buildCameraPassSchema(["fdx-shot-1"]);
    expect(schema.required).toEqual(["shots"]);

    const answered = applyCameraPass(fdx, {
      shots: [
        {
          id: "fdx-shot-1",
          dialogue: "ALEX\nDrifted line.",
          motion: "slow push in",
          duration_seconds: 5
        }
      ]
    });
    const verified = verifyImportedText({ mode: "fdx", parsed: fdx, returned: answered });
    expect(verified.mode).toBe("fdx");
    if (verified.mode !== "fdx") {
      return;
    }
    expect(verified.correctedShotIds).toEqual(["fdx-shot-1"]);
    expect(verified.shots[0]?.dialogue).toBe("ALEX\nCheck the gauge.");
    expect(verified.shots[0]?.motion).toBe("slow push in");
    expect(verified.shots[0]?.duration_seconds).toBe(5);
  });

  it("derives deterministic boardRenderContext", () => {
    const context = boardRenderContext(
      {
        aspectRatio: "16:9",
        style: "film grain",
        look_preset_ids: ["preset-1"],
        entityIds: ["style-1"],
        imageModel: { id: "flux" },
        videoModel: { id: "kling" }
      },
      [
        {
          id: "style-1",
          kind: "style",
          name: "Film",
          description: "",
          reference_images: [{ asset_id: "asset-abc", uri: "asset://asset-abc.png" }]
        }
      ]
    );

    expect(context.aspect_ratio).toBe("16:9");
    expect(context.style_entity_id).toBe("style-1");
    expect(context.reference_asset_ids).toEqual(["asset-abc"]);
  });
});
