import React from "react";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import mockTheme from "../../__mocks__/themeMock";

const navigate = jest.fn();
const createStoryboard = jest.fn(async () => ({ id: "b9" }));
const createScript = jest.fn(async () => ({ id: "s9" }));
const directScreenplay = jest.fn(async () => undefined);
const assembleTimeline = jest.fn(async () => ({
  sequenceId: "t9",
  warnings: []
}));
const submitCreateBatch = jest.fn(async (_requests?: unknown) => ({
  sent: ["req-1", "req-2", "req-3", "req-4"],
  error: null
}));
const uploadAsset = jest.fn(
  ({ onCompleted }: { onCompleted?: (asset: { id: string }) => void }) => {
    onCompleted?.({ id: "asset-up-1" });
  }
);
let mockSyncState: "loading" | "ready" = "ready";

jest.mock("react-router-dom", () => ({
  __esModule: true,
  useNavigate: () => navigate,
  useLocation: () => ({ pathname: "/studio", state: null })
}));

jest.mock("../StudioShell", () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  )
}));

jest.mock("../../editor_host/storyboard/useStoryboards", () => ({
  __esModule: true,
  useCreateStoryboard: () => ({ mutateAsync: createStoryboard })
}));

jest.mock("../../editor_host/storyboard/useStoryboardServerSync", () => ({
  __esModule: true,
  useStoryboardServerSync: () => mockSyncState
}));

jest.mock("../../editor_host/storyboard/StoryboardGenerationStore", () => ({
  __esModule: true,
  useStoryboardGenerationSubscriptions: () => undefined
}));

jest.mock("../../editor_host/storyboard/useGenerateShot", () => ({
  __esModule: true,
  useGenerateShot: () => ({
    generateKeyframe: jest.fn(async () => undefined)
  })
}));

jest.mock("../../serverState/useEntities", () => ({
  __esModule: true,
  useEntities: () => ({ data: [] })
}));

jest.mock("../../editor_host/storyboard/useDirectScreenplay", () => ({
  __esModule: true,
  useDirectScreenplay: () => ({
    direct: directScreenplay,
    directing: false,
    error: null
  })
}));

jest.mock("../../editor_host/storyboard/useAssembleTimeline", () => ({
  __esModule: true,
  useAssembleTimeline: () => ({
    assemble: assembleTimeline,
    assembling: false,
    error: null
  })
}));

jest.mock("../../editor_host/script/useScripts", () => ({
  __esModule: true,
  useCreateScript: () => ({ mutateAsync: createScript })
}));

jest.mock("../../components/create/submitCreateBatch", () => ({
  __esModule: true,
  submitCreateBatch: (requests: unknown) => submitCreateBatch(requests)
}));

jest.mock("../../serverState/useAssetUpload", () => ({
  __esModule: true,
  useAssetUpload: {
    getState: () => ({
      uploadAsset
    })
  }
}));

import StudioHome from "../StudioHome";
import { useStudioMakeStore } from "../StudioMakeStore";
import { useStoryboardStore } from "../../editor_host/storyboard/StoryboardStore";

const renderHome = () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } }
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider theme={mockTheme}>
        <StudioHome />
      </ThemeProvider>
    </QueryClientProvider>
  );
};

