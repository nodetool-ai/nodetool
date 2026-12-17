-- Simulation only. The client turns position, facing and action ticks into poses.
local lobby, countdown, live, interval, podium = 0, 1, 2, 3, 4
local awards = {10, 7, 5, 3, 2, 1}
local function id(i)
  return "player_" .. i
end

local function reset(f)
  f.hp, f.ammo, f.reload, f.cooldown = 100, 18, 0, 0
  f.shield, f.respawn, f.focus, f.ready = 60, 0, 0, 0
  f.shot, f.hit = 0, 0
end

local function newCup()
  local s = { replicated = { match = {
    phase = lobby, round = 1, limit = 5, left = 0, host = 0, feed = 0, killer = 0, victim = 0,
  } } }
  for i = 1, 6 do
    local f = { yaw = 0, pitch = 0, frags = 0, deaths = 0, total = 0, lost = 0,
      points = 0, rank = i, shot = 0, hit = 0, endX = 0, endY = 0, endZ = 0, impact = 0 }
    reset(f)
    s.replicated[id(i)] = f
  end
  return s
end

-- Segment against the authored axis-aligned arena colliders. Also used for bot sight.
local function trace(boxes, x, y, z, dx, dy, dz, sightOnly)
  local fraction = 1
  local ix = 1 / (dx == 0 and 0.000001 or dx)
  local iy = 1 / (dy == 0 and 0.000001 or dy)
  local iz = 1 / (dz == 0 and 0.000001 or dz)
  for _, b in ipairs(boxes) do
    local a, c = (b[1] - x) * ix, (b[4] - x) * ix
    local d, e = (b[3] - z) * iz, (b[6] - z) * iz
    local lo = math.max(0, math.min(a,c), math.min(d,e))
    local hi = math.min(fraction, math.max(a,c), math.max(d,e))
    if lo < hi then
      local u, v = (b[2] - y) * iy, (b[5] - y) * iy
      if math.max(lo, math.min(u,v)) < math.min(hi, math.max(u,v)) then
        if sightOnly then return 0 end
        fraction = math.max(lo, math.min(u,v))
      end
    end
  end
  return fraction
end

local function clear(boxes, x, y, z, dx, dy, dz)
  return trace(boxes, x, y, z, dx, dy, dz, true) == 1
end

local function safeSpawn(props, players, positions, i)
  local best, score = 1, -1
  for k, p in ipairs(props.spawns) do
    local nearest = 10000
    for j, q in ipairs(positions) do
      if i ~= j and players[j].hp > 0 then
        local x, z = q[1]-p[1], q[3]-p[3]
        local d = x*x + z*z
        if not clear(props.boxes, p[1], p[2]+0.5, p[3], x, 0, z) then d *= 1.8 end
        nearest = math.min(nearest, d)
      end
    end
    if nearest > score then best, score = k, nearest end
  end
  return props.spawns[best]
end

local function place(commands, i, p)
  table.insert(commands, {kind="setPosition", entityId=id(i), position={p[1],p[2],p[3]}})
  table.insert(commands, {kind="setVelocity", entityId=id(i), velocity={0,0,0}})
end

local function bot(ctx, players, positions, i, round, commands)
  local f, p, tick = players[i], positions[i], ctx.tick
  if (tick + i) % 8 == 0 or (f.focus > 0 and players[f.focus].hp == 0) then
    local target, best = 0, 100000
    for j, q in ipairs(positions) do
      if j ~= i and players[j].hp > 0 and players[j].shield == 0 then
        local x, y, z = q[1]-p[1], q[2]-p[2]-0.45, q[3]-p[3]
        local cost = (x*x + z*z) * (f.focus == j and 0.64 or 1)
        if cost < best and clear(ctx.props.boxes, p[1],p[2]+0.65,p[3],x,y,z) then
          best, target = cost, j
        end
      end
    end
    if target ~= f.focus then
      f.focus, f.ready = target, tick + 25 + i*2 - round*4
    end
  end
  local q = positions[f.focus] or ctx.props.spawns[1 + (i*3 + math.floor(tick/135)) % 11]
  local x, z = q[1]-p[1], q[3]-p[3]
  local dist = math.max(0.01, math.sqrt(x*x + z*z))
  local error = (0.105 - 0.018*round) * math.sin(tick*0.102 + i*9)
  local delta = (math.atan2(x,-z) + error - f.yaw + math.pi) % (2*math.pi) - math.pi
  f.yaw += math.clamp(delta, -0.095, 0.095)
  f.pitch += math.clamp(math.atan2(q[2]-p[2]-0.45, dist) - f.pitch, -0.06, 0.06)
  local side = math.sin(tick * (0.038 + i*0.002) + i*4)
  local advance = f.focus == 0 and 0.88 or math.clamp((dist - 8 - i%3)*0.18,-0.65,0.8)
  local mx, mz = (advance*x - side*z)/dist, (advance*z + side*x)/dist
  local speed = math.max(1, math.sqrt(mx*mx + mz*mz))
  table.insert(commands, {kind="move", entityId=id(i), direction={mx/speed,0,mz/speed},
    jump=(tick + i*41) % (171 + 11*i) == 0})
  return f.focus > 0 and math.abs(delta) < 0.065 and tick >= f.ready and (tick+i*23)%66 < 43
end

