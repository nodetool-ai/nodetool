/** Runs the original source function using admitted native values and commands. */
export function executeRelayScript(native, original, role, config) {
  const state = native.state?.adapter ? native.state : { legacy: null, adapter: { held: [], collected: [], won: false, yaw: 0, vx: 0, vz: 0, hud: {} } };
  const adapter = state.adapter;
  const actions = native.input.actions || {};
  const pressed = native.input.pressed || Object.keys(actions).filter(key => actions[key]);
  const justPressed = native.input.justPressed || pressed.filter(key => !adapter.held.includes(key));
  const value = native.world.get(native.entityId);
  const entity = { ...value, position: { x: value.transform.position[0], y: value.transform.position[1], z: value.transform.position[2] } };
  const events = native.events.map(event => ({ ...event, kind: event.kind === "emit" ? "trigger" : event.kind, event: event.name }));
  const commands = [];
  if (role === "player") {
    for (const id of native.collectedCells || []) {
      if (config.cells.includes(id) && !adapter.collected.includes(id)) { adapter.collected.push(id); }
    }
    if (!adapter.won && adapter.collected.length >= config.count) {
      adapter.won = true;
      events.push({ kind: "win" });
      commands.push({ kind: "emit", name: "win", data: { collected: adapter.collected.length } });
    }
    const look = native.input.look || { x: 0, y: 0 };
    adapter.yaw += look.x * config.sensitivity;
    const axes = native.input.axes || {};
    const move = native.input.move || [axes.moveX || (actions.right ? 1 : 0) - (actions.left ? 1 : 0), 0, axes.moveZ || (actions.backward ? 1 : 0) - (actions.forward ? 1 : 0)];
    const length = Math.max(1, Math.hypot(move[0], move[2]));
    const x = (move[0] * Math.cos(adapter.yaw) + move[2] * Math.sin(adapter.yaw)) / length;
    const z = (-move[0] * Math.sin(adapter.yaw) + move[2] * Math.cos(adapter.yaw)) / length;
    const approach = (from, to) => from + Math.max(-config.acceleration / 60, Math.min(config.acceleration / 60, to - from));
    adapter.vx = approach(adapter.vx, x * config.speed);
    adapter.vz = approach(adapter.vz, z * config.speed);
    const jump = Boolean((native.input.jump && !adapter.jumpHeld) || justPressed.includes("jump"));
    adapter.jumpHeld = Boolean(native.input.jump);
    commands.push({ kind: "move", direction: [adapter.vx / config.speed, 0, adapter.vz / config.speed], jump });
  }
  const legacyWorld = { get(id) {
    const found = native.world.get(config.idMap[id] || id);
    return found ? { ...found, position: { x: found.transform.position[0], y: found.transform.position[1], z: found.transform.position[2] } } : null;
  } };
  const result = original({ tick: native.tick, entityId: native.entityId, state: state.legacy, entity, world: legacyWorld, events, pressed, justPressed }, legacyWorld);
  for (const command of result.commands || []) {
    if (command.kind === "teleport" || command.kind === "setKinematicPose") {
      commands.push({ kind: "setPosition", position: [command.position.x, command.position.y, command.position.z] });
      if (command.kind === "teleport") { commands.push({ kind: "setVelocity", velocity: [0, 0, 0] }); adapter.vx = 0; adapter.vz = 0; }
    } else if (command.kind === "hud") {
      if (adapter.hud[command.id] !== command.text) { commands.push({ kind: "ui", id: command.id, text: command.text }); adapter.hud[command.id] = command.text; }
    } else { throw new Error(`Unmapped Relay Yard command: ${command.kind}`); }
  }
  adapter.held = pressed;
  return { state: { legacy: result.state ?? null, adapter }, commands };
}

export function relayTrigger(input, eventName, player) {
  const entered = input.events.some(event => event.sensor && event.phase === "enter" && ((event.a === input.entityId && event.b === player) || (event.b === input.entityId && event.a === player)));
  return { commands: entered ? [{ kind: "emit", name: eventName }] : [] };
}

