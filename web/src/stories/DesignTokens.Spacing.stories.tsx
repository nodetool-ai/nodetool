import type { Meta, StoryObj } from "@storybook/react-vite";
import { Box } from "../components/ui_primitives";
import { SPACING } from "../components/ui_primitives/spacing";

/** The canonical 4px-grid spacing steps (plus the 2px micro step). */
const CANONICAL = [
  "none",
  "micro",
  "xs",
  "sm",
  "md",
  "lg",
  "xl",
  "xxl",
  "xxxl"
] as const;

const SpacingScale = () => (
  <Box style={{ display: "flex", flexDirection: "column", gap: 6, maxWidth: 640 }}>
    {CANONICAL.map((token) => {
      const units = SPACING[token];
      const px = units * 4;
      return (
        <Box key={token} style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Box
            style={{
              width: 120,
              fontFamily: "var(--fontFamily2)",
              fontSize: "var(--fontSizeSmall)"
            }}
          >
            {token}
          </Box>
          <Box
            style={{
              width: 64,
              fontFamily: "var(--fontFamily2)",
              fontSize: "var(--fontSizeSmaller)",
              opacity: 0.6
            }}
          >
            {px}px
          </Box>
          <Box
            style={{
              height: 16,
              width: `${px}px`,
              minWidth: 2,
              backgroundColor: "var(--palette-primary-main)",
              borderRadius: "var(--rounded-xs)"
            }}
          />
        </Box>
      );
    })}
  </Box>
);

const meta = {
  title: "Design Tokens/Spacing",
  component: SpacingScale,
  parameters: { layout: "padded" }
} satisfies Meta<typeof SpacingScale>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Scale: Story = {};
