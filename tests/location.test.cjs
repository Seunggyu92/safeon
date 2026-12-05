const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
function declaration(name) {
  const start = source.indexOf(`function ${name}(`);
  assert.notEqual(start, -1);
  return source.slice(start, source.indexOf('\n}', start) + 2);
}
function fixture(supported = true) {
  const calls = [], controls = {}, renders = [];
  const state = { view: 'facilities', origin: [36.6424, 127.489], demo: true, nearby: false,
    region: '4311000000', selectedFacility: 'demo-selected', facilityDetailOpen: true,
    locationAccuracy: null, locationNotice: '' };
  const context = vm.createContext({ state, locationRequest: 0, distances: new Map(),
    $: id => controls[id] ??= { value: '', disabled: false },
    PAGE_SIZE: 36, CHEONGJU: '4311000000', count: String,
    drawPosition() {}, regionAt: () => '1111000000',
    render: focus => renders.push(focus), setView() {}, toast() {},
    navigator: supported ? { geolocation: { getCurrentPosition(success, error, options) {
      calls.push({ success, error, options });
    } } } : {},
  });
  vm.runInContext(['distanceText', 'positionLabel', 'cancelPositionRequest', 'setPosition', 'findPosition']
    .map(declaration).join('\n'), context);
  return { state, context, calls, controls, renders };
}

test('My Location clears the demo immediately and requests fresh high-accuracy coordinates', () => {
  const f = fixture();
  vm.runInContext('findPosition()', f.context);
  assert.equal(f.state.origin, null);
  assert.equal(f.state.demo, false);
  assert.equal(f.state.region, null);
  assert.equal(f.state.facilityDetailOpen, false);
  assert.equal(f.controls.locate.disabled, true);
  assert.equal(f.renders[0], true);
  assert.equal(f.calls[0].options.enableHighAccuracy, true);
  assert.equal(f.calls[0].options.maximumAge, 0);
});

test('denied permission shows a reason and never restores the Cheongju demo as a result', () => {
  const f = fixture();
  vm.runInContext('findPosition()', f.context);
  f.calls[0].error({ code: 1 });
  assert.equal(f.state.origin, null);
  assert.equal(f.state.demo, false);
  assert.equal(f.state.region, null);
  assert.equal(f.controls.locate.disabled, false);
  assert.match(f.state.locationNotice, /위치 권한/);
});

test('fresh device coordinates replace the demo and retain accuracy', () => {
  const f = fixture();
  vm.runInContext('findPosition()', f.context);
  f.calls[0].success({ coords: { latitude: 37.5665, longitude: 126.978, accuracy: 25 } });
  assert.deepEqual(Array.from(f.state.origin), [37.5665, 126.978]);
  assert.equal(f.state.demo, false);
  assert.equal(f.state.nearby, true);
  assert.equal(f.state.region, '1111000000');
  assert.equal(f.state.locationAccuracy, 25);
  assert.match(f.state.locationNotice, /±25 m/);
});

test('a late device callback cannot overwrite an explicitly selected demo', () => {
  const f = fixture();
  vm.runInContext('findPosition(); setPosition([36.6424, 127.489], true)', f.context);
  f.calls[0].success({ coords: { latitude: 37.5, longitude: 127, accuracy: 10 } });
  assert.deepEqual(Array.from(f.state.origin), [36.6424, 127.489]);
  assert.equal(f.state.demo, true);
  assert.equal(f.state.locationAccuracy, null);
  assert.match(f.state.locationNotice, /청주 시연 위치/);
});

test('unsupported geolocation removes the demo and tells the user to select a region', () => {
  const f = fixture(false);
  vm.runInContext('findPosition()', f.context);
  assert.equal(f.state.origin, null);
  assert.equal(f.state.demo, false);
  assert.match(f.state.locationNotice, /지역을 선택/);
});

test('low accuracy is identified as an estimated position', () => {
  const f = fixture();
  vm.runInContext('findPosition()', f.context);
  f.calls[0].success({ coords: { latitude: 37.5, longitude: 127, accuracy: 12000 } });
  assert.equal(vm.runInContext('positionLabel()', f.context), '추정 위치');
  assert.match(f.state.locationNotice, /±12 km/);
  assert.match(f.state.locationNotice, /오차 범위/);
});

test('invalid coordinates cannot become the reference location', () => {
  const f = fixture();
  vm.runInContext('findPosition()', f.context);
  f.calls[0].success({ coords: { latitude: NaN, longitude: 127, accuracy: 10 } });
  assert.equal(f.state.origin, null);
  assert.equal(f.controls.locate.disabled, false);
  assert.match(f.state.locationNotice, /확인할 수 없어요/);
});

test('a timeout re-enables My Location and offers a retry without a demo fallback', () => {
  const f = fixture();
  vm.runInContext('findPosition()', f.context);
  f.calls[0].error({ code: 3 });
  assert.equal(f.state.origin, null);
  assert.equal(f.controls.locate.disabled, false);
  assert.match(f.state.locationNotice, /초과/);
});
