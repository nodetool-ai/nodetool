import "@testing-library/jest-dom";
import React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../../__mocks__/themeMock";
import useMediaGenerationStore from "../../../../stores/MediaGenerationStore";
import { EXTERNAL_MCP_CONNECTIONS_QUERY_KEY } from "../../../../hooks/useExternalMcpConnections";
import { providerCreditsQueryKey } from "../../../../serverState/useProviderCredits";
import MediaCostEstimate from "../MediaCostEstimate";

jest.mock("../../../../trpc/client", () => ({
  trpcClient: {
    externalMcp: {
      listConnections: { query: jest.fn(async () => ({ connections: [] })) }
    },
    settings: {
      providerCredits: { query: jest.fn(async () => []) }
    }
  }
}));

const renderEstimate = (
  props: React.ComponentProps<typeof MediaCostEstimate>,
  queryClient?: QueryClient
) => {
  const client =
    queryClient ??
    new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });
  return render(
    <QueryClientProvider client={client}>
      <ThemeProvider theme={mockTheme}>
        <MediaCostEstimate {...props} />
      </ThemeProvider>
    </QueryClientProvider>
  );
};

describe("MediaCostEstimate account-billed spend notices (F75)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("populates connected account label, credit balance, and variation count for Kling AI", async () => {
    const user = userEvent.setup();
    useMediaGenerationStore.setState((state) => ({
      image: {
        ...state.image,
        model: {
          type: "image_model",
          id: "kling-v2",
          name: "Kling v2",
          provider: "kling_mcp",
          path: ""
        },
        variations: 4
      }
    }));

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } }
    });
    queryClient.setQueryData(EXTERNAL_MCP_CONNECTIONS_QUERY_KEY, {
      connections: [
        {
          id: "conn-1",
          user_id: "user-1",
          server_id: "kling_ai",
          resource: "https://kling.ai/mcp",
          issuer: "https://kling.ai/auth",
          client_id: "client-1",
          granted_scopes: ["generation.create"],
          token_type: "Bearer",
          expires_at: null,
          account_ref: "acct-1",
          account_label: "studio@example.com",
          state: "connected",
          generation_enabled: true,
          background_enabled: false,
          row_version: 1,
          created_at: "2026-12-30T00:00:00Z",
          updated_at: "2026-12-30T00:00:00Z"
        }
      ]
    });
    queryClient.setQueryData(providerCreditsQueryKey, [
      {
        provider: "kling_mcp",
        supported: true,
        credit: {
          state: "available",
          remaining: 120,
          unit: "credits",
          source: "balance_endpoint",
          summary: "120 credits remaining",
          checkedAt: Date.now()
        }
      }
    ]);

    renderEstimate({ mode: "image", requests: 1 }, queryClient);

    const label = screen.getByLabelText(
      "Billed to your Kling AI account (studio@example.com). Cost not published by Kling AI"
    );
    expect(label).toHaveTextContent("Cost not published by Kling AI");

    await user.hover(label);
    expect(
      await screen.findByText(
        "Billed to your Kling AI account (studio@example.com)"
      )
    ).toBeInTheDocument();
    expect(screen.getByText("4 requests")).toBeInTheDocument();
    expect(screen.getByText("Balance: 120 credits")).toBeInTheDocument();
  });
});
