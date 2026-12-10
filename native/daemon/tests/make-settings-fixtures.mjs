// The golden cases of settings.v1 in the daemon (daemon.md 7.3). The expected
// values come from settings-module.ts of document-services, run as the QuickJS
// guest ran it: through serveModule of service-module, in the module named
// `documents`, with the guest's host (no cloud profile, no environment and no
// stored secret names, so a secret lists null, D6). Never from the daemon.
//   node make-settings-fixtures.mjs --write
//     Runs each case and writes fixtures/native-store/settings.json.
//   node make-settings-fixtures.mjs --check
//     Fails when that file differs from what document-services answers now.
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const here = dirname(fileURLToPath(import.meta.url));
export const FILE = join(here, "fixtures", "native-store", "settings.json");
const MANIFEST = join(here, "..", "..", "graph-runner", "guest", "modules", "documents", "manifest.json");
// The time of every stored row, so a case can tell a row the call wrote from one it left.
const STORED_AT = "2026-01-01T00:00:00.000Z";
const RULES = "tool_permissions.always_allow";

/** A stored row with an id that depends only on its owner and key. */
const row = (userId, key, value, description = "") => ({
  id: createHash("sha256").update(`${userId}\0${key}`).digest("hex").slice(0, 32),
  user_id: userId,
  key,
  value,
  description,
  created_at: STORED_AT,
  updated_at: STORED_AT
});
const step = (method, input, extra = {}) => ({ method, userId: "1", input: typeof input === "string" ? input : JSON.stringify(input), ...extra });
const rules = (keys, description = "Tools that run in chat without asking") => row("1", RULES, JSON.stringify(keys), description);

const long = (units) => "x".repeat(units);
// 😀 is two UTF-16 units: 128 of them are 256 units.
const emoji = (count) => "\u{1F600}".repeat(count);

