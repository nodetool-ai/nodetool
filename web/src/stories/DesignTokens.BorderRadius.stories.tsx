import type { Meta, StoryObj } from "@storybook/react-vite";
import { Box } from "../components/ui_primitives";
import { BORDER_RADIUS } from "../components/ui_primitives/tokens";

const RadiusScale = () => (
  <Box style={{ display: "flex", gap: 12, flexWrap: "wrap", maxWidth: 720 }}>
    {Object.entries(BORDER_RADIUS).map(([token, value]) => (
      <Box
        key={token}
        style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 4 }}
      >
        <Box
          style={{
            width: 88,
            height: 88,
            borderRadius: value,
            backgroundColor: "var(--palette-primary-main)",
            border: "1px solid var(--palette-divider)"
          }}
        />
        <Box style={{ fontFamily: "var(--fontFamily2)", fontSize: "var(--fontSizeSmall)" }}>
          {token}
        </Box>
        <Box
          style={{
            fontFamily: "var(--fontFamily2)",
            fontSize: "var(--fontSizeSmaller)",
            opacity: 0.6
          }}
        >
          {value}
        </Box>
      </Box>
    ))}
  </Box>
);

const meta = {
  title: "Design Tokens/Border Radius",
  component: RadiusScale,
  parameters: { layout: "padded" }
} satisfies Meta<typeof RadiusScale>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Scale: Story = {};
