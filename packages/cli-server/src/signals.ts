export interface SignalProcess {
  on(event: NodeJS.Signals, listener: () => void): void;
  removeListener(event: NodeJS.Signals, listener: () => void): void;
}

export interface SignalTarget {
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  kill(signal?: NodeJS.Signals): boolean;
}

export function forwardedSignalsForPlatform(platform: NodeJS.Platform = process.platform): readonly NodeJS.Signals[] {
  return platform === "win32"
    ? ["SIGINT", "SIGTERM", "SIGBREAK"]
    : ["SIGINT", "SIGTERM", "SIGUSR2"];
}

/** Forward shutdown and drain signals to the server child until it exits. */
export function attachChildSignalForwarders(
  child: SignalTarget,
  proc: SignalProcess = process,
  platform: NodeJS.Platform = process.platform
): () => void {
  const listeners = new Map<NodeJS.Signals, () => void>();
  for (const signal of forwardedSignalsForPlatform(platform)) {
    const forward = (): void => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill(signal);
      }
    };
    listeners.set(signal, forward);
    proc.on(signal, forward);
  }
  return () => {
    for (const [signal, listener] of listeners) {
      proc.removeListener(signal, listener);
    }
  };
}
