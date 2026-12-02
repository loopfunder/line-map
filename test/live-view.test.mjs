import assert from 'node:assert/strict';
import test from 'node:test';
import { loadNetwork } from '../src/main.js';
import { sampleCity, sampleDistricts } from '../src/samples.js';

test('a failed index refresh preserves the last published map and its open slots', async () => {
  const published = { city: sampleCity, districts: sampleDistricts.slice(0, 1), fallback: false };
  const refreshed = await loadNetwork(async () => { throw new Error('offline'); }, published);
  assert.equal(refreshed, published);
});

import { LiveMap, poll, relative, stateLabel } from '../src/live.js';
import { replaySteps } from '../src/replay.js';
import { presence } from '../src/presence.js';
import activity from './fixtures/line-activity.json' with {type:'json'};
import timeline from './fixtures/line-timeline.json' with {type:'json'};

const id = 'd007', district = {...sampleDistricts[0], id};
const published = districts => ({city:sampleCity, districts, fallback:false});
const live = state => ({item_id:id, state, handle:'~ada', since:activity.now});
const event = (seq, kind) => ({seq, kind, item_id:id, at:activity.now, handle:'~ada'});
const page = (live, events) => ({now:activity.now, cursor:'cursor-'+(events.at(-1)?.seq ?? 0), live, events});

test('claimed, checking, released and rejected slots follow each live snapshot', () => {
  const world = new LiveMap();
  world.publish(published([]));
  for (const [seq, stop] of [[1,'released'], [8,'rejected']]) {
    world.activity(page([live('claimed')],[event(seq,'claimed')]));
    assert.equal(stateLabel(world.marker(id)), 'Claimed by ~ada');
    for (const state of ['submitted','checked','agreeing']) {
      world.activity(page([live(state)],[]));
      assert.match(stateLabel(world.marker(id)), /^Being checked · .+ · ~ada$/);
    }
    world.activity(page([],[event(seq+2,stop)]));
    assert.equal(world.marker(id), undefined);
  }
});

test('acceptance waits for Pages, removal hides stale railways, a replacement needs fresh art', () => {
  const world = new LiveMap();
  world.publish(published([]));
  world.activity(page([live('claimed')], [event(1,'claimed')]));
  world.activity(page([live('submitted')], [event(2,'submitted')]));
  world.activity(page([], [event(3,'accepted')]));
  assert.equal(stateLabel(world.marker(id)), 'Awaiting published tracks');
  assert.deepEqual(world.districts(), []);
  world.publish(published([district]), 100);
  assert.equal(world.observed.get(id),100);
  world.activity(page([], [event(4,'removed')]));
  world.activity(page([], [event(3,'accepted')]));
  world.publish(published([district]));
  assert.deepEqual(world.districts(), []);
  world.activity(page([], [event(5,'accepted')]));
  world.publish(published([district]));
  assert.deepEqual(world.districts(), []);
  const replacement = {...district, title:'New railway'};
  world.publish(published([replacement]));
  assert.deepEqual(world.districts(), [replacement]);
});

test('the recorded catch-up page retains the published replacement and newest credit', () => {
  const world = new LiveMap(), replacement = {...district,id:'d004'};
  world.publish(published([replacement]));
  world.activity(activity);
  world.activity(activity);
  assert.deepEqual(world.districts(), [replacement]);
  assert.equal(world.accepted.get('d004').handle, '~sol-seed-d');
  assert.equal(world.seq,134);
});

test('out-of-order history, a removed installation, missing seeds and partial history replay deterministically', () => {
  const districts = ['d001','d002','d003','d004','d005','d006'].map(id => ({id}));
  const plan = replaySteps(districts,districts,[...timeline.items].reverse());
  assert.equal(plan.steps.length,6);
  assert.deepEqual(plan.frame(0).districts,[]);
  assert.deepEqual(plan.frame(3).districts,districts.slice(0,3));
  assert.deepEqual(plan.frame(4).districts,districts.slice(0,4));
  for (let i = 0; i <= plan.steps.length; i++) {
    assert.deepEqual(plan.frame(i).outlines,[]);
    assert.ok(!plan.frame(i).step?.row?.removed_at);
  }
  assert.deepEqual(plan.frame(6).districts,districts);
  assert.equal(plan.duration,1500);
  const partial = replaySteps(districts,districts,timeline.items.slice(0,1));
  assert.equal(partial.steps.length,6);
  assert.deepEqual(partial.frame(partial.steps.length).districts,districts);
});

