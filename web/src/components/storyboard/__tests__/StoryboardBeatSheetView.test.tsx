import React from "react";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import type { Entity } from "@nodetool-ai/protocol";
import mockTheme from "../../../__mocks__/themeMock";

const mockEntities: Entity[] = [
  {
    type: "entity",
    id: "ent-woman",
    kind: "character",
    name: "Woman",
    descriptor: "Black bob · silver jacket · red boots",
    reference_images: [
      { type: "image", asset_id: "asset-woman", uri: "asset://asset-woman" }
    ]
  },
  {
    type: "entity",
    id: "ent-laundromat",
    kind: "location",
    name: "2 a.m. Laundromat",
    descriptor: "Mint fluorescent · checkered tile",
    reference_images: [
      {
        type: "image",
        asset_id: "asset-laundromat",
        uri: "asset://asset-laundromat"
      }
    ]
  },
  {
    type: "entity",
    id: "ent-washer",
    kind: "prop",
    name: "Chrome Washer",
    descriptor: "Ocean swell inside the drum"
  }
];

jest.mock("../../../serverState/useEntities", () => ({
  useEntities: () => ({ data: mockEntities, isLoading: false })
}));

jest.mock("../../entities/EntityPicker", () => ({
  __esModule: true,
  default: ({
    onSelect
  }: {
    onSelect: (entity: Entity) => void;
  }) => (
    <button type="button" onClick={() => onSelect(mockEntities[2])}>
      Pick Chrome Washer
    </button>
  )
}));

const PIXEL =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

jest.mock("../../../hooks/useResolvedMediaUri", () => ({
  useResolvedMediaUri: () => PIXEL,
  useResolvedThumbnailUri: () => PIXEL
}));

import { useNotificationStore } from "../../../stores/NotificationStore";
import { useStoryboardStore } from "../../../editor_host/storyboard/StoryboardStore";
import StoryboardBeatSheetView from "../../../editor_host/storyboard/StoryboardBeatSheetView";
import {
  beatEntityIds,
  insertMention,
  parseBeatLineMentions,
  syncBeatEntityIds
} from "../../../editor_host/storyboard/beatSheetMentions";

const BOARD_ID = "board-beats-1";

const renderView = (props?: { readOnly?: boolean; onOpenBoard?: () => void }) =>
  render(
    <ThemeProvider theme={mockTheme}>
      <StoryboardBeatSheetView boardId={BOARD_ID} {...props} />
    </ThemeProvider>
  );

describe("parseBeatLineMentions", () => {
  it("highlights plain entity names and {id} tokens with longest match first", () => {
    const segments = parseBeatLineMentions(
      "Woman leans forward in 2 a.m. Laundromat beside {ent-washer}.",
      mockEntities
    );
    expect(
      segments.map((s) =>
        s.kind === "entity" ? `[${s.entity.kind}:${s.entity.name}]` : s.text
      )
    ).toEqual([
      "[character:Woman]",
      " leans forward in ",
      "[location:2 a.m. Laundromat]",
      " beside ",
      "[prop:Chrome Washer]",
      "."
    ]);
  });
});

describe("beat entity ids", () => {
  it("unites the named entities with the known ids tied to the beat", () => {
    const ids = beatEntityIds(
      { line: "Woman waits.", entity_ids: ["ent-washer", "ent-deleted"] },
      mockEntities
    );
    expect([...ids].sort()).toEqual(["ent-washer", "ent-woman"]);
  });

  it("follows the mentions as the line changes and keeps ids it never named", () => {
    const beat = { line: "Woman waits.", entity_ids: ["ent-washer", "ent-woman"] };
    expect(
      syncBeatEntityIds(beat, "Empty 2 a.m. Laundromat.", mockEntities)
    ).toEqual(["ent-washer", "ent-laundromat"]);
  });
});

describe("insertMention", () => {
  const woman = mockEntities[0];

  it.each([
    ["", 0, 0, "Woman", 5],
    ["waits.", 0, 0, "Woman waits.", 6],
    ["Then", 4, 4, "Then Woman", 10],
    ["Then , alone", 5, 5, "Then Woman, alone", 10],
    ["Then SHE waits", 5, 8, "Then Woman waits", 10]
  ])("puts the name into %j at %i-%i", (line, start, end, expected, caret) => {
    expect(insertMention(line, woman, start, end)).toEqual({
      line: expected,
      caret
    });
  });

  it("falls back to the id token for an entity without a name", () => {
    expect(insertMention("", { id: "ent-x", name: " " }, 0, 0).line).toBe(
      "{ent-x}"
    );
  });
});

