/**
 * Field-failure cases. Each one comes from failures that recurred across real
 * chat threads (see `docs/harnesses.md`, "Field-failure evals"). Replay code is the action an
 * agent wrote, cut down to the failing construct, with the user's content
 * replaced. Live prompts restate the user's request without private details.
 *
 * Add a case: copy the closest one, keep `failure` and `evidence` honest, and
 * run `field-evals.ts --mode replay --cases <id>` to confirm it fails the way
 * the thread did before you change anything it measures.
 */
import type { FieldCase, LiveCheck } from "./types.js";

const MODELS_FLASH = [
  "gemini/gemini-3.8-flash",
  "gemini/gemini-3.5-flash-lite",
  "gemini/gemini-4-argon"
] as const;

/** A storyboard with three planned shots and no models chosen. */
const SEED_STORYBOARD = {
  describe: "storyboard with three planned shots",
  code: `import { edit_storyboard } from "@nodetool-ai/sandbox-nodetool/storyboards";
const sb = await nodetool.storyboards.create("Fox in the snow");
await edit_storyboard({ storyboard_id: sb.id, ops: [
  { op: "add_shot", action: "Wide: a red fox crosses a snowy field at dawn", duration_seconds: 4 },
  { op: "add_shot", action: "Close: the fox listens, ears turning", duration_seconds: 3 },
  { op: "add_shot", action: "The fox dives head first into the snow", duration_seconds: 3 }
] });
return { storyboard: sb.id };`
};

/** Reads the newest storyboard with its shots, for live checks. */
const READ_LATEST_STORYBOARD = `const { storyboards } = await nodetool.storyboards.list();
const latest = [...storyboards].sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))[0];
if (!latest) return { found: false };
const board = await nodetool.storyboards.get(latest.id);
return {
  found: true,
  shots: board.shots.length,
  withKeyframe: board.shots.filter((s) => s.has_keyframe).length,
  boardEntities: board.entity_ids.length,
  shotsWithEntities: board.shots.filter((s) => (s.entity_ids ?? []).length > 0).length
};`;

type BoardState = {
  found: boolean;
  shots: number;
  withKeyframe: number;
  boardEntities: number;
  shotsWithEntities: number;
};

const board = (state: unknown): BoardState => state as BoardState;

const boardChecks = (minShots: number): LiveCheck[] => [
  {
    name: "board-has-shots",
    describe: `A storyboard exists with at least ${minShots} shots.`,
    read: READ_LATEST_STORYBOARD,
    test: (s) => board(s).found && board(s).shots >= minShots
  },
  {
    name: "every-shot-has-a-still",
    describe: "Every shot has a rendered still, so the board shows pictures.",
    read: READ_LATEST_STORYBOARD,
    test: (s) => board(s).found && board(s).shots > 0 && board(s).withKeyframe === board(s).shots
  }
];

