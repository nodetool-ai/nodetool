import { readFile } from 'node:fs/promises';
export async function scenarios() {
  const course=JSON.parse(await readFile(new URL('./course.json',import.meta.url),'utf8'));
  const hierarchy=structuredClone(course); hierarchy.id='hierarchy'; hierarchy.title='Large hierarchy';
  for(let i=0;i<1000;++i) { hierarchy.scenes[0].entities.push({id:`node-${i}`,...(i?{parentId:`node-${i-1}`}:{})}); }
  const queries=structuredClone(course); queries.id='queries'; queries.title='Script queries';
  queries.scripts=[{id:'query',language:'luau',source:"return function(ctx) return { state = { found = ctx.world.get('floor') ~= nil }, commands = { { kind = 'query', queryId = 'ray', origin = { 0, 3, 0 }, direction = { 0, -1, 0 }, maxDistance = 10 } } } end"}];
  for(let i=0;i<16;++i) { queries.scenes[0].entities.push({id:`query-${i}`,behaviors:[{id:'query',scriptId:'query'}]}); }
  const churn=structuredClone(course); churn.id='churn'; churn.title='Spawn and lifetime churn';
  churn.scripts=[{id:'spawn',language:'luau',source:"return function(ctx) return { commands = { { kind = 'spawn', entity = { id = 'spawn-' .. tostring(ctx.tick), gameplay = { lifetimeTicks = 4 } } } } } end"}];
  churn.scenes[0].entities.push({id:'spawner',behaviors:[{id:'spawn',scriptId:'spawn'}]});
  const script_compute=structuredClone(course); script_compute.id='script_compute'; script_compute.title='Script compute steering';
  script_compute.scripts=[{id:'steer',language:'luau',source:"local cos = math.cos\nlocal sin = math.sin\nlocal sqrt = math.sqrt\nreturn function(ctx)\n  local st = ctx.state\n  local vx, vy, vz, rng = 0, 0, 0, 12345\n  if type(st) == 'table' and type(st.vx) == 'number' then\n    vx, vy, vz, rng = st.vx, st.vy, st.vz, st.rng\n  end\n  local fx, fy, fz = 0, 0, 0\n  for k = 0, 63 do\n    rng = (1664525 * rng + 1013904223) % 4294967296\n    local ang = (rng * 2.3283064365386963e-10) * 6.283185307179586 + k * 0.09817477042468103\n    local nx = cos(ang) * (1 + (k % 7) * 0.25)\n    local ny = sin(ang * 0.5) * 0.5\n    local nz = sin(ang) * (1 + (k % 5) * 0.25)\n    local dx = vx - nx\n    local dy = vy - ny\n    local dz = vz - nz\n    local w = 1 / sqrt(dx * dx + dy * dy + dz * dz + 0.01) + (vx * nx + vy * ny + vz * nz) * 0.001\n    fx += dx * w\n    fy += dy * w\n    fz += dz * w\n  end\n  vx = (vx + fx * 0.016) * 0.96\n  vy = (vy + fy * 0.016) * 0.96\n  vz = (vz + fz * 0.016) * 0.96\n  return { state = { vx = vx, vy = vy, vz = vz, rng = rng }, commands = { { kind = 'setVelocity', velocity = { vx, vy, vz } } } }\nend"}];
  for(let i=0;i<500;++i) {
    script_compute.scenes[0].entities.push({
      id:`steer-${i}`,
      body:{type:'kinematic'},
      collider:{shape:'sphere',radius:0.2},
      transform:{position:[(i%25)*4-48,10,Math.floor(i/25)*4-38]},
      behaviors:[{id:'steer',scriptId:'steer'}],
    });
  }
  return {course,hierarchy,queries,churn,script_compute};
}
