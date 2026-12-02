import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
const require = createRequire(import.meta.url);
const hours = require('../pilot/team-hours.js');

const range = {from: '2026-11-30', to: '2026-12-06'};
const id = value => String(value).padStart(6, '0');
const person = (value, more = {}) => ({id: id(value), display_name: 'Žmogus ' + value, role: 'volunteer', ...more});
const row = (value, more = {}) => ({id: id(value), volunteer_id: id(1), work_date: '2026-12-02', minutes: 30,
  review_status: 'approved', activity_title: 'Savanorystės veikla', worker: {display_name: 'Žmogus 1'}, ...more});

// Small PostgREST-shaped fixture. It applies the requested filters and keyset
// to full datasets so tests catch accidental totals from a first page/cache.
function clientFor({logs = [], people = [], errorAt, delay} = {}) {
  const reads = [];
  return {reads, from(table) {
    const state = {table, after: null, max: Infinity, fields: '', options: {}, tests: []};
    const query = {
      select(fields, options = {}) {state.fields = fields; state.options = options; return query;},
      gte(field, value) {state.tests.push(record => record[field] != null && record[field] >= value); return query;},
      lte(field, value) {state.tests.push(record => record[field] != null && record[field] <= value); return query;},
      in(field, values) {state.tests.push(record => values.includes(record[field])); return query;},
      is(field, value) {state.tests.push(record => record[field] === value); return query;},
      gt(field, value) {state.after = value; state.tests.push(record => record[field] > value); return query;},
      order() {return query;},
      limit(value) {state.max = value; return query;},
      then(resolve, reject) {
        reads.push(state);
        return Promise.resolve(delay?.(state)).then(() => {
          if (errorAt?.(state)) return {data: null, error: Error('Connection interrupted')};
          const dataset = (table === 'gi_work_logs' ? logs : people).filter(record => state.tests.every(testRow => testRow(record)))
            .sort((a, b) => a.id.localeCompare(b.id));
          return state.options.head ? {data: null, count: dataset.length, error: null}
            : {data: dataset.slice(0, state.max), error: null};
        }).then(resolve, reject);
      }
    };
    return query;
  }};
}

test('weeks follow Vilnius civil time, including midnight, DST and year boundaries', () => {
  assert.deepEqual(hours.weekRange(new Date('2026-12-06T22:30:00Z')), {from: '2026-12-07', to: '2026-12-13'});
  assert.deepEqual(hours.weekRange('2027-01-01'), {from: '2026-12-28', to: '2027-01-03'});
  assert.deepEqual(hours.weekRange(new Date('2026-03-29T21:30:00Z')), {from: '2026-03-30', to: '2026-04-05'});
  assert.deepEqual(hours.weekRange(new Date('2026-10-25T22:30:00Z')), {from: '2026-10-26', to: '2026-11-01'});
  assert.equal(hours.addDays('2026-03-23', 7), '2026-03-30');
  assert.equal(hours.addDays('2026-10-19', 7), '2026-10-26');
  assert.throws(() => hours.weekRange('2026-02-30'));
});

test('approved, pending and returned minutes remain distinct; zero-hour and former members stay visible', () => {
  const result = hours.summary([
    row(1, {minutes: 61}), row(2, {minutes: 15, review_status: 'submitted'}),
    row(3, {minutes: 120, review_status: 'returned'}),
    row(4, {volunteer_id: id(99), minutes: 10, worker: {display_name: 'Ankstesnis narys'}})
  ], [person(1), person(2), person(3, {role: 'pending'})], range);
  assert.deepEqual(result.totals, {approved: 71, submitted: 15, returned: 120});
  assert.equal(result.groups.length, 3);
  assert.deepEqual(result.groups.find(group => group.id === id(2)).totals, {approved: 0, submitted: 0, returned: 0});
  assert.equal(result.groups.find(group => group.id === id(99)).name, 'Ankstesnis narys');
  assert.equal(hours.duration(71), '1 val. 11 min.');
  assert.equal(hours.duration(0), '0 min.');
});

test('a complete weekly summary spans multiple work-log and roster pages, excludes other dates and counts undated history separately', async () => {
  const logs = Array.from({length: 751}, (_, i) => row(i + 1, {minutes: 1}));
  logs.push(row(800, {minutes: 999, work_date: '2026-11-29'}));
  logs.push(row(801, {minutes: 998, work_date: '2026-12-07'}));
  logs.push(row(802, {minutes: 997, work_date: null}));
  const client = clientFor({logs, people: Array.from({length: 301}, (_, i) => person(i + 1))});
  const result = await hours.loadWeek(client, range);
  assert.equal(result.count, 751);
  assert.equal(result.totals.approved, 751);
  assert.equal(result.groups.length, 301);
  assert.equal(result.undatedCount, 1);
  assert.equal(client.reads.filter(read => read.table === 'gi_work_logs' && !read.options.head).length, 4);
  assert.equal(client.reads.filter(read => read.table === 'gi_profiles').length, 2);
});

