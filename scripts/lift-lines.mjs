// Finds straight lift lines beside each run that stay 45 m clear of every run.
// Run: node scripts/lift-lines.mjs (results are copied into LIFT_DEFS in src/places.js).
import { RUNS, runAt, runTheta } from '../src/world.js';
const ra = {};
function clear(x0,z0,x1,z1){
  const L=Math.hypot(x1-x0,z1-z0); const tx=(x1-x0)/L,tz=(z1-z0)/L; const nx=-tz,nz=tx;
  for(let s=0;s<=L;s+=8){ for(const o of [-45,-22,0,22,45]){ const x=x0+tx*s+nx*o,z=z0+tz*s+nz*o; runAt(x,z,ra); if(ra.mask>0) return false; } }
  // station pads
  for(const [x,z] of [[x0,z0],[x1,z1]]) for(let a=0;a<6.28;a+=0.5) for(const rr of [20,45]){ runAt(x+Math.cos(a)*rr,z+Math.sin(a)*rr,ra); if(ra.mask>0) return false; }
  return true;
}
for (const run of RUNS){
  for (const side of [1,-1]){
    let best=null;
    const rB=Math.min(run.rEnd,3400)-60;
    for(let db=0.03;db<=0.2;db+=0.005){
      const thB=runTheta(run,rB)+side*db;
      for(const rT of [180,230,280,340,420]){
        for(let dt=0.15;dt<=0.9;dt+=0.025){
          const thT=runTheta(run,rT)+side*dt;
          const x0=rB*Math.cos(thB),z0=rB*Math.sin(thB),x1=rT*Math.cos(thT),z1=rT*Math.sin(thT);
          const cost=db*rB+ dt*rT*0.5 + rT*0.4;
          if(best&&cost>=best.cost) continue;
          if(clear(x0,z0,x1,z1)) best={cost,x0:+x0.toFixed(1),z0:+z0.toFixed(1),x1:+x1.toFixed(1),z1:+z1.toFixed(1),db,dt,rT,latB:db*rB};
        }
      }
    }
    console.log(run.id, side, JSON.stringify(best));
  }
}
