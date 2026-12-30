/** @jsxImportSource @emotion/react */
import { css } from "@emotion/react";
import React, { useEffect, useState, useRef, createRef, memo, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { AlertColor } from "@mui/material";
import { useTheme, type Theme } from "@mui/material/styles";
import {
  AlertBanner,
  CloseButton,
  CopyButton,
  EditorButton,
  FlexRow,
  SPACING,
  getSpacingPx
} from "../ui_primitives";
import { TransitionGroup, CSSTransition } from "react-transition-group";

import {
  useNotificationStore,
  showsToast,
  Notification
} from "../../stores/NotificationStore";
import { useRightPanelStore } from "../../stores/RightPanelStore";
import { NOTIFICATION_TIMEOUT_DEFAULT } from "../../config/constants";

const TRANSITION_DURATION = 300;
const ENTER_OFFSET_Y = 12;

const easing = {
  entering: "cubic-bezier(0, 0, 0.2, 1)",
  exiting: "cubic-bezier(0.4, 0, 1, 1)"
};
const MAX_WIDTH = "440px";
const mapTypeToSeverity = (type: Notification["type"]): AlertColor => {
  const typeMap: Record<string, AlertColor> = {
    error: "error",
    warning: "warning",
    info: "info",
    success: "success",
    progress: "info",
    debug: "info",
    node: "info",
    job: "info"
  };

  return typeMap[type] || "info";
};

/**
 * Toasts keep one place at every desktop width: the top right, left of the
 * inspector when it is open. A bottom placement covered the run button and a
 * top-right one over the inspector covered its Model field (UX study 4, D5).
 */
export const styles = (theme: Theme, inspectorWidth = 0) =>
  css({
    position: "fixed",
    top: "68px",
    right:
      inspectorWidth > 0
        ? `calc(${inspectorWidth}px + ${getSpacingPx(SPACING.lg)})`
        : "calc(2em + 24px)",
    margin: 0,
    padding: 0,
    zIndex: "var(--zIndex-popover)",
    display: "flex",
    flexDirection: "column",
    gap: getSpacingPx(SPACING.micro),
    alignItems: "flex-end",
    ".MuiAlert-root": {
      minHeight: "unset",
      paddingTop: getSpacingPx(SPACING.sm),
      paddingBottom: getSpacingPx(SPACING.sm),
      paddingLeft: getSpacingPx(SPACING.lg),
      paddingRight: getSpacingPx(SPACING.md),
      alignItems: "flex-start",
      "& .MuiAlert-icon": {
        marginRight: getSpacingPx(SPACING.md),
        paddingTop: getSpacingPx(SPACING.micro),
        opacity: 0.92,
        "& svg": {
          fontSize: "var(--fontSizeBig)",
          "--nt-icon-size": "var(--fontSizeBig)"
        }
      },
      "& .MuiAlert-action": {
        paddingTop: 0,
        marginRight: `-${getSpacingPx(SPACING.xs)}`,
        alignItems: "flex-start",
        "& .MuiIconButton-root": {
          padding: getSpacingPx(SPACING.xs)
        }
      }
    },
    ".MuiAlert-message": {
      flex: 1,
      minWidth: 0,
      padding: `${getSpacingPx(SPACING.xs)} 0 ${getSpacingPx(SPACING.micro)} 0`,
      lineHeight: 1.35,
      fontSize: "var(--fontSizeSmall)",
      overflowX: "hidden",
      overflowY: "auto",
      maxHeight: "240px",
      wordWrap: "break-word",
      overflowWrap: "break-word",
      whiteSpace: "pre-wrap"
    },
    ".MuiIconButton-root svg": {
      color: "var(--palette-grey-100)"
    },
    ".copy-button": {
      opacity: 0.8
    },
    li: {
      listStyleType: "none",
      maxWidth: MAX_WIDTH,
      "&.alert-enter": {
        opacity: 0,
        transform: `translateY(${ENTER_OFFSET_Y}px)`
      },
      "&.alert-enter-active": {
        opacity: 1,
        transform: "translateY(0)",
        transition: `opacity ${TRANSITION_DURATION}ms ${easing.entering}, transform ${TRANSITION_DURATION}ms ${easing.entering}`
      },
      "&.alert-exit": {
        opacity: 1,
        transform: "translateY(0)"
      },
      "&.alert-exit-active": {
        opacity: 0,
        transform: `translateY(${ENTER_OFFSET_Y}px)`,
        transition: `opacity ${TRANSITION_DURATION}ms ${easing.exiting}, transform ${TRANSITION_DURATION}ms ${easing.exiting}`
      }
    },
    // Phones: span the viewport between equal gutters instead of hugging
    // the text at a fixed offset from the right edge.
    [theme.breakpoints.down("sm")]: {
      top: "56px",
      bottom: "auto",
      left: getSpacingPx(SPACING.md),
      right: getSpacingPx(SPACING.md),
      alignItems: "stretch",
      li: {
        maxWidth: "none"
      }
    }
  });


interface NotificationItemProps {
  notification: Notification;
  nodeRef: React.RefObject<HTMLLIElement | null>;
  onClose: (id: string) => void;
  in?: boolean;
  onExited?: () => void;
}

const NotificationItem = memo(function NotificationItem({
  notification,
  nodeRef,
  onClose,
  in: inProp,
  onExited
}: NotificationItemProps) {
  const { t } = useTranslation();
  const handleClose = useCallback(() => {
    onClose(notification.id);
  }, [notification.id, onClose]);

  const handleActionClick = useCallback(async () => {
    await notification.action?.onClick();
    onClose(notification.id);
  }, [notification.action, notification.id, onClose]);

  return (
    <CSSTransition
      key={notification.id}
      in={inProp}
      nodeRef={nodeRef}
      timeout={300}
      classNames="alert"
      onExited={onExited}
    >
      <li ref={nodeRef}>
        <AlertBanner
          severity={mapTypeToSeverity(notification.type)}
          action={
            // At most one control besides dismiss: the notification's own
            // action, or copy when it has none.
            <FlexRow align="center" gap={SPACING.micro}>
              {notification.action ? (
                <EditorButton
                  color="inherit"
                  size="small"
                  onClick={handleActionClick}
                >
                  {notification.action.label}
                </EditorButton>
              ) : (
                (notification.dismissable ||
                  notification.type === "error") && (
                  <CopyButton
                    value={notification.content}
                    className="copy-button"
                    tooltip={t("i18n-next104-node.alert.copyMessage")}
                  />
                )
              )}
              <CloseButton onClick={handleClose} />
            </FlexRow>
          }
        >
          {notification.content}
        </AlertBanner>
      </li>
    </CSSTransition>
  );
});

NotificationItem.displayName = "NotificationItem";

interface AlertProps {
  /** True when the workflow editor's inspector can show at the right edge. */
  inspectorShown?: boolean;
}

const Alert: React.FC<AlertProps> = memo(({ inspectorShown = false }) => {
  // Use separate selectors to avoid re-rendering when unrelated store values change
  const notifications = useNotificationStore((state) => state.notifications);
  const removeNotification = useNotificationStore((state) => state.removeNotification);
  const lastDisplayedTimestamp = useNotificationStore((state) => state.lastDisplayedTimestamp);
  const updateLastDisplayedTimestamp = useNotificationStore((state) => state.updateLastDisplayedTimestamp);

  const [visibleNotifications, setVisibleNotifications] = useState<
    Notification[]
  >([]);

  const nodeRefs = useRef<Record<string, React.RefObject<HTMLLIElement>>>({});
  const [_show, setShow] = useState<Record<string, boolean>>({});
  // Store timeout IDs in a ref so they persist across effect re-runs
  const timeoutsRef = useRef<Map<string, ReturnType<typeof setTimeout>[]>>(new Map());
  // Track the timeout created in handleClose to prevent memory leaks
  const handleCloseTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Cleanup all timeouts on unmount
  useEffect(() => {
    const timeoutsMap = timeoutsRef.current;
    return () => {
      timeoutsMap.forEach((timeouts) => {
        timeouts.forEach(clearTimeout);
      });
      timeoutsMap.clear();
      if (handleCloseTimeoutRef.current) {
        clearTimeout(handleCloseTimeoutRef.current);
      }
    };
  }, []);

  useEffect(() => {
    // Clean up visible notifications that were removed from the store (e.g. via replaceExisting)
    const storeIds = new Set(notifications.map((n) => n.id));
    setVisibleNotifications((prev) => {
      const filtered = prev.filter((n) => storeIds.has(n.id));
      if (filtered.length === prev.length) {
        return prev;
      }
      // Clear timeouts for removed notifications
      prev.forEach((n) => {
        if (!storeIds.has(n.id)) {
          const timeouts = timeoutsRef.current.get(n.id);
          if (timeouts) {
            timeouts.forEach(clearTimeout);
            timeoutsRef.current.delete(n.id);
          }
        }
      });
      return filtered;
    });

    const lastDisplayedDate = new Date(lastDisplayedTimestamp || 0);
    const newNotifications = notifications.filter(
      (notification) =>
        showsToast(notification) &&
        new Date(notification.timestamp) > lastDisplayedDate
    );

    if (newNotifications.length === 0) {
      return;
    }

    setVisibleNotifications((prevNotifications) => {
      const combined = [...prevNotifications, ...newNotifications];
      // Deduplicate by id, preserving first-seen order.
      const seenIds = new Set<string>();
      const result: Notification[] = [];
      for (const notification of combined) {
        if (!seenIds.has(notification.id)) {
          seenIds.add(notification.id);
          result.push(notification);
        }
      }
      return result;
    });

    const latestTimestamp = newNotifications.reduce(
      (max, { timestamp }) =>
        new Date(timestamp) > max ? new Date(timestamp) : max,
      lastDisplayedDate
    );

    if (latestTimestamp > lastDisplayedDate) {
      updateLastDisplayedTimestamp(latestTimestamp);
    }

    newNotifications.forEach((notification) => {
      setShow((s) => ({ ...s, [notification.id]: true }));

      const showTimeout = setTimeout(() => {
        setShow((s) => ({ ...s, [notification.id]: false }));

        const removeTimeout = setTimeout(() => {
          setVisibleNotifications((prev) =>
            prev.filter((item) => item.id !== notification.id)
          );
          // Clean up tracked timeouts for this notification
          timeoutsRef.current.delete(notification.id);
        }, TRANSITION_DURATION);

        const existing = timeoutsRef.current.get(notification.id) || [];
        existing.push(removeTimeout);
        timeoutsRef.current.set(notification.id, existing);
      }, notification.timeout || NOTIFICATION_TIMEOUT_DEFAULT);

      const existing = timeoutsRef.current.get(notification.id) || [];
      existing.push(showTimeout);
      timeoutsRef.current.set(notification.id, existing);
    });
  }, [
    notifications,
    lastDisplayedTimestamp,
    updateLastDisplayedTimestamp
  ]);

  const handleClose = useCallback((id: string) => {
    setShow((s) => ({ ...s, [id]: false }));
    // Clear any existing timeout to prevent memory leaks
    if (handleCloseTimeoutRef.current) {
      clearTimeout(handleCloseTimeoutRef.current);
    }
    handleCloseTimeoutRef.current = setTimeout(() => {
      removeNotification(id);
      setVisibleNotifications((prev) =>
        prev.filter((notification) => notification.id !== id)
      );
    }, TRANSITION_DURATION);
  }, [removeNotification]);

  const theme = useTheme();
  const inspectorWidth = useRightPanelStore((state) =>
    inspectorShown && state.panel.isVisible ? state.panel.panelSize : 0
  );
  const listStyles = useMemo(
    () => styles(theme, inspectorWidth),
    [theme, inspectorWidth]
  );

  return (
    <TransitionGroup component="ul" css={listStyles} className="alert-list">
      {visibleNotifications.map((notification: Notification) => {
        if (!nodeRefs.current[notification.id]) {
          nodeRefs.current[notification.id] = createRef<HTMLLIElement>() as React.RefObject<HTMLLIElement>;
        }
        const nodeRef = nodeRefs.current[notification.id];

        return (
          <NotificationItem
            key={notification.id}
            notification={notification}
            nodeRef={nodeRef}
            onClose={handleClose}
          />
        );
      })}
    </TransitionGroup>
  );
});

Alert.displayName = "Alert";

export default Alert;
