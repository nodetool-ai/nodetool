/**
 * The subtitle import is deterministic (PRD § 9.1, criterion 3): the words and
 * the timings these assertions pin are the ones the review step shows and the
 * ones each take is voiced against, with no model in between.
 *
 * The two fixtures hold the same three cues in the two formats, so the parse
 * has to read them identically.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { parseSrt } from "../parseSrt";

const fixture = (name: string): string =>
  readFileSync(join(__dirname, "..", "__fixtures__", name), "utf8");

const CUES = [
  "A tide clock has one hand.",
  "It goes round once every twelve hours and twenty-five minutes.",
  "That is one lunar day, near enough."
];

describe("parseSrt", () => {
  it("reads one line per SRT cue, in file order", () => {
    const { lines } = parseSrt(fixture("tide-clock.srt"));
    expect(lines.map((line) => line.text)).toEqual(CUES);
  });

  it("carries each cue's timing as the line's target duration", () => {
    const { lines } = parseSrt(fixture("tide-clock.srt"));
    expect(
      lines.map((line) => ({
        start: line.startMs,
        end: line.endMs,
        duration: line.durationMs
      }))
    ).toEqual([
      { start: 500, end: 3250, duration: 2750 },
      { start: 3250, end: 7000, duration: 3750 },
      { start: 7400, end: 11900, duration: 4500 }
    ]);
  });

  it("casts the whole file under one Narrator", () => {
    expect(parseSrt(fixture("tide-clock.srt")).speakerName).toBe("Narrator");
  });

  it("casts each cue under the speaker its WebVTT voice tag names", () => {
    const parsed = parseSrt(
      [
        "WEBVTT",
        "",
        "00:00.000 --> 00:02.000",
        "<v Mara>Is the tide in?</v>",
        "",
        "00:02.000 --> 00:04.000",
        "<v.quiet Old Tom>Not yet.",
        "",
        "00:04.000 --> 00:06.000",
        "The clock says otherwise.",
        ""
      ].join("\n")
    );

    expect(parsed.lines.map((line) => [line.speakerName, line.text])).toEqual([
      ["Mara", "Is the tide in?"],
      ["Old Tom", "Not yet."],
      ["Narrator", "The clock says otherwise."]
    ]);
    expect(parsed.speakers).toEqual(["Mara", "Old Tom", "Narrator"]);
  });

  it("reads a WebVTT file the same way", () => {
    const vtt = parseSrt(fixture("tide-clock.vtt"));
    const srt = parseSrt(fixture("tide-clock.srt"));
    expect(vtt.lines).toEqual(srt.lines);
  });

  it("skips a VTT's header, NOTE block, identifiers and cue settings", () => {
    const { lines } = parseSrt(fixture("tide-clock.vtt"));
    expect(lines).toHaveLength(3);
    expect(lines[0].text).not.toContain("align:start");
    expect(lines.some((line) => line.text.includes("levels wander"))).toBe(false);
  });

  // CodeQL, incomplete multi-character sanitization. One strip pass splices the
  // remains of a nested tag into a new one the pass has already gone past, so
  // `<scr<b>ipt>` came out as `<script>`.
  it("leaves no tag behind, however they are nested", () => {
    const cue = (text: string) =>
      parseSrt(`1\n00:00:00,000 --> 00:00:02,000\n${text}\n`).lines[0].text;

    expect(cue("<scr<b>ipt>alert(1)</scr</b>ipt>")).toBe("alert(1)");
    expect(cue("<<i>>plain<</i>>")).toBe("plain");
    expect(cue("<b>bold</b> and <i>italic</i>")).toBe("bold and italic");
    expect(cue("<v Narrator>Hello there</v>")).toBe("Hello there");
  });

  // The parser's contract is the spoken words verbatim, so a bare `<` that
  // never closes is text, not markup.
  it("keeps a comparison the speaker actually says", () => {
    const parsed = parseSrt(
      "1\n00:00:00,000 --> 00:00:02,000\nif x < y then stop\n"
    );
    expect(parsed.lines[0].text).toBe("if x < y then stop");
  });

  // A separator row holding a space or a tab is still a blank row. Read as
  // part of a cue, it folded the next cue's index and timing into the words.
  it("splits cues separated by a row of whitespace", () => {
    const parsed = parseSrt(
      "1\n00:00:00,000 --> 00:00:02,000\nHello there.\n \n2\n00:00:02,000 --> 00:00:04,000\nGoodbye.\n\t\n"
    );
    expect(parsed.lines.map((line) => line.text)).toEqual([
      "Hello there.",
      "Goodbye."
    ]);
  });

  // WebVTT escapes `&`, `<` and `>` in cue text. Left escaped, a voice read
  // "Tom amp Jerry".
  it("decodes the character references a cue's words are escaped with", () => {
    const parsed = parseSrt(
      "WEBVTT\n\n00:00.000 --> 00:02.000\nTom &amp; Jerry&nbsp;say 3 &lt; 4 &gt; 2\n"
    );
    expect(parsed.lines[0].text).toBe("Tom & Jerry say 3 < 4 > 2");
  });

  it("drops a cue with no words and one with no duration", () => {
    // The SRT fixture's fourth cue is both.
    expect(parseSrt(fixture("tide-clock.srt")).lines).toHaveLength(3);
  });

  it("reads the file back as the plain text the idea step shows", () => {
    expect(parseSrt(fixture("tide-clock.srt")).text).toBe(CUES.join("\n"));
  });

  it("refuses a file that holds no cue", () => {
    expect(() => parseSrt("WEBVTT\n\nNOTE nothing to say\n")).toThrow(
      /no cues/i
    );
  });
});
