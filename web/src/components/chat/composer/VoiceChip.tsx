/**
 * VoiceChip — the media composer's voice setting. It lists the model's preset
 * voices and takes any voice id typed in, such as a cloned or voice-library
 * voice, so a model with no preset list can still be given a voice.
 */
import React, { memo, useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { RecordVoiceOverIcon } from "@nodetool-ai/ui/icons";

import MediaControlChip from "./MediaControlChip";
import { Box, ContextMenu, MenuItemPrimitive, TextInput } from "../../ui_primitives";
import "./VoiceChip.css";

interface VoiceChipProps {
  /** The chosen voice: a preset or a typed voice id. Empty for none. */
  value: string;
  /** The model's preset voices. */
  voices: readonly string[];
  onChange: (voice: string) => void;
  /** Popover header and placeholder label. */
  header: string;
  /** Formats a preset or voice id for the chip and list. */
  formatLabel?: (voice: string) => string;
}

const identity = (voice: string): string => voice;

function VoiceChipInternal({
  value,
  voices,
  onChange,
  header,
  formatLabel = identity
}: VoiceChipProps) {
  const { t } = useTranslation("translation", { keyPrefix: "i18n-next40" });
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);

  const open = useCallback((e: React.MouseEvent<HTMLButtonElement>) => {
    setAnchor(e.currentTarget);
  }, []);
  const close = useCallback(() => setAnchor(null), []);
  const commit = useCallback(() => {
    const next = draft.trim();
    if (next !== value) onChange(next);
    setAnchor(null);
  }, [draft, onChange, value]);
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      // The menu's type-ahead would take the keystrokes as item jumps.
      e.stopPropagation();
      if (e.key === "Enter") {
        e.preventDefault();
        commit();
      }
    },
    [commit]
  );
  const handleDraft = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => setDraft(e.target.value),
    []
  );

  return (
    <>
      <MediaControlChip
        icon={<RecordVoiceOverIcon fontSize="small" />}
        label={value ? formatLabel(value) : header}
        active={anchor !== null}
        onClick={open}
      />
      <ContextMenu
        open={anchor !== null}
        anchorEl={anchor}
        onClose={close}
        anchorOrigin={{ vertical: "top", horizontal: "center" }}
        transformOrigin={{ vertical: "bottom", horizontal: "center" }}
        minWidth={240}
      >
        <li className="nt-menu-group-header" role="presentation">{header}</li>
        {voices.map((voice) => (
          <MenuItemPrimitive
            key={voice}
            label={formatLabel(voice)}
            checkable="radio"
            checked={voice === value}
            onClick={() => {
              onChange(voice);
              close();
            }}
          />
        ))}
        <Box className="nt-web-voice-chip-28800c-sx-1">
          <TextInput
            size="small"
            compact
            label={t("tts.voiceIdHint")}
            hideLabel
            placeholder={t("tts.voiceIdHint")}
            value={draft}
            onChange={handleDraft}
            onKeyDown={handleKeyDown}
            onBlur={commit}
          />
        </Box>
      </ContextMenu>
    </>
  );
}

const VoiceChip = memo(VoiceChipInternal);

export default VoiceChip;
