import type { NodeToolPalette } from "../themeTypes.js";

export const paletteDark: NodeToolPalette = {
  error: {
    main: "#FF5555",
    light: "#FF8A80",
    dark: "#C62828",
    contrastText: "#fff"
  },
  warning: {
    main: "#FFB86C",
    light: "#FFD591",
    dark: "#FF9800",
    contrastText: "#000"
  },
  info: {
    main: "#22D3EE",
    light: "#67E8F9",
    dark: "#0891B2",
    contrastText: "#03181D"
  },
  success: {
    main: "#50FA7B",
    light: "#80E27E",
    dark: "#229A16",
    contrastText: "#000"
  },
  grey: {
    0: "#fff", // white
    50: "#F2F3F5",
    100: "#D4D6DB",
    200: "#B4B7BD",
    300: "#9CA0A8",
    400: "#808590",
    500: "#5C606A",
    600: "#3A3D44",
    700: "#27292E",
    800: "#1B1D21",
    900: "#0A0B0D",
    1000: "#000" // black
  },
  c_black: "#020202",
  c_bg_comment: "#08090A",
  c_brightest: "#FCFCFC",
  c_white: "#FCFCFC",
  c_background: "#3A3D44",
  c_node_menu: "#17181B",
  c_selection: "#8EACA777",
  c_input: "#2e4a4e",
  c_output: "#3e3448",
  c_attention: "#E35BFF",
  c_delete: "#FF2222",
  c_debug: "#FF3355",
  c_job: "#2838a8",
  c_node: "#029486",
  c_folder: "#d6ae67",
  c_progress: "#556611",
  c_link: "#93C5FD",
  c_link_visited: "#A5B4FC",
  c_scroll_bg: "transparent",
  c_scroll_hover: "#3A3D44",
  c_scroll_thumb: "#27292E",
  c_node_bg: "#0D0E10",
  c_node_bg_group: "#22252A",
  c_node_header_bg: "#0D0E10",
  c_node_header_bg_group: "#2A2D33",
  c_bg_loop: "#2563EB22",
  c_bg_group: "#A0A0A030",
  c_editor_bg_color: "#08090A",
  c_editor_grid_color: "#1F2126",
  c_editor_axis_color: "#17181B",
  c_selection_rect: "#cdcdcd33",
  // Media/dialog scrims — intentionally dark in both schemes
  c_scrim_soft: "rgba(0, 0, 0, 0.3)",
  c_scrim: "rgba(0, 0, 0, 0.6)",
  c_scrim_strong: "rgba(0, 0, 0, 0.85)",
  // Subtle raised-surface tints (white-on-dark)
  c_overlay_subtle: "rgba(255, 255, 255, 0.03)",
  c_overlay: "rgba(255, 255, 255, 0.06)",
  c_overlay_strong: "rgba(255, 255, 255, 0.15)",
  c_timeline_chord: "#ffd591",
  c_timeline_chord_fill: "rgba(255, 213, 145, 0.2)",
  c_timeline_range: "#2d8ceb",
  c_timeline_range_fill: "rgba(45, 140, 235, 0.18)",
  c_shadow_alpha: "1",
  c_provider_api: "#93C5FD",
  c_provider_local: "#86EFAC",
  c_provider_hf: "#C4B5FD",
  c_app_header: "#0A0B0D",
  c_tabs_header: "#101113",
  c_gray0: "#08090A",
  c_gray1: "#1B1D21",
  c_gray2: "#27292E",
  c_gray3: "#3A3D44",
  c_gray4: "#5C606A",
  c_gray5: "#808590",
  c_gray6: "#9CA0A8",
  c_hl1: "#3d68a8",
  c_hl2: "#2a4d80",

  primary: {
    main: "#3d68a8",
    light: "#5b86c4",
    dark: "#2a4d80",
    contrastText: "#fff"
  },
  secondary: {
    main: "#E879F9",
    light: "#F5D0FE",
    dark: "#C026D3",
    contrastText: "#0B1220"
  },
  background: {
    default: "#08090A",
    paper: "#101113"
  },
  text: {
    primary: "#F7F8F8",
    secondary: "#8A8F98",
    disabled: "rgba(247, 248, 248, 0.38)"
  },
  action: {
    // Icons, enabled interactive elements, "on" state indicators
    active: "#fff",

    // Background when hovering over clickable items
    hover: "rgba(255, 255, 255, 0.02)",
    hoverOpacity: 0.02,

    // Background for selected list items, active nav items
    selected: "rgba(255, 255, 255, 0.05)",
    selectedOpacity: 0.05,

    // Text color for disabled buttons, form fields, icons
    disabled: "rgba(255, 255, 255, 0.3)",
    disabledOpacity: 0.38,

    // Background color for disabled buttons, form controls
    disabledBackground: "rgba(255, 255, 255, 0.1)",

    // Focus ring color, keyboard navigation indicators
    focus: "rgba(255, 255, 255, 0.12)",
    focusOpacity: 0.12,

    // Higher emphasis than selected (used for activated states)
    activatedOpacity: 0.24
  },
  Paper: {
    default: "#101113",
    paper: "#101113",
    overlay: "#17181B"
  },
  divider: "rgba(255, 255, 255, 0.08)",
  glass: {
    blur: "blur(16px) saturate(180%)",
    backgroundDialog: "rgba(0, 0, 0, 0.2)",
    backgroundDialogContent: "rgba(0, 0, 0, 0.6)"
  }
};
