/** A searchable, keyboard-accessible grid of host-provided preset cards. */
import React, {
  forwardRef,
  memo,
  useCallback,
  useMemo,
  useRef,
  useState
} from "react";
import { useTranslation } from "react-i18next";
import { CloseOutlinedIcon } from "../icons.js";
import { AutoGrid } from "./AutoGrid.js";
import { Caption } from "./Caption.js";
import { Chip } from "./Chip.js";
import { EmptyState } from "./EmptyState.js";
import { FlexColumn } from "./FlexColumn.js";
import { FlexRow } from "./FlexRow.js";
import { PresetCard, type PresetPresentation } from "./PresetCard.js";
import { SearchInput } from "./SearchInput.js";
import { SPACING } from "./spacing.js";

/** Narrowest card the grid lays out, in px. */
const MIN_CARD_WIDTH = 180;

const KINDS: ReadonlyArray<PresetPresentation["kind"]> = ["camera", "look", "effect"];

export interface PresetPickerProps {
  presets: readonly PresetPresentation[];
  /** Selected preset ids in stack order. */
  value: string[];
  maxSelection: number;
  onChange: (ids: string[]) => void;
  /** Limits the grid to one kind or generation mode. */
  filter?: { kind?: PresetPresentation["kind"]; mode?: string };
  /** The model family of the chosen model. Its badge reads as active. */
  activeFamily?: string | null;
  className?: string;
}

const matchesQuery = (text: string, query: string): boolean =>
  query
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => text.includes(word));

