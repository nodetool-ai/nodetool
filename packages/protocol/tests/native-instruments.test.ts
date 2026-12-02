import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { midiInstrument } from "../src/api-schemas/timeline.js";

const instruments: unknown[] = JSON.parse(readFileSync(new URL("./fixtures/native-instruments.json", import.meta.url), "utf8"));

describe("native instrument persistence", () => {
  it.each(instruments)("accepts and preserves native fields: case %#", instrument => {
    expect(midiInstrument.parse(instrument)).toEqual(instrument);
  });
});

it.each(["lp12", "lp24", "bp12", "hp12", "notch", "hp24", "bp24", "none"])("retains filter mode %s", filterType => {
  const wavetable = instruments[0];
  if (wavetable === null || typeof wavetable !== "object") throw new Error("Missing wavetable fixture");
  const input = { ...wavetable, filterType };
  expect(midiInstrument.parse(input)).toEqual(input);
});
