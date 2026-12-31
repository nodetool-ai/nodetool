/**
 * Refusal reasons reach a person in their language. A reason is matched by
 * its English sentence, so this also reads the hooks' sources: a reworded
 * reason with no entry would silently fall back to English.
 */
import { readFileSync } from "fs";
import path from "path";

import { createAppI18n } from "../../../i18n/i18n";
import { REFUSAL_REASONS, refusalText } from "../refusalText";

const SRC = path.resolve(__dirname, "../../..");
const SOURCES = [
  "editor_host/storyboard/useDirectScreenplay.ts",
  "editor_host/script/useWriteScript.ts",
  "hooks/workflow/usePlanWorkflow.ts",
  "editor_host/timeline/hooks/usePlanBeats.ts",
  "editor_host/sketch/hooks/useRefineBrief.ts",
  "hooks/workflow/useBuildFromPlan.ts",
  "editor_host/sketch/hooks/useUploadFirstLayer.ts",
  "editor_host/timeline/hooks/useGenerateFromBeats.ts",
  "lib/script/parseSrt.ts"
]
  .map((file) => readFileSync(path.join(SRC, file), "utf8"))
  .join("\n");

const en = createAppI18n("en").t;
const de = createAppI18n("de").t;

describe("refusalText", () => {
  it("has an entry only for reasons a hook still states", () => {
    expect(REFUSAL_REASONS.length).toBeGreaterThan(20);
    for (const reason of REFUSAL_REASONS) {
      expect(SOURCES).toContain(reason);
    }
  });

  it("reads every reason unchanged in English", () => {
    for (const reason of REFUSAL_REASONS) {
      expect(refusalText(reason, en)).toBe(reason);
    }
  });

  it("states every reason in German, not in English", () => {
    for (const reason of REFUSAL_REASONS) {
      const text = refusalText(reason, de);
      expect(text).not.toBe(reason);
      expect(text).not.toContain("flowShell.");
    }
  });

  it("carries the detail of a reason that has one", () => {
    expect(
      refusalText(
        "The imported source for beat 3 is no longer on the timeline.",
        de
      )
    ).toBe("Die importierte Quelle für Beat 3 ist nicht mehr auf der Timeline.");
    expect(
      refusalText(
        "This CSV is missing the shot and prompt columns. Add them and import again.",
        de
      )
    ).toBe(
      "In dieser CSV fehlen diese Spalten: shot and prompt. Füge sie hinzu und importiere erneut."
    );
  });

  it("shows a reason with no entry as it came, and no reason as none", () => {
    expect(refusalText("Provider said no", de)).toBe("Provider said no");
    expect(refusalText(null, de)).toBeNull();
    expect(refusalText(undefined, de)).toBeNull();
  });
});
