function toLuauString(value) {
  return JSON.stringify(value)
    .replaceAll("\\u0000", "\\0")
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => `\\u{${hex}}`);
}

function toLuauLiteral(value) {
  if (value === null || value === undefined) {
    return "nil";
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error(`Non-finite numeric value in Luau fixture literal: ${value}`);
    }
    return Object.is(value, -0) ? "0" : String(value);
  }
  if (typeof value === "string") {
    return toLuauString(value);
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return "{}";
    }
    return `{${value.map((item) => toLuauLiteral(item)).join(",")}}`;
  }
  const entries = Object.entries(value).filter(([, v]) => v !== undefined);
  if (entries.length === 0) {
    return "{}";
  }
  const parts = entries.map(([key, val]) => {
    const keyExpr = /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) ? key : `[${toLuauString(key)}]`;
    return `${keyExpr}=${toLuauLiteral(val)}`;
  });
  return `{${parts.join(",")}}`;
}

const LUAU_HELPERS = `
local function hypot2(a, b)
  return math.sqrt(a * a + b * b)
end
local function hypot3(a, b, c)
  return math.sqrt(a * a + b * b + c * c)
end
local function quatMul(a, b)
  return {
    a[4] * b[1] + a[1] * b[4] + a[2] * b[3] - a[3] * b[2],
    a[4] * b[2] - a[1] * b[3] + a[2] * b[4] + a[3] * b[1],
    a[4] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[4],
    a[4] * b[4] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
  }
end
local function deepCopy(v)
  if type(v) ~= "table" then
    return v
  end
  local out = {}
  for k, item in pairs(v) do
    out[k] = deepCopy(item)
  end
  return out
end
local function listContains(list, needle)
  for _, item in ipairs(list) do
    if item == needle then
      return true
    end
  end
  return false
end
local function getPressed(ctx, held)
  local actions = ctx.input and ctx.input.actions or {}
  local pressed = ctx.array()
  if ctx.input and ctx.input.pressed then
    for _, name in ipairs(ctx.input.pressed) do
      table.insert(pressed, name)
    end
  else
    for _, name in ipairs(ctx.sortedKeys(actions)) do
      if actions[name] then
        table.insert(pressed, name)
      end
    end
  end
  local justPressed = ctx.array()
  if ctx.input and ctx.input.justPressed then
    for _, name in ipairs(ctx.input.justPressed) do
      table.insert(justPressed, name)
    end
  else
    for _, name in ipairs(pressed) do
      if not listContains(held, name) then
        table.insert(justPressed, name)
      end
    end
  end
  return pressed, justPressed
end
local function getAxes(ctx)
  if ctx.input and ctx.input.axes then
    return ctx.input.axes.moveX or 0, ctx.input.axes.moveZ or 0
  end
  local move = ctx.input and ctx.input.move
  if type(move) == "table" then
    return move[1] or 0, move[3] or 0
  end
  return 0, 0
end
local function getLook(ctx)
  local look = ctx.input and ctx.input.look
  if type(look) == "table" then
    return look.x or 0, look.y or 0
  end
  return 0, 0
end
local function isTriggerEvent(ev, name)
  local kind = ev.kind == "emit" and "trigger" or ev.kind
  local evName = ev.name or ev.event
  return kind == "trigger" and evName == name
end
`;

