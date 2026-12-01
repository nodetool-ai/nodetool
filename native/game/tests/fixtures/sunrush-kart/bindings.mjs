/** Legacy JSON serialization materialized sparse array holes as null. */
export function sunrushJsonState(value, path = "state") {
  if (value === null || ["string", "boolean"].includes(typeof value)) { return value; }
  if (typeof value === "number" && Number.isFinite(value)) { return value; }
  if (typeof value !== "object") { throw new Error(`Sunrush non-JSON ${path}: ${String(value)} (${typeof value})`); }
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++) {
      if (!Object.prototype.hasOwnProperty.call(value, index)) { value[index] = null; }
      else { sunrushJsonState(value[index], `${path}.${index}`); }
    }
  } else {
    for (const key of Object.keys(value)) { sunrushJsonState(value[key], `${path}.${key}`); }
  }
  return value;
}

/** Binds the unchanged Sunrush functions to committed native snapshots. */
export function sunrushController(i, originals, config, normalize = sunrushJsonState) {
  const state = i.state?.ready ? i.state : { ready: true, roles: {}, props: {}, rotations: {}, held: [], music: false };
  const commands = [], cache = {}, pendingProps = {}, pendingRotations = {};
  const world = { get(id) {
    if (Object.prototype.hasOwnProperty.call(cache, id)) { return cache[id]; }
    const value = i.world.get(id);
    if (!value) { return cache[id] = null; }
    const p = value.transform.position;
    return cache[id] = { ...value, position: { x: p[0], y: p[1], z: p[2] }, rotation: state.rotations[id] ?? config.initialRotations[id] ?? value.transform.rotation,
      props: { ...value.props, ...state.props[id] } };
  } };
  const actions = i.input.actions ?? {};
  const pressed = i.input.pressed ?? Object.keys(actions).filter(key => actions[key]);
  const justPressed = i.input.justPressed ?? pressed.filter(key => !state.held.includes(key));
  const rawAxes = i.input.axes ?? {};
  const axes = { steer: rawAxes.steer ?? Number(Boolean(actions.steerRight || actions.right)) - Number(Boolean(actions.steerLeft || actions.left)),
    throttle: rawAxes.throttle ?? Number(Boolean(actions.accelerate || actions.forward)) - Number(Boolean(actions.brake || actions.backward)) };
  const events = i.events.filter(e => e.kind === "emit").map(e => ({ kind: "trigger", event: e.name, entityId: e.data?.sourceEntityId, target: e.data?.target, payload: e.data?.payload }));
  if (!state.music) {
    state.music = true;
    commands.push({ kind: "audio", id: "sunrush-score", assetId: config.music.assetId, volume: config.music.volume, loop: true, music: true, bus: "music" });
  }
  for (const role of config.roles) {
    const entity = world.get(role);
    if (!entity) { throw new Error(`Missing Sunrush role ${role}`); }
    const result = originals[role]({ tick: i.tick, state: state.roles[role] ?? null, entity, events, pressed, justPressed, axes, look: i.input.look ?? { x: 0, y: 0 } }, world);
    state.roles[role] = normalize(result.state ?? null, `roles.${role}`);
    for (const c of result.commands ?? []) {
      if (c.kind === "setProp") {
        (pendingProps[role] ??= { ...state.props[role] })[c.key] = c.value;
      } else if (c.kind === "setKinematicPose") {
        const helper = config.headings[role];
        if (!helper) { throw new Error(`Unmapped Sunrush pose owner ${role}`); }
        commands.push({ kind: "setPosition", entityId: role, position: [c.position.x, c.position.y, c.position.z] }, { kind: "setVisual", entityId: helper, rotation: c.rotation });
        pendingRotations[role] = c.rotation;
      } else if (c.kind === "setVisual") {
        if (c.rotation) { commands.push({ kind: "setVisual", entityId: role, rotation: c.rotation }); }
        if (c.scale && !config.omitDynamicScale) { throw new Error("Native Sunrush dynamic visual scale is unsupported"); }
      } else if (c.kind === "emit") {
        commands.push({ kind: "emit", name: c.event, data: { sourceEntityId: role, ...(c.target ? { target: c.target } : {}), ...(c.payload ? { payload: c.payload } : {}) } });
        for (const audio of config.audio.filter(a => a.onEvent === c.event)) { commands.push({ kind: "audio", assetId: audio.assetId, volume: audio.volume, bus: audio.bus }); }
      } else if (c.kind === "emitParticles") {
        commands.push({ ...c, entityId: config.headings[role] ?? role });
      } else if (c.kind === "ui") { commands.push(c); }
      else if (c.kind === "hud" && (/^racer-map-[0-5]$/.test(c.id) || c.text === "")) { /* Original function suppresses the unused legacy score label. */ }
      else { throw new Error(`Unmapped Sunrush command ${c.kind}`); }
    }
  }
  Object.assign(state.props, pendingProps); Object.assign(state.rotations, pendingRotations);
  state.held = pressed;
  return { state, commands };
}

function toLuauString(value) {
  return JSON.stringify(value)
    .replaceAll("\\u0000", "\\0")
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => `\\u{${hex}}`);
}

function toLuauLiteral(value) {
  if (value === null || value === undefined) { return "nil"; }
  if (typeof value === "boolean") { return value ? "true" : "false"; }
  if (typeof value === "number") { return Object.is(value, -0) ? "0" : String(value); }
  if (typeof value === "string") { return toLuauString(value); }
  if (Array.isArray(value)) { return `{${value.map(toLuauLiteral).join(",")}}`; }
  const entries = Object.entries(value).filter(([, v]) => v !== undefined);
  return `{${entries.map(([k, v]) => `${/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) ? k : `[${toLuauString(k)}]`}=${toLuauLiteral(v)}`).join(",")}}`;
}

