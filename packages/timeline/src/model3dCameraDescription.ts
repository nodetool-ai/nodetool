/**
 * A plain-language description of a `model3d` clip's camera move, for a video
 * model that takes no reference video.
 *
 * The words come from the camera the renderer draws, sampled across the clip:
 * its keyframes and its preset animations together. Sampling is what tells a
 * full circle from a camera that never moved, and a half circle to the right
 * from one to the left.
 */

import {
  MODEL3D_CAMERA_PROPERTIES,
  model3dFreeCameraBasis,
  model3dFreeCameraPose,
  resolveModel3DCamera,
  type Model3DCameraChannels,
  type Model3DFreeCameraPose
} from "./model3d.js";
import { compileClipAnimations, sampleAnimations } from "./animation/index.js";
import { resolveBeatAnimations } from "./animation/beat.js";
import { clipSteppedTime } from "./render/temporal.js";
import { clipSourceMsAt } from "./timeRemap.js";
import type { TimelineClip } from "./types.js";

/** What {@link describeModel3DCameraMove} says when nothing moves. */
export const MODEL3D_STATIC_CAMERA_DESCRIPTION =
  "The camera is static and holds one framing for the whole shot.";

/** Rotation below this many degrees is not described. */
const ANGLE_THRESHOLD_DEG = 3;
/** Translation below this fraction of the eye-to-target distance is not described. */
const DISTANCE_THRESHOLD = 0.05;
/** Lens change below this many degrees of field of view is not described. */
const FOV_THRESHOLD_DEG = 2;
/** A vertical move is a crane when the target rises less than this share of the eye's rise. */
const CRANE_TARGET_SHARE = 0.5;
/** Steps the clip is sampled in: a full circle is 10 degrees a step. */
const SAMPLE_STEPS = 36;
/** The camera channels do not depend on the frame, so any canvas reads them. */
const SAMPLE_CANVAS = { width: 1920, height: 1080, fps: 30 };

/** What a camera that moved and came back reads as. */
export const MODEL3D_RETURNING_CAMERA_DESCRIPTION =
  "The camera moves through the shot and returns to the framing it started on.";

/**
 * The camera channels at each sample instant, first to last. The last sample
 * is a millisecond inside the clip: a looping animation is back at its start
 * on the clip's end, which no frame shows.
 */
function sampleChannels(clip: TimelineClip): Model3DCameraChannels[] {
  // The renderer's camera path (`resolveAnimatedLayerProps`), without the
  // render module: that one loads Yoga, whose top-level await would make
  // every importer of this package asynchronous.
  const compiled = compileClipAnimations(
    resolveBeatAnimations(clip),
    clip.durationMs,
    SAMPLE_CANVAS,
    { staggerCount: 0, staggerUnit: "word" }
  );
  const samples: Model3DCameraChannels[] = [];
  const lastMs = Math.max(clip.durationMs - 1, 0);
  for (let step = 0; step <= SAMPLE_STEPS; step++) {
    const timeMs = clipSteppedTime(
      clip,
      clip.startMs + Math.min((clip.durationMs * step) / SAMPLE_STEPS, lastMs)
    );
    const sample = sampleAnimations(
      compiled,
      timeMs - clip.startMs,
      undefined,
      clipSourceMsAt(clip, timeMs)
    );
    const channels = {} as Model3DCameraChannels;
    for (const property of MODEL3D_CAMERA_PROPERTIES) {
      channels[property] = sample[property];
    }
    samples.push(channels);
  }
  return samples;
}

/** The sum of the absolute steps of `values`: how far a channel travelled. */
const travelOf = (values: readonly number[]): number =>
  values.reduce(
    (sum, value, index) => (index === 0 ? 0 : sum + Math.abs(value - values[index - 1])),
    0
  );

const RAD = 180 / Math.PI;

type Vec3 = readonly [number, number, number];

const sub = (a: Vec3, b: Vec3): [number, number, number] => [
  a[0] - b[0],
  a[1] - b[1],
  a[2] - b[2]
];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const length = (a: Vec3): number => Math.sqrt(dot(a, a));

/** Wrap an angle difference into -180..180. */
const wrapDeg = (deg: number): number => ((((deg + 180) % 360) + 360) % 360) - 180;

/**
 * "slowly", "quickly" or nothing, from a rate measured against the rate an
 * unremarkable move has. `rate` and `typical` share a unit per second.
 */
function pace(rate: number, typical: number): string {
  if (rate < typical / 3) return " slowly";
  if (rate > typical * 3) return " quickly";
  return "";
}

/** `returned` says the camera moved on the way, though it ends where it began. */
function sentence(phrases: readonly string[], returned = false): string {
  if (phrases.length === 0) {
    return returned
      ? MODEL3D_RETURNING_CAMERA_DESCRIPTION
      : MODEL3D_STATIC_CAMERA_DESCRIPTION;
  }
  const joined =
    phrases.length === 1
      ? phrases[0]
      : `${phrases.slice(0, -1).join(", ")} and ${phrases[phrases.length - 1]}`;
  return `The camera ${joined}.`;
}

