/**
 * Step 1: the brief reaches the document as it is typed, the inspiration chips
 * come from the shipped boards, and both import paths write what the file
 * holds — or nothing at all (criteria 16, 17).
 */
import React from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";

jest.mock("../../../../hooks/useResolvedMediaUri");

const examples = [
  {
    slug: "first-light",
    name: "First Light",
    description: "A finished board to open and read.",
    logline: "A ten-second teaser for a desert trip.",
    tags: [],
    shotCount: 3,
    clipCount: 3,
    aspectRatio: "16:9",
    thumbnailUrl: null
  },
  {
    slug: "lighthouse-keeper",
    name: "Lighthouse Keeper",
    description: "Every shot already rendered.",
    logline: "Open a short film about the last keeper of a coastal light.",
    tags: [],
    shotCount: 4,
    clipCount: 4,
    aspectRatio: "16:9",
    thumbnailUrl: null
  },
  {
    slug: "sneaker-drop",
    name: "Sneaker Drop",
    description: "A working example the moment it installs.",
    logline: "Fifteen seconds for a running-shoe launch.",
    tags: [],
    shotCount: 3,
    clipCount: 3,
    aspectRatio: "9:16",
    thumbnailUrl: null
  },
  {
    slug: "fourth-board",
    name: "Fourth",
    description: "One more than the step offers.",
    logline: "A fourth idea nobody sees.",
    tags: [],
    shotCount: 1,
    clipCount: 0,
    aspectRatio: "16:9",
    thumbnailUrl: null
  }
];

jest.mock("../../../../editor_host/storyboard/useStoryboards", () => ({
  useExampleStoryboards: () => ({ data: examples, isLoading: false })
}));

// The skill list is what `/` completion reads. Nothing in the flow may ask
// for it — see the `/` test below.
const useSkills = jest.fn(() => ({ data: [] }));
jest.mock("../../../../hooks/skills/useSkills", () => ({
  useSkills: () => useSkills()
}));

// The extraction route (D16): PDF and DOCX are read on the server, so the
// test drives its answers rather than a parser.
const restFetch = jest.fn();
jest.mock("../../../../lib/rest-fetch", () => ({
  restFetch: (input: RequestInfo | URL, init?: RequestInit) =>
    restFetch(input, init)
}));

const routeAnswer = (status: number, body: unknown): Response =>
  ({
    ok: status < 400,
    status,
    json: async () => body
  }) as Response;

import mockTheme from "../../../../__mocks__/themeMock";
import { IdeaStep } from "../IdeaStep";
import { useStoryboardStore } from "../../../../editor_host/storyboard/StoryboardStore";
import {
  clearImport,
  getImportSource
} from "../../../../lib/storyboard/importSource";

const BOARD = "board-idea";

const fixture = (name: string): string =>
  readFileSync(
    join(
      __dirname,
      "..",
      "..",
      "..",
      "..",
      "lib",
      "storyboard",
      "__fixtures__",
      name
    ),
    "utf8"
  );

/** jsdom's File has no `text()`, and the import paths read the bytes. */
const upload = (name: string, type: string, content: string): File => {
  const file = new File([content], name, { type });
  Object.defineProperty(file, "text", {
    value: () => Promise.resolve(content)
  });
  return file;
};

const renderStep = () => {
  const onStartBlank = jest.fn();
  const onOpenTutorial = jest.fn();
  render(
    <ThemeProvider theme={mockTheme}>
      <IdeaStep
        boardId={BOARD}
        onStartBlank={onStartBlank}
        onOpenTutorial={onOpenTutorial}
      />
    </ThemeProvider>
  );
  return { onStartBlank, onOpenTutorial };
};

const board = () => useStoryboardStore.getState().getBoard(BOARD);

beforeEach(() => {
  useSkills.mockClear();
  restFetch.mockReset();
  clearImport(BOARD);
  useStoryboardStore.setState({ boards: {} } as never);
  useStoryboardStore.getState().ensureBoard(BOARD);
});

