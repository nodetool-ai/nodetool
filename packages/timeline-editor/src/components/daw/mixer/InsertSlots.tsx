/**
 * A channel strip's insert slots: one row per effect in signal order, each
 * with its bypass toggle, a button that opens the effect's device and a
 * remove button, then an add button listing the built-in effects and the
 * FableSynth FX. Delete or Backspace on a focused effect removes it too.
 */

import React, { memo, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AddOutlinedIcon as AddIcon,
  CloseOutlinedIcon as CloseIcon,
  PowerSettingsNewIcon
} from "@nodetool-ai/ui/icons";
import type { TrackEffect } from "@nodetool-ai/timeline";

import {
  Divider,
  EditorMenu,
  MenuItemPrimitive,
  Tooltip
} from "@nodetool-ai/ui";
import { AUDIO_EFFECT_TYPES, EFFECT_LABELS } from "../../Tracks/trackEffectsConstants.js";
import { FABLE_FX_KINDS, FABLE_FX_LABELS, makeFableEffect } from "../fx/fableFxParams.js";
import { effectTitle } from "../dock/DeviceChainView.js";
import "../../../styles/dawWorkspace.css";

export interface InsertSlotsProps {
  /** Channel name, for accessible labels. */
  channel: string;
  effects: readonly TrackEffect[];
  onAdd: (effect: TrackEffect["type"] | TrackEffect) => void;
  onToggle: (effectId: string, enabled: boolean) => void;
  onOpen: (effectId: string, anchor: HTMLElement) => void;
  onRemove: (effectId: string) => void;
}

const NATIVE_TYPES = AUDIO_EFFECT_TYPES.filter((type) => type !== "fable");

export const InsertSlots: React.FC<InsertSlotsProps> = memo(
  ({ channel, effects, onAdd, onToggle, onOpen, onRemove }) => {
    const { t } = useTranslation();
    const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
    const closeMenu = useCallback(() => setMenuAnchor(null), []);
    const add = useCallback(
      (effect: TrackEffect["type"] | TrackEffect) => {
        setMenuAnchor(null);
        onAdd(effect);
      },
      [onAdd]
    );

    return (
      <div className="nt-timeline-inserts">
        {effects.length > 0 && (
          <div className="inserts__list" role="list" aria-label={t("i18n-next77.mixer.inserts.label", { channel })}>
            {effects.map((effect) => {
              const title = effectTitle(effect);
              return (
                <div
                  key={effect.id}
                  className="insert"
                  role="listitem"
                  data-enabled={effect.enabled}
                >
                  <button
                    type="button"
                    className="insert__power"
                    aria-pressed={effect.enabled}
                    aria-label={effect.enabled ? t("i18n-next77.mixer.inserts.bypass", { title }) : t("i18n-next77.mixer.inserts.enable", { title })}
                    onClick={() => onToggle(effect.id, !effect.enabled)}
                  >
                    <PowerSettingsNewIcon />
                  </button>
                  <Tooltip title={t("i18n-next77.mixer.inserts.open", { title })}>
                    <button
                      type="button"
                      className="insert__name"
                      aria-haspopup="dialog"
                      onClick={(event) => onOpen(effect.id, event.currentTarget)}
                      onKeyDown={(event) => {
                        if (event.key !== "Delete" && event.key !== "Backspace") return;
                        event.preventDefault();
                        onRemove(effect.id);
                      }}
                    >
                      {title}
                    </button>
                  </Tooltip>
                  <button
                    type="button"
                    className="insert__remove"
                    aria-label={t("i18n-next77.mixer.inserts.remove", { title })}
                    onClick={() => onRemove(effect.id)}
                  >
                    <CloseIcon />
                  </button>
                </div>
              );
            })}
          </div>
        )}
        <button
          type="button"
          className="insert__add"
          aria-label={t("i18n-next77.mixer.inserts.add", { channel })}
          aria-haspopup="menu"
          aria-expanded={!!menuAnchor}
          onClick={(event) => setMenuAnchor(event.currentTarget)}
        >
          <AddIcon />
        </button>
        <EditorMenu anchorEl={menuAnchor} open={!!menuAnchor} onClose={closeMenu}>
          {NATIVE_TYPES.map((type) => (
            <MenuItemPrimitive
              key={type}
              label={(EFFECT_LABELS as Record<string, string>)[type] ?? type}
              onClick={() => add(type)}
            />
          ))}
          <Divider className="nt-timeline-inserts-divider" />
          {FABLE_FX_KINDS.map((kind) => (
            <MenuItemPrimitive
              key={`fable:${kind}`}
              label={FABLE_FX_LABELS[kind]}
              onClick={() => add(makeFableEffect(kind))}
            />
          ))}
        </EditorMenu>
      </div>
    );
  }
);
InsertSlots.displayName = "InsertSlots";
