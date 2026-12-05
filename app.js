"use strict";

const $ = (id) => document.getElementById(id);
const icons = {
  connections: '<circle cx="5" cy="12" r="3"/><circle cx="19" cy="5" r="3"/><circle cx="19" cy="19" r="3"/><path d="m8 11 8-5M8 13l8 5"/>',
  shield: '<path d="M12 22s7-3 7-10V5l-7-3-7 3v7c0 7 7 10 7 10Z"/><path d="m9 12 2 2 4-4"/>',
  map: '<path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3V6ZM9 3v15m6-12v15"/>',
  bell: '<path d="M18 8a6 6 0 1 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  pin: '<path d="M19 10c0 5-7 10-7 10s-7-5-7-10a7 7 0 1 1 14 0Z"/><circle cx="12" cy="10" r="2"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="m16 16 4 4"/>',
  shelter: '<path d="m3 11 9-7 9 7m-3-2v11h-4v-6h-4v6H6V9"/>',
  hospital: '<path d="M12 5v14M5 12h14" stroke-width="3"/>',
  locate: '<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3"/>',
  reset: '<path d="M3 12a9 9 0 1 1 2.5 6.2M3 5v7h7"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
};
const icon = (name) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
const escape = (value = "") => String(value).replace(/[&<>"']/g, (character) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[character]);
const number = new Intl.NumberFormat("ko-KR");
const count = (value) => number.format(value);
const types = { shelter: "민방위 대피시설", hospital: "응급의료기관" };
const CHEONGJU = "4311000000";
const SEJONG = "3611000000";
const DEMO_POINT = [36.6424, 127.489];
const KOREA_CENTER = [36.3, 127.75];
const PAGE_SIZE = 36;
const DEFAULT_RADIUS_KM = 30;
const mobileLayout = matchMedia("(max-width: 760px)");
const compactDesktop = matchMedia("(min-width: 761px) and (max-width: 1199px)");
const ALERT_SCOPES = { direct: "시·군·구 직접 지정", wide: "상위 지역·전국 대상", unknown: "지역 코드 미확인" };
const ARCHIVE_ZERO = "#edf3eb";
const ARCHIVE_COLORS = ["#cae6d3", "#94cdae", "#54a783", "#16674e"];
const ARCHIVE_UNMATCHED = "#d5ddd9";

document.querySelectorAll("[data-icon]").forEach((element) => {
  element.innerHTML = icon(element.dataset.icon);
});

const { regions } = window.SAFEON_CATALOG;
let facilities = [];
const geometry = window.SAFEON_BOUNDARIES;
const shapes = new Map(geometry.features.map((feature) => [feature.properties.code, feature]));
const archiveDistricts = geometry.features.filter(({ properties: { code, province } }) =>
  code === SEJONG || (!province && code !== `boundary-${SEJONG}`));
const archiveDistrictCodes = new Set(archiveDistricts.map(({ properties }) => properties.code).filter((code) => regions[code]));
const facilityById = new Map(facilities.map((row) => [row.id, row]));
const sortedRegions = Object.entries(regions).sort((a, b) => a[1].localeCompare(b[1], "ko"));
const state = {
  view: "facilities", region: null, kind: "all", origin: null,
  demo: false, nearby: false, selectedFacility: "", selectedAlert: null,
  facilityDetailOpen: false, archiveView: "message",
  facilityLimit: PAGE_SIZE, alertLimit: PAGE_SIZE, locationNotice: "", radiusKm: DEFAULT_RADIUS_KM,
  locationAccuracy: null,
};
let messages = [];
let archiveStart = "";
let archiveEnd = "";
let messageLoad;
let messageState = "idle";
let visibleFacilities = [];
let visibleAlerts = [];
let distances = new Map();
let toastTimeout;
let locationRequest = 0;
let archiveMap;
let archiveLayer;

const map = L.map("map", { minZoom: 6, maxZoom: 19, zoomControl: false }).setView(KOREA_CENTER, 7);
L.control.zoom({ position: "topright" }).addTo(map);
map.attributionControl.setPrefix(false);
map.attributionControl.addAttribution(
  '<a href="https://github.com/KnellBalm/kr-admin-geojson" target="_blank" rel="noopener">국가공간정보포털 · 공공데이터포털 경계</a>',
);
setupBackgroundMap();
const markerLayer = L.layerGroup().addTo(map);
const positionLayer = L.layerGroup().addTo(map);
let facilityMapTimer;
map.on("moveend", () => {
  clearTimeout(facilityMapTimer);
  facilityMapTimer = setTimeout(drawMarkers, 120);
});
if (typeof ResizeObserver === "function") {
  new ResizeObserver(() => map.invalidateSize({ pan: false, debounceMoveend: true }))
    .observe($("map"));
}

function setupBackgroundMap() {
  const pane = map.createPane("districtBackground");
  pane.style.zIndex = "180";
  pane.style.pointerEvents = "none";
  L.geoJSON(geometry, {
    interactive: false,
    renderer: L.canvas({ pane: "districtBackground" }),
    style: (feature) => feature.properties.province
      ? { color: "#88a89d", opacity: .95, weight: 1.2, fillColor: "#f4f7f1", fillOpacity: .85 }
      : { color: "#a5bbb2", opacity: .8, weight: 1, fill: false },
  }).addTo(map);

  const label = $("map-background-label");
  const setBackground = (message) => {
    if (label.textContent !== message) label.textContent = message;
    label.hidden = !message;
  };
  if (!["http:", "https:"].includes(window.location.protocol)) {
    setBackground("행정구역 지도 · 배경 지도는 로컬 서버에서 열 수 있어요");
    return;
  }

  const tiles = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxNativeZoom: 19,
    opacity: 0,
    updateWhenZooming: false,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  });
  const failedTiles = new Set();
  const loadedTiles = new Set();
  let timer;
  const fallback = () => {
    tiles.setOpacity(0);
    setBackground("행정구역 지도 · 온라인 배경 연결 대기");
  };
  tiles.on("loading", () => {
    clearTimeout(timer);
    timer = setTimeout(fallback, 4000);
  });
  tiles.on("tileload", ({ tile }) => {
    loadedTiles.add(tile);
    failedTiles.delete(tile);
  });
  tiles.on("tileerror", ({ tile }) => {
    failedTiles.add(tile);
    fallback();
  });
  const showCompleteBackground = () => {
    clearTimeout(timer);
    if (failedTiles.size === 0 && loadedTiles.size > 0) {
      tiles.setOpacity(1);
      setBackground("");
    } else {
      fallback();
    }
  };
  tiles.on("tileunload", ({ tile }) => {
    loadedTiles.delete(tile);
    if (failedTiles.delete(tile)) {
      queueMicrotask(() => {
        if (!tiles.isLoading()) showCompleteBackground();
      });
    }
  });
  tiles.on("load", showCompleteBackground);
  setBackground("온라인 배경 지도 불러오는 중");
  tiles.addTo(map);
}

