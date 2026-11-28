import {citySnapshot} from './city-routes.js?v=1';
import {sources, defaults, names, normalize, textName, loadCatalog, loadStops, loadLive, loadVehicles, point, timeLabel, etaLabel, loadTraffic} from './data.js?v=3';

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const make = (tag, text = '', className = '') => {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
};
const readFavorites = () => {
  try { return JSON.parse(localStorage.getItem('taoyuan-favorites-v1') || '[]').filter(route => route?.key && names[route.type]); }
  catch { return []; }
};

let favorites = readFavorites();
const catalogStorageKey = 'taoyuan-catalog-v1';
const catalogMaxAge = 24 * 60 * 60_000;
const routeBatchSize = 180;
const catalogTypes = Object.keys(names);
const catalogCache = readCatalogCache();
const catalogFailures = new Set();
let loadingCatalog = false;
let displayedRouteLimit = routeBatchSize;
let catalog = catalogRoutes();
let page = 'routes';
let filter = 'all';
let selected = catalog[0];
let direction = 0;
let stopGroups = [];
let vehicles = [];
let estimates = [];
let estimateTime = 0;
let map, layers, vehicleLayer, bounds;
let followEnabled = true;
let locationWatch = null;
let locationVersion = 0;
let location = null;
let locationNote = '等待定位授權…';
let refreshTimer;
const vehicleInterval = 30_000;
let detailVersion = 0;
let lastLive = null;
let trafficRows = [];
let trafficLoaded = false;

const taoyuanCenter = [24.99, 121.275];

function readCatalogCache() {
  try {
    const saved = JSON.parse(localStorage.getItem(catalogStorageKey) || '{}');
    return Object.fromEntries(catalogTypes.flatMap(type => {
      const entry = saved?.[type];
      const routes = Array.isArray(entry?.routes) && entry.routes.filter(route =>
        route?.type === type && typeof route.key === 'string' && typeof route.code === 'string' && typeof route.title === 'string'
      );
      return routes?.length && Number.isFinite(entry.updated) ? [[type, {routes, updated: entry.updated}]] : [];
    }));
  } catch {
    return {};
  }
}

function catalogRoutes() {
  const routes = new Map(defaults.map(route => [route.key, route]));
  for (const type of catalogTypes) {
    const entry = catalogCache[type];
    if (entry) {
      entry.routes.forEach(route => routes.set(route.key, route));
    } else if (type === 'city') {
      for (const [code, from, to, operator] of citySnapshot) {
        const key = 'city:' + code;
        if (!routes.has(key)) routes.set(key, {key, type, code, from, to, operator, title: from === to ? from + '（循環）' : from + '－' + to});
      }
    }
  }
  return [...routes.values()];
}

function catalogStatus(type) {
  if (page === 'favorites') return '';
  const types = type === 'all' ? catalogTypes : [type];
  const saved = types.filter(item => catalogCache[item]);
  if (loadingCatalog) return '正在載入路線 · ';
  if (catalogFailures.size === 0) return '';
  if (saved.length === 0 && type === 'coach') return '常用客運 · 目錄暫時無法更新 · ';
  if (saved.length < types.length) return type === 'city' ? '市區備用目錄 · ' : '含備用路線 · 部分目錄暫時無法更新 · ';
  return types.some(item => catalogFailures.has(item)) ? '顯示上次儲存的目錄 · ' : '';
}

function star(button, route) {
  const saved = favorites.some(item => item.key === route.key);
  button.textContent = saved ? '★' : '☆';
  button.setAttribute('aria-pressed', saved);
  button.setAttribute('aria-label', (saved ? '移除最愛 ' : '收藏路線 ') + route.code);
}

function toggleFavorite(route) {
  favorites = favorites.some(item => item.key === route.key) ? favorites.filter(item => item.key !== route.key) : [...favorites, route];
  try { localStorage.setItem('taoyuan-favorites-v1', JSON.stringify(favorites)); } catch { /* Use in-memory favorites until this tab closes. */ }
  star($('#detail-star'), selected);
  renderList();
}

