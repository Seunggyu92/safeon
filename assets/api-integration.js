"use strict";

const apiRequests = {
  facilities: { key: null, status: "idle", version: 0 },
  alerts: { key: null, status: "idle", version: 0 },
};
let apiStatistics = null;
let apiMapStatistics = null;
let apiMetadata = null;
let apiMetadataPromise;
const apiDetails = new Map();
const apiFacilityMap = { key: null, version: 0, status: "idle", items: [] };
let apiDetailController;
let apiDetailVersion = 0;

async function apiGet(path, params = {}, signal) {
  const base = window.SAFEON_CONFIG?.apiBaseUrl;
  if (!base) throw new Error("API 서버 주소가 설정되지 않았어요.");
  const url = new URL(base.replace(/\/$/, "") + path);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
  }
  let response;
  try {
    response = await fetch(url, { signal, headers: { Accept: "application/json" } });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error("API 서버에 연결하지 못했어요. 서버 주소와 실행 상태를 확인해 주세요.");
  }
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    const detail = typeof error.detail === "string" ? error.detail : "요청 조건과 서버 상태를 확인해 주세요.";
    throw new Error(`API ${response.status}: ${detail}`);
  }
  return response.json();
}

async function apiWindow(path, params, size, signal) {
  let items = [], total = 0;
  do {
    const data = await apiGet(path, { ...params, limit: Math.min(200, size - items.length), offset: items.length }, signal);
    total = data.total;
    items.push(...data.items);
    if (!data.items.length) break;
  } while (items.length < Math.min(size, total));
  return { total, items };
}

function apiBegin(resource, requestKey, task, apply, clear) {
  const request = apiRequests[resource];
  if (request.key === requestKey) return request.status;
  request.controller?.abort();
  apiDetailController?.abort();
  ++apiDetailVersion;
  const controller = new AbortController();
  const version = ++request.version;
  Object.assign(request, { key: requestKey, status: "loading", controller, error: "" });
  clear();
  task(controller.signal).then((data) => {
    if (controller.signal.aborted || version !== request.version) return;
    apply(data);
    request.status = "ready";
    if (state.view === resource) render();
  }).catch((error) => {
    if (controller.signal.aborted || version !== request.version) return;
    request.status = "failed";
    request.error = error.message || "API에 연결하지 못했어요.";
    if (state.view === resource) render();
  });
  return "loading";
}

function apiPending(resource) {
  const request = apiRequests[resource];
  $("result-count").textContent = request.status === "loading" ? "불러오는 중…" : "API 오류";
  $("results").innerHTML = request.status === "failed"
    ? empty(request.error) + '<button type="button" class="load-more" data-action="retry">다시 불러오기</button>'
    : empty("서버에서 자료를 불러오는 중이에요.");
  $("detail-content").innerHTML = "";
  if (resource === "alerts") {
    $("archive-stats").innerHTML = "";
    $("archive-map-view").hidden = true;
    $("archive-switch").hidden = true;
  }
}

function apiFacility(raw) {
  return { ...raw, id: `${raw.kind}:${raw.id}`, sourceId: raw.id,
    name: raw.name, address: raw.road_address || raw.parcel_address,
    region: raw.region_code, category: raw.category_name, level: raw.location_type,
    updated: null, point: raw.latitude !== null && raw.longitude !== null ? [raw.latitude, raw.longitude] : null,
  };
}

function apiFacilityParams() {
  return {
    q: $("query").value, region_code: state.nearby ? null : state.region,
    include_children: true, kind: state.kind === "all" ? null : state.kind,
    status: $("include-inactive").checked ? null : "사용중",
    lat: state.origin?.[0], lon: state.origin?.[1], radius_m: state.nearby ? state.radiusKm * 1000 : null,
    sort: state.origin && $("sort").value === "distance" ? "distance" : "name",
  };
}