function option(value, name) {
  return new Option(name, value);
}

const regionPrompt = option("select-region", "지역 선택");
regionPrompt.disabled = true;
$("region").append(regionPrompt, option("", "전국"), ...sortedRegions.map(([code, name]) => option(code, name)));

function timestamp(value) {
  return value ? `${value} (KST)` : "시각 미제공";
}

$("data-updates").innerHTML = [
  ["재난문자 마지막 발송", "API 접속 후 확인"],
  ["재난문자 자료 마지막 갱신", "API 접속 후 확인"],
  ["대피시설 자료 마지막 갱신", "원본 갱신 시각 미제공"],
  ["응급의료기관 자료 마지막 갱신", "원본에 갱신 시각 미제공"],
].map(([title, value]) => `<dt>${escape(title)}</dt><dd>${escape(value)}</dd>`).join("");

function toast(message) {
  clearTimeout(toastTimeout);
  $("map-status").textContent = message;
  $("map-status").hidden = false;
  toastTimeout = setTimeout(() => { $("map-status").hidden = true; }, 6200);
}

function sameOrChild(parent, child) {
  if (!parent) return true;
  if (!child) return false;
  return parent === child || (regions[child] || "").startsWith(`${regions[parent]} `);
}

function regionLabel(code) {
  return code === null ? "지역 선택" : (regions[code] || "전국");
}

function positionLabel() {
  return state.demo ? "시연 위치" : state.locationAccuracy > 1000 ? "추정 위치" : "내 위치";
}

function selectedRegionLabel() {
  return state.nearby ? `${positionLabel()} 반경 ${state.radiusKm} km` : regionLabel(state.region);
}

function distance(row) {
  if (!state.origin) return Infinity;
  if (row.distance_m !== null && row.distance_m !== undefined) return row.distance_m / 1000;
  if (!row.point) return Infinity;
  if (!distances.has(row.id)) {
    distances.set(row.id, map.distance(state.origin, row.point) / 1000);
  }
  return distances.get(row.id);
}

function distanceText(km) {
  if (!Number.isFinite(km)) return "";
  return km < 1 ? `${count(Math.round(km * 1000))} m` : `${count(Number(km.toFixed(1)))} km`;
}

function searchKey(value) {
  return String(value).normalize("NFKC").toLocaleLowerCase("ko").replace(/\s+/g, "");
}



function makeCard({ id, kind, meta, title, subtitle, aside, active }) {
  const symbol = kind === "alert" ? "bell" : kind;
  return `<button type="button" class="list-card" data-id="${escape(id)}" aria-current="${active}">
    <span class="card-icon ${kind}">${icon(symbol)}</span>
    <span class="card-content"><span class="card-meta">${escape(meta)}</span>
    <span class="card-name">${escape(title)}</span><span class="card-address">${escape(subtitle)}</span>
    ${kind === "alert" ? `<span class="scope-tag">${escape(aside)}</span>` : ""}</span>
    ${kind === "alert" ? "" : `<span class="card-distance">${escape(aside)}</span>`}</button>`;
}

