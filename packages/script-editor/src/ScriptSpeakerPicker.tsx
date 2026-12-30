import { useCallback, useState, type CSSProperties, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { PersonAddAltIcon as PersonAddIcon } from "@nodetool-ai/ui/icons";
import {
  Box,
  EditorMenu,
  MenuItemPrimitive,
  TruncatedText,
  Tooltip,
  CONTROL,
  StatusDot,
  cn
} from "@nodetool-ai/ui";
import {
  useScriptStore,
  type ScriptSpeaker
} from "./ScriptStore.js";
import { createEditingInstance } from "@nodetool-ai/editor-kit/liveSession";
import { useScriptTools } from "./ScriptTools.js";
import DefaultAvatar from "./ScriptSpeakerAvatar.js";

/** Width of the screenplay speaker gutter: avatar plus the speaker's name. */
export const SPEAKER_GUTTER = 148;

const SPEAKER_PALETTE = [
  "var(--nt-color-primary)",
  "var(--nt-color-secondary)",
  "var(--nt-color-success)",
  "var(--nt-color-warning)",
  "var(--nt-color-info)",
  "var(--nt-color-error)"
] as const;

const SpeakerDot = ({ color }: { color: string | undefined }) => (
  <StatusDot
    size="medium"
    className="nt-script-speaker-dot"
    style={
      color
        ? ({ "--nt-script-speaker-dot-color": color } as CSSProperties)
        : undefined
    }
  />
);

export interface ScriptSpeakerPickerProps {
  scriptId: string;
  lineId: string;
  speaker: ScriptSpeaker | null;
  cast: readonly ScriptSpeaker[];
  readOnly: boolean;
  mobile: boolean;
  /**
   * Writes the line's speaker. Without it the pick is patched onto the line
   * directly, as the editor does. The setup review passes the agent handler's
   * setter, so its edits and `ui_script_set_speaker` stay one path.
   */
  onAssign?: (speakerId: string | null) => void;
  /**
   * A colour dot and the name in sentence case, instead of the portrait and
   * the uppercase screenplay name. The setup review uses it, where the words
   * matter more than who reads them.
   */
  quiet?: boolean;
}

/**
 * The line's speaker as the screenplay prints it: the speaker's portrait and
 * name in the speaker's colour, opening a menu of the cast. `quiet` reduces it
 * to a dot and the name.
 */
export const ScriptSpeakerPicker = ({
  scriptId,
  lineId,
  speaker,
  cast,
  readOnly,
  mobile,
  onAssign,
  quiet = false
}: ScriptSpeakerPickerProps) => {
  const { t } = useTranslation();
  const { defaultVoice, speakerAvatar: ScriptSpeakerAvatar = DefaultAvatar } = useScriptTools();
  const patchLine = useScriptStore((s) => s.patchLine);
  const addSpeaker = useScriptStore((s) => s.addSpeaker);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);

  const close = useCallback(() => setAnchor(null), []);

  const assign = useCallback(
    (speakerId: string | null) => {
      if (onAssign) {
        onAssign(speakerId);
      } else {
        patchLine(scriptId, lineId, { speakerId });
      }
      close();
    },
    [onAssign, patchLine, scriptId, lineId, close]
  );

  const addAndAssign = useCallback(() => {
    const id = createEditingInstance();
    addSpeaker(scriptId, {
      id,
      name: t("i18n-next62.scriptSpeakerPicker.speakerDefaultName", {
        count: cast.length + 1
      }),
      color: SPEAKER_PALETTE[cast.length % SPEAKER_PALETTE.length],
      voice: defaultVoice ?? null
    });
    if (onAssign) {
      onAssign(id);
    } else {
      patchLine(scriptId, lineId, { speakerId: id });
    }
    close();
  }, [
    onAssign,
    addSpeaker,
    patchLine,
    scriptId,
    lineId,
    cast.length,
    defaultVoice,
    t,
    close
  ]);

  const label = speaker?.name ?? t("i18n-next62.scriptSpeakerPicker.noSpeaker");
  const canOpen = !readOnly;

  return (
    <>
      <Tooltip
        title={
          readOnly
            ? label
            : cast.length
            ? t("i18n-next62.scriptSpeakerPicker.changeSpeaker")
            : t("i18n-next62.scriptSpeakerPicker.addSpeaker")
        }
      >
        <Box
          component="button"
          type="button"
          disabled={!canOpen}
          aria-haspopup="menu"
          aria-expanded={!!anchor}
          aria-label={
            speaker
              ? t("i18n-next62.scriptSpeakerPicker.changeSpeakerAria", {
                  name: speaker.name
                })
              : t("i18n-next62.scriptSpeakerPicker.assignSpeaker")
          }
          onClick={
            canOpen
              ? (e: MouseEvent<HTMLElement>) => setAnchor(e.currentTarget)
              : undefined
          }
          className={cn(
            "nt-script-speaker-button",
            quiet
              ? "nt-script-speaker-button--quiet"
              : "nt-script-speaker-button--screenplay",
            (mobile || quiet) && "nt-script-speaker-button--auto-width",
            canOpen && "nt-script-speaker-button--interactive",
            !speaker && "nt-script-speaker-button--empty"
          )}
          style={
            !quiet && speaker?.color
              ? ({ "--nt-script-speaker-color": speaker.color } as CSSProperties)
              : undefined
          }
        >
          {quiet ? (
            <SpeakerDot color={speaker?.color} />
          ) : (
            <ScriptSpeakerAvatar
              speaker={speaker}
              size={mobile ? CONTROL.height.xs : CONTROL.height.md}
            />
          )}
          <TruncatedText
            component="span"
            className="nt-script-speaker-label"
          >
            {label}
          </TruncatedText>
        </Box>
      </Tooltip>
      <EditorMenu
        anchorEl={anchor}
        open={!!anchor}
        onClose={close}
        placement={mobile ? "bottom-left" : "bottom-right"}
      >
        <MenuItemPrimitive
          label={t("i18n-next62.scriptSpeakerPicker.noSpeaker")}
          selected={!speaker}
          onClick={() => assign(null)}
        />
        {cast.map((candidate) => (
          <MenuItemPrimitive
            key={candidate.id}
            label={candidate.name}
            selected={candidate.id === speaker?.id}
            icon={<SpeakerDot color={candidate.color} />}
            onClick={() => assign(candidate.id)}
          />
        ))}
        {!readOnly && (
          <MenuItemPrimitive
            dividerBefore
            label={t("i18n-next62.scriptSpeakerPicker.addSpeaker")}
            icon={<PersonAddIcon fontSize="small" />}
            onClick={addAndAssign}
          />
        )}
      </EditorMenu>
    </>
  );
};

export default ScriptSpeakerPicker;
