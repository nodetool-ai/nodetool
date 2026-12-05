/**
 * The `Add your own style` picker (PRD § 7.3).
 *
 * Up to three references, then one model call that writes the descriptor. The
 * references are shown by name rather than as thumbnails: they are local files
 * with no asset behind them yet, and a picture on this surface would mean
 * rendering a locator the media primitives have nothing to resolve.
 *
 * The call costs money, so the dialog says which model it goes to and what it
 * is likely to cost before it is made, and the confirm button is disabled
 * while saving — a button that only changed its words while saving took a
 * second press and made a second call (F18).
 */

import React, { Suspense, lazy, useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  AlertBanner,
  Caption,
  Dialog,
  EditorButton,
  FlexColumn,
  FlexRow,
  GAP,
  Text
} from "../../ui_primitives";
import type { GenerationModel } from "../generationEstimate";
import ReportBugButton from "../../support/ReportBugButton";
import { MAX_STYLE_REFERENCES, STYLE_ACCEPT } from "./useCustomStyle";

// The estimate pulls in the provider price tables; nothing needs them until
// the dialog is open.
// Every reference goes to the model as an image, priced as input the way the
// image flow prices its references.
const ReferencesEstimate = lazy(async () => {
  const [{ default: GenerationSummary }, { IMAGE_INPUT_TOKENS }] =
    await Promise.all([
      import("../GenerationSummary"),
      import("../generationEstimate")
    ]);
  const Estimate = ({
    references,
    ...props
  }: React.ComponentProps<typeof GenerationSummary> & {
    references: number;
  }) => (
    <GenerationSummary
      {...props}
      extraInputTokens={Math.max(references, 1) * IMAGE_INPUT_TOKENS}
    />
  );
  return { default: Estimate };
});

/** What the descriptor call is allowed to answer with. */
const STYLE_MAX_OUTPUT_TOKENS = 1024;

export interface AddStyleDialogProps {
  open: boolean;
  saving: boolean;
  error: string | null;
  /** The model that reads the references, for the estimate above the button. */
  model: GenerationModel | null;
  onClose: () => void;
  /** Resolves true when the style was saved and applied. */
  onSubmit: (files: readonly File[]) => Promise<boolean>;
  /** Stops the save in flight, so its style is never applied. */
  onCancelSave?: () => void;
}

