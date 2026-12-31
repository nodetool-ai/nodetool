import {
  createContext,
  createElement,
  useContext,
  type ReactElement,
  type ReactNode
} from "react";
import type { CoreHost } from "./ports.js";

const HostContext = createContext<CoreHost | null>(null);

// React keys are strings. Weak keys distinguish objects without keeping a
// closed workspace, its credentials or its draft store alive.
const identities = new WeakMap<CoreHost, number>();
let nextIdentity = 1;

function identity(value: CoreHost): number {
  const known = identities.get(value);
  if (known !== undefined) {
    return known;
  }
  const id = nextIdentity++;
  identities.set(value, id);
  return id;
}

/** Reset view state before rendering content owned by a different host. */
export function editorHostKey(
  host: CoreHost,
  documentId: string,
  viewId?: string
): string {
  return JSON.stringify([
    identity(host),
    host.userId,
    host.projectId,
    Boolean(host.readOnly),
    documentId,
    viewId
  ]);
}

export interface EditorRootProps<Slots = never> {
  readonly documentId: string;
  readonly host: CoreHost;
  readonly slots?: Slots;
}

export function EditorHostProvider({
  host,
  children
}: {
  readonly host: CoreHost;
  readonly children?: ReactNode;
}): ReactElement {
  return createElement(HostContext.Provider, { value: host }, children);
}

export function useOptionalHost(): CoreHost | null {
  return useContext(HostContext);
}

export function useHost(): CoreHost {
  const host = useContext(HostContext);
  if (!host) {
    throw new Error("Mount the editor inside EditorHostProvider.");
  }
  return host;
}

export function usePort<K extends keyof CoreHost>(name: K): CoreHost[K] {
  return useHost()[name];
}
