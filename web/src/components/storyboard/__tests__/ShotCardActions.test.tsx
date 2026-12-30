/**
 * The card's own actions against the real storyboard store — criteria 11 and
 * 15: duplicate, delete, download, and an upload that adds
 * a still without replacing the one already selected.
 */
import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import type { ImageRef, Shot } from "@nodetool-ai/protocol";
import mockTheme from "../../../__mocks__/themeMock";

// Media sources resolve through TanStack Query; this suite renders no
// QueryClientProvider, so use the manual mock.
jest.mock("../../../hooks/useResolvedMediaUri");
jest.mock("../../../hooks/assets/useAssetsForLocators");

jest.mock("../../assets/AssetViewer", () => ({
  __esModule: true,
  default: () => <div data-testid="asset-viewer" />
}));

jest.mock("../../../trpc/client", () => ({
  trpc: { scripts: { get: { useQuery: () => ({ data: undefined }) } } },
  trpcClient: {}
}));

jest.mock("../../../serverState/useEntities", () => ({
  useEntities: () => ({ data: [] })
}));

type UploadCall = {
  file: File;
  onCompleted?: (asset: { id: string }) => void;
  onFailed?: (error: string) => void;
};
const mockUploadAsset = jest.fn<void, [UploadCall]>();
jest.mock("../../../serverState/useAssetUpload", () => ({
  useAssetUpload: (selector: (state: unknown) => unknown) =>
    selector({ uploadAsset: mockUploadAsset })
}));

jest.mock("../../../editor_host/storyboard/useGenerateShot", () => ({
  useGenerateShot: () => ({
    generateKeyframe: jest.fn(async () => undefined),
    generateClip: jest.fn(async () => undefined),
    generateRevisedClip: jest.fn(async () => undefined),
    retryFailedRequest: jest.fn(async () => undefined)
  })
}));

import ShotCard from "../../../editor_host/storyboard/ShotCard";
import { useStoryboardStore } from "../../../editor_host/storyboard/StoryboardStore";

const BOARD = "board-actions";

const image = (n: number): ImageRef => ({
  type: "image",
  uri: `asset://img-${n}`,
  asset_id: `img-${n}`
});

const seedShot = (overrides: Partial<Shot> = {}): Shot => {
  const shot: Shot = {
    type: "shot",
    id: "shot-1",
    index: 0,
    slug: "Opening",
    action: "A lighthouse at dusk",
    status: "planned",
    ...overrides
  };
  const store = useStoryboardStore.getState();
  store.ensureBoard(BOARD);
  store.upsertShot(BOARD, shot);
  return shot;
};

const shotsOnBoard = (): Shot[] =>
  useStoryboardStore.getState().boards[BOARD]?.shots ?? [];

const currentShot = (id = "shot-1"): Shot | undefined =>
  shotsOnBoard().find((s) => s.id === id);

const renderCard = (
  shot: Shot,
  props: Partial<React.ComponentProps<typeof ShotCard>> = {}
) =>
  render(
    <ThemeProvider theme={mockTheme}>
      <ShotCard boardId={BOARD} shot={shot} onEdit={onEdit} {...props} />
    </ThemeProvider>
  );

const onEdit = jest.fn();

beforeEach(() => {
  onEdit.mockClear();
  mockUploadAsset.mockReset();
});

afterEach(() => {
  useStoryboardStore.getState().removeBoard(BOARD);
});

const openShotActions = async (): Promise<void> => {
  await userEvent.click(screen.getByRole("button", { name: "Shot actions" }));
};

