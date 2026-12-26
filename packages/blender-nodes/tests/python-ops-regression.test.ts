/**
 * Pure-Python regression tests for `blender_ops/run_job.py` and
 * `blender_ops/ops/render_animation.py`, run under `python3` without Blender.
 *
 * Covers:
 * - `run_job.py` rejecting path traversal and reserved control filenames
 *   (`job.json`, `result.json`) in `inputs` and `outputs`.
 * - `render_animation._place_orbit_camera` orbiting around
 *   `_target_of(center, camera_params)` rather than `center`.
 * - `render_animation._run_sampled` selecting scene cameras in `auto` mode
 *   without overwriting them with orbit placement, falling back to orbit when
 *   no scene camera exists, and rejecting unknown `camera_mode` with `BadJob`.
 */

import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);

const opsDir = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "blender_ops"
);

async function findPython(): Promise<string | null> {
  for (const candidate of ["python3", "python"]) {
    try {
      await execFileAsync(candidate, ["-c", "print(1)"], { timeout: 15_000 });
      return candidate;
    } catch {
      // Try next candidate.
    }
  }
  return null;
}

describe("blender_ops Python regressions", () => {
  it("run_job.py rejects path traversal and reserved control filenames before dispatch", async (ctx) => {
    const python = await findPython();
    if (!python) {
      await ctx.skip();
      return;
    }
    const workdir = await mkdtemp(path.join(os.tmpdir(), "blender-runjob-py-"));
    try {
      const driver = `
import json, os, sys, types

ops_dir = sys.argv[1]
workdir = sys.argv[2]
sys.path.insert(0, ops_dir)

# Stub bpy and ops so run_job.py runs under plain python3 without Blender.
ops_mod = types.ModuleType("ops")
dispatched = []
def fake_op(job, wd):
    dispatched.append(job)
    return ["image"], {"blender_version": "5.2.0", "render_seconds": 0.0}
ops_mod.DISPATCH = {"render_image": fake_op}
sys.modules["ops"] = ops_mod

import run_job
from errors import BlenderOpError

bad_jobs = [
    {"version": 1, "inputs": {"model": "../secret.glb"}, "outputs": {"image": "out.png"}, "job": {"op": "render_image", "params": {}}},
    {"version": 1, "inputs": {"model": "/etc/passwd"}, "outputs": {"image": "out.png"}, "job": {"op": "render_image", "params": {}}},
    {"version": 1, "inputs": {"model": "job.json"}, "outputs": {"image": "out.png"}, "job": {"op": "render_image", "params": {}}},
    {"version": 1, "inputs": {"model": "RESULT.JSON"}, "outputs": {"image": "out.png"}, "job": {"op": "render_image", "params": {}}},
    {"version": 1, "inputs": {"model": "model.glb"}, "outputs": {"image": "../escape.png"}, "job": {"op": "render_image", "params": {}}},
    {"version": 1, "inputs": {"model": "model.glb"}, "outputs": {"image": "/tmp/escape.png"}, "job": {"op": "render_image", "params": {}}},
    {"version": 1, "inputs": {"model": "model.glb"}, "outputs": {"image": "job.json"}, "job": {"op": "render_image", "params": {}}},
    {"version": 1, "inputs": {"model": "model.glb"}, "outputs": {"image": "result.json"}, "job": {"op": "render_image", "params": {}}},
]

os.chdir(workdir)
for idx, payload in enumerate(bad_jobs):
    job_file = os.path.join(workdir, "job.json")
    with open(job_file, "w", encoding="utf-8") as handle:
        json.dump(payload, handle)
    sys.argv = ["run_job.py", "--", "job.json"]
    try:
        run_job.main()
    except BlenderOpError as exc:
        assert exc.code == "bad_job", f"case {idx} got code {exc.code}"
    else:
        raise AssertionError(f"case {idx} was not rejected: {payload}")

assert dispatched == [], f"op was dispatched for bad jobs: {dispatched}"
print("run_job validation ok")
`;
      const { stdout } = await execFileAsync(
        python,
        ["-B", "-c", driver, opsDir, workdir],
        { timeout: 30_000 }
      );
      expect(stdout).toContain("run_job validation ok");
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });

  it("render_animation orbits around target_offset, honors scene cameras in auto mode, and rejects unknown camera_mode", async (ctx) => {
    const python = await findPython();
    if (!python) {
      await ctx.skip();
      return;
    }
    const workdir = await mkdtemp(path.join(os.tmpdir(), "blender-anim-py-"));
    try {
      await writeFile(path.join(workdir, "model.glb"), "stub");
      const driver = `
import math, os, sys, types

ops_dir = sys.argv[1]
workdir = sys.argv[2]
sys.path.insert(0, ops_dir)

# Minimal mathutils.Vector + Matrix stub matching Blender's Vector arithmetic.
class FakeQuat:
    def __init__(self, direction):
        self.direction = direction
    def to_euler(self):
        return (self.direction.x, self.direction.y, self.direction.z)

class FakeVector:
    def __init__(self, coords):
        self.x, self.y, self.z = float(coords[0]), float(coords[1]), float(coords[2])
    def __add__(self, other):
        return FakeVector((self.x + other.x, self.y + other.y, self.z + other.z))
    def __sub__(self, other):
        return FakeVector((self.x - other.x, self.y - other.y, self.z - other.z))
    def __truediv__(self, scalar):
        return FakeVector((self.x / scalar, self.y / scalar, self.z / scalar))
    def __iter__(self):
        yield self.x
        yield self.y
        yield self.z
    @property
    def length(self):
        return math.sqrt(self.x ** 2 + self.y ** 2 + self.z ** 2)
    def normalized(self):
        n = self.length
        return FakeVector((self.x / n, self.y / n, self.z / n)) if n else FakeVector((0, 0, 0))
    def cross(self, other):
        return FakeVector((
            self.y * other.z - self.z * other.y,
            self.z * other.x - self.x * other.z,
            self.x * other.y - self.y * other.x,
        ))
    def to_track_quat(self, track, up):
        return FakeQuat(self)

class FakeMatrix:
    def __init__(self, rows):
        self.rows = rows
    def transposed(self):
        return self
    def to_euler(self):
        return (0.0, 0.0, 0.0)

mathutils_mod = types.ModuleType("mathutils")
mathutils_mod.Vector = FakeVector
mathutils_mod.Matrix = FakeMatrix
sys.modules["mathutils"] = mathutils_mod

class FakeCameraData:
    def __init__(self, name):
        self.name = name
        self.sensor_fit = "AUTO"
        self.angle_y = 0.0
        self.clip_start = 0.1
        self.clip_end = 100.0

class FakeObject:
    def __init__(self, name, obj_type, data=None, location=(0, 0, 0)):
        self.name = name
        self.type = obj_type
        self.data = data
        self.location = FakeVector(location)
        self.rotation_euler = (0.0, 0.0, 0.0)
        self.animation_data = None

class FakeScene:
    def __init__(self, objects):
        self.objects = list(objects)
        self.collection = types.SimpleNamespace(
            objects=types.SimpleNamespace(link=lambda obj: self.objects.append(obj))
        )
        self.camera = None
        self.render = types.SimpleNamespace(
            fps=24,
            resolution_x=160,
            resolution_y=120,
            resolution_percentage=100,
            filepath="",
            film_transparent=False,
            image_settings=types.SimpleNamespace(file_format="PNG", color_mode="RGBA"),
        )
        self.eevee = types.SimpleNamespace(taa_render_samples=1)
        self.cycles = types.SimpleNamespace(device="CPU", samples=1, use_denoising=False, seed=0)
        self.view_settings = types.SimpleNamespace(view_transform="Standard")
        self.world = None
    def frame_set(self, whole, subframe=0.0):
        pass

current_scene = None

bpy_mod = types.ModuleType("bpy")
bpy_mod.app = types.SimpleNamespace(version_string="5.2.0-stub")
bpy_mod.data = types.SimpleNamespace(
    cameras=types.SimpleNamespace(new=lambda name: FakeCameraData(name)),
    objects=types.SimpleNamespace(new=lambda name, data: FakeObject(name, "CAMERA" if isinstance(data, FakeCameraData) else "LIGHT", data)),
    lights=types.SimpleNamespace(new=lambda name, kind: types.SimpleNamespace(name=name, energy=1.0, color=(1, 1, 1))),
    worlds=types.SimpleNamespace(new=lambda name: types.SimpleNamespace(use_nodes=False, node_tree=types.SimpleNamespace(nodes=types.SimpleNamespace(get=lambda _k: None)))),
)
def fake_render(write_still=False):
    with open(current_scene.render.filepath, "wb") as handle:
        handle.write(b"PNG")
bpy_mod.ops = types.SimpleNamespace(
    render=types.SimpleNamespace(render=fake_render),
)
bpy_mod.context = types.SimpleNamespace(scene=None)
sys.modules["bpy"] = bpy_mod

from errors import BadJob
import importlib
render_animation = importlib.import_module("ops.render_animation")

# 1. _place_orbit_camera must orbit around target = _target_of(center, camera_params), not center.
center = FakeVector((1.0, 2.0, 3.0))
base_cam_params = {
    "azimuth": 0.0,
    "elevation": 0.0,
    "fov": 35.0,
    "zoom": 1.0,
}
shifted_cam_params = dict(base_cam_params, target_offset=[1.5, 2.0, -3.0])

cam_base = FakeObject("Orbit", "CAMERA", FakeCameraData("Orbit"))
render_animation._place_orbit_camera(cam_base, center, 1.0, base_cam_params, 4.0 / 3.0)

cam_shifted = FakeObject("Orbit", "CAMERA", FakeCameraData("Orbit"))
render_animation._place_orbit_camera(cam_shifted, center, 1.0, shifted_cam_params, 4.0 / 3.0)

# three_to_blender((1.5, 2.0, -3.0)) == (1.5, 3.0, 2.0)
delta = cam_shifted.location - cam_base.location
assert abs(delta.x - 1.5) < 1e-6, f"expected dx=1.5, got {delta.x}"
assert abs(delta.y - 3.0) < 1e-6, f"expected dy=3.0, got {delta.y}"
assert abs(delta.z - 2.0) < 1e-6, f"expected dz=2.0, got {delta.z}"

# Aim vector should remain identical to baseline (camera translated with target).
for a, b in zip(cam_base.rotation_euler, cam_shifted.rotation_euler):
    assert abs(a - b) < 1e-6, f"aim direction changed: {cam_base.rotation_euler} vs {cam_shifted.rotation_euler}"

# Patch import_model and scene_bounds for _run_sampled tests.
def setup_scene(scene_cams):
    global current_scene
    mesh = FakeObject("Mesh", "MESH")
    current_scene = FakeScene([mesh] + scene_cams)
    bpy_mod.context.scene = current_scene
    render_animation.import_model = lambda job, wd, fps=None: (current_scene, [mesh])
    render_animation.scene_bounds = lambda meshes: (FakeVector((0.0, 0.0, 0.0)), 1.0)

def make_job(mode, cameras):
    base = {
        "camera_mode": mode,
        "azimuth": 0.0,
        "elevation": 0.0,
        "fov": 35.0,
        "zoom": 1.0,
        "lighting": "flat",
        "light_intensity": 1.0,
        "background_color": "#102030",
        "transparent": False,
        "engine": "eevee",
        "samples": 1,
        "denoise": False,
        "resolution_percentage": 100,
        "width": 160,
        "height": 120,
        "frame_start": 1,
        "frame_end": len(cameras),
        "fps": 24,
        "orbit_degrees": 0.0,
        "frame_times": [0.0 for _ in cameras],
        "cameras": cameras,
    }
    outputs = {f"frame_{i+1:06d}": f"frame_{i+1:06d}.png" for i in range(len(cameras))}
    return {"version": 1, "inputs": {"model": "model.glb"}, "outputs": outputs, "job": {"op": "render_animation", "params": base}}

# 2. _run_sampled with camera_mode="auto" and a scene camera uses the scene camera
#    and does NOT overwrite its location with orbit placement on subsequent frames.
shot02 = FakeObject("Shot02", "CAMERA", FakeCameraData("Shot02"), location=(7.0, 8.0, 9.0))
shot01 = FakeObject("Shot01", "CAMERA", FakeCameraData("Shot01"), location=(1.0, 2.0, 3.0))
setup_scene([shot02, shot01])
job = make_job("auto", [
    dict(base_cam_params, camera_mode="auto", azimuth=0.0),
    dict(base_cam_params, camera_mode="auto", azimuth=90.0),
])
_produced, stats = render_animation.run(job, workdir)
assert stats["camera"] == "Shot02", f"expected Shot02, got {stats['camera']}"
assert stats["frame_camera_locations"] == [(7.0, 8.0, 9.0), (7.0, 8.0, 9.0)], f"scene camera was moved: {stats['frame_camera_locations']}"

# 3. _run_sampled with camera_mode="auto" and NO scene cameras falls back to orbit
#    and honors target_offset on both the initial camera and per-frame placement.
setup_scene([])
job = make_job("auto", [
    dict(base_cam_params, camera_mode="auto"),
    dict(base_cam_params, camera_mode="auto", target_offset=[1.5, 2.0, -3.0]),
])
_produced, stats = render_animation.run(job, workdir)
assert stats["camera"] == "NodeTool_Orbit", f"expected NodeTool_Orbit, got {stats['camera']}"
loc0, loc1 = stats["frame_camera_locations"]
assert abs((loc1[0] - loc0[0]) - 1.5) < 1e-5
assert abs((loc1[1] - loc0[1]) - 3.0) < 1e-5
assert abs((loc1[2] - loc0[2]) - 2.0) < 1e-5

# 4. _run_sampled rejects an unknown camera_mode with BadJob.
setup_scene([])
job = make_job("bogus", [dict(base_cam_params, camera_mode="bogus")])
try:
    render_animation.run(job, workdir)
except BadJob as exc:
    assert exc.code == "bad_job"
    assert "camera_mode" in str(exc)
else:
    raise AssertionError("unknown camera_mode was accepted")

print("render_animation python checks ok")
`;
      const { stdout } = await execFileAsync(
        python,
        ["-B", "-c", driver, opsDir, workdir],
        { timeout: 30_000 }
      );
      expect(stdout).toContain("render_animation python checks ok");
      // Ensure workdir exists and was used cleanly.
      expect(await readFile(path.join(workdir, "frame_000001.png"))).toEqual(
        Buffer.from("PNG")
      );
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
  });
});
