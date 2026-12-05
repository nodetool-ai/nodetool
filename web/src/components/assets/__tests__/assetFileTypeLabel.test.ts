import { assetFileTypeLabel } from "../assetTypeLabels";

describe("assetFileTypeLabel", () => {
  // Study 26: the list view showed a .docx as
  // "vnd.openxmlformats-officedocument.wordprocessingml.document".
  it("names a file by its extension when it has one", () => {
    expect(
      assetFileTypeLabel({
        name: "product_requirements.docx",
        content_type:
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      })
    ).toBe("docx");
    expect(assetFileTypeLabel({ name: "notes.MD", content_type: "text/markdown" })).toBe("md");
  });

  it("falls back to a short MIME subtype", () => {
    expect(assetFileTypeLabel({ name: "logo", content_type: "image/svg+xml" })).toBe("svg");
    expect(assetFileTypeLabel({ name: "clip", content_type: "video/x-matroska" })).toBe("matroska");
    expect(assetFileTypeLabel({ name: "data", content_type: "application/pdf" })).toBe("pdf");
  });

  it("returns null when neither says anything", () => {
    expect(assetFileTypeLabel({ name: "untitled", content_type: "" })).toBeNull();
    expect(assetFileTypeLabel({ name: "untitled", content_type: null })).toBeNull();
  });
});
