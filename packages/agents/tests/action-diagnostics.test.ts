/**
 * Unit tests for the CodeAct action error diagnostics: the entry-module line
 * offset and the stack rewrite that turns prelude-offset `user-code` frames
 * into action-relative frames with a source excerpt.
 */
import { describe, it, expect } from "vitest";
import { entryBodyLineOffset } from "../src/js-sandbox-worker/interpreter.js";
import {
  annotateActionStack,
  annotateFailure
} from "../src/codeact/action-diagnostics.js";

describe("entryBodyLineOffset", () => {
  it("is 2 for import-free code (the plain wrapper)", () => {
    expect(entryBodyLineOffset("const a = 1;\nreturn a;")).toBe(2);
  });

  it("is 3 when static imports are hoisted to their own line", () => {
    expect(
      entryBodyLineOffset('import { x } from "pack";\nreturn x;')
    ).toBe(3);
  });

  it("is 2 for code that does not parse — its error is reported against the plain wrapper", () => {
    expect(entryBodyLineOffset("const x = {;")).toBe(2);
  });
});

describe("annotateActionStack", () => {
  // The combined module an executor builds: `${prelude}\n${code}`.
  // prelude.split("\n").length = 4; the wrapper adds 2 lines, so action line 1
  // sits at module line 7 and action line 2 at module line 8.
  const prelude = "// p1\n// p2\n// p3\n// p4";
  const code = "const a = 1;\nthrow new Error('boom');";

  it("rewinds user-code frames into action coordinates and quotes the line", () => {
    const result = annotateActionStack(
      "Error: boom\n    at user-code:8:9",
      prelude,
      code
    );
    expect(result.stack).toContain("at action:2:9");
    expect(result.stack).toContain("your code, line 2");
    expect(result.stack).toContain("throw new Error('boom');");
  });

  it("rewinds named frames too (`at fn (user-code:L:C)`)", () => {
    const result = annotateActionStack(
      "Error: boom\n    at <anonymous> (user-code:8:9)",
      prelude,
      code
    );
    expect(result.stack).toContain("(action:2:9)");
    expect(result.stack).toContain("your code, line 2");
  });

  it("adds a caret under the quoted line when the column resolves", () => {
    const result = annotateActionStack(
      "SyntaxError: expecting '('\n    at user-code:8:7",
      prelude,
      code
    );
    expect(result.stack).toMatch(
      /line 2: throw new Error\('boom'\);\n\s+\^$/
    );
  });

  it("leaves frames above the action's first line untouched (prelude-internal)", () => {
    const result = annotateActionStack(
      "Error: prelude\n    at user-code:3:1",
      prelude,
      code
    );
    expect(result.stack).toContain("at user-code:3:1");
    expect(result.stack).not.toContain("your code");
  });

  it("maps every user-code frame, not just the first", () => {
    const result = annotateActionStack(
      "Error: deep\n    at inner (user-code:8:9)\n    at user-code:9:1",
      prelude,
      "const a = 1;\nthrow new Error('boom');\nconst tail = true;"
    );
    expect(result.stack).toContain("at inner (action:2:9)");
    expect(result.stack).toContain("at action:3:1");
    // The excerpt comes from the innermost frame that landed in user code.
    expect(result.stack).toContain("your code, line 2");
  });

  it("answers empty for a missing stack", () => {
    expect(annotateActionStack(undefined, prelude, code)).toEqual({});
  });

  it("keeps the stack unchanged when no user-code frame appears", () => {
    const stack = "Error: host\n    at somewhere-else:1:1";
    expect(annotateActionStack(stack, prelude, code)).toEqual({ stack });
  });
});

/**
 * QuickJS compiles the whole entry module and reports a position that need not
 * be the offending one. `import { integerInput } = "…"` on line 3 arrived as
 * "expecting '(' at action:1:26" with an excerpt showing a good line, and the
 * model rewrote line 1 twice before giving up.
 */
