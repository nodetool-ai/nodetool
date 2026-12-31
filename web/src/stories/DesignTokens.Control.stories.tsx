import type { Meta, StoryObj } from "@storybook/react-vite";
import { Box, FlexColumn, FlexRow } from "../components/ui_primitives";
import { CONTROL } from "../components/ui_primitives/tokens";

const HEIGHT_ROLES = {
  xs: "toolbar buttons",
  sm: "node-canvas controls",
  md: "inspector controls",
  lg: "form controls",
  xl: "touch targets"
} satisfies Record<keyof typeof CONTROL.height, string>;

const ControlScale = () => (
  <FlexColumn gap={4} style={{ maxWidth: 720 }}>
    <FlexRow gap={3} align="flex-end" wrap>
      {Object.entries(CONTROL.height).map(([token, height]) => (
        <FlexColumn key={token} gap={1} align="center">
          <Box
            style={{
              width: 120,
              height,
              borderRadius: CONTROL.radius,
              backgroundColor: "var(--nt-color-surface-overlay)",
              border: "1px solid var(--nt-color-divider)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontFamily: "var(--fontFamily2)",
              fontSize: "var(--fontSizeSmall)"
            }}
          >
            {height}px
          </Box>
          <Box style={{ fontFamily: "var(--fontFamily2)", fontSize: "var(--fontSizeSmall)" }}>
            {token}
          </Box>
          <Box
            style={{
              fontFamily: "var(--fontFamily2)",
              fontSize: "var(--fontSizeSmaller)",
              opacity: 0.6,
              textAlign: "center"
            }}
          >
            {HEIGHT_ROLES[token as keyof typeof CONTROL.height]}
          </Box>
        </FlexColumn>
      ))}
    </FlexRow>
    <FlexRow gap={3} wrap>
      {Object.entries(CONTROL.paddingX).map(([token, padding]) => (
        <FlexColumn key={token} gap={1} align="center">
          <Box
            style={{
              height: CONTROL.height.lg,
              borderRadius: CONTROL.radius,
              border: "1px solid var(--nt-color-divider)",
              display: "flex",
              alignItems: "center",
              paddingLeft: `${padding}px`,
              paddingRight: `${padding}px`,
              fontFamily: "var(--fontFamily2)",
              fontSize: "var(--fontSizeSmall)"
            }}
          >
            <Box style={{ backgroundColor: "var(--nt-color-primary)", opacity: 0.3 }}>
              paddingX {padding}px
            </Box>
          </Box>
          <Box style={{ fontFamily: "var(--fontFamily2)", fontSize: "var(--fontSizeSmall)" }}>
            {token}
          </Box>
        </FlexColumn>
      ))}
    </FlexRow>
  </FlexColumn>
);

const meta: Meta<typeof ControlScale> = {
  title: "Design Tokens/Control",
  component: ControlScale,
  parameters: { layout: "padded" }
};

export default meta;
type Story = StoryObj<typeof meta>;

export const Scale: Story = {};