function empty(message) {
  return `<p class="empty">${escape(message)}</p>`;
}

function renderList(cards, total, limit) {
  $("results").innerHTML = cards.join("") + (total > limit
    ? `<button class="load-more" type="button" data-action="more">더 보기 · ${count(total - limit)}건</button>` : "");
}

function renderFacilities() { return apiRenderFacilities(); }

function detailFields(pairs) {
  return `<dl class="detail-grid">${pairs.map(([title, value, isLink]) => {
    const safeValue = value || "정보 미제공";
    const phone = isLink && /^\+?[\d\s()-]{5,24}$/.test(safeValue) ? safeValue.replace(/[^+\d]/g, "") : "";
    return `<div><dt>${escape(title)}</dt><dd>${phone
      ? `<a href="tel:${phone}">${escape(safeValue)}</a>` : escape(safeValue)}</dd></div>`;
  }).join("")}</dl>`;
}

function facilityDirectionsUrl(row) {
  if (row.point?.length !== 2 || !row.point.every(Number.isFinite)) return null;
  const [lat, lon] = row.point;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return `https://map.kakao.com/link/to/${encodeURIComponent(row.name || "선택 시설")},${lat},${lon}`;
}

function renderFacilityDetail(row) {
  if (!row) {
    $("detail-content").innerHTML = '<h2>시설 상세</h2><p class="detail-subtitle">목록에서 시설을 선택하면 주소와 세부 정보를 볼 수 있어요.</p>';
    return;
  }
  const shelter = row.kind === "shelter";
  const capacity = /^\d+$/.test(String(row.capacity ?? "")) ? `${count(Number(row.capacity))}명` : row.capacity;
  const fields = shelter ? [
    ["운영 상태 · 원본", row.status], ["최대 수용 인원", capacity],
    ["지상·지하 구분", row.level],
  ] : [["연락처", row.phone, true]];
  const directionsUrl = facilityDirectionsUrl(row);
  const km = distance(row);
  $("detail-content").innerHTML = `<div class="facility-detail-top">
    <span class="detail-tag ${row.kind}"><i class="category-dot ${row.kind}"></i>${types[row.kind]}</span>
    <button type="button" class="facility-detail-close" data-action="close" aria-label="시설 상세 닫기" title="시설 상세 닫기">${icon("close")}</button>
    </div>
    <h2>${escape(row.name || "시설명 미제공")}</h2><p class="detail-subtitle">${escape(row.address || "주소 미제공")}</p>
    ${Number.isFinite(km) ? `<div class="distance-panel"><span>${positionLabel()}에서 직선거리</span>
      <strong>${distanceText(km)}</strong></div>` : ""}
    ${detailFields(fields.filter(([, value]) => value !== null && value !== undefined && value !== ""))}
    ${shelter ? "" : '<p class="detail-note">진료 가능 여부는 방문 전 병원에 문의해 주세요.</p>'}
    ${row.note ? `<p class="detail-note">${escape(row.note)} · 주소는 목록에서 확인할 수 있어요.</p>` : ""}
    <div class="detail-actions">${row.point ? `<button type="button" class="detail-action" data-action="center">${icon("pin")}지도에서 보기</button>` : ""}
    ${directionsUrl ? `<a class="detail-action directions-action" href="${escape(directionsUrl)}" target="_blank" rel="noopener noreferrer">${icon("map")}카카오맵 길찾기 ↗</a>` : ""}</div>`;
}

function loadMessages() { return apiLoadMessages(); }



function renderAlerts() { return apiRenderAlerts(); }

function renderAlertDetail(message) { return apiRenderAlertDetail(message); }



function fitArchiveMap() {
  archiveMap.fitBounds(archiveLayer.getBounds(), { padding: [14, 14], animate: false });
}

