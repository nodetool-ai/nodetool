import { readFileSync } from "node:fs";
import { z } from "zod";
import { EYE, HZ, type Input, type Player } from "./protocol.js";

const vector = z.object({ x: z.number(), y: z.number(), z: z.number() });
const document = z
  .object({
    assets: z.record(z.string(), z.object({ assetId: z.string().regex(/^[a-f0-9]{32}$/), digest: z.string() })),
    scenes: z.array(
      z.object({
        entities: z.array(
          z.object({
            id: z.string(),
            transform3d: z.object({ position: vector.optional() }),
            collider3d: z.object({ halfExtents: vector.optional() }).optional()
          })
        )
      })
    )
  })
  .parse(JSON.parse(readFileSync(new URL("../game.json", import.meta.url), "utf8")));

export const assets = document.assets;
export const boxes = document.scenes[0].entities.flatMap((e) => {
  const pos = e.transform3d.position;
  const h = e.collider3d?.halfExtents;
  if (!pos || !h || e.id === "foundation") {
    return [];
  }
  return [{ left: pos.x - h.x, right: pos.x + h.x, back: pos.z - h.z, front: pos.z + h.z, top: pos.y + h.y }];
});

export const starts = [
  [0, 7],
  [-8, -16],
  [8, -9],
  [0, -22],
  [-1.6, -2],
  [9, -24],
  [9, 7],
  [-9, -23],
  [0, -11],
  [8, -16],
  [-9, -6],
  [0, -30],
  [-9, 6]
];
export function distance(a: Player, b: Player): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

function floor(x: number, z: number): number {
  let top = 0;
  for (const b of boxes) {
    if (x > b.left - 0.32 && x < b.right + 0.32 && z > b.back - 0.32 && z < b.front + 0.32) {
      top = Math.max(top, b.top);
    }
  }
  return top;
}

export function move(p: Player, i: Input): void {
  p.yaw = i.yaw;
  p.pitch = i.pitch;
  const speed = 7 / Math.max(1, Math.hypot(i.forward, i.side));
  const sin = Math.sin(i.yaw),
    cos = Math.cos(i.yaw);
  const grounded = p.y <= floor(p.x, p.z) && p.vy <= 0;
  const acceleration = grounded ? 0.26 : 0.075;
  p.vx += ((cos * i.side - sin * i.forward) * speed - p.vx) * acceleration;
  p.vz += ((-sin * i.side - cos * i.forward) * speed - p.vz) * acceleration;
  if (grounded && i.jump) {
    p.vy = 7.8;
  }
  const x = p.x + p.vx / HZ,
    z = p.z + p.vz / HZ;
  if (floor(x, p.z) <= p.y) {
    p.x = x;
  } else {
    p.vx = 0;
  }
  if (floor(p.x, z) <= p.y) {
    p.z = z;
  } else {
    p.vz = 0;
  }
  p.vy -= 23 / HZ;
  p.y += p.vy / HZ;
  const ground = floor(p.x, p.z);
  if (p.y <= ground) {
    p.y = ground;
    p.vy = 0;
  }
}

// Slab intersection. The direction may be a unit ray or the full sight segment.
function entry(
  x: number,
  y: number,
  z: number,
  dx: number,
  dy: number,
  dz: number,
  left: number,
  right: number,
  bottom: number,
  top: number,
  back: number,
  front: number
): number {
  const ix = 1 / (dx || 1e-12),
    iy = 1 / (dy || 1e-12),
    iz = 1 / (dz || 1e-12);
  const a = (left - x) * ix,
    b = (right - x) * ix,
    c = (bottom - y) * iy,
    d = (top - y) * iy,
    e = (back - z) * iz,
    f = (front - z) * iz;
  const near = Math.max(0, Math.min(a, b), Math.min(c, d), Math.min(e, f));
  return near <= Math.min(Math.max(a, b), Math.max(c, d), Math.max(e, f)) ? near : Infinity;
}

function wall(p: Player, dx: number, dy: number, dz: number): number {
  let stop = Infinity;
  for (const b of boxes) {
    stop = Math.min(stop, entry(p.x, p.y + EYE, p.z, dx, dy, dz, b.left, b.right, 0, b.top, b.back, b.front));
  }
  return stop;
}

export function visible(p: Player, q: Player): boolean {
  return wall(p, q.x - p.x, q.y + 1.15 - p.y - EYE, q.z - p.z) >= 1;
}

export function traceShot(p: Player, players: Player[]): Player | undefined {
  const dx = -Math.sin(p.yaw) * Math.cos(p.pitch),
    dz = -Math.cos(p.yaw) * Math.cos(p.pitch),
    dy = Math.sin(p.pitch);
  let stop = wall(p, dx, dy, dz);
  let found: Player | undefined;
  for (const q of players) {
    if (q === p || q.respawn || q.shield) {
      continue;
    }
    const t = entry(
      p.x,
      p.y + EYE,
      p.z,
      dx,
      dy,
      dz,
      q.x - 0.32,
      q.x + 0.32,
      q.y,
      q.y + 1.85,
      q.z - 0.32,
      q.z + 0.32
    );
    if (t < stop) {
      stop = t;
      found = q;
    }
  }
  const length = Math.min(stop, dy < 0 ? -(p.y + EYE) / dy : 80);
  p.endX = p.x + dx * length;
  p.endY = p.y + EYE + dy * length;
  p.endZ = p.z + dz * length;
  return found;
}
