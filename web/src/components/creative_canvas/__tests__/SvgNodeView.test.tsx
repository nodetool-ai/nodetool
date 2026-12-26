import React from "react";
import { render } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import { describe, expect, it, jest } from "@jest/globals";
import type { NodeProps } from "@xyflow/react";

import mockTheme from "../../../__mocks__/themeMock";
import {
  CreativeCanvasStoreContext,
  createCreativeCanvasStore,
  emptyDocument
} from "../CreativeCanvasStore";
import type { CanvasNode } from "../CanvasNodes";
import { SvgNodeView, sanitizeSvg } from "../SvgNodeView";
import type { SvgItem } from "../types";

jest.mock("@xyflow/react", () => ({
  Handle: () => null,
  NodeResizer: () => null,
  Position: { Top: "top" }
}));

describe("SvgNodeView sanitization (F14)", () => {
  it("strips <style> elements so document-wide CSS cannot leak into the app", () => {
    const clean = sanitizeSvg(
      '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><style>body { display: none !important; }</style><rect width="200" height="100" fill="red"/></svg>'
    );

    expect(clean).not.toMatch(/<style/i);
    expect(clean).not.toContain("display: none");
    expect(clean).toContain("<rect");
  });

  it("strips <foreignObject>, <script>, event handlers, javascript URLs, and SMIL attribute injection", () => {
    const clean = sanitizeSvg(
      [
        '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)" viewBox="0 0 100 100">',
        "<script>alert(1)</script>",
        '<foreignObject width="100" height="100"><div xmlns="http://www.w3.org/1999/xhtml"><img src="x" onerror="alert(2)"/></div></foreignObject>',
        '<a href="javascript:alert(3)"><text x="10" y="20">Click</text></a>',
        '<set attributeName="onbegin" to="alert(4)"/>',
        '<circle cx="50" cy="50" r="20" onclick="alert(5)" fill="blue"/>',
        "</svg>"
      ].join("")
    );

    expect(clean).not.toMatch(/<script/i);
    expect(clean).not.toMatch(/<foreignObject/i);
    expect(clean).not.toMatch(/onload|onerror|onclick|onbegin/i);
    expect(clean).not.toMatch(/javascript:/i);
    expect(clean).not.toMatch(/<set/i);
    expect(clean).toContain("<circle");
    expect(clean).toContain('width="100%"');
    expect(clean).toContain('height="100%"');
  });

  it("infers viewBox from width/height and rejects non-SVG markup", () => {
    const valid = sanitizeSvg('<svg width="320" height="180"><path d="M0 0 L10 10"/></svg>');
    expect(valid).toContain('viewBox="0 0 320 180"');
    expect(valid).toContain('width="100%"');
    expect(valid).toContain('height="100%"');

    expect(sanitizeSvg("<div>not svg</div>")).toBe("");
    expect(sanitizeSvg("   ")).toBe("");
  });

  it("renders sanitized SVG without leaking <style> or <foreignObject> into the DOM", () => {
    const item: SvgItem = {
      id: "svg-1",
      type: "svg",
      x: 0,
      y: 0,
      width: 240,
      height: 160,
      svg: '<svg viewBox="0 0 100 100"><style>body{background:red}</style><foreignObject><div>xss</div></foreignObject><rect x="0" y="0" width="50" height="50" fill="green"/></svg>',
      createdBy: "agent"
    };
    const store = createCreativeCanvasStore({
      ...emptyDocument("board-svg"),
      items: [item]
    });

    const { container } = render(
      <ThemeProvider theme={mockTheme}>
        <CreativeCanvasStoreContext.Provider value={store}>
          <SvgNodeView
            {...({
              id: item.id,
              type: "svg",
              data: { item },
              selected: false
            } as unknown as NodeProps<CanvasNode>)}
          />
        </CreativeCanvasStoreContext.Provider>
      </ThemeProvider>
    );

    expect(container.querySelector("style")).toBeNull();
    expect(container.querySelector("foreignObject, foreignobject")).toBeNull();
    expect(container.querySelector("rect")).not.toBeNull();
  });
});
