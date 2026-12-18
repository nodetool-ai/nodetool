import { describe, expect, it } from "vitest";
import {
  assertPageSafetySnapshot,
  buildPageDiagnosticSanitizerJs,
  CLEAN_PAGE_SAFETY_SNAPSHOT,
  isValidPageSafetySnapshot,
  isWebProviderDriftError,
  parseContractJsonResponse,
  redactDiagnosticSecrets,
  stripUrlQuery,
  summarizeObjectShape,
  truncateDiagnosticSample,
  validateWebMediaBytes,
  WebProviderContractError
} from "../../src/providers/web-provider-contract.js";

const VALID_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 1]);
const VALID_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);
const VALID_MP4 = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
const VALID_MP3 = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00]);
const VALID_WAV = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]);

function catchContractError(fn: () => unknown): WebProviderContractError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(WebProviderContractError);
    return error as WebProviderContractError;
  }
  expect.unreachable("expected WebProviderContractError to be thrown");
}

describe("web-provider-contract F7: secret & URL redaction and shape summaries", () => {
  it("strips query strings and fragments from diagnostic URLs", () => {
    expect(stripUrlQuery("https://cdn.example.com/file.png?sig=SENTINEL_SIG&se=2026#frag")).toBe(
      "https://cdn.example.com/file.png"
    );
    expect(stripUrlQuery("/backend-api/files/download/f1?conversation_id=abc&sig=SECRET")).toBe(
      "/backend-api/files/download/f1"
    );
    expect(stripUrlQuery(undefined)).toBeUndefined();
  });

  it("redacts JSON credential fields, auth headers, signed URLs, and key-value secrets", () => {
    const raw = JSON.stringify({
      access_key_id: "SENTINEL_AK_111",
      secret_access_key: "SENTINEL_SK_222",
      session_token: "SENTINEL_SESS_333",
      accessToken: "SENTINEL_BEARER_444",
      Auth: "SENTINEL_AUTH_888",
      SessionKey: "SENTINEL_SESSION_KEY_999",
      store_auth: "SENTINEL_STORE_AUTH_101",
      upload_auth: "SENTINEL_UPLOAD_AUTH_102",
      csrf_token: "SENTINEL_CSRF_103",
      note: "Authorization: Bearer SENTINEL_HDR_555 url=https://blob.example.com/img.png?sig=SENTINEL_SIG_666&token=SENTINEL_TOK_777 session_key=SENTINEL_KV_SESSKEY_104"
    });
    const redacted = redactDiagnosticSecrets(raw);
    for (const sentinel of [
      "SENTINEL_AK_111",
      "SENTINEL_SK_222",
      "SENTINEL_SESS_333",
      "SENTINEL_BEARER_444",
      "SENTINEL_HDR_555",
      "SENTINEL_SIG_666",
      "SENTINEL_TOK_777",
      "SENTINEL_AUTH_888",
      "SENTINEL_SESSION_KEY_999",
      "SENTINEL_STORE_AUTH_101",
      "SENTINEL_UPLOAD_AUTH_102",
      "SENTINEL_CSRF_103",
      "SENTINEL_KV_SESSKEY_104"
    ]) {
      expect(redacted).not.toContain(sentinel);
    }
    expect(redacted).toContain("[REDACTED]");

    // Truncated JSON with an unclosed credential string at end-of-sample (including escaped quotes,
    // escaped backslashes, and truncation right after a trailing backslash) must still be redacted.
    const credentialKeys = [
      "access_token",
      "accessToken",
      "refresh_token",
      "id_token",
      "session_token",
      "SessionKey",
      "session_key",
      "secret_access_key",
      "access_key_id",
      "api_key",
      "authorization",
      "Auth",
      "store_auth",
      "upload_auth",
      "csrf_token",
      "cookie",
      "set-cookie",
      "password",
      "client_secret",
      "private_key",
      "signature",
      "x-amz-security-token",
      "x-amz-signature",
      "security_token",
      "upload_token",
      "token"
    ];
    for (const key of credentialKeys) {
      const variants = [
        `{"${key}":"SENTINEL_PLAIN_${key}`,
        `{"${key}":"prefix\\"SENTINEL_ESC_QUOTE_${key}`,
        `{"${key}":"prefix\\\\SENTINEL_ESC_BS_${key}`,
        `{"${key}":"prefix\\\\\\"SENTINEL_BS_QUOTE_${key}`,
        `{"${key}":"SENTINEL_TRAILING_BS_${key}\\`
      ];
      for (const variant of variants) {
        const scrubbed = redactDiagnosticSecrets(variant);
        expect(scrubbed).not.toContain(`SENTINEL_`);
        expect(scrubbed).toContain(`"${key}":"[REDACTED]"`);
      }
    }
  });

  it("emits a page-side sanitizer derived from the shared patterns covering complete and truncated Auth/SessionKey values", () => {
    const runSanitizer = new Function(
      "input",
      "url",
      `${buildPageDiagnosticSanitizerJs(600)} return { body: __safeBody(input), url: __safeUrl(url) };`
    ) as (input: string, url: string) => { body: string; url: string };

    const complete = runSanitizer(
      JSON.stringify({
        Auth: "SENTINEL_PAGE_AUTH_1",
        SessionKey: "SENTINEL_PAGE_SESSKEY_2",
        store_auth: "SENTINEL_PAGE_STORE_3",
        upload_auth: "SENTINEL_PAGE_UPLOAD_4",
        csrf_token: "SENTINEL_PAGE_CSRF_5",
        accessToken: "SENTINEL_PAGE_AT_6"
      }),
      "https://files.oaiusercontent.com/file-1?sig=SENTINEL_PAGE_SIG_7"
    );
    expect(complete.url).toBe("https://files.oaiusercontent.com/file-1");
    for (const sentinel of [
      "SENTINEL_PAGE_AUTH_1",
      "SENTINEL_PAGE_SESSKEY_2",
      "SENTINEL_PAGE_STORE_3",
      "SENTINEL_PAGE_UPLOAD_4",
      "SENTINEL_PAGE_CSRF_5",
      "SENTINEL_PAGE_AT_6",
      "SENTINEL_PAGE_SIG_7"
    ]) {
      expect(complete.body).not.toContain(sentinel);
      expect(complete.url).not.toContain(sentinel);
    }

    for (const [label, payload] of [
      ["truncated Auth", '{"Auth":"SENTINEL_TRUNC_PAGE_AUTH_8'],
      ["truncated Auth with escaped quote", '{"Auth":"example\\"SENTINEL_TRUNC_ESCQ_AUTH'],
      ["truncated Auth with escaped backslash", '{"Auth":"example\\\\SENTINEL_TRUNC_ESCBS_AUTH'],
      ["truncated Auth with trailing backslash", '{"Auth":"SENTINEL_TRUNC_TRAILBS_AUTH\\'],
      ["truncated SessionKey", '{"SessionKey":"SENTINEL_TRUNC_PAGE_SESSKEY_9'],
      ["truncated SessionKey with escaped quote and trailing backslash", '{"SessionKey":"foo\\"bar\\\\SENTINEL_TRUNC_SK\\']
    ] as const) {
      const res = runSanitizer(payload, "https://chatgpt.com/api/auth/session");
      expect(res.body, label).not.toContain("SENTINEL_");
      expect(res.body, label).toContain('"[REDACTED]"');
    }
  });

  it("redacts secrets in truncateDiagnosticSample and WebProviderContractError diagnostics", () => {
    const sample = truncateDiagnosticSample({
      secret_access_key: "SENTINEL_TRUNC_SK",
      url: "https://cdn.example.com/a.png?sig=SENTINEL_TRUNC_SIG"
    });
    expect(sample).not.toContain("SENTINEL_TRUNC_SK");
    expect(sample).not.toContain("SENTINEL_TRUNC_SIG");

    const err = new WebProviderContractError(
      "chatgpt",
      "API_CONTRACT_DRIFT",
      "download",
      "download failed",
      {
        url: "https://files.oaiusercontent.com/file-123?sig=SENTINEL_URL_SIG&se=999",
        rawSample: "Bearer SENTINEL_RAW_BEARER"
      }
    );
    expect(err.diagnostics.url).toBe("https://files.oaiusercontent.com/file-123");
    expect(JSON.stringify(err.diagnostics)).not.toContain("SENTINEL_URL_SIG");
    expect(JSON.stringify(err.diagnostics)).not.toContain("SENTINEL_RAW_BEARER");
  });

  it("summarizes object shapes without exposing any secret values", () => {
    expect(summarizeObjectShape(null)).toBe("null");
    expect(summarizeObjectShape(undefined)).toBe("undefined");
    expect(summarizeObjectShape([1, 2])).toBe("array(2)");
    expect(summarizeObjectShape("secret-val")).toBe("string");
    const shape = summarizeObjectShape({
      access_key_id: "SENTINEL_SHAPE_AK",
      secret_access_key: "SENTINEL_SHAPE_SK",
      upload_domain: "",
      region: null,
      items: [1, 2, 3],
      nested: { secret: "SENTINEL_NESTED" },
      ok: true
    });
    expect(shape).toEqual({
      access_key_id: "string",
      secret_access_key: "string",
      upload_domain: "empty-string",
      region: "null",
      items: "array(3)",
      nested: "object",
      ok: "boolean"
    });
    expect(JSON.stringify(shape)).not.toContain("SENTINEL_");
  });
});

