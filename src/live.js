// Activity describes a slot. Only the published index supplies its railway geometry.
export const desk = action => new URL('https://loopfunder.com/api/desk?' + new URLSearchParams({ action, project: 'line-map' }));
export const claimUrl = id => 'https://loopfunder.com/help-build/line-map?claim=' + encodeURIComponent(id);
export const interval = 15_000;
export const handle = text => typeof text === 'string' && /^[~@]?[a-z0-9][a-z0-9-]{0,38}$/i.test(text) && text !== 'unknown' ? text : '';
const states = new Set(['claimed', 'submitted', 'checked', 'agreeing']);
const idOK = id => typeof id === 'string' && /^d\d{3}$/.test(id);
const review = {submitted:'Submitted', checked:'Awaiting review', agreeing:'Gathering agreement'};
export const stateLabel = row => row?.state === 'accepted' ? 'Awaiting published tracks'
  : row?.state === 'claimed' ? 'Claimed' + (row.handle ? ' by ' + row.handle : '')
  : row ? ['Being checked', review[row.state], row.handle].filter(Boolean).join(' · ') : 'Open district';

export class LiveMap {
  live = new Map();
  accepted = new Map();
  removed = new Map();
  observed = new Map();
  cursor = null;
  lastPublished = new Map();
  seq = -1;
  publish(index, now = Date.now()) {
    const before = new Map(this.index?.districts.map(d => [d.id, d]));
    const current = new Map(index.districts.map(d => [d.id, d]));
    const removedBefore = new Set(this.removed.keys());
    for (const [id, old] of this.removed) {
      if (!current.has(id) || (this.accepted.has(id) && JSON.stringify(current.get(id)) !== old)) this.removed.delete(id);
    }
    for (const id of before.keys()) {
      if (!current.has(id)) {
        this.observed.delete(id);
        if (!removedBefore.has(id)) this.accepted.delete(id);
      }
    }
    if (this.index && !this.index.fallback && !index.fallback) {
      for (const [id, district] of current) {
        if (!before.has(id) || JSON.stringify(before.get(id)) !== JSON.stringify(district)) this.observed.set(id, now);
      }
    }
    this.index = index;
  }
  activity(page) {
    if (typeof page?.cursor !== 'string' || !Array.isArray(page.live) || !Array.isArray(page.events)) throw Error('Invalid activity');
    const live = new Map();
    for (const row of page.live) {
      if (row && idOK(row.item_id) && states.has(row.state))
        live.set(row.item_id, {state: row.state, handle: handle(row.handle), since: row.since});
    }
    const current = new Map(this.index?.districts.map(d => [d.id, d]));
    const firstPage = this.cursor === null;
    const retired = new Map();
    for (const event of page.events) {
      if (!Number.isSafeInteger(event?.seq) || event.seq <= this.seq) continue;
      this.seq = event.seq;
      const id = event.item_id;
      if (!idOK(id)) continue;
      if (event.kind === 'removed') {
        this.accepted.delete(id);
        this.observed.delete(id);
        retired.set(id, handle(event.handle));
        // Independent clocks: Pages might already contain the next installation.
        this.removed.set(id, JSON.stringify(this.lastPublished.get(id) ?? current.get(id)));
      } else if (event.kind === 'accepted') {
        const by = handle(event.handle);
        this.accepted.set(id, {state:'accepted', handle:by, at:event.at});
        if (!this.removed.has(id)) continue;
        const publishedBy = handle(current.get(id)?.author);
        const knownOldCredit = publishedBy && publishedBy === retired.get(id) && publishedBy !== by;
        const bootstrapReplacement = firstPage && retired.has(id) && !knownOldCredit;
        if (bootstrapReplacement || JSON.stringify(current.get(id)) !== this.removed.get(id)) this.removed.delete(id);
      }
    }
    this.lastPublished = current;
    this.live = live;
    this.cursor = page.cursor;
  }
  districts() { return this.index.districts.filter(d => !this.removed.has(d.id)); }
  marker(id) { return this.live.get(id) ?? this.accepted.get(id); }
}

export async function readDesk(url, signal) {
  const response = await fetch(url, {credentials:'omit', cache:'no-cache', signal});
  if (!response.ok) throw Error('Desk unavailable');
  return response.json();
}

// Each source has its own clock. A stalled desk cannot delay the local railway.
export function poll(read, failed, schedule = setTimeout, cancel = clearTimeout) {
  let active = false, timer, controller, delay = interval;
  async function run() {
    const request = new AbortController();
    controller = request;
    try {
      await read(AbortSignal.any([request.signal, AbortSignal.timeout(8000)]), request.signal);
      delay = interval;
    } catch {
      if (request.signal.aborted) return;
      failed();
      delay = Math.min(240_000, delay * 2);
    } finally {
      if (controller === request && active) timer = schedule(run, delay);
    }
  }
  return enabled => {
    if (enabled === active) return;
    active = enabled;
    cancel(timer);
    controller?.abort();
    controller = null;
    if (enabled) void run();
  };
}

export function relative(at, now = Date.now()) {
  const age = Math.max(0, (now - new Date(at).getTime()) / 1000);
  if (!Number.isFinite(age)) return 'Time unrecorded';
  if (age < 60) return 'Just now';
  if (age < 3600) return Math.floor(age / 60) + 'm ago';
  if (age < 86400) return Math.floor(age / 3600) + 'h ago';
  return Math.floor(age / 86400) + 'd ago';
}