function describeOrbitCamera(
  samples: readonly Model3DCameraChannels[],
  seconds: number
): string {
  const first = samples[0];
  const last = samples[samples.length - 1];
  const phrases: string[] = [];
  // The turn adds up step by step: a looping sweep that wraps from 360 back
  // to 0 shows the same picture and keeps turning.
  let azimuth = 0;
  for (let index = 1; index < samples.length; index++) {
    azimuth += wrapDeg(samples[index].cameraAzimuth - samples[index - 1].cameraAzimuth);
  }
  if (Math.abs(azimuth) >= ANGLE_THRESHOLD_DEG) {
    phrases.push(
      `orbits ${azimuth > 0 ? "right" : "left"} around the subject` +
        pace(Math.abs(azimuth) / seconds, 20)
    );
  }
  const elevation = last.cameraElevation - first.cameraElevation;
  if (Math.abs(elevation) >= ANGLE_THRESHOLD_DEG) {
    phrases.push(
      `${elevation > 0 ? "rises" : "descends"}` +
        pace(Math.abs(elevation) / seconds, 20)
    );
  }
  // `cameraZoom` multiplies the framing distance multiplier, so the move is
  // the ratio of its two ends. Above one is closer.
  const zoomStart = first.cameraZoom;
  const zoomEnd = last.cameraZoom;
  const zoom = zoomStart > 0 && zoomEnd > 0 ? zoomEnd / zoomStart : 1;
  if (Math.abs(zoom - 1) >= DISTANCE_THRESHOLD) {
    phrases.push(
      `${zoom > 1 ? "pushes in" : "pulls out"}` +
        pace(Math.abs(Math.log(zoom)) / seconds, 0.15)
    );
  }
  const fov = last.cameraFov - first.cameraFov;
  if (Math.abs(fov) >= FOV_THRESHOLD_DEG) {
    phrases.push(`zooms ${fov < 0 ? "in" : "out"}` + pace(Math.abs(fov) / seconds, 8));
  }
  const returned =
    travelOf(samples.map((sample) => sample.cameraAzimuth)) >= ANGLE_THRESHOLD_DEG * 2 ||
    travelOf(samples.map((sample) => sample.cameraElevation)) >= ANGLE_THRESHOLD_DEG * 2 ||
    travelOf(samples.map((sample) => Math.log(Math.max(sample.cameraZoom, 1e-6)))) >=
      DISTANCE_THRESHOLD * 2 ||
    travelOf(samples.map((sample) => sample.cameraFov)) >= FOV_THRESHOLD_DEG * 2;
  return sentence(phrases, returned);
}

/**
 * Describe the clip's camera move across its length, for a prompt: "The
 * camera pushes in slowly and pans right."
 *
 * A free camera is read as a push in or pull out (movement along the view
 * axis), a truck (sideways), a pedestal (eye and target rise together) or a
 * crane (the eye rises and keeps looking at the target), a pan and a tilt
 * (the view direction turning about the eye), an orbit (the eye circling a
 * target that stays put), a zoom (the lens) and a roll. An orbit camera is
 * read from its azimuth, elevation, zoom and lens channels. A scene camera
 * has no keyed pose and reads as static. A change under the thresholds at the
 * top of this file is left out, and a clip with nothing left reads as
 * {@link MODEL3D_STATIC_CAMERA_DESCRIPTION}. Turns add up across the clip, so
 * a full circle reads as an orbit. A camera that moved and ends where it
 * began reads as {@link MODEL3D_RETURNING_CAMERA_DESCRIPTION}.
 */