const PLAYER_LUAU = `
return function(ctx)
  local state = ctx.state
  if type(state) ~= "table" or type(state.adapter) ~= "table" then
    state = {
      legacy = ctx.null,
      adapter = {
        held = ctx.array(),
        sequence = 0,
        spawns = ctx.array(),
      },
    }
  end
  local adapter = state.adapter
  local aliveSpawns = ctx.array()
  for _, sp in ipairs(adapter.spawns) do
    if ctx.world.get(sp.id) ~= nil then
      table.insert(aliveSpawns, sp)
    end
  end
  adapter.spawns = aliveSpawns

  local function worldGet(id)
    local mapped = configuration.idMapping[id] or id
    return ctx.world.get(mapped)
  end

  local pressed, justPressed = getPressed(ctx, adapter.held)
  local moveX, moveZ = getAxes(ctx)
  local lookX, lookY = getLook(ctx)

  local s = state.legacy
  if type(s) ~= "table" then
    s = {
      yaw = 0,
      pitch = 0,
      hp = 100,
      ammo = 18,
      reload = 0,
      nextShot = 0,
      dry = 0,
      kills = 0,
      hit = 0,
      damage = 0,
      won = false,
      droneHp = ctx.object(),
      charge = 0,
      ui = ctx.object(),
      cues = ctx.array(),
    }
  end

  local commands = ctx.array()

  local function emitAudio(source, entityId)
    if type(source) ~= "table" then
      return
    end
    local cmd = {
      kind = "audio",
      assetId = source.assetId,
      volume = source.volume ~= nil and source.volume or 1,
    }
    if source.spatial then
      local target = worldGet(entityId)
      if target and target.transform and target.transform.position then
        local p = target.transform.position
        cmd.position = { p[1], p[2], p[3] }
      end
    end
    table.insert(commands, cmd)
  end

  local function emitLegacy(eventName, targetTag)
    if targetTag ~= nil then
      for _, sp in ipairs(adapter.spawns) do
        if listContains(sp.tags, targetTag) then
          table.insert(commands, { kind = "emit", name = eventName, entityId = sp.id })
          local pref = configuration.prefabs[sp.prefab]
          local src = pref and pref.audioSource
          if type(src) == "table" and src.onEvent == eventName then
            emitAudio(src, sp.id)
          end
        end
      end
    else
      table.insert(commands, { kind = "emit", name = eventName })
      for _, src in ipairs(configuration.audioSources) do
        if src.audioSource and src.audioSource.onEvent == eventName then
          emitAudio(src.audioSource, src.id)
        end
      end
    end
    if eventName == "hurt" then
      table.insert(commands, { kind = "health", entityId = "player", amount = -10 })
    end
    if eventName == "victory" then
      table.insert(commands, { kind = "score", amount = 100 })
    end
  end

  local function spawnPrefab(prefabId, position, rotation)
    local pref = configuration.prefabs[prefabId]
    if type(pref) ~= "table" then
      error("Unmapped BLACKSITE prefab: " .. tostring(prefabId))
    end
    adapter.sequence += 1
    local id = "effect-" .. prefabId .. "-" .. tostring(adapter.sequence)
    local tr = {}
    if position ~= nil then
      tr.position = { position[1], position[2], position[3] }
    end
    if rotation ~= nil then
      tr.rotation = { rotation[1], rotation[2], rotation[3], rotation[4] }
    end
    local entity = {
      id = id,
      prefabId = prefabId,
      transform = tr,
    }
    table.insert(commands, { kind = "spawn", entity = entity })
    table.insert(adapter.spawns, { id = id, prefab = prefabId, tags = pref.tags })
  end

  local function despawnTree(rootId)
    local pending = { rootId }
    local seen = {}
    while #pending > 0 do
      local id = table.remove(pending)
      if not seen[id] then
        seen[id] = true
        table.insert(commands, { kind = "despawn", entityId = id })
        local kids = configuration.children[id]
        if type(kids) == "table" then
          for _, kid in ipairs(kids) do
            table.insert(pending, kid)
          end
        end
      end
    end
    if string.match(rootId, "^drone%-[0-4]$") ~= nil then
      table.insert(commands, { kind = "score", amount = 1 })
    end
  end

  local function cue(eventName, tag)
    table.insert(s.cues, { ctx.tick + 1, eventName, tag })
  end

  local nextCues = ctx.array()
  for _, entry in ipairs(s.cues) do
    if entry[1] == ctx.tick then
      emitLegacy(entry[2], entry[3])
    elseif entry[1] > ctx.tick then
      table.insert(nextCues, entry)
    end
  end
  s.cues = nextCues

  local function upQuat(x, y, z)
    local w = 1 + y
    local len = hypot3(z, w, x)
    if len == 0 then
      len = 1
    end
    if w < 1e-6 then
      return { 1, 0, 0, 0 }
    end
    return { z / len, 0, -x / len, w / len }
  end

  s.yaw -= lookX * 0.002
  s.pitch = math.max(-1.3, math.min(1.3, s.pitch - lookY * 0.002))

  if ctx.tick == 0 then
    adapter.held = pressed
    return { state = { legacy = s, adapter = adapter }, commands = commands }
  end

  local function hurt()
    s.hp = math.max(0, s.hp - 10)
    s.damage = ctx.tick + 15
    emitLegacy("hurt", nil)
  end

  for _, ev in ipairs(ctx.events) do
    if isTriggerEvent(ev, "damage") and s.hp > 0 and not s.won then
      hurt()
    end
  end

  for _, q in ipairs(ctx.queryResults) do
    if q.queryId == "rifle" then
      if configuration.requireRayNormals and q.position ~= nil and q.normal == nil then
        error("BLACKSITE impact presentation requires the native ray surface normal")
      end
      if q.position ~= nil then
        local n = q.normal or { 0, 1, 0 }
        local p = q.position
        spawnPrefab("impact", { p[1] + n[1] * 0.02, p[2] + n[2] * 0.02, p[3] + n[3] * 0.02 }, upQuat(n[1], n[2], n[3]))
      end
      if type(q.entityId) == "string" and string.sub(q.entityId, 1, 6) == "drone-" then
        local cur = s.droneHp[q.entityId]
        if cur == nil then
          cur = 3
        end
        cur -= 1
        s.droneHp[q.entityId] = cur
        s.hit = ctx.tick + 8
        emitLegacy("hit", nil)
        if cur == 0 then
          s.kills += 1
          local d = worldGet(q.entityId)
          if d and d.transform and d.transform.position then
            local dp = d.transform.position
            spawnPrefab("explosion", { dp[1], dp[2], dp[3] }, nil)
            cue("boom", "explosion")
          end
          despawnTree(q.entityId)
          emitLegacy("destroyed", nil)
        end
      end
    end
  end

  for _, q in ipairs(ctx.queryResults) do
    if q.queryId == "enemy-fire" and q.entityId == nil and s.hp > 0 and not s.won then
      hurt()
    end
  end

  local me = worldGet(ctx.entityId)
  local pos = (me and me.transform and me.transform.position) or { 0, 0, 0 }

  if s.hp > 0 and not s.won and (pos[3] < 4 or s.ammo < 18) then
    local index = math.floor(ctx.tick / 90) % 5
    local enemy = worldGet("drone-" .. tostring(index))
    if enemy ~= nil and enemy.active ~= false and enemy.transform and enemy.transform.position then
      local ep = enemy.transform.position
      local dx = pos[1] - ep[1]
      local dy = pos[2] + 0.4 - ep[2]
      local dz = pos[3] - ep[3]
      local dist = hypot3(dx, dy, dz)
      if dist < 20 and ctx.tick % 90 == 50 then
        s.charge = ctx.tick + 40
        spawnPrefab("drone-charge", { ep[1] + dx / dist, ep[2] + dy / dist, ep[3] + dz / dist }, nil)
        cue("charge", "drone-charge")
      end
      if dist < 20 and ctx.tick % 90 == 89 then
        local ox = ep[1] + dx / dist * 0.8
        local oy = ep[2] + dy / dist * 0.8
        local oz = ep[3] + dz / dist * 0.8
        spawnPrefab("drone-shot", { ox, oy, oz }, upQuat(dx / dist, dy / dist, dz / dist))
        cue("zap", "drone-shot")
        table.insert(commands, {
          kind = "query",
          queryId = "enemy-fire",
          origin = { ox, oy, oz },
          direction = { dx, dy, dz },
          maxDistance = math.max(0.1, dist - 1.1),
        })
      end
    end
  end

  if listContains(justPressed, "r") and s.ammo < 18 and s.reload == 0 then
    s.reload = ctx.tick + 72
    emitLegacy("reload", nil)
  end
  if s.reload > 0 and ctx.tick >= s.reload then
    s.ammo = 18
    s.reload = 0
  end

  if s.hp > 0 and not s.won then
    local cy = math.cos(s.yaw)
    local sy = math.sin(s.yaw)
    table.insert(commands, {
      kind = "move",
      direction = { moveX * cy + moveZ * sy, 0, -moveX * sy + moveZ * cy },
      jump = listContains(justPressed, "jump"),
    })
    if listContains(pressed, "fire") and s.ammo > 0 and s.reload == 0 and ctx.tick >= s.nextShot then
      s.ammo -= 1
      s.nextShot = ctx.tick + 9
      emitLegacy("shot", nil)
      table.insert(commands, {
        kind = "query",
        queryId = "rifle",
        origin = { pos[1], pos[2] + 0.65, pos[3] },
        direction = { -math.sin(s.yaw) * math.cos(s.pitch), math.sin(s.pitch), -math.cos(s.yaw) * math.cos(s.pitch) },
        maxDistance = 70,
      })
    elseif listContains(pressed, "fire") and s.ammo == 0 and s.reload == 0 and ctx.tick >= s.dry then
      s.dry = ctx.tick + 20
      emitLegacy("dry", nil)
    end
    if s.kills == 5 and pos[3] < -29 then
      s.won = true
      s.sting = ctx.tick + 1
      emitLegacy("victory", nil)
    end
  else
    table.insert(commands, { kind = "move", direction = { 0, 0, 0 }, jump = false })
  end

  if s.sting == ctx.tick then
    emitLegacy("sting", nil)
  end

  local function uiSet(id, field, val)
    local key = field .. ":" .. tostring(val)
    if s.ui[id] ~= key then
      s.ui[id] = key
      local cmd = { kind = "ui", id = id }
      cmd[field] = val
      table.insert(commands, cmd)
    end
  end

  local function uiTextVis(id, text, visible)
    local key = "t:" .. tostring(text) .. "|v:" .. tostring(visible)
    if s.ui[id] ~= key then
      s.ui[id] = key
      table.insert(commands, { kind = "ui", id = id, text = text, visible = visible })
    end
  end

  uiSet("objective", "text", s.won and "OPERATION COMPLETE" or (s.kills == 5 and "REACH THE EXTRACTION GATE" or "ELIMINATE SECURITY DRONES"))
  uiSet("objective-count", "text", s.won and "" or (s.kills == 5 and "REACTOR SECURED" or (tostring(s.kills) .. " / 5")))
  uiSet("hp-value", "text", tostring(s.hp))
  uiSet("hp-bar", "value", s.hp)
  uiSet("ammo-value", "text", string.format("%02d", s.ammo))
  uiSet("ammo-bar", "value", s.ammo)
  uiSet("weapon", "text", s.reload ~= 0 and "RELOADING" or (s.ammo == 0 and "EMPTY  /  PRESS R" or "AR-09  PULSE RIFLE"))
  uiSet("hitmarker", "visible", s.hit > ctx.tick)
  uiSet("damage", "visible", s.damage > ctx.tick)
  local warnText = s.damage > ctx.tick and "INCOMING FIRE" or (s.charge > ctx.tick and "DRONE CHARGING" or "")
  uiTextVis("warning", warnText, s.damage > ctx.tick or s.charge > ctx.tick)
  uiSet("banner", "visible", s.won or s.hp == 0)
  uiSet("help", "visible", ctx.tick < 360)
  uiSet("banner-title", "text", s.won and "SECTOR CLEAR" or (s.hp == 0 and "SIGNAL LOST" or ""))
  uiSet("banner-sub", "text", s.won and "EXTRACTION COMPLETE" or (s.hp == 0 and "PRESS RESET TO REDEPLOY" or ""))

  adapter.held = pressed
  return { state = { legacy = s, adapter = adapter }, commands = commands }
end
`;

