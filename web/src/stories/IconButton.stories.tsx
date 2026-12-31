import type { Meta, StoryObj } from "@storybook/react-vite";
import { SettingsIcon } from "@nodetool-ai/ui/icons";
import { ToolbarIconButton } from "../components/ui_primitives";

const meta = {
  title: "Primitives/IconButton",
  component: ToolbarIconButton,
  args: {
    icon: <SettingsIcon fontSize="small" />,
    color: "default",
    ariaLabel: "Settings"
  },
  argTypes: {
    color: {
      control: "select",
      options: ["default", "primary", "secondary", "error", "inherit"]
    },
    size: { control: "select", options: ["small", "medium", "large"] },
    disabled: { control: "boolean" }
  }
} satisfies Meta<typeof ToolbarIconButton>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Primary: Story = {
  args: { color: "primary" }
};

export const Disabled: Story = {
  args: { disabled: true }
};

export const Sizes: Story = {
  render: (args) => (
    <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
      <ToolbarIconButton {...args} size="small" />
      <ToolbarIconButton {...args} size="medium" />
      <ToolbarIconButton {...args} size="large" />
    </div>
  )
};
