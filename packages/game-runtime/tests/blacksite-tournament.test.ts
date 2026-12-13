import { once } from "node:events";
import { pack, unpack } from "msgpackr";
import { WebSocket } from "ws";
import { describe, expect, it } from "vitest";
import { distance, visible } from "../samples/blacksite/tournament/arena.js";
import { Cup } from "../samples/blacksite/tournament/cup.js";
import {
  CAPS,
  EYE,
  HZ,
  idle,
  POINTS,
  ranking,
  snapshot,
  type Snapshot
} from "../samples/blacksite/tournament/protocol.js";
import { serve } from "../samples/blacksite/tournament/server.js";

function advance(cup: Cup, ticks: number) {
  for (let n = 0; n < ticks; n++) {
    cup.step();
  }
}

function seededCup() {
  let seed = 5;
  return new Cup(() => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}

function humans() {
  const cup = new Cup();
  for (let n = 0; n < 6; n++) {
    expect(cup.join("Guest")).toBe(n);
  }
  cup.start(0);
  advance(cup, 3 * HZ);
  return cup;
}

describe("BLACKSITE Reactor Cup", () => {
  it("uses the mission cover, nearest visible opponent, reload, spawn protection and input expiry", () => {
    const cup = humans();
    const [me, near, far] = cup.players;
    Object.assign(me, { x: -5, z: 3 });
    Object.assign(near, { x: -5, z: -3 });
    Object.assign(far, { x: -5, z: -6 });
    const fire = { ...idle(), fire: true };
    cup.input(0, fire);
    advance(cup, 35);
    expect(near.hp).toBe(100);
    expect(me.ammo).toBe(15);
    cup.input(0, { ...idle(), reload: true });
    advance(cup, 73);
    expect(me.ammo).toBe(18);
    me.x = near.x = far.x = 0;
    for (let i = 0; i < 4; i++) {
      cup.input(0, fire);
      advance(cup, 7);
    }
    expect(near.respawn).toBeGreaterThan(0);
    expect(far.hp).toBe(100);
    expect(me.kills).toBe(1);
    expect(cup.feed[0]).toMatchObject({ by: me.name, out: near.name });
    advance(cup, near.respawn);
    expect(near.hp).toBe(100);
    expect(near.shield).toBe(HZ);
    cup.input(near.id, fire);
    cup.step();
    expect(near.shield).toBe(0);
  });

  it("awards each round once, keeps the champion on disconnect and resets on rematch", () => {
    const cup = humans();
    expect(new Set(cup.players.map((p) => p.name)).size).toBe(6);
    expect(cup.join("Seventh")).toBe(-1);
    for (const [index, cap] of CAPS.entries()) {
      expect(cup.phase).toBe("live");
      expect(cup.players[0].kills).toBe(0);
      cup.players[0].kills = cap;
      cup.step();
      expect(cup.players[0].points).toBe(POINTS[0] * (index + 1));
      if (index + 1 < CAPS.length) {
        advance(cup, 10 * HZ);
      }
    }
    expect(cup.phase).toBe("final");
    cup.leave(0);
    expect(ranking(cup.players, true)[0].name).toBe("Guest");
    cup.start(2);
    expect(cup.phase).toBe("final");
    cup.start(1);
    expect(cup.players.every((p) => p.points === 0 && p.total === 0)).toBe(true);
    expect(cup.phase).toBe("ready");
  });

  it("lets a lone entrant play a complete cup against moving rivals who score on each other", () => {
    const cup = seededCup();
    cup.start(cup.join("Pilot"));
    const winners: number[] = [];
    let jumped = false,
      strafed = false;
    for (let tick = 0; tick < 20000 && cup.phase !== "final"; tick++) {
      const wasLive = cup.phase === "live";
      cup.step();
      jumped ||= cup.players.some((p) => p.bot && p.y > 1);
      strafed ||= cup.players.some((p) => p.bot && Math.abs(p.vx) > 3);
      if (wasLive && cup.phase !== "live") {
        winners.push(ranking(cup.players, false)[0].kills);
      }
    }
    expect(winners).toEqual(CAPS);
    expect(cup.phase).toBe("final");
    expect(jumped && strafed).toBe(true);
    expect(cup.players.slice(1).every((p) => p.total > 0 && p.losses > 0)).toBe(true);
    expect(cup.players.reduce((sum, p) => sum + p.points, 0)).toBe(CAPS.length * POINTS.reduce((a, b) => a + b));
  });

  it("can win the cup through player input alone", () => {
    const cup = seededCup();
    cup.start(cup.join("Pilot"));
    const p = cup.players[0];
    for (let i = 0; i < 20000 && cup.phase !== "final"; i += 2) {
      const q = cup.players
        .filter((t) => t !== p && !t.respawn && !t.shield && visible(p, t))
        .sort((a, b) => distance(a, p) - distance(b, p))[0];
      const input = idle(Math.atan2(p.x - (q?.x ?? 0), p.z - (q?.z ?? -11)));
      if (q) {
        input.pitch = Math.atan2(q.y + 1.1 - p.y - EYE, distance(q, p));
        input.fire = true;
      } else {
        input.forward = 1;
      }
      cup.input(0, input);
      advance(cup, 2);
    }
    expect(cup.phase).toBe("final");
    expect(ranking(cup.players, true)[0]).toMatchObject({ name: "Pilot", points: 30, total: 21 });
  });

  it("ends a scoreless round on time and expires stale movement", () => {
    const cup = humans();
    const p = cup.players[0];
    cup.input(0, { ...idle(), forward: 1 });
    advance(cup, 2 * HZ);
    expect(p.z).toBeLessThan(7);
    expect(p.z).toBeGreaterThan(4);
    advance(cup, 88 * HZ);
    expect(cup.phase).toBe("break");
  });

  it("shares live state across sockets, hands off hosting and rejects invalid commands", async () => {
    const server = await serve("127.0.0.1", 0);
    const origin = "http://127.0.0.1:" + server.port;
    const connect = async (name: string) => {
      const ws = new WebSocket(origin.replace("http:", "ws:") + "/cup", { origin });
      await once(ws, "open");
      ws.send(pack({ type: "join", name }));
      return ws;
    };
    async function read(ws: WebSocket, accept: (s: Snapshot) => boolean) {
      for (let i = 0; i < 120; i++) {
        const [bytes] = await once(ws, "message");
        const s = snapshot.parse(unpack(bytes));
        if (accept(s)) {
          return s;
        }
      }
      throw new Error("Missing match update");
    }
    try {
      const first = await connect("Ada"),
        second = await connect("Lin");
      const two = await read(second, (s) => s.players[0].name === "Ada");
      expect(two.you).toBe(1);
      second.send(pack({ type: "start" }));
      expect((await read(first, (s) => s.tick > two.tick + 3)).phase).toBe("lobby");
      first.send(pack({ type: "start" }));
      await read(second, (s) => s.phase === "live");
      second.send(pack({ ...idle(), jump: true }));
      expect((await read(first, (s) => s.players[1].y > 0)).players[1].name).toBe("Lin");
      first.close();
      const bot = await read(second, (s) => s.host === 1);
      expect(bot.players[0].bot).toBe(true);
      const late = await connect("Sky");
      const joined = await read(late, (s) => s.players[0].name === "Sky");
      expect(joined.host).toBe(1);
      expect(joined.players[0].shield).toBeGreaterThan(0);
      late.send(pack({ ...idle(), points: 999 }));
      expect((await once(late, "close"))[0]).toBe(1008);
      second.close();
    } finally {
      await server.close();
    }
  }, 15000);
});
