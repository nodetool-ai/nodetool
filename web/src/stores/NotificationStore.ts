import { create } from "zustand";
import { sanitizeDisplayText } from "../utils/sanitizeDisplayText";
import { notifySystem } from "../utils/systemNotification";
import {
  browserExtensionSettingsLabel,
  isChromeExtensionError,
  openBrowserExtensionSettings
} from "../lib/chromeExtensionProvider";
import {
  NOTIFICATION_TIMEOUT_DEFAULT,
  NOTIFICATION_TIMEOUT_MIN,
  NOTIFICATION_TIMEOUT_MAX,
  NOTIFICATION_READING_WPM
} from "../config/constants";
export type NotificationType =
  | "info"
  | "debug"
  | "error"
  | "warning"
  | "progress"
  | "node"
  | "job"
  | "success";

interface NotificationAction {
  label: string;
  onClick: () => void | Promise<void>;
}

export interface Notification {
  id: string;
  type: NotificationType;
  content: string;
  timestamp: Date;
  timeout?: number;
  dismissable?: boolean;
  /**
   * Show it as a toast as well as in the bell. Left out, errors, warnings and
   * confirmations toast and the rest stay in the bell (see `showsToast`).
   * Pass `false` for background news the person did not trigger.
   */
  alert?: boolean;
  action?: NotificationAction;
  /** Optional key for deduplication. If not provided, type + content is used. */
  dedupeKey?: string;
  /** When true, replaces existing notifications with the same dedupeKey instead of accumulating. */
  replaceExisting?: boolean;
  /**
   * Also show a desktop notification while NodeTool is not focused. Use it
   * for results the user waits on, such as a finished run. Pass `title` to
   * name the source; the toast content is the body and `dedupeKey` the tag.
   */
  system?: boolean | { title?: string };
}

/**
 * Whether a notification shows as a toast. Errors, warnings and confirmations
 * do unless their caller opted out: a dot on the bell was the only sign of
 * "Snapshot saved" and of a finished export (UX study 26 D10, study-5-I5,
 * guideline 3.5), and of a blocked run (study-12-I3).
 */
const TOAST_BY_DEFAULT: ReadonlySet<NotificationType> = new Set([
  "error",
  "warning",
  "success"
]);

export const showsToast = (
  notification: Pick<Notification, "type" | "alert">
): boolean => notification.alert ?? TOAST_BY_DEFAULT.has(notification.type);

/** Time window in milliseconds within which duplicate notifications are suppressed. */
const DEDUPE_WINDOW_MS = 5000;

/** Calculate auto-dismiss timeout based on message length. Longer messages get more reading time. */
function calculateReadingTimeout(content: string): number {
  const wordCount = content.trim().split(/\s+/).filter(Boolean).length;
  const readingTimeMs = Math.ceil((wordCount / NOTIFICATION_READING_WPM) * 60 * 1000);
  return Math.max(
    NOTIFICATION_TIMEOUT_MIN,
    Math.min(NOTIFICATION_TIMEOUT_MAX, Math.max(readingTimeMs, NOTIFICATION_TIMEOUT_DEFAULT))
  );
}

export interface NotificationStore {
  notifications: Notification[];
  lastDisplayedTimestamp: Date | null;

  addNotification: (
    notification: Omit<Notification, "id" | "timestamp">
  ) => void;
  removeNotification: (id: string) => void;
  /** Dismiss every notification added with this `dedupeKey`. */
  removeNotificationsByKey: (dedupeKey: string) => void;
  clearNotifications: () => void;
  updateLastDisplayedTimestamp: (timestamp: Date) => void;
}

export const useNotificationStore = create<NotificationStore>()((set, get) => ({
  notifications: [],
  lastDisplayedTimestamp: null,

  addNotification: (notification) => {
    const content = sanitizeDisplayText(notification.content);
    const autoExtensionAction =
      !notification.action &&
      (notification.type === "error" || notification.type === "warning") &&
      isChromeExtensionError(content)
        ? {
            label: browserExtensionSettingsLabel(),
            onClick: openBrowserExtensionSettings
          }
        : undefined;
    const sanitizedNotification: Omit<Notification, "id" | "timestamp"> = {
      ...notification,
      content
    };
    if (autoExtensionAction) {
      sanitizedNotification.action = autoExtensionAction;
    }

    // Deduplicate: skip if an identical notification was added recently
    const now = new Date();
    const key =
      sanitizedNotification.dedupeKey ??
      `${sanitizedNotification.type}:${sanitizedNotification.content}`;
    const isDuplicate = get().notifications.some((existing) => {
      const existingKey =
        existing.dedupeKey ?? `${existing.type}:${existing.content}`;
      return (
        existingKey === key &&
        now.getTime() - existing.timestamp.getTime() < DEDUPE_WINDOW_MS
      );
    });

    if (isDuplicate && !sanitizedNotification.replaceExisting) {
      console.debug("NOTIFICATION suppressed (duplicate):", sanitizedNotification);
      return;
    }

    if (sanitizedNotification.type === "warning") {
      console.warn("NOTIFICATION:", sanitizedNotification);
    } else if (sanitizedNotification.type === "error") {
      console.error("NOTIFICATION:", sanitizedNotification);
    } else {
      console.info("NOTIFICATION:", sanitizedNotification);
    }

    set((state) => {
      // When replaceExisting is true, remove previous notifications with the same key
      const base = sanitizedNotification.replaceExisting
        ? state.notifications.filter((existing) => {
            const existingKey =
              existing.dedupeKey ?? `${existing.type}:${existing.content}`;
            return existingKey !== key;
          })
        : state.notifications;

      return {
        notifications: [
          ...base,
          {
            ...sanitizedNotification,
            id: crypto.randomUUID(),
            timestamp: now,
            timeout: sanitizedNotification.timeout ?? calculateReadingTimeout(sanitizedNotification.content)
          }
        ]
      };
    });

    if (sanitizedNotification.system) {
      notifySystem({
        title:
          typeof sanitizedNotification.system === "object"
            ? sanitizedNotification.system.title
            : undefined,
        body: sanitizedNotification.content,
        tag: sanitizedNotification.dedupeKey
      });
    }
  },
  removeNotification: (id: string) => {
    set((state) => ({
      notifications: state.notifications.filter(
        (notification) => notification.id !== id
      )
    }));
  },
  removeNotificationsByKey: (dedupeKey: string) => {
    set((state) => ({
      notifications: state.notifications.filter(
        (notification) => notification.dedupeKey !== dedupeKey
      )
    }));
  },
  clearNotifications: () => {
    set({ notifications: [] });
  },
  updateLastDisplayedTimestamp: (timestamp: Date) => {
    set({ lastDisplayedTimestamp: timestamp });
  }
}));
