// Runs the worker's repeating jobs. A job never overlaps itself, and a failure is logged, not fatal.
import { localParts } from '@tracker/core';

export function every(ms, name, job, { log = console } = {}) {
  let timer;
  let stopped = false;
  let running = Promise.resolve();
  let failing = false;
  const tick = () => {
    running = (async () => {
      try {
        await job();
        failing = false;
      } catch (err) {
        if (!failing) log.error(`[${name}] ${err.message}`); // once per outage, not every second
        failing = true;
      }
      if (!stopped) timer = setTimeout(tick, ms);
    })();
  };
  tick();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await running;
  };
}

/** Wraps a job so it runs once per day (in `tz`), at the first tick of a new day and at start. */
export function oncePerDay(job, tz) {
  let last = null;
  return async () => {
    const { date } = localParts(new Date(), tz);
    if (date === last) return;
    await job();
    last = date;
  };
}
