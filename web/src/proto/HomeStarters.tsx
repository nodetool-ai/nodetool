/**
 * Prototype (`proto-simple`): what an empty Home shows. Six written prompts,
 * each naming its kind. A pick writes the prompt into the Home bar and sets
 * its kind; nothing is generated until Generate is pressed.
 */
import { memo } from "react";
import { useTranslation } from "react-i18next";
import ImageOutlinedIcon from "@mui/icons-material/ImageOutlined";
import MusicNoteOutlinedIcon from "@mui/icons-material/MusicNoteOutlined";
import VideocamOutlinedIcon from "@mui/icons-material/VideocamOutlined";

import type { CreateKind } from "../stores/CreateViewStore";
import {
  AutoGrid,
  Caption,
  Card,
  FlexColumn,
  FlexRow,
  SPACING,
  Text
} from "../components/ui_primitives";

/** Each starter's kind, keyed by its `simple_entry.starters.*` id. */
const STARTERS: readonly { id: string; kind: CreateKind }[] = [
  { id: "lighthouse", kind: "image" },
  { id: "portrait", kind: "image" },
  { id: "product", kind: "image" },
  { id: "drone", kind: "video" },
  { id: "rain", kind: "video" },
  { id: "theme", kind: "audio" }
];

const KIND_ICONS: Record<CreateKind, React.ReactNode> = {
  image: <ImageOutlinedIcon fontSize="small" />,
  video: <VideocamOutlinedIcon fontSize="small" />,
  audio: <MusicNoteOutlinedIcon fontSize="small" />
};

/** Narrowest starter card before the grid drops a column, in px. */
const STARTER_MIN_WIDTH = 220;
/** Widest the starter block grows, in px. */
const STARTERS_WIDTH = 900;

interface HomeStartersProps {
  onPick: (kind: CreateKind, prompt: string) => void;
}

const HomeStarters = ({ onPick }: HomeStartersProps) => {
  const { t } = useTranslation();
  return (
    <FlexColumn
      gap={SPACING.lg}
      align="center"
      sx={{ maxWidth: STARTERS_WIDTH, mx: "auto", pt: SPACING.xxl, width: "100%" }}
    >
      <FlexColumn gap={SPACING.xs} align="center">
        <Text size="giant" component="h1" sx={{ textAlign: "center" }}>
          {t("simple_entry.starters.title")}
        </Text>
        <Text color="secondary" sx={{ textAlign: "center" }}>
          {t("simple_entry.starters.subtitle")}
        </Text>
      </FlexColumn>
      <AutoGrid
        minItemWidth={STARTER_MIN_WIDTH}
        gap={SPACING.md}
        role="list"
        aria-label={t("simple_entry.starters.label")}
        sx={{ width: "100%" }}
      >
        {STARTERS.map(({ id, kind }) => {
          const prompt = t(`simple_entry.starters.${id}`);
          return (
            <Card
              key={id}
              role="listitem"
              variant="outlined"
              clickable
              hoverable
              component="button"
              type="button"
              onClick={() => onPick(kind, prompt)}
              sx={{ textAlign: "left", height: "100%" }}
            >
              <FlexColumn gap={SPACING.sm}>
                <FlexRow gap={SPACING.xs} align="center" sx={{ color: "text.secondary" }}>
                  {KIND_ICONS[kind]}
                  <Caption color="secondary">{t(`create_view.kinds.${kind}`)}</Caption>
                </FlexRow>
                <Text>{prompt}</Text>
              </FlexColumn>
            </Card>
          );
        })}
      </AutoGrid>
    </FlexColumn>
  );
};

export default memo(HomeStarters);