describe("annotateFailure re-diagnoses a syntax error", () => {
  const prelude = "const p = 1;\nconst q = 2;";

  it("reports acorn's position, not QuickJS's", () => {
    const code = [
      'import { workflow } from "@nodetool-ai/sandbox-dsl";',
      'import { stringInput } from "@nodetool-ai/sandbox-dsl/nodetool.input";',
      'import { integerInput } = "@nodetool-ai/sandbox-dsl/nodetool.input";',
      "return 1;"
    ].join("\n");
    const result = annotateFailure(
      "SyntaxError: expecting '('",
      "SyntaxError: expecting '('\n    at user-code:3:26",
      prelude,
      code
    );
    expect(result.error).toContain("SyntaxError");
    expect(result.stack).toContain("at action:3");
    expect(result.stack).toContain("your code, line 3");
    expect(result.stack).not.toContain("line 1:");
  });

  it("leaves a syntax error the parser accepts alone", () => {
    // Module linking raises SyntaxError too, on a body that parses fine.
    const code = 'import { websearch } from "pack";\nreturn 1;';
    const stack = "SyntaxError: Could not find export\n    at user-code:6:1";
    const result = annotateFailure(
      "SyntaxError: Could not find export 'websearch' in module 'pack'",
      stack,
      prelude,
      code
    );
    expect(result.error).toContain("Could not find export");
    expect(result.stack).toContain("action:");
  });

  it("leaves a non-syntax failure alone", () => {
    const code = "throw new Error('boom');";
    const result = annotateFailure(
      "Error: boom",
      "Error: boom\n    at user-code:3:1",
      prelude,
      code
    );
    expect(result.error).toBe("Error: boom");
  });
});

describe("annotateFailure — redeclaring a prelude binding", () => {
  it("names the reserved binding and suggests a rename", () => {
    const result = annotateFailure(
      "SyntaxError: lexical redefinition of 'tools'",
      undefined,
      "const tools = {};",
      "const tools = [1, 2];\nreturn tools.length;"
    );
    expect(result.error).toContain("lexical redefinition of 'tools'");
    expect(result.error).toContain("the action prelude declares");
    expect(result.error).toContain("myTools");
    expect(result.error).toContain("`nodetool`");
  });

  it("names a reserved binding the action redeclares when QuickJS reports its import instead", () => {
    // A static import keeps the action out of the hoisting path, so QuickJS
    // fails on the import line and never mentions the redeclared `finish`.
    const code =
      'import { cv } from "@nodetool-ai/sandbox-timeline";\n' +
      "function finish(vig = 0.4) { return vig; }\n" +
      "return finish();";
    const result = annotateFailure(
      "SyntaxError: expecting '('",
      "SyntaxError: expecting '('\n    at user-code:4:7",
      "async function finish(result) {}",
      code
    );
    expect(result.error).toContain("`finish` is a binding the action prelude declares");
    expect(result.error).toContain("myFinish");
  });

  it("leaves a collision between two of the action's own names alone", () => {
    const error = "SyntaxError: lexical redefinition of 'shots'";
    expect(
      annotateFailure(error, undefined, "const tools = {};", "const shots = 1;")
        .error
    ).toBe(error);
  });
});

describe("annotateFailure on a ui_ tool with no editor", () => {
  it("names the server-side namespace", () => {
    const { error } = annotateFailure(
      "ReferenceError: 'ui_storyboard_get_state' is not defined",
      undefined,
      "",
      "return await ui_storyboard_get_state();"
    );
    expect(error).toContain("editor tool");
    expect(error).toContain("`nodetool.storyboards`");
  });

  it("leaves other reference errors alone", () => {
    const { error } = annotateFailure(
      "ReferenceError: 'foo' is not defined",
      undefined,
      "",
      "return foo;"
    );
    expect(error).toBe("ReferenceError: 'foo' is not defined");
  });
});
