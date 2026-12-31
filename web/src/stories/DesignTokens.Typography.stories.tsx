import type { CSSProperties } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { Box } from "../components/ui_primitives";
import { TYPOGRAPHY } from "../components/ui_primitives/tokens";

/**
 * The eight — and only eight — sanctioned text styles (four sans, four mono).
 * Any drift in font size, weight, or family shows up here.
 */
const Row = ({ name, style }: { name: string; style: CSSProperties }) => (
  <Box
    style={{
      display: "grid",
      gridTemplateColumns: "160px 1fr",
      alignItems: "baseline",
      gap: 8,
      paddingBlock: 4,
      borderBottom: "1px solid var(--nt-color-divider)"
    }}
  >
    <Box
      style={{ fontFamily: "var(--fontFamily2)", fontSize: "var(--fontSizeSmaller)", opacity: 0.7 }}
    >
      {name}
    </Box>
    <Box style={style}>The quick brown fox jumps over the lazy dog</Box>
  </Box>
);

const TypeScale = () => (
  <Box style={{ display: "flex", flexDirection: "column", gap: 16, maxWidth: 720 }}>
    <Box>
      <Box style={{ ...TYPOGRAPHY.sans.title, marginBottom: 4 }}>Sans (Inter)</Box>
      {Object.entries(TYPOGRAPHY.sans).map(([role, style]) => (
        <Row key={role} name={`sans.${role}`} style={style} />
      ))}
    </Box>
    <Box>
      <Box style={{ ...TYPOGRAPHY.sans.title, marginBottom: 4 }}>Mono (JetBrains Mono)</Box>
      {Object.entries(TYPOGRAPHY.mono).map(([role, style]) => (
        <Row key={role} name={`mono.${role}`} style={style} />
      ))}
    </Box>
  </Box>
);

const meta = {
  title: "Design Tokens/Typography",
  component: TypeScale,
  parameters: { layout: "padded" }
} satisfies Meta<typeof TypeScale>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Scale: Story = {};
