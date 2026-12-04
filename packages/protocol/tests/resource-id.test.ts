import { describe, expect, it } from "vitest";
import {
  assetIdFromRef,
  isFullResourceId,
  isShortResourceId,
  shortResourceId
} from "../src/resource-id.js";

const FULL = "3e53f6cbb3a34f949de988183791cd14";
const SHORT = "3e53f6cbb3a3";

describe("assetIdFromRef", () => {
  it.each([
    [`asset://${SHORT}.jpg`, SHORT],
    [`asset://${SHORT}`, SHORT],
    [`asset://${FULL}.png`, FULL],
    [`asset://${FULL}?v=2`, FULL],
    [SHORT, SHORT],
    [FULL, FULL],
    [`${SHORT}.jpg`, SHORT],
    [` ${FULL} `, FULL]
  ])("reads %s as %s", (ref, id) => {
    expect(assetIdFromRef(ref)).toBe(id);
  });

  it.each([
    "package://nodetool-base/timelines/voltra/street.jpg",
    "https://example.com/a.png",
    "personal:user-1",
    "banner.png"
  ])("leaves %s unchanged", (ref) => {
    expect(assetIdFromRef(ref)).toBe(ref);
  });
});

const idForms: ReadonlyArray<readonly [string, string, boolean, boolean]> = [
  ["full id", FULL, true, false],
  ["short id", SHORT, false, true],
  ["empty", "", false, false],
  ["11 hex", SHORT.slice(0, 11), false, false],
  ["13 hex", FULL.slice(0, 13), false, false],
  ["31 hex", FULL.slice(0, 31), false, false],
  ["33 hex", `${FULL}a`, false, false],
  ["uppercase full", FULL.toUpperCase(), false, false],
  ["uppercase short", SHORT.toUpperCase(), false, false],
  ["non-hex 32", "g".repeat(32), false, false],
  ["trailing newline", `${SHORT}\n`, false, false],
  ["padded", ` ${SHORT} `, false, false],
  ["named id", "personal:user-1", false, false]
];

describe("resource id predicates", () => {
  it.each(idForms)("%s", (_name, value, full, short) => {
    expect(isFullResourceId(value)).toBe(full);
    expect(isShortResourceId(value)).toBe(short);
    expect(shortResourceId(value)).toBe(full ? SHORT : value);
  });
});

describe("assetIdFromRef edges", () => {
  it.each([
    ["asset://", ""],
    ["asset://.png", ".png"],
    [`asset://${SHORT}.verylongext`, `${SHORT}.verylongext`],
    [`asset://${SHORT}.tar.gz`, `${SHORT}.tar`],
    [`asset://${SHORT}.png#frag`, SHORT],
    [`ASSET://${SHORT}`, `ASSET://${SHORT}`],
    [`${SHORT.slice(0, 11)}.png`, `${SHORT.slice(0, 11)}.png`]
  ])("reads %s as %s", (ref, id) => {
    expect(assetIdFromRef(ref)).toBe(id);
  });
});
