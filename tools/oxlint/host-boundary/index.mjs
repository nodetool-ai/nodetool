import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { defineRule, eslintCompatPlugin } from "@oxlint/plugins";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const BLOCKED_MODULES = new Set([
  "node:fs",
  "node:fs/promises",
  "node:child_process",
  "fs"
]);
const baseline = JSON.parse(
  readFileSync(new URL("./migration-baseline.json", import.meta.url), "utf8")
);

export function ambientSiteKey(kind, target, statement) {
  return `${kind}:${target}:${createHash("sha256").update(statement).digest("hex")}`;
}

export function isBlockedHostModule(specifier) {
  return BLOCKED_MODULES.has(specifier);
}

export function isNodePackageSource(relPath) {
  const parts = relPath.split("/");
  return (
    parts[0] === "packages" &&
    (parts[1]?.endsWith("-nodes") || parts[1] === "nodes-core") &&
    parts[2] === "src" &&
    !parts.includes("__tests__") &&
    !/\.test\.[cm]?[jt]sx?$/.test(relPath)
  );
}

function literalString(node) {
  if (!node) return undefined;
  if (node.type === "Literal" && typeof node.value === "string") {
    return node.value;
  }
  if (node.type === "TemplateLiteral" && node.expressions.length === 0) {
    return node.quasis[0]?.value.cooked;
  }
  if (node.type === "BinaryExpression" && node.operator === "+") {
    const left = literalString(node.left);
    const right = literalString(node.right);
    return left !== undefined && right !== undefined ? left + right : undefined;
  }
  return undefined;
}

function isProcessEnvMember(node) {
  if (node.object?.type !== "Identifier" || node.object.name !== "process") {
    return false;
  }
  if (!node.computed && node.property?.type === "Identifier") {
    return node.property.name === "env";
  }
  if (node.computed && node.property?.type === "Literal") {
    return node.property.value === "env";
  }
  return false;
}

function isGlobalFetchCallee(callee) {
  if (!callee) return false;
  if (callee.type === "Identifier" && callee.name === "fetch") {
    return true;
  }
  if (
    callee.type === "MemberExpression" &&
    !callee.computed &&
    callee.object?.type === "Identifier" &&
    (callee.object.name === "globalThis" ||
      callee.object.name === "window" ||
      callee.object.name === "self") &&
    callee.property?.type === "Identifier" &&
    callee.property.name === "fetch"
  ) {
    return true;
  }
  return false;
}

const noAmbientHost = defineRule({
  meta: {
    type: "problem",
    schema: [],
    messages: {
      ambientModule:
        "Node package imports ambient host module '{{target}}'. Use context.host instead.",
      ambientEnv:
        "Node package reads process.env directly. Use context.host.secrets or context.host.db.settings instead.",
      ambientFetch:
        "Node package calls global fetch directly. Use context.host instead.",
      stale:
        "Remove the unused migration baseline for '{{target}}' from tools/oxlint/host-boundary/migration-baseline.json."
    }
  },
  createOnce(context) {
    let file = "";
    let active = false;
    let allowed = new Map();
    let seen = new Map();

    const record = (node, kind, target, messageId) => {
      if (!active) return;
      const statement = context.sourceCode.getText(node);
      const key = ambientSiteKey(kind, target, statement);
      const count = (seen.get(key) ?? 0) + 1;
      seen.set(key, count);
      if (count > (allowed.get(key)?.count ?? 0)) {
        context.report({ node, messageId, data: { target } });
      }
    };

    const inspectModule = (node, source, kind) => {
      if (!active || !source) return;
      const specifier = literalString(source);
      if (!specifier || !isBlockedHostModule(specifier)) return;
      record(node, kind, specifier, "ambientModule");
    };

    return {
      Program() {
        file = relative(root, context.filename).split(sep).join("/");
        active = isNodePackageSource(file);
        allowed = new Map(
          (baseline[file] ?? []).map((site) => [
            ambientSiteKey(site.kind, site.target, site.statement),
            site
          ])
        );
        seen = new Map();
      },
      ImportDeclaration(node) {
        if (
          node.importKind !== "type" &&
          !(
            node.specifiers.length > 0 &&
            node.specifiers.every((item) => item.importKind === "type")
          )
        ) {
          inspectModule(node, node.source, "import");
        }
      },
      ExportAllDeclaration(node) {
        if (node.exportKind !== "type") {
          inspectModule(node, node.source, "export");
        }
      },
      ExportNamedDeclaration(node) {
        if (
          node.exportKind !== "type" &&
          !(
            node.specifiers.length > 0 &&
            node.specifiers.every((item) => item.exportKind === "type")
          )
        ) {
          inspectModule(node, node.source, "export");
        }
      },
      ImportExpression(node) {
        inspectModule(node, node.source, "dynamic");
      },
      MemberExpression(node) {
        if (!active) return;
        if (isProcessEnvMember(node)) {
          record(node, "env", "process.env", "ambientEnv");
        }
      },
      CallExpression(node) {
        if (!active) return;
        if (
          node.callee.type === "Identifier" &&
          ["require", "importNodeBuiltin", "importOptionalModule", "importHidden"].includes(
            node.callee.name
          )
        ) {
          inspectModule(node, node.arguments[0], "call");
          return;
        }
        if (isGlobalFetchCallee(node.callee)) {
          record(node, "fetch", "fetch", "ambientFetch");
        }
      },
      "Program:exit"(node) {
        if (!active) return;
        for (const [key, site] of allowed) {
          if ((seen.get(key) ?? 0) < site.count) {
            context.report({
              node,
              messageId: "stale",
              data: { target: site.target }
            });
          }
        }
      }
    };
  }
});

export default eslintCompatPlugin({
  meta: { name: "host-boundary" },
  rules: { "no-ambient-host": noAmbientHost }
});
