import { css } from "@emotion/react";
import type { Theme } from "@mui/material/styles";
import {
  MOTION,
  BORDER_RADIUS,
  CONTROL,
  SPACING,
  dropZoneOverStyle,
  shadowColor
} from "../../ui_primitives";

/**
 * Slick media-generation composer styles — a rounded glass surface with a
 * textarea header, footer chip row, and primary Generate button.
 * Matches the reference screenshots.
 */
/** Send and Stop share this diameter so one replaces the other in place. */
export const SEND_BUTTON_SIZE = 32;

export const createMediaComposerStyles = (theme: Theme) =>
  css({
    width: "100%",
    display: "flex",
    flexDirection: "column",

    ".media-compose-card": {
      width: "100%",
      // Match the conversation overlay stacked above it in the canvas dock so
      // the two cards read as one system.
      borderRadius: BORDER_RADIUS.xxl,
      padding: `${theme.spacing(2)} ${theme.spacing(2)} ${theme.spacing(1.5)}`,
      // theme.palette.mode is fixed to the default scheme under the CSS-vars
      // theme, so the dark look goes through the `.dark` color-scheme selector.
      background: theme.vars.palette.background.paper,
      backdropFilter: "blur(16px)",
      border: `1px solid ${theme.vars.palette.grey[600]}`,
      boxShadow: `0 1px 2px ${shadowColor(theme, 0.3)}, 0 8px 24px ${shadowColor(theme, 0.3)}`,
      [theme.getColorSchemeSelector("dark")]: {
        background: theme.vars.palette.background.default,
        border: `1px solid ${theme.vars.palette.divider}`,
        boxShadow: `0 10px 40px ${shadowColor(theme, 0.6)}`
      },
      display: "flex",
      flexDirection: "column",
      gap: theme.spacing(1.5),
      transition: `${MOTION.border}, ${MOTION.shadow}`,
      // Focus reads as a neutral ring, not a colored glow: the Send button
      // carries the accent color.
      "&:focus-within": {
        borderColor: theme.vars.palette.grey[500],
        boxShadow: `0 0 0 3px ${theme.vars.palette.c_overlay_strong}, 0 8px 24px ${shadowColor(theme, 0.3)}`,
        [theme.getColorSchemeSelector("dark")]: {
          borderColor: theme.vars.palette.grey[600],
          boxShadow: `0 0 0 3px ${theme.vars.palette.c_overlay}, 0 10px 40px ${shadowColor(theme, 0.6)}`
        }
      },
      // The shared drag-over look of every drop target (DropZone).
      "&.dragging": dropZoneOverStyle(theme),
      // Hosted inside an outer container (Home floating card or Create header),
      // so the host owns the border and elevation while the inner anatomy stays identical.
      "&.embedded": {
        borderRadius: 0,
        padding: `${theme.spacing(SPACING.lg)} ${theme.spacing(SPACING.lg)} ${theme.spacing(SPACING.sm)}`,
        background: "transparent",
        backdropFilter: "none",
        border: "none",
        boxShadow: "none",
        gap: theme.spacing(SPACING.sm),
        [theme.getColorSchemeSelector("dark")]: {
          background: "transparent",
          border: "none",
          boxShadow: "none"
        },
        "&:focus-within": {
          borderColor: "transparent",
          boxShadow: "none",
          [theme.getColorSchemeSelector("dark")]: {
            borderColor: "transparent",
            boxShadow: "none"
          }
        },
        "&.floating": {
          paddingBottom: theme.spacing(SPACING.md)
        },
        "&[data-compact='true']": {
          padding: `${theme.spacing(SPACING.sm)} ${theme.spacing(SPACING.md)}`
        },
        "&.dragging": {
          backgroundColor: theme.vars.palette.action.hover,
          border: "none",
          boxShadow: "none"
        },
        "textarea.media-compose-input": {
          padding: `${theme.spacing(SPACING.xs)} ${theme.spacing(SPACING.sm)}`
        },
        ".media-chip-row": {
          padding: 0
        },
        ".media-file-preview-row, .mentioned-entities": {
          padding: 0
        },
        ".media-control-chip": {
          borderColor: theme.vars.palette.divider
        }
      }
    },

    ".media-compose-card:not(.embedded) .create-mode-row, .media-compose-card:not(.embedded) .create-variable-tray": {
      padding: `0 ${theme.spacing(1)}`,
      boxSizing: "border-box"
    },

    ".create-variable-tray.floating-tray": {
      paddingBottom: theme.spacing(SPACING.sm),
      borderBottom: `1px solid ${theme.vars.palette.divider}`
    },

    ".prompt-input-row": {
      display: "flex",
      alignItems: "stretch",
      flexDirection: "column",
      gap: theme.spacing(SPACING.sm),
      width: "100%",
      minWidth: 0,
      "&.compact": {
        flexDirection: "row",
        alignItems: "center",
        "textarea.media-compose-input": {
          flex: "1 1 0",
          minWidth: 0,
          minHeight: CONTROL.height.lg,
          padding: `${theme.spacing(SPACING.xs)} ${theme.spacing(SPACING.sm)}`
        }
      }
    },

    ".media-compose-card textarea.media-compose-input": {
      width: "100%",
      minHeight: 36,
      maxHeight: 220,
      margin: 0,
      // The prompt shares one text column with the chip row below: a chip's
      // own 12px padding insets its icon, so the textarea carries that inset
      // itself (row padding 4 + chip padding 12 = spacing(4)).
      padding: `${theme.spacing(2)} ${theme.spacing(4)}`,
      resize: "none",
      background: "transparent",
      color: theme.vars.palette.grey[50],
      border: "none",
      outline: "none",
      fontFamily: theme.fontFamily1,
      fontSize: "var(--fontSizeNormal)",
      lineHeight: "24px",
      boxSizing: "border-box",
      display: "block",
      overflowY: "hidden",
      transition: `padding ${MOTION.normal}`,
      "&::placeholder": {
        color: theme.vars.palette.text.secondary,
        opacity: 1,
        fontStyle: "normal"
      }
    },

    ".media-chip-row": {
      display: "flex",
      alignItems: "center",
      gap: theme.spacing(1),
      width: "100%",
      // Chips carry their own 12px padding, so the row adds only the
      // remainder of the shared text column inset.
      padding: `0 ${theme.spacing(1)}`,
      boxSizing: "border-box",
      // The chip cluster wraps internally instead of the row.
      flexWrap: "nowrap"
    },

    // Left chip cluster (attach + permission mode). Keeps its intrinsic width
    // so the permission mode label never shrinks, clips, or paints over the
    // model/send cluster on narrow docks or phones.
    ".media-chip-main": {
      flex: "0 0 auto",
      display: "flex",
      alignItems: "center",
      gap: theme.spacing(1),
      flexWrap: "nowrap"
    },

    // Media modes carry a variable strip of model/setting chips beside the
    // price line and Generate button. Keep them on one scrollable strip on
    // wide hosts and wrap cleanly on narrow docks and phones.
    ".media-chip-row.media-mode": {
      minHeight: CONTROL.height.lg,
      ".media-chip-main": {
        flex: "1 1 auto",
        minWidth: 0
      },
      ".create-mode-chips": {
        flex: "1 1 auto",
        minWidth: 0,
        display: "flex",
        alignItems: "center",
        gap: theme.spacing(SPACING.xs),
        flexWrap: "nowrap",
        overflowX: "auto",
        paddingRight: theme.spacing(SPACING.lg),
        maskImage: `linear-gradient(to right, currentColor 0%, currentColor calc(100% - ${theme.spacing(SPACING.xl)}), transparent 100%)`,
        scrollbarWidth: "none",
        "&::-webkit-scrollbar": { display: "none" },
        "& > *": { flexShrink: 0 }
      },
      ".media-primary-action": {
        flex: "0 0 auto",
        marginLeft: "auto"
      },
      "&.narrow": {
        flexWrap: "wrap",
        rowGap: theme.spacing(SPACING.xs),
        ".media-chip-main": {
          flex: "1 0 100%",
          maxWidth: "100%"
        },
        ".media-primary-action": {
          flex: "1 0 100%",
          justifyContent: "flex-end"
        }
      }
    },

    // A narrow card keeps every chip on one line and trims chip padding so the
    // permission label stays intact while leaving room for the model chip.
    ".media-chip-row.narrow": {
      gap: theme.spacing(0.5),
      ".media-chip-main": {
        gap: theme.spacing(0.5)
      },
      ".media-primary-action": {
        gap: theme.spacing(0.5)
      },
      ".media-control-chip": {
        padding: `0 ${theme.spacing(2)}`,
        gap: theme.spacing(1)
      },
      ".media-primary-action .media-control-chip": {
        minWidth: 48
      }
    },

    // A mid-width card shrinks the truncating chips before it wraps: a row
    // that only just misses fitting would otherwise drop one chip onto a
    // second line while space is left beside it.
    ".media-chip-row.shrink .media-chip-main": {
      flexWrap: "nowrap"
    },

    ".media-chip-row .divider-dot": {
      width: 4,
      height: 4,
      borderRadius: BORDER_RADIUS.circle,
      background: theme.vars.palette.divider,
      margin: `0 ${theme.spacing(0.5)}`
    },

    ".media-chip-row .tools-button": {
      height: 34,
      minWidth: 34,
      padding: 0,
      borderRadius: BORDER_RADIUS.pill,
      color: `${theme.vars.palette.grey[300]} !important`,
      borderColor: "transparent !important",
      backgroundColor: "transparent !important",
      boxShadow: "none",
      "&:hover": {
        backgroundColor: `${theme.vars.palette.c_overlay} !important`,
        color: `${theme.vars.palette.grey[100]} !important`
      },
      "&.active": {
        color: `${theme.vars.palette.grey[300]} !important`,
        borderColor: "transparent !important"
      },
      ".MuiButton-startIcon": {
        margin: 0,
        "& > *:nth-of-type(1)": {
          fontSize: 18
        }
      },
      "svg": {
        color: "currentColor !important"
      }
    },

    // The primary send/generate action, a row sibling of the chip cluster.
    // Claims the remaining row width (flex: 1 1 0; minWidth: 0) and right-aligns
    // its controls so ModelChip truncates cleanly with ellipsis before colliding
    // with the left chip cluster or pushing Send off-edge.
    ".media-primary-action": {
      flex: "1 1 0",
      minWidth: 0,
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "flex-end",
      gap: theme.spacing(1),
      "> :not(.media-control-chip-grow):not(.media-control-chip)": {
        flexShrink: 0
      }
    },

    // The list price of the next generation. Quiet enough to ignore, close
    // enough to the button to read before pressing it.
    ".media-cost-estimate": {
      fontFamily: theme.fontFamily2,
      fontSize: "var(--fontSizeSmaller)",
      color: theme.vars.palette.text.disabled,
      whiteSpace: "nowrap",
      cursor: "default",
      transition: `color ${MOTION.normal}`,
      "&:hover": {
        color: theme.vars.palette.text.secondary
      }
    },

    ".media-generate-btn": {
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      height: 36,
      padding: `0 ${theme.spacing(3)}`,
      borderRadius: BORDER_RADIUS.pill,
      background: `linear-gradient(135deg, ${theme.vars.palette.primary.main} 0%, ${theme.vars.palette.primary.light} 100%)`,
      color: theme.vars.palette.primary.contrastText,
      border: "none",
      cursor: "pointer",
      fontFamily: theme.fontFamily1,
      fontSize: "var(--fontSizeNormal)",
      fontWeight: 600,
      letterSpacing: 0.25,
      transition: `${MOTION.transform}, ${MOTION.shadow}, ${MOTION.opacity}`,
      boxShadow: "0 4px 14px rgba(var(--palette-primary-mainChannel) / 0.35)",
      "&:hover:not(:disabled)": {
        transform: "translateY(-1px)",
        boxShadow: "0 6px 18px rgba(var(--palette-primary-mainChannel) / 0.45)"
      },
      "&:disabled": {
        opacity: 0.5,
        cursor: "not-allowed",
        transform: "none",
        boxShadow: "none",
        // Same idle look as Send: a tint that shows on either card surface.
        background: theme.vars.palette.c_overlay_strong,
        color: theme.vars.palette.text.disabled
      }
    },

    // Chat mode's Send: a round filled button at the end of the toolbar,
    // greyed out until there is something to send.
    ".media-send-btn": {
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      width: SEND_BUTTON_SIZE,
      height: SEND_BUTTON_SIZE,
      padding: 0,
      borderRadius: BORDER_RADIUS.circle,
      border: "none",
      background: theme.vars.palette.primary.main,
      color: theme.vars.palette.primary.contrastText,
      cursor: "pointer",
      transition: `${MOTION.background}, ${MOTION.opacity}`,
      "&:hover:not(:disabled)": {
        background: theme.vars.palette.primary.dark
      },
      "&:focus-visible": {
        outline: `2px solid ${theme.vars.palette.primary.main}`,
        outlineOffset: 2
      },
      "&:disabled": {
        cursor: "not-allowed",
        background: theme.vars.palette.c_overlay_strong,
        color: theme.vars.palette.text.disabled
      },
      svg: {
        fontSize: 18,
        "--nt-icon-size": "18px"
      }
    },

    // Attachments and entity mentions sit in the same text column as the
    // prompt, so the card reads as one left edge top to bottom.
    ".media-file-preview-row, .mentioned-entities": {
      display: "flex",
      flexWrap: "wrap",
      alignItems: "center",
      gap: theme.spacing(1),
      padding: `0 ${theme.spacing(4)}`,
      boxSizing: "border-box"
    },

    ".file-preview": {
      position: "relative",
      maxWidth: 48,
      maxHeight: 48,
      flexShrink: 0,

      img: {
        width: 48,
        height: 48,
        objectFit: "cover",
        borderRadius: BORDER_RADIUS.sm
      }
    },

    // Mobile: the chip cluster plus the buttons never fit on one phone-width
    // line, so the card sheds padding and the chips scroll sideways instead of
    // wrapping into a block that pushes the composer up under the keyboard.
    [theme.breakpoints.down("sm")]: {
      ".media-compose-card": {
        padding: `${theme.spacing(1.5)} ${theme.spacing(1.5)} ${theme.spacing(1)}`,
        gap: theme.spacing(1)
      },
      ".media-compose-card textarea.media-compose-input": {
        // The chip row loses its padding here, so the column is the chip's
        // own 12px inset.
        padding: `${theme.spacing(1)} ${theme.spacing(3)}`,
        // The keyboard takes most of the screen — cap the growth well below
        // the desktop 220 (matches MOBILE_TEXTAREA_MAX_HEIGHT).
        maxHeight: 140
      },
      ".media-chip-row": {
        flexWrap: "nowrap",
        padding: 0
      },
      ".media-chip-row.media-mode": {
        flexWrap: "wrap",
        rowGap: theme.spacing(SPACING.sm),
        ".media-chip-main": {
          flex: "1 0 100%",
          maxWidth: "100%",
          flexWrap: "wrap",
          rowGap: theme.spacing(SPACING.xs)
        },
        // The setting chips flow in one wrapping row with the + button and
        // the takes chip, so + never sits alone on its own line.
        ".create-mode-chips": {
          display: "contents",
          ".media-control-chip": {
            flexShrink: 0,
            height: CONTROL.height.sm,
            padding: `0 ${theme.spacing(SPACING.sm)}`
          }
        },
        ".media-primary-action": {
          flex: "1 0 100%",
          justifyContent: "flex-end"
        }
      },
      ".media-file-preview-row, .mentioned-entities": {
        padding: `0 ${theme.spacing(3)}`
      },
      // The idle bar is always empty, so its one line is the placeholder:
      // it ends in an ellipsis instead of growing the bar to three lines,
      // and the kind button shows its icon only to leave the prompt room.
      ".prompt-input-row.compact": {
        "textarea.media-compose-input": {
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
          padding: `${theme.spacing(SPACING.xs)} ${theme.spacing(SPACING.sm)}`,
          "&::placeholder": {
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis"
          }
        },
        ".prompt-kind-button": {
          padding: `0 ${theme.spacing(SPACING.sm)}`,
          ".MuiButton-startIcon": { margin: 0 },
          ".prompt-kind-label": { display: "none" }
        }
      },
      // Keep the left chip cluster unclipped at its natural width on phones;
      // the trailing model chip truncates cleanly inside .media-primary-action.
      ".media-chip-main": {
        flex: "0 0 auto",
        flexWrap: "nowrap",
        "> *": {
          flexShrink: 0
        }
      },
      ".media-chip-row .media-control-chip": {
        height: 38
      },
      // Narrower than the desktop pill so the chip strip keeps most of the
      // line, and tall enough to stay a comfortable touch target.
      ".media-generate-btn": {
        height: 40,
        padding: `0 ${theme.spacing(2)}`
      }
    }
  });
