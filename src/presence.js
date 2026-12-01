import { handle } from './live.js';

export function presence({bounds, change, load = () => import('https://loopfunder.com/js/world-presence.js'), now = Date.now, unavailable = () => {}}) {
  let generation = 0, wanted = false, channel, last = -Infinity, pending, timer, queue = Promise.resolve();
  function point(raw) {
    if (!Number.isFinite(raw?.x) || !Number.isFinite(raw.y)) return null;
    const {width, height, slots} = bounds();
    const p = {x:Math.max(0, Math.min(width, raw.x)), y:Math.max(0, Math.min(height, raw.y))};
    if (slots.has(raw.slot)) p.slot = raw.slot;
    return p;
  }
  function leave() {
    try { return Promise.resolve(channel?.leave()).catch(() => {}); } catch {}
  }
  function flush() {
    clearTimeout(timer);
    if (!pending || !channel) return;
    const wait = 200 - (now() - last);
    if (wait > 0) {
      timer = setTimeout(flush, wait);
      return;
    }
    last = now();
    try { Promise.resolve(channel.move(pending)).catch(() => {}); } catch {}
  }
  function move(raw) {
    pending = point(raw);
    flush();
  }
  return {
    move,
    enable(enabled) {
      if (wanted === enabled) return queue;
      wanted = enabled;
      const turn = ++generation;
      clearTimeout(timer);
      const leaving = leave();
      channel = null;
      last = -Infinity;
      change([], 0);
      queue = queue.then(async () => {
        await leaving;
        if (!enabled || generation !== turn) return;
        try {
          const api = await load();
          if (generation !== turn) return;
          const joined = await api.join('line-map', {initialPoint:pending, onChange(state) {
            if (generation !== turn) return;
            if (state?.enabled === false) { change([], 0); unavailable(); return; }
            if (!Array.isArray(state?.visitors)) return;
            const peers = [];
            for (const raw of state.visitors.slice(0, 100)) {
              const p = point(raw);
              if (p && (!state.selfKey || raw.key !== state.selfKey)) peers.push({...p, label:handle(raw.handle) || 'a visitor'});
              if (peers.length === 50) break;
            }
            change(peers, Number.isSafeInteger(state.count) && state.count >= 0 ? state.count : peers.length + 1);
          }});
          if (joined?.active === false || joined === false) {
            if (generation === turn) unavailable();
            return;
          }
          channel = joined?.move ? joined : api;
          if (generation !== turn) { await leave(); channel = null; }
          else if (pending) move(pending);
        } catch { if (generation === turn) unavailable(); }
      });
      return queue;
    },
  };
}
