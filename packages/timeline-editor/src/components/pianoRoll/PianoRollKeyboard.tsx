/**
 * The keyboard column down the left of the piano roll.
 *
 * Drawn on a canvas rather than built from 128 elements: it scrolls in lock
 * step with the note grid, so a DOM row per semitone would be 128 nodes
 * repositioned on every wheel tick. Clicking a key auditions it through the
 * track's own voice, which is how you find a pitch before you write it.
 */

import React, { memo, useCallback, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

import type { MidiInstrument } from "@nodetool-ai/timeline";
import { useOptionalHost } from "@nodetool-ai/editor-kit/host";
import { useColorScheme } from "@nodetool-ai/ui";

import { useOptionalTimelineInstance } from "../../stores/TimelineInstance.js";
import { playAuditionNote } from "./auditionNote.js";
import { pickPianoRollColors, schemePalette } from "./pianoRollColors.js";
import {
  isBlackKey,
  pitchName,
  pitchToY,
  yToPitch,
  type PianoRollGeometry
} from "./pianoRollGeometry.js";
import "../../styles/midiStep.css";

/** Width of the keyboard column. */
export const KEYBOARD_WIDTH_PX = 56;
/** A black key is drawn short, the way it sits on a real keyboard. */
const BLACK_KEY_WIDTH_RATIO = 0.62;
/** A row narrower than this has no room for a name. */
const MIN_LABEL_ROW_HEIGHT_PX = 9;
/** A key name's gap from the keyboard's right edge. */
const KEY_LABEL_INSET_PX = 4;

interface PianoRollKeyboardProps {
  geometry: PianoRollGeometry;
  heightPx: number;
  instrument: MidiInstrument | undefined;
  /** Click a key: select every note of that pitch. Shift adds to the selection. */
  onSelectPitch?: (pitch: number, additive: boolean) => void;
}

export const PianoRollKeyboard: React.FC<PianoRollKeyboardProps> = memo(
  ({ geometry, heightPx, instrument, onSelectPitch }) => {
    const { t } = useTranslation();
    const { mode, systemMode } = useColorScheme();
    const activeMode = (mode === "system" ? systemMode : mode) ?? "dark";
    const host = useOptionalHost();
    const instance = useOptionalTimelineInstance();
    const canvasRef = useRef<HTMLCanvasElement | null>(null);

    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas || heightPx <= 0) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const colors = pickPianoRollColors(
        activeMode === "light" ? "light" : "dark",
        canvas
      );
      const lightPalette = schemePalette("light");
      const darkPalette = schemePalette("dark");
      const dpr =
        typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
      canvas.width = KEYBOARD_WIDTH_PX * dpr;
      canvas.height = heightPx * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      ctx.fillStyle = lightPalette.background?.paper ?? colors.noteSelected;
      ctx.fillRect(0, 0, KEYBOARD_WIDTH_PX, heightPx);

      const rows = Math.ceil(heightPx / geometry.rowHeightPx) + 1;
      ctx.textBaseline = "middle";
      const canvasStyle = getComputedStyle(canvas);
      ctx.font = `${canvasStyle.fontSize} ${canvasStyle.fontFamily}`;
      for (let row = 0; row < rows; row++) {
        const pitch = geometry.rows
          ? geometry.rows.pitches[(geometry.topRow ?? 0) + row]
          : geometry.topPitch - row;
        if (pitch === undefined || pitch < 0 || pitch > 127) continue;
        const y = pitchToY(pitch, geometry);
        if (isBlackKey(pitch)) {
          ctx.fillStyle = darkPalette.background?.default ?? colors.blackRow;
          ctx.fillRect(
            0,
            y,
            KEYBOARD_WIDTH_PX * BLACK_KEY_WIDTH_RATIO,
            geometry.rowHeightPx
          );
        }
        // The keys stay ivory in both modes, so seams use the light scheme's
        // divider. Two white keys meet under the middle of a black key, and
        // directly at E-F and B-C, as on a real keyboard.
        ctx.strokeStyle = lightPalette.divider ?? colors.gridLine;
        const pc = pitch % 12;
        const seamY = isBlackKey(pitch)
          ? Math.round(y + geometry.rowHeightPx / 2) + 0.5
          : pc === 0 || pc === 5
            ? Math.round(y + geometry.rowHeightPx) + 0.5
            : null;
        if (seamY !== null) {
          ctx.beginPath();
          ctx.moveTo(isBlackKey(pitch) ? KEYBOARD_WIDTH_PX * BLACK_KEY_WIDTH_RATIO : 0, seamY);
          ctx.lineTo(KEYBOARD_WIDTH_PX, seamY);
          ctx.stroke();
        }
        // Only C is labelled: every row named turns the column into a wall of
        // text, and C is what you count octaves from. Collapse Mode shows few
        // rows, so it names every one.
        if ((geometry.rows || pitch % 12 === 0) && geometry.rowHeightPx >= MIN_LABEL_ROW_HEIGHT_PX) {
          ctx.fillStyle = lightPalette.text?.primary ?? colors.blackRow;
          ctx.textAlign = "right";
          ctx.fillText(
            pitchName(pitch),
            KEYBOARD_WIDTH_PX - KEY_LABEL_INSET_PX,
            y + geometry.rowHeightPx / 2
          );
        }
      }
    }, [activeMode, geometry, heightPx]);

    const handlePointerDown = useCallback(
      (e: React.PointerEvent<HTMLCanvasElement>) => {
        if (e.button !== 0) return;
        const rect = e.currentTarget.getBoundingClientRect();
        const pitch = yToPitch(e.clientY - rect.top, geometry);
        if (pitch < 0 || pitch > 127) return;
        onSelectPitch?.(pitch, e.shiftKey);
        if (!instrument) return;
        const media = host?.media;
        const vst = instance?.services.vst;
        const promise =
          media || vst
            ? playAuditionNote(instrument, pitch, undefined, undefined, { media, vst })
            : playAuditionNote(instrument, pitch);
        void promise.catch(() => undefined);
      },
      [geometry, host, instance, instrument, onSelectPitch]
    );

    return (
      <canvas
        ref={canvasRef}
        className="nt-timeline-midi-keyboard-canvas"
        style={{ height: heightPx }}
        onPointerDown={handlePointerDown}
        aria-label={t("pass3_20.pianoRoll.accessibility.pianoKeyboard")}
        role="img"
      />
    );
  }
);

PianoRollKeyboard.displayName = "PianoRollKeyboard";