test('polls back off independently, reset after recovery and cancel pending work when hidden', async () => {
  const timers = [], delays = [], signals = [];
  let offline = true, errors = 0;
  const enable = poll(async signal => {
    signals.push(signal);
    if (offline) throw Error('unreachable');
  }, () => errors++, (f, ms) => {timers.push(f);delays.push(ms); return timers.length;}, () => {});
  enable(true); await new Promise(setImmediate);
  await timers.shift()();
  offline = false; await timers.shift()();
  assert.deepEqual(delays,[30000,60000,15000]);
  assert.equal(errors,2);
  enable(false); assert.ok(signals.at(-1).aborted);
  assert.equal(relative(activity.now, Date.parse(activity.now)+65000),'1m ago');
});

test('optional presence validates coordinates, filters self, caps peers and throttles focus', async () => {
  let opts, points = [], peers, count, left = 0, now = 0;
  const channel = presence({bounds:() => ({width:168,height:120,slots:new Set([id])}),
    load:async () => ({join(_project, options) {
      opts=options;
      return {move:p=>points.push(p), leave:()=>left++};
    }}), now:()=>now, change:(rows,n)=>{peers=rows;count=n;}});
  await channel.enable(true);
  opts.onChange({enabled:true,selfKey:'self',count:120,visitors:[
    {key:'self',x:2,y:3},{key:'bad',x:NaN,y:5},...Array(80).fill({key:'peer',x:-9,y:1000,handle:'<script>',slot:'bad'})]});
  assert.equal(peers.length,50); assert.equal(count,120);
  assert.deepEqual(peers[0],{x:0,y:120,label:'a visitor'});
  channel.move({x:1000,y:9,slot:id}); now=80; channel.move({x:3,y:3});
  now=201; channel.move({x:2,y:3});
  assert.deepEqual(points,[{x:168,y:9,slot:id},{x:2,y:3}]);
  await channel.enable(false); assert.equal(left,1);
  opts.onChange({enabled:true, count:1, visitors:[]});
  assert.equal(count,0);
});

test('a removal and re-acceptance in one incremental page cannot relabel stale published tracks', () => {
  const world = new LiveMap();
  world.publish(published([district]));
  world.activity(page([], [event(1,'accepted')]));
  world.activity(page([], [event(2,'removed'),event(3,'accepted')]));
  world.publish(published([district]));
  assert.deepEqual(world.districts(), []);
  world.publish(published([]));
  assert.equal(world.marker(id).state,'accepted');
  world.publish(published([district]));
  assert.deepEqual(world.districts(), [district]);
});

test('an unpublished timeline arrival has an outline before the replay returns to current tracks', () => {
  const row = {...timeline.items[1], item_id:id};
  const plan = replaySteps([], [{id}], [row]);
  assert.deepEqual(plan.frame(1).outlines,[id]);
  assert.deepEqual(plan.frame(2).outlines,[]);
  assert.equal(plan.frame(2).count,0);
});

test('Pages can publish replacement geometry before the incremental desk events arrive', () => {
  const world = new LiveMap();
  const replacement = {...district, title:'Replacement'};
  world.publish(published([district]));
  world.activity(page([], [event(1,'accepted')]));
  world.publish(published([replacement]));
  world.activity(page([], [event(2,'removed'), event(3,'accepted')]));
  assert.deepEqual(world.districts(), [replacement]);
});

test('timeline arrivals within one millisecond keep the original timestamp ordering', () => {
  const ids = [{id:'d007'},{id:'d008'}];
  const rows = [
    {item_id:'d007',accepted_at:'2026-12-01T18:03:53.343968+00:00'},
    {item_id:'d008',accepted_at:'2026-12-01T18:03:53.343765+00:00'},
  ];
  assert.deepEqual(replaySteps(ids,ids,rows).steps.map(s=>s.id),['d008','d007']);
});
