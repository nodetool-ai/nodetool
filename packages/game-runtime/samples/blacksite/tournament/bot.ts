import { distance, visible } from "./arena.js";
import { EYE, idle, type Input, type Player } from "./protocol.js";

const clamp = (n: number, max: number) => Math.min(max, Math.max(-max, n));
const angle = (n: number) => Math.atan2(Math.sin(n), Math.cos(n));

export class Bot {
  private focus = -1;
  private reaction = 0;
  private switchAt = 0;
  private bias = 0;
  private side = 1;
  private escape = 0;
  private stuck = 0;
  private jumpAt = 0;

  think(p: Player, players: Player[], tick: number, round: number, random: () => number): Input {
    const input = idle(p.yaw);
    let enemy: Player | undefined;
    let best = Infinity;
    for (const other of players) {
      if (other === p || other.respawn || other.shield || !visible(p, other)) {
        continue;
      }
      const score = distance(p, other) * (other.id === this.focus ? 0.72 : 1);
      if (score < best) {
        best = score;
        enemy = other;
      }
    }
    const focus = enemy?.id ?? -1;
    if (focus !== this.focus) {
      this.focus = focus;
      this.reaction = tick + Math.round(36 + random() * 18 - round * 10);
    }
    if (tick >= this.switchAt) {
      this.switchAt = tick + Math.round(22 + random() * 37);
      this.side = -this.side;
      this.bias = (random() - 0.5) * (0.235 - round * 0.065);
    }
    // Regroup in the open centre lane when cover breaks contact.
    const dx = (enemy?.x ?? 0) - p.x,
      dz = (enemy?.z ?? -11) - p.z;
    const d = Math.hypot(dx, dz);
    const turn = angle(Math.atan2(-dx, -dz) + (enemy ? this.bias : 0) - p.yaw);
    input.yaw = angle(p.yaw + clamp(turn, 0.095));
    const pitch = enemy ? Math.atan2(enemy.y + 1.14 - p.y - EYE, d) : 0;
    input.pitch = p.pitch + clamp(pitch - p.pitch, 0.04);
    input.forward = enemy ? clamp((d - 5 - (p.id % 3) * 1.5) / 4, 1) : 1;
    input.side = enemy ? this.side * 0.86 : 0;
    if (Math.hypot(p.vx, p.vz) < 1) {
      this.stuck++;
    } else {
      this.stuck = 0;
    }
    if (this.stuck >= 10) {
      this.escape = tick + 32;
      this.stuck = 0;
    }
    if (tick < this.escape) {
      input.side = this.side;
      input.forward = 0.18;
    }
    if (enemy && tick >= this.reaction) {
      input.fire = Math.abs(turn) < 0.09 && (tick + 17 * p.id) % 56 < 20 + round * 8;
      if (tick >= this.jumpAt && d < 11 && random() < 0.024) {
        input.jump = true;
        this.jumpAt = tick + Math.floor(85 + random() * 120);
      }
    }
    input.reload = !enemy && p.ammo < 9;
    return input;
  }
}