export function describeModel3DCameraMove(clip: TimelineClip): string {
  const style = clip.model3dStyle;
  if (!style || style.camera.mode === "scene") {
    return MODEL3D_STATIC_CAMERA_DESCRIPTION;
  }
  const seconds = Math.max(clip.durationMs / 1000, 1e-3);
  const samples = sampleChannels(clip);
  if (style.camera.mode === "orbit") {
    return describeOrbitCamera(samples, seconds);
  }

  const poses: Model3DFreeCameraPose[] = samples.map((channels) =>
    model3dFreeCameraPose(resolveModel3DCamera(style, channels))
  );
  const start = poses[0];
  const end = poses[poses.length - 1];
  const basis = model3dFreeCameraBasis(start.position, start.target, start.rollDeg);
  const endBasis = model3dFreeCameraBasis(end.position, end.target, end.rollDeg);
  const distance = Math.max(length(sub(start.target, start.position)), 1e-6);
  const eyeMove = sub(end.position, start.position);
  const targetMove = sub(end.target, start.target);
  // The unrolled right axis, so a rolled camera still trucks "left" and
  // "right" in the ground plane.
  const flat = model3dFreeCameraBasis(start.position, start.target, 0);
  const forward = dot(eyeMove, basis.forward) / distance;
  const sideways = dot(eyeMove, flat.right) / distance;
  const vertical = eyeMove[1] / distance;

  const yaw = (f: Vec3): number => Math.atan2(f[0], -f[2]) * RAD;
  const pitch = (f: Vec3): number =>
    Math.asin(Math.min(1, Math.max(-1, f[1]))) * RAD;
  const tilt = pitch(endBasis.forward) - pitch(basis.forward);

  // What only the path shows. The turn adds up step by step, so a full
  // circle is 360 degrees and not none, and half a circle has a direction.
  let pan = 0;
  /** Sideways travel of the eye, each step in the frame the camera had then. */
  let swing = 0;
  let eyePath = 0;
  let targetPath = 0;
  let turnPath = 0;
  let distanceDrift = 0;
  let lensPath = 0;
  for (let index = 1; index < poses.length; index++) {
    const from = poses[index - 1];
    const to = poses[index];
    const fromBasis = model3dFreeCameraBasis(from.position, from.target, from.rollDeg);
    const toBasis = model3dFreeCameraBasis(to.position, to.target, to.rollDeg);
    const step = sub(to.position, from.position);
    const turn = wrapDeg(yaw(toBasis.forward) - yaw(fromBasis.forward));
    pan += turn;
    swing += dot(step, model3dFreeCameraBasis(from.position, from.target, 0).right);
    eyePath += length(step);
    targetPath += length(sub(to.target, from.target));
    turnPath +=
      Math.abs(turn) +
      Math.abs(pitch(toBasis.forward) - pitch(fromBasis.forward)) +
      Math.abs(to.rollDeg - from.rollDeg);
    distanceDrift = Math.max(
      distanceDrift,
      Math.abs(length(sub(to.target, to.position)) - distance)
    );
    lensPath += Math.abs(to.fovDeg - from.fovDeg);
  }

  const phrases: string[] = [];

  // An orbit: the target stays where it was, the eye keeps its distance and
  // swings around it. Seen from the eye that is a sideways move plus an
  // opposite pan, which reads wrong as "trucks right and pans left".
  const targetHeld = targetPath / distance < DISTANCE_THRESHOLD;
  const distanceHeld = distanceDrift / distance < DISTANCE_THRESHOLD * 2;
  const orbiting =
    targetHeld && distanceHeld && Math.abs(pan) >= ANGLE_THRESHOLD_DEG;
  if (orbiting) {
    phrases.push(
      `orbits ${swing > 0 ? "right" : "left"} around the subject` +
        pace(Math.abs(pan) / seconds, 20)
    );
    if (Math.abs(vertical) >= DISTANCE_THRESHOLD) {
      phrases.push(vertical > 0 ? "rises" : "descends");
    }
  } else {
    if (Math.abs(forward) >= DISTANCE_THRESHOLD) {
      phrases.push(
        `${forward > 0 ? "pushes in" : "pulls out"}` +
          pace(Math.abs(forward) / seconds, 0.15)
      );
    }
    if (Math.abs(sideways) >= DISTANCE_THRESHOLD) {
      phrases.push(
        `trucks ${sideways > 0 ? "right" : "left"}` +
          pace(Math.abs(sideways) / seconds, 0.15)
      );
    }
    // A crane raises the eye while it keeps looking at the target, so the
    // tilt that comes with it is part of the move. A pedestal raises the eye
    // and the target together.
    const crane =
      Math.abs(vertical) >= DISTANCE_THRESHOLD &&
      Math.abs(targetMove[1]) < Math.abs(eyeMove[1]) * CRANE_TARGET_SHARE;
    if (Math.abs(vertical) >= DISTANCE_THRESHOLD) {
      phrases.push(
        `${crane ? "cranes" : "pedestals"} ${vertical > 0 ? "up" : "down"}` +
          pace(Math.abs(vertical) / seconds, 0.15)
      );
    }
    if (Math.abs(pan) >= ANGLE_THRESHOLD_DEG) {
      phrases.push(
        `pans ${pan > 0 ? "right" : "left"}` + pace(Math.abs(pan) / seconds, 20)
      );
    }
    if (!crane && Math.abs(tilt) >= ANGLE_THRESHOLD_DEG) {
      phrases.push(
        `tilts ${tilt > 0 ? "up" : "down"}` + pace(Math.abs(tilt) / seconds, 20)
      );
    }
  }

  const fov = end.fovDeg - start.fovDeg;
  if (Math.abs(fov) >= FOV_THRESHOLD_DEG) {
    phrases.push(`zooms ${fov < 0 ? "in" : "out"}` + pace(Math.abs(fov) / seconds, 8));
  }
  const roll = end.rollDeg - start.rollDeg;
  if (Math.abs(roll) >= ANGLE_THRESHOLD_DEG) {
    // Positive roll turns the horizon clockwise in the picture.
    phrases.push(
      `rolls so the horizon turns ${roll > 0 ? "clockwise" : "counterclockwise"}`
    );
  }
  const returned =
    eyePath / distance >= DISTANCE_THRESHOLD * 2 ||
    targetPath / distance >= DISTANCE_THRESHOLD * 2 ||
    turnPath >= ANGLE_THRESHOLD_DEG * 2 ||
    lensPath >= FOV_THRESHOLD_DEG * 2;
  return sentence(phrases, returned);
}
