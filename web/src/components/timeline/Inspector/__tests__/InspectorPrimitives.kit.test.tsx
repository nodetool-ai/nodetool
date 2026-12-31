import fs from "fs";
import path from "path";
import { ThemeRoot } from "@nodetool-ai/ui";
import { fireEvent, render, screen } from "@testing-library/react";

import { EYEBROW } from "../../../ui_primitives";
import { InspectorHeader, InspectorStaticValue } from "@nodetool-ai/timeline-editor/inspector";
import { InspectorStaticValue as SharedInspectorStaticValue } from "../../../ui_primitives";

describe("timeline inspector kit", () => {
  it("draws InspectorHeader with the shared SectionHeader eyebrow", () => {
    const onAdd = jest.fn();
    render(
      <ThemeRoot>
        <InspectorHeader eyebrow="Inspector" actions={[{ icon: <span>+</span>, label: "Add clip", onClick: onAdd }]} />
      </ThemeRoot>
    );
    const title = screen.getByText("Inspector");
    expect(title).toHaveClass("section-header-title", "nt-section-header__title--small");
    const css = fs.readFileSync(
      path.resolve(__dirname, "../../../../../../packages/ui/src/styles/compositeSurfaces.css"),
      "utf8"
    );
    expect(css).toMatch(
      new RegExp(
        `\\.nt-section-header__title--small\\s*\\{[^}]*text-transform:\\s*${EYEBROW.textTransform};[^}]*letter-spacing:\\s*${EYEBROW.letterSpacing};`
      )
    );
    fireEvent.click(screen.getByRole("button", { name: "Add clip" }));
    expect(onAdd).toHaveBeenCalledTimes(1);
  });

  it("re-exports the shared InspectorStaticValue", () => {
    expect(InspectorStaticValue).toBe(SharedInspectorStaticValue);
  });
});