function setupArchiveMap() {
  archiveMap = L.map("archive-map", { maxZoom: 13, zoomSnap: 0.25, scrollWheelZoom: false, zoomControl: false })
    .setView(KOREA_CENTER, 7);
  L.control.zoom({ position: "topright" }).addTo(archiveMap);
  archiveMap.attributionControl.setPrefix(false);
  archiveMap.attributionControl.addAttribution(
    '<a href="https://github.com/KnellBalm/kr-admin-geojson" target="_blank" rel="noopener">행정구역 경계 출처</a>',
  );
  archiveLayer = L.geoJSON(archiveDistricts, {
    style: ({ properties }) => ({ interactive: archiveDistrictCodes.has(properties.code) }),
    onEachFeature: ({ properties: { code } }, layer) => {
      if (archiveDistrictCodes.has(code)) layer.on("click", () => selectRegion(code));
      layer.bindTooltip(document.createElement("span"), { className: "archive-map-tooltip", direction: "top" });
    },
  }).addTo(archiveMap);
  archiveLayer.eachLayer((layer) => {
    const { code } = layer.feature.properties;
    if (!archiveDistrictCodes.has(code)) return;
    const path = layer.getElement();
    path.setAttribute("role", "button");
    path.setAttribute("tabindex", "0");
    path.setAttribute("data-region", code);
    path.addEventListener("focus", () => layer.openTooltip());
    path.addEventListener("blur", () => layer.closeTooltip());
    path.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      selectRegion(code);
    });
  });
  $("archive-map-reset").addEventListener("click", fitArchiveMap);
  if (typeof ResizeObserver === "function") {
    new ResizeObserver(() => {
      if (!$("archive-map-view").hidden) archiveMap.invalidateSize({ debounceMoveend: true });
    }).observe($("archive-map"));
  }
  fitArchiveMap();
}

function archiveDirectCounts() {
  const linkedCodes = new Set((apiMetadata?.regions || []).map((r) => r.code));
  // Use only the linked districts actually painted on the map for its color scale.
  return new Map((apiMapStatistics?.by_region || [])
    .filter((r) => archiveDistrictCodes.has(r.code) && linkedCodes.has(r.code))
    .map((r) => [r.code, r.count]));
}

function renderArchiveMap(alerts, from, to, type, dateProblem) {
  $("archive-map-context").textContent = dateProblem || `${from} ~ ${to} · ${type || "모든 재난 유형"} · 전국 지역별 비교`;
  for (const id of ["archive-map-frame", "archive-map-legend", "archive-map-selection", "archive-map-note"]) {
    $(id).hidden = Boolean(dateProblem);
  }
  if (dateProblem) return;
  if (!archiveMap) setupArchiveMap();
  archiveMap.invalidateSize({ debounceMoveend: true });
  const counts = archiveDirectCounts(alerts);
  const largest = Math.max(0, ...counts.values());
  const step = Math.max(1, Math.ceil(largest / ARCHIVE_COLORS.length));
  const legend = [[ARCHIVE_ZERO, "0건"]];
  for (let start = 1; start <= largest; start += step) {
    const end = Math.min(largest, start + step - 1);
    const label = start === end ? count(start) : `${count(start)}–${count(end)}`;
    legend.push([ARCHIVE_COLORS[Math.floor((start - 1) / step)], `${label}건`]);
  }
  legend.push([ARCHIVE_UNMATCHED, "지역 연결 미확인"]);
  $("archive-map-legend").innerHTML = legend.map(([color, label]) =>
    `<li><i aria-hidden="true" style="background:${color}"></i>${label}</li>`).join("");
  let selectedText = state.region ? `선택 지역 · ${regionLabel(state.region)}` : "지도에서 지역을 선택하면 해당 지역의 문자 목록을 볼 수 있어요.";
  archiveLayer.eachLayer((layer) => {
    const { code, name } = layer.feature.properties;
    const matched = archiveDistrictCodes.has(code) && apiMetadata?.regions.some((r) => r.code === code);
    const frequency = counts.get(code) || 0;
    const selected = Boolean(matched && state.region && (code === state.region ||
      (!archiveDistrictCodes.has(state.region) && sameOrChild(state.region, code))));
    const fillColor = matched ? (frequency ? ARCHIVE_COLORS[Math.floor((frequency - 1) / step)] : ARCHIVE_ZERO) : ARCHIVE_UNMATCHED;
    layer.setStyle({
      color: selected ? "#123e32" : "#fff", weight: selected ? 2.5 : 0.9,
      opacity: 1, fillColor, fillOpacity: 1,
    });
    const label = matched ? `${regionLabel(code)} · ${count(frequency)}건` : `${name} · 지역 연결 미확인`;
    layer.getTooltip().getContent().textContent = label;
    if (matched) {
      layer.getElement().setAttribute("aria-label", label);
      layer.getElement().setAttribute("aria-pressed", String(code === state.region));
    }
    if (code === state.region) selectedText = label;
  });
  $("archive-map-selection").textContent = selectedText;
  $("archive-map-note").textContent = "지도는 전국 지역별 건수를 비교합니다. 검색·기간·재난 유형·긴급등급·문자 활용 범위를 적용하며, 지역 선택은 목록과 통계에만 적용합니다. 색상 구간은 지도에 표시되는 시·군·구 건수 기준입니다. 해당 지역과 확인된 하위 수신지역의 고유 문자 ID를 집계하며, 상위 지역 발송을 하위 지역에 임의 배분하지 않습니다. 경계 코드·기준 시점이 다른 지역은 연결 미확인으로 표시합니다.";
}

