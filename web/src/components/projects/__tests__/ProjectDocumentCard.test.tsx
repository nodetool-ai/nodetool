import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ThemeRoot } from "@nodetool-ai/ui";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ProjectDocumentCard from "../ProjectDocumentCard";
import type { ProjectDocument } from "../projectStatus";

const name =
  "A very long project document title that cannot fit in a compact tile";
const document: ProjectDocument = {
  type: "storyboard",
  ref: "board-1",
  name,
  updatedAt: "",
  status: null,
  thumbnails: [],
  preview: null,
  spendUsd: 0,
  unpricedCount: 0
};

it("keeps the full title accessible while truncating its compact label", () => {
  render(
    <ThemeRoot>
      <ProjectDocumentCard
        document={document}
        sourceProjectId="p1"
        onOpen={jest.fn()}
        compact
      />
    </ThemeRoot>
  );

  expect(screen.getByRole("button", { name })).toBeInTheDocument();
  const label = screen.getByTitle(name);
  expect(label).toHaveClass("nt-project-doc-card-name");
  const css = readFileSync(
    join(__dirname, "../ProjectDocumentCard.css"),
    "utf8"
  );
  const nameRule = css.match(/\.nt-project-doc-card-name\s*\{([^}]*)\}/)?.[1];
  expect(nameRule).toMatch(/overflow:\s*hidden/);
  expect(nameRule).toMatch(/text-overflow:\s*ellipsis/);
  expect(nameRule).toMatch(/white-space:\s*nowrap/);
});

it("says when the document was last edited", () => {
  const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  render(
    <ThemeRoot>
      <ProjectDocumentCard
        document={{ ...document, updatedAt: twoHoursAgo }}
        sourceProjectId="p1"
        onOpen={jest.fn()}
        compact
      />
    </ThemeRoot>
  );

  expect(screen.getByTitle("Edited 2 hours ago")).toHaveTextContent(
    "2 hours ago"
  );
});

it("shows a compact card's edit time on its title row, so it is in view with the title", () => {
  const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  render(
    <ThemeRoot>
      <ProjectDocumentCard
        document={{ ...document, updatedAt: twoHoursAgo }}
        sourceProjectId="p1"
        onOpen={jest.fn()}
        compact
      />
    </ThemeRoot>
  );

  const time = screen.getByTitle("Edited 2 hours ago");
  expect(time.parentElement).toContainElement(screen.getByTitle(name));
  expect(time).toHaveClass("nt-web-project-document-card-091b4a-sx-4");
  const css = readFileSync(
    join(__dirname, "../ProjectDocumentCard.css"),
    "utf8"
  );
  const timeRule = css.match(
    /\.nt-web-project-document-card-091b4a-sx-4\s*\{([^}]*)\}/
  )?.[1];
  expect(timeRule).toMatch(/white-space:\s*nowrap/);
  expect(timeRule).toMatch(/flex-shrink:\s*0/);
});

const renderCard = (
  overrides: Partial<ProjectDocument> = {},
  onRename: jest.Mock | undefined = jest.fn(),
  onOpen = jest.fn()
) => {
  const card = { ...document, name: "Board", ...overrides };
  render(
    <ThemeRoot>
      <ProjectDocumentCard
        document={card}
        sourceProjectId="p1"
        onOpen={onOpen}
        onRename={onRename}
        compact
      />
    </ThemeRoot>
  );
  return { card, onRename, onOpen };
};

it("renames the document from the card's context menu", async () => {
  const user = userEvent.setup();
  const { card, onRename, onOpen } = renderCard();

  fireEvent.contextMenu(screen.getByRole("button", { name: "Board" }), {
    clientX: 40,
    clientY: 40
  });
  await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
  const input = await screen.findByRole("textbox", { name: "Document name" });
  await waitFor(() => expect(input).toHaveFocus());
  await user.clear(input);
  await user.type(input, "Launch board{Enter}");

  expect(onRename).toHaveBeenCalledWith(card, "Launch board");
  expect(onOpen).not.toHaveBeenCalled();
});

it("keeps the name when Escape cancels a card rename", async () => {
  const user = userEvent.setup();
  const { onRename } = renderCard();

  fireEvent.contextMenu(screen.getByRole("button", { name: "Board" }));
  await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
  const input = await screen.findByRole("textbox", { name: "Document name" });
  await waitFor(() => expect(input).toHaveFocus());
  await user.type(input, "x{Escape}");

  expect(onRename).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Board" })).toBeInTheDocument();
});

it("offers no rename menu for a kind that cannot be renamed", () => {
  renderCard({ type: "game" });
  fireEvent.contextMenu(screen.getByRole("button", { name: "Board" }));
  expect(screen.queryByRole("menuitem", { name: "Rename" })).toBeNull();
});
