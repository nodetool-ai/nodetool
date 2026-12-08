/**
 * The server-call ratchet of scripts/native-server-ratchet.mjs: which code
 * counts as a direct server call, and when the allowlist fails the run.
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  ALLOWED,
  checkServerRatchet,
  isRatchetSource,
  readRatchetSources,
  serverCallsIn,
  stripCommentsAndStrings
} from "../native-server-ratchet.mjs";

describe("serverCallsIn", () => {
  it("finds the three target calls and each way to construct a SessionRpcClient", () => {
    const code = [
      "auto a = nt::server::serverSaveTarget();",
      "auto b = requestFeatureTarget(done);",
      "auto c = featureTargetIfReady ();",
      "nt::server::SessionRpcClient client(target.server, target.token);",
      "const SessionRpcClient other{QUrl(base)};",
      "auto owned = std::make_unique<nt::server::SessionRpcClient>(url);",
      "return nt::server::SessionRpcClient(url).call();",
      "std::optional<nt::server::SessionRpcClient> later;",
      "auto* raw = new SessionRpcClient(url);"
    ].join("\n");
    expect(serverCallsIn(code).map((call) => call.line)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it("ignores references, pointers, declarations of the class, comments and strings", () => {
    const code = [
      "double voicingDurationMs(nt::server::SessionRpcClient& client, const QJsonObject& asset);",
      "nt::server::SessionRpcClient* writeClient();",
      "std::unique_ptr<nt::server::SessionRpcClient> client;",
      "namespace nt::server { class SessionRpcClient; }",
      "class SessionRpcClient final {",
      "    explicit SessionRpcClient(const QUrl& base);",
      "    SessionRpcClient(const SessionRpcClient&) = delete;",
      "SessionRpcClient::SessionRpcClient(const QUrl& base) {}",
      "// Attaches the controller when serverSaveTarget() is set.",
      "/* nt::server::SessionRpcClient client(url); */",
      'log("serverSaveTarget() was empty");',
      "auto quote = '\"'; auto big = 1'000'000; // serverSaveTarget()",
      'auto raw = R"js(serverSaveTarget(") )js";'
    ].join("\n");
    expect(serverCallsIn(code)).toEqual([]);
  });

  it("keeps line numbers and length across blanked comments and strings, also with characters outside the BMP", () => {
    const code = "/* one \u{1F3AC}\n two */\nconst char* s = \"a\\\"b\";\nauto t = serverSaveTarget();\n";
    expect(stripCommentsAndStrings(code)).toHaveLength(code.length);
    expect(stripCommentsAndStrings(code).split("\n")).toHaveLength(code.split("\n").length);
    expect(serverCallsIn(code)).toEqual([{ line: 4, name: "serverSaveTarget()" }]);
  });
});

describe("checkServerRatchet", () => {
  it("fails on a call outside the list and on a listed file with no call", () => {
    const sources = new Map([
      ["native/a/listed.cpp", "auto t = serverSaveTarget();"],
      ["native/a/new.cpp", "\nSessionRpcClient client(url);"],
      ["native/a/migrated.cpp", "auto t = services->providers();"]
    ]);
    const result = checkServerRatchet(sources, ["native/a/listed.cpp", "native/a/migrated.cpp"]);
    expect(result.inspected).toBe(3);
    expect(result.violations).toEqual([{ file: "native/a/new.cpp", line: 2, name: "SessionRpcClient construction" }]);
    expect(result.stale).toEqual(["native/a/migrated.cpp"]);
  });

  it("passes when every caller is listed and every entry still calls", () => {
    const sources = new Map([["native/a/listed.cpp", "auto t = serverSaveTarget();"]]);
    expect(checkServerRatchet(sources, ["native/a/listed.cpp"])).toEqual({ inspected: 1, violations: [], stale: [] });
  });
});

describe("isRatchetSource", () => {
  it("reads native C, C++ and Objective-C++ and skips vendored, build and other files", () => {
    expect(isRatchetSource("native/timeline/src/main.cpp")).toBe(true);
    expect(isRatchetSource("native/gpu-preview/src/MetalImporter.mm")).toBe(true);
    expect(isRatchetSource("native/timeline/README.md")).toBe(false);
    expect(isRatchetSource("native/timeline/build/x.cpp")).toBe(false);
    expect(isRatchetSource("native/x/third_party/y.h")).toBe(false);
    expect(isRatchetSource("packages/x/src/a.cpp")).toBe(false);
  });
});

describe("the repository", () => {
  it("has no server call outside the allowlist and no stale entry", () => {
    const root = resolve(fileURLToPath(import.meta.url), "../../..");
    const result = checkServerRatchet(readRatchetSources(root));
    expect(result.inspected).toBeGreaterThan(1000);
    expect(result.violations).toEqual([]);
    expect(result.stale).toEqual([]);
    expect(new Set(ALLOWED).size).toBe(ALLOWED.length);
  });
});
