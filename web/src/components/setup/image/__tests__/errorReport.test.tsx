/**
 * @jest-environment jsdom
 *
 * Every failure the image flow shows carries Report, so a creator who reads
 * it has somewhere to send it.
 */
import { ThemeRoot } from "@nodetool-ai/ui";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

jest.mock("../../../../serverState/useEntities", () => ({
  useEntities: () => ({ data: [], isLoading: false })
}));

import { IdeaStep } from "../IdeaStep";
import { ReviewStep } from "../ReviewStep";
import type { UploadFirstLayerResult } from "../../../../editor_host/sketch/hooks/useUploadFirstLayer";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } }
});

describe("image flow failures", () => {
  it("offers Report beside a failed Re-refine", () => {
    render(
      <QueryClientProvider client={queryClient}>
        <ThemeRoot>
          <ReviewStep
            onReRefine={jest.fn()}
            refining={false}
            error="The model did not return a brief. Try again."
          />
        </ThemeRoot>
      </QueryClientProvider>
    );
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Report" })).toBeTruthy();
  });

  it("offers Report when an upload fails", () => {
    const upload = {
      uploadFirstLayer: jest.fn(),
      uploading: false,
      error: "The file could not be uploaded.",
      clearError: jest.fn(),
      cancel: jest.fn()
    } as unknown as UploadFirstLayerResult;
    render(
      <ThemeRoot>
        <IdeaStep
          onStartBlank={jest.fn()}
          upload={upload}
          look={{ availability: "ready" } as never}
        />
      </ThemeRoot>
    );
    expect(screen.getByText("The file could not be uploaded.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Report" })).toBeTruthy();
  });
});
