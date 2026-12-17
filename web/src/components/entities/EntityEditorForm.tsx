/**
 * Shared state and fields for editing a reusable entity (reference), reused by
 * both the workspace tab (`EntitySurface`) and the creation modal
 * (`EntityEditorDialog`).
 */

import React, {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState
} from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import AddOutlinedIcon from "@mui/icons-material/AddOutlined";
import AutoAwesomeOutlinedIcon from "@mui/icons-material/AutoAwesomeOutlined";
import {
  nodetoolModelsOfKind,
  type Entity,
  type EntityKind
} from "@nodetool-ai/protocol";
import {
  AlertBanner,
  Autocomplete,
  type AutocompleteOption,
  BORDER_RADIUS,
  Box,
  Caption,
  Chip,
  CloseButton,
  CONTROL,
  Divider,
  EditorButton,
  FlexColumn,
  FlexRow,
  FormField,
  MOTION,
  SPACING,
  Text,
  TextArea,
  TextInput,
  TYPOGRAPHY,
  ToggleGroup,
  ToggleOption
} from "../ui_primitives";
import { useSaveEntity } from "../../serverState/useEntities";
import { mediaRefFromAsset } from "../../utils/mediaRef";
import { entityAssistContext } from "../../utils/textAssist";
import ImageRefPreview from "../node/ImageRefPreview";
import EntityAssetPickerDialog from "./EntityAssetPickerDialog";
import GenerateReferenceDialog from "./GenerateReferenceDialog";

export interface EntityPaletteSwatch {
  readonly name?: string;
  readonly hex: string;
}

export interface EntityFormValues {
  readonly referenceAssetId: string;
  readonly kind: EntityKind;
  readonly name: string;
  readonly descriptor: string;
  readonly description: string;
  readonly voiceId: string;
  readonly tags: readonly string[];
  readonly palette: readonly EntityPaletteSwatch[];
}

const DEFAULT_PREVIEW_SIZE = 96;
const DEFAULT_PICKER_HEX = "#3b82f6";
export const ENTITY_KINDS: readonly EntityKind[] = [
  "character",
  "location",
  "style",
  "prop"
];
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

const VOICE_OPTIONS: readonly AutocompleteOption[] = nodetoolModelsOfKind(
  "tts"
).flatMap((def) =>
  (def.voices ?? []).map((voice) => ({
    value: voice.id,
    label: voice.name
  }))
);

const formatCustomVoiceLabel = (raw: string, customTag: string): string => {
  const trimmed = raw.trim();
  const withoutPrefix = trimmed.replace(/^voice[-_\s]+/i, "");
  const source = /[a-zA-Z]/.test(withoutPrefix) ? withoutPrefix : trimmed;
  const words = source
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1));
  const base = words.join(" ") || trimmed;
  return `${base} (${customTag})`;
};

const normalizeHexColor = (raw: string): string | null => {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  const withHash = trimmed.startsWith("#") ? trimmed : `#${trimmed}`;
  if (!HEX_COLOR_RE.test(withHash)) {
    return null;
  }
  return withHash.toLowerCase();
};

