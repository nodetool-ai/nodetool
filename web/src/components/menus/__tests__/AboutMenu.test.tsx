/**
 * Tests for AboutMenu component
 *
 * Tests cover:
 * - Browser fallback view (non-Electron)
 * - Links section
 * - Accessibility
 * - Component rendering
 */

import React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";
import AboutMenu from "../AboutMenu";

// Mock MUI components
jest.mock("@mui/material", () => ({
  ...jest.requireActual("@mui/material"),
  CircularProgress: () => <div data-testid="CircularProgress" />,
  Typography: ({ children, ...props }: React.ComponentProps<"span">) => <span {...props}>{children}</span>,
  Box: ({ children, ...props }: React.ComponentProps<"div">) => <div {...props}>{children}</div>,
  Chip: ({ children, ...props }: React.ComponentProps<"span">) => <span data-testid="Chip" {...props}>{children}</span>,
}));

// Mock UI primitives
jest.mock("../../ui_primitives", () => ({
  SPACING: jest.requireActual("../../ui_primitives/spacing").SPACING,
  GAP: jest.requireActual("../../ui_primitives/spacing").GAP,
  PADDING: jest.requireActual("../../ui_primitives/spacing").PADDING,
  getSpacingPx: jest.requireActual("../../ui_primitives/spacing").getSpacingPx,
  FlexRow: ({ children, ...props }: React.ComponentProps<"div">) => <div data-testid="FlexRow" {...props}>{children}</div>,
  FlexColumn: ({ children, ...props }: React.ComponentProps<"div">) => <div data-testid="FlexColumn" {...props}>{children}</div>,
  Card: ({ children, ...props }: React.ComponentProps<"div">) => <div data-testid="Card" {...props}>{children}</div>,
  Text: ({ children, ...props }: React.ComponentProps<"span">) => <span data-testid="Text" {...props}>{children}</span>,
  Caption: ({ children, ...props }: React.ComponentProps<"span">) => <span data-testid="Caption" {...props}>{children}</span>,
  LoadingSpinner: (props: React.ComponentProps<"div">) => <div data-testid="LoadingSpinner" {...props} />,
  Chip: ({ children, ...props }: React.ComponentProps<"span">) => <span data-testid="UIPrimitiveChip" {...props}>{children}</span>,
  CopyButton: ({ tooltip, value }: { tooltip?: string; value: unknown }) => (
    <button type="button" aria-label={tooltip ?? "Copy"} data-value={String(value)}>
      Copy
    </button>
  ),
  EditorButton: ({
    children,
    onClick,
    startIcon: _startIcon,
    variant: _variant,
    color: _color,
    size: _size,
    ...props
  }: React.ComponentProps<"button"> & {
    startIcon?: React.ReactNode;
    variant?: string;
    color?: string;
    size?: string;
  }) => (
    <button type="button" onClick={onClick} {...props}>
      {children}
    </button>
  ),
  TextLink: ({
    children,
    external,
    href
  }: {
    children: React.ReactNode;
    external?: boolean;
    href?: string;
  }) => (
    <a
      href={href}
      target={external ? "_blank" : undefined}
      rel={external ? "noopener noreferrer" : undefined}
    >
      {children}
    </a>
  ),
  Box: ({ children, ...props }: React.ComponentProps<"div">) => <div {...props}>{children}</div>
}));

// Mock stores
const mockAddNotification = jest.fn();
jest.mock("../../../stores/NotificationStore", () => ({
  useNotificationStore: jest.fn(
    (selector?: (state: { addNotification: jest.Mock }) => unknown) => {
      const state = { addNotification: mockAddNotification };
      return typeof selector === "function" ? selector(state) : state;
    }
  )
}));

// Mock as browser environment (default)
jest.mock("../../../lib/env", () => ({
  isElectron: false
}));

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <ThemeProvider theme={mockTheme}>{children}</ThemeProvider>
);