async function apiFacilityWindow(params, size, signal) {
  if (params.kind === "hospital") {
    const { status, ...hospitalParams } = params;
    return apiWindow("/api/hospitals", hospitalParams, size, signal);
  }
  if (params.kind === "shelter") return apiWindow("/api/shelters", params, size, signal);
  // Keep the teammate's API unchanged: shelter-only status must never filter hospitals.
  const { status, ...hospitalParams } = params;
  const [hospitals, shelters] = await Promise.all([
    apiWindow("/api/hospitals", hospitalParams, size, signal),
    apiWindow("/api/shelters", params, size, signal),
  ]);
  const items = [...hospitals.items, ...shelters.items].sort((a, b) => {
    if (params.sort === "distance") {
      const delta = (a.distance_m ?? Infinity) - (b.distance_m ?? Infinity);
      if (delta) return delta;
    }
    const left = (a.name || "").toLowerCase(), right = (b.name || "").toLowerCase();
    return left < right ? -1 : left > right ? 1 : String(a.id).localeCompare(String(b.id));
  });
  return { total: hospitals.total + shelters.total, items: items.slice(0, size) };
}

function apiClearMapFacilities() {
  apiFacilityMap.controller?.abort();
  ++apiFacilityMap.version;
  Object.assign(apiFacilityMap, { key: null, status: "idle", items: [], total: 0 });
}

function apiMapFacilityParams() {
  const { sort, ...params } = apiFacilityParams();
  // Map coordinates do not need distance calculations outside a radius search.
  if (!params.radius_m) { delete params.lat; delete params.lon; }
  const bounds = map.getBounds();
  const wrap = (longitude) => ((longitude + 180) % 360 + 360) % 360 - 180;
  const wide = bounds.getEast() - bounds.getWest() >= 360;
  return { ...params,
    west: wide ? -180 : Number(wrap(bounds.getWest()).toFixed(6)),
    east: wide ? 180 : Number(wrap(bounds.getEast()).toFixed(6)),
    south: Number(Math.max(-90, bounds.getSouth()).toFixed(6)),
    north: Number(Math.min(90, bounds.getNorth()).toFixed(6)),
  };
}

function apiMapFacilityRows() {
  const statusElement = $("map-results");
  if (state.view !== "facilities" || (state.region === null && !state.nearby)) {
    apiClearMapFacilities(); statusElement.hidden = true;
    return [];
  }
  const params = apiMapFacilityParams();
  const key = JSON.stringify(params);
  if (apiFacilityMap.key !== key) {
    apiFacilityMap.controller?.abort();
    const controller = new AbortController();
    const version = ++apiFacilityMap.version;
    Object.assign(apiFacilityMap, { key, controller, status: "loading", items: [], total: 0 });
    apiGet("/api/facilities/map", params, controller.signal).then((data) => {
      if (controller.signal.aborted || version !== apiFacilityMap.version || state.view !== "facilities") return;
      Object.assign(apiFacilityMap, { status: "ready", items: data.items.map(apiFacility), total: data.total });
      drawMarkers();
    }).catch((error) => {
      if (controller.signal.aborted || version !== apiFacilityMap.version) return;
      Object.assign(apiFacilityMap, { status: "failed", error: error.message });
      drawMarkers();
    });
  }
  statusElement.hidden = false;
  if (apiFacilityMap.status === "loading") statusElement.textContent = "지도 영역의 시설을 불러오는 중…";
  if (apiFacilityMap.status === "failed") statusElement.innerHTML = `${escape(apiFacilityMap.error)} <button type="button" data-map-retry>지도 다시 불러오기</button>`;
  return apiFacilityMap.status === "ready" ? apiFacilityMap.items : [];
}

