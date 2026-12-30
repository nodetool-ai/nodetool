import { describe, expect, it } from "vitest";
import {
  JS_SCRIPT_BODY_CONTRACT,
  JS_SCRIPT_NO_TESTS_ERROR,
  assertJsScriptTestsPresent,
  emptyDeclaredOutputsError,
  gradeJsScriptTests,
  jsScriptFlushFailedError,
  jsScriptSystemPrompt,
  missingDeclaredOutputs
} from "../src/index.js";

describe("@nodetool-ai/jsscript-editor pure helpers", () => {
  it("grades test cases and catches thrown errors", async () => {
    const report = await gradeJsScriptTests(
      [
        { name: "passes", inputs: { n: 2 }, expect: { doubled: 4 } },
        { name: "fails", inputs: { n: 3 }, expect: { doubled: 6 } }
      ],
      async (inputs) => {
        if (inputs.n === 3) {
          throw new Error("boom");
        }
        return { ok: true, logs: [], outputs: { doubled: 4 }, duration_ms: 1 };
      }
    );

    expect(report.passed).toBe(1);
    expect(report.failed).toBe(1);
    expect(report.cases[1]?.error).toBe("boom");
  });

  it("exposes body contract, prompt, and run gate errors", () => {
    expect(JS_SCRIPT_BODY_CONTRACT).toContain("await output");
    expect(jsScriptSystemPrompt("script-123")).toContain("script-123");
    expect(() => assertJsScriptTestsPresent([])).toThrow(JS_SCRIPT_NO_TESTS_ERROR);
    expect(missingDeclaredOutputs([{ name: "a" }, { name: "b" }], { a: 1 })).toEqual(["b"]);
    expect(emptyDeclaredOutputsError(["b"])).toContain("b");
    expect(jsScriptFlushFailedError("run", "disk full")).toContain("disk full");
  });
});