function renderList() {
  const query = normalize($('#search').value);
  const routes = page === 'favorites' ? favorites : catalog;
  const shown = routes.filter(route => (
    (filter === 'all' || route.type === filter) && normalize([route.code, route.title, route.operator].join(' ')).includes(query)
  ));
  $('#catalog-label').textContent = catalogStatus(filter) + shown.length + ' 條路線';
  if (shown.length > displayedRouteLimit) $('#catalog-label').textContent += ' · 顯示前 ' + displayedRouteLimit + ' 條';
  const retry = $('#load-catalog');
  retry.hidden = page === 'favorites' || !catalogFailures.size || loadingCatalog;
  $('#more-routes-panel').hidden = shown.length <= displayedRouteLimit;
  $('#route-list').replaceChildren();
  if (!shown.length) {
    const message = page === 'favorites' && !favorites.length ? '點選路線旁的星號，就能在這裡找到它。'
      : loadingCatalog ? '正在載入，查詢結果會自動更新。' : '找不到符合的路線。';
    $('#route-list').append(make('li', message, 'empty'));
  }
  for (const route of shown.slice(0, displayedRouteLimit)) {
    const item = make('li');
    const link = make('button', '', 'route-button');
    if (selected.key === route.key) {
      item.className = 'active';
      link.setAttribute('aria-current', 'true');
    }
    const label = make('span');
    label.append(make('span', route.title, 'route-name'), make('span', route.operator || names[route.type], 'route-provider'));
    link.append(make('span', route.code, 'route-code ' + route.type), label);
    link.onclick = () => select(route, {scroll: true});
    const save = make('button', '', 'star');
    star(save, route);
    save.onclick = () => {
      toggleFavorite(route);
      const updated = [...$('#route-list').querySelectorAll('li')].find(row => row.dataset.key === route.key);
      (updated?.querySelector('.star') ?? (page === 'favorites' ? $('[data-page="favorites"]') : $('#search'))).focus();
    };
    item.dataset.key = route.key;
    item.append(link, save);
    $('#route-list').append(item);
  }
}

function setPage(value) {
  page = value;
  filter = 'all';
  displayedRouteLimit = routeBatchSize;
  $('#search').value = '';
  $$('.filters button').forEach(button => button.setAttribute('aria-pressed', button.dataset.filter === filter));
  $$('[data-page]').forEach(button => {
    if (button.dataset.page === page) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  const traffic = page === 'traffic';
  $('#transit').hidden = traffic;
  $('#traffic-panel').hidden = !traffic;
  $('#title').textContent = traffic ? '即時路況' : '桃園公車與客運';
  $('#subtitle').textContent = traffic ? '查看桃園道路車速與公車營運異動。' : '查路線、看車到哪了，收藏每天搭的那一班。';
  $('#list-title').textContent = page === 'favorites' ? '我的最愛' : '找路線';
  if (traffic && !trafficLoaded && !$('#traffic-refresh').disabled) refreshTraffic();
  if (!traffic) {
    map?.invalidateSize();
    if (page === 'favorites' && favorites.length && !favorites.some(route => route.key === selected.key)) select(favorites[0]);
    else renderList();
  }
  syncVehicleRefresh();
  syncTracking();
}

function initMap() {
  if (map || !window.L) return;
  $('#map').replaceChildren();
  map = L.map('map', {scrollWheelZoom: false}).setView(taoyuanCenter, 12);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    maxZoom: 19,
  }).addTo(map);
  layers = L.layerGroup().addTo(map);
  vehicleLayer = L.layerGroup().addTo(map);
}

function fitMap(reset = false) {
  if (!map) return;
  if (bounds?.isValid()) map.fitBounds(bounds, {padding: [24, 24], maxZoom: 15});
  else if (reset) map.setView(taoyuanCenter, 12);
}

