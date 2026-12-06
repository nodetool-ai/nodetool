/**
 * Notification popups for routes without a workspace.
 *
 * The workspace shell hosts the popups, offset beside its inspector. Studio,
 * the standalone tutorials page and the single-document routes have no shell,
 * so a toast raised there was never shown. This host renders the popups only
 * while no shell has registered its own, so a toast shows once on every route.
 */

import React, { Suspense, useEffect, useSyncExternalStore } from "react";

const Alert = React.lazy(() => import("./Alert"));

let hosts = 0;
const listeners = new Set<() => void>();
const announce = (): void => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const getHosts = (): number => hosts;

/** Marks the caller as the mounted popup host while it is mounted. */
export const useRegisterAlertHost = (): void => {
  useEffect(() => {
    hosts += 1;
    announce();
    return () => {
      hosts -= 1;
      announce();
    };
  }, []);
};

export const FallbackAlertHost: React.FC = () => {
  const registered = useSyncExternalStore(subscribe, getHosts, getHosts);
  if (registered > 0) {
    return null;
  }
  return (
    <Suspense fallback={null}>
      <Alert />
    </Suspense>
  );
};

export default FallbackAlertHost;
