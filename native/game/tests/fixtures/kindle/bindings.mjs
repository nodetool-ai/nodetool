/** Runs unchanged Kindle functions using only admitted native 2D host values. */
export function kindleController(i, originals, config) {
  const s = i.state?.ready ? i.state : { ready: true, roles: {}, patrol: {}, collected: [], spawned: [], sequence: 0, music: false };
  const commands = [], cache = {};
  const get = id => {
    if (Object.prototype.hasOwnProperty.call(cache, id)) { return cache[id]; }
    const value = i.world.get(id);
    return cache[id] = value ? { ...value, source: id, x: value.transform.x, y: value.transform.y, velocityX: value.velocity?.x ?? value.body2d?.velocity.x ?? 0, velocityY: value.velocity?.y ?? value.body2d?.velocity.y ?? 0, touching: value.touching ?? { down: false, up: false, left: false, right: false } } : null;
  };
  const contacts = i.lifecycle?.contacts ?? [];
  s.spawned = s.spawned.filter(id => get(id));
  for (const entityId of s.spawned) { commands.push({ kind: "move", entityId, direction: { x: 0, y: 0 } }); }
  const events = i.events.map(e => ({ ...e, kind: e.kind === "emit" ? "trigger" : e.kind, event: e.name }));
  for (const event of contacts) { events.push({ kind: "contact", entityId: event.a, otherId: event.b, phase: event.phase }); }
  for (const event of contacts) {
    const other = event.a === "hero" ? event.b : event.b === "hero" ? event.a : null;
    if (event.phase === "exit" || !config.cells.includes(other) || s.collected.includes(other)) { continue; }
    s.collected.push(other);
    commands.push({ kind: "score", amount: 1 }, { kind: "despawn", entityId: other });
    events.push({ kind: "collected", entityId: other, byId: "hero" });
    commands.push({ kind: "audio", assetId: "chime", volume: .5, position: { x: get(other).x, y: get(other).y } });
  }
  if (!s.music) { s.music = true; commands.push({ kind: "audio", id: "kindle-music", assetId: "music", volume: config.musicVolume, loop: true, music: true }); }
  const actions = i.input.actions ?? {};
  const pressed = i.input.pressed ?? Object.keys(actions).filter(key => actions[key]);
  const justPressed = i.input.justPressed ?? pressed.filter(key => !(s.held ?? []).includes(key));
  for (const patrol of config.patrols) {
    const e = get(patrol.id); if (!e) { continue; }
    const p = s.patrol[patrol.id] ??= { direction: 1 };
    if ((e[patrol.axis] - patrol.origin) * p.direction >= patrol.distance || (patrol.axis === "x" && (p.direction > 0 ? e.touching.right : e.touching.left))) { p.direction *= -1; }
    if (patrol.turnAtLedges && e.touching.down) {
      const x = e.x + p.direction * (patrol.width / 2 + .05), y = e.y - patrol.height / 2 - .1;
      if (!config.solids.some(o => Math.abs(x - o.x) <= o.width / 2 && Math.abs(y - o.y) <= o.height / 2)) { p.direction *= -1; }
    }
    const velocity = { x: patrol.axis === "x" ? patrol.speed * p.direction : patrol.falls ? e.velocityX : 0, y: patrol.axis === "y" ? patrol.speed * p.direction : patrol.falls ? e.velocityY : 0 };
    commands.push(config.actors.includes(patrol.id) ? { kind: "move", entityId: patrol.id, direction: velocity } : { kind: "setVelocity", entityId: patrol.id, velocity });
  }
  for (const role of config.roles) {
    const entity = get(role); if (!entity) { continue; }
    const candidates = [entity, get("hero"), ...contacts.flatMap(e => [e.a, e.b]).filter(id => /^(crawler|thorns|brazier|mushroom|beacon)/.test(id)).map(get)].filter(Boolean);
    const result = originals[role]({ tick: i.tick, pressed, justPressed, events, entity, world: candidates, state: s.roles[role] ?? null, random: i.random });
    s.roles[role] = result.state ?? null;
    for (const c of result.commands ?? []) {
      const entityId = c.entityId ?? role;
      if (c.kind === "setVelocity" && config.actors.includes(entityId)) { commands.push({ kind: "move", entityId, direction: { x: c.x, y: c.y } }); }
      else if (c.kind === "setPosition" || c.kind === "setVelocity") { commands.push({ kind: c.kind, entityId, [c.kind === "setPosition" ? "position" : "velocity"]: { x: c.x, y: c.y } }); }
      else if (c.kind === "setVisual") { const { kind, entityId: ignored, ...visual } = c; commands.push({ kind, entityId, visual }); }
      else if (c.kind === "playAnimation" || c.kind === "despawn") { commands.push({ ...c, entityId }); }
      else if (c.kind === "sceneTransition") { commands.push({ kind: "transition", sceneId: c.sceneId }); }
      else if (c.kind === "emit") {
        commands.push({ kind: "emit", name: c.event });
        for (const audio of config.audio.filter(a => a.onEvent === c.event)) { commands.push({ kind: "audio", assetId: audio.assetId, volume: audio.volume ?? 1 }); }
      } else if (c.kind === "spawn") {
        const entity = JSON.parse(JSON.stringify(config.templates[c.prefabId]));
        if (!entity) { throw new Error(`Unknown Kindle template ${c.prefabId}`); }
        entity.id = `${c.prefabId}-${i.tick}-${s.sequence++}`; entity.transform.x = c.x; entity.transform.y = c.y;
        if (entity.body2d?.type === "kinematic") { s.spawned.push(entity.id); }
        commands.push({ kind: "spawn", entity });
      } else if (!["ui", "hud", "emitParticles"].includes(c.kind)) { throw new Error(`Unsupported Kindle command ${c.kind}`); }
    }
  }
  s.held = pressed;
  return { state: s, commands };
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

/** Builds the native 2D Luau controller for a Kindle scene. */
export function createKindleLuauScript(sceneId, config) {
  const inlineTemplates = {};
  for (const [id, entity] of Object.entries(config.templates ?? {})) {
    if (entity.body2d?.type === "kinematic") {
      const clean = { name: entity.name, transform: entity.transform, body2d: entity.body2d };
      if (entity.sprite) { clean.sprite = entity.sprite; }
      if (entity.gameplay) { clean.gameplay = entity.gameplay; }
      if (entity.props) { clean.props = entity.props; }
      inlineTemplates[id] = clean;
    }
  }
  const leanConfig = {
    roles: config.roles,
    inlineTemplates,
    templateIds: Object.keys(config.templates ?? {}),
    actors: config.actors,
    musicVolume: config.musicVolume,
    cells: config.cells,
    audio: config.audio,
    patrols: config.patrols,
    solids: config.solids,
  };
  return `-- Kindle native 2D Luau controller (${sceneId})
local config = ${toLuauLiteral(leanConfig)}

local function listContains(list, needle)
  for _, item in ipairs(list) do
    if item == needle then
      return true
    end
  end
  return false
end

local pendingContacts = {}

local function recordContact(ctx)
  if type(ctx.contact) == "table" then
    table.insert(pendingContacts, ctx.contact)
  end
end

local function stepKindle(ctx)
  local s = ctx.state
  if type(s) ~= "table" or not s.ready then
    s = {
      ready = true,
      roles = ctx.object(),
      patrol = ctx.object(),
      collected = ctx.array(),
      spawned = ctx.array(),
      sequence = 0,
      music = false,
      held = ctx.array(),
    }
  end

  local commands = ctx.array()
  local cache = {}

  local function getEnt(id)
    local cached = cache[id]
    if cached ~= nil then
      return cached ~= false and cached or nil
    end
    local value = ctx.world.get(id)
    if value == nil then
      cache[id] = false
      return nil
    end
    local vx = (value.velocity and value.velocity.x) or (value.body2d and value.body2d.velocity and value.body2d.velocity.x) or 0
    local vy = (value.velocity and value.velocity.y) or (value.body2d and value.body2d.velocity and value.body2d.velocity.y) or 0
    local touching = value.touching or { down = false, up = false, left = false, right = false }
    local wrapped = {
      id = value.id,
      source = id,
      x = value.transform and value.transform.x or 0,
      y = value.transform and value.transform.y or 0,
      velocityX = vx,
      velocityY = vy,
      touching = touching,
    }
    cache[id] = wrapped
    return wrapped
  end

  local contacts = {}
  for _, c in ipairs(pendingContacts) do
    table.insert(contacts, c)
  end
  for _, ev in ipairs(ctx.events) do
    if ev.kind == "contact" or (ev.a ~= nil and ev.b ~= nil) then
      table.insert(contacts, ev)
    end
  end

  local aliveSpawned = ctx.array()
  for _, entityId in ipairs(s.spawned) do
    if getEnt(entityId) ~= nil then
      table.insert(aliveSpawned, entityId)
      table.insert(commands, { kind = "move", entityId = entityId, direction = { x = 0, y = 0 } })
    end
  end
  s.spawned = aliveSpawned

  local events = {}
  for _, ev in ipairs(ctx.events) do
    table.insert(events, {
      kind = ev.kind == "emit" and "trigger" or ev.kind,
      event = ev.name,
      entityId = ev.entityId,
      otherId = ev.otherId,
      phase = ev.phase,
    })
  end
  for _, c in ipairs(contacts) do
    table.insert(events, { kind = "contact", entityId = c.a, otherId = c.b, phase = c.phase })
    local other = c.a == "hero" and c.b or (c.b == "hero" and c.a or nil)
    if other ~= nil and c.phase ~= "exit" and listContains(config.cells, other) and not listContains(s.collected, other) then
      table.insert(s.collected, other)
      table.insert(commands, { kind = "score", amount = 1 })
      table.insert(commands, { kind = "despawn", entityId = other })
      table.insert(events, { kind = "collected", entityId = other, byId = "hero" })
      local target = getEnt(other)
      if target ~= nil then
        table.insert(commands, { kind = "audio", assetId = "chime", volume = 0.5, position = { x = target.x, y = target.y } })
      end
    end
  end

  if not s.music then
    s.music = true
    table.insert(commands, { kind = "audio", id = "kindle-music", assetId = "music", volume = config.musicVolume, loop = true, music = true })
  end

  local actions = (ctx.input and ctx.input.actions) or {}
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
      if not listContains(s.held, k) then
        table.insert(justPressed, k)
      end
    end
  end

  for _, patrol in ipairs(config.patrols) do
    local e = getEnt(patrol.id)
    if e ~= nil then
      local p = s.patrol[patrol.id]
      if type(p) ~= "table" then
        p = { direction = 1 }
        s.patrol[patrol.id] = p
      end
      local coord = patrol.axis == "x" and e.x or e.y
      if (coord - patrol.origin) * p.direction >= patrol.distance or (patrol.axis == "x" and ((p.direction > 0 and e.touching.right) or (p.direction < 0 and e.touching.left))) then
        p.direction = -p.direction
      end
      if patrol.turnAtLedges and e.touching.down then
        local px = e.x + p.direction * (patrol.width / 2 + 0.05)
        local py = e.y - patrol.height / 2 - 0.1
        local hasFloor = false
        for _, o in ipairs(config.solids) do
          if math.abs(px - o.x) <= o.width / 2 and math.abs(py - o.y) <= o.height / 2 then
            hasFloor = true
            break
          end
        end
        if not hasFloor then
          p.direction = -p.direction
        end
      end
      local vel = {
        x = patrol.axis == "x" and (patrol.speed * p.direction) or (patrol.falls and e.velocityX or 0),
        y = patrol.axis == "y" and (patrol.speed * p.direction) or (patrol.falls and e.velocityY or 0),
      }
      if listContains(config.actors, patrol.id) then
        table.insert(commands, { kind = "move", entityId = patrol.id, direction = vel })
      else
        table.insert(commands, { kind = "setVelocity", entityId = patrol.id, velocity = vel })
      end
    end
  end

  local function emitNamedEvent(eventName)
    table.insert(commands, { kind = "emit", name = eventName })
    for _, a in ipairs(config.audio) do
      if a.onEvent == eventName then
        table.insert(commands, { kind = "audio", assetId = a.assetId, volume = a.volume ~= nil and a.volume or 1 })
      end
    end
  end

  local function deepCopy(v)
    if type(v) ~= "table" then return v end
    local out = {}
    for k, item in pairs(v) do out[k] = deepCopy(item) end
    return out
  end

  local function spawnTemplate(prefabId, x, y)
    if not listContains(config.templateIds, prefabId) then
      error("Unknown Kindle template " .. tostring(prefabId))
    end
    local id = prefabId .. "-" .. tostring(ctx.tick) .. "-" .. tostring(s.sequence)
    s.sequence += 1
    local inline = config.inlineTemplates[prefabId]
    if type(inline) == "table" then
      local ent = deepCopy(inline)
      ent.id = id
      ent.transform.x = x
      ent.transform.y = y
      table.insert(s.spawned, id)
      table.insert(commands, { kind = "spawn", entity = ent })
    else
      table.insert(commands, {
        kind = "spawn",
        entity = { id = id, prefabId = prefabId, transform = { x = x, y = y } },
      })
    end
  end

  for _, role in ipairs(config.roles) do
    local entity = getEnt(role)
    if entity ~= nil then
      if role == "title" then
        if listContains(justPressed, "space") then
          emitNamedEvent("start")
          table.insert(commands, { kind = "transition", sceneId = "temple" })
        end
        s.roles[role] = 1
      elseif role == "camera" then
        local cs = s.roles[role]
        if type(cs) ~= "table" then
          cs = { x = entity.x, y = entity.y, lead = 0, lastX = entity.x, shake = 0 }
        end
        for _, ev in ipairs(events) do
          if ev.kind == "trigger" then
            if ev.event == "hurt" then cs.shake = math.max(cs.shake, 0.5) end
            if ev.event == "stomp" then cs.shake = math.max(cs.shake, 0.22) end
            if ev.event == "victory" then cs.shake = math.max(cs.shake, 0.4) end
          end
        end
        local hero = getEnt("hero")
        if hero ~= nil then
          local dx = hero.x - cs.lastX
          cs.lastX = hero.x
          if math.abs(dx) > 0.02 then
            cs.lead += ((dx > 0 and 2.4 or -2.4) - cs.lead) * 0.04
          end
          cs.x += (hero.x + cs.lead - cs.x) * 0.12
          local targetY = hero.y + 1.5
          if math.abs(targetY - cs.y) > 0.6 then
            cs.y += (targetY - cs.y) * 0.08
          end
        end
        cs.x = math.max(7, math.min(228, cs.x))
        cs.y = math.max(1.8, cs.y)
        local cx = cs.x + (ctx.random() * 2 - 1) * cs.shake
        local cy = cs.y + (ctx.random() * 2 - 1) * cs.shake
        cs.shake *= 0.85
        if cs.shake < 0.01 then cs.shake = 0 end
        table.insert(commands, { kind = "setPosition", entityId = role, position = { x = cx, y = cy } })
        s.roles[role] = cs
      elseif role == "hero" then
        local hs = s.roles[role]
        if type(hs) ~= "table" then
          hs = {
            vx = 0, facing = 1, coyote = 0, buffer = 0, rising = false, lock = 0, dead = 0, hurtFlash = 0,
            spawn = { x = entity.x, y = entity.y }, lit = ctx.array(), embers = 0, deaths = 0, grounded = true,
            fall = 0, won = -1, anim = "", hud = "", note = "", noteUntil = 0, start = ctx.tick,
          }
        end
        local water = { thorns0 = -2.1, thorns1 = -3.1, thorns2 = -3.1, thorns4 = -1.1 }
        local vy = entity.velocityY
        local function die(cause)
          if hs.dead > 0 or hs.won >= 0 then return end
          hs.dead = 45
          hs.deaths += 1
          emitNamedEvent("hurt")
          if cause ~= nil and water[cause] ~= nil then
            spawnTemplate("splash", entity.x, water[cause])
            emitNamedEvent("splash")
          end
        end

        local handled = {}
        for _, ev in ipairs(events) do
          if ev.kind == "collected" and ev.byId == entity.id then
            hs.embers += 1
          elseif ev.kind == "contact" and ev.phase ~= "exit" then
            local other = ev.entityId == entity.id and ev.otherId or (ev.otherId == entity.id and ev.entityId or "")
            if other ~= "" and not handled[other] then
              handled[other] = true
              local target = getEnt(other)
              if string.sub(other, 1, 7) == "crawler" and target ~= nil and hs.dead == 0 then
                if entity.velocityY < 0.5 and entity.y - target.y > 0.3 then
                  table.insert(commands, { kind = "despawn", entityId = other })
                  emitNamedEvent("stomp")
                  spawnTemplate("dust", target.x, target.y - 0.2)
                  vy = (listContains(pressed, "space") or listContains(pressed, "up")) and 17 or 11
                  hs.rising = true
                else
                  die(nil)
                end
              elseif string.sub(other, 1, 6) == "thorns" then
                die(other)
              elseif string.sub(other, 1, 7) == "brazier" and target ~= nil and not listContains(hs.lit, other) then
                table.insert(hs.lit, other)
                hs.spawn = { x = target.x, y = target.y - 0.3 }
                spawnTemplate("brazierFlame", target.x, target.y + 0.95)
                emitNamedEvent("checkpoint")
              elseif string.sub(other, 1, 8) == "mushroom" and target ~= nil and entity.velocityY <= 0.5 and entity.y > target.y + 0.1 then
                vy = 26
                hs.rising = false
                emitNamedEvent("bounce")
              elseif other == "beacon" and target ~= nil and hs.won < 0 then
                hs.won = ctx.tick
                spawnTemplate("beaconFlame", target.x, target.y + 2.05)
                emitNamedEvent("victory")
              end
            end
          end
        end

        if hs.dead > 0 then
          hs.dead -= 1
          if hs.dead == 0 then
            table.insert(commands, { kind = "setPosition", entityId = role, position = { x = hs.spawn.x, y = hs.spawn.y } })
            hs.vx = 0
            hs.hurtFlash = 40
            table.insert(commands, { kind = "move", entityId = role, direction = { x = 0, y = 0 } })
          else
            table.insert(commands, { kind = "move", entityId = role, direction = { x = 0, y = 0 } })
          end
          table.insert(commands, { kind = "setVisual", entityId = role, visual = { opacity = 0 } })
        else
          local grounded = entity.touching.down
          local wall = hs.won >= 0 and 0 or (entity.touching.left and -1 or (entity.touching.right and 1 or 0))
          local jumpPressed = listContains(justPressed, "space") or listContains(justPressed, "up")
          local jumpHeld = listContains(pressed, "space") or listContains(pressed, "up")
          local axis = hs.won >= 0 and 0 or ((listContains(pressed, "right") and 1 or 0) - (listContains(pressed, "left") and 1 or 0))
          hs.coyote = grounded and 7 or math.max(0, hs.coyote - 1)
          hs.buffer = (jumpPressed and hs.won < 0) and 8 or math.max(0, hs.buffer - 1)
          if hs.lock > 0 then hs.lock -= 1; axis = 0 end
          local targetVx = axis * 8.5
          local blend = hs.lock > 0 and 0 or (grounded and (axis == 0 and 0.3 or 0.22) or 0.12)
          hs.vx += (targetVx - hs.vx) * blend
          local vxSign = hs.vx > 0 and 1 or (hs.vx < 0 and -1 or 0)
          if wall ~= 0 and vxSign == wall then hs.vx = 0 end
          local sliding = (not grounded) and wall ~= 0 and axis == wall and vy < 0
          if sliding then
            vy = math.max(vy, -3.2)
            if ctx.tick % 10 == 0 then
              spawnTemplate("dust", entity.x + wall * 0.35, entity.y + 0.2)
            end
          end
          if hs.buffer > 0 and hs.coyote > 0 then
            vy = 17.5
            hs.buffer = 0
            hs.coyote = 0
            hs.rising = true
            emitNamedEvent("jump")
            spawnTemplate("dust", entity.x, entity.y - 0.42)
          elseif hs.buffer > 0 and wall ~= 0 and not grounded then
            vy = 16
            hs.vx = -wall * 9
            hs.facing = -wall
            hs.lock = 9
            hs.buffer = 0
            hs.rising = true
            emitNamedEvent("jump")
            spawnTemplate("dust", entity.x + wall * 0.35, entity.y)
          end
          if hs.rising and not jumpHeld and vy > 4 then
            vy *= 0.45
            hs.rising = false
          end
          if vy <= 0 then hs.rising = false end
          vy = math.max(vy, -21)
          if grounded and not hs.grounded and hs.fall < -9 then
            spawnTemplate("dust", entity.x, entity.y - 0.42)
            emitNamedEvent("land")
          end
          hs.grounded = grounded
          hs.fall = entity.velocityY
          if entity.y < -9 then die(nil) end
          if axis ~= 0 and hs.lock == 0 then hs.facing = axis end
          table.insert(commands, { kind = "move", entityId = role, direction = { x = hs.vx, y = vy } })

          local anim = sliding and "slide" or (not grounded and (vy > 0 and "jump" or "fall") or (math.abs(hs.vx) > 1.2 and "run" or "idle"))
          if anim ~= hs.anim then
            hs.anim = anim
            table.insert(commands, { kind = "playAnimation", entityId = role, clip = anim })
          end
          if hs.hurtFlash > 0 then hs.hurtFlash -= 1 end
          local blink = hs.hurtFlash > 0 and (math.floor(hs.hurtFlash / 4) % 2 == 0)
          table.insert(commands, {
            kind = "setVisual",
            entityId = role,
            visual = { flipX = (sliding and wall or hs.facing) < 0, opacity = blink and 0.35 or 1 },
          })
        end

        if hs.won >= 0 then
          local since = ctx.tick - hs.won
          if since >= 150 and listContains(justPressed, "space") then
            table.insert(commands, { kind = "transition", sceneId = "title" })
          end
        end
        s.roles[role] = hs
      else
        error("Unsupported Kindle role: " .. tostring(role))
      end
    end
  end

  s.held = pressed
  pendingContacts = {}
  return { state = s, commands = commands }
end

return {
  onTriggerEnter = recordContact,
  onTriggerExit = recordContact,
  onContact = recordContact,
  onFixedUpdate = stepKindle,
}
`;
}
