import { useCallback, useState, type ComponentType } from "react";
import { withTypingSafeValue, type ControlledMonacoProps } from "./withTypingSafeValue.js";

type Component = ComponentType<ControlledMonacoProps>;
let pending: Promise<Component> | undefined;

async function configureEditor(): Promise<Component> {
  const [{ loader, Editor }, monaco, workers] = await Promise.all([
    import("@monaco-editor/react"),
    import("monaco-editor"),
    import("./monacoWorkers.js")
  ]);
  if (!self.MonacoEnvironment?.getWorker) {
    workers.installMonacoWorkers();
  }
  loader.config({ monaco });
  return withTypingSafeValue(Editor);
}

export function useMonacoEditor(): {
  MonacoEditor: Component | null;
  monacoLoadError: boolean;
  isMonacoLoading: boolean;
  loadMonacoIfNeeded: () => Promise<void>;
} {
  const [MonacoEditor, setEditor] = useState<Component | null>(null);
  const [monacoLoadError, setError] = useState(false);
  const loadMonacoIfNeeded = useCallback(async () => {
    pending ??= configureEditor();
    try {
      const component = await pending;
      setEditor(() => component);
    } catch {
      pending = undefined;
      setError(true);
    }
  }, []);
  return {
    MonacoEditor, monacoLoadError, isMonacoLoading: !MonacoEditor && !monacoLoadError, loadMonacoIfNeeded
  };
}