function displayedStops() {
  const groups = stopGroups.filter(group => group.Direction === direction);
  const name = normalize(selected.code);
  return groups.find(group => normalize(textName(group.SubRouteName)) === name) ?? groups[0];
}

function renderDetail(reframe = false) {
  $('#route-meta').textContent = [names[selected.type], selected.operator].filter(Boolean).join(' · ');
  $('#route-title').textContent = selected.code + '　' + selected.title;
  star($('#detail-star'), selected);
  $('#official').href = sources[selected.type];
  $$('.directions button').forEach(button => button.setAttribute('aria-pressed', Number(button.dataset.direction) === direction));
  const group = displayedStops();
  const stops = [...(group?.Stops ?? [])].sort((a, b) => a.StopSequence - b.StopSequence);
  const focusSubroute = row => !group?.SubRouteUID || !row.SubRouteUID || row.SubRouteUID === group.SubRouteUID;
  const arrivals = new Map(estimates.filter(row => row.Direction === direction && focusSubroute(row)).map(row => [row.StopUID || row.StopID, row]));
  const markers = [];
  $('#stops-list').replaceChildren();
  $('#stops-empty').textContent = stops.length ? '' : '更新車輛位置時會一併查詢站牌及預估到站。';
  initMap();
  layers?.clearLayers();
  for (const stop of stops) {
    const position = point(stop.StopPosition);
    const name = textName(stop.StopName) || stop.StopUID;
    const item = make('li');
    const control = make('button', stop.StopSequence + '　' + name, 'stop-name');
    const row = arrivals.get(stop.StopUID || stop.StopID);
    item.append(control, make('span', etaLabel(row), 'eta'));
    $('#stops-list').append(item);
    const marker = position && map && L.circleMarker(position, {radius: 5, color: '#fff', weight: 2, fillColor: '#278255', fillOpacity: 1}).addTo(layers);
    control.disabled = !marker;
    if (marker) {
      markers.push(position);
      marker.bindPopup(make('div', name));
      control.onclick = () => { map.setView(position, 16); marker.openPopup(); };
    }
  }
  bounds = map && L.latLngBounds(markers);
  const active = renderVehicles(reframe);
  return active;
}

function fresh(vehicle) {
  const time = Date.parse(vehicle.GPSTime || vehicle.UpdateTime);
  const age = Date.now() - time;
  return age >= -60_000 && age <= 5 * 60_000 && vehicle.BusStatus !== 99;
}

function renderVehicles(reframe = false) {
  const active = vehicles.filter(vehicle => vehicle.Direction === direction && fresh(vehicle) && point(vehicle.BusPosition));
  const status = $('#follow-note');
  const button = $('#follow');
  button.setAttribute('aria-pressed', followEnabled);
  if (!map || !location || !followEnabled || page === 'traffic') {
    const message = !followEnabled ? '已暫停自動追蹤。' : location && !map ? '已定位，地圖尚未載入。' : locationNote;
    if (status.textContent !== message) status.textContent = message;
  }
  if (!map || page === 'traffic') return active.length;

  const canFollow = followEnabled && location;
  const nearest = canFollow ? active.reduce((best, vehicle) => {
    const position = point(vehicle.BusPosition);
    const distance = map.distance(location, position);
    return !best || distance < best.distance ? {vehicle, position, distance} : best;
  }, null) : null;
  vehicleLayer.clearLayers();
  if (canFollow) {
    L.circleMarker(location, {radius: 8, color: '#fff', weight: 2, fillColor: '#2563eb', fillOpacity: 1})
      .addTo(vehicleLayer).bindTooltip('你的位置');
    const distance = nearest && (nearest.distance < 1000
      ? Math.round(nearest.distance) + ' 公尺' : (nearest.distance / 1000).toFixed(1) + ' 公里');
    const plate = nearest?.vehicle.PlateNumb;
    const message = nearest ? '追蹤中 · ' + (plate ? plate + ' · ' : '') + '直線距離約 ' + distance
      : '已定位 · 本方向暫無可追蹤車輛。';
    if (status.textContent !== message) status.textContent = message;
  }
  const allBounds = L.latLngBounds([]);
  if (bounds?.isValid()) allBounds.extend(bounds);
  for (const vehicle of active) {
    const position = point(vehicle.BusPosition);
    const time = timeLabel(vehicle.GPSTime || vehicle.UpdateTime);
    const following = nearest?.vehicle === vehicle;
    const size = following ? 33 : 27;
    allBounds.extend(position);
    L.marker(position, {
      title: (following ? '最近車輛 ' : '車輛 ') + (vehicle.PlateNumb || selected.code),
      zIndexOffset: following ? 1000 : 0,
      icon: L.divIcon({html: '▰', className: 'bus-pin' + (following ? ' nearest' : ''), iconSize: [size, size], iconAnchor: [size / 2, size / 2]}),
    }).addTo(vehicleLayer).bindPopup(make('div', [selected.code, vehicle.PlateNumb, time && 'GPS ' + time].filter(Boolean).join(' · ')));
  }
  if (nearest) {
    map.setView(nearest.position, Math.max(14, map.getZoom()), {animate: false});
  } else if (reframe) {
    if (allBounds.isValid()) map.fitBounds(allBounds, {padding: [24, 24], maxZoom: 15});
    else fitMap(true);
  }
  return active.length;
}

