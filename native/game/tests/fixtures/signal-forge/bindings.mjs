/** Boundary adapter for the unchanged authored Signal Forge script functions. */
export function executeSignalScript(native, original, config) {
  const state = native.state?.adapter ? native.state : { legacy: null, adapter: { held: [], props: {}, vx: 0, vz: 0, yaw: 0, pitch: 0, won: false } };
  const a = state.adapter, actions = native.input.actions || {};
  const pressed = native.input.pressed || Object.keys(actions).filter(id => actions[id]);
  const justPressed = native.input.justPressed || pressed.filter(id => !a.held.includes(id));
  const xyz = p => ({ x: p[0], y: p[1], z: p[2] });
  const world = { get(id) {
    const value = native.world.get(id);
    return value ? { ...value, grounded: !!value.grounded, props: { ...value.props, ...(id === native.entityId ? a.props : {}) }, position: xyz(value.transform.position), velocity: xyz(value.velocity || [0, 0, 0]) } : null;
  } };
  const events = native.events.map(e => ({ ...e, kind: e.kind === "emit" ? "trigger" : e.kind, event: e.name || e.event }));
  const commands = [];
  if (config.player) {
    if (!a.initialized) {
      if (!world.get("final-beacon")?.gameplay?.collectible) { throw new Error("Initial Signal Forge collectible is missing"); }
      a.initialized = true;
    }
    if (!a.won && !world.get("final-beacon")) { a.won = true; events.push({ kind: "win" }); commands.push({ kind: "emit", name: "win" }); }
    const look = native.input.look || { x: 0, y: 0 };
    a.yaw += look.x * config.camera.sensitivity;
    a.pitch = Math.max(config.camera.minPitch * Math.PI / 180, Math.min(config.camera.maxPitch * Math.PI / 180, a.pitch + look.y * config.camera.sensitivity));
    const axes = native.input.axes || {};
    const move = native.input.move || [axes.moveX || Number(!!actions.right) - Number(!!actions.left), 0, axes.moveZ || Number(!!actions.backward) - Number(!!actions.forward)];
    const length = Math.max(1, Math.hypot(move[0], move[2]));
    const x = (move[0] * Math.cos(a.yaw) + move[2] * Math.sin(a.yaw)) / length;
    const z = (-move[0] * Math.sin(a.yaw) + move[2] * Math.cos(a.yaw)) / length;
    const approach = (from, to) => from + Math.max(-config.acceleration / 60, Math.min(config.acceleration / 60, to - from));
    a.vx = approach(a.vx, x * config.speed); a.vz = approach(a.vz, z * config.speed);
    const jump = justPressed.includes("jump") || !!native.input.jump && !a.jumpHeld;
    a.jumpHeld = !!native.input.jump;
    commands.push({ kind: "move", direction: [a.vx / config.speed, 0, a.vz / config.speed], jump });
    const q = [Math.cos(a.yaw / 2) * Math.sin(a.pitch / 2), Math.sin(a.yaw / 2) * Math.cos(a.pitch / 2), -Math.sin(a.yaw / 2) * Math.sin(a.pitch / 2), Math.cos(a.yaw / 2) * Math.cos(a.pitch / 2)];
    const rotate = (v, r) => {
      const [x, y, z] = v, [qx, qy, qz, qw] = r, tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x);
      return [x + qw * tx + qy * tz - qz * ty, y + qw * ty + qz * tx - qx * tz, z + qw * tz + qx * ty - qy * tx];
    };
    const offset = rotate(config.camera.offset, q), direction = config.camera.lookAtOffset.map((v, i) => v - offset[i]);
    const yaw = Math.atan2(-direction[0], -direction[2]), pitch = Math.asin(direction[1] / Math.hypot(...direction));
    const rotation = [Math.cos(yaw / 2) * Math.sin(pitch / 2), Math.sin(yaw / 2) * Math.cos(pitch / 2), -Math.sin(yaw / 2) * Math.sin(pitch / 2), Math.cos(yaw / 2) * Math.cos(pitch / 2)];
    const inverse = [-q[0], -q[1], -q[2], q[3]], r = rotation;
    const relative = [inverse[3] * r[0] + inverse[0] * r[3] + inverse[1] * r[2] - inverse[2] * r[1], inverse[3] * r[1] - inverse[0] * r[2] + inverse[1] * r[3] + inverse[2] * r[0], inverse[3] * r[2] + inverse[0] * r[1] - inverse[1] * r[0] + inverse[2] * r[3], inverse[3] * r[3] - inverse[0] * r[0] - inverse[1] * r[1] - inverse[2] * r[2]];
    commands.push({ kind: "setVisual", entityId: "native-camera-pivot", rotation: q }, { kind: "setVisual", entityId: "camera", rotation: relative });
  }
  const input = { tick: native.tick, entityId: native.entityId, state: state.legacy, entity: world.get(native.entityId), events, pressed, justPressed, world };
  const result = original(input, world);
  for (const c of result.commands || []) {
    if (c.kind === "teleport" || c.kind === "setKinematicPose") {
      commands.push({ kind: "setPosition", position: [c.position.x, c.position.y, c.position.z] });
      if (c.kind === "teleport") { commands.push({ kind: "setVelocity", velocity: [0, 0, 0] }); a.vx = 0; a.vz = 0; }
    } else if (c.kind === "setVelocity") { commands.push({ kind: "setVelocity", velocity: [c.velocity.x, c.velocity.y, c.velocity.z] }); }
    else if (c.kind === "addForce") { commands.push({ kind: "applyImpulse", impulse: [c.force.x / 60, c.force.y / 60, c.force.z / 60] }); }
    else if (c.kind === "addTorque") { /* Native angular impulses are unavailable; recorded as a port limitation. */ }
    else if (c.kind === "setProp") { a.props[c.key] = c.value; }
    else if (c.kind === "emit") { commands.push({ kind: "emit", name: c.event }); }
    else if (c.kind === "ui") { commands.push(c); }
    else if (c.kind === "hud") { if (c.text.trim()) { throw new Error("Unexpected visible legacy HUD"); } }
    else if (c.kind === "setVisual") { if (c.rotation) { commands.push({ kind: "setVisual", rotation: c.rotation }); } }
    else if (c.kind === "emitParticles") { commands.push(c); }
    else { throw new Error(`Unmapped Signal Forge command: ${c.kind}`); }
  }
  a.held = pressed;
  return { state: { legacy: result.state ?? null, adapter: a }, commands };
}