function apiRenderFacilities() {
  if (state.region === null && !state.nearby) {
    apiRequests.facilities.controller?.abort();
    apiRequests.facilities.key = null;
    visibleFacilities = []; facilities = []; facilityById.clear();
    $("results").innerHTML = empty("지역을 선택하면 시설 목록을 볼 수 있어요.");
    $("result-count").textContent = "";
    renderFacilityDetail(null);
    return;
  }
  const params = apiFacilityParams();
  // Hospital-only endpoint rejects shelter status; leave it out in that case.
  if (state.kind === "hospital") delete params.status;
  const requestKey = JSON.stringify([params, state.facilityLimit]);
  const status = apiBegin("facilities", requestKey,
    (signal) => apiFacilityWindow(params, state.facilityLimit, signal),
    (data) => {
      const adapted = data.items.map(apiFacility);
      facilities = adapted; visibleFacilities = adapted;
      const selected = state.facilityDetailOpen ? facilityById.get(state.selectedFacility) : null;
      facilityById.clear(); adapted.forEach((row) => facilityById.set(row.id, row));
      if (selected) facilityById.set(selected.id, selected);
      apiRequests.facilities.total = data.total;
    }, () => { visibleFacilities = []; facilities = []; facilityById.clear(); state.facilityDetailOpen = false; });
  if (status !== "ready") { apiPending("facilities"); return; }
  const current = state.facilityDetailOpen ? facilityById.get(state.selectedFacility)
    : visibleFacilities.find((row) => row.id === state.selectedFacility);
  state.selectedFacility = (current || visibleFacilities[0])?.id || "";
  $("workspace").dataset.detailOpen = String(state.facilityDetailOpen);
  $("result-count").textContent = `총 ${count(apiRequests.facilities.total)}개 · ${selectedRegionLabel()} · 목록 ${count(visibleFacilities.length)}개`;
  renderList(visibleFacilities.map((row) => makeCard({
    id: row.id, kind: row.kind, meta: types[row.kind], title: row.name, subtitle: row.address || "주소 미제공",
    aside: distanceText(distance(row)), active: row.id === state.selectedFacility && state.facilityDetailOpen,
  })), apiRequests.facilities.total, visibleFacilities.length);
  if (!visibleFacilities.length) $("results").innerHTML = empty("조건에 맞는 시설이 없어요.");
  const row = facilityById.get(state.selectedFacility);
  if (row && state.facilityDetailOpen) apiLoadDetail("facility", row);
  else renderFacilityDetail(null);
}

async function apiLoadMessages() {
  if (apiMetadata) return;
  if (apiMetadataPromise) return apiMetadataPromise;
  messageState = "loading";
  apiMetadataPromise = apiGet("/api/alerts/metadata").then((data) => {
    apiMetadata = data;
    $("alert-type").replaceChildren(option("", "모든 재난 유형"), ...data.disaster_types.map((v) => option(v.code, v.name || v.code)));
    $("alert-level").replaceChildren(option("", "모든 긴급등급"), ...data.emergency_levels.map((v) => option(v.code, v.name || v.code)));
    archiveStart = data.observed_start || ""; archiveEnd = data.observed_end || "";
    // Preserve the facility catalog's code/name options and add verified alert areas.
    const codes = new Set([...$("region").options].map((o) => o.value));
    for (const r of data.regions) {
      if (!codes.has(r.code)) { $("region").append(option(r.code, r.name || r.code)); codes.add(r.code); }
      if (!(r.code in regions)) regions[r.code] = r.name;
    }
    $("data-updates").innerHTML = `<dt>재난문자 관측 기간</dt><dd>${escape(archiveStart)} ~ ${escape(archiveEnd)}</dd><dt>자료 완전성</dt><dd>수집의 연속성·원본 시간대 미확인</dd><dt>시설 자료 갱신</dt><dd>원본 갱신 시각 미제공</dd>`;
    messageState = "ready";
  }).catch((error) => {
    messageState = "failed"; apiMetadataPromise = null;
    apiRequests.alerts.error = error.message;
  });
  return apiMetadataPromise;
}

function apiAlertParams() {
  return { q: $("alert-query").value, region_code: state.region || null, include_children: true,
    start_date: $("alert-from").value, end_date: $("alert-to").value,
    disaster_type: $("alert-type").value, emergency_level: $("alert-level").value,
    view: $("alert-scope").value,
  };
}

function apiAlert(raw) {
  return { ...raw, index: raw.id, type: raw.disaster_type?.name || "유형 미제공",
    level: raw.emergency_level?.name, sent: raw.created_at || "", text: raw.body || "",
    regionText: raw.source_recipient_names || raw.recipient_regions.flatMap((r) => r.names).join(", "),
    regions: raw.recipient_regions.map((r) => r.legal_code).filter(Boolean),
  };
}

