/**
 * The user's saved tool rules: which tools run without asking.
 *
 * A rule is either "always allow" or "ask". Ask is the default, so only the
 * always-allow keys are stored, through the store port: on the server by the
 * `settings` module of `@nodetool-ai/document-services` (service-modules.md
 * S7). A chat turn loads them into the gate's `alwaysAllow` set, the approval
 * card's "Always allow" adds one, and the Settings page lists and edits them.
 *
 * Design: packages/agents/docs/permission-gate.md § "Saved tool rules".
 */

import {
  EXECUTE_CODE_TOOL_NAME,
  capabilityModuleOf,
  listCapabilitySpecs
} from "@nodetool-ai/agents";
import type {
  ToolPermissionGroup,
  ToolPermissionRule
} from "@nodetool-ai/protocol/api-schemas/settings.js";
import {
  MCP_GENERATION_RULE_PREFIX,
  type ProcessingContextModelInterfaces
} from "@nodetool-ai/runtime";
import { serverModelInterfaces } from "./session/model-interfaces.js";

export { TOOL_RULES_SETTING_KEY } from "@nodetool-ai/document-services/settings-module";

/** The store methods of the saved tool rules. */
export type ToolRuleStore = Pick<
  ProcessingContextModelInterfaces,
  "listToolRules" | "setToolRule"
>;

function missingToolRules(): Error {
  return new Error("This store keeps no tool rules");
}

/**
 * The rule keys the user set to "Always allow". `store` is where they are
 * read, by default the server's tables.
 */
export async function loadAlwaysAllowedTools(
  userId: string,
  store: ToolRuleStore = serverModelInterfaces()
): Promise<Set<string>> {
  if (!store.listToolRules) throw missingToolRules();
  return new Set(await store.listToolRules({ userId }));
}

/**
 * The rule write running for each user. The rules are one JSON array, so
 * two writes that overlap (an Always allow in two chats at once) would each
 * read the old array and the second would drop the first one's key. Writes
 * for a user run one after another; this covers one server process.
 */
const pendingRuleWrites = new Map<string, Promise<unknown>>();

/**
 * Set one tool's rule and return the full always-allow set after the write.
 * Writing "ask" for a key that has no rule is a no-op. `store` is where the
 * rule is written, by default the server's tables.
 */
export async function setToolRule(
  userId: string,
  ruleKey: string,
  rule: ToolPermissionRule,
  store: ToolRuleStore = serverModelInterfaces()
): Promise<Set<string>> {
  const write = store.setToolRule;
  if (!write) throw missingToolRules();
  const previous = pendingRuleWrites.get(userId) ?? Promise.resolve();
  const next = previous
    .catch(() => undefined)
    .then(async () => new Set(await write({ userId, name: ruleKey, rule })));
  pendingRuleWrites.set(userId, next);
  try {
    return await next;
  } finally {
    if (pendingRuleWrites.get(userId) === next) {
      pendingRuleWrites.delete(userId);
    }
  }
}

/** Group titles for the capability modules a user is likely to scan for. */
const GROUP_LABELS: Readonly<Record<string, string>> = {
  code: "Code",
  "js-scripts": "Scripts",
  workflows: "Workflows",
  nodes: "Nodes",
  jobs: "Runs & jobs",
  runs: "Runs & jobs",
  media: "Media generation",
  generations: "Media generation",
  assets: "Assets & files",
  files: "Assets & files",
  documents: "Documents",
  email: "Email",
  google: "Google Workspace",
  web: "Web",
  browser: "Browser",
  apify: "Web",
  serpapi: "Web",
  apps: "Apps",
  timelines: "Timelines",
  fonts: "Timelines",
  "hf-downloads": "Models",
  "example-timelines": "Timelines",
  "video-production": "Video production",
  storyboards: "Storyboards",
  scripts: "Storyboards",
  entities: "Storyboards",
  compositions: "Timelines",
  sketches: "Sketches",
  model3d: "3D",
  game: "Games",
  collections: "Collections",
  memory: "Memory",
  shared: "Memory",
  projects: "Projects",
  trash: "Projects",
  threads: "Chats",
  agents: "Agents",
  flow: "Agents",
  workers: "Workers",
  packs: "Packs & skills",
  skills: "Packs & skills",
  settings: "Settings",
  presets: "Presets",
  models: "Models",
  costs: "Models",
  errors: "Runs & jobs",
  analysis: "Analysis",
  ui: "Editor"
};