const PresetPickerInner = forwardRef<HTMLDivElement, PresetPickerProps>(
  (
    {
      presets,
      value,
      maxSelection,
      onChange,
      filter,
      activeFamily,
      className
    },
    ref
  ) => {
    const { t } = useTranslation();
    const gridRef = useRef<HTMLDivElement>(null);
    const [query, setQuery] = useState("");
    const [kind, setKind] = useState<PresetPresentation["kind"] | null>(null);
    const [tags, setTags] = useState<string[]>([]);
    const [activeId, setActiveId] = useState<string | null>(null);

    const scoped = useMemo(
      () =>
        presets.filter(
          (preset) =>
            (!filter?.kind || preset.kind === filter.kind) &&
            (!filter?.mode || preset.modes.includes(filter.mode))
        ),
      [presets, filter?.kind, filter?.mode]
    );

    const kinds = useMemo(
      () => KINDS.filter((k) => scoped.some((preset) => preset.kind === k)),
      [scoped]
    );
    const allTags = useMemo(
      () =>
        [
          ...new Set(
            scoped
              .filter((preset) => !kind || preset.kind === kind)
              .flatMap((preset) => preset.tags)
          )
        ].sort((a, b) => a.localeCompare(b)),
      [scoped, kind]
    );
    // A tag the selected kind doesn't offer has no chip to clear it, so it stops filtering.
    const activeTags = useMemo(
      () => tags.filter((tag) => allTags.includes(tag)),
      [tags, allTags]
    );

    const visible = useMemo(() => {
      const needle = query.trim().toLowerCase();
      return scoped.filter((preset) => {
        if (kind && preset.kind !== kind) {
          return false;
        }
        if (!activeTags.every((tag) => preset.tags.includes(tag))) {
          return false;
        }
        if (!needle) {
          return true;
        }
        return matchesQuery(
          [preset.name, preset.description, ...preset.tags, ...preset.aliases]
            .join(" ")
            .toLowerCase(),
          needle
        );
      });
    }, [scoped, kind, activeTags, query]);

    const byId = useMemo(
      () => new Map(presets.map((preset) => [preset.id, preset])),
      [presets]
    );

    const toggle = useCallback(
      (preset: PresetPresentation) => {
        onChange(
          value.includes(preset.id)
            ? value.filter((id) => id !== preset.id)
            : [...value, preset.id]
        );
      },
      [onChange, value]
    );

    const focusCard = useCallback((id: string) => {
      setActiveId(id);
      const cards = gridRef.current?.querySelectorAll<HTMLElement>(
        "[data-preset-id]"
      );
      cards?.forEach((card) => {
        if (card.dataset.presetId === id) {
          card.focus();
        }
      });
    }, []);

    const handleKeyDown = useCallback(
      (event: React.KeyboardEvent<HTMLDivElement>) => {
        const card = (event.target as HTMLElement).closest<HTMLElement>(
          "[data-preset-id]"
        );
        if (!card || visible.length === 0) {
          return;
        }
        const index = visible.findIndex(
          (preset) => preset.id === card.dataset.presetId
        );
        if (index < 0) {
          return;
        }
        const cards = [
          ...(gridRef.current?.querySelectorAll<HTMLElement>(
            "[data-preset-id]"
          ) ?? [])
        ];
        const firstTop = cards[0]?.offsetTop;
        const rowEnd = cards.findIndex((item) => item.offsetTop !== firstTop);
        const columns = rowEnd === -1 ? cards.length : rowEnd;
        const steps: Record<string, number | undefined> = {
          ArrowRight: 1,
          ArrowLeft: -1,
          ArrowDown: columns,
          ArrowUp: -columns
        };
        let next: number | undefined;
        if (event.key === "Home") {
          next = 0;
        } else if (event.key === "End") {
          next = visible.length - 1;
        } else if (steps[event.key] !== undefined) {
          next = Math.min(
            visible.length - 1,
            Math.max(0, index + (steps[event.key] as number))
          );
        }
        if (next === undefined) {
          return;
        }
        event.preventDefault();
        focusCard(visible[next].id);
      },
      [visible, focusCard]
    );

    const filtersActive = query.trim() !== "" || kind !== null || activeTags.length > 0;
    const clearFilters = useCallback(() => {
      setQuery("");
      setKind(null);
      setTags([]);
    }, []);

    const tabbableId =
      visible.find((preset) => preset.id === activeId)?.id ??
      visible.find((preset) => value.includes(preset.id))?.id ??
      visible[0]?.id;

    return (
      <FlexColumn ref={ref} className={className} gap={SPACING.lg}>
        <SearchInput
          value={query}
          onChange={setQuery}
          placeholder={t("preset_picker.searchPlaceholder")}
          ariaLabel={t("preset_picker.searchLabel")}
          fullWidth
        />
        {(kinds.length > 1 && !filter?.kind) || allTags.length > 0 ? (
          <FlexColumn gap={SPACING.xs}>
            {kinds.length > 1 && !filter?.kind ? (
              <FlexRow
                wrap
                gap={SPACING.xs}
                role="group"
                aria-label={t("preset_picker.kindLabel")}
              >
                <Chip
                  compact
                  label={t("preset_picker.allKinds")}
                  active={kind === null}
                  onClick={() => setKind(null)}
                />
                {kinds.map((k) => (
                  <Chip
                    key={k}
                    compact
                    label={t(`preset_picker.kind.${k}`)}
                    active={kind === k}
                    onClick={() => setKind(kind === k ? null : k)}
                  />
                ))}
              </FlexRow>
            ) : null}
            {allTags.length > 0 ? (
              <FlexRow
                wrap
                gap={SPACING.xs}
                role="group"
                aria-label={t("preset_picker.tagsLabel")}
              >
                {allTags.map((tag) => (
                  <Chip
                    key={tag}
                    compact
                    label={tag}
                    active={tags.includes(tag)}
                    onClick={() =>
                      setTags(
                        tags.includes(tag)
                          ? tags.filter((item) => item !== tag)
                          : [...tags, tag]
                      )
                    }
                  />
                ))}
              </FlexRow>
            ) : null}
          </FlexColumn>
        ) : null}
        <FlexRow
          wrap
          align="center"
          gap={SPACING.xs}
          role="group"
          aria-label={t("preset_picker.selectedLabel")}
        >
          {value.map((id) => {
            const preset = byId.get(id);
            const name = preset?.name ?? id;
            return (
              <Chip
                key={id}
                compact
                active
                label={name}
                onDelete={() => onChange(value.filter((item) => item !== id))}
                deleteIcon={
                  <CloseOutlinedIcon
                    titleAccess={t("preset_picker.remove", { name })}
                  />
                }
              />
            );
          })}
          <Caption color="secondary" role="status">
            {t("preset_picker.selectedCount", {
              count: value.length,
              max: maxSelection
            })}
          </Caption>
        </FlexRow>
        {visible.length === 0 ? (
          <EmptyState
            variant="no-results"
            size="small"
            actionText={
              filtersActive ? t("preset_picker.clearFilters") : undefined
            }
            onAction={filtersActive ? clearFilters : undefined}
          />
        ) : (
          <div
            ref={gridRef}
            className="nt-preset-picker__grid"
            role="listbox"
            aria-multiselectable="true"
            aria-label={t("preset_picker.listLabel")}
            onKeyDown={handleKeyDown}
          >
            <AutoGrid minItemWidth={MIN_CARD_WIDTH} gap={SPACING.md} role="presentation">
              {visible.map((preset) => {
                const selected = value.includes(preset.id);
                const blocked = !selected && preset.disabledReason !== undefined;
                return (
                  <PresetCard
                    key={preset.id}
                    role="option"
                    tabIndex={preset.id === tabbableId ? 0 : -1}
                    preset={preset}
                    selected={selected}
                    disabled={blocked}
                    disabledReason={preset.disabledReason}
                    activeFamily={activeFamily}
                    costHint={preset.costHint}
                    onFocus={() => setActiveId(preset.id)}
                    onClick={toggle}
                  />
                );
              })}
            </AutoGrid>
          </div>
        )}
      </FlexColumn>
    );
  }
);
PresetPickerInner.displayName = "PresetPicker";

export const PresetPicker = memo(PresetPickerInner);
PresetPicker.displayName = "PresetPicker";
