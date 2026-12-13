import { z } from "zod";

export const HZ = 60;
export const CAPS = [5, 7, 9];
export const POINTS = [10, 7, 5, 3, 2, 1];
export const COLORS = ["#55edff", "#ff6552", "#fcbd41", "#a58bff", "#80ef82", "#ff7cbe"];
export const EYE = 1.53;
export const RELOAD = 72;
export const CLIP = 18;

const axis = z.number().min(-1).max(1);
export const inputSchema = z.strictObject({
  type: z.literal("input"),
  forward: axis,
  side: axis,
  yaw: z.number().min(-Math.PI).max(Math.PI),
  pitch: z.number().min(-1.4).max(1.4),
  fire: z.boolean(),
  jump: z.boolean(),
  reload: z.boolean()
});
export type Input = z.infer<typeof inputSchema>;
export const idle = (yaw = 0): Input => ({
  type: "input",
  forward: 0,
  side: 0,
  yaw,
  pitch: 0,
  jump: false,
  fire: false,
  reload: false
});
const name = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]{1,14}$/);
export const command = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("join"), name }),
  z.strictObject({ type: z.literal("start") }),
  inputSchema
]);

const id = z
  .int()
  .min(0)
  .max(POINTS.length - 1);
const count = z.int().nonnegative();
const player = z.object({
  id,
  name,
  bot: z.boolean(),
  x: z.number(),
  y: z.number(),
  z: z.number(),
  vx: z.number(),
  vy: z.number(),
  vz: z.number(),
  yaw: z.number(),
  pitch: z.number(),
  hp: count,
  ammo: count,
  reload: count,
  respawn: count,
  shield: count,
  kills: count,
  deaths: count,
  points: count,
  total: count,
  losses: count,
  endX: z.number(),
  endY: z.number(),
  endZ: z.number(),
  shot: count,
  hit: count,
  hurt: count,
  incoming: z.number(),
  spawn: count,
  killer: id.nullable()
});
export type Player = z.infer<typeof player>;

export const snapshot = z.object({
  you: id,
  host: id,
  tick: count,
  phase: z.enum(["lobby", "ready", "live", "break", "final"]),
  left: count,
  round: z
    .int()
    .min(0)
    .max(CAPS.length - 1),
  players: z.array(player).length(POINTS.length),
  feed: z.array(z.object({ by: name, out: name, tick: count })).max(4)
});
export type Snapshot = z.infer<typeof snapshot>;

export function ranking(players: readonly Player[], cup: boolean): Player[] {
  return [...players].sort((a, b) =>
    cup
      ? b.points - a.points || b.total - a.total || a.losses - b.losses || a.id - b.id
      : b.kills - a.kills || a.deaths - b.deaths || a.id - b.id
  );
}