function vehiclePageVisible() {
  return page !== 'traffic' && !document.hidden;
}

function trackingVisible() {
  return followEnabled && vehiclePageVisible();
}

function liveRateLimited(fixes) {
  const status = fixes.reason?.status;
  return status === 429 || status === 403;
}

function syncVehicleRefresh() {
  clearTimeout(refreshTimer);
  if (!vehiclePageVisible() || !lastLive || $('#live').disabled || liveRateLimited(lastLive.fixes)) return;
  const nextDelay = Math.max(0, vehicleInterval - (Date.now() - lastLive.requestStartedAt));
  refreshTimer = setTimeout(() => refreshLive(true), nextDelay);
}

function syncTracking() {
  if (!trackingVisible()) {
    if (locationWatch !== null) {
      ++locationVersion;
      navigator.geolocation.clearWatch(locationWatch);
      locationWatch = null;
    }
    location = null;
    if (page !== 'traffic') renderVehicles();
    return;
  }
  if (locationWatch !== null) return;
  if (!navigator.geolocation) {
    locationNote = '這個瀏覽器無法使用定位。';
    renderVehicles();
    return;
  }
  locationNote = '等待定位授權…';
  const version = ++locationVersion;
  locationWatch = navigator.geolocation.watchPosition(({coords}) => {
    if (!trackingVisible() || version !== locationVersion) return;
    const firstFix = !location;
    location = [coords.latitude, coords.longitude];
    updateLiveNote(renderVehicles());
    if (firstFix && !lastLive) refreshLive();
  }, error => {
    if (!trackingVisible() || version !== locationVersion) return;
    location = null;
    locationNote = error.code === 1 ? '請在瀏覽器的網站設定中允許定位。' : '暫時無法取得定位。';
    renderVehicles();
  }, {enableHighAccuracy: true, timeout: 12_000, maximumAge: 15_000});
  renderVehicles();
}

function select(route, {scroll = false, autoUpdate = true} = {}) {
  clearTimeout(refreshTimer);
  selected = route;
  direction = 0;
  ++detailVersion;
  lastLive = null;
  stopGroups = [];
  vehicles = [];
  estimates = [];
  estimateTime = 0;
  $('#live').disabled = false;
  $('#live-note').textContent = '點選路線即可查詢，車輛位置每 30 秒更新。';
  renderList();
  renderDetail(true);
  if (autoUpdate && vehiclePageVisible()) refreshLive();
  if (scroll && matchMedia('(max-width: 735px)').matches) $('.detail').scrollIntoView({block: 'start'});
}

