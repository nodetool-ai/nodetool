/**
 * Recovery affordance for completed generations whose slots were undone and
 * branched away before the result arrived. Lets the user explicitly place any
 * finished result onto the canvas or dismiss the notice without losing the
 * underlying server asset.
 */

import { useEffect, useRef, useState } from "react";
import { useTheme } from "@mui/material/styles";
import { AutoAwesomeIcon } from "@nodetool-ai/ui/icons";

import { useCreativeCanvas, useCreativeCanvasStoreApi } from "./CreativeCanvasStore";
import { useMediaUrl } from "./mediaStore";
import type { RecoverableCompletion } from "./types";
import { assetLocator } from "../../utils/mediaRef";
import { asResolvedMediaUrl } from "../../utils/resolveMediaUri";
import { Box, Caption, Divider, EditorButton, FlexColumn, FlexRow, Popover, ResponsiveImage, SPACING, ScrollArea, Text } from "../ui_primitives";
import "./RecoverableCompletionsControl.css";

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
      align="flex-start" gap={SPACING.md} padding={SPACING.md}
    >
      <Box
        sx={{ width: THUMB_SIZE, height: THUMB_SIZE, bgcolor: theme.vars.palette.background.default, border: `1px solid ${theme.vars.palette.divider}` }} className="nt-web-recoverable-completions-control-9e2ca8-sx-1"
      >
        {localUrl ? (
          <ResponsiveImage
            src={asResolvedMediaUrl(localUrl) ?? ""}
            alt={label}
            fit="cover"
            className="nt-web-recoverable-completions-control-9e2ca8-sx-2"
          />
        ) : entry.assetId ? (
          <ResponsiveImage
            locator={assetLocator(entry.assetId)}
            preferThumbnail
            alt={label}
            fit="cover"
            className="nt-web-recoverable-completions-control-9e2ca8-sx-2"
          />
        ) : null}
      </Box>
      <FlexColumn className="nt-web-recoverable-completions-control-9e2ca8-sx-3">
        <Text size="small" weight={500} lineClamp={2} title={label}>
          {label}
        </Text>
        <Caption color="secondary">Finished after undo</Caption>
        <FlexRow className="nt-web-recoverable-completions-control-9e2ca8-sx-4">
          <EditorButton
            size="small"
            variant="contained"
            onClick={() => onPlace(entry.slotId)}
          >
            Place on canvas
          </EditorButton>
          <EditorButton
            size="small"
            variant="outlined"
            onClick={() => onDismiss(entry.slotId)}
          >
            Dismiss
          </EditorButton>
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
      <EditorButton
        ref={anchorRef}
        size="small"
        variant="outlined"
        startIcon={<AutoAwesomeIcon className="nt-web-recoverable-completions-control-9e2ca8-sx-5" />}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        {triggerLabel}
      </EditorButton>
      <Popover
        open={open}
        anchorEl={anchorRef.current}
        onClose={() => setOpen(false)}
        placement="bottom-right"
        maxWidth={360}
        maxHeight="60vh"
      >
        <FlexColumn className="nt-web-recoverable-completions-control-9e2ca8-sx-6">
          <FlexColumn className="nt-web-recoverable-completions-control-9e2ca8-sx-7">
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
