import { useDrawPalette } from "@nodetool-ai/ui";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { shallow } from "zustand/shallow";
import { useTranslation } from "react-i18next";
import {
  Node,
  NodeProps,
  ResizeDragEvent,
  useStore,
  useReactFlow
} from "@xyflow/react";

import { NodeData } from "../../stores/NodeData";
import { debounce } from "../../utils/lodashAlternatives";
import isEqual from "../../utils/isEqual";
import { runAsOneUndoEntry } from "../../utils/runAsOneUndoEntry";
import {
  parse,
  alpha,
  darken,
  brighten,
  desaturate,
  toHex
} from "../../utils/colorMath";
import { hexToRgba } from "../../utils/ColorUtils";
import { groupZoomScale } from "../../utils/groupZoomScale";
import { useWebsocketRunner } from "../../stores/WorkflowRunner";
import { useRunSelectedNodes } from "../../hooks/nodes/useRunSelectedNodes";
import ColorPicker from "../inputs/ColorPicker";
import NodeResizer from "./NodeResizer";
import NodeResizeHandle from "./NodeResizeHandle";
import { useNodes, useNodeStoreRef } from "../../contexts/NodeContext";
import type { NodeStoreState } from "../../stores/NodeStore";
import { useKeyPressed } from "../../stores/KeyPressedStore";
import RunGroupButton from "./RunGroupButton";
import BypassGroupButton from "./BypassGroupButton";
import { MoreVertIcon } from "@nodetool-ai/ui/icons";
import {
  Tooltip, ToolbarIconButton, Popover, FlexRow, FlexColumn,
  SPACING, SPACING_PX, CONTROL
} from "../ui_primitives";
import "./GroupNode.css";

const MIN_WIDTH = 200;
const MIN_HEIGHT = 200;
const GROUP_BG_OPACITY = 0.35;
const GROUP_BORDER_OPACITY = 0.5;
const HEADER_HEIGHT = CONTROL.height.md;
// Color arithmetic needs a resolved, opaque color rather than a CSS variable.
const resolveGroupHex = (raw: string | null | undefined, fallback: string): string => {
  if (!raw || raw.trim().startsWith("var(")) {return fallback;}
  try {
    return toHex(alpha(parse(raw), 1));
  } catch {
    return fallback;
  }
};

const GROUP_MENU_TEXT_STYLE: React.CSSProperties = {
  fontFamily: "var(--nt-font-sans)",
  fontSize: "var(--nt-font-size-label)",
  color: "var(--nt-color-text)"
};

