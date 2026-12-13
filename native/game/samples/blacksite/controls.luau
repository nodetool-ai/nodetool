-- Only the simulation can assign an owner. Unclaimed slots never send input.
return function(ctx)
  local s = ctx.state or {}
  if not ctx.player then
    return { state = {}, commands = ctx.array() }
  end
  local a = ctx.input.actions or {}
  local look = ctx.input.look or {}
  s.yaw = ((s.yaw or 0) + (look.x or 0) * 0.0025 + math.pi) % (2 * math.pi) - math.pi
  s.pitch = math.clamp((s.pitch or 0) - (look.y or 0) * 0.0025, -1.3, 1.3)
  local command = { kind = "emit", name = "control", entityId = "match", data = {
    index = ctx.props.index, owner = ctx.player.playerId, yaw = s.yaw, pitch = s.pitch,
    fire = a.fire or false, reload = a.reload or false, start = a.start and not s.held or false,
  } }
  s.held = a.start or false
  return { state = s, commands = { command } }
end
