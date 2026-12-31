import { memo, useState } from "react";
import { useTranslation } from "react-i18next";
import { GAME_MAX_PHYSICS_MATERIALS_3D, gamePhysicsMaterial3D, type GameDocument3D, type GameEntity3D, type GamePhysicsMaterial3D } from "@nodetool-ai/protocol";
import { DeleteOutlineIcon } from "@nodetool-ai/ui/icons";

import { Caption, FieldError, FlexColumn, InspectorFieldRow, InspectorValueInput, SPACING } from "../../../ui_primitives";
import { AddButton, FieldGroup, RowAction } from "../InspectorParts";
import SchemaFields from "../SchemaFields";
import { gameSchemaFields } from "../schemaForm";
import "./PhysicsMaterialsEditor.css";

const MATERIAL_FIELDS = gameSchemaFields(gamePhysicsMaterial3D);

function renameColliders(entities: readonly GameEntity3D[], from: string, to: string): GameEntity3D[] {
  return entities.map((entity) => entity.collider3d?.physicsMaterial === from ? { ...entity, collider3d: { ...entity.collider3d, physicsMaterial: to } } : entity);
}

/** Renames a material, keeping its position in the record, and every collider reference in scenes and prefabs. */
export function renamePhysicsMaterial3D(document: GameDocument3D, from: string, to: string): GameDocument3D {
  return {
    ...document,
    physicsMaterials: Object.fromEntries(Object.entries(document.physicsMaterials ?? {}).map(([name, material]) => [name === from ? to : name, material])),
    scenes: document.scenes.map((scene) => ({ ...scene, entities: renameColliders(scene.entities, from, to) })),
    prefabs: Object.fromEntries(Object.entries(document.prefabs).map(([id, prefab]) => [id, { ...prefab, entities: renameColliders(prefab.entities, from, to) }]))
  };
}

/**
 * Removes a material. Colliders are not changed, so while a collider still names the
 * material, applying the edit fails validation with unknown_physics_material and the
 * inspector reports the error instead of removing the material.
 */
export function removePhysicsMaterial3D(document: GameDocument3D, name: string): GameDocument3D {
  const { [name]: _removed, ...rest } = document.physicsMaterials ?? {};
  const next: GameDocument3D = { ...document, physicsMaterials: rest };
  if (Object.keys(rest).length === 0) { delete next.physicsMaterials; }
  return next;
}

interface PhysicsMaterialsEditorProps {
  readonly document: GameDocument3D;
  readonly onDocument: (next: GameDocument3D, label: string) => void;
}

function PhysicsMaterialsEditor({ document, onDocument }: PhysicsMaterialsEditorProps) {
  const { t } = useTranslation();
  const materials = document.physicsMaterials ?? {};
  const names = Object.keys(materials);
  const [renameError, setRenameError] = useState<string | null>(null);
  const rename = (material: string, raw: string): void => {
    const name = raw.trim();
    if (!name || name === material) { setRenameError(null); return; }
    if (names.includes(name)) { setRenameError(t("game.physics.errors.materialExists", { name })); return; }
    setRenameError(null);
    onDocument(renamePhysicsMaterial3D(document, material, name), t("game.physics.actions.renameMaterial"));
  };
  const addMaterial = (): void => {
    let index = names.length + 1;
    while (names.includes(`material${index}`)) { index += 1; }
    onDocument({ ...document, physicsMaterials: { ...materials, [`material${index}`]: gamePhysicsMaterial3D.parse({}) } }, t("game.physics.actions.addMaterial"));
  };
  const change = (name: string, value: unknown): void => {
    const parsed = gamePhysicsMaterial3D.safeParse(value);
    if (parsed.success) { onDocument({ ...document, physicsMaterials: { ...materials, [name]: parsed.data } }, t("game.physics.actions.changeMaterial")); }
  };
  return <FlexColumn gap={SPACING.xs} className="nt-web-physics-materials-editor-b1587b-sx-1">
    <Caption>{t("game.physics.description")}</Caption>
    {Object.entries(materials).map(([name, material]: [string, GamePhysicsMaterial3D], index) => <FieldGroup key={`${index}:${name}`} title={name}
      actions={<RowAction icon={<DeleteOutlineIcon />} label={t("game.physics.actions.removeMaterial", { name })}
        onClick={() => onDocument(removePhysicsMaterial3D(document, name), t("game.physics.actions.removeMaterialLabel"))} />}>
      <InspectorFieldRow label={t("game.physics.fields.name")}><InspectorValueInput grow ariaLabel={t("game.physics.accessibility.materialName", { name })} value={name} onCommit={(raw) => rename(name, raw)} /></InspectorFieldRow>
      <SchemaFields schema={MATERIAL_FIELDS} value={material} path={`physicsMaterials.${name}`} onChange={(value) => change(name, value)} />
    </FieldGroup>)}
    {renameError && <FieldError alert>{renameError}</FieldError>}
    <AddButton disabled={names.length >= GAME_MAX_PHYSICS_MATERIALS_3D} onClick={addMaterial}>{t("game.physics.actions.addMaterialButton")}</AddButton>
  </FlexColumn>;
}

export default memo(PhysicsMaterialsEditor);
