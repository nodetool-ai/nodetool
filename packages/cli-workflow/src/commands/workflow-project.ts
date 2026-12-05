/**
 * `nodetool workflows init <name>`: scaffold a local TypeScript workflow
 * project. A coding agent (Claude Code, Codex, Antigravity) or a person edits
 * the workflow file, checks it with `tsc`, runs it with `nodetool run`, and
 * saves it to the library with `nodetool dsl push`.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import type { Command } from "commander";
import { z } from "zod";
import { printCommandError } from "@nodetool-ai/pack-manager/command-errors";
import { asJson } from "@nodetool-ai/cli-common/commands/output";

/** The TypeScript version the scaffold installs. */
export const SCAFFOLD_TYPESCRIPT_VERSION = "^5.9.0";

/** The compiler options every scaffold and the shipped DSL recipes use. */
export const WORKFLOW_PROJECT_TSCONFIG = {
  compilerOptions: {
    target: "ES2022",
    module: "NodeNext",
    moduleResolution: "NodeNext",
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    types: ["node"]
  },
  include: ["*.ts", "src/**/*.ts"]
} as const;

export interface WorkflowProjectOptions {
  /** The workflow's display name, as `dsl push` saves it. */
  name: string;
  /** The `@nodetool-ai/dsl` version range the project depends on. */
  dslVersion: string;
}

export interface WorkflowProjectFiles {
  /** The workflow file's name, relative to the project directory. */
  workflowFile: string;
  /** Every file to write, keyed by its path relative to the project directory. */
  files: Record<string, string>;
}

/** "Caption images!" → "caption-images". */
export function workflowSlug(name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    // Runs are collapsed to one "-" above, so trim at most one at each end.
    .replace(/^-|-$/g, "");
  return slug || "workflow";
}

/**
 * Names the scaffold's export cannot take: reserved words, and the bindings
 * the workflow file imports.
 */
const UNAVAILABLE_EXPORT_NAMES = new Set([
  "arguments", "await", "break", "case", "catch", "class", "const", "continue",
  "debugger", "default", "delete", "do", "else", "enum", "eval", "export",
  "extends", "false", "finally", "for", "function", "if", "implements",
  "import", "in", "instanceof", "interface", "let", "new", "null", "package",
  "private", "protected", "public", "return", "static", "super", "switch",
  "this", "throw", "true", "try", "typeof", "var", "void", "while", "with",
  "yield",
  // Imported by the workflow file.
  "workflow", "t", "template", "text"
]);

/** "caption-images" → "captionImages", a valid identifier. */
export function exportName(slug: string): string {
  const camel = slug.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase());
  if (/^[0-9]/.test(camel)) return `workflow${camel}`;
  return UNAVAILABLE_EXPORT_NAMES.has(camel) ? `${camel}Workflow` : camel;
}

