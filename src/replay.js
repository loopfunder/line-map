import { desk, readDesk } from './live.js';

export function replaySteps(districts, slots, items) {
  const ids = new Set(slots.map(s => s.id));
  const history = items.filter(r => r && ids.has(r.item_id) && Number.isFinite(Date.parse(r.accepted_at)));
  const steps = [];
  const built = new Set(districts.map(d => d.id));
  const current = new Set(), former = new Set();
  for (const row of history) {
    const id = row.item_id;
    const old = Number.isFinite(Date.parse(row.removed_at));
    (old ? former : current).add(id);
    steps.push({id, row, date: row.accepted_at, old});
    if (old) steps.push({id, row, date: row.removed_at, remove:true});
  }
  for (const id of built) if (!current.has(id)) steps.push({id, row:{}, date:null});
  const time = e => e.date ? Date.parse(e.date) : former.has(e.id) ? Infinity : -Infinity;
  // Desk timestamps may carry microseconds beyond Date.parse's milliseconds.
  const fraction = step => (step.date?.match(/\.(\d+)/)?.[1] ?? '').padEnd(9, '0');
  steps.sort((a, b) => time(a) - time(b) || fraction(a).localeCompare(fraction(b)) || a.id.localeCompare(b.id));
  // The desk may already know an acceptance that Pages has yet to publish.
  // Give its outline a frame before restoring today's published geometry.
  if ([...current].some(id => !built.has(id))) {
    const latest = steps.findLast(step => step.date);
    steps.push({present:true, date:latest?.date});
  }
  return {
    steps, duration: Math.min(40000, steps.length * 250),
    frame(position) {
      const active = new Map();
      for (const step of steps.slice(0, position)) {
        if (step.present) continue;
        if (!step.remove) active.set(step.id, step);
        else if (active.get(step.id)?.row === step.row) active.delete(step.id);
      }
      const end = position === steps.length;
      const visible = end ? districts : districts.filter(d => active.has(d.id) && !active.get(d.id).old);
      const outlines = end ? [] : [...active.values()].filter(s => s.old || !built.has(s.id)).map(s => s.id);
      return {districts:visible, outlines, end, count:visible.length + outlines.length, step:steps[position - 1]};
    },
  };
}

export function playback({world, draw, mode, reduced}) {
  const get = id => document.getElementById(id);
  const bar = get('scrubber'), play = get('play'), speed = get('speed');
  let request, plan, frame, position, playing, clock, last, active = false, generation = 0;
  const format = new Intl.DateTimeFormat('en', {dateStyle:'medium', timeStyle:'short', timeZone:'UTC'});
  function pause() {
    playing = false;
    cancelAnimationFrame(frame);
    play.textContent = plan?.steps.length && position === plan.steps.length ? 'Play again' : 'Play';
  }
  function seek(n, animate = false) {
    position = n;
    bar.value = n;
    const f = plan.frame(n), step = f.step;
    if (f.end) {
      f.districts = world().districts;
      f.count = f.districts.length;
    }
    const date = step?.date ? format.format(Date.parse(step.date)) + ' UTC' : n ? 'Date unrecorded' : 'Before the first placement';
    const label = step && !step.present ? step.id + (step.remove ? ' removed' : ' placed') : '';
    const text = [date, f.count + (f.count === 1 ? ' district' : ' districts'), label, f.end && 'Present day'].filter(Boolean).join(' · ');
    get('replay-status').textContent = text;
    bar.setAttribute('aria-valuetext', text);
    draw(f, animate);
  }
  function tick(t) {
    if (!playing) return;
    clock += (t - last) * Number(speed.value);
    last = t;
    const next = Math.min(plan.steps.length, Math.floor(clock * plan.steps.length / plan.duration));
    if (next !== position) seek(next, true);
    if (next === plan.steps.length) pause();
    else frame = requestAnimationFrame(tick);
  }
  play.onclick = () => {
    if (playing) return pause();
    if (!plan?.steps.length) return;
    if (position === plan.steps.length) seek(0);
    clock = position * plan.duration / plan.steps.length;
    last = performance.now();
    playing = true;
    play.textContent = 'Pause';
    frame = requestAnimationFrame(tick);
  };
  bar.oninput = () => { seek(bar.valueAsNumber); pause(); };
  async function sync(focus = false) {
    const enabled = new URL(location.href).searchParams.get('replay') === '1';
    if (enabled === active) return;
    const turn = ++generation;
    active = enabled;
    plan = null;
    pause();
    get('replay-panel').hidden = !active;
    get('replay-link').hidden = active;
    mode(active);
    if (focus) get(active ? 'back-live' : 'replay-link').focus({preventScroll:true});
    if (!active) { draw(null); return; }
    bar.disabled = play.disabled = true;
    get('replay-status').textContent = 'Opening history…';
    draw({districts:[], outlines:[], count:0});
    request ??= readDesk(desk('timeline'), AbortSignal.timeout(8000)).catch(() => null);
    const history = await request;
    if (turn !== generation) return;
    const {districts, slots} = world();
    const items = history?.project === 'line-map' && Array.isArray(history.items) ? history.items : [];
    get('replay-source').textContent = history?.truncated ? 'Partial history' : items.length ? '' : 'Published order · dates unavailable';
    plan = replaySteps(districts, slots, items);
    bar.max = plan.steps.length;
    bar.disabled = play.disabled = !plan.steps.length;
    seek(0);
    if (!document.hidden && !reduced.matches && plan.steps.length) play.click();
  }
  function change(enabled) {
    const url = new URL(location.href);
    if (enabled) { url.searchParams.set('replay','1'); url.hash = ''; }
    else url.searchParams.delete('replay');
    history.pushState(null, '', url);
    void sync(true);
  }
  get('replay-link').onclick = e => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault(); change(true);
  };
  get('back-live').onclick = () => change(false);
  addEventListener('popstate', () => void sync());
  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
  reduced.addEventListener('change', () => { if (reduced.matches) pause(); });
  return {sync, updateEnd() {
    if (active && plan && position === plan.steps.length) seek(position);
  }};
}