local function fire(ctx, players, positions, i, m)
  local f, p = players[i], positions[i]
  f.shot, f.cooldown, f.ammo, f.shield = ctx.tick, 7, f.ammo-1, 0
  local dx, dz = math.sin(f.yaw), -math.cos(f.yaw)
  local slope, target = math.tan(f.pitch), 0
  local nearest = 80 * trace(ctx.props.boxes, p[1],p[2]+0.65,p[3], dx*80,slope*80,dz*80, false)
  for j, q in ipairs(positions) do
    if j ~= i and players[j].hp > 0 and players[j].shield == 0 then
      local x, z = q[1]-p[1], q[3]-p[3]
      local along, across = x*dx + z*dz, x*dz - z*dx
      local height = p[2]+0.65 + slope*along - q[2]
      if along > 0 and along < nearest and math.abs(across) < 0.36 and math.abs(height) < 0.9 then
        nearest, target = along, j
      end
    end
  end
  f.endX, f.endY, f.endZ = p[1]+dx*nearest, p[2]+0.65+slope*nearest, p[3]+dz*nearest
  f.impact = target > 0 and 2 or (nearest < 80 and 1 or 0)
  if target == 0 then return end
  f.hit = ctx.tick
  local victim = players[target]
  victim.hp -= 25
  if victim.hp == 0 then
    victim.respawn, victim.deaths, victim.lost = 120, victim.deaths+1, victim.lost+1
    f.frags, f.total = f.frags+1, f.total+1
    m.killer, m.victim, m.feed = i, target, ctx.tick
  end
end

local function rank(players, final)
  for i, f in ipairs(players) do
    local place = 1
    for j, g in ipairs(players) do
      local a, b = f.frags, g.frags
      local c, d = f.deaths, g.deaths
      if final then
        a, b = f.points*100 + f.total, g.points*100 + g.total
        c, d = f.lost, g.lost
      end
      if b > a or (b == a and (d < c or (d == c and j < i))) then place += 1 end
    end
    f.rank = place
  end
end

return function(ctx)
  local s = ctx.state
  if not s or not s.replicated then s = newCup() end
  local m, inputs, commands = s.replicated.match, {}, ctx.array()
  local host = 0
  for _, ev in ipairs(ctx.events) do
    if ev.name == "control" then
      local i = ev.data.index
      inputs[i] = ev.data
      if host == 0 or i < host then host = i end
    end
  end
  if inputs[m.host] then host = m.host end
  if host == 0 and m.phase ~= lobby then
    s = newCup()
    m = s.replicated.match
  end
  local start = inputs[host] and inputs[host].start
  if m.phase == podium and start then
    s = newCup()
    m = s.replicated.match
  end
  m.host = host
  local players, positions = {}, {}
  for i = 1, 6 do
    players[i] = s.replicated[id(i)]
    positions[i] = ctx.world.get(id(i)).transform.position
    if inputs[i] then
      players[i].yaw, players[i].pitch = inputs[i].yaw, inputs[i].pitch
    end
  end
  -- Never credit an arriving human with the previous occupant's frags.
  for i, f in ipairs(players) do
    local owner = inputs[i] and inputs[i].owner or 0
    if owner ~= (f.owner or 0) and m.phase ~= interval and m.phase ~= podium then
      f.owner, f.frags, f.deaths, f.points, f.total, f.lost = owner, 0, 0, 0, 0, 0
      reset(f)
      if m.phase == live then
        local p = safeSpawn(ctx.props, players, positions, i)
        place(commands, i, p)
        positions[i] = p
      end
    end
  end
  if m.left > 0 then m.left -= 1 end
  if (m.phase == lobby and start) or (m.phase == interval and m.left == 0) then
    if m.phase == interval then m.round += 1 end
    m.phase, m.left, m.limit, m.feed = countdown, 180, 3 + 2*m.round, 0
    for i, f in ipairs(players) do
      reset(f)
      f.frags, f.deaths, f.rank = 0, 0, i
      place(commands, i, ctx.props.spawns[1 + (i-1 + (m.round-1)*2) % 6])
    end
  elseif m.phase == countdown and m.left == 0 then
    m.phase, m.left = live, 5400
  end
  local finish = m.left == 0
  for i, f in ipairs(players) do
    if m.phase ~= live or f.hp == 0 then
      table.insert(commands, {kind="move", entityId=id(i), direction={0,0,0}})
      if m.phase == live then
        f.respawn -= 1
        if f.respawn <= 0 then
          local p = safeSpawn(ctx.props, players, positions, i)
          place(commands, i, p)
          positions[i] = p
          reset(f)
        end
      end
    elseif not finish then
      f.shield = math.max(0, f.shield-1)
      f.cooldown = math.max(0, f.cooldown-1)
      if f.reload > 0 then
        f.reload -= 1
        if f.reload == 0 then f.ammo = 18 end
      end
      local control = inputs[i]
      local shooting
      if control then shooting = control.fire
      else shooting = bot(ctx, players, positions, i, m.round, commands) end
      if f.reload == 0 and (f.ammo == 0 or (control and control.reload and f.ammo < 18)) then
        f.reload = 72
      elseif shooting and f.cooldown == 0 and f.reload == 0 then
        fire(ctx, players, positions, i, m)
        if f.frags >= m.limit then finish = true end
      end
    end
  end
  if m.phase == live then
    rank(players, false)
    if finish then
      for _, f in ipairs(players) do f.points += awards[f.rank] end
      m.phase, m.left = interval, 420
      if m.round == 3 then
        m.phase, m.left = podium, 0
        rank(players, true)
      end
    end
  end
  return {state=s, commands=commands}
end