describe("StoryboardBeatSheetView", () => {
  beforeEach(() => {
    useStoryboardStore.setState({ boards: {} });
    useStoryboardStore.getState().ensureBoard(BOARD_ID);
  });

  it("renders beat rows with cumulative timecodes, inline entity chips, and locked reference cards", () => {
    const store = useStoryboardStore.getState();
    store.setEntityIds(BOARD_ID, ["ent-woman", "ent-laundromat"]);
    store.setBeats(BOARD_ID, [
      {
        id: "b1",
        label: "Hook",
        line: "An ocean wave curls inside the drum.",
        duration_seconds: 2
      },
      {
        id: "b2",
        label: "Setup",
        line: "Woman leans forward on the bench in 2 a.m. Laundromat.",
        duration_seconds: 4
      }
    ]);

    renderView();

    expect(screen.getByText("Beat sheet")).toBeInTheDocument();
    expect(screen.getByText("0:00")).toBeInTheDocument();
    expect(screen.getByText("0:02")).toBeInTheDocument();
    expect(screen.getByText("Hook")).toBeInTheDocument();
    expect(screen.getByText("Setup")).toBeInTheDocument();
    expect(screen.getByTestId("beat-mention-ent-woman")).toHaveTextContent("Woman");
    expect(screen.getByTestId("beat-mention-ent-laundromat")).toHaveTextContent(
      "2 a.m. Laundromat"
    );
    expect(screen.getByTestId("beat-ref-card-ent-woman")).toBeInTheDocument();
    expect(screen.getByTestId("beat-ref-card-ent-laundromat")).toBeInTheDocument();
    expect(screen.getByText("2 locked")).toBeInTheDocument();
  });

  it("adds, edits, and applies beats onto the board as shots", async () => {
    const user = userEvent.setup();
    const onOpenBoard = jest.fn();
    renderView({ onOpenBoard });

    await user.click(screen.getByRole("button", { name: /add first beat/i }));
    const lineInput = screen.getByLabelText(/beat description/i);
    await user.type(lineInput, "Woman watches the washer.");
    await user.click(screen.getByRole("button", { name: /done/i }));

    expect(useStoryboardStore.getState().boards[BOARD_ID].beats).toHaveLength(1);
    expect(useStoryboardStore.getState().boards[BOARD_ID].beats?.[0].line).toBe(
      "Woman watches the washer."
    );

    await user.click(screen.getByRole("button", { name: /add 1 shot to board/i }));
    expect(useStoryboardStore.getState().boards[BOARD_ID].shots).toHaveLength(1);
    expect(useStoryboardStore.getState().boards[BOARD_ID].shots[0].action).toBe(
      "Woman watches the washer."
    );
    expect(onOpenBoard).toHaveBeenCalledTimes(1);
  });

  it("populates an empty beat sheet from existing storyboard shots", async () => {
    const user = userEvent.setup();
    const store = useStoryboardStore.getState();
    const shotId = store.addShot(BOARD_ID);
    expect(shotId).toBeTruthy();
    store.updateShot(BOARD_ID, shotId!, {
      slug: "Opening",
      action: "Wide shot of the laundromat at 2 a.m.",
      duration_seconds: 5
    });

    renderView();

    await user.click(
      screen.getAllByRole("button", { name: /populate from shots/i })[0]
    );

    const beats = useStoryboardStore.getState().boards[BOARD_ID].beats ?? [];
    expect(beats).toHaveLength(1);
    expect(beats[0].label).toBe("Opening");
    expect(beats[0].line).toBe("Wide shot of the laundromat at 2 a.m.");
    expect(beats[0].duration_seconds).toBe(5);
  });

  describe("with a two-beat sheet", () => {
    const beatsNow = () =>
      useStoryboardStore.getState().boards[BOARD_ID].beats ?? [];
    const card = (id: string) => screen.getByTestId(`beat-ref-card-${id}`);
    const cardButton = (id: string) =>
      within(card(id)).getAllByRole("button")[0];
    const row = (index: number) => screen.getByTestId(`beat-row-${index}`);
    const openBeat = async (
      user: ReturnType<typeof userEvent.setup>,
      index: number
    ): Promise<HTMLElement> => {
      await user.click(within(row(index)).getAllByRole("button")[0]);
      return screen.getByLabelText(/beat description/i);
    };

    beforeEach(() => {
      const store = useStoryboardStore.getState();
      store.setEntityIds(BOARD_ID, ["ent-woman", "ent-washer"]);
      store.setBeats(BOARD_ID, [
        {
          id: "b1",
          label: "Hook",
          line: "A wave curls inside the Chrome Washer drum.",
          duration_seconds: 2
        },
        { id: "b2", label: "Setup", line: "Woman leans in.", duration_seconds: 4 }
      ]);
    });

    it("opens from the keyboard, closes on Escape and returns focus to the beat", async () => {
      const user = userEvent.setup();
      renderView();

      const line = within(row(0)).getAllByRole("button")[0];
      act(() => line.focus());
      await user.keyboard("{Enter}");
      expect(screen.getByLabelText(/beat description/i)).toHaveFocus();

      await user.keyboard("{Escape}");
      expect(screen.queryByTestId("beat-editor-0")).not.toBeInTheDocument();
      expect(within(row(0)).getAllByRole("button")[0]).toHaveFocus();
    });

    it("finishes on Enter, keeps Shift+Enter in the line, and adds a beat on Ctrl+Enter", async () => {
      const user = userEvent.setup();
      renderView();

      await openBeat(user, 1);
      await user.keyboard("{Shift>}{Enter}{/Shift}Waits.");
      expect(beatsNow()[1].line).toBe("Woman leans in.\nWaits.");
      await user.keyboard("{Enter}");
      expect(screen.queryByTestId("beat-editor-1")).not.toBeInTheDocument();

      await openBeat(user, 0);
      await user.keyboard("{Control>}{Enter}{/Control}");
      expect(beatsNow().map((beat) => beat.label)).toEqual([
        "Hook",
        "Beat 3",
        "Setup"
      ]);
      expect(screen.getByTestId("beat-editor-1")).toBeInTheDocument();
    });

    it("changes the length with the stepper and the field", async () => {
      const user = userEvent.setup();
      renderView();

      await openBeat(user, 0);
      await user.click(screen.getByRole("button", { name: /one second longer/i }));
      expect(beatsNow()[0].duration_seconds).toBe(3);
      await user.click(screen.getByRole("button", { name: /one second shorter/i }));
      await user.click(screen.getByRole("button", { name: /one second shorter/i }));
      expect(beatsNow()[0].duration_seconds).toBe(1);
      expect(
        screen.getByRole("button", { name: /one second shorter/i })
      ).toBeDisabled();

      const field = screen.getByLabelText(/beat duration in seconds/i);
      await user.clear(field);
      await user.type(field, "7");
      expect(beatsNow()[0].duration_seconds).toBe(7);
    });

    it("inserts a mention at the caret from a chip and from a reference card", async () => {
      const user = userEvent.setup();
      renderView();

      const field = (await openBeat(user, 1)) as HTMLTextAreaElement;
      const pendingFrames: FrameRequestCallback[] = [];
      const frames = jest.spyOn(window, "requestAnimationFrame")
        .mockImplementation((callback) => pendingFrames.push(callback));
      try {
        field.setSelectionRange(15, 15);
        await user.click(screen.getByTestId("beat-insert-ent-washer"));
        expect(beatsNow()[1].line).toBe("Woman leans in. Chrome Washer");
        expect(beatsNow()[1].entity_ids).toEqual(["ent-woman", "ent-washer"]);
        expect(field.selectionStart).toBe(29);
        expect(field).toHaveFocus();
        field.setSelectionRange(0, 5);
      } finally {
        frames.mockRestore();
      }
      // A newer selection must survive any work queued for the next frame.
      act(() => {
        for (const callback of pendingFrames) {
          callback(performance.now());
        }
      });
      expect([field.selectionStart, field.selectionEnd]).toEqual([0, 5]);
      await user.click(cardButton("ent-washer"));
      expect(beatsNow()[1].line).toBe("Chrome Washer leans in. Chrome Washer");
      expect(beatsNow()[1].entity_ids).toEqual(["ent-washer"]);
    });

    it("lights up the references of the beat under the pointer, and the mentions of a card", async () => {
      const user = userEvent.setup();
      renderView();

      await user.hover(row(1));
      expect(card("ent-woman")).toHaveAttribute("data-highlighted");
      expect(card("ent-washer")).not.toHaveAttribute("data-highlighted");

      await user.hover(card("ent-washer"));
      expect(screen.getByTestId("beat-mention-ent-washer")).toHaveAttribute(
        "data-highlighted"
      );
      expect(screen.getByTestId("beat-mention-ent-woman")).not.toHaveAttribute(
        "data-highlighted"
      );

      await user.unhover(card("ent-washer"));
      expect(screen.getByTestId("beat-mention-ent-washer")).not.toHaveAttribute(
        "data-highlighted"
      );
    });

    it("focuses the sheet on a pressed reference until Escape", async () => {
      const user = userEvent.setup();
      renderView();

      await user.click(cardButton("ent-woman"));
      expect(cardButton("ent-woman")).toHaveAttribute("aria-pressed", "true");
      expect(row(0)).toHaveAttribute("data-dimmed");
      expect(row(1)).not.toHaveAttribute("data-dimmed");
      expect(screen.getByText("Woman · 1 beat")).toBeInTheDocument();

      await user.keyboard("{Escape}");
      expect(row(0)).not.toHaveAttribute("data-dimmed");
      expect(screen.getByText("2 beats · 6s")).toBeInTheDocument();
    });

    it("reorders, adds one beat to the board and deletes from the row actions", async () => {
      const user = userEvent.setup();
      const onOpenBoard = jest.fn();
      renderView({ onOpenBoard });

      await user.click(
        within(row(0)).getByRole("button", { name: /move down/i })
      );
      expect(beatsNow().map((beat) => beat.id)).toEqual(["b2", "b1"]);

      await user.click(
        within(row(0)).getByRole("button", { name: /add to board/i })
      );
      const { shots } = useStoryboardStore.getState().boards[BOARD_ID];
      expect(shots).toHaveLength(1);
      expect(beatsNow()[0].shot_id).toBe(shots[0].id);
      expect(beatsNow()[1].shot_id).toBeUndefined();
      expect(onOpenBoard).not.toHaveBeenCalled();
      expect(screen.getByTestId("beat-meta-0")).toHaveTextContent("Shot 1 · 4s");

      await user.click(
        within(row(1)).getByRole("button", { name: /delete beat/i })
      );
      expect(beatsNow().map((beat) => beat.id)).toEqual(["b2"]);

      const notice = useNotificationStore.getState().notifications.at(-1);
      expect(notice?.content).toBe("Deleted beat Hook");
      expect(notice?.action?.label).toBe("Undo");
      await act(async () => {
        await notice?.action?.onClick();
      });
      expect(beatsNow().map((beat) => beat.id)).toEqual(["b2", "b1"]);
    });

    it("names the shot a beat delete removes with it", async () => {
      const user = userEvent.setup();
      renderView();

      await user.click(
        within(row(0)).getByRole("button", { name: /add to board/i })
      );
      await user.click(
        within(row(0)).getByRole("button", { name: /delete beat/i })
      );
      expect(useStoryboardStore.getState().boards[BOARD_ID].shots).toHaveLength(
        0
      );
      expect(
        useNotificationStore.getState().notifications.at(-1)?.content
      ).toBe("Deleted beat Hook and shot 1");
    });

    it("offers Add reference in the empty references panel", async () => {
      const user = userEvent.setup();
      useStoryboardStore.getState().setEntityIds(BOARD_ID, []);
      renderView();

      expect(screen.getByText("No references yet")).toBeInTheDocument();
      const addButtons = screen.getAllByRole("button", {
        name: /add reference/i
      });
      expect(addButtons).toHaveLength(1);
      await user.click(addButtons[0]);
      await user.click(
        await screen.findByRole("button", { name: "Pick Chrome Washer" })
      );
      expect(useStoryboardStore.getState().boards[BOARD_ID].entityIds).toEqual([
        "ent-washer"
      ]);
    });

    it("shows a placeholder for a reference without a picture and removes references", async () => {
      const user = userEvent.setup();
      renderView();

      expect(
        screen.getByTestId("beat-ref-placeholder-ent-washer")
      ).toBeInTheDocument();
      expect(
        screen.queryByTestId("beat-ref-placeholder-ent-woman")
      ).not.toBeInTheDocument();

      await user.click(
        within(card("ent-washer")).getByRole("button", { name: /remove/i })
      );
      expect(useStoryboardStore.getState().boards[BOARD_ID].entityIds).toEqual([
        "ent-woman"
      ]);
    });

    it("holds every edit in read-only mode and still focuses on a reference", async () => {
      const user = userEvent.setup();
      renderView({ readOnly: true });

      expect(within(row(0)).queryAllByRole("button")).toHaveLength(0);
      expect(
        screen.queryByRole("button", { name: /add (beat|reference)/i })
      ).not.toBeInTheDocument();

      await user.click(cardButton("ent-woman"));
      expect(row(0)).toHaveAttribute("data-dimmed");
    });
  });
});
