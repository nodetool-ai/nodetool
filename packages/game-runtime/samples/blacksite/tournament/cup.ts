import { distance, move, starts, traceShot, visible } from "./arena.js";
import { Bot } from "./bot.js";
import {
  CAPS,
  CLIP,
  HZ,
  idle,
  POINTS,
  ranking,
  RELOAD,
  type Input,
  type Player,
  type Snapshot
} from "./protocol.js";

const names = ["Rook", "Vega", "Flint", "Nyx", "Kite", "Echo"];

function fresh(id: number, name: string, bot: boolean): Player {
  const [x, z] = starts[id];
  return {
    id,
    name,
    bot,
    x,
    y: 0,
    z,
    vx: 0,
    vy: 0,
    vz: 0,
    yaw: Math.atan2(x, 11 + z),
    pitch: 0,
    hp: 100,
    ammo: CLIP,
    reload: 0,
    respawn: 0,
    shield: 0,
    endX: 0,
    endY: 0,
    endZ: 0,
    shot: 0,
    hit: 0,
    hurt: 0,
    incoming: 0,
    spawn: 0,
    kills: 0,
    deaths: 0,
    total: 0,
    points: 0,
    losses: 0,
    killer: null
  };
}

export class Cup {
  players = names.map((name, id) => fresh(id, name, true));
  tick = 0;
  phase: Snapshot["phase"] = "lobby";
  left = 0;
  round = 0;
  feed: Snapshot["feed"] = [];
  private brains = names.map(() => new Bot());
  private controls = names.map(() => idle());
  private received = names.map(() => -Infinity);
  private readonly random: () => number;

  constructor(random: () => number = Math.random) {
    this.random = random;
  }

  host = -1;

  join(name: string): number {
    const id = this.players.findIndex((p) => p.bot);
    if (id < 0 || this.phase === "final" || this.phase === "break") {
      return -1;
    }
    const used = [...names, ...this.players.map((p) => p.name)].map((n) => n.toLowerCase());
    if (this.host === -1) {
      this.host = id;
    }
    let unique = name;
    let suffix = 2;
    while (used.includes(unique.toLowerCase())) {
      unique = name.slice(0, 11) + "_" + suffix++;
    }
    this.players[id] = fresh(id, unique, false);
    this.spawn(this.players[id], this.phase === "live");
    return id;
  }

  leave(id: number): void {
    if (this.phase === "final" || this.phase === "break") {
      this.players[id].bot = true;
    } else {
      this.players[id] = fresh(id, names[id], true);
      this.spawn(this.players[id], this.phase === "live");
    }
    if (id === this.host) {
      this.host = this.players.findIndex((p) => !p.bot);
    }
    if (this.host === -1) {
      this.phase = "lobby";
      this.round = 0;
      this.left = 0;
      this.feed = [];
      this.players = names.map((name, index) => fresh(index, name, true));
    }
  }

  start(id: number): void {
    if (id < 0 || id !== this.host || (this.phase !== "lobby" && this.phase !== "final")) {
      return;
    }
    this.players = this.players.map((p) => fresh(p.id, p.bot ? names[p.id] : p.name, p.bot));
    this.beginRound(0);
  }

  private beginRound(round: number): void {
    this.round = round;
    this.feed = [];
    this.phase = "ready";
    this.left = 3 * HZ;
    for (const p of this.players) {
      if (p.bot && p.name !== names[p.id]) {
        Object.assign(p, fresh(p.id, names[p.id], true));
      }
      p.kills = p.deaths = 0;
      this.spawn(p, false);
    }
  }