export const AddStyleDialog: React.FC<AddStyleDialogProps> = ({
  open,
  saving,
  error,
  model,
  onClose,
  onSubmit,
  onCancelSave
}) => {
  const { t } = useTranslation();
  const [files, setFiles] = useState<File[]>([]);
  const input = useRef<HTMLInputElement>(null);
  // Which reference a pick replaces, or null when it is appended.
  const replacing = useRef<number | null>(null);

  const handlePicked = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const picked = Array.from(event.target.files ?? []);
      event.target.value = "";
      const at = replacing.current;
      replacing.current = null;
      if (picked.length === 0) {
        return;
      }
      setFiles((current) => {
        if (at !== null) {
          const next = [...current];
          next[at] = picked[0];
          return next;
        }
        return [...current, ...picked].slice(0, MAX_STYLE_REFERENCES);
      });
    },
    []
  );

  const openPicker = useCallback((at: number | null) => {
    replacing.current = at;
    input.current?.click();
  }, []);

  const handleAdd = useCallback(() => openPicker(null), [openPicker]);

  const handleRemove = useCallback((at: number) => {
    setFiles((current) => current.filter((_, index) => index !== at));
  }, []);

  const handleSubmit = useCallback(async () => {
    if (await onSubmit(files)) {
      setFiles([]);
      onClose();
    }
  }, [files, onClose, onSubmit]);

  // Cancelling drops the references. Leaving them behind meant reopening the
  // dialog on a set the creator had already walked away from (F18).
  // Escape, the close button and the backdrop all land here. While the
  // references are being read the save goes on regardless, so the dialog
  // stays until it settles rather than hiding a style that lands later (F8).
  const handleCancel = useCallback(() => {
    if (saving) {
      return;
    }
    setFiles([]);
    onClose();
  }, [onClose, saving]);

  // The Cancel button is the one way out of a save: the descriptor call has
  // no timeout, and a reply that never came held Generate forever. It stops
  // the save, so nothing lands after the dialog closes.
  const handleCancelButton = useCallback(() => {
    if (saving) {
      onCancelSave?.();
    }
    setFiles([]);
    onClose();
  }, [onCancelSave, onClose, saving]);

  return (
    <Dialog
      open={open}
      onClose={handleCancel}
      title={t("pass3_10.storyboard.addStyle.title")}
      showActions
      onConfirm={handleSubmit}
      confirmText={
        saving
          ? t("pass3_10.storyboard.addStyle.readingReferences")
          : t("pass3_10.storyboard.addStyle.addStyle")
      }
      // The confirm button spins and names the wait. Cancel stays live when
      // it can stop the save.
      isLoading={saving}
      confirmDisabled={saving || files.length === 0}
      cancelDisabled={saving && !onCancelSave}
      actionButtonsProps={{ cancelableWhileLoading: !!onCancelSave }}
      cancelText={t("pass3_10.storyboard.addStyle.cancel")}
      onCancel={handleCancelButton}
    >
      <FlexColumn gap={GAP.comfortable}>
        <Text size="normal" color="secondary">
          {t("pass3_10.storyboard.addStyle.description")}
        </Text>
        <EditorButton
          onClick={handleAdd}
          disabled={saving || files.length >= MAX_STYLE_REFERENCES}
        >
          {t("pass3_10.storyboard.addStyle.chooseReferences")}
        </EditorButton>
        <input
          type="file"
          hidden
          multiple
          ref={input}
          accept={STYLE_ACCEPT}
          aria-label={t("pass3_10.storyboard.addStyle.referenceImagesLabel")}
          onChange={handlePicked}
        />
        {files.length > 0 ? (
          <FlexColumn
            gap={GAP.tight}
            component="ul"
            sx={{
              listStyle: "none",
              margin: 0,
              padding: 0,
              "& li": { listStyle: "none" }
            }}
          >
            {files.map((file, index) => (
              <FlexRow
                key={`${file.name}:${index}`}
                component="li"
                gap={GAP.normal}
                align="center"
                justify="space-between"
                wrap
              >
                <Caption component="span" color="secondary">
                  {file.name}
                </Caption>
                <FlexRow gap={GAP.tight}>
                  <EditorButton
                    variant="text"
                    size="small"
                    disabled={saving}
                    aria-label={t("pass3_10.storyboard.addStyle.replaceFile", {
                      fileName: file.name
                    })}
                    onClick={() => openPicker(index)}
                  >
                    {t("pass3_10.storyboard.addStyle.replace")}
                  </EditorButton>
                  <EditorButton
                    variant="text"
                    size="small"
                    disabled={saving}
                    aria-label={t("pass3_10.storyboard.addStyle.removeFile", {
                      fileName: file.name
                    })}
                    onClick={() => handleRemove(index)}
                  >
                    {t("pass3_10.storyboard.addStyle.remove")}
                  </EditorButton>
                </FlexRow>
              </FlexRow>
            ))}
          </FlexColumn>
        ) : null}
        <Suspense
          fallback={
            <Caption color="secondary">
              {t("pass3_10.storyboard.addStyle.loadingEstimate")}
            </Caption>
          }
        >
          <ReferencesEstimate
            references={files.length}
            result={t("pass3_10.storyboard.addStyle.estimateResult")}
            next={t("pass3_10.storyboard.addStyle.estimateNext")}
            model={model}
            brief=""
            maxOutputTokens={STYLE_MAX_OUTPUT_TOKENS}
          />
        </Suspense>
        {error ? (
          <AlertBanner
            severity="error"
            action={
              <ReportBugButton
                context={{
                  source: "provider-call",
                  summary: t("pass3_10.storyboard.addStyle.failureSummary"),
                  errorText: error
                }}
              />
            }
          >
            {error}
          </AlertBanner>
        ) : null}
      </FlexColumn>
    </Dialog>
  );
};

export default AddStyleDialog;