/** The groups always listed first, in this order; the rest sort by title. */
const LEADING_GROUPS = ["Code", "Workflows", "Media generation", "Web"];

function groupTitle(moduleName: string | undefined): string {
  if (!moduleName) {
    return "Other";
  }
  return (
    GROUP_LABELS[moduleName] ??
    moduleName.charAt(0).toUpperCase() + moduleName.slice(1).replace(/-/g, " ")
  );
}

function groupId(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function firstSentence(description: string): string {
  const trimmed = description.trim();
  const end = trimmed.search(/(?<=[.!?])\s/);
  return end > 0 ? trimmed.slice(0, end) : trimmed;
}

interface CatalogTool {
  name: string;
  description: string;
  category: "write" | "execute" | "external";
  group: string;
}

/**
 * Every tool that can ask, grouped for the Settings page. Read-class tools
 * never ask and tools that always ask ignore rules, so a rule for either
 * would change nothing and they are left out. A rule for a tool whose
 * prompts name a target (`invoke_node:<type>`) covers every target; see
 * `isPreapproved`.
 * Saved keys no catalog entry owns (an Apify actor, an external MCP tool)
 * are listed under "Other" so the user can still take them back.
 */
export function toolPermissionCatalog(
  alwaysAllow: ReadonlySet<string>
): ToolPermissionGroup[] {
  const tools: CatalogTool[] = [
    {
      name: EXECUTE_CODE_TOOL_NAME,
      description:
        "Run a code action that changes things, spends money or deletes data.",
      category: "execute",
      group: "Code"
    },
    {
      name: "run_node",
      description: "Run one workflow node with the inputs the agent picks.",
      category: "execute",
      group: "Nodes"
    }
  ];
  const seen = new Set(tools.map((tool) => tool.name));
  for (const spec of listCapabilitySpecs()) {
    // A tool that always asks ignores a saved rule, so a switch for it would
    // do nothing. One that asks only for some targets (`set_setting` on a
    // host path) stays: the rule covers its other calls.
    if (spec.category === "read" || spec.alwaysAsk === true || seen.has(spec.name)) {
      continue;
    }
    seen.add(spec.name);
    tools.push({
      name: spec.name,
      description: firstSentence(spec.description),
      category: spec.category,
      group: groupTitle(capabilityModuleOf(spec.name))
    });
  }
  for (const key of alwaysAllow) {
    if (!seen.has(key)) {
      seen.add(key);
      if (key.startsWith(MCP_GENERATION_RULE_PREFIX)) {
        const serverId = key.slice(MCP_GENERATION_RULE_PREFIX.length);
        tools.push({
          name: key,
          description: `Allow account-billed MCP generation on "${serverId}" without asking in chat.`,
          category: "external",
          group: "Media generation"
        });
      } else {
        tools.push({
          name: key,
          description: "",
          category: "external",
          group: "Other"
        });
      }
    }
  }

  const byGroup = new Map<string, CatalogTool[]>();
  for (const tool of tools) {
    const list = byGroup.get(tool.group) ?? [];
    list.push(tool);
    byGroup.set(tool.group, list);
  }
  const rank = (title: string): number => {
    const index = LEADING_GROUPS.indexOf(title);
    if (index >= 0) return index;
    return title === "Other" ? Number.MAX_SAFE_INTEGER : LEADING_GROUPS.length;
  };
  return [...byGroup.entries()]
    .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
    .map(([title, list]) => ({
      id: groupId(title),
      title,
      tools: list
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((tool) => ({
          name: tool.name,
          description: tool.description,
          category: tool.category,
          rule: alwaysAllow.has(tool.name) ? "always_allow" : "ask"
        }))
    }));
}
