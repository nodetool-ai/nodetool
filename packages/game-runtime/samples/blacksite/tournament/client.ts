import { pack, unpack } from "msgpackr";
import { CAPS, COLORS, HZ, idle, POINTS, ranking, snapshot, type Snapshot } from "./protocol.js";
import { makeView } from "./view.js";

function element<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.querySelector<T>("#" + id);
  if (!node) {
    throw new Error("Missing " + id);
  }
  return node;
}

const canvas = document.querySelector("canvas");
if (!canvas) {
  throw new Error("Missing viewport");
}
const menu = element("menu"),
  board = element("board"),
  hud = element("hud");
const join = element<HTMLButtonElement>("join"),
  start = element<HTMLButtonElement>("start");
const notice = element("notice");
const controls = idle();
let state: Snapshot | undefined;
let socket: WebSocket | undefined;
let muted = false,
  mouse = false,
  drag = false,
  held = false;
const keys = new Set<string>();
const music = new Audio("/score");
music.loop = true;
music.volume = 0.13;
const clips = new Map<string, HTMLAudioElement[]>();
for (const name of ["shot", "hit", "hurt", "reload", "destroyed", "victory"]) {
  clips.set(
    name,
    Array.from({ length: 3 }, () => new Audio("/" + name))
  );
}
function sound(name: string, gain = 0.38) {
  const pool = clips.get(name);
  if (!pool || muted || document.hidden) {
    return;
  }
  const audio = pool.find((c) => c.paused);
  if (!audio) {
    return;
  }
  audio.volume = gain;
  audio.currentTime = 0;
  void audio.play().catch(() => {
    /* The browser may require a new gesture. */
  });
}
function send(data: unknown) {
  if (socket?.readyState === WebSocket.OPEN && socket.bufferedAmount < 2048) {
    socket.send(new Uint8Array(pack(data)));
  }
}
function release() {
  keys.clear();
  mouse = drag = held = false;
  controls.jump = controls.fire = controls.reload = false;
  controls.forward = controls.side = 0;
}
function capture() {
  if (!document.pointerLockElement) {
    void canvas?.requestPointerLock()?.catch(() => {
      /* Right drag also works without mouse capture. */
    });
  }
}
function scores(s: Snapshot) {
  const final = s.phase === "final",
    lobby = s.phase === "lobby",
    rest = s.phase === "break";
  const host = s.host === s.you;
  board.hidden = !(lobby || rest || final || keys.has("Tab"));
  hud.hidden = !board.hidden;
  if (board.hidden) {
    return;
  }
  const order = ranking(s.players, final);
  const number = s.players.filter((p) => !p.bot).length;
  element("stage").textContent = lobby
    ? `Reactor Cup   /   ${number} of 6 connected`
    : `Reactor Cup   /   Round ${s.round + 1} of 3`;
  element("title").textContent = lobby
    ? "Ready room"
    : final
      ? order[0].name + " wins the cup"
      : rest
        ? order[0].name + " wins the round"
        : "Live standings";
  element("results").replaceChildren(
    ...order.map((p, i) => {
      const row = document.createElement("tr");
      if (p.id === s.you) {
        row.className = "me";
      }
      for (const value of [
        i + 1,
        p.name,
        final ? p.total : p.kills,
        final ? p.losses : p.deaths,
        rest ? `${p.points} (+${POINTS[i]})` : p.points
      ]) {
        const cell = row.insertCell();
        cell.textContent = String(value);
      }
      const kind = document.createElement("small");
      kind.textContent = p.bot ? "BOT" : p.id === s.you ? "YOU" : "LIVE";
      row.cells[1].prepend(document.createTextNode("◆  "));
      row.cells[1].style.color = COLORS[p.id];
      row.cells[1].append(kind);
      return row;
    })
  );
  start.hidden = !(host && (lobby || final));
  start.textContent = final ? "Play another cup" : "Start cup";
  element("details").textContent = lobby
    ? "First to 5, 7, then 9 frags. Bots fill open spots. " +
      (host
        ? "Friends can join this server before you start."
        : "Waiting for " + s.players[s.host].name + " to start.")
    : rest
      ? `Round ${s.round + 2} starts in ${Math.ceil(s.left / HZ)} s. First to ${CAPS[s.round + 1]} frags.`
      : final
        ? "Cup totals. Ties go to more frags, then fewer deaths." +
          (host ? "" : " Waiting for the host to restart.")
        : "Round placements earn 10, 7, 5, 3, 2 and 1 points.";
}

