import { compactChatHeader } from "../compactChatHeader";

describe("compactChatHeader", () => {
  it("moves the page heading into the title and its tagline and note into small lines", () => {
    const header = compactChatHeader([
      { type: "Heading", props: { id: "title", text: "🎞️ Trailer Room", level: "1", subtitle: "Direct a teaser." } },
      { type: "Text", props: { id: "app-note", text: "One run spends one video per shot.", tone: "hint" } }
    ]);
    expect(header).toEqual({
      title: "🎞️ Trailer Room",
      lines: ["Direct a teaser.", "One run spends one video per shot."],
      rest: []
    });
  });

  it("keeps bound, gated and other widgets as they are", () => {
    const bound = { type: "Text", props: { id: "status", binding: "var:status" } };
    const gated = { type: "Heading", props: { id: "done", text: "Done", visibleWhen: { binding: "var:step", op: "eq", value: "end" } } };
    const image = { type: "Image", props: { id: "logo" } };
    expect(compactChatHeader([bound, gated, image])).toEqual({ title: null, lines: [], rest: [bound, gated, image] });
  });
});
