/**
 * Error diagnostics for CodeAct actions.
 *
 * An action runs as `${prelude}\n${action code}` inside one guest module named
 * `user-code`, so QuickJS stack positions count the prelude's thousand-odd
 * lines first. The observation an agent sees therefore pointed far past its own
 * program (`at user-code:1245:26` for a sixty-line action) and syntax errors
 * arrived with no excerpt to look at — two failures a model cannot fix from
 * that alone.
 *
 * {@link annotateActionStack} rewinds each `user-code` frame into the action's
 * own coordinates and appends the offending source line, so the frame reads
 * `at action:<line>:<col>` and the excerpt sits under it.
 */

import type { Pattern } from "acorn";
import {
  parseCodeBody,
  type CodeBodyStatement
} from "@nodetool-ai/node-sdk/code-analysis";
import { annotateActionStack, reparseSyntaxError } from "./action-stack.js";
export {
  actionLineOffset,
  annotateActionStack,
  type AnnotatedActionStack
} from "./action-stack.js";
import {
  RESERVED_ACTION_BINDINGS,
  RESERVED_BINDINGS_SENTENCE
} from "./tool-api-core.js";

/**
 * The failure fields of an action observation: the guest error plus its stack
 * rewound into action coordinates. Both CodeAct executors build the same shape,
 * so they share this instead of repeating the wiring.
 */
export function annotateFailure(
  error: string | undefined,
  stack: string | undefined,
  prelude: string,
  code: string
): { readonly error?: string; readonly stack?: string } {
  const collision =
    reservedRedeclaration(error) ?? reservedDeclarationInAction(error, code);
  if (collision !== undefined) return { error: collision };
  const uiTool = missingUiTool(error);
  if (uiTool !== undefined) return { error: uiTool };
  const reparsed = reparseSyntaxError(error, code);
  if (reparsed !== undefined) return reparsed;
  if (!stack) return { error };
  return { error, stack: annotateActionStack(stack, prelude, code).stack };
}

/** Editor surfaces whose `ui_` tools have a server-side `nodetool.*` twin. */
const UI_SURFACE_NAMESPACES: Readonly<Record<string, string>> = {
  storyboard: "storyboards",
  timeline: "timelines",
  sketch: "sketches",
  script: "scripts",
  workflow: "workflows",
  app: "apps",
  game: "games"
};

/**
 * A `ui_` tool called while its editor is closed is not defined in the
 * sandbox, and QuickJS says only "'ui_storyboard_get_state' is not defined".
 * Say why, and name the server-side namespace that reads and edits the saved
 * document without an editor.
 */
function missingUiTool(error: string | undefined): string | undefined {
  if (error === undefined || !error.includes("ReferenceError")) return undefined;
  const match = /['"`]?(ui_([a-z0-9]+)_\w*)['"`]? is not defined/.exec(error);
  const name = match?.[1];
  const surface = match?.[2];
  if (name === undefined || surface === undefined) return undefined;
  const namespace = UI_SURFACE_NAMESPACES[surface];
  return (
    `${error}\n\`${name}\` is an editor tool. It exists only while that ` +
    "editor is open in the app, and none is open in this chat." +
    (namespace === undefined
      ? " Use the server-side tools instead: nodetool.searchTools() lists them."
      : ` Use \`nodetool.${namespace}\` instead, which ` +
        "works on the saved document without an editor.")
  );
}

/**
 * QuickJS names a redeclared binding but not where it came from, so
 * "SyntaxError: lexical redefinition of 'tools'" points a model at a
 * declaration that looks fine — the clashing one is in the prelude it never
 * sees. Say which prelude binding it hit and what to do about it.
 *
 * Only a name the prelude actually reserves is rewritten; a redeclaration
 * inside the action's own code is the model's to find, and the position it
 * already carries is enough.
 */
function reservedRedeclaration(error: string | undefined): string | undefined {
  if (error === undefined || !error.includes("SyntaxError")) return undefined;
  const match =
    /(?:redefinition|redeclaration) of (?:lexical identifier )?['"`]?([A-Za-z_$][\w$]*)/.exec(
      error
    );
  const name = match?.[1];
  if (name === undefined || !RESERVED_ACTION_BINDINGS.includes(name)) {
    return undefined;
  }
  return reservedCollisionMessage(error, name);
}

/**
 * The same collision when QuickJS reports something else. An action with a
 * static `import` that also redeclares a prelude binding does not parse, so
 * the import is never hoisted and QuickJS fails on it first
 * ("SyntaxError: expecting '('" at the import line). The redeclaration is
 * read from the action's own top-level declarations instead.
 */
function reservedDeclarationInAction(
  error: string | undefined,
  code: string
): string | undefined {
  if (error === undefined || !error.includes("SyntaxError")) return undefined;
  const parsed = parseCodeBody(code);
  if ("error" in parsed) return undefined;
  const name = parsed.statements
    .flatMap(topLevelDeclaredNames)
    .find((declared) => RESERVED_ACTION_BINDINGS.includes(declared));
  return name === undefined ? undefined : reservedCollisionMessage(error, name);
}

function topLevelDeclaredNames(statement: CodeBodyStatement): string[] {
  switch (statement.type) {
    case "VariableDeclaration":
      return statement.declarations.flatMap((d) => patternNames(d.id));
    case "FunctionDeclaration":
    case "ClassDeclaration":
      return statement.id ? [statement.id.name] : [];
    case "ImportDeclaration":
      return statement.specifiers.map((s) => s.local.name);
    default:
      return [];
  }
}

function patternNames(pattern: Pattern): string[] {
  switch (pattern.type) {
    case "Identifier":
      return [pattern.name];
    case "ObjectPattern":
      return pattern.properties.flatMap((p) =>
        patternNames(p.type === "RestElement" ? p.argument : p.value)
      );
    case "ArrayPattern":
      return pattern.elements.flatMap((e) => (e ? patternNames(e) : []));
    case "RestElement":
      return patternNames(pattern.argument);
    case "AssignmentPattern":
      return patternNames(pattern.left);
    default:
      return [];
  }
}

function reservedCollisionMessage(error: string, name: string): string {
  return (
    `${error.trim()} — \`${name}\` is a binding the action prelude declares ` +
    `before your code runs, not one of yours. Rename your variable (e.g. ` +
    `\`my${name.charAt(0).toUpperCase()}${name.slice(1)}\`). ` +
    RESERVED_BINDINGS_SENTENCE
  );
}
