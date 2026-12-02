// Invoked by the native round-trip test against the actual server boundary.
import { isDeepStrictEqual } from "node:util";
import { readFileSync } from "node:fs";
import { midiInstrument, timelineDocument } from "../../src/api-schemas/timeline.js";

const input: unknown = JSON.parse(readFileSync(0, "utf8"));
if (Array.isArray(input)) {
  for (const instrument of input) {
    const parsed = midiInstrument.parse(instrument);
    if (!isDeepStrictEqual(parsed, instrument)) throw new Error("Instrument fields were lost on save");
  }
} else {
  timelineDocument.parse(input);
}
