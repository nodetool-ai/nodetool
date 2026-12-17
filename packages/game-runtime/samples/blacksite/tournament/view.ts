import * as T from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { COLORS, EYE, RELOAD, type Input, type Snapshot } from "./protocol.js";
import { runner } from "./runner.js";

function nameTag(color: string) {
  const panel = document.createElement("canvas");
  panel.width = 256;
  panel.height = 48;
  const ctx = panel.getContext("2d");
  if (!ctx) {
    throw new Error("Missing name tag canvas");
  }
  const map = new T.CanvasTexture(panel);
  map.colorSpace = T.SRGBColorSpace;
  const sprite = new T.Sprite(new T.SpriteMaterial({ map, depthWrite: false, toneMapped: false }));
  sprite.position.y = 2.06;
  sprite.scale.set(1.48, 0.2775, 1);
  let name = "";
  return {
    sprite,
    update(value: string) {
      if (value === name) {
        return;
      }
      name = value;
      ctx.clearRect(0, 0, 256, 48);
      ctx.font = "bold 27px Inter, sans-serif";
      ctx.textAlign = "center";
      ctx.lineWidth = 7;
      ctx.strokeStyle = "#04101dcc";
      ctx.strokeText(value, 128, 34, 246);
      ctx.fillStyle = color;
      ctx.fillText(value, 128, 34, 246);
      map.needsUpdate = true;
    }
  };
}

