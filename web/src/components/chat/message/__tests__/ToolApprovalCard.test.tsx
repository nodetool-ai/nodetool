import "@testing-library/jest-dom";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import type { AccountSpendNotice } from "@nodetool-ai/protocol";
import ToolApprovalCard from "../ToolApprovalCard";
import mockTheme from "../../../../__mocks__/themeMock";

const onResolve = jest.fn();

const CODE = "await deleteWorkflows(ids);\nreturn ids.length;";

interface CardProps {
  toolName?: string;
  category?: string;
  message?: string;
  description?: string;
  args?: Record<string, unknown>;
  alwaysAsk?: boolean;
  accountSpendNotice?: AccountSpendNotice;
}

const renderCard = (overrides: CardProps = {}) =>
  render(
    <ThemeProvider theme={mockTheme}>
      <ToolApprovalCard
        approvalId="appr_1"
        toolName={overrides.toolName ?? "execute_code"}
        category={overrides.category ?? "execute"}
        message={overrides.message ?? "Deleting the old workflows"}
        description={
          "description" in overrides
            ? overrides.description
            : "Deletes the 3 archived workflows listed above. They cannot be restored."
        }
        args={
          overrides.args ?? { title: "Deleting the old workflows", risk: "high", code: CODE }
        }
        alwaysAsk={overrides.alwaysAsk}
        accountSpendNotice={overrides.accountSpendNotice}
        onResolve={onResolve}
      />
    </ThemeProvider>
  );

beforeEach(() => {
  onResolve.mockReset();
});

describe("ToolApprovalCard", () => {
  it("asks about the description, not the code", () => {
    renderCard();
    expect(screen.getByText("Run this action?")).toBeInTheDocument();
    expect(
      screen.getByText(/Deletes the 3 archived workflows/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/deleteWorkflows/)).not.toBeInTheDocument();
  });

  it("unfolds the code for whoever wants to read it", async () => {
    const user = userEvent.setup();
    renderCard();
    await user.click(screen.getByText("Show code"));
    expect(screen.getByText(/deleteWorkflows/)).toBeInTheDocument();
  });

  it("falls back to the status message when no description was written", () => {
    renderCard({ description: "" });
    expect(screen.getByText("Deleting the old workflows")).toBeInTheDocument();
  });

  it("keeps the tool identity out of the question it asks", () => {
    renderCard();
    expect(screen.queryByText("high risk")).not.toBeInTheDocument();
    expect(screen.queryByText("execute")).not.toBeInTheDocument();
  });

  it("asks a write call about the change it makes", () => {
    renderCard({
      toolName: "delete_workflow",
      category: "write",
      message: "Deleting workflow wf_1",
      description: "",
      args: { workflow_id: "wf_1" }
    });
    expect(screen.getByText("Make this change?")).toBeInTheDocument();
    expect(screen.getByText("Deleting workflow wf_1")).toBeInTheDocument();
    // No code to fold, so only the arguments are offered.
    expect(screen.queryByText("Show code")).not.toBeInTheDocument();
    expect(screen.getByText("Show arguments")).toBeInTheDocument();
  });

  it("offers no folds for a call with no arguments", () => {
    renderCard({
      toolName: "publish",
      category: "external",
      description: "",
      args: {}
    });
    expect(screen.getByText("Allow this action?")).toBeInTheDocument();
    expect(screen.queryByText("Show code")).not.toBeInTheDocument();
    expect(screen.queryByText("Show arguments")).not.toBeInTheDocument();
  });

  it("reports each decision under the approval id", async () => {
    const user = userEvent.setup();
    renderCard();
    await user.click(screen.getByRole("button", { name: "Allow once" }));
    expect(onResolve).toHaveBeenCalledWith("appr_1", "allow");
    await user.click(screen.getByRole("button", { name: "Always allow" }));
    expect(onResolve).toHaveBeenCalledWith("appr_1", "allow_always");
    await user.click(screen.getByRole("button", { name: "Deny" }));
    expect(onResolve).toHaveBeenCalledWith("appr_1", "deny");
  });

  it("offers no Always allow for a tool that asks every time", () => {
    renderCard({ alwaysAsk: true });
    expect(screen.getByRole("button", { name: "Allow once" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Always allow" })).toBeNull();
  });

  it("states the price and shows the whole prompt for a media generation", () => {
    renderCard({
      toolName: "animate_image",
      category: "write",
      message: "Animating image with fal_ai:wan/v2.6/image-to-video",
      description: undefined,
      args: {
        provider: "fal_ai",
        model: "wan/v2.6/image-to-video",
        prompt: "The fox turns and runs into the fog.",
        duration_seconds: 5,
        resolution: "720p"
      }
    });
    expect(screen.getByText("Estimated cost $0.5")).toBeInTheDocument();
    expect(
      screen.getByText("The fox turns and runs into the fog.")
    ).toBeInTheDocument();
  });

  it("states no price when the catalog has none", () => {
    renderCard({
      toolName: "animate_image",
      category: "write",
      description: undefined,
      args: { provider: "fal_ai", model: "nobody/ships-this", prompt: "A fox." }
    });
    expect(screen.queryByText(/Estimated cost/)).not.toBeInTheDocument();
    expect(screen.getByText("A fox.")).toBeInTheDocument();
  });

  it("renders AccountSpendNoticeBanner for account-billed generations without mixing credits into USD", () => {
    renderCard({
      toolName: "animate_image",
      category: "write",
      description: "Generate a 5s video using your Kling AI account.",
      args: { provider: "kling_mcp", model: "kling-v2", prompt: "A fox runs." },
      accountSpendNotice: {
        service: "Kling AI",
        accountLabel: "studio@example.com",
        requestCount: 1,
        estimate: null,
        balance: { amount: 42, unit: "credits" }
      }
    });

    expect(
      screen.getByText("Billed to your Kling AI account (studio@example.com)")
    ).toBeInTheDocument();
    expect(
      screen.getByText("Cost not published by Kling AI")
    ).toBeInTheDocument();
    expect(screen.getByText("Balance: 42 credits")).toBeInTheDocument();
    expect(screen.queryByText(/\$/)).not.toBeInTheDocument();
  });

  it("renders batch request count on account-billed spend notices (F75)", () => {
    renderCard({
      toolName: "generate_image",
      category: "write",
      description: "Generate 4 images using your Kling AI account.",
      args: { provider: "kling_mcp", model: "kling-v2", num_images: 4 },
      accountSpendNotice: {
        service: "Kling AI",
        accountLabel: "studio@example.com",
        requestCount: 4,
        estimate: { amount: 8, unit: "credits" },
        balance: { amount: 42, unit: "credits" }
      }
    });

    expect(screen.getByText("4 requests")).toBeInTheDocument();
    expect(screen.getByText("Estimated cost: 8 credits")).toBeInTheDocument();
    expect(screen.getByText("Balance: 42 credits")).toBeInTheDocument();
  });
});