function update(s: Snapshot) {
  const p = s.players[s.you],
    old = state?.players[s.you];
  const change = state?.phase !== s.phase;
  const final = s.phase === "final",
    lobby = s.phase === "lobby";
  if (change && (final || lobby)) {
    document.exitPointerLock();
    release();
  }
  if (change && (final || s.phase === "break")) {
    sound("victory");
  }
  if (!old || old.spawn !== p.spawn || (change && s.phase === "ready")) {
    controls.yaw = p.yaw;
    controls.pitch = p.pitch;
  }
  if (old && p.reload > old.reload) {
    sound("reload");
  }
  if (p.hurt && p.hurt !== old?.hurt) {
    sound("hurt");
  }
  if (p.hit && p.hit !== old?.hit) {
    sound(p.kills !== old?.kills ? "destroyed" : "hit");
  }
  for (const q of s.players) {
    if (q.shot && q.shot !== state?.players[q.id].shot) {
      sound("shot", q === p ? 0.43 : 0.15 / (1 + Math.hypot(q.x - p.x, q.z - p.z) * 0.2));
    }
  }
  state = s;
  menu.hidden = true;
  scores(s);
  const hurt = p.hurt ? Math.max(0, 1 - (s.tick - p.hurt) / 23) : 0;
  element("veil").style.boxShadow = hurt ? `inset 0 0 20vh rgba(255,35,12,${hurt})` : "";
  if (hud.hidden) {
    return;
  }
  const arc = element("bearing");
  arc.hidden = !hurt || !!p.respawn;
  arc.style.opacity = String(hurt);
  arc.style.transform = `translate(-50%,-50%) rotate(${p.incoming + controls.yaw}rad)`;
  const ready = s.phase === "ready",
    sec = Math.ceil(s.left / HZ);
  element("round").textContent = `R${s.round + 1}/3  ·  First to ${CAPS[s.round]}`;
  element("rank").textContent = `#${ranking(s.players, false).indexOf(p) + 1}  /  ${p.kills} frags`;
  element("timer").textContent = Math.floor(sec / 60) + ":" + String(sec % 60).padStart(2, "0");
  element("hp").textContent = String(p.hp);
  element("hp-label").textContent = p.shield ? "Protected" : "Health";
  element("ammo").textContent = String(p.ammo).padStart(2, "0");
  element("ammo-label").textContent = p.reload ? "Reloading" : "AR-09";
  element("cross").classList.toggle("hit", !!p.hit && s.tick - p.hit < 9);
  element("cross").hidden = !!p.respawn;
  element("caption").textContent = ready
    ? "Round " + (s.round + 1)
    : p.respawn
      ? "Eliminated by " + s.players[p.killer ?? 0].name
      : "";
  element("banner").textContent = ready ? String(sec) : p.respawn ? "Respawn " + Math.ceil(p.respawn / HZ) : "";
  element("hint").textContent = document.pointerLockElement
    ? "Tab   Scores     ·     M   " + (muted ? "Unmute" : "Mute")
    : "Click to aim   ·   Or right-drag to aim and press F to fire";
  const recent = s.feed.filter((f) => s.tick - f.tick < 4 * HZ);
  element("feed").replaceChildren(
    ...recent.map((f) => {
      const row = document.createElement("span");
      row.textContent = f.by + "   ›   " + f.out;
      return row;
    })
  );
  const frag = recent.find((f) => f.by === p.name);
  element("toast").textContent = frag && s.tick - frag.tick < HZ ? "Frag  +1   /   " + frag.out : "";
}

element("entry").onsubmit = (e) => {
  e.preventDefault();
  join.disabled = true;
  notice.textContent = "Connecting…";
  const ws = new WebSocket("ws://" + location.host + "/cup");
  socket = ws;
  ws.binaryType = "arraybuffer";
  ws.onopen = () => send({ type: "join", name: element<HTMLInputElement>("name").value });
  ws.onmessage = (e) => {
    let raw: unknown;
    try {
      raw = unpack(new Uint8Array(e.data));
    } catch {
      ws.close(4002, "Invalid match data");
      return;
    }
    const result = snapshot.safeParse(raw);
    if (!result.success) {
      ws.close(4002, "Invalid match data");
      return;
    }
    update(result.data);
  };
  ws.onclose = (e) => {
    release();
    document.exitPointerLock();
    state = undefined;
    music.pause();
    board.hidden = hud.hidden = true;
    menu.hidden = false;
    join.disabled = false;
    notice.textContent = e.reason || "Connection lost. Join again when the server is available.";
  };
  void music.play().catch(() => {
    /* Music is optional. */
  });
};
start.onclick = () => {
  capture();
  send({ type: "start" });
};
window.onkeydown = (e) => {
  if (!state) {
    return;
  }
  if (e.code === "KeyM" && !e.repeat) {
    muted = !muted;
    music.muted = muted;
  }
  if (state.phase === "lobby" || state.phase === "final") {
    return;
  }
  if (e.code === "Tab" || e.code === "Space") {
    e.preventDefault();
  }
  keys.add(e.code);
  if (!e.repeat && e.code === "Space") {
    controls.jump = true;
  }
  if (!e.repeat && e.code === "KeyR") {
    controls.reload = true;
  }
};
window.onkeyup = (e) => {
  keys.delete(e.code);
};
window.onblur = release;
document.onpointerlockchange = () => {
  if (!document.pointerLockElement) {
    release();
  }
};
canvas.oncontextmenu = (e) => e.preventDefault();
canvas.onmousedown = (e) => {
  if (e.button === 2) {
    drag = true;
    return;
  }
  if (!document.pointerLockElement && !drag) {
    capture();
    return;
  }
  if (e.button === 0) {
    held = mouse = true;
  }
};
window.onmouseup = (e) => {
  if (e.button === 0) {
    held = false;
  }
  if (e.button === 2) {
    drag = false;
  }
};
window.onmousemove = (e) => {
  if (!document.pointerLockElement && !drag) {
    return;
  }
  const yaw = controls.yaw - e.movementX * 0.00235;
  controls.yaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));
  controls.pitch = Math.max(-1.4, Math.min(1.4, controls.pitch - e.movementY * 0.00235));
};
setInterval(() => {
  if (state?.phase !== "live") {
    return;
  }
  controls.forward = Number(keys.has("KeyW")) - Number(keys.has("KeyS"));
  controls.side = Number(keys.has("KeyD")) - Number(keys.has("KeyA"));
  controls.fire = held || mouse || keys.has("KeyF");
  send(controls);
  controls.jump = controls.reload = mouse = false;
}, 1000 / 30);

try {
  const draw = await makeView(canvas);
  function frame(now: number) {
    draw(state, controls, now);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  join.textContent = "Enter arena";
  join.disabled = false;
  notice.textContent = "";
} catch {
  notice.textContent = "Could not load the arena. Check WebGL 2 support and refresh.";
}