const GroupNode: React.FC<NodeProps<Node<NodeData>>> = (props) => {
  const { t } = useTranslation();
  const drawPalette = useDrawPalette();
  const groupFallbackColor = drawPalette.grey[400];
  const altKeyPressed = useKeyPressed((state) => state.isKeyPressed("alt"));

  const nodeRef = useRef<HTMLDivElement>(null);
  const headerInputRef = useRef<HTMLInputElement>(null);
  const headerSizerRef = useRef<HTMLSpanElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const [headlineTextWidth, setHeadlineTextWidth] = useState(0);
  const reactFlow = useReactFlow();
  const [groupBodyWidth, setGroupBodyWidth] = useState(() => {
    const n = reactFlow.getNode(props.id);
    return n?.measured?.width ?? n?.width ?? MIN_WIDTH;
  });
  useEffect(() => {
    const el = nodeRef.current;
    if (!el) {return;}
    const update = (w: number) => {
      if (w > 0) {
        setGroupBodyWidth((prev) => (Math.abs(prev - w) < 0.5 ? prev : w));
      }
    };
    update(el.offsetWidth);
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        update(entry.contentRect.width);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const [menuOpen, setMenuOpen] = useState(false);
  // Local hover state for the header strip. A single transparent wrapper
  // div spans label + actions and serves as the hit region — cheap, no
  // global listeners, and unaffected by the body's pointer-events: none.
  const [headerHovered, setHeaderHovered] = useState(false);
  const onHeaderEnter = useCallback(() => setHeaderHovered(true), []);
  const onHeaderLeave = useCallback(() => setHeaderHovered(false), []);
  const store = useNodeStoreRef();

  const zoom = useStore((s) => s.transform[2]);
  const {
    label: labelScale,
    actions: actionsScale,
    outlineWidthPx,
    headerGapPx: screenGapPx
  } = groupZoomScale(zoom);

  const { updateNodeData, updateNode, setBypass } = useNodes(
    (state) => ({
      updateNodeData: state.updateNodeData,
      updateNode: state.updateNode,
      setBypass: state.setBypass
    }),
    shallow
  );

  // Optimization: Only subscribe to relevant booleans instead of full node/edge arrays
  // Combined into a single loop to halve O(N) operations during drag frames
  // Memoized to prevent returning a new object reference on every frame (which causes infinite re-renders)
  const childrenStatusSelector = useMemo(() => {
    let lastResult = {
      hasChildren: false,
      someChildrenBypassed: false,
      hasSelectedChild: false
    };
    return (state: ReturnType<typeof store.getState>) => {
      let hasChildren = false;
      let someChildrenBypassed = false;
      let hasSelectedChild = false;
      for (let i = 0; i < state.nodes.length; i++) {
        const node = state.nodes[i];
        if (node.parentId === props.id) {
          hasChildren = true;
          if (node.data.bypassed) {
            someChildrenBypassed = true;
          }
          if (node.selected) {
            hasSelectedChild = true;
          }
        }
        if (hasChildren && someChildrenBypassed && hasSelectedChild) {
          break;
        }
      }

      if (
        lastResult.hasChildren !== hasChildren ||
        lastResult.someChildrenBypassed !== someChildrenBypassed ||
        lastResult.hasSelectedChild !== hasSelectedChild
      ) {
        lastResult = { hasChildren, someChildrenBypassed, hasSelectedChild };
      }
      return lastResult;
    };
  }, [props.id]); // store is a stable ref that doesn't change
  const { hasChildren, someChildrenBypassed, hasSelectedChild } = useNodes(
    childrenStatusSelector
  );

  const state = useWebsocketRunner((state) => state.state);
  const isWorkflowRunning = useWebsocketRunner(
    (state) => state.state === "running"
  );
  const { runSelectedNodes } = useRunSelectedNodes();

  // Runs the group's children through the Run selected path, so inputs wired
  // from outside the group are seeded from cache, and upstream nodes without
  // a cached output run with them.
  const runWorkflow = useCallback(() => {
    const childIds = store
      .getState()
      .nodes.filter((node) => node.parentId === props.id)
      .map((node) => node.id);
    void runSelectedNodes(1, childIds);
  }, [runSelectedNodes, props.id, store]);

  const toggleBypassChildren = useCallback(() => {
    const state = store.getState();
    const childNodes = state.nodes.filter((node) => node.parentId === props.id);

    const isBypassed = childNodes.some((n) => n.data.bypassed);
    const shouldBypass = !isBypassed;

    runAsOneUndoEntry(store, () => {
      childNodes.forEach((node) => {
        setBypass(node.id, shouldBypass);
      });
    });
  }, [props.id, setBypass, store]);

  const nodeHoveredSelector = useMemo(() => {
    let lastHoveredNodes: string[] | null = null;
    let lastResult = false;
    return (state: NodeStoreState) => {
      if (state.hoveredNodes === lastHoveredNodes) {
        return lastResult;
      }
      lastHoveredNodes = state.hoveredNodes;
      lastResult = state.hoveredNodes.includes(props.id);
      return lastResult;
    };
  }, [props.id]);
  const nodeHovered = useNodes(nodeHoveredSelector);

  const [headline, setHeadline] = useState(
    (props.data.properties.headline as string | undefined) || t("i18n-next7.groupNode.defaultTitle")
  );

  const [color, setColor] = useState<string | null>(
    (props.data.properties.group_color as string) || "var(--palette-c_bg_group)"
  );
  const propsDataRef = useRef(props.data);
  propsDataRef.current = props.data;

  const handleResize = useCallback(
    (event: ResizeDragEvent) => {
      const newWidth = event.x;
      const newHeight = event.y;
      updateNodeData(props.id, {
        ...propsDataRef.current,
        size: { width: newWidth, height: newHeight }
      });
    },
    [props.id, updateNodeData]
  );

  const handlePillDoubleClick = (_e: React.MouseEvent) => {
    headerInputRef.current?.focus();
    headerInputRef.current?.select();
  };

  const debouncedHeadlineSave = useMemo(
    () =>
      debounce((newData: Record<string, unknown>) => {
        const d = propsDataRef.current;
        updateNodeData(props.id, {
          ...d,
          properties: { ...d.properties, ...newData }
        });
      }, 500),
    [props.id, updateNodeData]
  );
  // Write a pending rename instead of dropping it when the node unmounts.
  useEffect(() => () => debouncedHeadlineSave.flush(), [debouncedHeadlineSave]);

  // Follow outside changes (undo, agent edits) while the title isn't being
  // edited.
  const storedHeadline =
    (props.data.properties.headline as string | undefined) || t("i18n-next7.groupNode.defaultTitle");
  useEffect(() => {
    if (document.activeElement !== headerInputRef.current) {
      setHeadline(storedHeadline);
    }
  }, [storedHeadline]);
  const storedColor = props.data.properties.group_color as string | undefined;
  useEffect(() => {
    if (storedColor) {
      setColor(storedColor);
    }
  }, [storedColor]);

  const handleHeadlineChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const newHeadline = event.target.value;
      setHeadline(newHeadline);
      debouncedHeadlineSave({ headline: newHeadline });
    },
    [debouncedHeadlineSave]
  );

  const handleMenuToggle = useCallback(() => {
    setMenuOpen((v) => !v);
  }, []);
  const handleMenuClose = useCallback(() => {
    setMenuOpen(false);
  }, []);

  const handleColorChange = useCallback(
    (newColor: string | null) => {
      setColor(newColor);
      updateNodeData(props.id, {
        properties: {
          ...propsDataRef.current.properties,
          group_color: newColor
        }
      });
    },
    [props.id, updateNodeData]
  );

  // Measure the rendered text width using a hidden sizer span so the input
  // is sized exactly to its content (the `ch` unit overshoots for
  // proportional fonts, leaving visible trailing padding). useLayoutEffect
  // updates the width synchronously after DOM mutation but before paint,
  // so the input never flashes at the previous frame's width while typing.
  useLayoutEffect(() => {
    if (headerSizerRef.current) {
      setHeadlineTextWidth(headerSizerRef.current.offsetWidth);
    }
  }, [headline]);

  // Only react to Alt/Option when this group actually contains a selected
  // node — otherwise every group on the canvas would flip into the
  // "drag-out" mode (dimmed + pointer-receptive) whenever the modifier is
  // held for any reason.
  const modifierActive = altKeyPressed && hasSelectedChild;

  useEffect(() => {
    // Selectable group when Alt/Option is held AND this group owns a
    // selected child — enables drag-out and selection rectangle inside.
    if ((props.selectable ?? true) !== modifierActive) {
      updateNode(props.id, { selectable: modifierActive });
    }
  }, [updateNode, props.id, props.selectable, modifierActive]);

  // Bound the label to the group body width. Only reserve room for the
  // action cluster when it's actually visible — otherwise the label can use
  // the full group width.
  const actionsVisible = headerHovered || props.selected || menuOpen;
  const groupWorldWidth = groupBodyWidth;
  const actionsButtonCount = 2;
  const actionsBaseWidth =
    SPACING_PX.lg + actionsButtonCount * CONTROL.height.sm +
    (actionsButtonCount - 1) * SPACING_PX.sm;
  const actionsWorldWidth = actionsBaseWidth * actionsScale;
  const reservedRightWorld = actionsVisible ? actionsWorldWidth + SPACING_PX.md : 0;
  const availableLabelWorldWidth = Math.max(
    0,
    groupWorldWidth - reservedRightWorld
  );
  const labelMaxCssWidth = Math.max(SPACING_PX.xxl, availableLabelWorldWidth / labelScale);

  const colorTokens = useMemo(() => {
    const effectiveColor = resolveGroupHex(color, groupFallbackColor);
    const bodyTintHex = toHex(darken(desaturate(parse(effectiveColor), 1.4), 0.3));
    const bodyBg = hexToRgba(bodyTintHex, GROUP_BG_OPACITY);
    const labelBg = toHex(brighten(desaturate(parse(bodyTintHex), 0.4), 0.25));
    // The edge uses the brighter label tint so it still separates the panel
    // from the canvas when the fill is only a few pixels of color.
    const subtleOutline = hexToRgba(labelBg, GROUP_BORDER_OPACITY);
    return { bodyBg, subtleOutline, labelBg };
  }, [color, groupFallbackColor]);
  const { bodyBg, subtleOutline, labelBg } = colorTokens;

  // One 1px screen-space edge in every state, as on nodes; selection and
  // hover recolor it. An inset shadow draws it without changing the box.
  const rootStyle = useMemo<React.CSSProperties>(() => {
    const outlineColor = props.selected
      ? "var(--nt-color-primary)"
      : nodeHovered
        ? "color-mix(in srgb, var(--nt-color-primary) 60%, transparent)"
        : subtleOutline;
    return {
      border: "none",
      boxShadow: `inset 0 0 0 ${outlineWidthPx}px ${outlineColor}`,
      opacity: modifierActive ? 0.5 : nodeHovered ? 0.8 : 1,
      pointerEvents: modifierActive ? "all" : "none",
      backgroundColor: bodyBg
    };
  }, [props.selected, nodeHovered, subtleOutline, outlineWidthPx, modifierActive, bodyBg]);

  const headerStyle = useMemo<React.CSSProperties>(() => ({
    bottom: `calc(100% + ${screenGapPx}px)`,
    height: `${HEADER_HEIGHT * Math.max(labelScale, actionsScale)}px`
  }), [screenGapPx, labelScale, actionsScale]);

  // Plain title text over the frame, like a node title: the group color
  // marks the text, no filled pill.
  const labelDivStyle = useMemo<React.CSSProperties>(() => ({
    color: labelBg,
    bottom: 0,
    transform: `scale(${labelScale})`,
    maxWidth: `${labelMaxCssWidth}px`,
    overflow: "hidden"
  }), [labelBg, labelScale, labelMaxCssWidth]);

  const inputStyle = useMemo<React.CSSProperties>(() => ({
    width: `${Math.max(headlineTextWidth + SPACING_PX.micro, SPACING_PX.lg)}px`,
    color: labelBg,
    maxWidth: "unset"
  }), [headlineTextWidth, labelBg]);

  const actionsStyle = useMemo<React.CSSProperties>(() => ({
    bottom: 0,
    transform: `scale(${actionsScale})`,
    opacity: actionsVisible ? 1 : 0,
    pointerEvents: actionsVisible ? ("auto" as const) : ("none" as const)
  }), [actionsScale, actionsVisible]);

  const menuTextStyle = GROUP_MENU_TEXT_STYLE;

  return (
    <FlexRow
      ref={nodeRef}
      className={`nt-web-group-node group-node ${nodeHovered ? "hovered" : ""} ${props.selected ? "selected" : ""}`}
      style={rootStyle}
    >
      <div
        className="group-header"
        onPointerEnter={onHeaderEnter}
        onPointerLeave={onHeaderLeave}
        style={headerStyle}
      >
      <Tooltip
        placement="top"
        title={
          <span>
            <b>{t("i18n-next7.groupNode.selectGroup")}</b> <br />
            {t("i18n-next7.groupNode.selectInstructions")} <br />
            <br />
            <b>{t("i18n-next7.groupNode.editTitle")}</b> <br />
            {t("i18n-next7.groupNode.editInstructions")}
          </span>
        }
      >
        <FlexRow
          className="group-label node-drag-handle"
          onDoubleClick={handlePillDoubleClick}
          style={labelDivStyle}
        >
          <input
            ref={headerInputRef}
            spellCheck={false}
            className="nodrag"
            type="text"
            aria-label={t("i18n-next7.groupNode.headlineLabel")}
            value={headline}
            onChange={handleHeadlineChange}
            onBlur={debouncedHeadlineSave.flush}
            placeholder={t("i18n-next7.groupNode.defaultTitle")}
            style={inputStyle}
          />
          <span
            ref={headerSizerRef}
            aria-hidden
            className="title-sizer"
          >
            {headline || t("i18n-next7.groupNode.defaultTitle")}
          </span>
        </FlexRow>
      </Tooltip>

      <FlexRow
        className="group-actions nodrag"
        style={actionsStyle}
      >
        <Tooltip title={t("i18n-next7.groupNode.options")}>
          <ToolbarIconButton
            ref={menuButtonRef}
            title=""
            size="small"
            tabIndex={-1}
            className="menu-button nodrag"
            onClick={handleMenuToggle}
          >
            <MoreVertIcon />
          </ToolbarIconButton>
        </Tooltip>
        <RunGroupButton
          isWorkflowRunning={isWorkflowRunning}
          state={state}
          onClick={runWorkflow}
        />
      </FlexRow>

      <Popover
        open={menuOpen}
        anchorEl={menuButtonRef.current}
        onClose={handleMenuClose}
        placement="bottom-right"
      >
        <FlexColumn gap={SPACING.lg} padding={SPACING.lg}>
          {hasChildren && (
            <FlexRow align="center" justify="space-between" gap={SPACING.lg}>
              <span style={menuTextStyle}>
                {someChildrenBypassed ? t("i18n-next7.groupNode.enableAll") : t("i18n-next7.groupNode.disableAll")}
              </span>
              <BypassGroupButton
                isBypassed={someChildrenBypassed}
                onClick={toggleBypassChildren}
              />
            </FlexRow>
          )}
          <FlexRow align="center" justify="space-between" gap={SPACING.lg}>
            <span style={menuTextStyle}>
              {t("i18n-next7.groupNode.color")}
            </span>
            <ColorPicker
              buttonSize={CONTROL.height.xs}
              color={color || null}
              onColorChange={handleColorChange}
            />
          </FlexRow>
        </FlexColumn>
      </Popover>
      </div>

      {/* Help text — only shown on the group that currently has dragged
          nodes hovering over it, not every group on the canvas. */}
      <div className={`help-text ${nodeHovered ? "visible" : "none"}`}>
        <div>
          <b>{t("i18n-next7.groupNode.removeNodesHeading")}</b>
        </div>
        <ul>
          <li>{t("i18n-next7.groupNode.dragOutModifier")}</li>
          <li>{t("i18n-next7.groupNode.shakeToRemove")}</li>
        </ul>
      </div>

      <NodeResizeHandle
        minWidth={MIN_WIDTH}
        minHeight={MIN_HEIGHT}
        onResize={handleResize}
      />
      <NodeResizer minWidth={MIN_WIDTH} minHeight={MIN_HEIGHT} />
    </FlexRow>
  );
};

export default memo(GroupNode, isEqual);