const CAMERA_LUAU = `
return function(ctx)
  local s = ctx.state
  if type(s) ~= "table" or s.yaw == nil then
    s = { yaw = 0, pitch = 0, kick = 0, shake = 0 }
  end
  local lookX, lookY = getLook(ctx)
  s.yaw -= lookX * 0.002
  s.pitch = math.max(-1.3, math.min(1.3, s.pitch - lookY * 0.002))
  for _, ev in ipairs(ctx.events) do
    if isTriggerEvent(ev, "shot") then
      s.kick += 0.012
    end
    if isTriggerEvent(ev, "hurt") then
      s.shake = 16
    end
  end
  s.kick *= 0.8
  local k = s.shake > 0 and (0.014 * s.shake / 16) or 0
  if s.shake > 0 then
    s.shake -= 1
  end
  local yaw = s.yaw + k * math.cos(ctx.tick * 1.7)
  local pitch = s.pitch + s.kick + k * math.sin(ctx.tick * 2.3)
  local roll = k * 0.6 * math.sin(ctx.tick * 1.1)
  local q = quatMul(
    quatMul({ 0, math.sin(yaw / 2), 0, math.cos(yaw / 2) }, { math.sin(pitch / 2), 0, 0, math.cos(pitch / 2) }),
    { 0, 0, math.sin(roll / 2), math.cos(roll / 2) }
  )
  return { state = s, commands = { { kind = "setVisual", rotation = q, entityId = ctx.entityId } } }
end
`;