/** Native `<input type="color">` always requires 6-digit `#rrggbb`. */
const toFullHexColor = (raw: string): string => {
  const normalized = normalizeHexColor(raw);
  if (!normalized) {
    return DEFAULT_PICKER_HEX;
  }
  if (normalized.length === 4) {
    const [, r, g, b] = normalized;
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return normalized;
};

const normalizeTags = (
  tags: readonly string[] | null | undefined
): readonly string[] => {
  if (!Array.isArray(tags)) {
    return [];
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of tags) {
    const trimmed = typeof raw === "string" ? raw.trim() : "";
    if (!trimmed) {
      continue;
    }
    const key = trimmed.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(trimmed);
  }
  return result;
};

const areTagsEqual = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((tag, idx) => tag === b[idx]);

const normalizePalette = (
  palette: Entity["palette"]
): readonly EntityPaletteSwatch[] => {
  if (!Array.isArray(palette)) {
    return [];
  }
  const result: EntityPaletteSwatch[] = [];
  for (const swatch of palette) {
    if (!swatch || typeof swatch.hex !== "string") {
      continue;
    }
    const trimmedName = swatch.name?.trim();
    if (trimmedName) {
      result.push({ hex: swatch.hex.trim(), name: trimmedName });
    } else {
      result.push({ hex: swatch.hex.trim() });
    }
  }
  return result;
};

const arePalettesEqual = (
  a: readonly EntityPaletteSwatch[],
  b: readonly EntityPaletteSwatch[]
): boolean =>
  a.length === b.length &&
  a.every(
    (swatch, idx) =>
      swatch.hex === b[idx]?.hex && (swatch.name ?? "") === (b[idx]?.name ?? "")
  );

export const valuesFromEntity = (
  assetId: string,
  entity?: Entity
): EntityFormValues => ({
  referenceAssetId: entity?.reference_images?.[0]?.asset_id ?? assetId,
  kind: entity?.kind ?? "character",
  name: entity?.name ?? "",
  descriptor: entity?.descriptor ?? "",
  description: entity?.description ?? "",
  voiceId: entity?.voice_id ?? "",
  tags: normalizeTags(entity?.tags),
  palette: normalizePalette(entity?.palette)
});

const areFormValuesEqual = (
  a: EntityFormValues,
  b: EntityFormValues
): boolean =>
  a.referenceAssetId === b.referenceAssetId &&
  a.kind === b.kind &&
  a.name === b.name &&
  a.descriptor === b.descriptor &&
  a.description === b.description &&
  (a.kind !== "character" || a.voiceId === b.voiceId) &&
  areTagsEqual(a.tags, b.tags) &&
  arePalettesEqual(a.palette, b.palette);

interface UseEntityEditorStateOptions {
  readonly assetId: string;
  readonly entity?: Entity;
  readonly projectId?: string;
  /** When false (closed modal or loading surface), skips syncing form state. */
  readonly active: boolean;
  readonly onSaved?: (entity: Entity | null) => void;
}

export interface EntityEditorState {
  readonly values: EntityFormValues;
  readonly setField: <K extends keyof EntityFormValues>(
    field: K,
    value: EntityFormValues[K]
  ) => void;
  readonly canSave: boolean;
  readonly isDirty: boolean;
  readonly isSaving: boolean;
  readonly isError: boolean;
  readonly save: () => Promise<Entity | null | undefined>;
}

/** Form state, dirty tracking, and save mutation for one entity editor host. */
export function useEntityEditorState({
  assetId,
  entity,
  projectId,
  active,
  onSaved
}: UseEntityEditorStateOptions): EntityEditorState {
  const saveEntity = useSaveEntity();
  const saveEntityRef = useRef(saveEntity);
  saveEntityRef.current = saveEntity;
  const initial = valuesFromEntity(assetId, entity);
  const [values, setValues] = useState<EntityFormValues>(initial);
  const [baseline, setBaseline] = useState<EntityFormValues>(initial);
  const baselineRef = useRef(baseline);
  baselineRef.current = baseline;

  const isDirty = useMemo(
    () => !areFormValuesEqual(values, baseline),
    [values, baseline]
  );

  const sourceKey = entity ? `${assetId}:${entity.id}` : assetId;
  const sourceKeyRef = useRef(sourceKey);
  sourceKeyRef.current = sourceKey;
  const prevRef = useRef({ active, sourceKey });

  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = { active, sourceKey };
    if (!active) {
      return;
    }
    const reopened = !prev.active && active;
    const switched = prev.sourceKey !== sourceKey;
    const next = valuesFromEntity(assetId, entity);
    if (reopened || switched) {
      saveEntityRef.current.reset?.();
      setValues(next);
      setBaseline(next);
      return;
    }
    // Live-sync server updates (e.g. assistant CodeAct edits) onto every field
    // the user hasn't modified locally, without clobbering active unsaved edits.
    const prevBase = baselineRef.current;
    if (areFormValuesEqual(prevBase, next)) {
      return;
    }
    setBaseline(next);
    setValues((current) => ({
      referenceAssetId:
        current.referenceAssetId === prevBase.referenceAssetId
          ? next.referenceAssetId
          : current.referenceAssetId,
      kind: current.kind === prevBase.kind ? next.kind : current.kind,
      name: current.name === prevBase.name ? next.name : current.name,
      descriptor:
        current.descriptor === prevBase.descriptor
          ? next.descriptor
          : current.descriptor,
      description:
        current.description === prevBase.description
          ? next.description
          : current.description,
      voiceId:
        current.voiceId === prevBase.voiceId ? next.voiceId : current.voiceId,
      tags: areTagsEqual(current.tags, prevBase.tags)
        ? next.tags
        : current.tags,
      palette: arePalettesEqual(current.palette, prevBase.palette)
        ? next.palette
        : current.palette
    }));
  }, [active, sourceKey, assetId, entity]);

  const setField = useCallback(
    <K extends keyof EntityFormValues>(
      field: K,
      value: EntityFormValues[K]
    ) => {
      if (saveEntityRef.current.isError) {
        saveEntityRef.current.reset?.();
      }
      setValues((current) =>
        current[field] === value ? current : { ...current, [field]: value }
      );
    },
    []
  );

  const save = useCallback(async (): Promise<Entity | null | undefined> => {
    // A new entity simply IS the picked image, so changing it there changes
    // which asset gets the marker. An existing one keeps its id and points at
    // the new picture instead.
    const submitted = values;
    const submittedSourceKey = sourceKey;
    const trimmedName = submitted.name.trim();
    const trimmedDescriptor = submitted.descriptor.trim();
    const trimmedDescription = submitted.description.trim();
    const trimmedVoiceId =
      submitted.kind === "character" ? submitted.voiceId.trim() : "";
    const parsedTags = normalizeTags(submitted.tags);
    const cleanedPalette = submitted.palette
      .map((swatch) => {
        const hex = normalizeHexColor(swatch.hex) ?? swatch.hex.trim();
        const name = swatch.name?.trim();
        return name ? { name, hex } : { hex };
      })
      .filter((swatch) => swatch.hex.length > 0);
    try {
      const saved = await saveEntity.mutateAsync({
        assetId: entity ? assetId : submitted.referenceAssetId,
        projectId,
        kind: submitted.kind,
        name: trimmedName,
        descriptor: trimmedDescriptor,
        description: trimmedDescription || undefined,
        voice_id: submitted.kind === "character" ? trimmedVoiceId || null : null,
        tags: [...parsedTags],
        palette: cleanedPalette.length > 0 ? cleanedPalette : null,
        lora: entity?.lora ?? undefined,
        reference_asset_id: submitted.referenceAssetId
      });
      if (sourceKeyRef.current === submittedSourceKey) {
        const synced: EntityFormValues = saved
          ? valuesFromEntity(saved.id, saved)
          : {
              referenceAssetId: submitted.referenceAssetId,
              kind: submitted.kind,
              name: trimmedName,
              descriptor: trimmedDescriptor,
              description: trimmedDescription,
              voiceId: trimmedVoiceId,
              tags: parsedTags,
              palette: cleanedPalette
            };
        // Advance the saved baseline without clobbering fields edited while the save was in flight.
        setBaseline(synced);
        setValues((current) => ({
          referenceAssetId:
            current.referenceAssetId === submitted.referenceAssetId
              ? synced.referenceAssetId
              : current.referenceAssetId,
          kind: current.kind === submitted.kind ? synced.kind : current.kind,
          name: current.name === submitted.name ? synced.name : current.name,
          descriptor:
            current.descriptor === submitted.descriptor
              ? synced.descriptor
              : current.descriptor,
          description:
            current.description === submitted.description
              ? synced.description
              : current.description,
          voiceId:
            current.voiceId === submitted.voiceId
              ? synced.voiceId
              : current.voiceId,
          tags: areTagsEqual(current.tags, submitted.tags)
            ? synced.tags
            : current.tags,
          palette: arePalettesEqual(current.palette, submitted.palette)
            ? synced.palette
            : current.palette
        }));
      }
      onSaved?.(saved);
      return saved;
    } catch {
      // The mutation error is shown by the host form's AlertBanner.
      return undefined;
    }
  }, [saveEntity, entity, assetId, projectId, sourceKey, values, onSaved]);

  const canSave =
    values.name.trim().length > 0 && values.descriptor.trim().length > 0;

  return {
    values,
    setField,
    canSave,
    isDirty,
    isSaving: saveEntity.isPending,
    isError: Boolean(saveEntity.isError),
    save
  };
}