describe("StudioHome", () => {
  beforeEach(() => {
    mockSyncState = "ready";
    navigate.mockReset();
    createStoryboard.mockClear();
    createScript.mockClear();
    directScreenplay.mockClear();
    assembleTimeline.mockClear();
    submitCreateBatch.mockClear();
    uploadAsset.mockClear();
    useStoryboardStore.setState({ boards: {} });
    useStudioMakeStore.getState().reset();
  });

  it("renders the Make prompt composer and four starter examples", () => {
    renderHome();
    expect(screen.getByText("What do you want to make?")).toBeInTheDocument();
    expect(
      screen.getByLabelText("Describe what you want to make")
    ).toBeInTheDocument();
    expect(screen.getByText("A product photo set")).toBeInTheDocument();
    expect(screen.getByText("A short film plan")).toBeInTheDocument();
    expect(screen.getByText("A video for my business")).toBeInTheDocument();
    expect(screen.getByText("Animate my pictures")).toBeInTheDocument();
  });

  it("creates the storyboard with curated models and waits for server sync before directing (F1)", async () => {
    mockSyncState = "loading";
    const user = userEvent.setup();
    const view = renderHome();

    await user.click(screen.getByText("A short film plan"));
    await user.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(createStoryboard).toHaveBeenCalledWith(
        expect.objectContaining({
          document: expect.objectContaining({
            aspectRatio: "9:16",
            directorModel: expect.objectContaining({ id: "nodetool/director" }),
            imageModel: expect.objectContaining({ id: "nodetool/nano-banana" }),
            videoModel: expect.objectContaining({ id: "nodetool/seedance" })
          })
        })
      );
    });
    // Still loading from server: directing must not race initial sync.
    expect(directScreenplay).not.toHaveBeenCalled();

    mockSyncState = "ready";
    view.rerender(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <ThemeProvider theme={mockTheme}>
          <StudioHome />
        </ThemeProvider>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(directScreenplay).toHaveBeenCalledWith("b9", 6);
    });
  });

  it("uploads attached pictures and seeds them as shot keyframes even without text (F2)", async () => {
    const originalCreateObjectURL = URL.createObjectURL;
    URL.createObjectURL = jest.fn(() => "blob:preview-1");
    try {
      const user = userEvent.setup();
      const { container } = renderHome();

      const fileInput = container.querySelector(
        'input[type="file"]'
      ) as HTMLInputElement;
      const file = new File(["img"], "cat.png", { type: "image/png" });
      await user.upload(fileInput, file);

      await user.click(screen.getByRole("button", { name: "Send" }));

      await waitFor(() => {
        expect(uploadAsset).toHaveBeenCalled();
        expect(createStoryboard).toHaveBeenCalledWith(
          expect.objectContaining({
            document: expect.objectContaining({
              brief: expect.any(String),
              shots: [
                expect.objectContaining({
                  status: "keyframe_ready",
                  keyframe: { type: "image", asset_id: "asset-up-1" }
                })
              ]
            })
          })
        );
      });
      // Seeded picture shots must not be overwritten by auto-directing.
      expect(directScreenplay).not.toHaveBeenCalled();
    } finally {
      URL.createObjectURL = originalCreateObjectURL;
    }
  });

  it("accumulates sequential follow-up revisions on the board brief (F3)", async () => {
    const user = userEvent.setup();
    renderHome();

    await user.click(screen.getByText("A short film plan"));
    await user.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(directScreenplay).toHaveBeenCalledWith("b9", 6);
    });

    // Simulate the board synced into StoryboardStore with its initial brief.
    act(() => {
      useStoryboardStore.getState().ensureBoard("b9");
      useStoryboardStore
        .getState()
        .setBrief("b9", "A 30-second video of a fox in the first snow");
    });

    const replyBox = screen.getByLabelText("Ask for a change");
    await user.type(replyBox, "make it winter");
    await user.click(screen.getByRole("button", { name: "Send" }));

    await user.type(replyBox, "add a dog");
    await user.click(screen.getByRole("button", { name: "Send" }));

    const finalBrief = useStoryboardStore.getState().boards["b9"]?.brief ?? "";
    expect(finalBrief).toContain("make it winter");
    expect(finalBrief).toContain("add a dog");
  });

  it("starts a video plan directly without asking about clip length when no format is named", async () => {
    const user = userEvent.setup();
    renderHome();

    await user.click(screen.getByText("A video for my business"));
    await user.click(screen.getByRole("button", { name: "Send" }));

    expect(screen.queryByText("What kind of video?")).not.toBeInTheDocument();
    await waitFor(() => {
      expect(createStoryboard).toHaveBeenCalledWith(
        expect.objectContaining({
          document: expect.objectContaining({
            genre: "30s spot",
            aspectRatio: "16:9"
          })
        })
      );
    });
  });

  it("lets the user pick presets in the composer and forwards them to generation", async () => {
    const user = userEvent.setup();
    renderHome();

    await user.click(screen.getByRole("button", { name: /^Presets$/i }));
    const dialog = await screen.findByRole("dialog");
    const firstOption = within(dialog).getAllByRole("option")[0];
    await user.click(firstOption);
    await user.click(screen.getByRole("button", { name: "Done" }));

    expect(
      await screen.findByRole("button", { name: /Presets \(1\)/i })
    ).toBeInTheDocument();

    await user.click(screen.getByText("A product photo set"));
    await user.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(submitCreateBatch).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({
            provider: "nodetool",
            model: "nodetool/nano-banana",
            preset_ids: expect.arrayContaining([expect.any(String)])
          })
        ])
      );
    });
  });

  it("launches a 4-image batch for picture prompts", async () => {
    const user = userEvent.setup();
    renderHome();

    await user.click(screen.getByText("A product photo set"));
    await user.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(submitCreateBatch).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({
            provider: "nodetool",
            model: "nodetool/nano-banana"
          })
        ])
      );
    });
    expect(await screen.findByText(/4 pictures/i)).toBeInTheDocument();
  });

  it("supports blank storyboard start and opens the storyboard route", async () => {
    const user = userEvent.setup();
    renderHome();

    await user.click(screen.getByRole("button", { name: /New storyboard/i }));

    await waitFor(() => {
      expect(createStoryboard).toHaveBeenCalled();
      expect(navigate).toHaveBeenCalledWith("/studio/storyboard/b9");
    });
  });
});