describe("ShotCard hover toolbar (criterion 11)", () => {
  it("duplicates the shot after the source, without its script link", async () => {
    const onSelect = jest.fn();
    const shot = seedShot({
      dialogue: "Say it again",
      duration_seconds: 4,
      duration_source: "audio",
      script_line_ids: ["line-1"],
      script_text_snapshot: "Say it again",
      covered_by: { shot_id: "shot-9", start_seconds: 0 }
    });
    renderCard(shot, { onSelect });

    await openShotActions();
    await userEvent.click(
      screen.getByRole("menuitem", { name: "Duplicate shot" })
    );

    const shots = shotsOnBoard();
    expect(shots).toHaveLength(2);
    expect(shots[0].id).toBe("shot-1");
    const copy = shots[1];
    expect(copy.action).toBe("A lighthouse at dusk");
    expect(copy.duration_source).toBe("manual");
    expect(copy.script_line_ids).toBeUndefined();
    expect(copy.script_text_snapshot).toBeUndefined();
    expect(copy.covered_by).toBeUndefined();
    // The toolbar is its own action, not a way of selecting the card.
    expect(onSelect).not.toHaveBeenCalled();
  });

  // Study 11: two of three people looked in this menu for a reorder before
  // they found the drag grip, and one never saw the grip on a tall card.
  it("moves the shot one place later, and not earlier from the start", async () => {
    const shot = seedShot();
    seedShot({ id: "shot-2", index: 1, slug: "Second" });
    renderCard(shot);

    await openShotActions();
    expect(
      screen.getByRole("menuitem", { name: "Move earlier" })
    ).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(screen.getByRole("menuitem", { name: "Move later" }));

    expect(
      [...shotsOnBoard()].sort((a, b) => a.index - b.index).map((s) => s.id)
    ).toEqual(["shot-2", "shot-1"]);
  });

  it("offers no move on a board with one shot", async () => {
    renderCard(seedShot());

    await openShotActions();
    expect(
      screen.queryByRole("menuitem", { name: "Move later" })
    ).not.toBeInTheDocument();
  });

  it("asks once before deleting, and removes the shot on that one confirm", async () => {
    const shot = seedShot();
    renderCard(shot);

    await openShotActions();
    await userEvent.click(screen.getByRole("menuitem", { name: "Delete shot" }));
    expect(currentShot()).toBeDefined();

    await userEvent.click(screen.getByRole("button", { name: "Delete" }));

    expect(currentShot()).toBeUndefined();
    // One confirm, not a chain: nothing is left asking.
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    );
  });

  it("keeps the shot when the confirm is dismissed", async () => {
    const shot = seedShot();
    renderCard(shot);

    await openShotActions();
    await userEvent.click(screen.getByRole("menuitem", { name: "Delete shot" }));
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(currentShot()).toBeDefined();
  });

  it("saves the still through its resolved URL, never the locator", async () => {
    const clicked: HTMLAnchorElement[] = [];
    const clickSpy = jest
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function mockClick(this: HTMLAnchorElement) {
        clicked.push(this);
      });
    // The blob path needs a real network; the raw-URL fallback is what a
    // refused fetch takes, and it carries the same resolved URL.
    const realFetch = globalThis.fetch;
    // SAFETY: the fetch double only rejects, which is all the download fallback sees.
    globalThis.fetch = jest
      .fn()
      .mockRejectedValue(new Error("offline")) as unknown as typeof fetch;
    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});

    const shot = seedShot({ status: "keyframe_ready", keyframe: image(9) });
    renderCard(shot);

    await openShotActions();
    await userEvent.click(
      screen.getByRole("menuitem", { name: "Download still" })
    );

    await waitFor(() => expect(clicked).toHaveLength(1));
    expect(clicked[0].href).toBe("https://assets.test/img-9");
    expect(clicked[0].download).toBe("shot-01-still.png");

    clickSpy.mockRestore();
    globalThis.fetch = realFetch;
    warnSpy.mockRestore();
  });

  it("offers no duplicate or delete on a read-only board", async () => {
    renderCard(seedShot({ status: "keyframe_ready", keyframe: image(3) }), {
      readOnly: true
    });
    await openShotActions();
    expect(
      screen.getByRole("menuitem", { name: "Download still" })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: "Duplicate shot" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: "Delete shot" })
    ).not.toBeInTheDocument();
  });

  it("offers a shot without media no send or download", async () => {
    renderCard(seedShot());
    await openShotActions();
    expect(
      screen.queryByRole("menuitem", { name: "Send to workflow…" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: /Download/ })
    ).not.toBeInTheDocument();
  });

  it("offers a rendered still to a workflow, without selecting the card", async () => {
    const onSelect = jest.fn();
    renderCard(seedShot({ status: "keyframe_ready", keyframe: image(4) }), {
      onSelect
    });
    await openShotActions();
    expect(
      screen.getByRole("menuitem", { name: "Send to workflow…" })
    ).toBeInTheDocument();
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe("ShotCard edit affordances", () => {
  it("shows 3 compact hover actions (contextual render, Edit, ⋮) without duplicating them in the menu", async () => {
    renderCard(seedShot());

    const toolbar = screen.getByTestId("shot-hover-toolbar");
    expect(screen.queryByTestId("shot-card-footer")).not.toBeInTheDocument();
    for (const name of ["Generate still", "Edit shot", "Shot actions"]) {
      expect(toolbar).toContainElement(screen.getByRole("button", { name }));
    }
    expect(
      screen.queryByRole("button", { name: "Render clip" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Iterate" })
    ).not.toBeInTheDocument();

    await openShotActions();
    // Generate still is inline, so the menu offers Render clip without duplicating Render still.
    expect(
      screen.queryByRole("menuitem", { name: "Render still…" })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: "Render clip…" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: "Upload still" })
    ).toBeInTheDocument();
    // No generation record on this shot -> Open as workflow stays hidden.
    expect(
      screen.queryByRole("menuitem", { name: "Open as workflow" })
    ).not.toBeInTheDocument();
  });

  it("switches the contextual inline button to Render clip once a still exists and reveals Open as workflow only with a generation record", async () => {
    renderCard(
      seedShot({
        status: "keyframe_ready",
        keyframe: {
          ...image(4),
          render_inputs: {
            kind: "keyframe",
            prompt_hash: "abc",
            model: "flux",
            aspect_ratio: "16:9",
            style_entity_id: null,
            reference_asset_ids: [],
            recorded_at: "2026-01-01T00:00:00.000Z",
            generation: {
              mode: "image",
              provider: "fal",
              prompt: "Wide sunrise over harbor",
              params: {}
            }
          }
        }
      }),
      { onPlay: jest.fn() }
    );

    expect(
      screen.getByRole("button", { name: "Render clip" })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Generate still" })
    ).not.toBeInTheDocument();

    await openShotActions();
    expect(
      screen.getByRole("menuitem", { name: "Render still…" })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: "Render clip…" })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: "Play" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: "Open as workflow" })
    ).toBeInTheDocument();
  });

  it("asks for the fields from Edit, without selecting the card", async () => {
    const onSelect = jest.fn();
    renderCard(seedShot(), { onSelect });

    await userEvent.click(screen.getByRole("button", { name: "Edit shot" }));
    expect(onEdit).toHaveBeenCalledWith("shot-1", "fields");
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("hides Edit when the board offers no editor", () => {
    renderCard(seedShot({ dialogue: "Keep it lit." }), { onEdit: undefined });
    expect(
      screen.queryByRole("button", { name: "Edit shot" })
    ).not.toBeInTheDocument();
  });

  it("does not show a separate dialogue button", () => {
    renderCard(seedShot({ dialogue: "Keep it lit." }));
    expect(
      screen.queryByRole("button", { name: "Edit dialogue" })
    ).not.toBeInTheDocument();
  });

  it("shows Shot N · duration caption cleanly without repeating the scene header", () => {
    renderCard(seedShot(), {
      caption: "Shot 3",
      durationSeconds: 5,
      onSelect: jest.fn()
    });
    expect(screen.getByText("Shot 3")).toBeInTheDocument();
    expect(screen.getByTestId("shot-card-duration")).toHaveTextContent("5s");
  });
});