  private spawn(p: Player, safe: boolean): void {
    let spot = starts[(p.id + this.round * 2) % names.length];
    if (safe) {
      let best = -Infinity;
      for (const point of starts) {
        const candidate = { ...p, x: point[0], y: 0, z: point[1] };
        let score = Infinity;
        for (const q of this.players) {
          if (q !== p && !q.respawn) {
            score = Math.min(score, distance(candidate, q) + (visible(q, candidate) ? 0 : 6));
          }
        }
        if (score > best) {
          best = score;
          spot = point;
        }
      }
    }
    p.x = spot[0];
    p.z = spot[1];
    p.y = p.vx = p.vy = p.vz = p.pitch = 0;
    p.yaw = Math.atan2(p.x, p.z + 11);
    p.hp = 100;
    p.ammo = CLIP;
    p.respawn = p.reload = p.shot = p.hit = p.hurt = 0;
    p.killer = null;
    p.spawn = this.tick;
    p.shield = safe ? HZ : 0;
    this.controls[p.id] = idle(p.yaw);
    this.received[p.id] = -Infinity;
    this.brains[p.id] = new Bot();
  }

  input(id: number, input: Input): void {
    if (this.phase !== "live" || this.players[id].respawn) {
      return;
    }
    this.controls[id] = input;
    this.received[id] = this.tick;
  }

  private act(p: Player, i: Input): void {
    if (p.reload && --p.reload === 0) {
      p.ammo = CLIP;
    }
    if (p.reload) {
      return;
    }
    if ((!p.ammo || i.reload) && p.ammo < CLIP) {
      p.reload = RELOAD;
      return;
    }
    if (!i.fire || (p.shot && this.tick - p.shot < 7)) {
      return;
    }
    p.shield = 0;
    p.ammo--;
    p.shot = this.tick;
    const victim = traceShot(p, this.players);
    if (!victim) {
      return;
    }
    p.hit = victim.hurt = this.tick;
    victim.incoming = Math.atan2(p.x - victim.x, victim.z - p.z);
    victim.hp = Math.max(0, victim.hp - 25);
    if (victim.hp) {
      return;
    }
    victim.respawn = 2 * HZ;
    victim.killer = p.id;
    victim.deaths++;
    victim.losses++;
    p.kills++;
    p.total++;
    this.feed.unshift({ by: p.name, out: victim.name, tick: this.tick });
    this.feed.length = Math.min(4, this.feed.length);
  }

  private finish(): void {
    ranking(this.players, false).forEach((p, index) => {
      p.points += POINTS[index];
    });
    this.phase = this.round === CAPS.length - 1 ? "final" : "break";
    this.left = this.phase === "final" ? 0 : 7 * HZ;
  }

  step(): void {
    this.tick++;
    if (this.phase === "lobby" || this.phase === "final") {
      return;
    }
    if (this.phase === "ready") {
      if (--this.left === 0) {
        this.phase = "live";
        this.left = 90 * HZ;
      }
      return;
    }
    if (this.phase === "break") {
      if (--this.left === 0) {
        this.beginRound(this.round + 1);
      }
      return;
    }
    for (const p of this.players) {
      if (p.shield > 0) {
        p.shield--;
      }
      if (p.respawn) {
        if (--p.respawn === 0) {
          this.spawn(p, true);
        }
        continue;
      }
      if (p.bot) {
        this.controls[p.id] = this.brains[p.id].think(p, this.players, this.tick, this.round, this.random);
      } else if (this.tick - this.received[p.id] > HZ / 3) {
        this.controls[p.id] = idle(p.yaw);
        this.controls[p.id].pitch = p.pitch;
      }
      move(p, this.controls[p.id]);
    }
    // Rotate the first seat so simultaneous eliminations don't always favour the host.
    for (let n = 0; n < this.players.length; n++) {
      const p = this.players[(n + this.tick) % this.players.length];
      if (!p.respawn) {
        this.act(p, this.controls[p.id]);
      }
      if (p.kills >= CAPS[this.round]) {
        this.finish();
        return;
      }
    }
    if (--this.left === 0) {
      this.finish();
    }
  }

  state(you: number): Snapshot {
    const { host, tick, phase, left, round, players, feed } = this;
    return { you, host, tick, phase, left, round, players, feed };
  }
}
