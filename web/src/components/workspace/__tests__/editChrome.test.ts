import { isInEditMode } from "../editChrome";

describe("isInEditMode", () => {
  it("is true only for editable tabs in Edit mode", () => {
    expect(isInEditMode({ type: "workflow", mode: "edit" })).toBe(true);
    expect(isInEditMode({ type: "timeline", mode: "edit" })).toBe(true);
    expect(isInEditMode({ type: "workflow", mode: "view" })).toBe(false);
    expect(isInEditMode(null)).toBe(false);
  });

  it("is false for pages, Home and chats even in Edit mode", () => {
    expect(isInEditMode({ type: "page", mode: "edit" })).toBe(false);
    expect(isInEditMode({ type: "project-new", mode: "edit" })).toBe(false);
    expect(isInEditMode({ type: "chat", mode: "edit" })).toBe(false);
  });
});
