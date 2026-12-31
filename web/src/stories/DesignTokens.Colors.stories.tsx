import type { Meta, StoryObj } from "@storybook/react-vite";
import { Box } from "../components/ui_primitives";

/**
 * Palette swatches read straight off the active theme CSS variables, so this
 * page shows any palette change (light or dark).
 */
const PALETTE_SWATCHES = [
  { label: "primary", color: "var(--nt-color-primary)" },
  { label: "secondary", color: "var(--nt-color-secondary)" },
  { label: "error", color: "var(--nt-color-error)" },
  { label: "warning", color: "var(--nt-color-warning)" },
  { label: "info", color: "var(--nt-color-info)" },
  { label: "success", color: "var(--nt-color-success)" }
] as const;

const SURFACE_SWATCHES = [
  { label: "background.default", color: "var(--nt-color-bg)" },
  { label: "background.paper", color: "var(--nt-color-surface)" },
  { label: "text.primary", color: "var(--nt-color-text)" },
  { label: "text.secondary", color: "var(--nt-color-text-secondary)" },
  { label: "divider", color: "var(--nt-color-divider)" }
] as const;

const Swatch = ({ label, color }: { label: string; color: string }) => (
  <Box
    style={{
      display: "flex",
      flexDirection: "column",
      gap: 2,
      width: 140
    }}
  >
    <Box
      style={{
        height: 56,
        borderRadius: "var(--rounded-md)",
        backgroundColor: color,
        border: "1px solid var(--nt-color-divider)"
      }}
    />
    <Box style={{ fontSize: "var(--fontSizeSmaller)", fontFamily: "var(--fontFamily2)" }}>
      {label}
    </Box>
    <Box
      style={{
        fontSize: "var(--fontSizeSmaller)",
        fontFamily: "var(--fontFamily2)",
        opacity: 0.6
      }}
    >
      {color}
    </Box>
  </Box>
);

const ColorPalette = () => (
  <Box style={{ display: "flex", flexDirection: "column", gap: 16 }}>
    <Box>
      <Box
        style={{
          fontFamily: "var(--fontFamily1)",
          fontSize: "var(--fontSizeSmall)",
          fontWeight: 600,
          marginBottom: 4
        }}
      >
        Semantic roles
      </Box>
      <Box style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {PALETTE_SWATCHES.map((swatch) => (
          <Swatch key={swatch.label} label={swatch.label} color={swatch.color} />
        ))}
      </Box>
    </Box>
    <Box>
      <Box
        style={{
          fontFamily: "var(--fontFamily1)",
          fontSize: "var(--fontSizeSmall)",
          fontWeight: 600,
          marginBottom: 4
        }}
      >
        Surfaces & text
      </Box>
      <Box style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {SURFACE_SWATCHES.map((swatch) => (
          <Swatch key={swatch.label} label={swatch.label} color={swatch.color} />
        ))}
      </Box>
    </Box>
  </Box>
);

const meta = {
  title: "Design Tokens/Colors",
  component: ColorPalette,
  parameters: { layout: "padded" }
} satisfies Meta<typeof ColorPalette>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Palette: Story = {};