function apiLoadAlertResults(params, sort, size, signal) {
  const stats = apiGet("/api/statistics/alerts", params, signal);
  // Region selection narrows the list and summary, while the map compares all districts.
  const mapStats = params.region_code
    ? apiGet("/api/statistics/alerts", { ...params, region_code: null }, signal)
    : stats;
  return Promise.all([
    apiWindow("/api/alerts", { ...params, sort }, size, signal),
    stats,
    mapStats,
  ]);
}

function apiRenderAlerts() {
  const params = apiAlertParams();
  const requestKey = JSON.stringify([params, $("alert-sort").value, state.alertLimit]);
  const status = apiBegin("alerts", requestKey,
    (signal) => apiLoadAlertResults(params, $("alert-sort").value, state.alertLimit, signal),
    ([list, stats, mapStats]) => {
      if (list.total !== stats.total) throw new Error("목록·통계 건수가 일치하지 않아요.");
      messages = list.items.map(apiAlert); visibleAlerts = messages;
      apiStatistics = stats; apiMapStatistics = mapStats; apiRequests.alerts.total = list.total;
    }, () => { messages = []; visibleAlerts = []; apiStatistics = null; apiMapStatistics = null; });
  if (status !== "ready") { apiPending("alerts"); return; }
  state.selectedAlert = state.linkedAlert || messages.find((r) => r.id === state.selectedAlert?.id) || messages[0] || null;
  $("result-count").textContent = `재난문자 ${count(apiStatistics.total)}건 · ${$("alert-scope").value === "map" ? "지도 활용 가능 문자" : "전체 문자"}`;
  renderList(messages.map((message) => makeCard({
    id: message.id, kind: "alert", meta: `${message.type} · ${message.sent.slice(0, 16).replace("T", " ")}`,
    title: message.text, subtitle: message.regionText,
    aside: message.map_usable === true ? "지도 활용 가능" : message.map_usable === false ? "지도 활용 제외" : "활용 여부 미확인",
    active: message.id === state.selectedAlert?.id,
  })), apiStatistics.total, messages.length);
  if (!messages.length) $("results").innerHTML = empty("조건에 맞는 재난문자가 없어요.");
  if (state.selectedAlert && state.archiveView === "message") apiLoadDetail("alert", state.selectedAlert);
  else if (!state.selectedAlert) apiRenderAlertDetail(null);
  apiRenderStatistics();
  if (state.archiveView === "map") renderArchiveMap([], $("alert-from").value || archiveStart, $("alert-to").value || archiveEnd, $("alert-type").selectedOptions[0].textContent, "");
}

function apiLoadDetail(kind, row) {
  const id = row.id;
  const path = kind === "alert" ? `/api/alerts/${encodeURIComponent(id)}` : `/api/${row.kind === "hospital" ? "hospitals" : "shelters"}/${encodeURIComponent(row.sourceId)}`;
  const params = kind === "facility" ? { lat: state.origin?.[0], lon: state.origin?.[1] } : {};
  const cacheKey = JSON.stringify([path, params]);
  const paint = (raw) => kind === "alert" ? apiRenderAlertDetail(apiAlert(raw)) : renderFacilityDetail(apiFacility(raw));
  apiDetailController?.abort();
  const version = ++apiDetailVersion;
  if (apiDetails.has(cacheKey)) { paint(apiDetails.get(cacheKey)); return; }
  apiDetailController = new AbortController();
  const controller = apiDetailController;
  $("detail-content").innerHTML = empty("상세 정보를 불러오는 중이에요.");
  apiGet(path, params, controller.signal).then((raw) => {
    if (controller.signal.aborted || version !== apiDetailVersion) return;
    apiDetails.set(cacheKey, raw);
    const stillSelected = kind === "alert"
      ? state.view === "alerts" && state.selectedAlert?.id === id && state.archiveView === "message" && apiRequests.alerts.status === "ready"
      : state.view === "facilities" && state.selectedFacility === id && state.facilityDetailOpen && apiRequests.facilities.status === "ready";
    if (stillSelected) paint(raw);
  }).catch((error) => {
    if (!controller.signal.aborted && version === apiDetailVersion) $("detail-content").innerHTML = empty(`상세 API 오류: ${error.message}`);
  });
}