// Each case loads `stored` into nodetool_settings and runs its steps in order.
// A step with `env` runs with those variables set, and records the keys that
// refusedHostSettingKeys refuses there as `hostKeys`.
export const CASES = [
  { name: "list-empty", stored: [], steps: [step("settings.list", {})] },
  {
    name: "list-stored",
    stored: [
      row("1", "FONT_PATH", "/fonts"),
      row("1", "AUTOSAVE_ENABLED", "false"),
      row("1", "MODEL_FOLDERS", ""),
      row("1", "OPENAI_API_KEY", "sk-stored-as-a-setting"),
      row("1", "theme", "dark"),
      rules(["run_workflow"]),
      row("2", "FONT_PATH", "/theirs")
    ],
    steps: [step("settings.list", { ignored: true })]
  },
  {
    name: "list-input",
    stored: [],
    steps: [step("settings.list", []), step("settings.list", "null"), step("settings.list", "\"text\""), step("settings.toolRules", [])]
  },
  {
    name: "update-new-and-stored",
    stored: [row("1", "FONT_PATH", "/old", "Fonts"), { ...row("1", "BLENDER_PATH", "/b"), description: null }, row("2", "FONT_PATH", "/theirs")],
    steps: [
      step("settings.update", { settings: { FONT_PATH: "/new", BLENDER_PATH: "/blender", theme: "dark", "10": "ten", "2": "two" } }),
      step("settings.list", {})
    ]
  },
  {
    name: "update-values",
    stored: [],
    steps: [
      step(
        "settings.update",
        '{"settings":{"S":"text","EMPTY":"","INT":42,"NEG":-7,"ZERO":-0,"REAL":1.50,"BIG":1e21,"LARGE":123456789012,"SMALL":0.000001,' +
          '"TINY":1e-7,"T":true,"F":false,"N":null,"ARRAY":[1,"a",null,[2,[3]],{"x":1},true],"EMPTY_ARRAY":[],"OBJECT":{"a":1},' +
          '"UNICODE":"caf\\u00e9 \\ud83d\\ude00"}}'
      )
    ]
  },
  {
    name: "update-extra-fields",
    stored: [],
    steps: [step("settings.update", { settings: { FONT_PATH: "/f" }, secrets: { OPENAI_API_KEY: "sk" } }), step("settings.update", { settings: {} })]
  },
  {
    name: "update-invalid",
    stored: [row("1", "FONT_PATH", "/kept")],
    steps: [
      step("settings.update", {}),
      step("settings.update", { settings: [] }),
      step("settings.update", { settings: null }),
      step("settings.update", { settings: "FONT_PATH=/x" }),
      step("settings.update", []),
      step("settings.update", "null")
    ]
  },
  {
    name: "update-host-keys",
    stored: [row("1", "FONT_PATH", "/kept")],
    steps: [
      step(
        "settings.update",
        { settings: { theme: "dark", BLENDER_PATH: "/b", FONT_PATH: "/f", CLAUDE_CLI_PATH: "/c" } },
        { env: { NODETOOL_NODE_PROFILE: "cloud" } }
      )
    ]
  },
  {
    name: "not-json",
    stored: [],
    steps: [step("settings.update", "{\"settings\":")],
    nativeDiffers: "the daemon answers a payload that is not JSON as an invalid input, where the guest answers `Internal` with the SyntaxError of its engine",
    native: [{ error: { code: "Invalid", message: "The input of documents.settings.update is invalid" } }]
  },
  {
    name: "get-keys",
    stored: [
      row("1", "FONT_PATH", "/fonts"),
      row("1", "app.x.theme", "dark"),
      row("1", "app.x.empty", ""),
      row("1", "OPENAI_API_KEY", "sk-stored-as-a-setting"),
      row("1", "10", "ten"),
      row("2", "app.x.size", "theirs")
    ],
    steps: [
      step("settings.get", { keys: ["app.x.theme", "FONT_PATH", "OPENAI_API_KEY", "missing", "10", "app.x.theme", "2", "app.x.empty", "app.x.size"] }),
      step("settings.get", { keys: [], extra: true })
    ]
  },
  {
    name: "get-invalid",
    stored: [row("1", "app.x.theme", "dark")],
    steps: [
      step("settings.get", {}),
      step("settings.get", { keys: "app.x.theme" }),
      step("settings.get", { keys: ["app.x.theme", 1] }),
      step("settings.get", { keys: null }),
      step("settings.get", []),
      step("settings.get", "null")
    ]
  },
  {
    name: "delete-keys",
    stored: [row("1", "FONT_PATH", "/fonts"), row("1", "app.x.theme", "dark"), row("1", "app.x.size", "2"), row("2", "app.x.theme", "theirs")],
    steps: [
      step("settings.delete", { keys: ["app.x.theme", "FONT_PATH", "missing", "app.x.theme"] }),
      step("settings.get", { keys: ["app.x.theme", "FONT_PATH", "app.x.size"] }),
      step("settings.delete", { keys: [] })
    ]
  },
  {
    name: "delete-invalid",
    stored: [row("1", "app.x.theme", "dark")],
    steps: [
      step("settings.delete", {}),
      step("settings.delete", { keys: "app.x.theme" }),
      step("settings.delete", { keys: [null] }),
      step("settings.delete", []),
      step("settings.delete", "null")
    ]
  },
  {
    name: "delete-host-keys",
    stored: [row("1", "theme", "dark"), row("1", "BLENDER_PATH", "/b")],
    steps: [step("settings.delete", { keys: ["theme", "BLENDER_PATH", "CLAUDE_CLI_PATH", "BLENDER_PATH"] }, { env: { NODETOOL_NODE_PROFILE: "cloud" } })]
  },
  { name: "tool-rules-none", stored: [], steps: [step("settings.toolRules", {}), step("settings.toolRules", { extra: 1 })] },
  { name: "tool-rules-sorted", stored: [rules(["b", "a", "a", "", "c"])], steps: [step("settings.toolRules", {})] },
  { name: "tool-rules-utf16-order", stored: [rules(["￿", "\u{1F600}b", "a", "é"])], steps: [step("settings.toolRules", {})] },
  {
    name: "tool-rules-filtered",
    stored: [rules([1, "x", null, long(257), long(256), emoji(129), emoji(128), ["y"], { z: 1 }])],
    steps: [step("settings.toolRules", {})]
  },
  { name: "tool-rules-not-json", stored: [row("1", RULES, "[\"a\"")], steps: [step("settings.toolRules", {})] },
  { name: "tool-rules-object", stored: [row("1", RULES, "{\"a\":true}")], steps: [step("settings.toolRules", {})] },
  { name: "tool-rules-string", stored: [row("1", RULES, "\"a\"")], steps: [step("settings.toolRules", {})] },
  { name: "tool-rules-empty", stored: [row("1", RULES, "")], steps: [step("settings.toolRules", {})] },
  { name: "tool-rules-byte-order-mark", stored: [row("1", RULES, "﻿[\"a\"]")], steps: [step("settings.toolRules", {})] },
  { name: "tool-rules-other-user", stored: [row("2", RULES, "[\"theirs\"]")], steps: [step("settings.toolRules", {})] },
  {
    name: "set-rule-first",
    stored: [row("2", RULES, "[\"theirs\"]")],
    steps: [step("settings.setToolRule", { name: "run_workflow", rule: "always_allow" }), step("settings.toolRules", {})]
  },
  {
    name: "set-rule-present",
    stored: [rules(["b", "a", "a"], "old")],
    steps: [step("settings.setToolRule", { name: "a", rule: "always_allow" })]
  },
  {
    name: "set-rule-remove",
    stored: [rules(["b", "a"], "old")],
    steps: [step("settings.setToolRule", { name: "a", rule: "ask" }), step("settings.setToolRule", { name: "b", rule: "ask" })]
  },
  { name: "set-rule-ask-absent", stored: [], steps: [step("settings.setToolRule", { name: "write_file", rule: "ask" })] },
  {
    name: "set-rule-escaped",
    stored: [rules(["￿"])],
    steps: [
      step("settings.setToolRule", { name: "a\"b\\c\n\u0001", rule: "always_allow" }),
      step("settings.setToolRule", { name: "\u{1F600}", rule: "always_allow" }),
      step("settings.setToolRule", { name: "write_file:/tmp/x", rule: "always_allow", extra: true })
    ]
  },
  {
    name: "set-rule-normalizes",
    stored: [rules(["b", "", 5, "a", "b"], "old")],
    steps: [step("settings.setToolRule", { name: "c", rule: "always_allow" })]
  },
  {
    name: "set-rule-invalid",
    stored: [rules(["a"])],
    steps: [
      step("settings.setToolRule", { name: "", rule: "always_allow" }),
      step("settings.setToolRule", { name: long(257), rule: "always_allow" }),
      step("settings.setToolRule", { name: emoji(129), rule: "always_allow" }),
      step("settings.setToolRule", { name: emoji(128), rule: "always_allow" }),
      step("settings.setToolRule", { name: "a", rule: "deny" }),
      step("settings.setToolRule", { name: 5, rule: "ask" }),
      step("settings.setToolRule", { name: "a" }),
      step("settings.setToolRule", { rule: "ask" }),
      step("settings.setToolRule", []),
      step("settings.setToolRule", "null")
    ]
  }
];