describe("AboutMenu", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("Browser Environment Rendering", () => {
    it("should render without crashing", () => {
      const { container } = render(<AboutMenu />, { wrapper });
      expect(container).toBeInTheDocument();
    });

    it("should render application section", () => {
      render(<AboutMenu />, { wrapper });

      expect(screen.getByText("Application")).toBeInTheDocument();
    });

    it("should render operating system section", () => {
      render(<AboutMenu />, { wrapper });

      expect(screen.getByText("Operating system")).toBeInTheDocument();
      expect(screen.getByText("Platform")).toBeInTheDocument();
      expect(screen.getByText("User agent")).toBeInTheDocument();
    });

    it("should display platform value", () => {
      render(<AboutMenu />, { wrapper });

      // Platform might appear multiple times, check that at least one exists
      const platformElements = screen.getAllByText(navigator.platform);
      expect(platformElements.length).toBeGreaterThan(0);
    });

    it("should display user agent value", () => {
      render(<AboutMenu />, { wrapper });

      // User agent might appear multiple times, check that at least one exists
      const userAgentElements = screen.getAllByText(navigator.userAgent);
      expect(userAgentElements.length).toBeGreaterThan(0);
    });

    it("should render links section", () => {
      render(<AboutMenu />, { wrapper });

      expect(screen.getByText("Links")).toBeInTheDocument();
    });

    it("should not show Electron-only sections in browser", () => {
      render(<AboutMenu />, { wrapper });

      expect(screen.queryByText("Installation paths")).not.toBeInTheDocument();
      expect(screen.queryByText("Features & versions")).not.toBeInTheDocument();
    });
  });

  describe("Links Section", () => {
    it("should render GitHub Repository link with correct attributes", () => {
      render(<AboutMenu />, { wrapper });

      const link = screen.getByText("GitHub repository").closest("a");
      expect(link).toHaveAttribute("href", "https://github.com/nodetool-ai/nodetool");
      expect(link).toHaveAttribute("target", "_blank");
      expect(link).toHaveAttribute("rel", "noopener noreferrer");
    });

    it("should not render the removed NodeTool forum link", () => {
      render(<AboutMenu />, { wrapper });

      expect(screen.queryByText(/forum/i)).not.toBeInTheDocument();
      const hrefs = screen
        .getAllByRole("link")
        .map((el) => el.getAttribute("href"));
      expect(hrefs).not.toContain("https://forum.nodetool.ai");
    });

    it("should render Website link with correct attributes", () => {
      render(<AboutMenu />, { wrapper });

      const link = screen.getByText("Website").closest("a");
      expect(link).toHaveAttribute("href", "https://nodetool.ai");
      expect(link).toHaveAttribute("target", "_blank");
      expect(link).toHaveAttribute("rel", "noopener noreferrer");
    });
  });

  describe("Accessibility", () => {
    it("should render links with accessible names", () => {
      render(<AboutMenu />, { wrapper });

      expect(screen.getByRole("link", { name: "GitHub repository" })).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Discord community" })).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Website" })).toBeInTheDocument();
    });

    it("should render main section headings with settings-heading class and IDs", () => {
      render(<AboutMenu />, { wrapper });

      for (const [text, id] of [
        ["Application", "application"],
        ["Operating system", "operating-system"],
        ["Links", "links"]
      ] as const) {
        const heading = screen.getByText(text);
        expect(heading).toBeInTheDocument();
        expect(heading).toHaveAttribute("id", id);
        expect(heading).toHaveClass("settings-heading");
      }
    });

    it("should render an accessible CopyButton for copyable fields", () => {
      render(<AboutMenu />, { wrapper });

      expect(
        screen.getByRole("button", { name: "Copy Git commit" })
      ).toBeInTheDocument();
    });

    it("should render a Copy system details button in browser mode and copy diagnostics", async () => {
      const user = userEvent.setup();
      const writeText = jest.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText },
        configurable: true
      });

      render(<AboutMenu />, { wrapper });

      const copyDetailsButton = screen.getByRole("button", {
        name: "Copy system details"
      });
      expect(copyDetailsButton).toBeInTheDocument();
      await user.click(copyDetailsButton);
      expect(writeText).toHaveBeenCalledWith(
        expect.stringContaining("NodeTool System Details")
      );
      expect(writeText).toHaveBeenCalledWith(
        expect.stringContaining("Platform:")
      );
    });
  });

  describe("Component Stability", () => {
    it("should render consistently across rerenders", () => {
      const { rerender } = render(<AboutMenu />, { wrapper });

      expect(screen.getByText("Application")).toBeInTheDocument();

      rerender(<ThemeProvider theme={mockTheme}><AboutMenu /></ThemeProvider>);

      expect(screen.getByText("Application")).toBeInTheDocument();
      expect(screen.getByText("Operating system")).toBeInTheDocument();
      expect(screen.getByText("Links")).toBeInTheDocument();
    });

    it("should contain expected main sections", () => {
      render(<AboutMenu />, { wrapper });

      expect(screen.getByText("Application")).toBeInTheDocument();
      expect(screen.getByText("Operating system")).toBeInTheDocument();
      expect(screen.getByText("Links")).toBeInTheDocument();
      expect(screen.getByText("GitHub repository")).toBeInTheDocument();
      expect(screen.getByText("Discord community")).toBeInTheDocument();
      expect(screen.getByText("Website")).toBeInTheDocument();
    });
  });
});