/** Follow/orbit is an authored camera transform, not a legacy camera runtime. */
export function relayCamera(input, config) {
  const state = input.state?.ready ? input.state : { ready: true, yaw: config.yaw * Math.PI / 180, pitch: config.pitch * Math.PI / 180 };
  const look = input.input.look || { x: 0, y: 0 };
  state.yaw += look.x * config.sensitivity;
  state.pitch = Math.max(config.minPitch * Math.PI / 180, Math.min(config.maxPitch * Math.PI / 180, state.pitch + look.y * config.sensitivity));
  const sy = Math.sin(state.yaw / 2), cy = Math.cos(state.yaw / 2), sp = Math.sin(state.pitch / 2), cp = Math.cos(state.pitch / 2);
  const q = [cy * sp, sy * cp, -sy * sp, cy * cp], [x, y, z] = config.offset;
  const tx = 2 * (q[1] * z - q[2] * y), ty = 2 * (q[2] * x - q[0] * z), tz = 2 * (q[0] * y - q[1] * x);
  const offset = [x + q[3] * tx + q[1] * tz - q[2] * ty, y + q[3] * ty + q[2] * tx - q[0] * tz, z + q[3] * tz + q[0] * ty - q[1] * tx];
  // Parenting to the character lets the committed physics pose move the camera
  // after scripts run, avoiding a one-tick follow delay.
  const direction = config.lookAtOffset.map((value, index) => value - offset[index]);
  const yaw = Math.atan2(-direction[0], -direction[2]), pitch = Math.asin(direction[1] / Math.hypot(...direction));
  const a = Math.sin(yaw / 2), b = Math.cos(yaw / 2), c = Math.sin(pitch / 2), d = Math.cos(pitch / 2);
  const desired = [b * c, a * d, -a * c, b * d], inverse = [-q[0], -q[1], -q[2], q[3]];
  const relative = [inverse[3] * desired[0] + inverse[0] * desired[3] + inverse[1] * desired[2] - inverse[2] * desired[1],
    inverse[3] * desired[1] - inverse[0] * desired[2] + inverse[1] * desired[3] + inverse[2] * desired[0],
    inverse[3] * desired[2] + inverse[0] * desired[1] - inverse[1] * desired[0] + inverse[2] * desired[3],
    inverse[3] * desired[3] - inverse[0] * desired[0] - inverse[1] * desired[1] - inverse[2] * desired[2]];
  return { state, commands: [{ kind: "setVisual", entityId: config.pivot, rotation: q }, { kind: "setVisual", rotation: relative }] };
}