export async function makeView(canvas: HTMLCanvasElement) {
  const renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: false });
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.3;
  const scene = new T.Scene();
  scene.background = new T.Color(0x253654);
  scene.fog = new T.FogExp2(0x29435e, 0.028);
  const camera = new T.PerspectiveCamera(45, 1, 0.025, 140);
  scene.add(camera);
  const loader = new GLTFLoader();
  const [facility, weapon] = await Promise.all([loader.loadAsync("/facility"), loader.loadAsync("/rifle")]);
  scene.add(facility.scene, new T.HemisphereLight(0xc5deff, 0x806f85, 1.02));
  const key = new T.DirectionalLight(0xb7daff, 2);
  key.position.set(-6, 16, -7);
  key.target.position.set(0, 0, -11);
  key.castShadow = true;
  Object.assign(key.shadow.camera, { left: -19, right: 19, top: 26, bottom: -26, near: 0.1, far: 48 });
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.normalBias = 0.044;
  key.shadow.autoUpdate = false;
  key.shadow.needsUpdate = true;
  renderer.shadowMap.enabled = true;
  scene.add(key.target);
  facility.scene.traverse((mesh) => {
    mesh.castShadow = mesh.receiveShadow = true;
  });
  scene.add(key);
  function light(color: number, power: number, x: number, y: number, z: number, range: number) {
    const source = new T.PointLight(color, power, range);
    source.position.set(x, y, z);
    scene.add(source);
    return source;
  }
  light(0xff9947, 65, 3, 3, 3, 12);
  light(0x50caff, 95, -5, 4, 0, 15);
  light(0x57cfff, 120, 6, 4, -12, 16);
  light(0xff9444, 140, -5, 4, -23, 18);
  light(0xffc48c, 110, 7, 3, -28, 13);
  const rim = light(0x45daff, 16, 0.55, 2, 4.3, 4);
  const muzzle = light(0xffb354, 0, 0, 0, 0, 4);
  camera.add(muzzle);
  muzzle.position.set(0.22, -0.1, -1.2);
  const gun = weapon.scene;
  camera.add(gun);
  const flash = new T.Mesh(new T.OctahedronGeometry(0.088), new T.MeshBasicMaterial({ color: 0xffe6a3 }));
  flash.position.set(0.3, -0.222, -1.24);
  gun.add(flash);
  const actors = COLORS.map((color) => {
    const actor = runner(color);
    scene.add(actor.root);
    const shield = new T.Mesh(
      new T.SphereGeometry(1.05, 16, 12),
      new T.MeshBasicMaterial({ color, transparent: true, opacity: 0.16, depthWrite: false })
    );
    shield.position.y = 0.9;
    shield.scale.set(0.55, 1, 0.55);
    actor.root.add(shield);
    const tag = nameTag(color);
    actor.root.add(tag.sprite);
    const line = new T.Mesh(
      new T.BoxGeometry(0.016, 0.016, 1),
      new T.MeshBasicMaterial({ color, transparent: true, opacity: 0.8, depthWrite: false, toneMapped: false })
    );
    scene.add(line);
    return { ...actor, shield, tag, line, shot: -1 };
  });
  const resize = () => {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(1.5, devicePixelRatio, 1600 / innerWidth));
    renderer.setSize(innerWidth, innerHeight, false);
  };
  resize();
  window.addEventListener("resize", resize);
  const from = new T.Vector3(),
    to = new T.Vector3();
  let previous = 0,
    spawn = -1,
    walk = 0;
  let playing = false;
  function draw(state: Snapshot | undefined, controls: Input, now: number) {
    const t = now / 1000;
    const dt = Math.min(0.08, t - previous);
    previous = t;
    const live = state !== undefined && state.phase !== "lobby";
    if (live !== playing) {
      playing = live;
      camera.fov = live ? 78 : 45;
      camera.updateProjectionMatrix();
      spawn = -1;
    }
    gun.visible = live;
    muzzle.intensity = 0;
    rim.intensity = live ? 0 : 16;
    if (!live) {
      camera.position.set(0, 1.32, 7);
      camera.rotation.set(-0.04, 0.014 * Math.sin(t * 0.38), 0, "YXZ");
      const x = Math.min(1.13, camera.aspect * 0.45);
      actors.forEach((a, i) => {
        a.root.visible = i === 0 || (i === 1 && camera.aspect > 1.2);
        a.tag.sprite.visible = a.line.visible = false;
        a.shield.visible = false;
        if (!a.root.visible) {
          return;
        }
        a.root.position.set(i === 0 ? x : x - 0.5, 0, i === 0 ? 5.1 : 3.85);
        a.root.rotation.y = (i === 0 ? 2.28 : 3.65) + 0.05 * Math.sin(t * 0.7 + i);
        a.pose(t + i, dt, 0, 0, 0, -0.32, 0, 0);
      });
    } else {
      const me = state.players[state.you];
      const blend = spawn === me.spawn ? 1 - Math.exp(-dt * 32) : 1;
      spawn = me.spawn;
      camera.position.x += (me.x - camera.position.x) * blend;
      camera.position.z += (me.z - camera.position.z) * blend;
      camera.position.y += (me.y + (me.respawn ? 0.57 : EYE) - camera.position.y) * blend;
      camera.rotation.set(controls.pitch, controls.yaw, 0, "YXZ");
      gun.visible = !me.respawn;
      const run = Math.hypot(me.vx, me.vz) / 7;
      walk += dt * run * 13;
      const kick = me.shot ? Math.max(0, 1 - (state.tick - me.shot) / 6) : 0;
      const reload = Math.sin((Math.PI * me.reload) / RELOAD);
      gun.position.set(-0.102, -0.043, 0.036);
      gun.rotation.set(
        kick * 0.078 - reload * 0.44 + Math.sin(walk) * run * 0.011,
        Math.sin(walk * 0.5) * run * 0.016,
        reload * 0.54
      );
      flash.visible = kick > 0.6;
      muzzle.intensity = kick * 3;
      for (const p of state.players) {
        const a = actors[p.id];
        const age = state.tick - p.shot;
        a.line.visible = p.shot > 0 && age < 5;
        if (a.line.visible) {
          if (a.shot !== p.shot) {
            a.shot = p.shot;
            if (p === me) {
              gun.updateWorldMatrix(true, false);
              from.set(0.3, -0.222, -1.23).applyMatrix4(gun.matrixWorld);
            } else {
              from.set(p.x - Math.sin(p.yaw) * 0.7, p.y + 1.32, p.z - Math.cos(p.yaw) * 0.7);
            }
            to.set(p.endX, p.endY, p.endZ);
            a.line.position.lerpVectors(from, to, 0.5);
            a.line.scale.z = from.distanceTo(to);
            a.line.lookAt(to);
          }
          a.line.material.opacity = 0.86 - age * 0.16;
        }
        a.root.visible = p.id !== me.id && !p.respawn;
        if (a.root.visible) {
          a.follow(p, state.tick, t, dt);
          a.shield.visible = p.shield > 0;
          a.tag.sprite.visible = true;
          a.tag.update(p.name);
        }
      }
    }
    renderer.render(scene, camera);
  }
  return draw;
}
