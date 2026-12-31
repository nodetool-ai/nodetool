/**
 * @jest-environment jsdom
 */
import fs from "fs";
import path from "path";
import { ThemeRoot } from "@nodetool-ai/ui";
import React from "react";
import { render, screen } from "@testing-library/react";
import MemoryCard, { type Memory } from "../MemoryCard";

const memory = {
  id: "mem-1",
  thread_id: "thread-1",
  kind: "note",
  title: "Brand palette",
  content: "The client signed off on the teal grade.",
  resources: [],
  created_at: "2026-05-01T10:00:00Z",
  updated_at: "2026-05-01T10:00:00Z"
} as unknown as Memory;

const actionButtonsCss = fs.readFileSync(
  path.resolve(__dirname, "../../../../../packages/ui/src/styles/actionButtons.css"),
  "utf8"
);

describe("MemoryCard actions", () => {
  const renderCard = () =>
    render(
      <ThemeRoot>
        <MemoryCard
          memory={memory}
          onDelete={jest.fn()}
          deleteDisabled={false}
          onOpenThread={jest.fn()}
        />
      </ThemeRoot>
    );

  it("starts hidden and reveals on keyboard focus and on touch", () => {
    renderCard();
    const group = screen
      .getByRole("button", { name: "Delete memory" })
      .closest(".memory-actions");
    expect(group).not.toBeNull();
    expect(group).toHaveClass(
      "nt-hover-action-group",
      "nt-hover-action-group--reveal-focus"
    );

    // Hidden at rest via @layer nt.components.
    expect(actionButtonsCss).toMatch(
      /\.nt-hover-action-group\s*\{[^}]*opacity:\s*0;/
    );
    // Scoped ancestor hover trigger injected by HoverActionGroup.
    const triggerStyle = document.head.querySelector(
      "style[data-nt-hover-action-triggers]"
    );
    expect(triggerStyle?.textContent).toMatch(
      /\.memory-item:hover\s+\.nt-hag-t-[^\s{]+\s*\{\s*opacity:\s*1;\s*\}/
    );
    // Tabbing onto Open or Delete must show the actions, not leave a focused
    // control invisible.
    expect(actionButtonsCss).toMatch(
      /\.nt-hover-action-group--reveal-focus:focus-within\s*\{[^}]*opacity:\s*1;/
    );
    // A touch screen never hovers, so the actions show outright there.
    expect(actionButtonsCss).toMatch(
      /@media\s*\(hover:\s*none\)\s*\{\s*\.nt-hover-action-group\s*\{[^}]*opacity:\s*1;/
    );
  });
});