describe("web-provider-contract F12: fail-closed page safety assertions", () => {
  it("accepts CLEAN_PAGE_SAFETY_SNAPSHOT", () => {
    expect(isValidPageSafetySnapshot(CLEAN_PAGE_SAFETY_SNAPSHOT)).toBe(true);
    expect(() =>
      assertPageSafetySnapshot("chatgpt", "submit", CLEAN_PAGE_SAFETY_SNAPSHOT)
    ).not.toThrow();
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["false", false],
    ["true", true],
    ["empty object", {}],
    ["array", []],
    ["missing cloudflareVisible", { captchaVisible: false, blockingDialog: null, errorBanner: null }],
    [
      "wrong field types",
      { captchaVisible: "no", cloudflareVisible: false, blockingDialog: null, errorBanner: null }
    ],
    [
      "non-string blockingDialog",
      { captchaVisible: false, cloudflareVisible: false, blockingDialog: 123, errorBanner: null }
    ]
  ])("fails closed with DOM_CONTRACT_DRIFT on malformed snapshot: %s", (_label, snapshot) => {
    expect(isValidPageSafetySnapshot(snapshot)).toBe(false);
    const err = catchContractError(() => assertPageSafetySnapshot("gemini-web", "submit", snapshot));
    expect(err.code).toBe("DOM_CONTRACT_DRIFT");
    expect(err.drift).toBe(true);
    expect(isWebProviderDriftError(err)).toBe(true);
  });

  it("classifies visible challenges, blocking dialogs, quota banners, and generic error banners", () => {
    const captchaErr = catchContractError(() =>
      assertPageSafetySnapshot("chatgpt", "submit", {
        ...CLEAN_PAGE_SAFETY_SNAPSHOT,
        captchaVisible: true
      })
    );
    expect(captchaErr).toMatchObject({ code: "CHALLENGE_DETECTED", drift: false });

    const cfErr = catchContractError(() =>
      assertPageSafetySnapshot("chatgpt", "submit", {
        ...CLEAN_PAGE_SAFETY_SNAPSHOT,
        cloudflareVisible: true
      })
    );
    expect(cfErr).toMatchObject({ code: "CHALLENGE_DETECTED", drift: false });

    const dialogErr = catchContractError(() =>
      assertPageSafetySnapshot("gemini-web", "submit", {
        ...CLEAN_PAGE_SAFETY_SNAPSHOT,
        blockingDialog: "Verify it's you\nContinue"
      })
    );
    expect(dialogErr).toMatchObject({ code: "CHALLENGE_DETECTED", drift: false });

    const quotaErr = catchContractError(() =>
      assertPageSafetySnapshot("chatgpt", "submit", {
        ...CLEAN_PAGE_SAFETY_SNAPSHOT,
        errorBanner: "You reached your usage cap. Try again later."
      })
    );
    expect(quotaErr).toMatchObject({ code: "QUOTA_OR_RATE_LIMITED", drift: false });

    const bannerErr = catchContractError(() =>
      assertPageSafetySnapshot("chatgpt", "submit", {
        ...CLEAN_PAGE_SAFETY_SNAPSHOT,
        errorBanner: "Something went wrong generating the response."
      })
    );
    expect(bannerErr).toMatchObject({ code: "STALLED_ON_UNEXPECTED_UI", drift: false });
  });
});

