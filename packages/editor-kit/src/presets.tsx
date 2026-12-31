import { forwardRef, memo, useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  MODEL_FAMILIES, MAX_PRESET_STACK, canAddPreset,
  type ModelFamily, type Preset, type PresetFilter, type PresetBlockReason
} from "@nodetool-ai/presets";
import {
  PresetCard as Card,
  PresetPicker as Picker,
  type PresetPresentation,
  type PresetCardProps as CardProps
} from "@nodetool-ai/ui";
import { asResolvedMediaUrl, type ResolvedMediaUrl } from "@nodetool-ai/ui/mediaUrl";

const FAMILY_LABELS: Record<ModelFamily, string> = {
  kling: "Kling",
  seedance: "Seedance",
  veo: "Veo",
  wan: "Wan",
  sora: "Sora",
  minimax: "MiniMax",
  ltx: "LTX",
  "local-wan": "Local WAN",
  default: "Default"
};

/** The model families a preset carries its own wording for, in catalogue order. */
export const presetFamilies = (
  preset: Pick<Preset, "prompt" | "families">
): ModelFamily[] => {
  const named = new Set<string>(
    preset.families ?? Object.keys(preset.prompt)
  );
  return MODEL_FAMILIES.filter(
    (family) => family !== "default" && named.has(family)
  );
};

/**
 * Keys of the generated `preset_catalog` locale block. Names and descriptions
 * come from the preset catalogue through `web/scripts/generate-preset-i18n.mjs`.
 */

/** `camera.dolly-in` becomes `preset_catalog.camera.dolly-in`. */
export const presetTextKey = (id: string): string => `preset_catalog.${id}`;

/** Localized name and description, falling back to the catalogue's English. */
export const presetText = (
  t: (key: string, options: { defaultValue: string }) => string,
  preset: Pick<Preset, "id" | "name" | "description">
): { name: string; description: string } => ({
  name: t(`${presetTextKey(preset.id)}.name`, { defaultValue: preset.name }),
  description: t(`${presetTextKey(preset.id)}.description`, {
    defaultValue: preset.description
  })
});

export interface PresetPickerProps {
  resolvePreview?: ResolvePreview;
  presets: readonly Preset[];
  /** Selected preset ids in stack order. */
  value: string[];
  /** Presets selected in another field that share this request's stack. */
  companionIds?: readonly string[];
  onChange: (ids: string[]) => void;
  /** Limits the grid to one kind or generation mode. */
  filter?: PresetFilter;
  /** The model family of the chosen model. Its badge reads as active. */
  activeFamily?: ModelFamily | null;
  /** The list price of using one preset, shown on its card. */
  renderCostHint?: (preset: Preset) => ReactNode;
  className?: string;
}

type ResolvePreview = (uri: string) => ResolvedMediaUrl | "" | null;
type Translate = ReturnType<typeof useTranslation>["t"];

function present(preset: Preset, t: Translate, resolve: ResolvePreview): PresetPresentation {
  const { name, description } = presetText(t, preset);
  return {
    id: preset.id, name, description, kind: preset.kind, author: preset.author,
    aliases: [...preset.aliases, preset.name], tags: preset.tags, modes: preset.modes,
    families: presetFamilies(preset).map((id) => ({ id, label: FAMILY_LABELS[id] })),
    previewUrl: preset.preview ? resolve(preset.preview.url) || null : null,
    posterUrl: preset.preview ? resolve(preset.preview.poster) || null : null
  };
}

export interface PresetCardProps extends Omit<CardProps, "preset" | "activeFamily" | "onClick"> {
  preset: Preset;
  activeFamily?: ModelFamily | null;
  resolvePreview?: ResolvePreview;
  onClick?: (preset: Preset) => void;
}

export const PresetCard = memo(forwardRef<HTMLButtonElement, PresetCardProps>(
  function PresetCard({ preset, resolvePreview = asResolvedMediaUrl, onClick, ...rest }, ref) {
    const { t } = useTranslation();
    const card = useMemo(() => present(preset, t, resolvePreview), [preset, t, resolvePreview]);
    return <Card ref={ref} {...rest} preset={card} onClick={() => onClick?.(preset)} />;
  }
));

export const PresetPicker = memo(forwardRef<HTMLDivElement, PresetPickerProps>(
  function PresetPicker({
    presets, value, companionIds, filter, renderCostHint, resolvePreview = asResolvedMediaUrl, ...rest
  }, ref) {
    const { t } = useTranslation();
    const cards = useMemo(() => {
      const byId = new Map(presets.map((preset) => [preset.id, preset]));
      const selection = [...value, ...(companionIds ?? [])]
        .map((id) => byId.get(id))
        .filter((preset): preset is Preset => preset !== undefined);
      const reasonText = (reason: PresetBlockReason, candidate: Preset, other?: Preset): string => {
        const otherName = other ? presetText(t, other).name : "";
        switch (reason) {
          case "limit":
            return t("preset_picker.reason.limit", { max: MAX_PRESET_STACK });
          case "mode":
            return t("preset_picker.reason.mode", {
              name: presetText(t, candidate).name
            });
          case "not-stackable":
            return t("preset_picker.reason.notStackable", { name: otherName });
          case "slot":
            return t("preset_picker.reason.slot", { name: otherName });
          case "conflict":
            return t("preset_picker.reason.conflict", { name: otherName });
          default:
            return "";
        }
      };
      return presets.map((preset) => {
        const card = present(preset, t, resolvePreview);
        const verdict = canAddPreset(selection, preset, { mode: filter?.mode });
        if (!verdict.ok && !value.includes(preset.id)) {
          card.disabledReason = reasonText(verdict.reason, preset, verdict.other);
        }
        card.costHint = renderCostHint?.(preset);
        return card;
      });
    }, [presets, value, companionIds, t, resolvePreview, filter?.mode, renderCostHint]);
    return (
      <Picker ref={ref} {...rest} presets={cards} value={value}
        filter={filter} maxSelection={MAX_PRESET_STACK} />
    );
  }
));