async function refreshLive(vehiclesOnly = false) {
  const route = selected;
  const version = detailVersion;
  const control = $('#live');
  if (control.disabled || (vehiclesOnly && !vehiclePageVisible())) return;
  const requestStartedAt = Date.now();
  clearTimeout(refreshTimer);
  control.disabled = true;
  $('#live-note').textContent = '向 TDX 查詢中…';
  if (vehiclesOnly) {
    const [fixes] = await Promise.allSettled([loadVehicles(route)]);
    if (version !== detailVersion) return;
    applyVehicleResult(fixes, lastLive?.detailFailures ?? 0, false, requestStartedAt);
  } else {
    const [[stops], [fixes, eta]] = await Promise.all([
      Promise.allSettled([loadStops(route)]),
      loadLive(route),
    ]);
    if (version !== detailVersion) return;
    if (stops.status === 'fulfilled') stopGroups = stops.value;
    estimates = eta.status === 'fulfilled' ? eta.value : [];
    if (estimates.length) estimateTime = Date.now();
    const detailFailures = Number(stops.status === 'rejected') + Number(eta.status === 'rejected');
    applyVehicleResult(fixes, detailFailures, true, requestStartedAt);
  }
  control.disabled = false;
  syncVehicleRefresh();
}

function applyVehicleResult(fixes, detailFailures, fullRefresh, requestStartedAt) {
  vehicles = fixes.status === 'fulfilled' ? fixes.value : vehicles.filter(fresh);
  lastLive = {fixes, detailFailures, failed: detailFailures + Number(fixes.status === 'rejected'), time: timeLabel(new Date()), requestStartedAt};
  if (!fullRefresh && estimateTime && Date.now() - estimateTime > 3 * 60_000) {
    estimates = [];
    estimateTime = 0;
    fullRefresh = true;
  }
  updateLiveNote(fullRefresh ? renderDetail(true) : renderVehicles());
}

function updateLiveNote(active) {
  if (!lastLive) return;
  const {fixes, failed, time} = lastLive;
  if (liveRateLimited(fixes)) {
    $('#live-note').textContent = 'TDX 暫時限制查詢，自動更新已暫停。可稍後手動更新，或使用下方官方查詢。';
  } else if (failed === 3) {
    $('#live-note').textContent = '目前無法連線至 TDX 或訪客額度已用完，請使用下方官方查詢。';
  } else {
    const info = fixes.status === 'fulfilled' ? (active ? '本方向有 ' + active + ' 輛車回報' : '本方向暫無近 5 分鐘 GPS 回報') : '車輛位置暫時無法取得';
    $('#live-note').textContent = info + ' · 查詢於 ' + time + (failed ? ' · 部分資料載入失敗' : '');
  }
  if (!stopGroups.some(group => group.Direction === direction)) $('#stops-empty').textContent = '這個方向暫無站牌資料。';
}

async function refreshCatalog(retry = false) {
  if (loadingCatalog) return;
  const now = Date.now();
  const types = catalogTypes.filter(type => retry ? catalogFailures.has(type)
    : !catalogCache[type] || now - catalogCache[type].updated >= catalogMaxAge);
  if (!types.length) return;
  loadingCatalog = true;
  renderList();
  await Promise.all(types.map(async type => {
    try {
      const routes = await loadCatalog(type);
      if (!routes.length) throw new Error('Empty route catalog');
      catalogCache[type] = {routes, updated: Date.now()};
      catalogFailures.delete(type);
      try { localStorage.setItem(catalogStorageKey, JSON.stringify(catalogCache)); } catch { /* Keep the current tab usable. */ }
      catalog = catalogRoutes();
      selected = catalog.find(route => route.key === selected.key) ?? selected;
      favorites = favorites.map(saved => catalog.find(route => route.key === saved.key) ?? saved);
      if (page !== 'traffic') renderDetail();
    } catch {
      catalogFailures.add(type);
    }
    renderList();
  }));
  loadingCatalog = false;
  renderList();
}