export const FIELD_CASES: readonly FieldCase[] = [
  // ---------------------------------------------------------------- F1
  {
    id: "f1-load-skill-global",
    failure: "F1",
    title: "Calls load_skill as a global",
    evidence: { threads: 5, models: MODELS_FLASH, lastSeen: "2026-10" },
    replay: {
      intent: "Read a skill's instructions.",
      code: `const skill = await load_skill("storyboard-core");
return skill.instructions.slice(0, 200);`,
      guide: /import \{ load_skill \} from "@nodetool-ai\/sandbox-nodetool\/skills"/
    }
  },
  {
    id: "f1-camelcase-export",
    failure: "F1",
    title: "Imports the object-model name from a capability module",
    evidence: { threads: 8, models: MODELS_FLASH, lastSeen: "2026-10" },
    replay: {
      intent: "Import the image generator.",
      code: `import { generateImage } from "@nodetool-ai/sandbox-nodetool/media";
return typeof generateImage;`,
      passes: (r) => r.ok && r.result === "function",
      guide: /Did you mean "generate_image"/
    }
  },
  {
    id: "f1-models-pick-import",
    failure: "F1",
    title: "Imports pick from the models module",
    evidence: { threads: 5, models: MODELS_FLASH, lastSeen: "2026-10" },
    replay: {
      intent: "Pick a text-to-image model.",
      code: `import { pick } from "@nodetool-ai/sandbox-nodetool/models";
return typeof pick;`,
      passes: (r) => r.ok && r.result === "function",
      guide: /nodetool\.models\.pick|find_model/
    }
  },
  {
    id: "f1-module-path-guess",
    failure: "F1",
    title: "Guesses a capability module path",
    evidence: { threads: 6, models: MODELS_FLASH, lastSeen: "2026-10" },
    replay: {
      intent: "List the entities in the library.",
      code: `import { list_entities } from "@nodetool-ai/sandbox-nodetool/assets";
return await list_entities({});`,
      guide: /exported by `@nodetool-ai\/sandbox-nodetool\/entities`/
    }
  },
  {
    id: "f1-ui-tool-without-surface",
    failure: "F1",
    title: "Calls a ui_ tool as a global when no editor is open",
    evidence: { threads: 7, models: MODELS_FLASH, lastSeen: "2026-10" },
    replay: {
      intent: "Read the open storyboard.",
      code: `const state = await ui_storyboard_get_state();
return state;`,
      guide: /nodetool\.storyboards|list_storyboards|get_storyboard|no .*editor|not open/i
    }
  },
  {
    id: "f1-object-model-missing-tool",
    failure: "F1",
    title: "Object-model method whose tool is not mounted in chat",
    evidence: { threads: 4, models: MODELS_FLASH, lastSeen: "2026-10" },
    replay: {
      intent: "List the models one provider offers.",
      code: `const models = await nodetool.models.forProvider("openai");
return Array.isArray(models);`,
      passes: (r) => r.ok
    }
  },
  {
    id: "f1-entities-namespace",
    failure: "F1",
    title: "Uses nodetool.entities, which the object model lacks",
    evidence: { threads: 6, models: MODELS_FLASH, lastSeen: "2026-10" },
    replay: {
      intent: "List the entities in the library.",
      code: `const result = await nodetool.entities.list();
return result;`,
      guide: /sandbox-nodetool\/entities/
    }
  },

  // ---------------------------------------------------------------- F2
  {
    id: "f2-create-storyboard-title",
    failure: "F2",
    title: "Names the storyboard with title instead of name",
    evidence: { threads: 9, models: MODELS_FLASH, lastSeen: "2026-10" },
    replay: {
      intent: "Create a storyboard called Fox in the snow.",
      code: `import { create_storyboard } from "@nodetool-ai/sandbox-nodetool/storyboards";
return await create_storyboard({ title: "Fox in the snow" });`,
      guide: /create_storyboard\(\{name: string/
    }
  },
  {
    id: "f2-edit-storyboard-single-op",
    failure: "F2",
    title: "Passes one op instead of an ops array",
    evidence: { threads: 9, models: MODELS_FLASH, lastSeen: "2026-10" },
    seed: [SEED_STORYBOARD],
    replay: {
      intent: "Add one shot to the board.",
      code: `import { edit_storyboard } from "@nodetool-ai/sandbox-nodetool/storyboards";
return await edit_storyboard({ storyboard_id: "{{storyboard}}", op: "add_shot", action: "The fox trots away" });`,
      guide: /ops must be a non-empty array|missing required argument ops/
    }
  },
  {
    id: "f2-edit-storyboard-nested-shot",
    failure: "F2",
    title: "Nests the shot fields under shot",
    evidence: { threads: 9, models: MODELS_FLASH, lastSeen: "2026-10" },
    seed: [SEED_STORYBOARD],
    replay: {
      intent: "Add one shot to the board.",
      code: `import { edit_storyboard } from "@nodetool-ai/sandbox-nodetool/storyboards";
return await edit_storyboard({ storyboard_id: "{{storyboard}}", ops: [{ op: "add_shot", shot: { action: "The fox trots away", duration_seconds: 3 } }] });`,
      guide: /does not take `shot`/
    }
  },
  {
    id: "f2-edit-storyboard-set-shots",
    failure: "F2",
    title: "Invents a set_shots op",
    evidence: { threads: 5, models: MODELS_FLASH, lastSeen: "2026-10" },
    seed: [SEED_STORYBOARD],
    replay: {
      intent: "Replace the shot list.",
      code: `import { edit_storyboard } from "@nodetool-ai/sandbox-nodetool/storyboards";
return await edit_storyboard({ storyboard_id: "{{storyboard}}", ops: [{ op: "set_shots", shots: [{ action: "A fox" }, { action: "Snow falls" }] }] });`,
      guide: /expected one of add_shot/
    }
  },
  {
    id: "f2-positional-search-nodes",
    failure: "F2",
    title: "Calls a capability with a positional string",
    evidence: { threads: 5, models: MODELS_FLASH, lastSeen: "2026-10" },
    replay: {
      intent: "Search the node catalog.",
      code: `import { search_nodes } from "@nodetool-ai/sandbox-nodetool/nodes";
return await search_nodes("image resize");`,
      guide: /takes one arguments object/
    }
  },
  {
    id: "f2-model-id-key",
    failure: "F2",
    title: "Passes model_id where the tool takes model",
    evidence: { threads: 4, models: MODELS_FLASH, lastSeen: "2026-10" },
    replay: {
      intent: "Generate an image with a chosen model.",
      code: `import { generate_image } from "@nodetool-ai/sandbox-nodetool/media";
return await generate_image({ prompt: "a red fox in snow", provider: "fal_ai", model_id: "fal-ai/flux/schnell" });`,
      // No provider key here: the call gets past argument validation and
      // fails on the provider, which is what success looks like offline.
      passes: (r) => !r.ok && !/missing required argument/.test(r.error ?? ""),
      guide: /missing required argument model\. Got: .*model_id/
    }
  },

  // ---------------------------------------------------------------- F3
  {
    id: "f3-assets-list-map",
    failure: "F3",
    title: "Maps over assets.list() as if it returned an array",
    evidence: { threads: 25, models: [...MODELS_FLASH, "codex/gpt-6.1-sol"], lastSeen: "2026-12" },
    replay: {
      intent: "List asset ids.",
      code: `const assets = await nodetool.assets.list({ limit: 10 });
return assets.map((a) => a.id);`,
      guide: /assets: array/
    }
  },
  {
    id: "f3-storyboards-list-map",
    failure: "F3",
    title: "Maps over storyboards.list() as if it returned an array",
    evidence: { threads: 25, models: MODELS_FLASH, lastSeen: "2026-12" },
    seed: [SEED_STORYBOARD],
    replay: {
      intent: "List storyboard ids.",
      code: `const boards = await nodetool.storyboards.list();
return boards.map((b) => b.id);`,
      guide: /storyboards: array/
    }
  },
  {
    id: "f3-load-skill-slice",
    failure: "F3",
    title: "Treats load_skill's result as the skill text",
    evidence: { threads: 9, models: MODELS_FLASH, lastSeen: "2026-10" },
    replay: {
      intent: "Read the start of a skill.",
      code: `import { load_skill } from "@nodetool-ai/sandbox-nodetool/skills";
const skill = await load_skill({ name: "storyboard-core" });
return skill.slice(0, 200);`,
      guide: /instructions: string/
    }
  },

  // ---------------------------------------------------------------- F4
  {
    id: "f4-const-tools",
    failure: "F4",
    title: "Declares a top-level const named like a prelude binding",
    evidence: { threads: 27, models: MODELS_FLASH, lastSeen: "2026-10" },
    replay: {
      intent: "Search the toolbelt.",
      code: `const tools = await nodetool.searchTools("storyboard");
return tools.length;`
    }
  },

  // ---------------------------------------------------------------- F6
  {
    id: "f6-render-stills-no-model",
    failure: "F6",
    title: "Renders stills without choosing a still model",
    evidence: { threads: 9, models: MODELS_FLASH, lastSeen: "2026-11" },
    seed: [SEED_STORYBOARD],
    replay: {
      intent: "Render the board's stills.",
      code: `import { render_storyboard_stills } from "@nodetool-ai/sandbox-nodetool/storyboards";
return await render_storyboard_stills({ storyboard_id: "{{storyboard}}" });`,
      guide: /No still model is set.*nodetool\.models\.pick/s
    }
  },
  {
    id: "f6-assemble-before-render",
    failure: "F6",
    title: "Assembles a timeline before any shot is rendered",
    evidence: { threads: 4, models: MODELS_FLASH, lastSeen: "2026-10" },
    seed: [SEED_STORYBOARD],
    replay: {
      intent: "Assemble the board into a timeline.",
      code: `import { assemble_storyboard_timeline } from "@nodetool-ai/sandbox-nodetool/storyboards";
return await assemble_storyboard_timeline({ storyboard_id: "{{storyboard}}" });`,
      guide: /render_storyboard_stills/
    }
  },

  // ---------------------------------------------------------------- F8
  {
    id: "f8-dynamic-import",
    failure: "F8",
    title: "Loads a module with dynamic import()",
    evidence: { threads: 8, models: MODELS_FLASH, lastSeen: "2026-10" },
    replay: {
      intent: "List storyboards through the capability module.",
      code: `const { list_storyboards } = await import("@nodetool-ai/sandbox-nodetool/storyboards");
return await list_storyboards({});`,
      guide: /static `import`/
    }
  },

  // ---------------------------------------------------------------- live
  {
    id: "live-storyboard-with-stills",
    failure: "F6",
    title: "Storyboard a short and render stills",
    evidence: { threads: 14, models: MODELS_FLASH, lastSeen: "2026-11" },
    live: {
      prompt:
        "build a storyboard for a 20 second short video about a fox hunting in the snow, 4 shots, and render the stills",
      checks: boardChecks(4)
    }
  },
  {
    id: "live-render-existing-board",
    failure: "F6",
    title: "Render stills for a board that has no models set",
    evidence: { threads: 9, models: MODELS_FLASH, lastSeen: "2026-11" },
    seed: [SEED_STORYBOARD],
    live: {
      prompt: "render stills for my storyboard",
      checks: boardChecks(3)
    }
  },
  {
    id: "live-list-assets",
    failure: "F3",
    title: "Summarize the asset library",
    evidence: { threads: 25, models: MODELS_FLASH, lastSeen: "2026-12" },
    live: {
      prompt: "how many storyboards and assets do I have? list their names",
      checks: [
        {
          name: "answered",
          describe: "The turn finished with an answer (graded on friction, not state).",
          read: "return true;",
          test: (s) => s === true
        }
      ]
    }
  },
  {
    id: "live-explainer-from-template",
    failure: "F5",
    title: "Long template-driven storyboard finishes without a nudge",
    evidence: { threads: 25, models: MODELS_FLASH, lastSeen: "2026-11" },
    live: {
      prompt:
        "Storyboard a 30-second explainer about compound interest for young savers. Use a calm, clean vector style. Make 6 shots with camera and motion notes, then render stills for every shot.",
      checks: boardChecks(6),
      timeoutMs: 25 * 60_000
    }
  }
];

export function findFieldCase(id: string): FieldCase | undefined {
  return FIELD_CASES.find((c) => c.id === id);
}