describe("IdeaStep", () => {
  it("asks the question and shows the placeholder from Appendix A", () => {
    renderStep();

    expect(
      screen.getByRole("heading", { name: "What's your story?" })
    ).toBeInTheDocument();
    expect(
      screen.getByText("We'll turn it into a screenplay and storyboard.")
    ).toBeInTheDocument();
    expect(
      screen.getByPlaceholderText(
        "One sentence is enough, or paste a full script."
      )
    ).toBeInTheDocument();
  });

  it("writes what is typed onto the board", async () => {
    const user = userEvent.setup();
    renderStep();

    await user.type(screen.getByRole("textbox"), "A keeper loses the light.");

    expect(board()?.brief).toBe("A keeper loses the light.");
    expect(board()?.setupStage).toBe("done");
  });

  it("offers three example loglines and pastes the one picked", async () => {
    const user = userEvent.setup();
    renderStep();

    const chips = screen.getByRole("group", { name: "Inspiration" });
    expect(chips.textContent).toContain(
      "A ten-second teaser for a desert trip."
    );
    expect(chips.textContent).not.toContain("A fourth idea nobody sees.");

    await user.click(
      screen.getByText("Fifteen seconds for a running-shoe launch.")
    );

    expect(board()?.brief).toBe("Fifteen seconds for a running-shoe launch.");
  });

  // The clicked example leaves the list, so the keyboard goes to the field
  // whose text just changed (O5).
  it("focuses the brief after an example is picked", async () => {
    const user = userEvent.setup();
    renderStep();

    await user.click(
      screen.getByText("Fifteen seconds for a running-shoe launch.")
    );

    expect(screen.getByRole("textbox")).toHaveFocus();
  });

  // Every flow puts its entry paths in a column beside the box, and this step
  // is read alongside the other four.
  it("keeps the entry paths in the side column, not behind a disclosure", () => {
    renderStep();

    // The column is a list of routes: one item per entry path, and the label
    // sits on the list so it is read even when it is not drawn.
    const rail = screen.getByRole("list", { name: "Other ways to start" });
    const entries = [
      "Upload your file",
      "Import your shotlist",
      "Start with a blank storyboard",
      "Take the tutorial"
    ];
    expect(within(rail).getAllByRole("listitem")).toHaveLength(entries.length);
    entries.forEach((title) => {
      expect(within(rail).getByText(title)).toBeVisible();
    });
  });

  it("drops an example that is already the brief", async () => {
    const user = userEvent.setup();
    useStoryboardStore.getState().setBrief(BOARD, examples[0].logline);
    renderStep();

    const inspiration = screen.getByRole("group", { name: "Inspiration" });
    expect(
      within(inspiration).queryByText(examples[0].logline)
    ).not.toBeInTheDocument();

    await user.click(within(inspiration).getByText(examples[1].logline));
    expect(
      within(inspiration).queryByText(examples[1].logline)
    ).not.toBeInTheDocument();
  });

  // A logline is a sentence; a chip clipped the half that says what it is.
  it("shows each example logline in full", () => {
    renderStep();

    const examples = screen.getByRole("group", { name: "Inspiration" });
    expect(
      within(examples).getByText(
        "Open a short film about the last keeper of a coastal light."
      )
    ).toBeInTheDocument();
  });

  // `/` starts a skill on the New Project surface. Inside the flow the text is
  // a brief for the Director, so the trigger is off (PRD § 7.1).
  it("does not complete a skill on /", async () => {
    const user = userEvent.setup();
    renderStep();

    const textarea = screen.getByRole("textbox");
    await user.click(textarea);
    await user.keyboard("/");

    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(useSkills).not.toHaveBeenCalled();
    expect(board()?.brief).toBe("/");
  });

  it("offers blank and the tutorial", async () => {
    const user = userEvent.setup();
    const { onStartBlank, onOpenTutorial } = renderStep();

    await user.click(
      screen.getByRole("button", { name: /Start with a blank storyboard/ })
    );
    await user.click(screen.getByRole("button", { name: /Take the tutorial/ }));

    expect(onStartBlank).toHaveBeenCalledTimes(1);
    expect(onOpenTutorial).toHaveBeenCalledTimes(1);
  });

  it("serves the shotlist template from the public folder", () => {
    renderStep();

    expect(
      screen.getByRole("link", { name: "Download the CSV template" })
    ).toHaveAttribute("href", "/storyboard-shotlist-template.csv");
  });
});

