import { memo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { GameDocument3D, GameEntity3D } from "@nodetool-ai/protocol";
import { DeleteOutlineIcon } from "@nodetool-ai/ui/icons";

import { Box, Caption, Checkbox, CONTROL, FieldError, FlexColumn, FlexRow, InspectorValueInput, ScrollArea, SPACING, ToolbarIconButton, TruncatedText } from "../../../ui_primitives";
import { AddButton } from "../InspectorParts";
import "./CollisionMatrixEditor.css";

const ACTION_SX = { width: CONTROL.height.xs, height: CONTROL.height.xs, p: SPACING.none, flexShrink: 0 } as const;

/** The most named collision layers a 3D document declares, one per filter bit. */
export const MAX_COLLISION_LAYERS_3D = 16;

type CollisionPair = [string, string];

function samePair(pair: readonly [string, string], a: string, b: string): boolean {
  return pair[0] === a && pair[1] === b || pair[0] === b && pair[1] === a;
}

/** Returns the matrix with the pair removed when the layers collide, or listed when they do not. */
export function setCollisionPair(matrix: readonly (readonly [string, string])[], a: string, b: string, collide: boolean): CollisionPair[] {
  const rest = matrix.filter((pair) => !samePair(pair, a, b)).map(([left, right]): CollisionPair => [left, right]);
  return collide ? rest : [...rest, [a, b]];
}

function renameColliders(entities: readonly GameEntity3D[], from: string, to: string): GameEntity3D[] {
  return entities.map((entity) => entity.collider3d?.layer === from ? { ...entity, collider3d: { ...entity.collider3d, layer: to } } : entity);
}

/** Renames a layer in the layer list, the matrix, and every collider in scenes and prefabs. */
export function renameCollisionLayer3D(document: GameDocument3D, from: string, to: string): GameDocument3D {
  const next: GameDocument3D = {
    ...document,
    collisionLayers: (document.collisionLayers ?? []).map((name) => name === from ? to : name),
    scenes: document.scenes.map((scene) => ({ ...scene, entities: renameColliders(scene.entities, from, to) })),
    prefabs: Object.fromEntries(Object.entries(document.prefabs).map(([id, prefab]) => [id, { ...prefab, entities: renameColliders(prefab.entities, from, to) }]))
  };
  if (document.collisionMatrix) { next.collisionMatrix = document.collisionMatrix.map(([a, b]): CollisionPair => [a === from ? to : a, b === from ? to : b]); }
  return next;
}

/**
 * Removes a layer and its matrix pairs. Colliders are not changed, so while a collider
 * still names the layer, applying the edit fails validation with unknown_collision_layer
 * and the inspector reports the error instead of removing the layer.
 */
export function removeCollisionLayer3D(document: GameDocument3D, name: string): GameDocument3D {
  const next: GameDocument3D = { ...document, collisionLayers: (document.collisionLayers ?? []).filter((layer) => layer !== name) };
  if (document.collisionMatrix) { next.collisionMatrix = document.collisionMatrix.filter(([a, b]) => a !== name && b !== name); }
  return next;
}

interface CollisionMatrixEditorProps {
  readonly document: GameDocument3D;
  readonly onDocument: (next: GameDocument3D, label: string) => void;
}

function CollisionMatrixEditor({ document, onDocument }: CollisionMatrixEditorProps) {
  const { t } = useTranslation();
  const layers = document.collisionLayers ?? [];
  const matrix = document.collisionMatrix ?? [];
  const [renameError, setRenameError] = useState<string | null>(null);
  const collides = (a: string, b: string): boolean => !matrix.some((pair) => samePair(pair, a, b));
  const rename = (layer: string, raw: string): void => {
    const name = raw.trim();
    if (!name || name === layer) { setRenameError(null); return; }
    if (layers.includes(name)) { setRenameError(t("game.collision.errors.layerExists", { name })); return; }
    setRenameError(null);
    onDocument(renameCollisionLayer3D(document, layer, name), t("game.collision.actions.renameLayer"));
  };
  const addLayer = (): void => {
    let index = layers.length + 1;
    while (layers.includes(`layer${index}`)) { index += 1; }
    onDocument({ ...document, collisionLayers: [...layers, `layer${index}`] }, t("game.collision.actions.addLayer"));
  };
  const cells: ReactNode[] = [<Box key="corner" />];
  layers.forEach((layer, column) => cells.push(<Caption key={`head:${layer}`} title={layer} className="nt-web-collision-matrix-editor-4bbd8e-sx-1">{column + 1}</Caption>));
  layers.forEach((row, rowIndex) => {
    cells.push(<TruncatedText key={`row:${row}`} variant="caption" showTooltip>{`${rowIndex + 1} ${row}`}</TruncatedText>);
    layers.forEach((column, columnIndex) => cells.push(columnIndex > rowIndex ? <Box key={`${row}:${column}`} /> :
      <Checkbox key={`${row}:${column}`} compact size="small" checked={collides(row, column)}
        inputProps={{ "aria-label": t("game.collision.accessibility.collides", { row, column }) }}
        onChange={(_event, checked) => onDocument({ ...document, collisionMatrix: setCollisionPair(matrix, row, column, checked) },
          checked ? t("game.collision.actions.enable") : t("game.collision.actions.disable"))} />));
  });
  return <FlexColumn gap={SPACING.xs} className="nt-web-collision-matrix-editor-4bbd8e-sx-2">
    <Caption>{t("game.collision.description")}</Caption>
    {layers.map((layer, index) => <FlexRow key={`${index}:${layer}`} gap={SPACING.sm} align="center" className="nt-web-collision-matrix-editor-4bbd8e-sx-3">
      <Caption className="nt-web-collision-matrix-editor-4bbd8e-sx-4">{index + 1}</Caption>
      <InspectorValueInput grow ariaLabel={t("game.collision.accessibility.layerName", { index: index + 1 })} value={layer} onCommit={(raw) => rename(layer, raw)} />
      <ToolbarIconButton icon={<DeleteOutlineIcon fontSize="small" />} tooltip={t("game.collision.actions.removeLayer", { name: layer })} sx={ACTION_SX}
        onClick={() => onDocument(removeCollisionLayer3D(document, layer), t("game.collision.actions.removeLayerLabel"))} />
    </FlexRow>)}
    {renameError && <FieldError alert>{renameError}</FieldError>}
    <AddButton disabled={layers.length >= MAX_COLLISION_LAYERS_3D} onClick={addLayer}>{t("game.collision.actions.addLayerButton")}</AddButton>
    {layers.length > 0 && <ScrollArea direction="horizontal" thin>
      <Box role="group" aria-label={t("game.collision.accessibility.matrix")} sx={{ gridTemplateColumns: `minmax(0, max-content) repeat(${layers.length}, max-content)` }} className="nt-web-collision-matrix-editor-4bbd8e-sx-5">{cells}</Box>
    </ScrollArea>}
  </FlexColumn>;
}

export default memo(CollisionMatrixEditor);
