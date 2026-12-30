import { ThemeRoot } from "@nodetool-ai/ui";
import React from "react";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import OutputRenderer from "../OutputRenderer";

jest.mock("../../../trpc/client", () => {
  const idle = { useQuery: () => ({ data: undefined, isLoading: false }) };
  return {
    trpc: {
      sketch: { get: idle },
      timeline: { get: idle },
      storage: { signUrl: idle }
    }
  };
});

const renderOutput = (value: unknown) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ThemeRoot>
        <OutputRenderer value={value} showTextActions={false} />
      </ThemeRoot>
    </QueryClientProvider>
  );

describe("OutputRenderer text refs", () => {
  it("shows the text of a reloaded text generation, not the ref JSON", () => {
    // Shape `assetToOutputValue` builds for a saved `text/plain` generation,
    // which a Preview node shows after reload.
    const { container } = renderOutput({
      type: "text",
      text: "I told my calendar I needed a break.",
      uri: "https://storage.example/nodetool-assets/abc.txt?token=t"
    });

    expect(
      screen.getByText("I told my calendar I needed a break.")
    ).toBeInTheDocument();
    expect(container.textContent).not.toContain("uri");
    expect(container.textContent).not.toContain("token=");
  });

  it("shows the data of a TextRef", () => {
    const { container } = renderOutput({ type: "text", data: "inline body" });

    expect(screen.getByText("inline body")).toBeInTheDocument();
    expect(container.textContent).not.toContain('"type"');
  });
});
