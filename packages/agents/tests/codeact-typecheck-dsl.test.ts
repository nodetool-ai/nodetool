/**
 * Type-checking a graph program against the `@nodetool-ai/sandbox-dsl`
 * declarations before it runs.
 *
 * The declarations are read from the pack's source directory, not from the
 * copy a build stages, so these tests see the `types/` tree this change ships.
 */
import { describe, expect, it } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ProcessingContext } from "@nodetool-ai/runtime";
import { NodeRegistry } from "@nodetool-ai/node-sdk";

import {
  formatDslTypeErrors,
  importsGraphDsl,
  readDeclarationTree,
  typecheckDslProgram,
  type DslTypecheckResult
} from "../src/codeact/typecheck-dsl.js";
import { mountActionModules } from "../src/codeact/sandbox-packages.js";
import { shippedPackCatalog } from "../src/evals/codeact-sandbox-pack-cases.js";
import { UNGATED, createCapabilityRun } from "../src/capabilities/index.js";
import { WORKFLOW_CAPABILITIES } from "../src/capabilities/workflows.js";

const here = dirname(fileURLToPath(import.meta.url));
const declarations = readDeclarationTree(
  join(here, "..", "..", "sandbox-packs", "sandbox-dsl", "types")
);
const DSL = "@nodetool-ai/sandbox-dsl";

const check = (code: string): DslTypecheckResult =>
  typecheckDslProgram(code, { declarations });

function errorsOf(result: DslTypecheckResult) {
  expect(result.status).toBe("errors");
  return result.status === "errors" ? result.diagnostics : [];
}

const MISSING_IMAGE = `import { workflow } from "${DSL}";
import { resizeImage } from "${DSL}/nodetool.image";
import { output } from "${DSL}/nodetool.output";

const smaller = resizeImage({ width: 256, height: 256 });
return workflow(output({ name: "image", value: smaller.output() }));`;

describe("typecheckDslProgram", () => {
  it("reads a declaration for every generated namespace", () => {
    expect(declarations.has("index.d.ts")).toBe(true);
    expect(declarations.has("core.d.ts")).toBe(true);
    expect(declarations.has("generated/nodetool.image.d.ts")).toBe(true);
    expect(
      [...declarations.keys()].filter((key) => key.startsWith("generated/"))
        .length
    ).toBeGreaterThan(50);
  });

  it("reports a required media input left out, at its line", () => {
    const [diagnostic, ...rest] = errorsOf(check(MISSING_IMAGE));
    expect(rest).toEqual([]);
    expect(diagnostic.line).toBe(5);
    expect(diagnostic.column).toBe(29);
    expect(diagnostic.message).toContain("Property 'image' is missing");
    expect(diagnostic.message).toContain("ResizeImageInputs");
  });

  it("reports a text output wired into an image input", () => {
    const [diagnostic] = errorsOf(
      check(`import { stringInput } from "${DSL}/nodetool.input";
import { resizeImage } from "${DSL}/nodetool.image";
const name = stringInput({ name: "name" });
const r = resizeImage({ image: name.output(), width: 3 });
return r;`)
    );
    expect(diagnostic.line).toBe(4);
    expect(diagnostic.message).toContain("'string' is not assignable to type 'ImageRef'");
  });

  it("reports an input the node does not have", () => {
    const [diagnostic] = errorsOf(
      check(`import { imageInput } from "${DSL}/nodetool.input";
import { resizeImage } from "${DSL}/nodetool.image";
const photo = imageInput({ name: "photo" });
return resizeImage({ image: photo.output(), widht: 3 });`)
    );
    expect(diagnostic.line).toBe(4);
    expect(diagnostic.message).toContain("'widht' does not exist");
  });

  it("reports an output slot the node does not have", () => {
    const [diagnostic] = errorsOf(
      check(`import { imageInput } from "${DSL}/nodetool.input";
import { resizeImage } from "${DSL}/nodetool.image";
const photo = imageInput({ name: "photo" });
const r = resizeImage({ image: photo.output() });
return r.output("mask");`)
    );
    expect(diagnostic.line).toBe(5);
    expect(diagnostic.message).toContain(`'"mask"'`);
  });

  it("accepts one image wired into a list[image] input", () => {
    // The runner wraps a single value in a one-element list.
    const result = check(`import { imageInput } from "${DSL}/nodetool.input";
import { imageToImage } from "${DSL}/nodetool.image";
const photo = imageInput({ name: "photo" });
const model = { type: "image_model", provider: "fal_ai", id: "fal-ai/flux/dev/image-to-image" };
return imageToImage({ image: photo.output(), prompt: "blue", model });`);
    expect(result.status).toBe("ok");
  });

  it("says a handle needs no second .output()", () => {
    const [diagnostic] = errorsOf(
      check(`import { imageInput } from "${DSL}/nodetool.input";
import { resizeImage } from "${DSL}/nodetool.image";
const photo = imageInput({ name: "photo" });
return resizeImage({ image: photo.output().output() });`)
    );
    expect(diagnostic.message).toContain("already an output handle");
  });

  it("accepts a model ref held in a variable", () => {
    // JavaScript widens the `type` literal of a const object to string, so a
    // literal-only `type` rejected every ref an agent assigned before use.
    // validate_workflow reports a ref picked for another capability instead.
    const result = check(`import { textToImage } from "${DSL}/nodetool.image";
const model = { type: "image_model", provider: "fal", id: "fal-ai/flux/schnell" };
return textToImage({ prompt: "a fox", model });`);
    expect(result.status).toBe("ok");
  });

  it("passes a valid program and ignores what is not a DSL call", () => {
    const result = check(`import * as dsl from "${DSL}";
import { template } from "${DSL}";
import { validate_workflow } from "@nodetool-ai/sandbox-nodetool/workflows";

const model = await nodetool.models.pick("text_to_image");
const rows = [];
rows.push(1);
const bag = {};
bag.count = rows.length;

const prompt = dsl.input.stringInput({ name: "prompt" });
const art = dsl.image.textToImage({ prompt: prompt.output(), model: model.ref });
const photo = dsl.input.imageInput({ name: "photo" });
const fitted = dsl.image.resizeImage({ image: photo, width: 512 });
const sized = dsl.image.resizeImage({ image: art.output(), width: 512 });
const strip = dsl.libGrid.combineImageGrid({
  tiles: [fitted.output(), sized.output()],
  columns: 2
});
const caption = template\`A grid of \${prompt.output()}\`;
const code = dsl.code.code({ code: "return { n: 1 };", extra: caption });
const graph = dsl.workflow(
  dsl.output.output({ name: "grid", value: strip.output() }),
  dsl.output.output({ name: "n", value: code.output("n") })
);
return await validate_workflow({ graph });`);
    expect(result).toEqual({ status: "ok" });
  });

  it("leaves a program that does not parse to the sandbox", () => {
    expect(check(`import { resizeImage } from "${DSL}/nodetool.image";\nresize({`)).toEqual({
      status: "ok"
    });
  });

  it("skips, rather than passes or fails, without declarations", () => {
    const result = typecheckDslProgram(MISSING_IMAGE, {
      declarations: new Map()
    });
    expect(result.status).toBe("skipped");
  });

  it("recognises the root and the namespace specifiers", () => {
    expect(importsGraphDsl([DSL])).toBe(true);
    expect(importsGraphDsl([`${DSL}/nodetool.image`])).toBe(true);
    expect(importsGraphDsl(["@nodetool-ai/sandbox-dsl-extra"])).toBe(false);
    expect(importsGraphDsl(["@nodetool-ai/sandbox-csv"])).toBe(false);
  });

  it("formats each error with its position and what to do", () => {
    const text = formatDslTypeErrors([
      { line: 5, column: 24, code: 2345, message: "Property 'image' is missing" }
    ]);
    expect(text).toContain("line 5:24 Property 'image' is missing (TS2345)");
    expect(text).toContain("Fix these before you save or run the graph");
  });
});