describe("web-provider-contract F13: HTTP status and challenge classification", () => {
  it("classifies HTTP 404 as RESOURCE_NOT_FOUND with drift=false", () => {
    const err = catchContractError(() =>
      parseContractJsonResponse({
        provider: "chatgpt",
        phase: "conversation",
        status: 404,
        bodyText: JSON.stringify({ detail: "Conversation not found" }),
        url: "https://chatgpt.com/backend-api/conversation/123?sig=SECRET"
      })
    );
    expect(err).toMatchObject({
      code: "RESOURCE_NOT_FOUND",
      drift: false,
      diagnostics: { httpStatus: 404, url: "https://chatgpt.com/backend-api/conversation/123" }
    });
  });

  it.each([408, 500, 502, 503, 504])(
    "classifies HTTP %i as TRANSIENT_HTTP_ERROR with drift=false",
    (status) => {
      const err = catchContractError(() =>
        parseContractJsonResponse({
          provider: "dreamina",
          phase: "/mweb/v1/get_history_by_ids",
          status,
          bodyText: "Service Unavailable"
        })
      );
      expect(err).toMatchObject({
        code: "TRANSIENT_HTTP_ERROR",
        drift: false,
        diagnostics: { httpStatus: status }
      });
    }
  );

  it("classifies HTTP 429 as QUOTA_OR_RATE_LIMITED with drift=false", () => {
    const err = catchContractError(() =>
      parseContractJsonResponse({
        provider: "chatgpt",
        phase: "conversation",
        status: 429,
        bodyText: JSON.stringify({ detail: "Too many requests" })
      })
    );
    expect(err).toMatchObject({ code: "QUOTA_OR_RATE_LIMITED", drift: false });
  });

  it("classifies HTTP 403 challenge HTML as CHALLENGE_DETECTED before NOT_SIGNED_IN", () => {
    const err = catchContractError(() =>
      parseContractJsonResponse({
        provider: "gemini-web",
        phase: "readChat",
        status: 403,
        bodyText: "<!doctype html><html><body>Our systems have detected unusual traffic from your network</body></html>"
      })
    );
    expect(err).toMatchObject({ code: "CHALLENGE_DETECTED", drift: false });
  });

  it("classifies HTTP 403 without challenge markers as NOT_SIGNED_IN with drift=false", () => {
    const err = catchContractError(() =>
      parseContractJsonResponse({
        provider: "chatgpt",
        phase: "auth",
        status: 403,
        bodyText: JSON.stringify({ detail: "Forbidden" })
      })
    );
    expect(err).toMatchObject({ code: "NOT_SIGNED_IN", drift: false });
  });

  it("classifies unexpected 4xx and 200 non-JSON as API_CONTRACT_DRIFT with drift=true", () => {
    const badReq = catchContractError(() =>
      parseContractJsonResponse({
        provider: "dreamina",
        phase: "generate",
        status: 400,
        bodyText: JSON.stringify({ error: "schema changed" })
      })
    );
    expect(badReq).toMatchObject({ code: "API_CONTRACT_DRIFT", drift: true });

    const badJson = catchContractError(() =>
      parseContractJsonResponse({
        provider: "chatgpt",
        phase: "conversation",
        status: 200,
        bodyText: "not valid json"
      })
    );
    expect(badJson).toMatchObject({ code: "API_CONTRACT_DRIFT", drift: true });
  });
});

