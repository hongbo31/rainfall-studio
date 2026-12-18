const dayMs=24*60*60*1000;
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
};

/** Run once after Core is ready, then at each Beijing midnight. */
export function schedulePreparedRetention(run:()=>void|Promise<void>,override:Partial<ScheduleClock>={}):()=>void {
  const clock:ScheduleClock={now:Date.now,immediate:setImmediate,clearImmediate,
    timeout:setTimeout,clearTimeout,interval:setInterval,clearInterval,...override};
  let stopped=false,queued=false,inFlight:Promise<void>|undefined;
  let lastMidnightDay=beijingDay(clock.now());
  const trigger=()=>{
    if(stopped)return;
    if(inFlight){queued=true;return;}
    inFlight=Promise.resolve().then(run).then(()=>{},()=>{}).finally(()=>{
      inFlight=undefined;
      if(queued&&!stopped){queued=false;trigger();}
    });
  };
  let midnightTimer:ReturnType<typeof setTimeout>;
  const checkMidnight=()=>{
    if(stopped)return;
    const day=beijingDay(clock.now());
    if(day>lastMidnightDay){lastMidnightDay=day;trigger();}
  };
  const atMidnight=()=>{if(stopped)return;checkMidnight();armMidnight();};
  const armMidnight=()=>{
    midnightTimer=clock.timeout(atMidnight,msUntilNextBeijingMidnight(clock.now()));
    midnightTimer.unref();
  };
  const startup=clock.immediate(trigger);
  startup.unref();
  armMidnight();
  // Wall-clock heartbeat covers Windows sleep and clock corrections when a long
  // timeout does not fire promptly after the machine wakes.
  const heartbeat=clock.interval(checkMidnight,30_000);
  heartbeat.unref();
  return()=>{stopped=true;queued=false;clock.clearImmediate(startup);
    clock.clearTimeout(midnightTimer);clock.clearInterval(heartbeat);};
}
