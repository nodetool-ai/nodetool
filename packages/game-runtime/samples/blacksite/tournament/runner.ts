import * as T from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { RELOAD, type Player } from "./protocol.js";

const rubber = 0x202738,
  graphite = 0x384459,
  trim = 0xbcced7,
  black = 0x0b121e;
const down = new T.Vector3(0, -1, 0);
const suit = new T.MeshStandardMaterial({
  vertexColors: true,
  metalness: 0.22,
  roughness: 0.48,
  flatShading: true
});
type Panel = [number | string, number, number, number, number, number, number, number?, number?];

// Each independently moving section is one draw, including its trim and seams.
function section(parent: T.Object3D, ...panels: Panel[]) {
  const parts = panels.map(([color, x, y, z, w, h, d, rx = 0, rz = 0]) => {
    const g = new RoundedBoxGeometry(w, h, d, 1, Math.min(w, h, d) * 0.22);
    g.rotateX(rx).rotateZ(rz).translate(x, y, z);
    const tint = new T.Color(color);
    const colors = new Float32Array(g.attributes.position.count * 3);
    for (let i = 0; i < colors.length; i += 3) {
      tint.toArray(colors, i);
    }
    g.setAttribute("color", new T.BufferAttribute(colors, 3));
    return g;
  });
  const piece = new T.Mesh(mergeGeometries(parts), suit);
  parent.add(piece);
  return piece;
}

function leg(root: T.Group, side: number, color: string) {
  const thigh = section(
    root,
    [rubber, 0, -0.19, 0, 0.175, 0.42, 0.19],
    [graphite, 0, -0.19, -0.06, 0.17, 0.29, 0.12],
    [color, side * 0.075, -0.17, 0.01, 0.065, 0.24, 0.18],
    [black, 0, -0.27, 0, 0.2, 0.05, 0.22]
  );
  const shin = section(
    root,
    [rubber, 0, -0.21, 0, 0.14, 0.42, 0.16],
    [graphite, 0, -0.17, -0.05, 0.155, 0.31, 0.14],
    [color, 0, 0, -0.07, 0.18, 0.16, 0.13],
    [trim, 0, -0.12, -0.125, 0.085, 0.023, 0.01]
  );
  const boot = section(
    root,
    [black, 0, -0.024, -0.042, 0.174, 0.125, 0.31],
    [graphite, 0, 0.024, -0.055, 0.16, 0.11, 0.25],
    [color, 0, -0.015, 0.104, 0.11, 0.035, 0.01]
  );
  const foot = new T.Vector3(),
    knee = new T.Vector3(),
    delta = new T.Vector3(),
    bend = new T.Vector3();
  return (hip: number, stride: number, forward: number, strafe: number, jump: number) => {
    const swing = Math.sin(stride) * side;
    thigh.position.set(side * 0.126, hip, 0);
    foot.set(
      side * 0.167 + swing * strafe * 0.26,
      0.087 +
        Math.max(0, side * Math.cos(stride)) * 0.21 * Math.hypot(forward, strafe) +
        jump * (side > 0 ? 0.27 : 0.1),
      side * 0.092 - swing * forward * 0.36 + jump * side * 0.17
    );
    delta.subVectors(foot, thigh.position);
    const reach = delta.length();
    delta.normalize();
    bend.set(side * 0.15, 0, -1);
    bend.addScaledVector(delta, -bend.dot(delta)).normalize();
    knee
      .lerpVectors(thigh.position, foot, 0.5)
      .addScaledVector(bend, Math.sqrt(Math.max(0.002, 0.43 ** 2 - reach ** 2 / 4)));
    thigh.quaternion.setFromUnitVectors(down, delta.subVectors(knee, thigh.position).normalize());
    shin.position.copy(knee);
    shin.quaternion.setFromUnitVectors(down, delta.subVectors(foot, knee).normalize());
    boot.position.copy(foot);
    boot.rotation.set(-jump * 0.4, -side * 0.15, 0);
  };
}

