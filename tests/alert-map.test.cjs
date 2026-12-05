// Run from the project root: node --test tests/alert-map.test.cjs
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
  const end = source.indexOf('\nfunction ', start + 1);
  return source.slice(start, end < 0 ? undefined : end);
}

function mapFixture(stats, selected = '') {
  const elements = new Map();
  const layers = ['1111000000', '1114000000', '9999900000'].map(code => ({
    feature: { properties: { code, name: code } },
    tooltip: {}, attributes: {},
    setStyle(style) { this.style = style; },
    getTooltip() { return { getContent: () => this.tooltip }; },
    getElement() { return { setAttribute: (name, value) => { this.attributes[name] = value; } }; },
  }));
  const context = vm.createContext({
    apiMapStatistics: { by_region: stats },
    apiMetadata: { regions: layers.slice(0, 2).map(layer => ({ code: layer.feature.properties.code })) },
    archiveDistrictCodes: new Set(layers.map(layer => layer.feature.properties.code)),
    archiveMap: { invalidateSize() {} }, archiveLayer: { eachLayer(fn) { layers.forEach(fn); } },
    state: { region: selected }, ARCHIVE_COLORS: ['light', 'medium', 'dark', 'darkest'],
    ARCHIVE_ZERO: 'zero', ARCHIVE_UNMATCHED: 'unmatched',
    $: id => { if (!elements.has(id)) elements.set(id, {}); return elements.get(id); },
    count: String, regionLabel: String, sameOrChild: () => false,
  });
  vm.runInContext(declaration(app, 'archiveDirectCounts') + '\n' + declaration(app, 'renderArchiveMap'), context);
  vm.runInContext("renderArchiveMap([], '2024-01-01', '2024-01-31', '', '')", context);
  return { layers, elements };
}

test('district colors exclude province totals and unmapped areas', () => {
  const { layers, elements } = mapFixture([
    { code: '1100000000', count: 1000 },
    { code: '1111000000', count: 100 }, { code: '1114000000', count: 200 },
    { code: '9999900000', count: 9999 },
  ]);
  assert.equal(layers[0].style.fillColor, 'medium');
  assert.equal(layers[1].style.fillColor, 'darkest');
  assert.equal(layers[2].style.fillColor, 'unmatched');
  assert.match(elements.get('archive-map-legend').innerHTML, /151–200건/);
  assert.doesNotMatch(elements.get('archive-map-legend').innerHTML, /1000|9999/);
});

test('selecting a district preserves other district counts and colors', () => {
  const stats = [{ code: '1111000000', count: 100 }, { code: '1114000000', count: 200 }];
  const nationwide = mapFixture(stats);
  const selected = mapFixture(stats, '1111000000');
  for (let i = 0; i < 2; i++) {
    assert.equal(selected.layers[i].tooltip.textContent, nationwide.layers[i].tooltip.textContent);
    assert.equal(selected.layers[i].style.fillColor, nationwide.layers[i].style.fillColor);
  }
  assert.equal(selected.layers[0].attributes['aria-pressed'], 'true');
  assert.equal(selected.layers[1].attributes['aria-pressed'], 'false');
});

test('empty filters show linked districts as zero and unknown districts as unverified', () => {
  const { layers, elements } = mapFixture([]);
  assert.equal(layers[0].style.fillColor, 'zero');
  assert.match(layers[0].tooltip.textContent, /0건$/);
  assert.equal(layers[2].style.fillColor, 'unmatched');
  assert.doesNotMatch(elements.get('archive-map-legend').innerHTML, /undefined|NaN/);
});

for (const region of [null, '1111000000']) {
  test(`list and summary keep selection; national map retains all other filters (${region})`, async () => {
    const calls = [];
    const params = { region_code: region, q: '호우', include_children: true,
      start_date: '2024-07-01', end_date: '2024-07-31', disaster_type: '3', emergency_level: '4372', view: 'map' };
    const signal = new AbortController().signal;
    const context = vm.createContext({
      apiGet: async (url, query, requestSignal) => {
        calls.push({ url, query, signal: requestSignal });
        return { total: query.region_code ? 13 : 100 };
      },
      apiWindow: async (url, query, size, requestSignal) => {
        calls.push({ url, query, size, signal: requestSignal });
        return { total: query.region_code ? 13 : 100, items: [] };
      }, params, signal,
    });
    vm.runInContext(declaration(integration, 'apiLoadAlertResults'), context);
    const [list, summary, map] = await vm.runInContext("apiLoadAlertResults(params, 'created_desc', 36, signal)", context);
    assert.equal(list.total, summary.total);
    assert.equal(map.total, 100);
    const statsCalls = calls.filter(call => call.url === '/api/statistics/alerts');
    assert.equal(statsCalls.length, region ? 2 : 1);
    assert.equal(statsCalls[0].query.region_code, region);
    const mapParams = statsCalls.at(-1).query;
    assert.equal(mapParams.region_code, null);
    for (const key of Object.keys(params).filter(key => key !== 'region_code')) {
      assert.equal(mapParams[key], params[key], key);
    }
    const listCall = calls.find(call => call.url === '/api/alerts');
    assert.equal(listCall.query.region_code, region);
    assert.equal(listCall.size, 36);
    for (const call of calls) assert.equal(call.signal, signal);
    if (!region) assert.equal(summary, map);
  });
}