function workflowSource(name: string, identifier: string, file: string): string {
  // A "*/" in the name would end the comment early.
  const title = name.replace(/\*\//g, "*\\/");
  return `import { workflow, t, template, text } from "@nodetool-ai/dsl";

/**
 * ${title}
 *
 *   npx tsc --noEmit               type-check the graph
 *   npx nodetool run ${file}${" ".repeat(Math.max(1, 14 - file.length))}run it locally
 *   npm run push                   save it as a workflow in NodeTool
 *
 * Inputs are typed parameters (t.*), outputs are the keys of the returned
 * object. Node factories come from the generated namespaces (text, image,
 * agents, ...). Recipes for streaming, map, choose, Code nodes and model
 * refs: node_modules/@nodetool-ai/dsl/recipes/.
 */
export const ${identifier} = workflow(
  { topic: t.string().optional("rivers") },
  ({ topic }) => {
    const heading = template\`Notes on \${topic}\`;
    return {
      heading,
      shout: text.template({ string: "{{ heading }}!", heading })
    };
  }
);
`;
}

function agentsGuide(name: string, file: string): string {
  return `# ${name}

A NodeTool workflow written as TypeScript with \`@nodetool-ai/dsl\`. The
graph in \`${file}\` is the same graph the NodeTool editor opens.

## Loop

1. Edit \`${file}\`. One file exports one workflow.
2. \`npx tsc --noEmit\` — fix every error before running. A wrong input name,
   a wrong value type or a wrong output slot is a compile error here.
3. \`npx nodetool validate ${file}\` — checks the graph against the installed
   nodes: unknown node types, missing models, dangling edges.
4. \`npx nodetool run ${file}\` — runs it locally and prints the outputs.
   \`--json\` prints them as JSON.
5. \`npm run push\` (\`nodetool dsl push ${file}\`) — saves it to the NodeTool
   library under the name in \`package.json\` (\`nodetool.workflows\`).
   Pushing again updates the workflow with the same name.

The \`nodetool\` commands need the workflow feature:
\`npx nodetool packs add cli-workflow --yes\`.

## Writing the graph

- \`workflow({ param: t.string() }, (inputs) => ({ out: ... }))\` declares the
  inputs and outputs. Keys of the returned object become Output nodes.
- Node factories live in generated namespaces: \`text.template(...)\`,
  \`image.resize(...)\`, \`agents.summarizer(...)\`. Pass a node, a handle
  (\`node.outputs.slot\`) or a literal to any input.
- Inputs are symbolic. Do not use JavaScript \`if\`, \`for\` or string
  interpolation on them. Use \`choose\`, \`map\` and the \`template\` tag.
- Find node types with \`npx nodetool node list\` or the NodeTool MCP
  \`search_nodes\` tool. A factory is the node type's last segment in
  camelCase, under the namespace's last segment.

## Recipes

Tested examples for the constructs that are easy to get wrong ship with the
package in \`node_modules/@nodetool-ai/dsl/recipes/\`:

| Construct | Recipe |
|---|---|
| Streaming outputs and collecting a stream | \`streaming.ts\` |
| Map over a list | \`map.ts\` |
| Branch at run time | \`choose.ts\` |
| Code node and Template node dynamic handles | \`dynamic-handles.ts\` |
| Model refs on AI nodes | \`model-refs.ts\` |
`;
}

/** The files of a new workflow project. Pure: writes nothing. */
export function workflowProjectFiles(options: WorkflowProjectOptions): WorkflowProjectFiles {
  const slug = workflowSlug(options.name);
  const file = `${slug}.ts`;
  const pkg = {
    name: slug,
    private: true,
    type: "module",
    scripts: {
      check: "tsc --noEmit",
      validate: `nodetool validate ${file}`,
      start: `nodetool run ${file}`,
      // The name stays out of the command line: a shell would expand "$"
      // and backticks in it. `dsl push` reads it from `nodetool.workflows`.
      push: `nodetool dsl push ${file}`
    },
    nodetool: {
      workflows: { [file]: options.name }
    },
    dependencies: {
      "@nodetool-ai/dsl": options.dslVersion
    },
    devDependencies: {
      "@types/node": "^22.0.0",
      typescript: SCAFFOLD_TYPESCRIPT_VERSION
    }
  };
  return {
    workflowFile: file,
    files: {
      "package.json": `${JSON.stringify(pkg, null, 2)}\n`,
      "tsconfig.json": `${JSON.stringify(WORKFLOW_PROJECT_TSCONFIG, null, 2)}\n`,
      [file]: workflowSource(options.name, exportName(slug), file),
      "AGENTS.md": agentsGuide(options.name, file),
      "CLAUDE.md": "@AGENTS.md\n",
      ".gitignore": "node_modules/\nnodetool-output/\n"
    }
  };
}

const versionManifest = z.object({ name: z.string(), version: z.string() });

/**
 * The `@nodetool-ai/dsl` version this CLI was built with, as a caret range.
 * Falls back to `fallback` (the CLI's own version) when the package cannot be
 * located.
 */
export function installedDslRange(fallback: string): string {
  try {
    const entry = createRequire(import.meta.url).resolve("@nodetool-ai/dsl");
    let directory = dirname(entry);
    while (directory !== dirname(directory)) {
      const manifestPath = join(directory, "package.json");
      if (existsSync(manifestPath)) {
        const manifest = versionManifest.safeParse(JSON.parse(readFileSync(manifestPath, "utf8")));
        if (manifest.success && manifest.data.name === "@nodetool-ai/dsl") {
          return `^${manifest.data.version}`;
        }
      }
      directory = dirname(directory);
    }
  } catch {
    // Not resolvable from this install: use the CLI's version, which ships in lockstep.
  }
  return `^${fallback}`;
}

export interface WriteWorkflowProjectResult {
  directory: string;
  workflowFile: string;
  files: string[];
}

/**
 * Write a new project to `directory`. Refuses a directory that exists and is
 * not empty unless `force` is set, and never overwrites a file `force` did not
 * allow.
 */
export function writeWorkflowProject(
  directory: string,
  options: WorkflowProjectOptions,
  force = false
): WriteWorkflowProjectResult {
  const target = resolve(directory);
  if (existsSync(target) && readdirSync(target).length > 0 && !force) {
    throw new Error(`${target} is not empty. Pass --force to write into it.`);
  }
  mkdirSync(target, { recursive: true });
  const project = workflowProjectFiles(options);
  for (const [path, content] of Object.entries(project.files)) {
    writeFileSync(join(target, path), content);
  }
  return {
    directory: target,
    workflowFile: join(target, project.workflowFile),
    files: Object.keys(project.files)
  };
}

export function registerInitCommand(workflows: Command, cliVersion: string): void {
  workflows
    .command("init <name>")
    .description(
      "Scaffold a TypeScript workflow project: a workflow file, tsconfig, " +
        "package.json with @nodetool-ai/dsl, and an AGENTS.md for coding agents"
    )
    .option("--dir <path>", "Directory to create (default: ./<name as a slug>)")
    .option("--force", "Write into a directory that is not empty")
    .option("--json", "Print the result as JSON")
    .action((name: string, opts: { dir?: string; force?: boolean; json?: boolean }) => {
      try {
        const result = writeWorkflowProject(
          opts.dir ?? workflowSlug(name),
          { name, dslVersion: installedDslRange(cliVersion) },
          opts.force === true
        );
        if (opts.json) {
          asJson(result);
          return;
        }
        process.stdout.write(
          `Created ${result.directory}\n\n` +
            `  cd ${result.directory}\n` +
            "  npm install\n" +
            "  npx tsc --noEmit\n" +
            `  npx nodetool run ${result.files.find((f) => f.endsWith(".ts"))}\n` +
            "  npm run push\n"
        );
      } catch (e) {
        process.exit(printCommandError(e, opts.json));
      }
    });
}
