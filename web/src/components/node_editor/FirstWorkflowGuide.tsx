import CheckCircleOutlineIcon from "@mui/icons-material/CheckCircleOutline";
import RadioButtonUncheckedIcon from "@mui/icons-material/RadioButtonUnchecked";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import { useMediaQuery } from "@mui/material";

import { EditorButton } from "../editor_ui";
import {
  Caption,
  CloseButton,
  FlexColumn,
  FlexRow,
  getSpacingPx,
  SPACING,
  Surface,
  Text,
  Z_INDEX
} from "../ui_primitives";
import { useCanvasSideInsets } from "../../hooks/useCanvasSideInsets";
import useCanvasChatDockStore from "../../stores/CanvasChatDockStore";

/**
 * Reading width of the guide card on a wide canvas, in px. Wide enough for
 * the three start buttons on one row in English.
 */
const FIRST_WORKFLOW_GUIDE_MAX_WIDTH = 480;

/** Gap between the canvas chat window and the canvas edge (FloatingToolBar). */
const CHAT_WINDOW_GAP = 16;

interface FirstWorkflowReadiness {
  readonly input: boolean;
  readonly output: boolean;
  readonly connection: boolean;
  readonly saved: boolean;
  readonly run: boolean;
}

interface FirstWorkflowGuideProps {
  readonly hasSavedWorkflows: boolean | undefined;
  readonly started: boolean;
  readonly readiness: FirstWorkflowReadiness;
  readonly onStart: () => void;
  readonly onChooseOwn: () => void;
  readonly onBrowseTemplates?: () => void;
  readonly onClose: () => void;
}

const ReadinessItem = ({
  complete,
  children
}: {
  readonly complete: boolean;
  readonly children: React.ReactNode;
}) => (
  <FlexRow component="li" align="center" gap={SPACING.sm}>
    {complete ? (
      <CheckCircleOutlineIcon color="success" fontSize="small" />
    ) : (
      <RadioButtonUncheckedIcon color="disabled" fontSize="small" />
    )}
    <Text size="small">{children}</Text>
  </FlexRow>
);

const FirstWorkflowGuide = ({
  hasSavedWorkflows,
  started,
  readiness,
  onStart,
  onChooseOwn,
  onBrowseTemplates,
  onClose
}: FirstWorkflowGuideProps) => {
  const { t } = useTranslation();
  const insets = useCanvasSideInsets();
  // On wider screens the open canvas chat window floats over the canvas's
  // right side, by default anchored there. Center the card in what is left so
  // the window does not cover it. A window dragged elsewhere is not tracked.
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));
  const chatCover = useCanvasChatDockStore((state) =>
    !isMobile &&
    !state.conversationCollapsed &&
    state.position.x === 0 &&
    state.position.y === 0
      ? state.windowWidth + CHAT_WINDOW_GAP
      : 0
  );
  if (hasSavedWorkflows !== false) {
    return null;
  }
  const right = insets.right + chatCover;

  return (
    <Surface
      aria-label={t("screen_nodes.firstWorkflowGuide")}
      bordered
      elevation={3}
      padding={SPACING.xl}
      sx={{
        position: "absolute",
        // Phones put the zoom bar at the top of the canvas; start below it.
        top: { xs: SPACING.xxl * 3, sm: SPACING.xxl },
        // Center in the canvas area the side panels leave visible.
        left: `calc(${insets.left}px + (100% - ${insets.left + right}px) / 2)`,
        transform: "translateX(-50%)",
        // Centring by `left` alone shrinks the card to half the canvas, which
        // on a phone wrapped the title onto three lines. Size it to the
        // visible canvas, less a margin on each side, up to a reading width.
        width: `calc(100% - ${insets.left + right}px - 2 * ${getSpacingPx(SPACING.lg)})`,
        maxWidth: FIRST_WORKFLOW_GUIDE_MAX_WIDTH,
        zIndex: Z_INDEX.overlay
      }}
    >
      <FlexColumn gap={SPACING.lg}>
        <FlexRow align="flex-start" justify="space-between" gap={SPACING.lg}>
          <FlexColumn gap={SPACING.xs}>
            <Text size="big">{t("screen_nodes.firstWorkflowTitle")}</Text>
            <Caption>
              {t("screen_nodes.firstWorkflowDescription")}
            </Caption>
          </FlexColumn>
          {started ? (
            <CloseButton onClick={onClose} tooltip={t("screen_nodes.closeGuide")} />
          ) : null}
        </FlexRow>

        {started ? (
          <FlexColumn component="ol" gap={SPACING.sm} sx={{ m: 0, p: 0 }}>
            <ReadinessItem complete={readiness.input}>
              {t("screen_nodes.inputAdded")}
            </ReadinessItem>
            <ReadinessItem complete={readiness.output}>
              {t("screen_nodes.outputAdded")}
            </ReadinessItem>
            <ReadinessItem complete={readiness.connection}>
              {t("screen_nodes.inputConnectedToOutput")}
            </ReadinessItem>
            <ReadinessItem complete={readiness.saved}>
              {t("screen_nodes.workflowSaved")}
            </ReadinessItem>
            <ReadinessItem complete={readiness.run}>
              {t("screen_nodes.workflowRunCompleted")}
            </ReadinessItem>
          </FlexColumn>
        ) : (
          <FlexRow gap={SPACING.md} wrap>
            <EditorButton variant="contained" onClick={onStart}>
              {t("i18n-next104-node.firstWorkflowGuide.addStarter")}
            </EditorButton>
            <EditorButton variant="outlined" onClick={onChooseOwn}>
              {t("i18n-next104-node.firstWorkflowGuide.chooseOwn")}
            </EditorButton>
            {onBrowseTemplates ? (
              <EditorButton variant="outlined" onClick={onBrowseTemplates}>
                {t("pass3_17.templates.sectionTitle")}
              </EditorButton>
            ) : null}
          </FlexRow>
        )}
      </FlexColumn>
    </Surface>
  );
};

export default FirstWorkflowGuide;
