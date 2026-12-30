/**
 * The only permanent chrome: a tool rail on the left and the board title.
 */

import { useRef, useState } from "react";
import NearMeOutlinedIcon from "@mui/icons-material/NearMeOutlined";
import PanToolOutlinedIcon from "@mui/icons-material/PanToolOutlined";
import TitleIcon from "@mui/icons-material/Title";
import StickyNote2OutlinedIcon from "@mui/icons-material/StickyNote2Outlined";
import GestureIcon from "@mui/icons-material/Gesture";
import ArrowOutwardIcon from "@mui/icons-material/ArrowOutward";
import AutoAwesomeIcon from "@mui/icons-material/AutoAwesome";
import AddPhotoAlternateOutlinedIcon from "@mui/icons-material/AddPhotoAlternateOutlined";
import FitScreenOutlinedIcon from "@mui/icons-material/FitScreenOutlined";
import ForumOutlinedIcon from "@mui/icons-material/ForumOutlined";

import { useCanvasStageHandleRef } from "./CanvasStageContext";
import { useCreativeCanvas, useCreativeCanvasStoreApi } from "./CreativeCanvasStore";
import { isImageUploadActive } from "./imageUploadState";
import { RecoverableCompletionsControl } from "./RecoverableCompletionsControl";
import type { CanvasTool } from "./types";
import {
  Box,
  Divider,
  FlexRow,
  FloatingToolbar,
  InlineEditableText,
  SPACING,
  Text,
  ToolbarIconButton,
  UndoRedoButtons,
  Z_INDEX,
  getSpacingPx
} from "../ui_primitives";

const EDGE = getSpacingPx(SPACING.xl);

const TOOLS: { tool: CanvasTool; label: string; key: string; icon: React.ReactNode }[] = [
  { tool: "select", label: "Select", key: "V", icon: <NearMeOutlinedIcon /> },
  { tool: "hand", label: "Pan", key: "H", icon: <PanToolOutlinedIcon /> },
  { tool: "text", label: "Text", key: "T", icon: <TitleIcon /> },
  { tool: "note", label: "Note: click a picture to pin it there", key: "N", icon: <StickyNote2OutlinedIcon /> },
  { tool: "pen", label: "Pen: circle, cross out, write", key: "P", icon: <GestureIcon /> },
  { tool: "arrow", label: "Arrow", key: "A", icon: <ArrowOutwardIcon /> }
];

interface CanvasToolbarProps {
  onAddImages: (files: File[]) => void;
  onGenerateImage: () => void;
}

export const CanvasToolbar = ({
  onAddImages,
  onGenerateImage
}: CanvasToolbarProps): React.ReactElement => {
  const store = useCreativeCanvasStoreApi();
  const tool = useCreativeCanvas((state) => state.tool);
  const title = useCreativeCanvas((state) => state.title);
  const canUndo = useCreativeCanvas((state) => state.past.length > 0);
  const canRedo = useCreativeCanvas((state) => state.future.length > 0);
  const agentOpen = useCreativeCanvas((state) => state.agentOpen);
  const saveStatus = useCreativeCanvas((state) => state.saveStatus);
  const mediaSyncState = useCreativeCanvas((state) => {
    let hasPending = false;
    let hasLocalOnly = false;
    for (const item of state.items) {
      if (item.type !== "image" || item.assetId) {
        continue;
      }
      if (
        item.uploadStatus === "failed" ||
        (item.uploadStatus === "pending" &&
          !isImageUploadActive(item.id, item.mediaKey))
      ) {
        return "failed" as const;
      }
      if (item.uploadStatus === "pending") {
        hasPending = true;
      } else if (item.mediaKey) {
        hasLocalOnly = true;
      }
    }
    if (hasPending) {
      return "pending" as const;
    }
    if (hasLocalOnly) {
      return "local-only" as const;
    }
    return "synced" as const;
  });
  const stageRef = useCanvasStageHandleRef();
  const fileRef = useRef<HTMLInputElement>(null);
  const [editingTitle, setEditingTitle] = useState(false);

  const statusLabel =
    saveStatus === "conflict"
      ? "Sync conflict"
      : saveStatus === "saving"
        ? "Saving…"
        : saveStatus === "error"
          ? "Save failed"
          : mediaSyncState === "failed"
            ? "Local only · upload failed"
            : mediaSyncState === "pending"
              ? "Uploading media…"
              : mediaSyncState === "local-only"
                ? "Local media only"
                : "Saved";

  const statusColor =
    saveStatus === "conflict" ||
    saveStatus === "error" ||
    mediaSyncState === "failed"
      ? "error"
      : "secondary";

  return (
    <>
      <FlexRow
        sx={{ position: "absolute", top: EDGE, left: EDGE, zIndex: Z_INDEX.sticky, alignItems: "center", gap: SPACING.md }}
      >
        <InlineEditableText
          value={title}
          editing={editingTitle}
          onEditingChange={setEditingTitle}
          onCommit={(next) => store.getState().setTitle(next)}
          ariaLabel="Canvas title"
          stopPropagation
        />
        <Text size="smaller" color={statusColor}>
          {statusLabel}
        </Text>
      </FlexRow>

      <FloatingToolbar
        orientation="vertical"
        aria-label="Canvas tools"
        sx={{ position: "absolute", left: EDGE, top: "50%", transform: "translateY(-50%)", zIndex: Z_INDEX.sticky }}
      >
        {TOOLS.map((entry) => (
          <ToolbarIconButton
            key={entry.tool}
            icon={entry.icon}
            tooltip={entry.label}
            shortcut={[entry.key]}
            tooltipPlacement="right"
            active={tool === entry.tool}
            onClick={() => store.getState().setTool(entry.tool)}
          />
        ))}
        <Divider flexItem />
        <ToolbarIconButton
          icon={<AutoAwesomeIcon />}
          tooltip="Generate image"
          shortcut={["Enter"]}
          tooltipPlacement="right"
          onClick={onGenerateImage}
        />
        <ToolbarIconButton
          icon={<AddPhotoAlternateOutlinedIcon />}
          tooltip="Add images"
          tooltipPlacement="right"
          onClick={() => fileRef.current?.click()}
        />
        <ToolbarIconButton
          icon={<FitScreenOutlinedIcon />}
          tooltip="Fit board"
          shortcut={["Shift", "1"]}
          tooltipPlacement="right"
          onClick={() => stageRef?.current?.fitView({ duration: 300, padding: 0.15 })}
        />
        <Box
          component="input"
          ref={fileRef}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(event: React.ChangeEvent<HTMLInputElement>) => {
            onAddImages(Array.from(event.target.files ?? []));
            event.target.value = "";
          }}
        />
      </FloatingToolbar>

      <FloatingToolbar sx={{ position: "absolute", top: EDGE, right: EDGE, zIndex: Z_INDEX.sticky }}>
        <RecoverableCompletionsControl />
        <UndoRedoButtons
          canUndo={canUndo}
          canRedo={canRedo}
          onUndo={() => store.getState().undo()}
          onRedo={() => store.getState().redo()}
        />
        <Divider orientation="vertical" flexItem />
        <ToolbarIconButton
          icon={<ForumOutlinedIcon />}
          tooltip={agentOpen ? "Hide agent" : "Show agent"}
          shortcut={["Mod", "J"]}
          active={agentOpen}
          onClick={() => store.getState().setAgentOpen(!agentOpen)}
        />
      </FloatingToolbar>
    </>
  );
};