test('a failed later page never returns a first-page total', async () => {
  const client = clientFor({logs: Array.from({length: 300}, (_, i) => row(i + 1)), people: [person(1)],
    errorAt: state => state.table === 'gi_work_logs' && state.after !== null});
  await assert.rejects(hours.loadWeek(client, range), /Connection interrupted/);
});

test('repeated or misordered keysets and excess rows fail instead of silently truncating totals', async () => {
  const repeated = {order() {return this;}, limit() {return this;}, gt() {return this;},
    then(resolve) {return Promise.resolve({data: [row(2), row(1)]}).then(resolve);}};
  await assert.rejects(hours.allPages(() => repeated, () => true), /visų įrašų/);
  const client = clientFor({logs: Array.from({length: 251}, (_, i) => row(i + 1))});
  await assert.rejects(hours.allPages(() => client.from('gi_work_logs').select('id'), () => true, 250), /per daug/);
});

test('stale requests stop reading on session change', async () => {
  let current = true;
  const client = clientFor({logs: [row(1)], delay: () => {current = false;}});
  await assert.rejects(hours.loadWeek(client, range, () => current), error => error.name === 'AbortError');
});

test('unreliable rows cannot create a plausible partial or inflated summary', () => {
  for (const invalid of [row(1, {work_date: null}), row(1, {work_date: '2026-12-07'}),
    row(1, {minutes: '30'}), row(1, {minutes: -1}), row(1, {review_status: 'unknown'})]) {
    assert.throws(() => hours.summary([invalid], [], range));
  }
  assert.throws(() => hours.summary([row(1), row(1)], [], range));
});

test('expanded details safely display names, activities, notes and projects', () => {
  const data = hours.summary([row(1, {activity_title: '<img src=x onerror=alert(1)>', note: '<script>unsafe</script>',
    project_label: 'A & B', review_status: 'submitted'})], [person(1, {display_name: 'Vardas <b>'})], range);
  const html = hours.renderGroups(data, 'vardas', new Set([id(1)]));
  assert.match(html, / open>/);
  assert.match(html, /Vardas &lt;b&gt;/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(html, /A &amp; B/);
  assert.doesNotMatch(html, /<script>|<img/);
  assert.match(html, /Laukia patvirtinimo/);
  assert.match(hours.renderGroups(data, 'nerandamas'), /nerasta/);
});

function fakeRoot() {
  return {innerHTML: '', hidden: false, addEventListener() {}, querySelectorAll() {return [];} };
}

test('controller is staff gated and clears hidden state on logout before an old request resolves', async () => {
  const root = fakeRoot();
  let actor = {id: 'staff-a'}, staff = false, finish;
  const delay = new Promise(resolve => {finish = resolve;});
  const client = clientFor({logs: [row(1)], people: [person(1)], delay: () => delay});
  const view = hours.create({client, root, user: () => actor, isStaff: () => staff, now: () => new Date('2026-12-02T12:00:00Z')});
  await view.open();
  assert.equal(client.reads.length, 0);
  assert.equal(root.hidden, true);
  staff = true;
  const loading = view.open();
  await Promise.resolve();
  actor = null; view.clear(); finish(); await loading;
  assert.equal(root.innerHTML, '');
  assert.equal(root.hidden, true);
});

test('controller never presents partial totals when any summary query fails', async () => {
  const root = fakeRoot();
  const client = clientFor({logs: [row(1)], people: [person(1)], errorAt: state => state.table === 'gi_profiles'});
  const view = hours.create({client, root, user: () => ({id: 'staff-a'}), isStaff: () => true, now: () => new Date('2026-12-02T12:00:00Z')});
  await view.open();
  assert.match(root.innerHTML, /Nepavyko gauti visos savaitės suvestinės/);
  assert.match(root.innerHTML, /Bandyti dar kartą/);
  assert.doesNotMatch(root.innerHTML, /Patvirtinta: 30/);
});

test('invalidating after a review discards an earlier in-flight week and refreshes the new result', async () => {
  const root = fakeRoot();
  let version = 'old', release;
  const oldWait = new Promise(resolve => {release = resolve;});
  const oldClient = clientFor({logs: [row(1, {minutes: 15})], people: [person(1)], delay: () => oldWait});
  const newClient = clientFor({logs: [row(1, {minutes: 60})], people: [person(1)]});
  const client = {from(table) {return (version === 'old' ? oldClient : newClient).from(table);}};
  const view = hours.create({client, root, user: () => ({id: 'staff-a'}), isStaff: () => true, now: () => new Date('2026-12-02T12:00:00Z')});
  const oldRequest = view.open();
  await Promise.resolve();
  version = 'new'; view.invalidate(); await view.open();
  assert.match(root.innerHTML, /Patvirtinta: 1 val\./);
  release(); await oldRequest;
  assert.match(root.innerHTML, /Patvirtinta: 1 val\./);
  assert.doesNotMatch(root.innerHTML, /Patvirtinta: 15 min\./);
});