describe("web-provider-contract F14: unconditional media byte validation", () => {
  it("accepts valid image, video, and audio containers", () => {
    expect(
      validateWebMediaBytes({ provider: "dreamina", mediaType: "image", bytes: VALID_PNG })
    ).toBe("image/png");
    expect(
      validateWebMediaBytes({ provider: "gemini-web", mediaType: "image", bytes: VALID_JPEG })
    ).toBe("image/jpeg");
    expect(
      validateWebMediaBytes({ provider: "dreamina", mediaType: "video", bytes: VALID_MP4 })
    ).toBe("video/mp4");
    expect(
      validateWebMediaBytes({ provider: "dreamina", mediaType: "audio", bytes: VALID_MP3 })
    ).toBe("audio/mpeg");
    expect(
      validateWebMediaBytes({ provider: "dreamina", mediaType: "audio", bytes: VALID_WAV })
    ).toBe("audio/wav");
  });

  it("rejects empty payloads, short error strings, JSON bodies, and truncated headers", () => {
    for (const badPayload of [
      new Uint8Array(0),
      new Uint8Array([1, 2, 3]),
      new Uint8Array(Buffer.from("error")),
      new Uint8Array(Buffer.from('{"error":"access denied"}')),
      new Uint8Array([0x89, 0x50]) // truncated PNG magic
    ]) {
      const err = catchContractError(() =>
        validateWebMediaBytes({ provider: "dreamina", mediaType: "image", bytes: badPayload })
      );
      expect(err).toMatchObject({ code: "POSTCONDITION_FAILED", drift: false });
    }
  });

  it("rejects HTML preceded by leading newlines and detects challenge text beyond 120 bytes", () => {
    const htmlWithLeadingNewlines = new Uint8Array(
      Buffer.from("\n\n  \t<!DOCTYPE html><html><body>502 Bad Gateway</body></html>")
    );
    const htmlErr = catchContractError(() =>
      validateWebMediaBytes({
        provider: "dreamina",
        mediaType: "image",
        bytes: htmlWithLeadingNewlines
      })
    );
    expect(htmlErr).toMatchObject({ code: "POSTCONDITION_FAILED", drift: false });

    const padding = "x".repeat(200);
    const deepChallengeHtml = new Uint8Array(
      Buffer.from(
        `\n<!doctype html><html><head><meta name="pad" content="${padding}"></head><body>cf-browser-verification</body></html>`
      )
    );
    const challengeErr = catchContractError(() =>
      validateWebMediaBytes({
        provider: "chatgpt",
        mediaType: "image",
        bytes: deepChallengeHtml
      })
    );
    expect(challengeErr).toMatchObject({ code: "CHALLENGE_DETECTED", drift: false });
  });

  it("rejects wrong media types (e.g. PNG validated as video or audio, MP4 validated as image)", () => {
    const pngAsVideo = catchContractError(() =>
      validateWebMediaBytes({ provider: "dreamina", mediaType: "video", bytes: VALID_PNG })
    );
    expect(pngAsVideo).toMatchObject({ code: "POSTCONDITION_FAILED", drift: false });

    const pngAsAudio = catchContractError(() =>
      validateWebMediaBytes({ provider: "dreamina", mediaType: "audio", bytes: VALID_PNG })
    );
    expect(pngAsAudio).toMatchObject({ code: "POSTCONDITION_FAILED", drift: false });

    const mp4AsImage = catchContractError(() =>
      validateWebMediaBytes({ provider: "dreamina", mediaType: "image", bytes: VALID_MP4 })
    );
    expect(mp4AsImage).toMatchObject({ code: "POSTCONDITION_FAILED", drift: false });
  });
});
