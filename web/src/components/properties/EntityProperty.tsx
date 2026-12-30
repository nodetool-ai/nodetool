import { memo, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AddOutlinedIcon as AddIcon } from "@nodetool-ai/ui/icons";
import type { Entity } from "@nodetool-ai/protocol";

import isEqual from "../../utils/isEqual";
import PropertyLabel from "../node/PropertyLabel";
import type { PropertyProps } from "../node/PropertyInput.types";
import EntityPickerDialog from "../entities/EntityPickerDialog";
import {
  Box,
  Chip,
  EditorButton,
  FlexRow,
  SPACING
} from "../ui_primitives";
import "./EntityProperty.css";

/**
 * Pick entities from the library for an `entity` or `list[entity]` property.
 *
 * The picker writes the whole Entity object, but only the id is identity: the
 * rest is a cache the runtime refreshes from the library.
 */
const EntityProperty = (props: PropertyProps<Entity | Entity[] | null>) => {
  const { property, value, onChange, propertyIndex } = props;
  const { t } = useTranslation("translation", { keyPrefix: "i18n-next40" });
  const multiple = property.type?.type === "list";
  const id = `entity-${property.name}-${propertyIndex}`;
  const [pickerOpen, setPickerOpen] = useState(false);

  const selected: Entity[] = useMemo(() => {
    if (Array.isArray(value)) {
      return value;
    }
    return value ? [value] : [];
  }, [value]);

  const handlePick = useCallback(
    (picked: Entity) => {
      if (!multiple) {
        onChange(picked);
        return;
      }
      if (selected.some((entity) => entity.id === picked.id)) {
        return;
      }
      onChange([...selected, picked]);
    },
    [multiple, onChange, selected]
  );

  const handleRemove = useCallback(
    (entityId: string) => {
      if (!multiple) {
        onChange(null);
        return;
      }
      onChange(selected.filter((entity) => entity.id !== entityId));
    },
    [multiple, onChange, selected]
  );

  const addLabel = multiple ? t("entity.add") : t("entity.pick");

  return (
    <>
      <PropertyLabel
        name={property.name}
        description={property.description}
        id={id}
      />
      <FlexRow gap={SPACING.micro} align="center" wrap>
        {selected.map((entity) => (
          <Chip
            key={entity.id}
            compact
            variant="outlined"
            label={entity.name || t("entity.untitled")}
            icon={
              <Box
                className="nt-entity-property-dot"
                data-kind={entity.kind}
              />
            }
            className="nt-entity-property-chip"
            onDelete={() => handleRemove(entity.id)}
          />
        ))}
        <EditorButton
          density="compact"
          startIcon={<AddIcon />}
          onClick={() => setPickerOpen(true)}
        >
          {addLabel}
        </EditorButton>
      </FlexRow>
      <EntityPickerDialog
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        onSelect={handlePick}
        title={addLabel}
      />
    </>
  );
};

export default memo(EntityProperty, isEqual);