interface EntityEditorFieldsProps {
  readonly values: EntityFormValues;
  readonly onChange: <K extends keyof EntityFormValues>(
    field: K,
    value: EntityFormValues[K]
  ) => void;
  readonly isError: boolean;
  readonly projectId?: string;
  readonly previewSize?: number;
  /** False when the host page renders its own hero image showcase (`EntitySurface`). */
  readonly showImageField?: boolean;
  /** False when the host page owns inline-editable Name and Kind controls in its header. */
  readonly showIdentityFields?: boolean;
  /** True on the full Reference tab to show Production notes, Color palette, and LoRA status. */
  readonly showExtendedFields?: boolean;
  /** Attached LoRA metadata, displayed read-only when present on the full page. */
  readonly lora?: Entity["lora"];
}

const EntityEditorFieldsInternal: React.FC<EntityEditorFieldsProps> = ({
  values,
  onChange,
  isError,
  projectId,
  previewSize = DEFAULT_PREVIEW_SIZE,
  showImageField = true,
  showIdentityFields = true,
  showExtendedFields = false,
  lora
}) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const tagInputId = useId();
  const tagInputRef = useRef<HTMLInputElement>(null);
  const focusTagsOnExpandRef = useRef(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [generatorOpen, setGeneratorOpen] = useState(false);
  const [notesExpanded, setNotesExpanded] = useState(
    () => values.description.trim().length > 0
  );
  const [tagsExpanded, setTagsExpanded] = useState(
    () => values.tags.length > 0
  );
  const [paletteExpanded, setPaletteExpanded] = useState(
    () => values.palette.length > 0 || values.kind === "style"
  );
  const [tagDraft, setTagDraft] = useState("");
  const [newSwatchHex, setNewSwatchHex] = useState(DEFAULT_PICKER_HEX);
  const [newSwatchName, setNewSwatchName] = useState("");

  useEffect(() => {
    if (values.description.trim().length > 0) {
      setNotesExpanded(true);
    }
  }, [values.description]);

  useEffect(() => {
    if (values.tags.length > 0) {
      setTagsExpanded(true);
    }
  }, [values.tags.length]);

  useEffect(() => {
    if (tagsExpanded && focusTagsOnExpandRef.current) {
      focusTagsOnExpandRef.current = false;
      tagInputRef.current?.focus();
    }
  }, [tagsExpanded]);

  useEffect(() => {
    if (values.palette.length > 0 || values.kind === "style") {
      setPaletteExpanded(true);
    }
  }, [values.palette.length, values.kind]);

  const handleExpandTags = useCallback(() => {
    focusTagsOnExpandRef.current = true;
    setTagsExpanded(true);
  }, []);

  const handlePickImage = useCallback(
    (picked: string) => {
      onChange("referenceAssetId", picked);
      setPickerOpen(false);
    },
    [onChange]
  );

  const handleGeneratedImage = useCallback(
    (picked: string) => {
      onChange("referenceAssetId", picked);
    },
    [onChange]
  );

  const handleKindChange = useCallback(
    (_e: React.MouseEvent<HTMLElement>, value: EntityKind | null) => {
      if (value) {
        onChange("kind", value);
      }
    },
    [onChange]
  );

  const commitTagsFromText = useCallback(
    (raw: string) => {
      const incoming = raw
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);
      if (incoming.length === 0) {
        setTagDraft("");
        return;
      }
      const next = normalizeTags([...values.tags, ...incoming]);
      if (!areTagsEqual(next, values.tags)) {
        onChange("tags", next);
      }
      setTagDraft("");
    },
    [onChange, values.tags]
  );

  const handleTagDraftChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const next = event.target.value;
      if (next.includes(",")) {
        const parts = next.split(",");
        const trailing = parts.pop() ?? "";
        const committed = parts.map((part) => part.trim()).filter(Boolean);
        if (committed.length > 0) {
          const merged = normalizeTags([...values.tags, ...committed]);
          if (!areTagsEqual(merged, values.tags)) {
            onChange("tags", merged);
          }
        }
        setTagDraft(trailing);
        return;
      }
      setTagDraft(next);
    },
    [onChange, values.tags]
  );

  const handleTagKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (event.key === "Enter" || event.key === ",") {
        event.preventDefault();
        if (tagDraft.trim()) {
          commitTagsFromText(tagDraft);
        }
        return;
      }
      if (
        event.key === "Backspace" &&
        tagDraft.length === 0 &&
        values.tags.length > 0
      ) {
        event.preventDefault();
        onChange("tags", values.tags.slice(0, -1));
      }
    },
    [commitTagsFromText, onChange, tagDraft, values.tags]
  );

  const handleRemoveTag = useCallback(
    (index: number) => {
      onChange(
        "tags",
        values.tags.filter((_, idx) => idx !== index)
      );
    },
    [onChange, values.tags]
  );

  const customVoiceTag = t("screens4_22.entities.voiceCustomTag", {
    defaultValue: "custom"
  });

  const voiceOptions = useMemo<readonly AutocompleteOption[]>(() => {
    const trimmed = values.voiceId.trim();
    if (!trimmed) {
      return VOICE_OPTIONS;
    }
    if (VOICE_OPTIONS.some((option) => option.value === trimmed)) {
      return VOICE_OPTIONS;
    }
    return [
      {
        value: values.voiceId,
        label: formatCustomVoiceLabel(values.voiceId, customVoiceTag)
      },
      ...VOICE_OPTIONS
    ];
  }, [customVoiceTag, values.voiceId]);

  const selectedVoiceValue = useMemo<AutocompleteOption | string | null>(() => {
    const trimmed = values.voiceId.trim();
    if (!trimmed) {
      return null;
    }
    return (
      voiceOptions.find((option) => option.value === values.voiceId) ??
      voiceOptions.find((option) => option.value === trimmed) ??
      values.voiceId
    );
  }, [values.voiceId, voiceOptions]);

  const normalizedNewHex = useMemo(
    () => normalizeHexColor(newSwatchHex),
    [newSwatchHex]
  );

  const handleAddSwatch = useCallback(() => {
    if (!normalizedNewHex) {
      return;
    }
    const trimmedName = newSwatchName.trim();
    const nextSwatch: EntityPaletteSwatch = trimmedName
      ? { hex: normalizedNewHex, name: trimmedName }
      : { hex: normalizedNewHex };
    onChange("palette", [...values.palette, nextSwatch]);
    setNewSwatchName("");
  }, [newSwatchName, normalizedNewHex, onChange, values.palette]);

  const handleUpdateSwatchHex = useCallback(
    (index: number, nextHex: string) => {
      const normalized = normalizeHexColor(nextHex);
      if (!normalized) {
        return;
      }
      onChange(
        "palette",
        values.palette.map((swatch, idx) =>
          idx === index ? { ...swatch, hex: normalized } : swatch
        )
      );
    },
    [onChange, values.palette]
  );

  const handleRemoveSwatch = useCallback(
    (index: number) => {
      onChange(
        "palette",
        values.palette.filter((_, idx) => idx !== index)
      );
    },
    [onChange, values.palette]
  );

  return (
    <>
      <FlexColumn gap={showExtendedFields ? SPACING.xl : SPACING.lg}>
        {isError && (
          <AlertBanner severity="error" role="alert">
            {t("screens4_22.entities.saveFailed")}
          </AlertBanner>
        )}

        {showImageField && (
          <FormField label={t("screens4_22.entities.image")}>
            <FlexRow gap={SPACING.md} align="center" wrap>
              <Box
                sx={{
                  width: previewSize,
                  height: previewSize,
                  flexShrink: 0,
                  overflow: "hidden",
                  borderRadius: BORDER_RADIUS.sm,
                  backgroundColor: theme.vars.palette.background.default
                }}
              >
                <ImageRefPreview
                  value={mediaRefFromAsset(
                    { id: values.referenceAssetId },
                    "image"
                  )}
                  preferThumbnail
                />
              </Box>
              <EditorButton
                variant="outlined"
                color="inherit"
                onClick={() => setPickerOpen(true)}
                aria-label={t("screens4_22.entities.changeImage")}
              >
                {t("screens4_22.entities.changeImage")}
              </EditorButton>
              <EditorButton
                variant="outlined"
                color="inherit"
                startIcon={<AutoAwesomeOutlinedIcon />}
                onClick={() => setGeneratorOpen(true)}
              >
                {t("screens4_22.entities.retakeImage")}
              </EditorButton>
            </FlexRow>
          </FormField>
        )}

        {showIdentityFields && (
          <FlexColumn gap={SPACING.lg}>
            <FormField label={t("screens4_22.entities.kind")}>
              <ToggleGroup
                value={values.kind}
                exclusive
                onChange={handleKindChange}
                size="small"
                segmented
              >
                {ENTITY_KINDS.map((k) => (
                  <ToggleOption key={k} value={k}>
                    {t(`screens4_22.entities.kinds.${k}`)}
                  </ToggleOption>
                ))}
              </ToggleGroup>
            </FormField>

            <TextInput
              label={t("screens4_22.entities.name")}
              required
              value={values.name}
              onChange={(e) => onChange("name", e.target.value)}
              size="small"
              compact={!showExtendedFields}
            />
          </FlexColumn>
        )}

        <FlexColumn gap={SPACING.md}>
          <TextArea
            label={t("screens4_22.entities.promptDescription", {
              defaultValue: "Prompt description"
            })}
            required
            helperText={t("screens4_22.entities.descriptorHelp")}
            value={values.descriptor}
            onChange={(next) => onChange("descriptor", next)}
            minRows={showExtendedFields ? 3 : 2}
            size="small"
            compact={!showExtendedFields}
            assistContext={entityAssistContext(values.kind, values.name)}
          />

          {showExtendedFields &&
            (notesExpanded || values.description.trim().length > 0 ? (
              <TextArea
                label={t("screens4_22.entities.productionNotes", {
                  defaultValue: "Production notes"
                })}
                helperText={t("screens4_22.entities.productionNotesHelp", {
                  defaultValue:
                    "Internal notes or backstory for your team. Not sent to generation prompts."
                })}
                value={values.description}
                onChange={(next) => onChange("description", next)}
                minRows={2}
                size="small"
              />
            ) : (
              <Box sx={{ alignSelf: "flex-start" }}>
                <EditorButton
                  variant="text"
                  color="inherit"
                  size="small"
                  startIcon={<AddOutlinedIcon />}
                  onClick={() => setNotesExpanded(true)}
                >
                  {t("screens4_22.entities.addProductionNotes", {
                    defaultValue: "Add production notes"
                  })}
                </EditorButton>
              </Box>
            ))}
        </FlexColumn>

        {showExtendedFields && <Divider />}

        <FlexColumn gap={SPACING.lg}>
          {values.kind === "character" && (
            <Autocomplete<AutocompleteOption, false, true>
              freeSolo
              forcePopupIcon
              options={voiceOptions}
              value={selectedVoiceValue}
              getOptionLabel={(option) =>
                typeof option === "string" ? option : option.label
              }
              isOptionEqualToValue={(option, val) =>
                typeof val === "string"
                  ? option.value === val
                  : option.value === val.value
              }
              onChange={(_e, next) => {
                if (typeof next === "string") {
                  onChange("voiceId", next);
                } else {
                  onChange("voiceId", next?.value ?? "");
                }
              }}
              onInputChange={(_e, nextInput, reason) => {
                if (reason === "input") {
                  const matched = voiceOptions.find(
                    (option) => option.label === nextInput
                  );
                  onChange("voiceId", matched ? matched.value : nextInput);
                } else if (reason === "clear") {
                  onChange("voiceId", "");
                }
              }}
              label={t("screens4_22.entities.voice", {
                defaultValue: "Voice (optional)"
              })}
              placeholder={t("screens4_22.entities.voicePlaceholder", {
                defaultValue: "Choose a voice or enter a custom ID"
              })}
              size="small"
              compact={!showExtendedFields}
              sx={{
                "& .MuiInputBase-input::placeholder": {
                  color: theme.vars.palette.text.secondary,
                  opacity: 1
                }
              }}
            />
          )}

          {!showExtendedFields || tagsExpanded || values.tags.length > 0 ? (
            <FormField
              label={t("screens4_22.entities.tagsLabel", {
                defaultValue: "Tags"
              })}
              htmlFor={tagInputId}
            >
              <Box
                onClick={() => tagInputRef.current?.focus()}
                sx={{
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  gap: SPACING.xs,
                  minHeight: CONTROL.height.md,
                  px: SPACING.sm,
                  py: SPACING.xs,
                  borderRadius: BORDER_RADIUS.sm,
                  border: `1px solid ${theme.vars.palette.divider}`,
                  backgroundColor: theme.vars.palette.background.paper,
                  cursor: "text",
                  transition: MOTION.border,
                  "&:hover": {
                    borderColor: theme.vars.palette.text.secondary
                  },
                  "&:focus-within": {
                    borderColor: theme.vars.palette.primary.main
                  }
                }}
              >
                {values.tags.map((tag, idx) => (
                  <Chip
                    key={`${tag}-${idx}`}
                    label={tag}
                    compact
                    onDelete={() => handleRemoveTag(idx)}
                  />
                ))}
                <Box
                  ref={tagInputRef}
                  id={tagInputId}
                  component="input"
                  type="text"
                  value={tagDraft}
                  onChange={handleTagDraftChange}
                  onKeyDown={handleTagKeyDown}
                  onBlur={() => {
                    if (tagDraft.trim()) {
                      commitTagsFromText(tagDraft);
                    }
                  }}
                  placeholder={
                    values.tags.length === 0
                      ? t("screens4_22.entities.tagsPlaceholder", {
                          defaultValue: "Add a tag and press Enter…"
                        })
                      : t("screens4_22.entities.tagsAddMore", {
                          defaultValue: "Add tag…"
                        })
                  }
                  sx={{
                    flex: 1,
                    minWidth: 100,
                    border: "none",
                    outline: "none",
                    background: "transparent",
                    color: theme.vars.palette.text.primary,
                    ...TYPOGRAPHY.sans.body,
                    "&::placeholder": {
                      color: theme.vars.palette.text.secondary,
                      opacity: 1
                    }
                  }}
                />
              </Box>
            </FormField>
          ) : (
            <Box sx={{ alignSelf: "flex-start" }}>
              <EditorButton
                variant="text"
                color="inherit"
                size="small"
                startIcon={<AddOutlinedIcon />}
                onClick={handleExpandTags}
              >
                {t("screens4_22.entities.addTag", {
                  defaultValue: "Add tag"
                })}
              </EditorButton>
            </Box>
          )}

          {showExtendedFields &&
            (paletteExpanded ||
            values.palette.length > 0 ||
            values.kind === "style" ? (
              <FormField
                label={t("screens4_22.entities.palette", {
                  defaultValue: "Color palette"
                })}
                helperText={t("screens4_22.entities.paletteHelp", {
                  defaultValue:
                    "Key colors that define this reference's visual look."
                })}
              >
                <FlexColumn gap={SPACING.md}>
                  {values.palette.length > 0 ? (
                    <FlexRow gap={SPACING.sm} wrap>
                      {values.palette.map((swatch, idx) => (
                        <FlexRow
                          key={`${swatch.hex}-${idx}`}
                          align="center"
                          gap={SPACING.sm}
                          sx={{
                            border: `1px solid ${theme.vars.palette.divider}`,
                            borderRadius: BORDER_RADIUS.sm,
                            backgroundColor: theme.vars.palette.background.paper,
                            pl: SPACING.xs,
                            pr: SPACING.xs,
                            py: SPACING.micro
                          }}
                        >
                          <Box
                            component="input"
                            type="color"
                            value={toFullHexColor(swatch.hex)}
                            onChange={(e) =>
                              handleUpdateSwatchHex(idx, e.target.value)
                            }
                            aria-label={t(
                              "screens4_22.entities.palettePickColor",
                              {
                                defaultValue: "Pick a color"
                              }
                            )}
                            sx={{
                              width: 22,
                              height: 22,
                              p: 0,
                              border: `1px solid ${theme.vars.palette.divider}`,
                              borderRadius: BORDER_RADIUS.xs,
                              background: "transparent",
                              cursor: "pointer",
                              flexShrink: 0,
                              "&::-webkit-color-swatch-wrapper": { p: 0 },
                              "&::-webkit-color-swatch": {
                                border: "none",
                                borderRadius: BORDER_RADIUS.xs
                              },
                              "&::-moz-color-swatch": {
                                border: "none",
                                borderRadius: BORDER_RADIUS.xs
                              }
                            }}
                          />
                          <FlexRow align="baseline" gap={SPACING.xs}>
                            {swatch.name && (
                              <Text size="small">{swatch.name}</Text>
                            )}
                            <Caption
                              color="secondary"
                              sx={{ ...TYPOGRAPHY.mono.caption }}
                            >
                              {swatch.hex}
                            </Caption>
                          </FlexRow>
                          <CloseButton
                            onClick={() => handleRemoveSwatch(idx)}
                            tooltip={t("screens4_22.entities.paletteRemove", {
                              color: swatch.name || swatch.hex,
                              defaultValue: "Remove color {{color}}"
                            })}
                            buttonSize="small"
                          />
                        </FlexRow>
                      ))}
                    </FlexRow>
                  ) : (
                    <Caption color="secondary">
                      {t("screens4_22.entities.paletteEmpty", {
                        defaultValue: "No colors added yet."
                      })}
                    </Caption>
                  )}

                  <FlexRow gap={SPACING.sm} align="center" wrap>
                    <Box
                      component="input"
                      type="color"
                      value={toFullHexColor(newSwatchHex)}
                      onChange={(e) => setNewSwatchHex(e.target.value)}
                      aria-label={t("screens4_22.entities.palettePickColor", {
                        defaultValue: "Pick a color"
                      })}
                      sx={{
                        width: CONTROL.height.sm,
                        height: CONTROL.height.sm,
                        p: 0,
                        border: `1px solid ${theme.vars.palette.divider}`,
                        borderRadius: BORDER_RADIUS.sm,
                        background: "transparent",
                        cursor: "pointer",
                        flexShrink: 0,
                        "&::-webkit-color-swatch-wrapper": { p: 0 },
                        "&::-webkit-color-swatch": {
                          border: "none",
                          borderRadius: BORDER_RADIUS.xs
                        },
                        "&::-moz-color-swatch": {
                          border: "none",
                          borderRadius: BORDER_RADIUS.xs
                        }
                      }}
                    />
                    <Box sx={{ width: 108, flexShrink: 0 }}>
                      <TextInput
                        placeholder={t(
                          "screens4_22.entities.paletteHexPlaceholder",
                          { defaultValue: "#3b82f6" }
                        )}
                        value={newSwatchHex}
                        onChange={(e) => setNewSwatchHex(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            handleAddSwatch();
                          }
                        }}
                        size="small"
                      />
                    </Box>
                    <Box sx={{ flex: 1, minWidth: 130 }}>
                      <TextInput
                        placeholder={t(
                          "screens4_22.entities.paletteNamePlaceholder",
                          { defaultValue: "Color name (optional)" }
                        )}
                        value={newSwatchName}
                        onChange={(e) => setNewSwatchName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            handleAddSwatch();
                          }
                        }}
                        size="small"
                      />
                    </Box>
                    <EditorButton
                      variant="outlined"
                      color="inherit"
                      size="small"
                      startIcon={<AddOutlinedIcon />}
                      disabled={!normalizedNewHex}
                      onClick={handleAddSwatch}
                      sx={{ flexShrink: 0 }}
                    >
                      {t("screens4_22.entities.paletteAdd", {
                        defaultValue: "Add color"
                      })}
                    </EditorButton>
                  </FlexRow>
                </FlexColumn>
              </FormField>
            ) : (
              <Box sx={{ alignSelf: "flex-start" }}>
                <EditorButton
                  variant="text"
                  color="inherit"
                  size="small"
                  startIcon={<AddOutlinedIcon />}
                  onClick={() => setPaletteExpanded(true)}
                >
                  {t("screens4_22.entities.paletteAdd", {
                    defaultValue: "Add color"
                  })}
                </EditorButton>
              </Box>
            ))}

          {showExtendedFields && lora && (lora.url || lora.asset_id) && (
            <FlexRow align="center" gap={SPACING.sm}>
              <Chip
                compact
                label={t("screens4_22.entities.loraAttached", {
                  defaultValue: "LoRA attached"
                })}
              />
              {typeof lora.scale === "number" && (
                <Caption color="secondary">{`scale ${lora.scale}`}</Caption>
              )}
            </FlexRow>
          )}
        </FlexColumn>
      </FlexColumn>

      {showImageField && (
        <>
          <EntityAssetPickerDialog
            open={pickerOpen}
            onClose={() => setPickerOpen(false)}
            onPick={handlePickImage}
            projectId={projectId}
          />
          {generatorOpen ? (
            <GenerateReferenceDialog
              open
              name={values.name.trim()}
              kind={values.kind}
              descriptor={values.descriptor}
              currentAssetId={values.referenceAssetId}
              onClose={() => setGeneratorOpen(false)}
              onPick={handleGeneratedImage}
            />
          ) : null}
        </>
      )}
    </>
  );
};

export const EntityEditorFields = memo(EntityEditorFieldsInternal);