describe("IdeaStep — upload your file", () => {
  it("parses an FDX in the browser, keeping its dialogue verbatim", async () => {
    const user = userEvent.setup();
    renderStep();

    await user.upload(
      screen.getByLabelText("Upload your file"),
      upload("script.fdx", "text/xml", fixture("two-scenes.fdx"))
    );

    await waitFor(() => expect(board()?.shots).toHaveLength(4));
    expect(board()?.shots[1].dialogue).toBe(
      "SOPHIA\n(under her breath)\nNot today. Not again."
    );
    expect(board()?.screenplay?.scenes?.map((scene) => scene.slugline)).toEqual(
      [
        "INT. SOPHIA'S FLAT - HALLWAY - EARLY MORNING",
        "EXT. CANAL PATH - MINUTES LATER"
      ]
    );
    // The Director is asked for camera only, so the parse is kept for the
    // post-check the review step reads (D10).
    expect(getImportSource(BOARD)?.kind).toBe("fdx");
    expect(restFetch).not.toHaveBeenCalled();
  });

  // F3: the run reads the parsed file, so free edits to the box would be
  // edits it ignores. The box is held, and both ways out are named.
  it("holds the imported script and names the file it came from", async () => {
    const user = userEvent.setup();
    renderStep();

    await user.upload(
      screen.getByLabelText("Upload your file"),
      upload("script.fdx", "text/xml", fixture("two-scenes.fdx"))
    );

    await waitFor(() => expect(board()?.shots).toHaveLength(4));
    expect(screen.getByText("Imported from script.fdx")).toBeInTheDocument();
    expect(screen.getByLabelText("Your story")).toHaveAttribute("readonly");

    await user.click(screen.getByRole("button", { name: "Edit as text" }));

    expect(getImportSource(BOARD)?.preserveWords).toBe(false);
    await waitFor(() =>
      expect(screen.getByLabelText("Your story")).not.toHaveAttribute(
        "readonly"
      )
    );
  });

  it("offers no example over a held script", async () => {
    const user = userEvent.setup();
    renderStep();
    expect(
      screen.getByRole("group", { name: "Inspiration" })
    ).toBeInTheDocument();

    await user.upload(
      screen.getByLabelText("Upload your file"),
      upload("script.fdx", "text/xml", fixture("two-scenes.fdx"))
    );

    await waitFor(() => expect(board()?.shots).toHaveLength(4));
    expect(screen.queryByRole("group", { name: "Inspiration" })).toBeNull();
  });

  it("sends a PDF to the extraction route and lands its text", async () => {
    const user = userEvent.setup();
    restFetch.mockResolvedValue(
      routeAnswer(200, { text: "FADE IN. A door opens.", pages: 1 })
    );
    renderStep();

    await user.upload(
      screen.getByLabelText("Upload your file"),
      upload("script.pdf", "application/pdf", "%PDF-1.7")
    );

    await waitFor(() => expect(board()?.brief).toBe("FADE IN. A door opens."));
    expect(restFetch.mock.calls[0][0]).toBe("/api/documents/extract-text");
    expect(getImportSource(BOARD)?.kind).toBe("text");
  });

  it("drops a PDF that lands after the creator moved on", async () => {
    const user = userEvent.setup();
    let land: (answer: Response) => void = () => undefined;
    restFetch.mockReturnValue(
      new Promise<Response>((resolve) => {
        land = resolve;
      })
    );
    useStoryboardStore.getState().setSetup(BOARD, { stage: "idea" });
    renderStep();

    await user.upload(
      screen.getByLabelText("Upload your file"),
      upload("script.pdf", "application/pdf", "%PDF-1.7")
    );
    await waitFor(() => expect(restFetch).toHaveBeenCalled());
    act(() =>
      useStoryboardStore
        .getState()
        .setSetup(BOARD, { brief: "A brief typed meanwhile", stage: "genre" })
    );
    await act(async () => {
      land(routeAnswer(200, { text: "FADE IN. A door opens.", pages: 1 }));
    });

    expect(board()?.brief).toBe("A brief typed meanwhile");
    expect(getImportSource(BOARD)).toBeUndefined();
  });

  it("writes nothing and shows the route's notice for a scanned PDF", async () => {
    const user = userEvent.setup();
    const scanned =
      "No text found in this PDF. Paste the script, or upload a DOCX or FDX.";
    restFetch.mockResolvedValue(
      routeAnswer(422, { code: "INVALID_INPUT", detail: scanned })
    );
    renderStep();

    await user.upload(
      screen.getByLabelText("Upload your file"),
      upload("scan.pdf", "application/pdf", "%PDF-1.7")
    );

    expect(await screen.findByText(scanned)).toBeInTheDocument();
    // Every error surface reaches the bug-report dialog, and the notice still
    // closes.
    expect(screen.getByRole("button", { name: "Report" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
    expect(board()?.brief).toBe("");
    expect(getImportSource(BOARD)).toBeUndefined();
  });

  it("writes nothing when the file is not a screenplay", async () => {
    const user = userEvent.setup();
    renderStep();

    await user.upload(
      screen.getByLabelText("Upload your file"),
      upload("notes.fdx", "text/xml", "just some notes")
    );

    expect(await screen.findByText(/could not be read/)).toBeInTheDocument();
    expect(board()?.shots).toEqual([]);
    expect(board()?.brief).toBe("");
  });
});

describe("IdeaStep — import your shotlist", () => {
  beforeEach(() => {
    useStoryboardStore.getState().setSetup(BOARD, { stage: "idea" });
  });

  it("creates the scenes and shots and reports what it discarded", async () => {
    const user = userEvent.setup();
    renderStep();

    await user.upload(
      screen.getByLabelText("Import your shotlist"),
      upload("shotlist.csv", "text/csv", fixture("shotlist.csv"))
    );

    await waitFor(() => expect(board()?.shots).toHaveLength(3));
    expect(board()?.screenplay?.scenes).toHaveLength(2);

    const report = await screen.findByRole("dialog");
    expect(report).toHaveTextContent("3 shots imported");
    expect(report).toHaveTextContent("mega-wide");
    expect(report).toHaveTextContent("not-a-number");
  });

  // Step 1 unmounts when the stage changes, so the report is read first and
  // the stage moves to done on the way out of it.
  it("opens the board when the report is dismissed", async () => {
    const user = userEvent.setup();
    renderStep();

    await user.upload(
      screen.getByLabelText("Import your shotlist"),
      upload("shotlist.csv", "text/csv", fixture("shotlist.csv"))
    );
    await screen.findByRole("dialog");
    expect(board()?.setupStage).toBe("idea");

    await user.click(screen.getByRole("button", { name: "Continue" }));

    expect(board()?.setupStage).toBe("done");
  });

  // F29: nothing was discarded, so there is nothing to resolve — the rows are
  // on the board and setup finishes without a dialog.
  it("opens the board with no dialog when every value was accepted", async () => {
    const user = userEvent.setup();
    renderStep();

    await user.upload(
      screen.getByLabelText("Import your shotlist"),
      upload(
        "clean.csv",
        "text/csv",
        "scene,description\nINT. HALL,A door opens\n"
      )
    );

    await waitFor(() => expect(board()?.setupStage).toBe("done"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("refuses a CSV missing a required header, naming it", async () => {
    const user = userEvent.setup();
    renderStep();

    await user.upload(
      screen.getByLabelText("Import your shotlist"),
      upload("bad.csv", "text/csv", "scene,shot\nINT. HALL,1\n")
    );

    expect(await screen.findByText(/description/)).toBeInTheDocument();
    expect(board()?.shots).toEqual([]);
    expect(board()?.setupStage).toBe("idea");
  });
});

describe("IdeaStep — the flow's holds", () => {
  // F9: the flow holds Continue on this report while a file is read.
  it("reports a file being read until it lands", async () => {
    const user = userEvent.setup();
    let land: (answer: Response) => void = () => undefined;
    restFetch.mockReturnValue(
      new Promise<Response>((resolve) => {
        land = resolve;
      })
    );
    const onImportingChange = jest.fn();
    render(
      <ThemeProvider theme={mockTheme}>
        <IdeaStep
          boardId={BOARD}
          onStartBlank={jest.fn()}
          onOpenTutorial={jest.fn()}
          onImportingChange={onImportingChange}
        />
      </ThemeProvider>
    );

    await user.upload(
      screen.getByLabelText("Upload your file"),
      upload("script.pdf", "application/pdf", "%PDF-1.7")
    );
    await waitFor(() =>
      expect(onImportingChange).toHaveBeenLastCalledWith(true)
    );
    await act(async () => {
      land(routeAnswer(200, { text: "FADE IN. A door opens.", pages: 1 }));
    });

    await waitFor(() =>
      expect(onImportingChange).toHaveBeenLastCalledWith(false)
    );
    expect(board()?.brief).toBe("FADE IN. A door opens.");
  });

  // A second file started while one is read would let the first one's
  // landing release Continue while the second is still being read.
  it("holds the imported file's controls and the shotlist while a file is read", async () => {
    const user = userEvent.setup();
    restFetch.mockResolvedValueOnce(
      routeAnswer(200, { text: "FADE IN. A door opens.", pages: 1 })
    );
    renderStep();
    await user.upload(
      screen.getByLabelText("Upload your file"),
      upload("first.pdf", "application/pdf", "%PDF-1.7")
    );
    await waitFor(() => expect(getImportSource(BOARD)?.kind).toBe("text"));

    let land: (answer: Response) => void = () => undefined;
    restFetch.mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        land = resolve;
      })
    );
    await user.upload(
      screen.getByLabelText("Upload your file"),
      upload("second.pdf", "application/pdf", "%PDF-1.7")
    );
    await waitFor(() => expect(restFetch).toHaveBeenCalledTimes(2));

    expect(screen.getByRole("button", { name: "Replace file" })).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Remove the file" })
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: /Import your shotlist/ })
    ).toHaveAttribute("aria-disabled", "true");

    await act(async () => {
      land(routeAnswer(200, { text: "INT. HALL. Night.", pages: 1 }));
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Replace file" })).toBeEnabled()
    );
  });

  // F16: view mode shows the brief and changes nothing.
  it("writes nothing and offers no import in view mode", async () => {
    const user = userEvent.setup();
    useStoryboardStore.getState().setSetup(BOARD, { brief: "A kept brief" });
    const onStartBlank = jest.fn();
    render(
      <ThemeProvider theme={mockTheme}>
        <IdeaStep
          boardId={BOARD}
          onStartBlank={onStartBlank}
          onOpenTutorial={jest.fn()}
          readOnly
        />
      </ThemeProvider>
    );

    await user.type(screen.getByRole("textbox", { name: "Your story" }), "!");

    expect(board()?.brief).toBe("A kept brief");
    // The cards stay focusable and say why they are off (aria-disabled).
    for (const name of [
      /Upload your file/,
      /Import your shotlist/,
      /Start with a blank storyboard/
    ]) {
      expect(screen.getByRole("button", { name })).toHaveAttribute(
        "aria-disabled",
        "true"
      );
    }
    await user.click(
      screen.getByRole("button", { name: /Start with a blank storyboard/ })
    );
    expect(screen.queryByRole("group", { name: "Inspiration" })).toBeNull();
    expect(onStartBlank).not.toHaveBeenCalled();
  });
});
