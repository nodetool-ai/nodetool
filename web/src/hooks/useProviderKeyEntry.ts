import { useCallback, useState } from "react";

import type { KeySurface } from "@nodetool-ai/analytics";
import useSecretsStore, { type SecretValidation } from "../stores/SecretsStore";
import { noteProviderKeySaved } from "../lib/funnelAnalytics";

/** How a stored key stands with its provider after a save. */
export type KeyEntryStatus = "verified" | "unavailable" | "rejected";

export interface KeyEntryOutcome {
  status: KeyEntryStatus;
  /** The probe's answer. Absent when a rejected key was saved anyway. */
  validation?: SecretValidation;
}

export interface ProviderKeyEntry {
  value: string;
  /** Typing also clears a rejection, since it was about the old value. */
  setValue: (value: string) => void;
  saving: boolean;
  /** The provider refused the typed key. Nothing was stored. */
  rejected: boolean;
  /** Storing the key failed, which says nothing about the key itself. */
  saveFailed: boolean;
  /** Probe the typed key and store it unless the provider refuses it. */
  save: () => Promise<void>;
  /** Store a key the provider refused. The person's call. */
  saveAnyway: () => Promise<void>;
  /** Empty the field and clear its errors. */
  reset: () => void;
}

/**
 * One pasted API key: probe it, refuse to store a key the provider rejects
 * unless the person insists, and store it. The provider connect dialog and
 * the worker key card share this sequence, and each reports the outcome in
 * its own words through `onSaved`.
 */
export const useProviderKeyEntry = (
  secretKey: string | undefined,
  onSaved: (outcome: KeyEntryOutcome) => void,
  surface: KeySurface
): ProviderKeyEntry => {
  const updateSecret = useSecretsStore((s) => s.updateSecret);
  const validateSecret = useSecretsStore((s) => s.validateSecret);
  const [value, setValueState] = useState("");
  const [saving, setSaving] = useState(false);
  const [rejected, setRejected] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);

  const setValue = useCallback((next: string) => {
    setValueState(next);
    setRejected(false);
  }, []);

  const reset = useCallback(() => {
    setValueState("");
    setRejected(false);
    setSaveFailed(false);
  }, []);

  const run = useCallback(
    async (force: boolean) => {
      const trimmed = value.trim();
      if (!secretKey || !trimmed || saving) {
        return;
      }
      setSaving(true);
      setSaveFailed(false);
      try {
        let outcome: KeyEntryOutcome = { status: "rejected" };
        if (!force) {
          const validation = await validateSecret(secretKey, trimmed);
          if (validation.status === "invalid") {
            setRejected(true);
            return;
          }
          outcome = {
            status: validation.status === "valid" ? "verified" : "unavailable",
            validation
          };
        }
        await updateSecret(secretKey, trimmed);
        noteProviderKeySaved(secretKey, surface);
        setValueState("");
        setRejected(false);
        onSaved(outcome);
      } catch {
        setSaveFailed(true);
      } finally {
        setSaving(false);
      }
    },
    [secretKey, value, saving, validateSecret, updateSecret, onSaved, surface]
  );

  const save = useCallback(() => run(false), [run]);
  const saveAnyway = useCallback(() => run(true), [run]);

  return { value, setValue, saving, rejected, saveFailed, save, saveAnyway, reset };
};
