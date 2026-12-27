import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTraceTextRedactor, redactTraceText } from "../src/trace-redaction.js";

describe("redactTraceText", () => {
  it.each(["", "RSA ", "EC ", "ENCRYPTED "])("masks a %sprivate key and preserves surrounding text", (label) => {
    const key = `-----BEGIN ${label}PRIVATE KEY-----\nprivate bytes\n-----END ${label}PRIVATE KEY-----`;
    expect(redactTraceText(`before ${key} after ${key}`)).toBe("before [REDACTED:private-key] after [REDACTED:private-key]");
  });

  it("masks an unterminated key, including repeated opening markers", () => {
    expect(redactTraceText("before -----BEGIN PRIVATE KEY-----private bytes-----BEGIN RSA PRIVATE KEY-----more bytes"))
      .toBe("before [REDACTED:private-key]");
  });

  it("masks nested and mismatched markers through the first closing marker", () => {
    expect(redactTraceText("before -----BEGIN RSA PRIVATE KEY-----a-----BEGIN EC PRIVATE KEY-----b-----END PRIVATE KEY----- after"))
      .toBe("before [REDACTED:private-key] after");
  });

  it("masks a key that starts the text and keeps what follows it", () => {
    expect(redactTraceText("-----BEGIN PRIVATE KEY-----bytes-----END PRIVATE KEY----- after"))
      .toBe("[REDACTED:private-key] after");
  });

  it("keeps ordinary diagnostics and unmatched closing markers", () => {
    const text = "Input is missing -----END PRIVATE KEY-----";
    expect(redactTraceText(text)).toBe(text);
  });

  it("finishes redacting a large stream of unterminated keys", () => {
    const module = new URL("../src/trace-redaction.ts", import.meta.url).href;
    const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
      `import { redactTraceText } from ${JSON.stringify(module)};
      process.stdout.write(redactTraceText("-----BEGIN PRIVATE KEY-----".repeat(100_000)));`
    ], { encoding: "utf8", timeout: 5000 });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("[REDACTED:private-key]");
  }, 10_000);

  it("redacts full quoted credential values containing spaces, commas, semicolons, and escaped quotes", () => {
    expect(redactTraceText('password="my secret pass" user=alice'))
      .toBe("password=[REDACTED:credential] user=alice");
    expect(redactTraceText('cookie="session=abc; csrf=xyz" ok=1'))
      .toBe("cookie=[REDACTED:credential] ok=1");
    expect(redactTraceText("api_key='hello world, part 2; end' next=2"))
      .toBe("api_key=[REDACTED:credential] next=2");
    expect(redactTraceText('{"password": "a \\"quoted\\" secret", "user": "alice"}'))
      .toBe('{"password": [REDACTED:credential], "user": "alice"}');
    expect(redactTraceText('password="unterminated secret value\nuser=alice'))
      .toBe("password=[REDACTED:credential]\nuser=alice");
  });

  it("avoids quadratic backtracking on long non-matching identifier runs", () => {
    const module = new URL("../src/trace-redaction.ts", import.meta.url).href;
    const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
      `import { redactTraceText } from ${JSON.stringify(module)};
      const input = "a".repeat(60_000) + "!";
      process.stdout.write(redactTraceText(input));`
    ], { encoding: "utf8", timeout: 5000 });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("[REDACTED:blob]!");
  }, 10_000);

  it("redacts ntg_ guest session tokens alongside ndt_ and nda_ tokens", () => {
    const ntgToken = "ntg_eyJ2IjoxLCJ1IjoiZ3Vlc3RfMSIsImUiOjE3MDAwMDAwMDB9.abcdefghijklmnopqrstuvwxyz0123456789";
    const ndtToken = "ndt_0123456789abcdef.fedcba9876543210";
    const ndaToken = "nda_0123456789abcdef.fedcba9876543210";
    expect(redactTraceText(`guest=${ntgToken} user=${ndtToken} app=${ndaToken}`))
      .toBe("guest=[REDACTED:token] user=[REDACTED:token] app=[REDACTED:token]");
  });
});

describe("createTraceTextRedactor", () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it("reads secret-named variables of at least eight characters", () => {
    vi.stubEnv("TRACE_TEST_TOKEN", "8chars!!");
    vi.stubEnv("TRACE_TEST_SHORT_KEY", "7chars!");
    vi.stubEnv("TRACE_TEST_PLAIN", "visible-config-value");
    const redact = createTraceTextRedactor();
    expect(redact("a 8chars!! b")).toBe("a [REDACTED:secret] b");
    expect(redact("a 7chars! b")).toBe("a 7chars! b");
    expect(redact("a visible-config-value b")).toBe("a visible-config-value b");
  });

  it("ignores an empty secret and redacts a one-character secret", () => {
    expect(createTraceTextRedactor(new Set([""]))("plain text")).toBe("plain text");
    expect(createTraceTextRedactor(new Set(["Q"]))("aQb")).toBe("a[REDACTED:secret]b");
  });

  it.each([
    ["shorter first", ["abcdefgh", "abcdefgh-longer"]],
    ["longer first", ["abcdefgh-longer", "abcdefgh"]]
  ])("replaces the longest overlapping secret first (%s)", (_label, secrets) => {
    expect(createTraceTextRedactor(new Set(secrets))("x abcdefgh-longer y"))
      .toBe("x [REDACTED:secret] y");
  });

  it("redacts every string like redactTraceText while reading the environment once", () => {
    vi.stubEnv("TRACE_TEST_API_KEY", "env-secret-value-123");
    const texts = ["uses env-secret-value-123 here", "call resolved-oauth-secret-value", "Bearer abcdefghijklmnop", "plain text"];
    const secrets = new Set(["resolved-oauth-secret-value"]);
    const redact = createTraceTextRedactor(secrets);
    const entries = vi.spyOn(Object, "entries");
    const redacted = texts.map(redact);
    expect(entries).not.toHaveBeenCalled();
    entries.mockRestore();
    expect(redacted).toEqual(texts.map((text) => redactTraceText(text, secrets)));
    expect(redacted).toEqual(["uses [REDACTED:secret] here", "call [REDACTED:secret]", "[REDACTED:authorization]", "plain text"]);
  });
});
