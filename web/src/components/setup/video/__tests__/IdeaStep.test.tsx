/**
 * @jest-environment jsdom
 *
 * Step 1 of the video flow. Two claims: an alternative is never offered as a
 * live route with nothing behind it (F5), and footage that arrives with no
 * brief keeps the creator here with what landed named (F10, F30).
 */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import { makeClip } from "@nodetool-ai/timeline";

import mockTheme from "../../../../__mocks__/themeMock";
import { useTimelineStore } from "../../../../editor_host/timeline/TimelineStore";
import type { Asset } from "../../../../stores/ApiTypes";
import { IdeaStep } from "../IdeaStep";

jest.mock("../../../../editor_host/storyboard/useStoryboards", () => ({
  useExampleStoryboards: () => ({ data: [] })
}));
jest.mock("../../../../hooks/useResolvedMediaUri");
jest.mock("../../../../serverState/useEntities", () => ({
  useEntities: () => ({
    data: [{ id: "e1", kind: "prop", name: "The paper boat" }]
  })
}));

const importFiles = jest.fn();
let importing = false;
jest.mock("../../../../editor_host/timeline/hooks/useSetupMediaImport", () => ({
  __esModule: true,
  useSetupMediaImport: () => ({ importFiles, importing })
}));

const asset = (id: string, name: string): Asset =>
  ({ id, name, content_type: "image/png" }) as Asset;

const renderStep = (onStartFromScript?: () => void) =>
  render(
    <ThemeProvider theme={mockTheme}>
      <IdeaStep
        onStartBlank={jest.fn()}
        onStartFromScript={onStartFromScript}
      />
    </ThemeProvider>
  );

beforeEach(() => {
  importFiles.mockReset();
  importing = false;
  useTimelineStore.getState().reset();
  useTimelineStore.getState().setSetup({ stage: "idea", brief: "" });
});

