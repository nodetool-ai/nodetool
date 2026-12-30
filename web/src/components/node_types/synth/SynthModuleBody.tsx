/**
 * SynthModuleBody — shared bespoke body for the modular-synthesis audio
 * nodes. Renders a Eurorack-style faceplate: input jacks on the left
 * (HandleColumn), a module label strip, optional waveform selector / mode
 * toggle / ADSR preview, and a grid of rotary knobs for the numeric
 * parameters. Per-node configuration lives in `synthModules.ts`.
 */

import React, { memo, useCallback, useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";

import { ToggleGroup, ToggleOption } from "../../ui_primitives";
import HandleColumn from "../../node/HandleColumn";
import { NodeOutputs } from "../../node/NodeOutputs";
import NodeProgress from "../../node/NodeProgress";

import type { NodeMetadata } from "../../../stores/ApiTypes";
import type { NodeData } from "../../../stores/NodeData";
import { useBespokePropertyWriter } from "../../../hooks/nodes/useBespokePropertyWriter";
import { useWebsocketRunner } from "../../../stores/WorkflowRunner";
import AdsrPreview from "./AdsrPreview";
import SynthKnob from "./SynthKnob";
import {
  SYNTH_MODULE_CONFIGS,
  type SynthAccent
} from "./synthModules";
import { AUDIO_EFFECT_CONFIGS } from "./audioEffectModules";
import WaveformSelector from "./WaveformSelector";
import "./SynthModuleBody.css";

const ACCENT_FALLBACK: SynthAccent = "primary";

interface SynthModuleBodyProps {
  id: string;
  nodeType: string;
  nodeMetadata: NodeMetadata;
  data: NodeData;
  workflowId: string;
  status?: string;
  isOutputNode: boolean;
}

const SynthModuleBodyInner: React.FC<SynthModuleBodyProps> = ({
  id,
  nodeType,
  nodeMetadata,
  data,
  workflowId,
  status,
  isOutputNode
}) => {
  const { t } = useTranslation();

  const config = SYNTH_MODULE_CONFIGS[nodeType] ?? AUDIO_EFFECT_CONFIGS[nodeType];
  const accentColor = `var(--nt-color-${config?.accent ?? ACCENT_FALLBACK})`;

  const inputProperties = useMemo(() => {
    const names = new Set(config?.inputs ?? []);
    return (nodeMetadata.properties ?? []).filter((p) => names.has(p.name));
  }, [config, nodeMetadata.properties]);

  const props = data.properties ?? {};

  const { setProperty, setPropertyComplete } = useBespokePropertyWriter({
    nodeId: id,
    nodeType
  });

  // Live parameter path: while a patch is running, knob/selector changes are
  // also pushed straight into the running job's node instance, so the sound
  // follows the knob. Throttled to chunk-ish cadence; trailing value wins.
  const updateRunningNodeProperties = useWebsocketRunner(
    (s) => s.updateRunningNodeProperties
  );
  const liveThrottle = useRef<{
    timer: ReturnType<typeof setTimeout> | null;
    pending: Record<string, unknown>;
  }>({ timer: null, pending: {} });
  const pushLive = useCallback(
    (name: string, value: unknown) => {
      const t = liveThrottle.current;
      t.pending[name] = value;
      if (t.timer !== null) {
        return;
      }
      t.timer = setTimeout(() => {
        t.timer = null;
        const updates = t.pending;
        t.pending = {};
        updateRunningNodeProperties(id, updates);
      }, 33);
    },
    [id, updateRunningNodeProperties]
  );
  useEffect(() => {
    const t = liveThrottle.current;
    return () => {
      if (t.timer !== null) {
        clearTimeout(t.timer);
      }
    };
  }, []);

  const handleKnobChange = useCallback(
    (name: string, v: number) => {
      setProperty(name, v);
      pushLive(name, v);
    },
    [pushLive, setProperty]
  );

  const handleWaveformChange = useCallback(
    (value: string) => {
      setProperty(config!.waveform!.name, value);
      pushLive(config!.waveform!.name, value);
      setPropertyComplete();
    },
    [config, pushLive, setProperty, setPropertyComplete]
  );

  const handleModeChange = useCallback(
    (_: React.MouseEvent<HTMLElement>, value: string | null) => {
      if (value !== null) {
        setProperty(config!.modeToggle!.name, value);
        pushLive(config!.modeToggle!.name, value);
        setPropertyComplete();
      }
    },
    [config, pushLive, setProperty, setPropertyComplete]
  );

  const handleToggleChange = useCallback(
    (name: string, value: boolean) => {
      setProperty(name, value);
      pushLive(name, value);
      setPropertyComplete();
    },
    [pushLive, setProperty, setPropertyComplete]
  );

  if (!config) {
    return null;
  }

  const numberProp = (name: string, def: number): number => {
    const v = Number(props[name]);
    return Number.isFinite(v) ? v : def;
  };

  return (
    <div
      className="synth-module-body"
      data-bespoke-body="SynthModule"
    >
      <HandleColumn id={id} properties={inputProperties} />
      {inputProperties.length > 0 && (
        <div className="jack-labels" aria-hidden="true">
          {inputProperties.map((p) => (
            <span key={p.name} className="jack-label">
              {p.name.replace(/_/g, " ")}
            </span>
          ))}
        </div>
      )}

      <span className="module-label">{config.label}</span>

      {config.waveform && (
        <WaveformSelector
          options={config.waveform.options}
          value={String(props[config.waveform.name] ?? config.waveform.default)}
          accentColor={accentColor}
          onChange={handleWaveformChange}
        />
      )}

      {config.modeToggle && (
        <ToggleGroup
          quiet
          className="mode-toggle nodrag"
          size="small"
          exclusive
          value={String(
            props[config.modeToggle.name] ?? config.modeToggle.default
          )}
          onChange={handleModeChange}
          aria-label={t("i18n-next64.synth.module.mode")}
        >
          {config.modeToggle.options.map((o) => (
            <ToggleOption key={o.value} value={o.value}>
              {t(`i18n-next64.synth.modeOptions.${o.value}`, {
                defaultValue: o.label
              })}
            </ToggleOption>
          ))}
        </ToggleGroup>
      )}

      {config.toggles?.map((toggle) => {
        const on =
          props[toggle.name] === undefined
            ? toggle.default
            : Boolean(props[toggle.name]);
        return (
          <ToggleGroup
          quiet
            key={toggle.name}
            className="mode-toggle nodrag"
            size="small"
            exclusive
            value={on ? toggle.name : null}
            onChange={() => handleToggleChange(toggle.name, !on)}
            aria-label={t(`i18n-next64.synth.toggleLabels.${toggle.name}`, {
              defaultValue: toggle.label
            })}
          >
            <ToggleOption value={toggle.name}>
              {t(`i18n-next64.synth.toggleLabels.${toggle.name}`, {
                defaultValue: toggle.label
              })}
            </ToggleOption>
          </ToggleGroup>
        );
      })}

      {config.adsrPreview && (
        <div className="adsr-preview">
          <AdsrPreview
            attack={numberProp("attack", 0.01)}
            decay={numberProp("decay", 0.1)}
            sustain={numberProp("sustain", 0.7)}
            release={numberProp("release", 0.3)}
            accentColor={accentColor}
          />
        </div>
      )}

      {config.knobs.length > 0 && (
        <div className="knob-grid">
          {config.knobs.map((spec) => (
            <SynthKnob
              key={spec.name}
              spec={spec}
              value={numberProp(spec.name, spec.default)}
              accentColor={accentColor}
              onChange={handleKnobChange}
              onCommit={setPropertyComplete}
            />
          ))}
        </div>
      )}

      {!isOutputNode && (
        <div className="outputs-row">
          <NodeOutputs id={id} outputs={nodeMetadata.outputs} />
        </div>
      )}

      {status === "running" && <NodeProgress id={id} workflowId={workflowId} />}
    </div>
  );
};

export const SynthModuleBody = memo(SynthModuleBodyInner);
SynthModuleBody.displayName = "SynthModuleBody";
export default SynthModuleBody;