export function runner(color: string) {
  const root = new T.Group();
  const body = new T.Group();
  root.add(body);
  const legs = [leg(root, -1, color), leg(root, 1, color)];
  section(
    body,
    [rubber, 0, 0.16, 0, 0.36, 0.38, 0.245],
    [black, 0, 0.01, 0, 0.4, 0.12, 0.27],
    [graphite, 0, 0.275, 0, 0.405, 0.3, 0.28],
    [color, 0, 0.42, -0.01, 0.49, 0.25, 0.31, 0.1],
    [graphite, 0, 0.32, -0.14, 0.33, 0.15, 0.08],
    [rubber, 0, 0.545, 0, 0.24, 0.15, 0.21],
    [graphite, 0, 0.37, 0.17, 0.34, 0.41, 0.13],
    [color, 0, 0.39, 0.24, 0.17, 0.24, 0.04],
    [trim, 0, 0.44, 0.264, 0.04, 0.12, 0.01],
    [black, 0, 0.46, -0.17, 0.11, 0.09, 0.024],
    [trim, 0, 0.46, -0.185, 0.06, 0.02, 0.01]
  );
  for (const s of [-1, 1]) {
    section(
      body,
      [graphite, s * 0.19, 0.07, 0, 0.1, 0.155, 0.21],
      [color, s * 0.19, 0.1, -0.11, 0.065, 0.027, 0.02],
      [rubber, s * 0.253, 0.305, -0.04, 0.15, 0.31, 0.17, 0.37, s * 0.12],
      [color, s * 0.28, 0.437, -0.023, 0.187, 0.2, 0.25, 0.23, s * 0.28],
      [trim, s * 0.28, 0.406, -0.15, 0.117, 0.028, 0.018, 0.23, s * 0.28],
      [black, s * 0.29, 0.186, -0.092, 0.153, 0.142, 0.162]
    );
  }
  const head = section(
    body,
    [rubber, 0, 0, 0, 0.31, 0.315, 0.302],
    [color, 0, 0.09, -0.046, 0.331, 0.074, 0.29, -0.06],
    [black, 0, 0.022, -0.108, 0.329, 0.122, 0.197],
    [graphite, 0, -0.086, -0.108, 0.24, 0.117, 0.178],
    [color, 0, -0.12, -0.165, 0.145, 0.078, 0.115],
    [black, 0, -0.084, -0.201, 0.1, 0.032, 0.01],
    ...[-1, 1].flatMap((s): Panel[] => [
      [color, 0.146 * s, -0.051, -0.097, 0.052, 0.147, 0.147, -0.32, s * 0.21],
      [graphite, 0.174 * s, 0.005, 0.008, 0.056, 0.166, 0.133],
      [trim, 0.204 * s, 0.016, 0.005, 0.012, 0.062, 0.032],
      [graphite, 0.099 * s, 0.093, -0.159, 0.12, 0.028, 0.08, -0.13, s * 0.18],
      [trim, 0.102 * s, -0.073, -0.178, 0.03, 0.094, 0.035, 0.28, -s * 0.44]
    ])
  );
  head.position.set(0, 0.697, -0.054);
  head.scale.set(0.79, 0.92, 0.89);
  const helmet = new T.Mesh(
    new T.SphereGeometry(0.174, 20, 12),
    new T.MeshStandardMaterial({ color, metalness: 0.27, roughness: 0.43 })
  );
  helmet.scale.set(1, 1.02, 1.06);
  helmet.position.set(0, 0.042, 0.006);
  head.add(helmet);
  const visor = new T.Mesh(
    new RoundedBoxGeometry(0.278, 0.037, 0.05, 1, 0.019),
    new T.MeshStandardMaterial({ color: 0xffe898, emissive: 0xff9621, emissiveIntensity: 2, metalness: 0.3 })
  );
  visor.position.set(0, 0.027, -0.19);
  head.add(visor);
  const arms = new T.Group();
  body.add(arms);
  arms.position.set(0.13, 0.41, -0.16);
  section(
    arms,

    [rubber, -0.078, -0.018, -0.45, 0.155, 0.13, 0.142],
    [black, 0.024, -0.044, -0.172, 0.152, 0.166, 0.133],
    [black, 0, 0.013, -0.378, 0.112, 0.115, 0.82],
    [graphite, 0, 0.032, -0.28, 0.136, 0.166, 0.36],
    [trim, 0, 0.065, -0.562, 0.083, 0.035, 0.253],
    [black, 0, 0.15, -0.28, 0.078, 0.115, 0.144],
    [color, 0, 0.034, -0.43, 0.144, 0.034, 0.26],
    [graphite, 0, 0.016, -0.818, 0.096, 0.098, 0.152]
  );
  const forearms = [-1, 1].map((side) => {
    const mesh = section(
      body,
      [graphite, 0, -0.5, 0, 0.136, 1, 0.147],
      [color, 0, -0.44, -0.055, 0.097, 0.57, 0.057],
      [black, 0, -0.86, 0, 0.149, 0.22, 0.151]
    );
    mesh.position.set(0.29 * side, 0.186, -0.092);
    const wrist = new T.Vector3();
    return () => {
      if (side < 0) {
        wrist.set(-0.078, -0.018, -0.45);
      } else {
        wrist.set(0.024, -0.044, -0.172);
      }
      wrist.applyQuaternion(arms.quaternion).add(arms.position).sub(mesh.position);
      mesh.scale.y = wrist.length();
      mesh.quaternion.setFromUnitVectors(down, wrist.normalize());
    };
  });
  const flash = new T.Mesh(new T.OctahedronGeometry(0.125), new T.MeshBasicMaterial({ color: 0xffda73 }));
  flash.position.set(0, 0.015, -0.95);
  arms.add(flash);
  const shadow = new T.Mesh(
    new T.CircleGeometry(0.46, 20),
    new T.MeshBasicMaterial({
      transparent: true,
      opacity: 0.46,
      color: 0x030711,
      depthWrite: false
    })
  );
  shadow.rotation.x = -Math.PI / 2;
  root.add(shadow);
  let stride = 0;
  function pose(
    time: number,
    dt: number,
    vx: number,
    vz: number,
    y: number,
    pitch: number,
    kick: number,
    reload: number
  ) {
    const cos = Math.cos(root.rotation.y),
      sin = Math.sin(root.rotation.y);
    const forward = -(vx * sin + vz * cos) / 7,
      side = (vx * cos - vz * sin) / 7;
    const run = Math.min(1, Math.hypot(forward, side));
    const jump = Math.min(1, y * 3);
    stride += dt * run * 14;
    const hip = 0.9 + run * (0.05 * Math.abs(Math.sin(stride)) - 0.043) - jump * 0.065;
    for (const animate of legs) {
      animate(hip, stride, forward, side, jump);
    }
    body.position.y = hip + 0.005 * Math.sin(time * 2.7);
    body.rotation.set(-0.043 - forward * 0.12 + pitch * 0.24, 0.08 * Math.sin(stride) * run, -side * 0.145);
    head.rotation.x = pitch * 0.6 + 0.046;
    arms.rotation.set(pitch * 0.68 + kick * 0.17 - reload * 0.86, 0.2, reload * 0.7);
    arms.position.z = -0.16 + kick * 0.1;
    for (const align of forearms) {
      align();
    }
    flash.visible = kick > 0.6;
    shadow.position.y = 0.012 - y;
    shadow.scale.setScalar(1 - jump * 0.35);
  }
  let spawn = -1;
  function follow(p: Player, tick: number, time: number, dt: number) {
    const blend = p.spawn === spawn ? 1 - Math.exp(-dt * 23) : 1;
    spawn = p.spawn;
    root.position.x += (p.x - root.position.x) * blend;
    root.position.y += (p.y - root.position.y) * blend;
    root.position.z += (p.z - root.position.z) * blend;
    const angle = p.yaw - root.rotation.y;
    root.rotation.y += Math.atan2(Math.sin(angle), Math.cos(angle)) * blend;
    pose(
      time,
      dt,
      p.vx,
      p.vz,
      root.position.y,
      p.pitch,
      p.shot ? Math.max(0, 1 - (tick - p.shot) / 6) : 0,
      Math.sin((Math.PI * p.reload) / RELOAD)
    );
  }
  return { root, pose, follow };
}