function renderTraffic() {
  const query = normalize($('#traffic-search').value);
  const matched = trafficRows.filter(row => normalize(row.id + ' ' + row.name).includes(query));
  $('#traffic-list').replaceChildren();
  if (!matched.length && query && trafficLoaded) $('#traffic-list').append(make('li', '沒有符合的路段。'));
  for (const row of matched.slice(0, 200)) {
    const item = make('li');
    const label = make('div');
    label.append(make('strong', row.name || '路段 ' + row.id), make('small', (timeLabel(row.at) || '無回報時間') + (row.level ? ' · 壅塞等級 ' + row.level : '')));
    if (row.level) item.dataset.level = row.level;
    item.append(label, make('span', row.speed === null ? '—' : row.speed + ' km/h'));
    $('#traffic-list').append(item);
  }
  if (matched.length > 200) $('#traffic-list').append(make('li', '顯示前 200 筆。輸入路段編號可縮小範圍。'));
}

async function refreshTraffic() {
  const control = $('#traffic-refresh');
  control.disabled = true;
  $('#traffic-note').textContent = '向 TDX 查詢中…';
  try {
    const feed = await loadTraffic();
    trafficRows = feed.rows.sort((a, b) => (a.speed ?? Infinity) - (b.speed ?? Infinity));
    trafficLoaded = true;
    $('#traffic-note').textContent = trafficRows.length ? '共 ' + trafficRows.length + ' 筆路段 · 依車速由慢到快排列' + (timeLabel(feed.at) ? ' · 資料時間 ' + timeLabel(feed.at) : '') : '目前沒有路段回報。';
  } catch {
    $('#traffic-note').textContent = trafficLoaded ? '更新失敗，下方保留上次取得的資料與時間。' : '目前無法載入 TDX 路況或訪客額度已用完，請使用下方官方查詢。';
  } finally {
    renderTraffic();
    control.disabled = false;
  }
}

$$('[data-page]').forEach(button => button.onclick = () => setPage(button.dataset.page));
$$('.filters button').forEach(button => button.onclick = () => {
  filter = button.dataset.filter;
  displayedRouteLimit = routeBatchSize;
  $$('.filters button').forEach(item => item.setAttribute('aria-pressed', item === button));
  renderList();
});
$$('.directions button').forEach(button => button.onclick = () => {
  direction = Number(button.dataset.direction);
  updateLiveNote(renderDetail(true));
});
$('#search-form').onsubmit = event => event.preventDefault();
$('#search').oninput = () => {
  displayedRouteLimit = routeBatchSize;
  renderList();
};
$('#load-catalog').onclick = () => refreshCatalog(true);
$('#more-routes').onclick = () => {
  const previousLimit = displayedRouteLimit;
  displayedRouteLimit += routeBatchSize;
  renderList();
  const next = $('#route-list').children[previousLimit]?.querySelector('.route-button');
  next?.focus();
};
$('#detail-star').onclick = () => toggleFavorite(selected);
$('#live').onclick = () => refreshLive();
$('#follow').onclick = () => {
  followEnabled = !followEnabled;
  syncTracking();
};
document.addEventListener('visibilitychange', () => {
  syncVehicleRefresh();
  syncTracking();
});
$('#fit').onclick = () => {
  followEnabled = false;
  syncTracking();
  renderDetail(true);
};
$('#traffic-refresh').onclick = refreshTraffic;
$('#traffic-search').oninput = renderTraffic;
$('#official-traffic').href = sources.traffic;
select(selected, {autoUpdate: false});
refreshCatalog();
syncTracking();
window.addEventListener('load', () => {
  if (window.L) {
    if (page !== 'traffic') renderDetail(true);
  } else {
    $('#map .map-fallback').textContent = '地圖未載入。你仍可查看下方的停靠站與預估到站。';
  }
});