/** Builds the native Luau controller for Sunrush Kart (all 10 authored roles). */
export function createSunrushLuauScript(config, tracks) {
  return `-- Sunrush Kart native Luau controller
local config = ${toLuauLiteral(config)}
local trackPlayer = ${toLuauLiteral(tracks.player)}
local trackAi = ${toLuauLiteral(tracks.ai)}
local TRACK_LEN = 649.8076776204458
local TRACK_HALF_WIDTH = 7
local RACER_NAMES = { "YOU", "REEF", "NOVA", "SOL", "FERN", "PEARL" }

local function listContains(list, needle)
  for _, item in ipairs(list) do
    if item == needle then
      return true
    end
  end
  return false
end

local function clamp(v, lo, hi)
  return math.max(lo, math.min(hi, v))
end

local function wrapAngle(a)
  return math.atan2(math.sin(a), math.cos(a))
end

local function frac1(t)
  return (t % 1 + 1) % 1
end

local function hypot2(a, b)
  return math.sqrt(a * a + b * b)
end

local function hypot4(a, b, c, d)
  return math.sqrt(a * a + b * b + c * c + d * d)
end

local function signNum(v)
  if v > 0 then return 1 elseif v < 0 then return -1 else return 0 end
end

local function roundNum(v)
  return math.floor(v + 0.5)
end

local function quatMul(a, b)
  return {
    a[4] * b[1] + a[1] * b[4] + a[2] * b[3] - a[3] * b[2],
    a[4] * b[2] - a[1] * b[3] + a[2] * b[4] + a[3] * b[1],
    a[4] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[4],
    a[4] * b[4] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
  }
end

local function sampleTrack(pts, t, lane)
  local n = #pts // 3
  local u = frac1(t) * n
  local idx = math.floor(u)
  local f = u - idx
  local o = idx * 3
  local m = ((idx + 1) % n) * 3
  local gx = pts[m + 1] - pts[o + 1]
  local gz = pts[m + 3] - pts[o + 3]
  local len = hypot2(gx, gz)
  return {
    x = pts[o + 1] + gx * f - (gz / len) * lane,
    y = pts[o + 2] + (pts[m + 2] - pts[o + 2]) * f,
    z = pts[o + 3] + gz * f + (gx / len) * lane,
    yaw = math.atan2(-gx, -gz),
  }
end

local function formatTime(seconds)
  local tenths = math.floor(seconds * 10)
  local minutes = math.floor(tenths / 600)
  local rem = (tenths % 600) / 10
  return string.format("%d:%04.1f", minutes, rem)
end

return function(ctx)
  local state = ctx.state
  if type(state) ~= "table" or not state.ready then
    state = {
      ready = true,
      roles = ctx.object(),
      props = ctx.object(),
      rotations = ctx.object(),
      held = ctx.array(),
      music = false,
    }
  end

  local commands = ctx.array()
  local cache = {}
  local pendingProps = {}
  local pendingRotations = {}

  local function worldGet(id)
    local cached = cache[id]
    if cached ~= nil then
      return cached ~= false and cached or nil
    end
    local value = ctx.world.get(id)
    if value == nil then
      cache[id] = false
      return nil
    end
    local p = (value.transform and value.transform.position) or { 0, 0, 0 }
    local rot = state.rotations[id] or config.initialRotations[id] or (value.transform and value.transform.rotation) or { 0, 0, 0, 1 }
    local props = {}
    if type(value.props) == "table" then
      for k, v in pairs(value.props) do props[k] = v end
    end
    if type(state.props[id]) == "table" then
      for k, v in pairs(state.props[id]) do props[k] = v end
    end
    local wrapped = {
      id = value.id,
      position = { x = p[1], y = p[2], z = p[3] },
      rotation = rot,
      props = props,
    }
    cache[id] = wrapped
    return wrapped
  end

  local actions = (ctx.input and ctx.input.actions) or {}
  local pressed = ctx.array()
  if ctx.input and ctx.input.pressed then
    for _, k in ipairs(ctx.input.pressed) do table.insert(pressed, k) end
  else
    for _, k in ipairs(ctx.sortedKeys(actions)) do
      if actions[k] then table.insert(pressed, k) end
    end
  end
  local justPressed = ctx.array()
  if ctx.input and ctx.input.justPressed then
    for _, k in ipairs(ctx.input.justPressed) do table.insert(justPressed, k) end
  else
    for _, k in ipairs(pressed) do
      if not listContains(state.held, k) then table.insert(justPressed, k) end
    end
  end

  local rawAxes = (ctx.input and ctx.input.axes) or {}
  local axes = {
    steer = rawAxes.steer ~= nil and rawAxes.steer or (((actions.steerRight or actions.right) and 1 or 0) - ((actions.steerLeft or actions.left) and 1 or 0)),
    throttle = rawAxes.throttle ~= nil and rawAxes.throttle or (((actions.accelerate or actions.forward) and 1 or 0) - ((actions.brake or actions.backward) and 1 or 0)),
  }

  local events = {}
  for _, ev in ipairs(ctx.events) do
    if ev.kind == "emit" then
      local data = type(ev.data) == "table" and ev.data or {}
      table.insert(events, {
        kind = "trigger",
        event = ev.name,
        entityId = data.sourceEntityId,
        target = data.target,
        payload = data.payload,
      })
    end
  end

  if not state.music then
    state.music = true
    table.insert(commands, {
      kind = "audio",
      id = "sunrush-score",
      assetId = config.music.assetId,
      volume = config.music.volume,
      loop = true,
      music = true,
      bus = "music",
    })
  end

  local function setProp(role, key, value)
    if pendingProps[role] == nil then
      local copy = {}
      if type(state.props[role]) == "table" then
        for k, v in pairs(state.props[role]) do copy[k] = v end
      end
      pendingProps[role] = copy
    end
    pendingProps[role][key] = value
  end

  local function setPose(role, pos, rot)
    local helper = config.headings[role]
    if helper == nil then
      error("Unmapped Sunrush pose owner " .. tostring(role))
    end
    table.insert(commands, { kind = "setPosition", entityId = role, position = { pos.x, pos.y, pos.z } })
    table.insert(commands, { kind = "setVisual", entityId = helper, rotation = rot })
    pendingRotations[role] = rot
  end

  local function emitEvent(role, name, target, payload)
    local data = { sourceEntityId = role }
    if target ~= nil then data.target = target end
    if payload ~= nil then data.payload = payload end
    table.insert(commands, { kind = "emit", name = name, data = data })
    for _, a in ipairs(config.audio) do
      if a.onEvent == name then
        table.insert(commands, { kind = "audio", assetId = a.assetId, volume = a.volume, bus = a.bus })
      end
    end
  end

  local function runRacer(role, entity, isPlayer)
    local pts = isPlayer and trackPlayer or trackAi
    local ptCount = #pts // 3
    local idx = entity.props.index or 0
    local dt = 1 / 60
    local s = state.roles[role]
    if type(s) ~= "table" then s = ctx.object() end

    local function resetRacer()
      local t = -0.008 - math.floor(idx / 2) * 4 / TRACK_LEN
      local lane = (idx % 2 == 0) and -2 or 2
      local pose = sampleTrack(pts, t, lane)
      s.phase = "title"; s.resume = "racing"; s.countdown = 180; s.time = 0; s.speed = 0
      s.yaw = pose.yaw; s.direction = pose.yaw; s.x = pose.x; s.y = pose.y; s.z = pose.z
      s.progress = t; s.gate = 1; s.lap = 0; s.drift = 0; s.drifting = false
      s.boost = 0; s.shield = 0; s.stun = 0; s.item = ""; s.pickup = -1; s.hits = 0
      s.bump = 0; s.finishTime = 0; s.finished = false; s.finalPosition = 1
      s.results = ctx.array(); s.lane = lane; s.steer = 0; s.offroad = false
      s.seen = ctx.object(); s.jolt = 0; s.joltWait = 0; s.slide = 0; s.shove = 0
      s.dodge = 0; s.dodgeTime = 0
    end

    if s.phase == nil then resetRacer() end

    local emitCount = 0
    local function racerEmit(name, payload)
      if isPlayer then
        emitCount += 1
        emitEvent(role, name, nil, payload)
      end
    end

    local startPressed = listContains(justPressed, "start")
    local pausePressed = listContains(justPressed, "pause")
    if startPressed and (s.phase == "title" or s.phase == "finished") then
      resetRacer()
      s.phase = "countdown"
      racerEmit("start", nil)
      racerEmit("countdown", { count = 3 })
    end
    if pausePressed or (startPressed and s.phase == "paused") then
      if s.phase == "paused" then
        s.phase = s.resume
      elseif s.phase == "racing" or s.phase == "countdown" then
        s.resume = s.phase
        s.phase = "paused"
      end
    end
    if s.phase == "countdown" then
      s.countdown -= 1
      if s.countdown == 120 or s.countdown == 60 then
        racerEmit("countdown", { count = s.countdown / 60 })
      end
      if s.countdown <= 0 then
        s.phase = "racing"
        racerEmit("go", nil)
      end
    end
    if not isPlayer and ctx.tick % 6 == idx then
      local p0 = worldGet("racer-0")
      local race = p0 and p0.props.race
      if type(race) == "table" and race.phase == "finished" and not startPressed then
        s.phase = "finished"
      end
    end

    local function checkOverlap(vx, vz)
      local out = { px = 0, pz = 0, ix = 0, iz = 0, closing = 0, touching = false }
      local radius = 2.7
      for e = 0, 5 do
        if e ~= idx then
          local other = worldGet("racer-" .. tostring(e))
          if other ~= nil then
            local ox, oz = other.position.x, other.position.z
            local key = tostring(e)
            local prev = s.seen[key]
            s.seen[key] = { ox, oz }
            if not other.props.finished then
              local dx, dz = s.x - ox, s.z - oz
              local d2 = dx * dx + dz * dz
              if d2 < radius * radius and math.abs(s.y - other.position.y) <= 2 then
                local d = math.sqrt(d2)
                if d < 0.01 then
                  dx = idx < e and 1 or -1
                  dz = 0
                else
                  dx /= d; dz /= d
                end
                local ovx = type(prev) == "table" and ((ox - prev[1]) / dt) or 0
                local ovz = type(prev) == "table" and ((oz - prev[2]) / dt) or 0
                if ovx * ovx + ovz * ovz > 4900 then ovx = 0; ovz = 0 end
                local rel = (vx - ovx) * dx + (vz - ovz) * dz
                local imp = rel < 0 and (-rel * 0.65) or 0
                out.px += dx * (radius - d) / 2
                out.pz += dz * (radius - d) / 2
                out.ix += dx * imp
                out.iz += dz * imp
                out.closing = math.max(out.closing, -rel)
                out.touching = true
              end
            end
          end
        end
      end
      return out
    end

    local function setVelFromXZ(vx, vz)
      local mag = hypot2(vx, vz)
      if mag < 0.05 then s.speed = 0; return end
      if s.speed < 0 then
        s.direction = math.atan2(vx, vz)
        s.speed = -mag
      else
        s.direction = math.atan2(-vx, -vz)
        s.speed = mag
      end
    end

    local maxLane = TRACK_HALF_WIDTH - 0.6
    if s.phase == "racing" and not s.finished then
      s.time += dt
      s.boost = math.max(0, s.boost - 1)
      s.shield = math.max(0, s.shield - 1)
      s.stun = math.max(0, s.stun - 1)
      s.bump = math.max(0, s.bump - 1)
      s.joltWait = math.max(0, s.joltWait - 1)
      for _, ev in ipairs(events) do
        if ev.kind == "trigger" and ev.event == "pulse-hit" and type(ev.target) == "table" and ev.target.entityId == entity.id then
          if s.shield == 0 and s.stun == 0 then
            s.stun = 75; s.speed *= 0.45; s.hits += 1; s.jolt += 1
            racerEmit("hit", nil)
          end
          break
        end
      end

      local prevProg = s.progress
      if isPlayer then
        local thr = clamp(axes.throttle or 0, -1, 1)
        local stIn = clamp(axes.steer or 0, -1, 1)
        s.steer += (stIn - s.steer) * 0.22
        local dr = listContains(pressed, "drift") and s.speed > 12 and math.abs(s.steer) > 0.15 and not s.offroad and s.stun == 0
        if dr and not s.drifting then racerEmit("drift", nil) end
        if dr then
          s.drift = clamp(s.drift + math.abs(s.steer) / 110, 0, 1)
        elseif s.drifting then
          if s.drift >= 0.35 then
            s.boost = math.max(s.boost, roundNum(35 + s.drift * 85))
            racerEmit("boost", nil)
          end
          s.drift = 0
        end
        s.drifting = dr
        local top = s.stun > 0 and 17 or (s.offroad and 18 or (s.boost > 0 and 49 or 37))
        if thr > 0 then
          s.speed += (s.speed < top and (15 * thr) or -20) * dt
        elseif thr < 0 then
          s.speed -= (s.speed > 0 and 34 or 8) * (-thr) * dt
        else
          s.speed *= 0.988
        end
        s.speed = clamp(s.speed, -9, top + 1)
        local turn = (0.65 + math.min(math.abs(s.speed) / 18, 1) * 0.85) * (dr and 1.3 or 1)
        s.yaw = wrapAngle(s.yaw - s.steer * turn * dt * clamp(s.speed / 6, -1, 1))
        s.direction = wrapAngle(s.direction + wrapAngle(s.yaw - s.direction) * (dr and 0.075 or 0.25))
        s.x -= math.sin(s.direction) * s.speed * dt
        s.z -= math.cos(s.direction) * s.speed * dt
        local hvx = -math.sin(s.direction) * s.speed
        local hvz = -math.cos(s.direction) * s.speed
        local ov = checkOverlap(hvx, hvz)
        if ov.touching then
          local factor = s.shield > 0 and 0.3 or 1
          s.x += ov.px; s.z += ov.pz
          setVelFromXZ(hvx + ov.ix * factor, hvz + ov.iz * factor)
          if ov.closing > 2.5 and s.joltWait == 0 then s.jolt += 1; s.joltWait = 20 end
          if ov.closing > 5 and s.bump == 0 then racerEmit("hit", nil); s.bump = 20 end
        end
        local bestD2 = math.huge
        local bestP = frac1(s.progress)
        local bestW = sampleTrack(pts, s.progress, 0)
        local bestLane = 0
        local baseIdx = math.floor(frac1(s.progress) * ptCount)
        for off = -7, 7 do
          local li = (baseIdx + off + ptCount) % ptCount
          local u = li * 3
          local w = ((li + 1) % ptCount) * 3
          local bx = pts[w + 1] - pts[u + 1]
          local bz = pts[w + 3] - pts[u + 3]
          local bl2 = bx * bx + bz * bz
          local segT = clamp(((s.x - pts[u + 1]) * bx + (s.z - pts[u + 3]) * bz) / bl2, 0, 1)
          local nx = pts[u + 1] + bx * segT
          local nz = pts[u + 3] + bz * segT
          local d2 = (s.x - nx) * (s.x - nx) + (s.z - nz) * (s.z - nz)
          if d2 < bestD2 then
            bestD2 = d2
            bestP = (li + segT) / ptCount
            bestLane = ((s.x - nx) * (-bz) + (s.z - nz) * bx) / math.sqrt(bl2)
            bestW = { x = nx, y = pts[u + 2] + (pts[w + 2] - pts[u + 2]) * segT, z = nz, yaw = math.atan2(-bx, -bz) }
          end
        end
        local deltaP = frac1(bestP - frac1(s.progress) + 0.5) - 0.5
        if math.abs(deltaP) * TRACK_LEN < 3 then s.progress += deltaP end
        s.lane = bestLane
        s.offroad = math.abs(bestLane) > TRACK_HALF_WIDTH - 0.8
        s.y = bestW.y
        if math.abs(bestLane) > maxLane then
          local sg = signNum(bestLane)
          local lx = math.cos(bestW.yaw) * sg
          local lz = -math.sin(bestW.yaw) * sg
          local pen = math.abs(bestLane) - maxLane
          s.x -= lx * pen; s.z -= lz * pen; s.lane = sg * maxLane
          local vx = -math.sin(s.direction) * s.speed
          local vz = -math.cos(s.direction) * s.speed
          local vn = vx * lx + vz * lz
          if vn > 0 then
            local tx, tz = vx - lx * vn, vz - lz * vn
            local tv = hypot2(tx, tz)
            local scale = tv > 0 and (math.max(0, tv - vn * 0.35) / tv) or 0
            setVelFromXZ(tx * scale - lx * vn * 0.2, tz * scale - lz * vn * 0.2)
            if vn > 3 and s.joltWait == 0 then s.jolt += 1; s.joltWait = 20 end
            if s.speed > 0 then s.yaw = wrapAngle(s.yaw + wrapAngle(s.direction - s.yaw) * 0.5) end
            if vn > 6 and s.bump == 0 then racerEmit("hit", nil); s.hits += 1; s.bump = 30 end
          end
        end
        if listContains(justPressed, "recover") or bestD2 > 400 then
          local rec = sampleTrack(pts, s.progress, 0)
          s.x = rec.x; s.y = rec.y; s.z = rec.z; s.yaw = rec.yaw; s.direction = rec.yaw
          s.speed = 0; s.drift = 0; s.boost = 0; s.stun = 30
          racerEmit("hit", nil)
        end
      else
        local targetSpd = s.stun > 0 and 15 or (s.boost > 0 and 42 or (29.5 + idx * 0.65 + math.sin(s.time * 0.7 + idx) * 1.3))
        s.speed += clamp(targetSpd - s.speed, -20 * dt, 13 * dt)
        local tyaw = sampleTrack(pts, s.progress, 0).yaw
        local fx, fz = -math.sin(tyaw), -math.cos(tyaw)
        local rx, rz = -fz, fx
        s.dodgeTime = math.max(0, s.dodgeTime - 1)
        if s.dodgeTime == 0 then s.dodge = 0 end
        for g = 0, 5 do
          if g ~= idx then
            local other = worldGet("racer-" .. tostring(g))
            if other ~= nil and not other.props.finished then
              local bx, bz = other.position.x - s.x, other.position.z - s.z
              local along = bx * fx + bz * fz
              local side = bx * rx + bz * rz
              if along > 0 and along < 10 and math.abs(side) < 2.6 then
                s.dodge = side > 0 and -3 or 3
                s.dodgeTime = 50
              end
            end
          end
        end
        local ov = checkOverlap(fx * s.speed + rx * s.slide, fz * s.speed + rz * s.slide)
        s.speed = clamp(s.speed + ov.ix * fx + ov.iz * fz, 0, 50)
        s.slide += ov.ix * rx + ov.iz * rz
        s.progress += (s.speed * dt + ov.px * fx + ov.pz * fz) / TRACK_LEN
        s.shove += s.slide * dt + ov.px * rx + ov.pz * rz + (s.dodge - s.shove) * 0.02
        s.slide *= 0.9
        local prefLane = ((idx % 2 == 0) and -2.5 or 2.5) + math.sin(s.time * 0.6 + idx) * 0.7
        s.lane = clamp(prefLane + s.shove, -maxLane, maxLane)
        if s.lane ~= prefLane + s.shove then s.shove = s.lane - prefLane; s.slide = 0 end
        local pose = sampleTrack(pts, s.progress, s.lane)
        s.x = pose.x; s.y = pose.y; s.z = pose.z; s.yaw = pose.yaw; s.direction = pose.yaw
      end

      local gateMark = s.gate / 4
      if prevProg < gateMark and s.progress >= gateMark then
        s.gate += 1
        if s.gate % 4 == 1 then
          s.lap += 1
          racerEmit("lap", { lap = s.lap })
          if s.lap == 3 then
            s.finished = true; s.finishTime = s.time; s.speed = 0
          end
        end
      end
      for _, pad in ipairs({ 0.3, 0.83 }) do
        local m = math.floor(s.progress) + pad
        if prevProg < m and s.progress >= m and math.abs(s.lane + 2) < 1.8 then
          s.boost = math.max(s.boost, 75)
          racerEmit("boost", nil)
        end
      end
      local crateFracs = { 0.12, 0.43, 0.72 }
      local itemPool = { "boost", "pulse", "shield" }
      for e = 0, 2 do
        local m = math.floor(s.progress) + crateFracs[e + 1]
        local pk = math.floor(s.progress) * 3 + e
        if prevProg < m and s.progress >= m and s.item == "" and s.pickup ~= pk and math.min(math.abs(s.lane + 4), math.abs(s.lane), math.abs(s.lane - 4)) < 1.8 then
          s.item = itemPool[((e + s.lap + idx) % 3) + 1]
          s.pickup = pk
          racerEmit("pickup", { item = s.item })
        end
      end
      local fireItem = s.item ~= "" and (isPlayer and listContains(justPressed, "item") or (not isPlayer and roundNum(s.time * 60) % (240 + idx * 17) == 0))
      if fireItem then
        local used = s.item
        s.item = ""
        racerEmit("item", { item = used })
        if used == "boost" then
          s.boost = 120
          racerEmit("boost", nil)
        elseif used == "shield" then
          s.shield = 240
        elseif used == "pulse" then
          for e = 0, 5 do
            if e ~= idx then
              local other = worldGet("racer-" .. tostring(e))
              if other ~= nil and hypot2(s.x - other.position.x, s.z - other.position.z) < 24 then
                emitCount += 1
                emitEvent(role, "pulse-hit", { entityId = other.id }, nil)
              end
            end
          end
        end
      end
      if isPlayer and s.finished then
        s.phase = "finished"
        local board = { { name = RACER_NAMES[1], progress = s.progress, finished = true, time = s.finishTime } }
        for e = 1, 5 do
          local other = worldGet("racer-" .. tostring(e))
          table.insert(board, {
            name = RACER_NAMES[e + 1],
            progress = other and other.props.progress or 0,
            finished = (other and other.props.finished) and true or false,
            time = (other and other.props.finishTime) or 0,
          })
        end
        table.sort(board, function(a, b)
          if a.finished and b.finished then return a.time < b.time end
          return a.progress > b.progress
        end)
        s.results = ctx.array()
        for rank, entry in ipairs(board) do
          if entry.name == RACER_NAMES[1] then s.finalPosition = rank end
          local suffix = entry.finished and string.format("%.2fs", entry.time) or string.format("+%.1fs", math.max(0, (s.progress - entry.progress) * TRACK_LEN / 32))
          table.insert(s.results, tostring(rank) .. ". " .. entry.name .. "   " .. suffix)
        end
        racerEmit("finish", nil)
        if s.finalPosition == 1 then racerEmit("win", nil) end
        table.insert(commands, { kind = "emitParticles", entityId = config.headings[role] or role, emitter = "confetti", count = 90 })
      end
    end

    if isPlayer and s.phase == "racing" then
      if s.drifting and s.drift >= 0.2 and ctx.tick % 5 == 0 then
        table.insert(commands, { kind = "emitParticles", entityId = config.headings[role] or role, emitter = "sparks", count = 5 })
      end
      if s.boost > 0 and ctx.tick % 4 == 0 then
        table.insert(commands, { kind = "emitParticles", entityId = config.headings[role] or role, emitter = "exhaust", count = 6 })
      end
    end

    local rot = { 0, math.sin(s.yaw / 2), 0, math.cos(s.yaw / 2) }
    if not isPlayer then
      local dyaw = (s.lastYaw == nil or ctx.tick < 2) and 0 or wrapAngle(s.yaw - s.lastYaw)
      s.lastYaw = s.yaw
      s.lean = (s.lean or 0) * 0.85 + (math.abs(dyaw) > 0.2 and 0 or (-0.1 * math.tanh(dyaw * 60 * s.speed * 0.045))) * 0.15
      local sy, cy, sl, cl = math.sin(s.yaw / 2), math.cos(s.yaw / 2), math.sin(s.lean / 2), math.cos(s.lean / 2)
      rot = { sy * sl, sy * cl, cy * sl, cy * cl }
    end
    setPose(role, { x = s.x, y = s.y, z = s.z }, rot)

    if isPlayer then
      local isDrifting = s.drifting and s.phase == "racing"
      if (entity.props.drifting and true or false) ~= isDrifting then setProp(role, "drifting", isDrifting) end
      if (entity.props.jolt or 0) ~= s.jolt then setProp(role, "jolt", s.jolt) end
    end
    if ctx.tick % 6 == idx or emitCount > 0 or pausePressed or startPressed then
      if entity.props.progress ~= s.progress then setProp(role, "progress", s.progress) end
      if entity.props.finished ~= s.finished then setProp(role, "finished", s.finished) end
      if s.finished and entity.props.finishTime ~= s.finishTime then setProp(role, "finishTime", s.finishTime) end
      if isPlayer then
        local posRank = 1
        for e = 1, 5 do
          local other = worldGet("racer-" .. tostring(e))
          if other ~= nil and (other.props.finished or (other.props.progress or 0) > s.progress) then
            posRank += 1
          end
        end
        setProp(role, "race", {
          phase = s.phase,
          countdown = math.ceil(s.countdown / 60),
          lap = math.min(3, s.lap + 1),
          position = s.finished and s.finalPosition or posRank,
          speed = roundNum(math.abs(s.speed) * 3.6),
          time = roundNum(s.time * 100) / 100,
          item = s.item,
          drift = s.drift,
          boost = s.boost / 120,
          shield = s.shield / 240,
          progress = frac1(s.progress),
          results = s.results,
          offroad = s.offroad,
        })
      end
    end
    state.roles[role] = s
  end

  local function runCameraRig(role)
    local s = state.roles[role]
    if type(s) ~= "table" then s = ctx.object() end
    local kart = worldGet("racer-0")
    if kart == nil then state.roles[role] = s; return end
    local race = type(kart.props.race) == "table" and kart.props.race or { phase = "title", speed = 0, boost = 0 }
    local q = kart.rotation
    local yaw = math.atan2(2 * (q[4] * q[2] + q[1] * q[3]), 1 - 2 * (q[2] * q[2] + q[3] * q[3]))
    local back = listContains(pressed, "lookBack")
    local title = race.phase == "title"
    local countdown = race.phase == "countdown"
    local p = kart.position
    local px = s.px ~= nil and s.px or p.x
    local pz = s.pz ~= nil and s.pz or p.z
    local mx, mz = p.x - px, p.z - pz
    local step = hypot2(mx, mz)
    local jump = step > 3
    s.px = p.x; s.pz = p.z
    s.spd = (s.spd or 0) + ((jump and 0 or step * 60) - (s.spd or 0)) * 0.12
    local sp = clamp(s.spd / 37, 0, 1.15)
    local slip = (step > 0.1 and not jump) and wrapAngle(math.atan2(-mx, -mz) - yaw) or 0
    s.slip = (s.slip or 0) + (clamp(slip, -0.7, 0.7) - (s.slip or 0)) * 0.15
    local slide = math.min(1, math.abs(s.slip) / 0.3)
    local instant = (s.eye == nil) or s.back ~= back or s.title ~= title or (race.speed or 0) < 1 or jump
    local aim = title and (yaw - 0.55) or (yaw - s.slip * 0.6)
    if instant or s.vy == nil then
      s.vy = aim
    else
      s.vy += wrapAngle(aim - s.vy) * (0.12 + 0.2 * sp) * (1 - 0.6 * slide)
    end
    local viewYaw = s.vy + ((back and not title) and math.pi or 0)
    s.g = countdown and 1 or (race.phase == "racing" and math.max(0, (s.g or 0) - 0.01) or (s.g or 0))
    local ge = s.g * s.g * (3 - 2 * s.g)
    local bx, bz = math.sin(viewYaw), math.cos(viewYaw)
    local block = s.block or 0
    if ctx.tick % 4 == 0 then
      block = 0
      for i = 1, 5 do
        local r = worldGet("racer-" .. tostring(i))
        if r ~= nil then
          local rx, rz = r.position.x - p.x, r.position.z - p.z
          local along = rx * bx + rz * bz
          local side = rx * bz - rz * bx
          if along > 1 and along < 9 and math.abs(side) < 2.4 then block = 1 end
        end
      end
      s.block = block
    end
    s.occ = (s.occ or 0) + (block - (s.occ or 0)) * (block ~= 0 and 0.1 or 0.04)
    for _, ev in ipairs(events) do
      if ev.kind == "trigger" and ev.entityId == "racer-0" then
        if ev.event == "boost" then s.boostAt = ctx.tick end
        if ev.event == "hit" then s.hitAt = ctx.tick end
      end
    end
    local bt = (ctx.tick - (s.boostAt ~= nil and s.boostAt or -999)) / 14
    local pull = (bt >= 0 and bt < 6) and (bt * math.exp(1 - bt) * 2.2) or 0
    local ht = ctx.tick - (s.hitAt ~= nil and s.hitAt or -999)
    local shake = (ht >= 0 and ht < 36) and math.exp(-ht / 9) or 0
    local dist = title and 10 or (8.4 - 2 * math.min(sp, 1.1) + pull + ge * 3 - s.occ * 1.2)
    local height = title and 4.5 or (3.9 - 1.1 * math.min(sp, 1.1) + ge * 4.5 + s.occ * 2)
    local desired = { x = p.x + bx * dist, y = p.y + height, z = p.z + bz * dist }
    local blend = instant and 1 or (0.16 + 0.14 * sp)
    if type(s.eye) ~= "table" then s.eye = { x = desired.x, y = desired.y, z = desired.z } end
    s.eye.x += (desired.x - s.eye.x) * blend
    s.eye.y += (desired.y - s.eye.y) * (instant and 1 or 0.15)
    s.eye.z += (desired.z - s.eye.z) * blend
    s.back = back; s.title = title
    local ahead = title and 0 or (5 - ge)
    local dx = p.x - bx * ahead - s.eye.x
    local dy = p.y + 1.1 - s.eye.y
    local dz = p.z - bz * ahead - s.eye.z
    local camYaw = math.atan2(-dx, -dz)
    local pitch = math.atan2(dy, hypot2(dx, dz)) + math.sin(ctx.tick * 3.3) * 0.02 * shake
    local roll = math.sin(ctx.tick * 1.9) * 0.05 * shake - s.slip * 0.1 * (title and 0 or 1)
    local rx, rz = math.cos(camYaw), -math.sin(camYaw)
    local jx = math.sin(ctx.tick * 2.1) * 0.22 * shake
    local jy = math.cos(ctx.tick * 2.7) * 0.16 * shake - 0.12 * shake
    local sy, cy = math.sin(camYaw / 2), math.cos(camYaw / 2)
    local sp2, cp = math.sin(pitch / 2), math.cos(pitch / 2)
    local sr, cr = math.sin(roll / 2), math.cos(roll / 2)
    local a = { cy * sp2, sy * cp, -sy * sp2, cy * cp }
    local rotation = {
      a[1] * cr + a[2] * sr,
      a[2] * cr - a[1] * sr,
      a[3] * cr + a[4] * sr,
      a[4] * cr - a[3] * sr,
    }
    setPose(role, { x = s.eye.x + rx * jx, y = s.eye.y + jy, z = s.eye.z + rz * jx }, rotation)
    state.roles[role] = s
  end

  local function runHop0(role)
    local t = state.roles[role]
    if type(t) ~= "table" then t = ctx.object() end
    local k0 = worldGet("kart-0")
    local lift = (k0 and k0.props.lift) or 0
    if lift ~= t.lift then
      t.lift = lift
      local h = -math.asin(math.min(lift / 12, 1)) / 2
      table.insert(commands, { kind = "setVisual", entityId = role, rotation = { math.sin(h), 0, 0, math.cos(h) } })
    end
    state.roles[role] = t
  end

  local function runKart0(role)
    local dt = 1 / 60
    local t = state.roles[role]
    if type(t) ~= "table" then t = ctx.object() end
    local h = worldGet("racer-0")
    if h == nil then state.roles[role] = t; return end
    local rot = h.rotation
    local yaw = math.atan2(2 * (rot[4] * rot[2] + rot[1] * rot[3]), 1 - 2 * (rot[2] * rot[2] + rot[3] * rot[3]))
    local vx, vz = h.position.x, h.position.z
    local props = h.props
    if t.x == nil or hypot2(vx - t.x, vz - t.z) > 2.5 then
      t.fwd = 0; t.acc = 0; t.w = 0; t.roll = 0; t.rollV = 0; t.pitch = 0; t.pitchV = 0
      t.off = 0; t.offV = 0; t.sq = 0; t.sqV = 0; t.hop = 0; t.hopV = 0
      t.drifting = false; t.sign = 1; t.jolt = props.jolt or 0; t.lift = 0
    else
      local s = (-math.sin(yaw) * (vx - t.x) - math.cos(yaw) * (vz - t.z)) / dt
      t.acc += ((s - t.fwd) / dt - t.acc) * 0.12
      t.w += (wrapAngle(yaw - t.yaw) / dt - t.w) * 0.25
      t.fwd = s
    end
    t.x = vx; t.z = vz; t.yaw = yaw
    local dr = props.drifting and true or false
    local u = clamp(t.fwd / 30, 0, 1)
    if dr and math.abs(t.w) > 0.15 then t.sign = signNum(t.w) end
    if dr and not t.drifting then t.hopV = 2.8 end
    t.drifting = dr
    if t.hop > 0 or t.hopV > 0 then
      t.hopV -= 16 * dt
      t.hop += t.hopV * dt
      if t.hop <= 0 then t.hop = 0; t.hopV = 0; t.sqV += 2.2 end
    end
    local jolt = props.jolt or 0
    if jolt ~= t.jolt then t.jolt = jolt; t.sqV += 3 end
    local function spring(name, target, k, damp)
      local vk = name .. "V"
      t[vk] += (k * (target - t[name]) - damp * t[vk]) * dt
      t[name] += t[vk] * dt
    end
    local lean = 0.16 * math.tanh(t.w * t.fwd * 0.0045 / 0.16)
    local z = dr and t.sign or 0
    spring("roll", -lean - 0.03 * z + 0.004 * u * math.sin(ctx.tick * 0.51), 140, 19)
    spring("pitch", clamp(t.acc * 0.0035, -0.09, 0.06) + 0.005 * u * math.sin(ctx.tick * 0.37), 140, 19)
    spring("off", 0.17 * z, 60, 14)
    spring("sq", 0, 500, 12)
    t.sq = clamp(t.sq, -0.15, 0.2)
    local lift = roundNum((0.9 * (math.abs(math.sin(t.roll)) + 1.4 * math.abs(math.sin(t.pitch))) + t.hop) * 0.75 * 1000) / 1000
    local L = math.asin(math.min(lift / 12, 1))
    local q = quatMul(
      quatMul(
        quatMul({ math.sin(L / 2), 0, 0, math.cos(L / 2) }, { 0, math.sin(t.off / 2), 0, math.cos(t.off / 2) }),
        { math.sin(t.pitch / 2), 0, 0, math.cos(t.pitch / 2) }
      ),
      { 0, 0, math.sin(t.roll / 2), math.cos(t.roll / 2) }
    )
    local qlen = hypot4(q[1], q[2], q[3], q[4])
    table.insert(commands, { kind = "setVisual", entityId = role, rotation = { q[1] / qlen, q[2] / qlen, q[3] / qlen, q[4] / qlen } })
    if lift ~= t.lift then t.lift = lift; setProp(role, "lift", lift) end
    state.roles[role] = t
  end

  local function runPresentation(role)
    local s = state.roles[role]
    if type(s) ~= "table" or type(s.values) ~= "table" then
      s = { values = ctx.object(), phase = "", feedback = "", feedbackUntil = 0 }
    end
    local player = worldGet("racer-0")
    local race = player and player.props.race
    if type(race) ~= "table" then state.roles[role] = s; return end
    local uiChanged = 0
    local function uiUpdate(id, field, val)
      local key = id .. ":" .. field
      if s.values[key] ~= val then
        s.values[key] = val
        local cmd = { kind = "ui", id = id }
        cmd[field] = val
        table.insert(commands, cmd)
        uiChanged += 1
      end
    end
    local showRace = race.phase == "racing" or race.phase == "countdown" or race.phase == "paused"
    uiUpdate("title", "visible", race.phase == "title")
    uiUpdate("race-root", "visible", showRace)
    uiUpdate("countdown-panel", "visible", race.phase == "countdown")
    uiUpdate("pause", "visible", race.phase == "paused")
    uiUpdate("results", "visible", race.phase == "finished")
    if race.phase == "countdown" then
      uiUpdate("countdown", "text", race.countdown > 0 and tostring(math.ceil(race.countdown)) or "GO!")
    end
    if s.phase ~= race.phase then
      if race.phase == "racing" and s.phase == "countdown" then
        s.feedback = "GO!"; s.feedbackUntil = ctx.tick + 75
      elseif race.phase == "title" or race.phase == "countdown" then
        s.feedback = ""; s.feedbackUntil = 0
      end
      if race.phase == "finished" then
        local rank = clamp(race.position or 1, 1, 6)
        uiUpdate("results-title", "text", rank == 1 and "COASTLINE CHAMPION" or (rank <= 3 and "PODIUM FINISH" or "RACE COMPLETE"))
        uiUpdate("results-time", "text", "P" .. tostring(rank) .. "  /  6     •     " .. formatTime(race.time or 0) .. "     •     3 LAPS")
        local res = type(race.results) == "table" and race.results or {}
        for i = 0, 5 do uiUpdate("result-" .. tostring(i), "text", res[i + 1] or "") end
      end
      s.phase = race.phase
    end
    local labels = {
      boost = "TURBO BOOST",
      pickup = "ITEM READY",
      item = "ITEM DEPLOYED",
      hit = "HIT! KEEP RACING",
      lap = (race.lap or 1) >= 3 and "FINAL LAP" or ("LAP " .. tostring(race.lap or 1)),
      drift = "DRIFTING",
    }
    for _, ev in ipairs(events) do
      if ev.kind == "trigger" and labels[ev.event] ~= nil then
        s.feedback = labels[ev.event]
        s.feedbackUntil = ctx.tick + (ev.event == "lap" and 120 or 65)
      end
    end
    if ctx.tick % 15 == 3 or uiChanged > 0 then
      if showRace then
        local rank = clamp(race.position or 1, 1, 6)
        local suffixes = { "ST", "ND", "RD", "TH", "TH", "TH" }
        uiUpdate("rank", "text", tostring(rank))
        uiUpdate("rank-suffix", "text", suffixes[rank] or "TH")
        uiUpdate("lap", "text", tostring(math.min(3, race.lap or 1)) .. " / 3")
        uiUpdate("time", "text", formatTime(race.time or 0))
        uiUpdate("speed", "text", tostring(roundNum(race.speed or 0)))
        uiUpdate("speed-bar", "value", math.min(1, (race.speed or 0) / 180))
        uiUpdate("item", "text", (race.item and race.item ~= "") and string.upper(race.item) or "—")
        uiUpdate("item-help", "text", (race.item and race.item ~= "") and "SPACE / E TO USE" or "DRIVE THROUGH A CRATE")
        uiUpdate("drift-bar", "value", roundNum((race.drift or 0) * 20) / 20)
        uiUpdate("boost-bar", "value", roundNum((race.boost or 0) * 20) / 20)
        local chargeLabel = (race.boost or 0) > 0 and "TURBO ACTIVE" or ((race.drift or 0) >= 0.35 and "RELEASE SHIFT FOR TURBO" or ((race.drift or 0) > 0 and "KEEP DRIFTING TO CHARGE" or "HOLD SHIFT + STEER TO DRIFT"))
        uiUpdate("charge-label", "text", chargeLabel)
        uiUpdate("feedback", "text", (ctx.tick < s.feedbackUntil and race.phase == "racing") and s.feedback or "")
        uiUpdate("offroad", "text", race.offroad and "OFF TRACK  •  R TO RECOVER" or ((race.shield or 0) > 0 and "SHIELD ACTIVE" or ""))
      end
    end
    state.roles[role] = s
  end

  for _, role in ipairs(config.roles) do
    local entity = worldGet(role)
    if entity == nil then
      error("Missing Sunrush role " .. tostring(role))
    end
    if role == "racer-0" then
      runRacer(role, entity, true)
    elseif string.sub(role, 1, 6) == "racer-" then
      runRacer(role, entity, false)
    elseif role == "camera-rig" then
      runCameraRig(role)
    elseif role == "hop-0" then
      runHop0(role)
    elseif role == "kart-0" then
      runKart0(role)
    elseif role == "presentation" then
      runPresentation(role)
    else
      error("Unmapped Sunrush role " .. tostring(role))
    end
  end

  for k, v in pairs(pendingProps) do state.props[k] = v end
  for k, v in pairs(pendingRotations) do state.rotations[k] = v end
  state.held = pressed
  return { state = state, commands = commands }
end
`;
}