describe("video IdeaStep", () => {
  it("keeps a claim-limit blocker visible while other context fields are edited", async () => {
    renderStep();
    await userEvent.click(
      screen.getByRole("button", { name: "Creative context (optional)" })
    );
    fireEvent.change(screen.getByLabelText("Approved claims"), {
      target: {
        value: Array.from({ length: 65 }, (_, i) => `Claim ${i}`).join("\n")
      }
    });
    fireEvent.blur(screen.getByLabelText("Approved claims"));
    expect(screen.getByRole("alert")).toHaveTextContent("64 claims");
    await userEvent.type(screen.getByLabelText("Objective"), "Demonstrate");
    await userEvent.tab();
    expect(screen.getByRole("alert")).toHaveTextContent("64 claims");
    await userEvent.clear(screen.getByLabelText("Approved claims"));
    await userEvent.tab();
    expect(screen.queryByRole("alert")).toBeNull();
  });
  it("persists optional context and claim lists using canonical names", async () => {
    renderStep();
    await userEvent.click(
      screen.getByRole("button", { name: "Creative context (optional)" })
    );
    await userEvent.type(
      screen.getByLabelText("Product name"),
      "Pocket camera"
    );
    await userEvent.tab();
    await userEvent.type(
      screen.getByLabelText("Approved claims"),
      "Small\nLight"
    );
    await userEvent.tab();
    expect(useTimelineStore.getState().setup?.creative_context).toMatchObject({
      schema_version: 1,
      product_name: "Pocket camera",
      approved_claims: ["Small", "Light"]
    });
    await userEvent.clear(screen.getByLabelText("Product name"));
    await userEvent.tab();
    expect(
      useTimelineStore.getState().setup?.creative_context?.product_name
    ).toBeUndefined();
  });
  // F4: the composer's references and cast travel on the document, and the
  // step says so rather than leaving the creator to guess.
  it("shows the references and entities the composer carried", () => {
    useTimelineStore.getState().setSetup({ stage: "idea", brief: "" });
    useTimelineStore.setState({
      setup: {
        stage: "idea",
        brief: "",
        references: [{ uri: "asset://a1.png", name: "kerb.png" }],
        entityIds: ["e1"],
        creative_context: {
          schema_version: 1,
          reference_bindings: [
            { kind: "product", asset_id: "a1" },
            { kind: "character", asset_id: "entity-ref", entity_id: "e1" }
          ]
        }
      }
    });
    renderStep();
    expect(screen.getByAltText("kerb.png")).toBeInTheDocument();
    expect(screen.getByText("product conditioning")).toBeInTheDocument();
    expect(screen.getByText("The paper boat · character")).toBeInTheDocument();
  });

  it("shows nothing extra when the composer carried nothing", () => {
    renderStep();
    expect(screen.queryByText("From your project screen")).toBeNull();
  });

  it("offers Start from a script as a live route only when one exists (F5)", async () => {
    const start = jest.fn();
    renderStep(start);
    const card = screen.getByRole("button", { name: /Start from a script/ });
    expect(card).not.toHaveAttribute("aria-disabled", "true");
    await userEvent.click(card);
    expect(start).toHaveBeenCalled();
  });

  it("disables Start from a script with a reason when no host takes it (F5)", () => {
    renderStep(undefined);
    expect(
      screen.getByRole("button", { name: /Start from a script/ })
    ).toHaveAttribute("aria-disabled", "true");
  });

  it("holds Start from a script once media is placed, since the hand-off discards it (V3)", async () => {
    const start = jest.fn();
    act(() =>
      useTimelineStore.getState().addClips([
        makeClip({ id: "c1", trackId: "t1", startMs: 0, durationMs: 3000 })
      ])
    );
    renderStep(start);
    const script = screen.getByRole("button", { name: /Start from a script/ });
    expect(script).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(script);
    expect(start).not.toHaveBeenCalled();
    await userEvent.hover(script);
    expect(
      await screen.findByText(/would be left behind/)
    ).toBeInTheDocument();
  });

  it("holds both ways out of the step while media is uploading", async () => {
    importing = true;
    renderStep(jest.fn());
    const blank = screen.getByRole("button", {
      name: /Start with a blank timeline/
    });
    const script = screen.getByRole("button", { name: /Start from a script/ });
    expect(blank).toHaveAttribute("aria-disabled", "true");
    expect(script).toHaveAttribute("aria-disabled", "true");
    await userEvent.hover(blank);
    expect(
      await screen.findByText("Wait for your files to finish uploading")
    ).toBeInTheDocument();
  });

  it("names what landed and what no track takes (F10)", async () => {
    importFiles.mockResolvedValue({
      placed: [asset("a1", "kerb.png")],
      skipped: [asset("a2", "notes.pdf")],
      failed: [],
      advanced: false
    });
    renderStep();
    const input = screen.getByLabelText("Drop your media");
    await userEvent.upload(
      input,
      new File(["x"], "kerb.png", { type: "image/png" })
    );
    await waitFor(() =>
      expect(
        screen.getByText(/Placed 1 file on the timeline/)
      ).toBeInTheDocument()
    );
    expect(screen.getByText(/kerb.png/)).toBeInTheDocument();
    expect(screen.getByText(/No track takes notes.pdf/)).toBeInTheDocument();
    expect(
      screen.getByText(/Say what to make of it above/)
    ).toBeInTheDocument();
  });

  it("imports files dropped on the step, not only picked ones (F30)", async () => {
    importFiles.mockResolvedValue({
      placed: [],
      skipped: [],
      failed: [],
      advanced: true
    });
    const { container } = renderStep();
    const surface = container.firstElementChild as HTMLElement;
    const file = new File(["x"], "hull.mp4", { type: "video/mp4" });
    const dataTransfer = {
      types: ["Files"],
      files: [file]
    } as unknown as DataTransfer;

    fireEvent.drop(surface, { dataTransfer });

    await waitFor(() => expect(importFiles).toHaveBeenCalled());
    expect((importFiles.mock.calls[0][0] as File[])[0].name).toBe("hull.mp4");
  });
  const drop = (surface: HTMLElement, files: File[]) =>
    fireEvent.drop(surface, {
      dataTransfer: { types: ["Files"], files } as unknown as DataTransfer
    });

  it("takes no drop while the step is locked, as during Change flow (V10)", async () => {
    const { container } = render(
      <ThemeProvider theme={mockTheme}>
        <IdeaStep onStartBlank={jest.fn()} readOnly />
      </ThemeProvider>
    );
    const surface = container.firstElementChild as HTMLElement;
    drop(surface, [new File(["x"], "hull.mp4", { type: "video/mp4" })]);
    await act(async () => undefined);
    expect(importFiles).not.toHaveBeenCalled();
  });

  it("names dropped files that are not media instead of dropping them silently", async () => {
    importFiles.mockResolvedValue({
      placed: [asset("a1", "hull.png")],
      skipped: [],
      failed: [],
      advanced: false
    });
    const { container } = renderStep();
    drop(container.firstElementChild as HTMLElement, [
      new File(["x"], "hull.png", { type: "image/png" }),
      new File(["x"], "notes.pdf", { type: "application/pdf" })
    ]);

    await waitFor(() =>
      expect(screen.getByText(/No track takes notes.pdf/)).toBeInTheDocument()
    );
    expect((importFiles.mock.calls[0][0] as File[]).map((f) => f.name)).toEqual(
      ["hull.png"]
    );
  });

  it("ignores a second drop while the first is still uploading", async () => {
    let finish: (value: unknown) => void = () => undefined;
    importFiles.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    const { container } = renderStep();
    const surface = container.firstElementChild as HTMLElement;
    drop(surface, [new File(["x"], "one.png", { type: "image/png" })]);
    drop(surface, [new File(["x"], "two.png", { type: "image/png" })]);

    expect(importFiles).toHaveBeenCalledTimes(1);
    expect(
      await screen.findByText(/Wait for the current upload to finish/)
    ).toBeInTheDocument();
    finish({ placed: [], skipped: [], failed: [], advanced: false });
  });

  it("lists a file that did not upload beside the ones that did", async () => {
    importFiles.mockResolvedValue({
      placed: [asset("a1", "kerb.png")],
      skipped: [],
      failed: [{ name: "broken.png", reason: "Upload rejected" }],
      advanced: false
    });
    renderStep();
    await userEvent.upload(screen.getByLabelText("Drop your media"), [
      new File(["x"], "kerb.png", { type: "image/png" }),
      new File(["x"], "broken.png", { type: "image/png" })
    ]);

    expect(
      await screen.findByText("broken.png did not upload: Upload rejected")
    ).toBeInTheDocument();
    expect(screen.getByText(/Placed 1 file on the timeline/)).toBeInTheDocument();
    // A failed upload reaches the bug-report dialog (V4).
    expect(screen.getByRole("button", { name: "Report" })).toBeInTheDocument();
  });

  it("offers Report when the import failed, not for a drop hint (V4)", async () => {
    importFiles.mockRejectedValue(new Error("Storage is full"));
    const { container } = renderStep();
    drop(container.firstElementChild as HTMLElement, [
      new File(["x"], "notes.pdf", { type: "application/pdf" })
    ]);
    expect(await screen.findByText(/No track takes notes.pdf/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Report" })).toBeNull();

    await userEvent.upload(screen.getByLabelText("Drop your media"), [
      new File(["x"], "kerb.png", { type: "image/png" })
    ]);
    expect(await screen.findByText("Storage is full")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Report" })).toBeInTheDocument();
  });
});