function apiRenderAlertDetail(message) {
  if (!message) {
    $("detail-content").innerHTML = empty("목록에서 문자를 선택하면 원문과 수신지역을 볼 수 있어요.");
    return;
  }
  const recipients = message.recipient_regions.map((r) => `<li>${escape(r.names.join(" / ") || "지역명 미제공")}<br><small>${escape(r.legal_code || "법정동코드 미확인")} · ${r.connection_status === "linked" ? "연결됨" : "연결 미확인"}</small></li>`).join("");
  $("detail-content").innerHTML = `<span class="detail-tag alert">${message.map_usable === true ? "지도 활용 가능" : message.map_usable === false ? "지도 활용 제외" : "활용 여부 미확인"}</span><h2>${escape(message.type)}</h2>
    ${detailFields([["문자 ID", message.id], ["생성일시 · 원본", message.sent], ["긴급등급", message.level], ["수신지역 · 원본", message.regionText]])}
    <p class="alert-message">${escape(message.text)}</p><h3>수신지역 연결</h3><ul class="recipient-list">${recipients || "<li>수신지역 미제공</li>"}</ul>
    <p class="detail-note">날짜 조회는 한국 시간 기준입니다. 원본에는 시간대가 표기되지 않았으며 제공기관의 시간대 확인은 남아 있습니다.</p>`;
}

function apiRenderStatistics() {
  const s = apiStatistics;
  const maximum = Math.max(1, ...s.by_disaster_type.map((r) => r.count));
  const table = (rows) => `<table class="api-stat-table"><tbody>${rows.map(([label, n]) => `<tr><th scope="row">${escape(label)}</th><td>${n === null ? "자료 없음" : `${count(n)}건`}</td></tr>`).join("")}</tbody></table>`;
  $("archive-stats").innerHTML = `<h2>재난문자 발송 통계</h2><p class="detail-subtitle">${escape(regionLabel(state.region))} · ${$("alert-scope").value === "map" ? "지도 활용 가능 문자" : "전체 문자"}</p>
    <div class="archive-total"><strong>${count(s.total)}건</strong><span>고유 문자 ID 기준</span></div>
    <p class="detail-note">지역 연결 미확인 문자 ${count(s.unlinked_message_count)}건 · 수신지역 항목 ${count(s.unlinked_recipient_entry_count)}개</p>
    <h3>재난유형별 발송 건수</h3><div class="chart">${s.by_disaster_type.map((r) => `<div class="bar-row"><span>${escape(r.name || "유형 미제공")}</span><span class="bar-track"><span class="bar" style="width:${r.count / maximum * 100}%"></span></span><strong>${count(r.count)}건</strong></div>`).join("")}</div>
    <details open><summary>월별 고유 문자 발송 건수</summary>${table(s.monthly.map((r) => [r.month, r.count]))}</details>
    <details><summary>지역별 고유 문자 발송 건수</summary>${table(s.by_region.map((r) => [r.name || r.code, r.count]))}</details>
    <p class="detail-note">관측 자료 ${escape(s.observed_start)} ~ ${escape(s.observed_end)}. 수집의 연속성은 확인되지 않았습니다. 원본에 자료가 있는 월의 필터 결과만 0건으로 표시합니다.${s.requested_outside_observed_range ? " 선택한 기간 중 관측 범위 밖은 집계하지 않았습니다." : ""} 한국 시간 기준 조회 · 원본 시간대 미표기.</p>
    <p class="detail-note">각 지역과 확인된 하위 수신지역을 문자 ID로 중복 제거합니다. 지역별 합은 전국 고유 문자 수와 다를 수 있습니다. 발송 건수는 실제 재난 발생 건수나 위험도가 아닙니다.</p>`;
}

function apiRetry() {
  const request = apiRequests[state.view];
  request.key = null;
  apiDetailController?.abort();
  if (state.view === "alerts" && !apiMetadata) { messageState = "idle"; setView("alerts"); }
  else render();
}
