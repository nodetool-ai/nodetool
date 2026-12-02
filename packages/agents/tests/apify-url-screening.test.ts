/**
 * Pins `isPubliclyRoutableUrl` and `assertActorInputUrlsArePublic` against a
 * table written from the spec: only http(s) URLs to a public host may reach an
 * actor, whatever the host's spelling.
 */

import { describe, expect, it } from "vitest";

import { ApifyError } from "../src/apify/errors.js";
import {
  assertActorInputUrlsArePublic,
  isPubliclyRoutableUrl
} from "../src/apify/policy.js";

const PUBLIC = [
  "http://example.com",
  "https://example.com/a?b=1",
  "http://8.8.8.8",
  "http://172.32.0.1",
  "http://[2606:4700::1111]",
  "http://127.0.0.1.nip.io"
];

const NON_PUBLIC = [
  "http://127.0.0.1",
  "http://localhost",
  "http://LOCALHOST.",
  "http://foo.localhost",
  "http://localhost:8080",
  "http://10.0.0.1",
  "http://172.16.0.1",
  "http://192.168.1.1",
  "http://169.254.169.254",
  "http://100.64.0.1",
  "http://0.0.0.0",
  "http://224.0.0.1",
  "http://255.255.255.255",
  "http://[::1]",
  "http://[::ffff:127.0.0.1]",
  "http://[::ffff:7f00:1]",
  "http://[fe80::1]",
  "http://[fc00::1]",
  "http://2130706433",
  "http://0x7f.1",
  "http://0177.0.0.1",
  "http://127.1",
  "http://a.internal",
  "http://metadata.google.internal",
  "http://example.local",
  "http://user:pw@127.0.0.1",
  "http://example.com@127.0.0.1",
  "ftp://example.com",
  "file:///etc/passwd",
  "javascript:alert(1)",
  "example.com",
  ""
];

describe("isPubliclyRoutableUrl", () => {
  it.each(PUBLIC)("accepts %s", (url) => {
    expect(isPubliclyRoutableUrl(url)).toBe(true);
  });

  it.each(NON_PUBLIC)("refuses %j", (url) => {
    expect(isPubliclyRoutableUrl(url)).toBe(false);
  });
});

describe("assertActorInputUrlsArePublic", () => {
  it.each([
    [{ a: "  HTTP://127.0.0.1/x " }],
    [{ a: [{ b: "file:///x" }] }],
    [{ a: { b: { c: ["https://example.com", "http://10.0.0.1"] } } }]
  ])("refuses %j", (input) => {
    expect(() => assertActorInputUrlsArePublic(input)).toThrow(ApifyError);
  });

  it.each([
    [{}],
    [{ a: null, b: 3, c: [] }],
    [{ q: "coffee shops" }],
    [{ urls: ["https://example.com", "http://8.8.8.8/x"] }]
  ])("accepts %j", (input) => {
    expect(() => assertActorInputUrlsArePublic(input)).not.toThrow();
  });
});