describe("the execute_code hook", () => {
  it("mounts a DSL action with type errors and carries them as warnings", () => {
    const mount = mountActionModules(MISSING_IMAGE, [DSL], shippedPackCatalog());
    expect(mount.ok).toBe(true);
    if (!mount.ok) return;
    expect(mount.modules?.modules.length).toBeGreaterThan(0);
    expect(mount.typeWarnings).toContain("does not type-check");
    expect(mount.typeWarnings).toContain("line 5:29");
  });

  it("mounts a DSL action that type-checks with no warnings", () => {
    const mount = mountActionModules(
      `import { workflow } from "${DSL}";
import { imageInput } from "${DSL}/nodetool.input";
import { resizeImage } from "${DSL}/nodetool.image";
const photo = imageInput({ name: "photo" });
return workflow(resizeImage({ image: photo.output(), width: 256 }));`,
      [DSL],
      shippedPackCatalog()
    );
    expect(mount.ok).toBe(true);
    expect(mount.ok && mount.typeWarnings).toBeUndefined();
  });
});

describe("validate_workflow({ code })", () => {
  const validate = WORKFLOW_CAPABILITIES.find(
    (entry) => entry.spec.name === "validate_workflow"
  );
  const run = createCapabilityRun({
    context: {} as unknown as ProcessingContext,
    gate: UNGATED,
    nodeRegistry: new NodeRegistry()
  });

  it("reports type errors as type_error warnings with line and column", async () => {
    // Whether the program then evaluates to a graph depends on the evaluator
    // `validate_workflow` routes it to; the type warnings come first either way.
    const report = (await validate?.impl(run, { code: MISSING_IMAGE })) as {
      issues?: { code: string; line: number; column: number; message: string }[];
    };
    const typeIssues = (report.issues ?? []).filter(
      (issue) => issue.code === "type_error"
    );
    expect(typeIssues).toHaveLength(1);
    expect(typeIssues[0]).toMatchObject({
      severity: "warning",
      line: 5,
      column: 29
    });
    expect(typeIssues[0].message).toContain("Property 'image' is missing");
  });
});
