import React, { useEffect, useState, useRef, memo, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertBanner,
  CloseButton,
  CopyButton,
  EditorButton,
  FlexRow,
  SPACING
} from "../ui_primitives";

import {
  useNotificationStore,
  showsToast,
  Notification
} from "../../stores/NotificationStore";
import { useRightPanelStore } from "../../stores/RightPanelStore";
import { NOTIFICATION_TIMEOUT_DEFAULT } from "../../config/constants";
import "./Alert.css";

const TRANSITION_DURATION = 300;
type AlertSeverity = "error" | "warning" | "info" | "success";

const mapTypeToSeverity = (type: Notification["type"]): AlertSeverity => {
  const typeMap: Record<string, AlertSeverity> = {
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
export const getAlertListStyle = (
  inspectorWidth = 0
): React.CSSProperties =>
  inspectorWidth > 0
    ? ({
        "--nt-alert-right": `calc(${inspectorWidth}px + var(--nt-space-lg))`
      } as React.CSSProperties)
    : {};


interface NotificationItemProps {
  notification: Notification;
  onClose: (id: string) => void;
}

const NotificationItem = memo(function NotificationItem({
  notification,
  onClose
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
    <li>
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

  const inspectorWidth = useRightPanelStore((state) =>
    inspectorShown && state.panel.isVisible ? state.panel.panelSize : 0
  );
  const listStyle = useMemo(
    () => getAlertListStyle(inspectorWidth),
    [inspectorWidth]
  );

  return (
    <ul style={listStyle} className="alert-list">
      {visibleNotifications.map((notification: Notification) => (
        <NotificationItem
          key={notification.id}
          notification={notification}
          onClose={handleClose}
        />
      ))}
    </ul>
  );
});

Alert.displayName = "Alert";

export default Alert;