/** The module of the guest's write instance, settings procedures only (entry.mjs of the documents module). */
async function guestOf() {
  const { defineModule } = await import("@nodetool-ai/service-module");
  const { serveModule } = await import("@nodetool-ai/service-module/guest");
  const { settings } = await import("@nodetool-ai/document-services/settings-module");
  const manifest = JSON.parse(readFileSync(MANIFEST, "utf8"));
  const module = defineModule({
    name: manifest.name,
    version: manifest.version,
    hostApi: manifest.hostApi,
    concurrency: manifest.concurrency,
    needs: manifest.needs,
    procedures: Object.fromEntries(Object.entries(settings.procedures).map(([name, procedure]) => [`settings.${name}`, procedure])),
    errorOf: (error) => settings.errorOf?.(error)
  });
  // The host of entry.mjs: no cloud profile, no env fallback, no DB secrets or secret cache in the guest.
  const host = { cloud: false, env: () => undefined, secretKeys: async () => [], clearSecretCache: () => {} };
  const ends = new Map();
  globalThis.__host = {
    emit() {},
    end(callId, result) {
      ends.get(callId)?.(JSON.parse(result));
    },
    log() {}
  };
  const served = serveModule(module, host);
  let next = 0;
  /** The end of one call, as the guest hands it to the write lane. */
  return (procedure, userId, input) =>
    new Promise((resolve) => {
      const callId = String(++next);
      ends.set(callId, resolve);
      served.start(callId, procedure, JSON.stringify({ userId }), input);
    });
}