function groupFacilityMarkers(rows, project, cellSize = 54) {
  const groups = new Map();
  for (const row of rows) {
    const point = project(row.point);
    const key = `${Math.floor(point.x / cellSize)}:${Math.floor(point.y / cellSize)}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups.values()];
}

function drawFacilityMarker(row) {
  const active = state.selectedFacility === row.id && (state.facilityDetailOpen || mobileLayout.matches);
  const marker = L.marker(row.point, {
    icon: L.divIcon({ className: "",
      html: `<span class="map-pin ${row.kind}${active ? " active" : ""}">${icon(row.kind)}</span>`,
      iconSize: [31, 31], iconAnchor: [15, 15] }),
    alt: `${types[row.kind]} ${row.name}`, title: row.name, zIndexOffset: active ? 400 : 0,
  }).addTo(markerLayer);
  const tooltip = document.createElement("span");
  tooltip.textContent = row.name;
  marker.bindTooltip(tooltip, { direction: "top", className: "facility-tooltip" });
  marker.on("click", () => chooseFacility(row, false, true));
}

function showFacilityCluster(rows, point) {
  const content = document.createElement("div");
  content.className = "cluster-popup";
  const heading = document.createElement("strong");
  heading.textContent = `이곳의 시설 ${count(rows.length)}개`;
  content.append(heading);
  const zoom = document.createElement("button");
  zoom.type = "button"; zoom.className = "cluster-zoom"; zoom.textContent = "확대해서 보기";
  zoom.addEventListener("click", () => {
    map.closePopup();
    map.fitBounds(L.latLngBounds(rows.map((row) => row.point)), {
      padding: [30, 30], maxZoom: Math.min(19, map.getZoom() + 3), animate: false,
    });
  });
  content.append(zoom);
  const list = document.createElement("div");
  list.className = "cluster-facilities";
  for (const row of rows) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = `${types[row.kind]} · ${row.name}`;
    button.addEventListener("click", () => { map.closePopup(); chooseFacility(row, true, true); });
    list.append(button);
  }
  content.append(list);
  L.popup({ maxWidth: 290 }).setLatLng(point).setContent(content).openOn(map);
}

function drawMarkers() {
  markerLayer.clearLayers();
  const rows = apiMapFacilityRows();
  if (state.view !== "facilities") return;
  const selected = state.facilityDetailOpen ? facilityById.get(state.selectedFacility) : null;
  const groups = groupFacilityMarkers(rows.filter((row) => row.id !== selected?.id),
    (point) => map.latLngToContainerPoint(point));
  let clusters = 0;
  for (const group of groups) {
    if (group.length === 1) { drawFacilityMarker(group[0]); continue; }
    clusters++;
    const point = [0, 1].map((axis) => group.reduce((sum, row) => sum + row.point[axis], 0) / group.length);
    const kind = group.every((row) => row.kind === "hospital") ? "hospital"
      : group.every((row) => row.kind === "shelter") ? "shelter" : "mixed";
    L.marker(point, {
      icon: L.divIcon({ className: "", html: `<span class="facility-cluster ${kind}">${count(group.length)}</span>`,
        iconSize: [42, 42], iconAnchor: [21, 21] }),
      alt: `시설 ${group.length}개 묶음`, title: `시설 ${group.length}개 · 눌러서 목록 보기`,
    }).addTo(markerLayer).on("click", () => showFacilityCluster(group, point));
  }
  if (selected?.point && map.getBounds().contains(selected.point)) drawFacilityMarker(selected);
  if (apiFacilityMap.status === "ready") {
    $("map-results").textContent = rows.length
      ? `지도 영역 ${count(rows.length)}개${clusters ? ` · 숫자는 묶인 시설 수 (${count(clusters)}곳)` : ""}`
      : "이 지도 영역에는 조건에 맞는 시설이 없어요.";
  }
}

function drawPosition() {
  positionLayer.clearLayers();
  if (!state.origin) return;
  if (!state.demo && state.locationAccuracy > 0) {
    L.circle(state.origin, { radius: state.locationAccuracy, color: "#2469dd", weight: 1,
      fillColor: "#2469dd", fillOpacity: .08, interactive: false }).addTo(positionLayer);
  }
  const marker = L.marker(state.origin, {
    zIndexOffset: 650,
    icon: L.divIcon({ className: "", html: `<span class="user-point${state.demo ? " demo" : ""}"></span>`,
      iconSize: [19, 19], iconAnchor: [9, 9] }),
    alt: state.demo ? "청주 시연 위치" : positionLabel(),
  }).addTo(positionLayer);
  marker.bindTooltip(state.demo ? "청주 시연 위치" : `${positionLabel()}${state.locationAccuracy !== null ? ` · 정확도 약 ±${distanceText(state.locationAccuracy / 1000)}` : ""}`);
}

function targetShapes(codes) {
  const selected = new Set();
  for (const code of codes) {
    if (shapes.has(code)) selected.add(shapes.get(code));
    else if (regions[code]) {
      for (const [childCode, shape] of shapes) {
        if (sameOrChild(code, childCode)) selected.add(shape);
      }
    }
  }
  return [...selected];
}

function updateMap(focus = false) {
  $("map-context").textContent = state.region === null && !state.nearby
    ? "주변 안전시설" : `${selectedRegionLabel()} · 시설 지도`;
  if (focus) {
    if (state.nearby) map.fitBounds(L.latLng(state.origin).toBounds(state.radiusKm * 2000),
      { padding: [30, 35], maxZoom: 15, animate: false });
    else focusRegion();
  }
  drawMarkers();
}

function focusRegion() {
  if (state.region === CHEONGJU) {
    map.setView(DEMO_POINT, 13);
    return;
  }
  const areas = targetShapes([state.region]);
  if (areas.length) {
    const bounds = L.geoJSON(areas).getBounds();
    if (bounds.isValid()) map.fitBounds(bounds, { padding: [25, 36], maxZoom: 13 });
  } else if (!state.region) {
    map.setView(KOREA_CENTER, 7);
  } else {
    const first = facilities.find((row) => sameOrChild(state.region, row.region) && row.point);
    if (first) map.setView(first.point, 11);
  }
}

function render(focus = false) {
  const { view } = state;
  const connectionsView = view === "connections";
  $("workspace").hidden = connectionsView;
  $("connections").hidden = !connectionsView;
  if (connectionsView) {
    document.querySelectorAll("[data-tab]").forEach((button) => button.setAttribute("aria-pressed", String(button.dataset.tab === view)));
    renderConnections();
    return;
  }
  const isFacilities = view === "facilities";
  $("workspace").dataset.view = view;
  $("browse-title").textContent = isFacilities ? "주변 안전시설" : "재난문자 이력";
  $("facility-controls").hidden = !isFacilities;
  $("alert-controls").hidden = isFacilities;
  $("sort").hidden = !isFacilities;
  $("sort").querySelector('option[value="distance"]').disabled = !state.origin;
  if (!state.origin) $("sort").value = "name";
  $("region").value = state.region ?? "select-region";
  $("radius").value = String(state.radiusKm);
  $("radius").disabled = $("nearby-search").disabled = !state.origin;
  $("radius-note").textContent = state.origin
    ? `${positionLabel()}에서 직선거리로 검색합니다.`
    : "내 위치 또는 시연 위치를 선택하면 반경을 검색할 수 있어요.";
  $("location-hint").textContent = state.locationNotice;
  $("location-hint").hidden = !state.locationNotice;
  const mapWasHidden = $("map-panel").hidden;
  $("map-panel").hidden = !isFacilities;
  $("archive-stats").hidden = isFacilities;
  const archiveReady = !isFacilities && messageState === "ready";
  const showArchiveMap = archiveReady && state.archiveView === "map";
  $("archive-switch").hidden = !archiveReady;
  $("archive-map-view").hidden = !showArchiveMap;
  $("detail-content").hidden = showArchiveMap;
  $("archive-switch").querySelectorAll("[data-archive-view]").forEach((button) => {
    button.setAttribute("aria-pressed", String(button.dataset.archiveView === state.archiveView));
  });
  document.querySelectorAll("[data-tab], [data-kind]").forEach((button) => {
    const { tab, kind } = button.dataset;
    button.setAttribute("aria-pressed", String(tab === view || kind === state.kind));
  });
  if (isFacilities) {
    const detailWasOpen = $("workspace").dataset.detailOpen;
    renderFacilities();
    if (mapWasHidden || detailWasOpen !== $("workspace").dataset.detailOpen) map.invalidateSize();
    updateMap(focus);
  } else if (messageState === "ready") {
    renderAlerts();
  } else {
    $("result-count").textContent = "";
    $("results").innerHTML = messageState === "failed"
      ? empty(apiRequests.alerts.error || "재난문자 API에 연결하지 못했어요.") + '<button type="button" class="load-more" data-action="retry">다시 불러오기</button>'
      : empty("재난문자 자료를 불러오는 중이에요.");
    $("detail-content").innerHTML = "";
    $("archive-stats").innerHTML = "";
  }
}

async function setView(view, focus = false) {
  state.view = view;
  if (view !== "facilities") apiClearMapFacilities();
  if (view === "alerts" && state.region === null) state.region = "";
  apiDetailController?.abort();
  const loading = view === "alerts" && messageState !== "ready" ? loadMessages() : null;
  render(focus);
  if (loading) {
    await loading;
    if (state.view === view) render();
  }
}

function chooseFacility(row, center, scroll) {
  if (!row) return;
  facilityById.set(row.id, row);
  state.selectedFacility = row.id;
  state.facilityDetailOpen = true;
  render();
  if (row.point) showFacilityPoint(row.point, center);
  if (scroll) {
    if (mobileLayout.matches) $("detail").scrollIntoView({ block: "start" });
    else $("detail").querySelector(".facility-detail-close")?.focus({ preventScroll: true });
  }
}

function showFacilityPoint(point, center) {
  if (center) map.setView(point, Math.max(map.getZoom(), 14), { animate: false });
  if (compactDesktop.matches && state.facilityDetailOpen) {
    const mapRight = $("map-panel").getBoundingClientRect().right;
    const drawerLeft = $("detail").getBoundingClientRect().left;
    map.panInside(point, {
      paddingTopLeft: [24, 36], paddingBottomRight: [mapRight - drawerLeft + 26, 28],
      animate: false,
    });
  }
}

function closeFacilityDetail() {
  const selected = state.selectedFacility;
  state.facilityDetailOpen = false;
  render();
  const card = $("results").querySelector(`[data-id="${CSS.escape(selected)}"]`);
  (card || $("query")).focus({ preventScroll: true });
}

function pointInRing([lat, lng], ring) {
  let inside = false;
  for (let i = 0, previous = ring.length - 1; i < ring.length; previous = i++) {
    const [x1, y1] = ring[previous];
    const [x2, y2] = ring[i];
    if ((y1 > lat) !== (y2 > lat) && lng < x1 + (x2 - x1) * (lat - y1) / (y2 - y1)) {
      inside = !inside;
    }
  }
  return inside;
}

function regionAt(point) {
  const match = geometry.features.find((feature) => {
    const { code, province } = feature.properties;
    if (!regions[code] || (province && code !== "3611000000")) return false;
    const { type, coordinates } = feature.geometry;
    const polygons = type === "Polygon" ? [coordinates] : coordinates;
    return polygons.some(([outer, ...holes]) =>
      pointInRing(point, outer) && !holes.some((ring) => pointInRing(point, ring)));
  });
  return match?.properties.code ?? null;
}

function cancelPositionRequest() {
  locationRequest += 1;
  $("locate").disabled = false;
  state.locationNotice = "";
}

function selectRegion(code) {
  cancelPositionRequest();
  state.linkedAlert = null;
  state.region = code;
  state.nearby = false;
  state.facilityLimit = state.alertLimit = PAGE_SIZE;
  render(true);
}

function setPosition(point, demo, initial = false, accuracy = null) {
  cancelPositionRequest();
  if (!state.origin) $("sort").value = "distance";
  state.origin = point;
  state.demo = demo;
  state.locationAccuracy = !demo && Number.isFinite(accuracy) && accuracy >= 0 ? accuracy : null;
  state.locationNotice = demo ? "청주 시연 위치를 사용 중입니다. 실제 위치는 ‘내 위치’로 확인해 주세요."
    : state.locationAccuracy !== null ? `브라우저 위치 정확도 약 ±${distanceText(state.locationAccuracy / 1000)}.${state.locationAccuracy > 1000 ? " 오차 범위가 커서 실제 위치와 다를 수 있어요." : ""}`
    : "브라우저가 전달한 위치를 사용합니다. 정확도 정보는 제공되지 않았어요.";
  state.nearby = !demo;
  state.region = demo ? CHEONGJU : regionAt(point);
  state.facilityLimit = state.alertLimit = PAGE_SIZE;
  state.selectedFacility = "";
  state.facilityDetailOpen = false;
  distances = new Map();
  drawPosition();
  if (initial) render(true);
  else {
    $("query").value = "";
    setView("facilities", true);
    toast(demo ? "청주 시연 위치를 사용합니다." : `${positionLabel()}를 기준으로 주변 시설을 표시해요.`);
  }
}

function findPosition(initial = false) {
  const discardDemo = state.demo;
  if (discardDemo) {
    // A failed location request must never leave the demo coordinate as its result.
    cancelPositionRequest();
    state.origin = null; state.demo = false; state.locationAccuracy = null;
    state.nearby = false; state.region = null;
    state.selectedFacility = ""; state.facilityDetailOpen = false;
    distances = new Map();
    drawPosition();
  }
  if (!navigator.geolocation) {
    state.locationNotice = "이 브라우저에서는 위치를 확인할 수 없어요. 지역을 선택해 주세요.";
    render(discardDemo);
    return;
  }
  const request = ++locationRequest;
  $("locate").disabled = true;
  state.locationNotice = "현재 위치를 확인하고 있어요.";
  render(discardDemo);
  const failed = ({ code }) => {
    if (request !== locationRequest) return;
    cancelPositionRequest();
    state.locationNotice = code === 1 ? "위치 권한이 꺼져 있어요. 브라우저에서 위치를 허용한 뒤 ‘내 위치’를 다시 눌러주세요. 지역을 직접 선택할 수도 있어요."
      : code === 3 ? "위치 확인 시간이 초과됐어요. ‘내 위치’를 다시 누르거나 지역을 선택해 주세요."
      : "브라우저에서 현재 위치를 확인할 수 없어요. 지역을 직접 선택해 주세요.";
    render(discardDemo);
    if (!initial) toast(state.locationNotice);
  };
  navigator.geolocation.getCurrentPosition(({ coords }) => {
    if (request !== locationRequest) return;
    if (!Number.isFinite(coords.latitude) || !Number.isFinite(coords.longitude) ||
        Math.abs(coords.latitude) > 90 || Math.abs(coords.longitude) > 180) { failed({ code: 2 }); return; }
    setPosition([coords.latitude, coords.longitude], false, initial, coords.accuracy);
  }, failed, { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
}

function searchNearby() {
  if (!state.origin) return;
  const radius = Number($("radius").value);
  if (![1, 3, 5, 10, 30].includes(radius)) return;
  state.radiusKm = radius;
  state.nearby = true;
  state.region = regionAt(state.origin);
  state.facilityLimit = PAGE_SIZE;
  state.facilityDetailOpen = false;
  state.selectedFacility = "";
  render(true);
}

function resetFilters() {
  cancelPositionRequest();
  state.linkedAlert = null;
  state.region = "";
  state.nearby = false;
  state.facilityLimit = state.alertLimit = PAGE_SIZE;
  if (state.view === "facilities") {
    $("query").value = "";
    $("include-inactive").checked = false;
    $("sort").value = state.origin ? "distance" : "name";
    state.kind = "all";
    state.radiusKm = DEFAULT_RADIUS_KM;
    state.selectedFacility = "";
    state.facilityDetailOpen = false;
  } else {
    for (const id of ["alert-query", "alert-type", "alert-level", "alert-from", "alert-to"]) $(id).value = "";
    $("alert-scope").value = "all";
    $("alert-sort").value = "created_desc";
    state.selectedAlert = null;
  }
  render(true);
}

document.querySelector(".navigation").addEventListener("click", (event) => {
  const button = event.target.closest("[data-tab]");
  if (button) setView(button.dataset.tab, true);
});
$("region").addEventListener("change", () => selectRegion($("region").value));
$("radius").addEventListener("change", searchNearby);
$("nearby-search").addEventListener("click", searchNearby);
$("reset-filters").addEventListener("click", resetFilters);
$("map-results").addEventListener("click", (event) => {
  if (event.target.closest("[data-map-retry]")) { apiFacilityMap.key = null; drawMarkers(); }
});
$("facility-filters").addEventListener("click", (event) => {
  const button = event.target.closest("[data-kind]");
  if (!button) return;
  state.kind = button.dataset.kind;
  state.facilityLimit = PAGE_SIZE;
  render();
});
for (const [id, event] of [["query", "input"], ["sort", "change"], ["include-inactive", "change"],
  ["alert-query", "input"], ["alert-type", "change"], ["alert-scope", "change"],
  ["alert-from", "change"], ["alert-to", "change"], ["alert-level", "change"], ["alert-sort", "change"]]) {
  $(id).addEventListener(event, () => {
    state.linkedAlert = null;
    state.facilityLimit = state.alertLimit = PAGE_SIZE;
    render();
  });
}
$("results").addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  if (button.dataset.action === "retry") apiRetry();
  else if (button.dataset.action === "more") {
    if (state.view === "facilities") state.facilityLimit += PAGE_SIZE;
    else state.alertLimit += PAGE_SIZE;
    render();
  } else if (state.view === "facilities") {
    const row = facilityById.get(button.dataset.id);
    if (row) chooseFacility(row, true, true);
  } else if (state.view === "alerts") {
    state.linkedAlert = null;
    state.selectedAlert = messages.find((r) => r.id === button.dataset.id);
    state.archiveView = "message";
    render();
    if (mobileLayout.matches) $("detail").scrollIntoView({ block: "start" });
  }
});
$("archive-switch").addEventListener("click", (event) => {
  const view = event.target.closest("[data-archive-view]")?.dataset.archiveView;
  if (!view || view === state.archiveView) return;
  state.archiveView = view;
  render();
});
$("detail").addEventListener("click", (event) => {
  const action = event.target.closest("[data-action]")?.dataset.action;
  if (action === "close") {
    closeFacilityDetail();
    return;
  }
  if (action === "center") chooseFacility(facilityById.get(state.selectedFacility), true, false);
  if (action && mobileLayout.matches) $("map").scrollIntoView({ block: "center" });
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && state.view === "facilities" && state.facilityDetailOpen && !mobileLayout.matches) {
    closeFacilityDetail();
  }
});
mobileLayout.addEventListener("change", () => {
  if (state.view === "facilities") render();
});
compactDesktop.addEventListener("change", () => {
  if (state.view !== "facilities" || !compactDesktop.matches || !state.facilityDetailOpen) return;
  const point = facilityById.get(state.selectedFacility)?.point;
  if (point) {
    map.invalidateSize();
    showFacilityPoint(point, false);
  }
});
$("locate").addEventListener("click", () => findPosition());
$("demo-location").addEventListener("click", () => setPosition(DEMO_POINT, true));
findPosition(true);