export function signalAudio(native, config) {
  const commands = [];
  if (native.tick === 0) { commands.push({ kind: "audio", assetId: config.music.assetId, music: true, loop: true, bus: "music", volume: config.music.volume * .85 * .7 }); }
  for (const event of native.events) {
    if (event.kind !== "emit") { continue; }
    for (const source of config.sources) {
      if (source.onEvent === event.name) { commands.push({ kind: "audio", assetId: source.assetId, volume: source.volume * .85 * .8, ...(source.spatial ? { position: source.position } : {}) }); }
    }
  }
  return { commands };
}

/** Three contiguous native ID groups preserve the previous per-entity call order. */
export function signalController(native, originals, roles, config, execute, audio) {
  const state = native.state?.group ? native.state : { group: true, roles: {} };
  const commands = [], cache = Object.create(null);
  const world = { get(id) { if (!(id in cache)) { cache[id] = native.world.get(id); } return cache[id]; } };
  const append = (owner, values) => {
    for (const command of values) {
      const targeted = ["move", "setPosition", "setVelocity", "applyImpulse", "setVisual", "emitParticles", "audio"].includes(command.kind);
      commands.push(targeted && command.entityId === undefined ? { ...command, entityId: owner } : command);
    }
  };
  for (const role of roles) {
    if (role === "audio") { append("courier", audio(native, config.audio).commands); continue; }
    if (!world.get(role)) { continue; }
    const result = execute({ ...native, world, entityId: role, state: state.roles[role] }, originals[role], { ...config, player: role === "courier" });
    state.roles[role] = result.state; append(role, result.commands);
  }
  if (commands.length > 16) { throw new Error(`Signal Forge controller command bound exceeded: ${commands.length}`); }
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

/** Builds a clean native Luau controller script for one Signal Forge role group. */
export function createSignalForgeLuauController(roles, config) {
  return `-- Signal Forge native Luau group controller (${roles.join(", ")})
local roles = ${toLuauLiteral(roles)}
local config = ${toLuauLiteral(config)}

local function listContains(list, needle)
  for _, item in ipairs(list) do
    if item == needle then
      return true
    end
  end
  return false
end

local function hypot2(a, b)
  return math.sqrt(a * a + b * b)
end

local function hypot3(a, b, c)
  return math.sqrt(a * a + b * b + c * c)
end

local function rotateVec(v, r)
  local x, y, z = v[1], v[2], v[3]
  local qx, qy, qz, qw = r[1], r[2], r[3], r[4]
  local tx = 2 * (qy * z - qz * y)
  local ty = 2 * (qz * x - qx * z)
  local tz = 2 * (qx * y - qy * x)
  return {
    x + qw * tx + qy * tz - qz * ty,
    y + qw * ty + qz * tx - qx * tz,
    z + qw * tz + qx * ty - qy * tx,
  }
end

local function hasTrigger(events, name)
  for _, ev in ipairs(events) do
    local k = ev.kind == "emit" and "trigger" or ev.kind
    local n = ev.name or ev.event
    if k == "trigger" and n == name then
      return true
    end
  end
  return false
end

return function(ctx)
  local state = ctx.state
  if type(state) ~= "table" or not state.group then
    state = { group = true, roles = ctx.object() }
  end
  local commands = ctx.array()
  local cache = {}

  local function worldGet(id)
    local cached = cache[id]
    if cached ~= nil then
      return cached ~= false and cached or nil
    end
    local found = ctx.world.get(id)
    cache[id] = found ~= nil and found or false
    return found
  end

  local actions = (ctx.input and ctx.input.actions) or {}
  local function readButtons(held)
    local pressed = ctx.array()
    if ctx.input and ctx.input.pressed then
      for _, k in ipairs(ctx.input.pressed) do
        table.insert(pressed, k)
      end
    else
      for _, k in ipairs(ctx.sortedKeys(actions)) do
        if actions[k] then
          table.insert(pressed, k)
        end
      end
    end
    local justPressed = ctx.array()
    if ctx.input and ctx.input.justPressed then
      for _, k in ipairs(ctx.input.justPressed) do
        table.insert(justPressed, k)
      end
    else
      for _, k in ipairs(pressed) do
        if not listContains(held, k) then
          table.insert(justPressed, k)
        end
      end
    end
    return pressed, justPressed
  end

  for _, role in ipairs(roles) do
    if role == "audio" then
      if ctx.tick == 0 and config.audio and config.audio.music then
        table.insert(commands, {
          kind = "audio",
          entityId = "courier",
          assetId = config.audio.music.assetId,
          music = true,
          loop = true,
          bus = "music",
          volume = config.audio.music.volume * 0.85 * 0.7,
        })
      end
      if config.audio and config.audio.sources then
        for _, ev in ipairs(ctx.events) do
          if ev.kind == "emit" then
            for _, src in ipairs(config.audio.sources) do
              if src.onEvent == ev.name then
                local cmd = {
                  kind = "audio",
                  entityId = "courier",
                  assetId = src.assetId,
                  volume = src.volume * 0.85 * 0.8,
                }
                if src.spatial and src.position then
                  cmd.position = { src.position[1], src.position[2], src.position[3] }
                end
                table.insert(commands, cmd)
              end
            end
          end
        end
      end
    else
      local raw = worldGet(role)
      if raw ~= nil then
        local rs = state.roles[role]
        if type(rs) ~= "table" or type(rs.adapter) ~= "table" then
          rs = {
            legacy = ctx.null,
            adapter = {
              held = ctx.array(),
              props = ctx.object(),
              vx = 0,
              vz = 0,
              yaw = 0,
              pitch = 0,
              won = false,
              initialized = false,
              jumpHeld = false,
            },
          }
        end
        local a = rs.adapter
        local pressed, justPressed = readButtons(a.held)
        local pos = (raw.transform and raw.transform.position) or { 0, 0, 0 }
        local winNow = false

        if role == "courier" then
          if not a.initialized then
            local fb = worldGet("final-beacon")
            if not (fb and fb.gameplay and fb.gameplay.collectible) then
              error("Initial Signal Forge collectible is missing")
            end
            a.initialized = true
          end
          if not a.won and worldGet("final-beacon") == nil then
            a.won = true
            winNow = true
            table.insert(commands, { kind = "emit", name = "win" })
          end
          local look = (ctx.input and ctx.input.look) or {}
          a.yaw += (look.x or 0) * config.camera.sensitivity
          local minP = config.camera.minPitch * math.pi / 180
          local maxP = config.camera.maxPitch * math.pi / 180
          a.pitch = math.max(minP, math.min(maxP, a.pitch + (look.y or 0) * config.camera.sensitivity))
          local axes = (ctx.input and ctx.input.axes) or {}
          local mv = ctx.input and ctx.input.move
          local mx, mz
          if type(mv) == "table" then
            mx = mv[1] or 0
            mz = mv[3] or 0
          else
            mx = axes.moveX or ((actions.right and 1 or 0) - (actions.left and 1 or 0))
            mz = axes.moveZ or ((actions.backward and 1 or 0) - (actions.forward and 1 or 0))
          end
          local len = math.max(1, hypot2(mx, mz))
          local dx = (mx * math.cos(a.yaw) + mz * math.sin(a.yaw)) / len
          local dz = (-mx * math.sin(a.yaw) + mz * math.cos(a.yaw)) / len
          local acc = config.acceleration / 60
          a.vx += math.max(-acc, math.min(acc, dx * config.speed - a.vx))
          a.vz += math.max(-acc, math.min(acc, dz * config.speed - a.vz))
          local inputJump = (ctx.input and ctx.input.jump) and true or false
          local jump = listContains(justPressed, "jump") or (inputJump and not a.jumpHeld)
          a.jumpHeld = inputJump
          table.insert(commands, {
            kind = "move",
            entityId = role,
            direction = { a.vx / config.speed, 0, a.vz / config.speed },
            jump = jump,
          })

          local q = {
            math.cos(a.yaw / 2) * math.sin(a.pitch / 2),
            math.sin(a.yaw / 2) * math.cos(a.pitch / 2),
            -math.sin(a.yaw / 2) * math.sin(a.pitch / 2),
            math.cos(a.yaw / 2) * math.cos(a.pitch / 2),
          }
          local offset = rotateVec(config.camera.offset, q)
          local dir = {
            config.camera.lookAtOffset[1] - offset[1],
            config.camera.lookAtOffset[2] - offset[2],
            config.camera.lookAtOffset[3] - offset[3],
          }
          local cyaw = math.atan2(-dir[1], -dir[3])
          local cpitch = math.asin(dir[2] / hypot3(dir[1], dir[2], dir[3]))
          local r = {
            math.cos(cyaw / 2) * math.sin(cpitch / 2),
            math.sin(cyaw / 2) * math.cos(cpitch / 2),
            -math.sin(cyaw / 2) * math.sin(cpitch / 2),
            math.cos(cyaw / 2) * math.cos(cpitch / 2),
          }
          local inv = { -q[1], -q[2], -q[3], q[4] }
          local rel = {
            inv[4] * r[1] + inv[1] * r[4] + inv[2] * r[3] - inv[3] * r[2],
            inv[4] * r[2] - inv[1] * r[3] + inv[2] * r[4] + inv[3] * r[1],
            inv[4] * r[3] + inv[1] * r[2] - inv[2] * r[1] + inv[3] * r[4],
            inv[4] * r[4] - inv[1] * r[1] - inv[2] * r[2] - inv[3] * r[3],
          }
          table.insert(commands, { kind = "setVisual", entityId = "native-camera-pivot", rotation = q })
          table.insert(commands, { kind = "setVisual", entityId = "camera", rotation = rel })

          local s = rs.legacy
          if type(s) ~= "table" then
            s = { cp = 0, stage = 0, pulse = -60, won = false, grounded = false }
          end
          if hasTrigger(ctx.events, "relay-online") then
            s.cp = 1; s.stage = 1; a.props.checkpoint = true
            table.insert(commands, { kind = "ui", id = "objective", text = "02 / CROSS THE SHUTTLE     Follow the mint route into the foundry" })
            table.insert(commands, { kind = "ui", id = "progress", value = 1 })
          end
          if pos[3] < -17.5 and s.cp == 1 then
            s.cp = 2
            table.insert(commands, { kind = "emit", name = "checkpoint-forge" })
            table.insert(commands, { kind = "ui", id = "objective", text = "03 / COOL THE FOUNDRY     Hold E beside the right-hand terminal" })
          end
          if hasTrigger(ctx.events, "coolant-online") then
            s.stage = 2
            table.insert(commands, { kind = "ui", id = "objective", text = "03 / CROSS THE FURNACE     The coolant bridge is rising" })
            table.insert(commands, { kind = "ui", id = "progress", value = 2 })
          end
          if pos[3] < -39 and s.cp == 2 then
            s.cp = 3
            table.insert(commands, { kind = "emit", name = "checkpoint-reactor" })
            table.insert(commands, { kind = "ui", id = "objective", text = "04 / PRIME THE REACTOR     Hold E beside the left-hand terminal" })
          end
          if hasTrigger(ctx.events, "reactor-online") then
            s.stage = 3
            table.insert(commands, { kind = "ui", id = "objective", text = "04 / RESTORE THE SIGNAL     Enter the reactor beacon" })
            table.insert(commands, { kind = "ui", id = "progress", value = 3 })
          end
          local hasWin = winNow
          for _, ev in ipairs(ctx.events) do
            if ev.kind == "win" then hasWin = true; break end
          end
          if hasWin then
            s.won = true
            table.insert(commands, { kind = "ui", id = "objective", text = "SIGNAL RESTORED     Every sector is online" })
            table.insert(commands, { kind = "ui", id = "progress", value = 4 })
            table.insert(commands, { kind = "ui", id = "victory", visible = true })
          end
          if pos[2] < -7 or listContains(justPressed, "respawn") then
            local rz = s.cp == 3 and -39.5 or (s.cp == 2 and -19 or (s.cp == 1 and -8.7 or 4))
            table.insert(commands, { kind = "setPosition", entityId = role, position = { 0, 0.9, rz } })
            table.insert(commands, { kind = "setVelocity", entityId = role, velocity = { 0, 0, 0 } })
            a.vx = 0; a.vz = 0
            table.insert(commands, { kind = "emit", name = "recovered" })
          end
          if listContains(pressed, "pulse") and (ctx.tick - s.pulse > 18) and not s.won then
            s.pulse = ctx.tick
            table.insert(commands, { kind = "emit", name = "pulse-fired" })
          end
          local grounded = raw.grounded and true or false
          if grounded and listContains(justPressed, "jump") then
            table.insert(commands, { kind = "emit", name = "jump" })
          end
          if (not s.grounded) and grounded and ctx.tick > 2 then
            table.insert(commands, { kind = "emit", name = "land" })
          end
          s.grounded = grounded
          if ctx.tick % 30 == 0 and not s.won then
            local hint = "Approach the amber core, then hold E to push it"
            if s.cp == 1 then
              hint = "Wait at the mint dock lights, then ride the shuttle"
            elseif s.cp == 2 then
              hint = s.stage < 2 and "Right-hand coolant terminal · approach and hold E" or "Coolant active · cross the raised bridge"
            elseif s.cp == 3 then
              hint = s.stage < 3 and "Left-hand reactor terminal · approach and hold E" or "Final gate open · reach the descending reactor core"
            end
            table.insert(commands, { kind = "ui", id = "hint", text = hint })
          end
          rs.legacy = s
        elseif role == "charge-orb" then
          local s = rs.legacy
          if type(s) ~= "table" then s = { latched = false } end
          local p = worldGet("courier")
          if not s.latched and pos[3] < -5.85 and math.abs(pos[1]) < 0.75 then
            s.latched = true
            a.props.charged = true
            table.insert(commands, { kind = "emit", name = "relay-online" })
            table.insert(commands, { kind = "emitParticles", entityId = role, emitter = "sparks", count = 60 })
          end
          if s.latched then
            table.insert(commands, { kind = "setVelocity", entityId = role, velocity = { 0, 0, 0 } })
            table.insert(commands, { kind = "applyImpulse", entityId = role, impulse = { 0, 14.715 / 60, 0 } })
          elseif p ~= nil and listContains(pressed, "pulse") then
            local pp = p.transform.position
            local dx = pos[1] - pp[1]
            local dz = pos[3] - pp[3]
            local d = math.sqrt(dx * dx + dz * dz)
            if d < 5 and d > 0.1 then
              table.insert(commands, { kind = "applyImpulse", entityId = role, impulse = { (dx / d * 15) / 60, 0, (dz / d * 15) / 60 } })
            end
          end
          if not s.latched and (pos[2] < -5 or listContains(justPressed, "respawn")) then
            table.insert(commands, { kind = "setPosition", entityId = role, position = { 0, 0.46, -1.8 } })
            table.insert(commands, { kind = "setVelocity", entityId = role, velocity = { 0, 0, 0 } })
          end
          rs.legacy = s
        elseif role == "relay-gate" then
          local s = rs.legacy
          if type(s) ~= "table" then s = { open = false, height = 1.5 } end
          if hasTrigger(ctx.events, "relay-online") then s.open = true end
          if s.open then
            s.height = math.min(5, s.height + 0.045)
            table.insert(commands, { kind = "setPosition", entityId = role, position = { 0, s.height, -7.7 } })
          end
          rs.legacy = s
        elseif role == "shuttle" then
          table.insert(commands, { kind = "setPosition", entityId = role, position = { 0, -0.05, -12 + math.cos((ctx.tick + 1) / 110) * 1.3 } })
          rs.legacy = ctx.null
        elseif role == "beacon" then
          local s = rs.legacy
          if type(s) ~= "table" then s = { open = false, y = 7 } end
          if hasTrigger(ctx.events, "relay-online") then s.open = true end
          if s.open then
            s.y = math.max(1, s.y - 0.035)
            table.insert(commands, { kind = "setPosition", entityId = role, position = { 0, s.y, -19 } })
          end
          rs.legacy = s
        elseif role == "flywheel-0" or role == "flywheel-1" then
          rs.legacy = ctx.null
        elseif role == "courier-leg-left" or role == "courier-leg-right" then
          local p = worldGet("courier")
          local vel = (p and p.velocity) or { 0, 0, 0 }
          local speed = math.sqrt(vel[1] * vel[1] + vel[3] * vel[3])
          local sign = role == "courier-leg-left" and -1 or 1
          local ang = math.sin(ctx.tick * 0.24) * math.min(0.3, speed * 0.07) * sign
          table.insert(commands, { kind = "setVisual", entityId = role, rotation = { math.sin(ang / 2), 0, 0, math.cos(ang / 2) } })
          rs.legacy = ctx.null
        elseif role == "repulsor-field" then
          local s = rs.legacy
          if type(s) ~= "table" then s = { age = 99 } end
          if listContains(pressed, "pulse") and s.age >= 19 then s.age = 0 end
          s.age += 1
          rs.legacy = s
        elseif role == "coolant-bridge" then
          local s = rs.legacy
          if type(s) ~= "table" then s = { on = false, y = -3 } end
          if hasTrigger(ctx.events, "coolant-online") then s.on = true end
          if s.on then
            s.y = math.min(-0.05, s.y + 0.065)
            table.insert(commands, { kind = "setPosition", entityId = role, position = { 0, s.y, -35 } })
          end
          rs.legacy = s
        elseif role == "coolant-console" then
          local s = rs.legacy
          if type(s) ~= "table" then s = { on = false } end
          local p = worldGet("courier")
          if not s.on and p ~= nil and listContains(pressed, "pulse") then
            local pp = p.transform.position
            if hypot2(pp[1] - 3, pp[3] - (-28)) < 2.25 then
              s.on = true
              a.props.online = true
              table.insert(commands, { kind = "emit", name = "coolant-online" })
            end
          end
          rs.legacy = s
        elseif role == "reactor-console" then
          local s = rs.legacy
          if type(s) ~= "table" then s = { on = false } end
          local p = worldGet("courier")
          if not s.on and p ~= nil and listContains(pressed, "pulse") then
            local pp = p.transform.position
            if hypot2(pp[1] - (-3), pp[3] - (-45)) < 2.25 then
              s.on = true
              a.props.online = true
              table.insert(commands, { kind = "emit", name = "reactor-online" })
            end
          end
          rs.legacy = s
        elseif role == "reactor-gate" then
          local s = rs.legacy
          if type(s) ~= "table" then s = { on = false, y = 1.5 } end
          if hasTrigger(ctx.events, "reactor-online") then s.on = true end
          if s.on then
            s.y = math.min(5, s.y + 0.05)
            table.insert(commands, { kind = "setPosition", entityId = role, position = { 0, s.y, -50 } })
          end
          rs.legacy = s
        elseif role == "final-beacon" then
          local s = rs.legacy
          if type(s) ~= "table" then s = { on = false, y = 7 } end
          if hasTrigger(ctx.events, "reactor-online") then s.on = true end
          if s.on then
            s.y = math.max(1, s.y - 0.04)
            table.insert(commands, { kind = "setPosition", entityId = role, position = { 0, s.y, -59 } })
          end
          rs.legacy = s
        else
          error("Unmapped Signal Forge role: " .. tostring(role))
        end

        a.held = pressed
        state.roles[role] = rs
      end
    end
  end

  if #commands > 16 then
    error("Signal Forge controller command bound exceeded: " .. tostring(#commands))
  end
  return { state = state, commands = commands }
end
`;
}
