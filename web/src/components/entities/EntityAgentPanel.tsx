import { memo, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useTheme } from "@mui/material/styles";
import type { UiDocumentRef } from "@nodetool-ai/protocol";

import AssistantChatPanel, {
  type AssistantStarterPrompt
} from "../chat/assistant/AssistantChatPanel";

interface EntityAgentPanelProps {
  readonly entityId: string;
  readonly name?: string | null;
  /** Flush valid unsaved edits before sending a turn so the server sees them. */
  readonly onBeforeSend?: () => Promise<void>;
  /** Optional mobile tab-bar host to fold the overflow menu out of a second header bar. */
  readonly compactHeaderHost?: HTMLElement | null;
}

/**
 * Docked CodeAct assistant for a Reference tab. Sets `focused` to the open
 * entity and omits `workflowId` so the server scopes tools to reference
 * inspection, editing, and image generation.
 */
const EntityAgentPanel = ({
  entityId,
  name,
  onBeforeSend,
  compactHeaderHost
}: EntityAgentPanelProps) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));

  const focused = useMemo<UiDocumentRef>(
    () => ({ type: "entity", id: entityId, title: name?.trim() || null }),
    [entityId, name]
  );

  const starterPrompts = useMemo<readonly AssistantStarterPrompt[]>(
    () => [
      {
        label: t("screens4_22.entities.assistant.starters.describeLabel", {
          defaultValue: "Describe this image"
        }),
        prompt: t("screens4_22.entities.assistant.starters.describePrompt", {
          defaultValue:
            "Inspect this reference image closely and describe its key visual details so I can use them for consistent generations."
        }),
        mode: "send"
      },
      {
        label: t(
          "screens4_22.entities.assistant.starters.refineDescriptionLabel",
          {
            defaultValue: "Refine prompt description"
          }
        ),
        prompt: t(
          "screens4_22.entities.assistant.starters.refineDescriptionPrompt",
          {
            defaultValue:
              "Review this reference image and current prompt description, then suggest an updated prompt description that is vivid, concise, and consistent across shots."
          }
        ),
        mode: "draft"
      },
      {
        label: t(
          "screens4_22.entities.assistant.starters.replaceImageLabel",
          {
            defaultValue: "Generate & replace image"
          }
        ),
        prompt: t("screens4_22.entities.assistant.starters.variationPrompt", {
          defaultValue:
            "Generate a refined new variation of this reference image keeping the same core identity, then update this reference to use it."
        }),
        mode: "draft"
      },
      {
        label: t(
          "screens4_22.entities.assistant.starters.applyPaletteLabel",
          {
            defaultValue: "Extract & apply palette & tags"
          }
        ),
        prompt: t("screens4_22.entities.assistant.starters.palettePrompt", {
          defaultValue:
            "Analyze this reference image and update its color palette swatches and descriptive tags."
        }),
        mode: "draft"
      }
    ],
    [t]
  );

  const panelTitle = t("screens4_22.entities.assistant.welcomeTitle", {
    defaultValue: "Reference assistant"
  });
  const trimmedName = name?.trim();
  const welcomeSubtitle = trimmedName
    ? t("screens4_22.entities.assistant.welcomePromptFor", {
        name: trimmedName,
        defaultValue: "Ask anything about {{name}}, or start with:"
      })
    : t("screens4_22.entities.assistant.welcomePromptDefault", {
        defaultValue: "Ask anything about this reference, or start with:"
      });

  return (
    <AssistantChatPanel
      chatSource="entity_assistant"
      focused={focused}
      beforeSend={onBeforeSend}
      headerTitle={panelTitle}
      compactHeaderHost={compactHeaderHost}
      welcomeTitle={panelTitle}
      welcomeBody={welcomeSubtitle}
      hideWelcomeTitle
      composerPlaceholder={
        isMobile
          ? t("screens4_22.entities.assistant.composerPlaceholderMobile", {
              defaultValue: "Ask about this reference…"
            })
          : t("screens4_22.entities.assistant.composerPlaceholder", {
              defaultValue:
                "Ask to refine this reference or generate a new look…"
            })
      }
      starterPrompts={starterPrompts}
    />
  );
};

export default memo(EntityAgentPanel);
