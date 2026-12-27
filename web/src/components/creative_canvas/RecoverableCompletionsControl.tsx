/**
 * Recovery affordance for completed generations whose slots were undone and
 * branched away before the result arrived. Lets the user explicitly place any
 * finished result onto the canvas or dismiss the notice without losing the
 * underlying server asset.
 */

import { useEffect, useRef, useState } from "react";
import { useTheme } from "@mui/material/styles";
import AutoAwesomeIcon from "@mui/icons-material/AutoAwesome";

import { useCreativeCanvas, useCreativeCanvasStoreApi } from "./CreativeCanvasStore";
import { useMediaUrl } from "./mediaStore";
import type { RecoverableCompletion } from "./types";
import { assetLocator } from "../../utils/mediaRef";
import { asResolvedMediaUrl } from "../../utils/resolveMediaUri";
import {
  BORDER_RADIUS,
  Box,
  Button,
  Caption,
  Divider,
  FlexColumn,
  FlexRow,
  Popover,
  ResponsiveImage,
  SPACING,
  ScrollArea,
  Text
} from "../ui_primitives";

const THUMB_SIZE = 56;

const RecoverableCompletionRow = ({
  entry,
  onPlace,
  onDismiss
}: {
  entry: RecoverableCompletion;
  onPlace: (slotId: string) => void;
  onDismiss: (slotId: string) => void;
}): React.ReactElement => {
  const theme = useTheme();
  const localUrl = useMediaUrl(entry.mediaKey || undefined);
  const label = entry.prompt || entry.caption || "Finished generation";

  return (
    <FlexRow
      sx={{
        alignItems: "flex-start",
        gap: SPACING.md,
        p: SPACING.md
      }}
    >
      <Box
        sx={{
          width: THUMB_SIZE,
          height: THUMB_SIZE,
          flexShrink: 0,
          borderRadius: BORDER_RADIUS.sm,
          overflow: "hidden",
          bgcolor: theme.vars.palette.background.default,
          border: `1px solid ${theme.vars.palette.divider}`
        }}
      >
        {localUrl ? (
          <ResponsiveImage
            src={asResolvedMediaUrl(localUrl) ?? ""}
            alt={label}
            fit="cover"
            sx={{ width: "100%", height: "100%" }}
          />
        ) : entry.assetId ? (
          <ResponsiveImage
            locator={assetLocator(entry.assetId)}
            preferThumbnail
            alt={label}
            fit="cover"
            sx={{ width: "100%", height: "100%" }}
          />
        ) : null}
      </Box>
      <FlexColumn sx={{ flex: 1, minWidth: 0, gap: SPACING.xs }}>
        <Text size="small" weight={500} lineClamp={2} title={label}>
          {label}
        </Text>
        <Caption color="secondary">Finished after undo</Caption>
        <FlexRow sx={{ gap: SPACING.xs, pt: SPACING.micro }}>
          <Button
            size="small"
            variant="contained"
            onClick={() => onPlace(entry.slotId)}
          >
            Place on canvas
          </Button>
          <Button
            size="small"
            variant="outlined"
            onClick={() => onDismiss(entry.slotId)}
          >
            Dismiss
          </Button>
        </FlexRow>
      </FlexColumn>
    </FlexRow>
  );
};

export const RecoverableCompletionsControl = (): React.ReactElement | null => {
  const store = useCreativeCanvasStoreApi();
  const recoverableCompletions = useCreativeCanvas(
    (state) => state.recoverableCompletions
  );
  const anchorRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (recoverableCompletions.length === 0 && open) {
      setOpen(false);
    }
  }, [recoverableCompletions.length, open]);

  if (recoverableCompletions.length === 0) {
    return null;
  }

  const count = recoverableCompletions.length;
  const triggerLabel =
    count === 1 ? "1 finished generation" : `${count} finished generations`;

  return (
    <>
      <Button
        ref={anchorRef}
        size="small"
        variant="outlined"
        startIcon={<AutoAwesomeIcon sx={{ fontSize: "1.1em" }} />}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        {triggerLabel}
      </Button>
      <Popover
        open={open}
        anchorEl={anchorRef.current}
        onClose={() => setOpen(false)}
        placement="bottom-right"
        maxWidth={360}
        maxHeight="60vh"
      >
        <FlexColumn sx={{ width: 340, maxWidth: "100%" }}>
          <FlexColumn sx={{ px: SPACING.md, py: SPACING.sm, gap: SPACING.micro }}>
            <Text size="small" weight={500}>
              Finished generations
            </Text>
            <Caption color="secondary">
              Completed after undo. Place a result on the board or dismiss the notice.
            </Caption>
          </FlexColumn>
          <Divider />
          <ScrollArea maxHeight="48vh" thin>
            <FlexColumn>
              {recoverableCompletions.map((entry, index) => (
                <Box key={entry.slotId}>
                  {index > 0 && <Divider />}
                  <RecoverableCompletionRow
                    entry={entry}
                    onPlace={(slotId) => {
                      store.getState().placeRecoverableCompletion(slotId);
                    }}
                    onDismiss={(slotId) => {
                      store.getState().dismissRecoverableCompletion(slotId);
                    }}
                  />
                </Box>
              ))}
            </FlexColumn>
          </ScrollArea>
        </FlexColumn>
      </Popover>
      <Divider orientation="vertical" flexItem />
    </>
  );
};
