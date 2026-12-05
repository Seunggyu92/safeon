const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
const integration = fs.readFileSync(path.join(root, 'assets/api-integration.js'), 'utf8');
function declaration(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.notEqual(start, -1);
  const end = source.indexOf('\n}', start) + 2;
  return source.slice(start, end);
}

test('map groups preserve every facility, including over 200 coincident points', () => {
  const rows = Array.from({ length: 501 }, (_, i) => ({ id: `shelter:${i}`, point: [37.5, 127] }));
  const context = vm.createContext({ rows });
  vm.runInContext(declaration(app, 'groupFacilityMarkers'), context);
  const groups = vm.runInContext('groupFacilityMarkers(rows, point => ({ x: point[1], y: point[0] }))', context);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].length, 501);
  assert.equal(new Set(groups.flat().map(row => row.id)).size, 501);
});

test('directions encode the destination safely with latitude before longitude', () => {
  const context = vm.createContext({});
  vm.runInContext(declaration(app, 'facilityDirectionsUrl'), context);
  const url = vm.runInContext("facilityDirectionsUrl({ name: '대피소 / 1,2 & A', point: [37.5, 127] })", context);
  assert.equal(url, 'https://map.kakao.com/link/to/' + encodeURIComponent('대피소 / 1,2 & A') + ',37.5,127');
  assert.equal(vm.runInContext('facilityDirectionsUrl({point: null})', context), null);
  assert.equal(vm.runInContext('facilityDirectionsUrl({point: [NaN, 127]})', context), null);
});

for (const view of ['facilities', 'alerts']) {
  test(`reset clears the active tab and region (${view})`, () => {
    const controls = Object.fromEntries(['query', 'sort', 'include-inactive', 'alert-query', 'alert-type',
      'alert-level', 'alert-from', 'alert-to', 'alert-scope', 'alert-sort'].map(id => [id, { value: 'old', checked: true }]));
    const state = { view, region: '4311000000', nearby: true, origin: null, radiusKm: 3,
      kind: 'hospital', facilityLimit: 216, alertLimit: 216, facilityDetailOpen: true, selectedFacility: 'old' };
    const context = vm.createContext({ state, $: id => controls[id], PAGE_SIZE: 36, DEFAULT_RADIUS_KM: 30,
      cancelPositionRequest() {}, render() {} });
    vm.runInContext(declaration(app, 'resetFilters') + '\nresetFilters()', context);
    assert.equal(state.region, '');
    assert.equal(state.nearby, false);
    assert.equal(state.facilityLimit, 36);
    assert.equal(state.alertLimit, 36);
    if (view === 'facilities') {
      assert.equal(controls.query.value, '');
      assert.equal(controls['include-inactive'].checked, false);
      assert.equal(state.kind, 'all'); assert.equal(state.radiusKm, 30);
      assert.equal(state.facilityDetailOpen, false);
    } else {
      for (const id of ['alert-query', 'alert-type', 'alert-level', 'alert-from', 'alert-to']) assert.equal(controls[id].value, '');
      assert.equal(controls['alert-scope'].value, 'all');
      assert.equal(controls['alert-sort'].value, 'created_desc');
    }
  });
}

test('nearby search applies the selected radius using the current reference point', () => {
  const state = { origin: [37.5, 127], radiusKm: 30, nearby: false, facilityLimit: 216, facilityDetailOpen: true };
  const context = vm.createContext({ state, $: () => ({ value: '3' }), PAGE_SIZE: 36,
    regionAt: () => '1111000000', render() {} });
  vm.runInContext(declaration(app, 'searchNearby') + '\nsearchNearby()', context);
  assert.equal(state.radiusKm, 3);
  assert.equal(state.nearby, true);
  assert.equal(state.facilityLimit, 36);
  assert.equal(state.facilityDetailOpen, false);
});

test('panning cancels older map requests and prevents stale points from returning', async () => {
  const calls = [], controls = { hidden: true }, request = { key: null, version: 0, status: 'idle', items: [] };
  const context = vm.createContext({ apiFacilityMap: request, AbortController,
    state: { view: 'facilities', region: '', nearby: false },
    params: { west: 126, east: 127, south: 37, north: 38 },
    apiMapFacilityParams() { return context.params; },
    $: () => controls, escape: String, drawMarkers() {}, apiFacility: row => row,
    apiGet(url, params, signal) { return new Promise(resolve => calls.push({ url, params, signal, resolve })); },
  });
  vm.runInContext(declaration(integration, 'apiMapFacilityRows'), context);
  vm.runInContext('apiMapFacilityRows()', context);
  context.params = { west: 127, east: 128, south: 36, north: 37 };
  vm.runInContext('apiMapFacilityRows()', context);
  assert.equal(calls[0].signal.aborted, true);
  calls[1].resolve({ total: 1, items: [{ id: 'current' }] });
  await new Promise(setImmediate);
  calls[0].resolve({ total: 1, items: [{ id: 'stale' }] });
  await new Promise(setImmediate);
  assert.equal(request.items[0].id, 'current');
  assert.equal(request.status, 'ready');
});
