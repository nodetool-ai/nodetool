import { readFile } from 'node:fs/promises';
export async function scenarios() {
  const course=JSON.parse(await readFile(new URL('./course.json',import.meta.url),'utf8'));
  const hierarchy=structuredClone(course); hierarchy.id='hierarchy'; hierarchy.title='Large hierarchy';
  for(let i=0;i<1000;++i) { hierarchy.scenes[0].entities.push({id:`node-${i}`,...(i?{parentId:`node-${i-1}`}:{})}); }
  const queries=structuredClone(course); queries.id='queries'; queries.title='Script queries';
  queries.scripts=[{id:'query',source:"i=>({state:{found:!!i.world.get('floor')},commands:[{kind:'query',queryId:'ray',origin:[0,3,0],direction:[0,-1,0],maxDistance:10}]})"}];
  for(let i=0;i<16;++i) { queries.scenes[0].entities.push({id:`query-${i}`,behaviors:[{id:'query',scriptId:'query'}]}); }
  const churn=structuredClone(course); churn.id='churn'; churn.title='Spawn and lifetime churn';
  churn.scripts=[{id:'spawn',source:"i=>({commands:[{kind:'spawn',entity:{id:'spawn-'+i.tick,gameplay:{lifetimeTicks:4}}}]})"}];
  churn.scenes[0].entities.push({id:'spawner',behaviors:[{id:'spawn',scriptId:'spawn'}]});
  const script_compute=structuredClone(course); script_compute.id='script_compute'; script_compute.title='Script compute steering';
  script_compute.scripts=[{id:'steer',source:"i=>{const st=i.state&&typeof i.state.vx==='number'?i.state:{vx:0,vy:0,vz:0,rng:12345};let vx=st.vx,vy=st.vy,vz=st.vz,rng=st.rng,fx=0,fy=0,fz=0;const cos=Math.cos,sin=Math.sin,sqrt=Math.sqrt;for(let k=0;k<64;++k){rng=(1664525*rng+1013904223)%4294967296;const ang=(rng*2.3283064365386963e-10)*6.283185307179586+k*0.09817477042468103;const nx=cos(ang)*(1+(k%7)*0.25),ny=sin(ang*0.5)*0.5,nz=sin(ang)*(1+(k%5)*0.25);const dx=vx-nx,dy=vy-ny,dz=vz-nz;const w=1/sqrt(dx*dx+dy*dy+dz*dz+0.01)+(vx*nx+vy*ny+vz*nz)*0.001;fx+=dx*w;fy+=dy*w;fz+=dz*w;}vx=(vx+fx*0.016)*0.96;vy=(vy+fy*0.016)*0.96;vz=(vz+fz*0.016)*0.96;return {state:{vx,vy,vz,rng},commands:[{kind:'setVelocity',velocity:[vx,vy,vz]}]};}"}];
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