describe("ShotCard upload (criterion 15)", () => {
  it("adds the uploaded image as a candidate without changing current media", async () => {
    const shot = seedShot({
      status: "keyframe_ready",
      keyframe: image(1),
      keyframe_versions: [image(1)]
    });
    renderCard(shot);

    // SAFETY: the card renders a hidden file input.
    const input = document.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    await userEvent.upload(
      input,
      new File(["bytes"], "still.png", { type: "image/png" })
    );

    expect(mockUploadAsset).toHaveBeenCalledTimes(1);
    const call = mockUploadAsset.mock.calls[0][0];
    expect(call.file.name).toBe("still.png");

    call.onCompleted?.({ id: "img-2" });

    const updated = currentShot();
    expect(updated?.keyframe_versions).toEqual([
      image(1),
      { type: "image", uri: "asset://img-2", asset_id: "img-2" }
    ]);
    expect(updated?.keyframe?.asset_id).toBe("img-1");
  });

  it.each(["planned", "failed"] as const)(
    "makes the upload the still of a %s shot that has none",
    async (status) => {
      const shot = seedShot({ status });
      renderCard(shot);

      // SAFETY: the card renders a hidden file input.
      const input = document.querySelector(
        'input[type="file"]'
      ) as HTMLInputElement;
      await userEvent.upload(
        input,
        new File(["bytes"], "still.png", { type: "image/png" })
      );
      mockUploadAsset.mock.calls[0][0].onCompleted?.({ id: "img-2" });

      const uploaded = { type: "image", uri: "asset://img-2", asset_id: "img-2" };
      expect(currentShot()).toMatchObject({
        keyframe: uploaded,
        keyframe_versions: [uploaded],
        status: "keyframe_ready"
      });
    }
  );

  it("shows a Stop generation button while generating and settles the shot on click", async () => {
    const shot = seedShot({ status: "keyframe_generating" });
    renderCard(shot);

    const stopBtn = screen.getByRole("button", { name: "Stop generation" });
    await userEvent.click(stopBtn);

    expect(currentShot()?.status).toBe("planned");
  });
});
