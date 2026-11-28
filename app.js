import {sources, defaults, names, normalize, textName, loadCatalog, loadStops, loadLive, point, timeLabel, etaLabel, loadTraffic} from './data.js?v=2';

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
let catalog = [...defaults];
let page = 'routes';
let filter = 'all';
let selected = catalog[0];
let direction = 0;
let stopGroups = [];
let vehicles = [];
let estimates = [];
let map, layers, bounds;
let detailVersion = 0;
let lastLive = null;
let trafficRows = [];
let trafficLoaded = false;
let catalogReady = new Set();
const taoyuanCenter = [24.99, 121.275];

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
  const status = page === 'favorites' || catalogReady.size === 2 ? '' : catalogReady.size ? '部分已更新 · ' : '常用路線 · ';
  $('#catalog-label').textContent = status + shown.length + ' 條路線';
  const displayLimit = 180;
  if (shown.length > displayLimit) $('#catalog-label').textContent += ' · 顯示前 ' + displayLimit + ' 條';
  $('#route-list').replaceChildren();
  if (!shown.length) {
    $('#route-list').append(make('li', page === 'favorites' && !favorites.length ? '點選路線旁的星號，就能在這裡找到它。' : '找不到符合的路線。', 'empty'));
  }
  for (const route of shown.slice(0, displayLimit)) {
    const item = make('li');
    const link = make('button', '', 'route-button');
    if (selected.key === route.key) {
      item.className = 'active';
      link.setAttribute('aria-current', 'true');
    }
    const label = make('span');
    label.append(make('span', route.title, 'route-name'), make('span', route.operator || names[route.type], 'route-provider'));
    link.append(make('span', route.code, 'route-code ' + route.type), label);
    link.onclick = () => select(route, true);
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
  $('#load-catalog').hidden = page === 'favorites' || catalogReady.size === 2;
  if (traffic && !trafficLoaded && !$('#traffic-refresh').disabled) refreshTraffic();
  if (!traffic) {
    map?.invalidateSize();
    if (page === 'favorites' && favorites.length && !favorites.some(route => route.key === selected.key)) select(favorites[0]);
    else renderList();
  }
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
  const active = vehicles.filter(vehicle => vehicle.Direction === direction && focusSubroute(vehicle) && point(vehicle.BusPosition));
  if (map) {
    for (const vehicle of active) {
      const position = point(vehicle.BusPosition);
      const time = timeLabel(vehicle.GPSTime || vehicle.UpdateTime);
      markers.push(position);
      L.marker(position, {
        title: '車輛 ' + (vehicle.PlateNumb || selected.code),
        icon: L.divIcon({html: '▰', className: 'bus-pin', iconSize: [27, 27], iconAnchor: [13, 13]}),
      }).addTo(layers).bindPopup(make('div', [selected.code, vehicle.PlateNumb, time && 'GPS ' + time].filter(Boolean).join(' · ')));
    }
    bounds = L.latLngBounds(markers);
    if (reframe) fitMap(true);
  }
  return active.length;
}

function select(route, scroll = false) {
  selected = route;
  direction = 0;
  ++detailVersion;
  lastLive = null;
  stopGroups = [];
  vehicles = [];
  estimates = [];
  $('#live').disabled = false;
  $('#live-note').textContent = '點選更新，以查詢這條路線的即時車輛與到站時間。';
  renderList();
  renderDetail(true);
  if (scroll && matchMedia('(max-width: 735px)').matches) $('.detail').scrollIntoView({block: 'start'});
}

async function refreshLive() {
  const route = selected;
  const version = detailVersion;
  const control = $('#live');
  control.disabled = true;
  $('#live-note').textContent = '向 TDX 查詢中…';
  const [stops, [fixes, eta]] = await Promise.all([
    Promise.allSettled([loadStops(route)]).then(results => results[0]),
    loadLive(route),
  ]);
  if (version !== detailVersion) return;
  control.disabled = false;
  stopGroups = stops.status === 'fulfilled' ? stops.value : stopGroups;
  estimates = eta.status === 'fulfilled' ? eta.value : [];
  const now = Date.now();
  vehicles = fixes.status === 'fulfilled' ? fixes.value.filter(vehicle => {
    const time = Date.parse(vehicle.GPSTime || vehicle.UpdateTime);
    return Number.isFinite(time) && time >= now - 5 * 60_000 && time <= now + 60_000 && vehicle.BusStatus !== 99;
  }) : [];
  lastLive = {fixes, failed: [stops, fixes, eta].filter(outcome => outcome.status === 'rejected').length, time: timeLabel(new Date())};
  updateLiveNote(renderDetail(true));
}

function updateLiveNote(active) {
  if (!lastLive) return;
  const {fixes, failed, time} = lastLive;
  if (failed === 3) {
    $('#live-note').textContent = '目前無法連線至 TDX 或訪客額度已用完，請使用下方官方查詢。';
  } else {
    const info = fixes.status === 'fulfilled' ? (active ? '本方向有 ' + active + ' 輛車回報' : '本方向暫無近 5 分鐘 GPS 回報') : '車輛位置暫時無法取得';
    $('#live-note').textContent = info + ' · 查詢於 ' + time + (failed ? ' · 部分資料載入失敗' : '');
  }
  if (!stopGroups.some(group => group.Direction === direction)) $('#stops-empty').textContent = '這個方向暫無站牌資料。';
}

async function refreshCatalog() {
  const control = $('#load-catalog');
  control.disabled = true;
  control.textContent = '載入中…';
  const types = Object.keys(names).filter(type => !catalogReady.has(type));
  const results = await Promise.allSettled(types.map(loadCatalog));
  for (let i = 0; i < types.length; i++) {
    const outcome = results[i];
    if (outcome.status !== 'fulfilled') continue;
    const routes = new Map(catalog.map(route => [route.key, route]));
    outcome.value.forEach(route => routes.set(route.key, route));
    catalog = [...routes.values()];
    catalogReady.add(types[i]);
  }
  selected = catalog.find(route => route.key === selected.key) ?? selected;
  favorites = favorites.map(saved => catalog.find(route => route.key === saved.key) ?? saved);
  renderList();
  renderDetail();
  control.disabled = false;
  control.hidden = page === 'favorites' || catalogReady.size === 2;
  control.textContent = results.every(result => result.status === 'fulfilled') ? '載入更多路線 ↗' : '重新連線 ↻';
  if (page === 'routes' && results.some(result => result.status === 'rejected')) {
    $('#catalog-label').textContent += ' · TDX 連線有限';
  }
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
  $$('.filters button').forEach(item => item.setAttribute('aria-pressed', item === button));
  renderList();
});
$$('.directions button').forEach(button => button.onclick = () => {
  direction = Number(button.dataset.direction);
  updateLiveNote(renderDetail(true));
});
$('#search-form').onsubmit = event => event.preventDefault();
$('#search').oninput = renderList;
$('#load-catalog').onclick = refreshCatalog;
$('#detail-star').onclick = () => toggleFavorite(selected);
$('#live').onclick = refreshLive;
$('#fit').onclick = () => fitMap(true);
$('#traffic-refresh').onclick = refreshTraffic;
$('#traffic-search').oninput = renderTraffic;
$('#official-traffic').href = sources.traffic;
select(selected);
window.addEventListener('load', () => {
  if (window.L) {
    if (page !== 'traffic') renderDetail(true);
  } else {
    $('#map .map-fallback').textContent = '地圖未載入。你仍可查看下方的停靠站與預估到站。';
  }
});
