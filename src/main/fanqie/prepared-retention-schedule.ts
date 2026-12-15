const dayMs=24*60*60*1000;
const hourMs=60*60*1000;
const beijingOffsetMs=8*60*60*1000;

/** Beijing midnight is 16:00 UTC; the offset is stable for current dates. */
export function msUntilNextBeijingMidnight(now=Date.now()) {
  const next=(Math.floor((now+beijingOffsetMs)/dayMs)+1)*dayMs-beijingOffsetMs;
  return next-now;
}
function beijingDay(now:number){return new Date(now+beijingOffsetMs).toISOString().slice(0,10);}

type ScheduleClock={
  now:()=>number;
  immediate:typeof setImmediate;
  clearImmediate:typeof clearImmediate;
  timeout:typeof setTimeout;
  clearTimeout:typeof clearTimeout;
  interval:typeof setInterval;
  clearInterval:typeof clearInterval;
  onResume?:(callback:()=>void)=>()=>void;
};

/** Sweep at startup, hourly, at Beijing midnight, and after Windows resumes. */
export function schedulePreparedRetention(run:()=>void|Promise<void>,override:Partial<ScheduleClock>={}):()=>void {
  const clock:ScheduleClock={now:Date.now,immediate:setImmediate,clearImmediate,
    timeout:setTimeout,clearTimeout,interval:setInterval,clearInterval,...override};
  let stopped=false,queued=false,inFlight:Promise<void>|undefined;
  let lastMidnightDay=beijingDay(clock.now());
  let lastStartedAt=clock.now();
  const trigger=()=>{
    if(stopped)return;
    if(inFlight){queued=true;return;}
    lastStartedAt=clock.now();
    inFlight=Promise.resolve().then(run).then(()=>{},()=>{}).finally(()=>{
      inFlight=undefined;
      if(queued&&!stopped){queued=false;trigger();}
    });
  };
  let midnightTimer:ReturnType<typeof setTimeout>;
  const checkDue=()=>{
    if(stopped)return;
    const now=clock.now();
    const day=beijingDay(now);
    const midnight=day!==lastMidnightDay;
    lastMidnightDay=day;
    if(midnight||now<lastStartedAt||now-lastStartedAt>=hourMs)trigger();
  };
  const atMidnight=()=>{if(stopped)return;checkDue();armMidnight();};
  const armMidnight=()=>{
    midnightTimer=clock.timeout(atMidnight,msUntilNextBeijingMidnight(clock.now()));
    midnightTimer.unref();
  };
  const startup=clock.immediate(trigger);
  startup.unref();
  armMidnight();
  const unsubscribe=clock.onResume?.(()=>{
    lastMidnightDay=beijingDay(clock.now());
    trigger();
  });
  const heartbeat=clock.interval(checkDue,30_000);
  heartbeat.unref();
  return()=>{stopped=true;queued=false;clock.clearImmediate(startup);
    clock.clearTimeout(midnightTimer);clock.clearInterval(heartbeat);unsubscribe?.();};
}