/** One native guest call preserves independent source roles and command owners. */
export function relayController(native, originals, bind, camera, trigger, config) {
  const state = native.state?.controller ? native.state : { controller: true, roles: {}, camera: null, initialized: false };
  const cache = Object.create(null);
  const world = { get(id) { if (!(id in cache)) { cache[id] = native.world.get(id); } return cache[id]; } };
  if (!state.initialized) {
    for (const id of config.cells) { if (!world.get(id)?.gameplay?.collectible) { throw new Error(`Initial Relay cell missing: ${id}`); } }
    state.initialized = true;
  }
  // Only the course's native collectible gameplay can remove these cells.
  // Actor-only sensor masks are verified separately with real crate overlaps.
  const collectedCells = config.cells.filter(id => !world.get(id));
  const commands = [];
  const append = (owner, values) => {
    for (const command of values) {
      const targeted = ["move", "setPosition", "setVelocity", "setVisual"].includes(command.kind);
      commands.push(targeted && command.entityId === undefined ? { ...command, entityId: owner } : command);
    }
  };
  const pose = camera({ ...native, state: state.camera }, config.camera);
  state.camera = pose.state; append(config.cameraId, pose.commands);
  // Newly emitted trigger commands are intentionally not delivered to source
  // roles until the next native tick, matching normal engine event delivery.
  for (const entry of config.triggers) {
    append(entry.entityId, trigger({ ...native, entityId: entry.entityId }, entry.event, config.playerId).commands);
  }
  for (const role of config.roles) {
    const result = bind({ ...native, world, entityId: role.entityId, state: state.roles[role.id], collectedCells }, originals[role.id], role.id, config);
    state.roles[role.id] = result.state; append(role.entityId, result.commands);
  }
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

/** Builds the native Luau controller preserving all Relay Yard roles and targets. */
export function createRelayLuauScript(config) {
  return `-- Relay Yard native Luau controller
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

local function runCamera(ctx, camState)
  local st = camState
  if type(st) ~= "table" or not st.ready then
    st = {
      ready = true,
      yaw = config.camera.yaw * math.pi / 180,
      pitch = config.camera.pitch * math.pi / 180,
    }
  end
  local look = ctx.input and ctx.input.look
  local lx = (type(look) == "table" and look.x) or 0
  local ly = (type(look) == "table" and look.y) or 0
  st.yaw += lx * config.camera.sensitivity
  local minP = config.camera.minPitch * math.pi / 180
  local maxP = config.camera.maxPitch * math.pi / 180
  st.pitch = math.max(minP, math.min(maxP, st.pitch + ly * config.camera.sensitivity))
  local sy = math.sin(st.yaw / 2)
  local cy = math.cos(st.yaw / 2)
  local sp = math.sin(st.pitch / 2)
  local cp = math.cos(st.pitch / 2)
  local q = { cy * sp, sy * cp, -sy * sp, cy * cp }
  local x, y, z = config.camera.offset[1], config.camera.offset[2], config.camera.offset[3]
  local tx = 2 * (q[2] * z - q[3] * y)
  local ty = 2 * (q[3] * x - q[1] * z)
  local tz = 2 * (q[1] * y - q[2] * x)
  local off = {
    x + q[4] * tx + q[2] * tz - q[3] * ty,
    y + q[4] * ty + q[3] * tx - q[1] * tz,
    z + q[4] * tz + q[1] * ty - q[2] * tx,
  }
  local dx = config.camera.lookAtOffset[1] - off[1]
  local dy = config.camera.lookAtOffset[2] - off[2]
  local dz = config.camera.lookAtOffset[3] - off[3]
  local yaw = math.atan2(-dx, -dz)
  local pitch = math.asin(dy / hypot3(dx, dy, dz))
  local a, b, c, d = math.sin(yaw / 2), math.cos(yaw / 2), math.sin(pitch / 2), math.cos(pitch / 2)
  local desired = { b * c, a * d, -a * c, b * d }
  local inv = { -q[1], -q[2], -q[3], q[4] }
  local rel = {
    inv[4] * desired[1] + inv[1] * desired[4] + inv[2] * desired[3] - inv[3] * desired[2],
    inv[4] * desired[2] - inv[1] * desired[3] + inv[2] * desired[4] + inv[3] * desired[1],
    inv[4] * desired[3] + inv[1] * desired[2] - inv[2] * desired[1] + inv[3] * desired[4],
    inv[4] * desired[4] - inv[1] * desired[1] - inv[2] * desired[2] - inv[3] * desired[3],
  }
  return st, {
    { kind = "setVisual", entityId = config.camera.pivot, rotation = q },
    { kind = "setVisual", entityId = config.cameraId, rotation = rel },
  }
end

local pendingContacts = {}

local function recordContact(ctx)
  if type(ctx.contact) == "table" then
    table.insert(pendingContacts, ctx.contact)
  end
end

local function stepController(ctx)
  local state = ctx.state
  if type(state) ~= "table" or not state.controller then
    state = {
      controller = true,
      roles = ctx.object(),
      camera = ctx.null,
      initialized = false,
    }
  end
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
  if not state.initialized then
    for _, id in ipairs(config.cells) do
      local cell = worldGet(id)
      if not (cell and cell.gameplay and cell.gameplay.collectible) then
        error("Initial Relay cell missing: " .. tostring(id))
      end
    end
    state.initialized = true
  end

  local collectedCells = {}
  for _, id in ipairs(config.cells) do
    if worldGet(id) == nil then
      table.insert(collectedCells, id)
    end
  end

  local commands = ctx.array()
  local camState, camCmds = runCamera(ctx, state.camera)
  state.camera = camState
  for _, cmd in ipairs(camCmds) do
    table.insert(commands, cmd)
  end

  -- Trigger sensors
  for _, entry in ipairs(config.triggers) do
    local entered = false
    for _, ev in ipairs(ctx.events) do
      if ev.sensor and ev.phase == "enter" and ((ev.a == entry.entityId and ev.b == config.playerId) or (ev.b == entry.entityId and ev.a == config.playerId)) then
        entered = true
        break
      end
    end
    if not entered then
      for _, c in ipairs(pendingContacts) do
        if c.sensor and c.phase == "enter" and ((c.a == entry.entityId and c.b == config.playerId) or (c.b == entry.entityId and c.a == config.playerId)) then
          entered = true
          break
        end
      end
    end
    if entered then
      table.insert(commands, { kind = "emit", name = entry.event })
    end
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

  for _, role in ipairs(config.roles) do
    local rs = state.roles[role.id]
    if type(rs) ~= "table" or type(rs.adapter) ~= "table" then
      rs = {
        legacy = ctx.null,
        adapter = {
          held = ctx.array(),
          collected = ctx.array(),
          won = false,
          yaw = 0,
          vx = 0,
          vz = 0,
          jumpHeld = false,
          hud = ctx.object(),
        },
      }
    end
    local ad = rs.adapter
    local pressed, justPressed = readButtons(ad.held)
    local isWinEvent = false

    if role.id == "player" then
      for _, id in ipairs(collectedCells) do
        if listContains(config.cells, id) and not listContains(ad.collected, id) then
          table.insert(ad.collected, id)
        end
      end
      if not ad.won and #ad.collected >= config.count then
        ad.won = true
        isWinEvent = true
        table.insert(commands, { kind = "emit", name = "win", data = { collected = #ad.collected } })
      end
      local look = (ctx.input and ctx.input.look) or {}
      ad.yaw += (look.x or 0) * config.sensitivity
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
      local dx = (mx * math.cos(ad.yaw) + mz * math.sin(ad.yaw)) / len
      local dz = (-mx * math.sin(ad.yaw) + mz * math.cos(ad.yaw)) / len
      local stepAcc = config.acceleration / 60
      local function approach(from, to)
        return from + math.max(-stepAcc, math.min(stepAcc, to - from))
      end
      ad.vx = approach(ad.vx, dx * config.speed)
      ad.vz = approach(ad.vz, dz * config.speed)
      local inputJump = (ctx.input and ctx.input.jump) and true or false
      local jump = (inputJump and not ad.jumpHeld) or listContains(justPressed, "jump")
      ad.jumpHeld = inputJump
      table.insert(commands, {
        kind = "move",
        entityId = role.entityId,
        direction = { ad.vx / config.speed, 0, ad.vz / config.speed },
        jump = jump,
      })

      local leg = rs.legacy
      if type(leg) ~= "table" then
        leg = { checkpoint = { x = 0, y = 1, z = 3 }, saved = false, finished = false }
      end
      if isWinEvent then
        leg.finished = true
      end
      for _, ev in ipairs(ctx.events) do
        local k = ev.kind == "emit" and "trigger" or ev.kind
        if k == "win" then
          leg.finished = true
        elseif k == "trigger" and ev.name == "checkpoint" then
          leg.saved = true
          leg.checkpoint = { x = 0, y = 1, z = -7 }
        end
      end
      local ent = worldGet(role.entityId)
      local py = (ent and ent.transform and ent.transform.position and ent.transform.position[2]) or 0
      if py < -8 or listContains(justPressed, "respawn") then
        table.insert(commands, {
          kind = "setPosition",
          entityId = role.entityId,
          position = { leg.checkpoint.x, leg.checkpoint.y, leg.checkpoint.z },
        })
        table.insert(commands, {
          kind = "setVelocity",
          entityId = role.entityId,
          velocity = { 0, 0, 0 },
        })
        ad.vx = 0
        ad.vz = 0
      end
      local function hudText(id, text)
        if ad.hud[id] ~= text then
          ad.hud[id] = text
          table.insert(commands, { kind = "ui", id = id, text = text })
        end
      end
      hudText("title", "RELAY YARD")
      hudText("score", leg.finished and "Course complete" or "Collect the two amber cells")
      hudText("win", leg.finished and "Explore the test lanes, or Reset to run again." or "Follow the amber line through the blue gate.")
      hudText("checkpoint-status", leg.saved and "CHECKPOINT SAVED" or "CHECKPOINT AHEAD")
      hudText("stations", "LEFT: STEPS + LIFT     RIGHT: RAMP + CRATE")
      hudText("help", "WASD / arrows: move     Space: jump     R: respawn     Drag: camera")
      rs.legacy = leg
    elseif role.id == "moving-platform" then
      table.insert(commands, {
        kind = "setPosition",
        entityId = role.entityId,
        position = { -3 + math.sin((ctx.tick + 1) / 60) * 1.5, 0.7, -6 },
      })
      rs.legacy = ctx.null
    elseif role.id == "door" then
      local leg = rs.legacy
      if type(leg) ~= "table" then
        leg = { open = false }
      end
      for _, ev in ipairs(ctx.events) do
        local k = ev.kind == "emit" and "trigger" or ev.kind
        if k == "trigger" and ev.name == "open-door" then
          leg.open = true
        end
      end
      if leg.open then
        table.insert(commands, {
          kind = "setPosition",
          entityId = role.entityId,
          position = { 0, 4.5, -5.5 },
        })
      end
      rs.legacy = leg
    else
      error("Unmapped Relay Yard role: " .. tostring(role.id))
    end

    ad.held = pressed
    state.roles[role.id] = rs
  end

  pendingContacts = {}
  return { state = state, commands = commands }
end

return {
  onTriggerEnter = recordContact,
  onTriggerExit = recordContact,
  onContact = recordContact,
  onFixedUpdate = stepController,
}
`;
}