/** What the daemon answers for an end: the reply body, or the refusal's code, message and data. */
function answerOf(end) {
  if (end.ok) return { body: end.value };
  const { code, message, data } = end.error;
  return { error: { code, message, ...(data !== undefined ? { data } : {}) } };
}

function storedRows(sqlite, stored) {
  sqlite.exec("DELETE FROM nodetool_settings");
  const insert = sqlite.prepare(
    "INSERT INTO nodetool_settings (id, user_id, key, value, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
  );
  for (const r of stored) insert.run(r.id, r.user_id, r.key, r.value, r.description, r.created_at, r.updated_at);
}

/** The rows after the case, without their times. `kept`: the stored row's id and created_at. `touched`: a write changed updated_at. */
function endRows(sqlite, stored) {
  return sqlite
    .prepare("SELECT * FROM nodetool_settings ORDER BY user_id, key")
    .all()
    .map((r) => {
      const before = stored.find((s) => s.user_id === r.user_id && s.key === r.key);
      return {
        user_id: r.user_id,
        key: r.key,
        value: r.value,
        description: r.description,
        kept: before !== undefined && before.id === r.id && before.created_at === r.created_at,
        touched: r.updated_at !== STORED_AT
      };
    });
}

// The variables that make a server shared or the cloud profile. The guest's process has none of them.
const HOST_VARIABLES = ["NODETOOL_NODE_PROFILE", "NODETOOL_ENV", "SUPABASE_URL", "SUPABASE_KEY", "OIDC_ISSUER", "OIDC_CLIENT_ID"];

/** Runs `body` with the guest's environment plus `env`, whatever the environment of this process holds. */
async function withEnv(env, body) {
  const names = [...new Set([...HOST_VARIABLES, ...Object.keys(env ?? {})])];
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  for (const name of HOST_VARIABLES) delete process.env[name];
  Object.assign(process.env, env ?? {});
  try {
    return await body();
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

export async function derive() {
  const work = mkdtempSync(join(tmpdir(), "settings-fixtures-"));
  const models = await import("@nodetool-ai/models");
  const { refusedHostSettingKeys } = await import("@nodetool-ai/models/documents");
  try {
    const database = join(work, "nodetool.sqlite3");
    await models.migrateSqliteDb(database);
    models.initDb(database);
    const call = await guestOf();
    const sqlite = new DatabaseSync(database);
    const cases = [];
    for (const item of CASES) {
      storedRows(sqlite, item.stored);
      const steps = [];
      for (const { env, ...request } of item.steps) {
        const recorded = { ...request };
        if (env) {
          const input = JSON.parse(request.input);
          const keys = Array.isArray(input.keys) ? input.keys : Object.keys(input.settings ?? {});
          recorded.hostKeys = refusedHostSettingKeys(keys, env);
        }
        const end = await withEnv(env, () => call(request.method, request.userId, request.input));
        steps.push({ ...recorded, expect: answerOf(end) });
      }
      const { steps: _, ...rest } = item;
      cases.push({ ...rest, steps, rows: endRows(sqlite, item.stored) });
    }
    sqlite.close();
    await models.closeDb();
    return {
      note: "Generated by native/daemon/tests/make-settings-fixtures.mjs --write. Do not edit by hand.",
      storedAt: STORED_AT,
      cases
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const [mode] = process.argv.slice(2);
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (mode === "--write") {
    mkdirSync(dirname(FILE), { recursive: true });
    writeFileSync(FILE, JSON.stringify(await derive(), null, 2) + "\n");
  } else if (mode === "--check") {
    const now = JSON.stringify(await derive(), null, 2) + "\n";
    if (now !== readFileSync(FILE, "utf8")) {
      console.error("fixtures/native-store/settings.json differs from document-services: run --write and review the diff");
      process.exit(1);
    }
  } else {
    console.error("usage: make-settings-fixtures.mjs --write | --check");
    process.exit(2);
  }
}
