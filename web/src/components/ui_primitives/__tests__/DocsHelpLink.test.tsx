import { ThemeRoot } from "@nodetool-ai/ui";
import React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DocsHelpLink } from "../DocsHelpLink";
import { DOCS_BASE_URL, DOCS_PATHS } from "../../../config/docsLinks";

const renderWithTheme = (component: React.ReactElement) =>
  render(<ThemeRoot>{component}</ThemeRoot>);

describe("DocsHelpLink", () => {
  it("links to the topic's documentation page in a new tab", () => {
    renderWithTheme(<DocsHelpLink topic="workflows" label="Workflows" />);

    const link = screen.getByRole("link", {
      name: "Workflows documentation"
    });
    expect(link).toHaveAttribute(
      "href",
      `${DOCS_BASE_URL}/${DOCS_PATHS.workflows}`
    );
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", expect.stringContaining("noopener"));
  });

  it("names the surface it explains in its accessible label", () => {
    renderWithTheme(<DocsHelpLink topic="assets" label="Assets" />);

    expect(
      screen.getByRole("link", { name: "Assets documentation" })
    ).toBeInTheDocument();
  });

  it("can render an explicit external-link action", () => {
    renderWithTheme(
      <DocsHelpLink
        topic="workflows"
        label="Workflows"
        variant="label"
      />
    );

    const link = screen.getByRole("link", {
      name: "Workflows documentation"
    });
    expect(link).toBeInTheDocument();
    expect(link).not.toHaveTextContent("OPEN DOCUMENTATION");
    // label variant now shows just the external-link icon
    expect(link.querySelector("svg")).toBeInTheDocument();
  });

  it("keeps the documentation link in the keyboard tab order", async () => {
    const user = userEvent.setup();
    renderWithTheme(<DocsHelpLink topic="assets" label="Assets" />);

    await user.tab();

    expect(
      screen.getByRole("link", { name: "Assets documentation" })
    ).toHaveFocus();
  });
});