const MUZZLE_LUAU = `
return function(ctx)
  local fired = false
  for _, ev in ipairs(ctx.events) do
    if isTriggerEvent(ev, "shot") then
      fired = true
      break
    end
  end
  if not fired then
    return { state = ctx.null, commands = ctx.array() }
  end
  return {
    state = ctx.null,
    commands = {
      { kind = "emitParticles", emitter = "flash", count = 3, entityId = ctx.entityId },
      { kind = "emitParticles", emitter = "core", count = 1, entityId = ctx.entityId },
      { kind = "emitParticles", emitter = "sparks", count = 7, entityId = ctx.entityId },
      { kind = "emitParticles", emitter = "tracer", count = 1, entityId = ctx.entityId },
      { kind = "emitParticles", emitter = "smoke", count = 2, entityId = ctx.entityId },
    },
  }
end
`;

const WEAPON_LUAU = `
return function(ctx)
  local s = ctx.state
  if type(s) ~= "table" or s.kick == nil then
    s = { kick = 0, sx = 0, sy = 0, reload = 0, bob = 0 }
  end
  for _, ev in ipairs(ctx.events) do
    if isTriggerEvent(ev, "shot") then
      s.kick = 0.09
    end
    if isTriggerEvent(ev, "reload") then
      s.reload = ctx.tick + 72
    end
  end
  s.kick *= 0.6
  local function clampSway(v)
    return math.max(-0.05, math.min(0.05, v))
  end
  local lookX, lookY = getLook(ctx)
  s.sx = clampSway(s.sx * 0.85 + lookX * 0.0004)
  s.sy = clampSway(s.sy * 0.85 + lookY * 0.0004)
  local moveX, moveZ = getAxes(ctx)
  local mv = math.min(1, hypot2(moveX, moveZ))
  s.bob += mv * 0.17
  local rp, rr = 0, 0
  if s.reload > ctx.tick then
    local t = 1 - (s.reload - ctx.tick) / 72
    local w = math.sin(math.pi * math.min(1, t * 1.25))
    rp = -0.28 * w
    rr = 0.35 * w
  end
  local pitch = s.kick + rp + s.sy + math.abs(math.sin(s.bob)) * 0.014 * mv
  local yaw = -s.sx + math.sin(s.bob) * 0.012 * mv
  local roll = rr - s.sx * 0.6
  local q = quatMul(
    quatMul({ 0, math.sin(yaw / 2), 0, math.cos(yaw / 2) }, { math.sin(pitch / 2), 0, 0, math.cos(pitch / 2) }),
    { 0, 0, math.sin(roll / 2), math.cos(roll / 2) }
  )
  return { state = s, commands = { { kind = "setVisual", rotation = q, entityId = ctx.entityId } } }
end
`;

const ROLE_TEMPLATES = {
  player: PLAYER_LUAU,
  camera: CAMERA_LUAU,
  muzzle: MUZZLE_LUAU,
  weapon: WEAPON_LUAU,
};

export function wrapLegacyScript(entityId, configuration) {
  const body = ROLE_TEMPLATES[entityId];
  if (!body) {
    throw new Error(`Unmapped BLACKSITE Luau script role: ${entityId}`);
  }
  const leanConfig = entityId === "player"
    ? {
        ...configuration,
        prefabs: Object.fromEntries(
          Object.entries(configuration.prefabs ?? {}).map(([id, pref]) => [
            id,
            { tags: pref.tags ?? [], audioSource: pref.audioSource ?? null },
          ]),
        ),
      }
    : null;
  const configDecl = leanConfig ? `local configuration = ${toLuauLiteral(leanConfig)}\n` : "";
  return `-- BLACKSITE native Luau controller (${entityId})\n${configDecl}${LUAU_HELPERS}${body}`;
}
