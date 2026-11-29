import {cityStations, cityStationArrivals} from './city-feed.js?v=3';
import {citySnapshot} from './city-routes.js?v=1';
import {sources, defaults, names, normalize, textName, loadCatalog, loadMunicipalCoachCatalog, loadStops, loadLive, loadVehicles, point, timeLabel, etaLabel, loadTraffic, loadShapes, shapeLines, distanceMeters, loadStations, loadStationArrivals} from './data.js?v=9';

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
const stationFavoritesKey = 'taoyuan-station-favorites-v1';
const stationMergeRadius = 125;
let favoriteStations = readFavoriteStations();
let favoriteView = !favorites.length && favoriteStations.length ? 'stations' : 'routes';
let favoriteStation = null;
const catalogStorageKey = 'taoyuan-catalog-v1';
const catalogMaxAge = 24 * 60 * 60_000;
const routeBatchSize = 180;
const catalogTypes = Object.keys(names);
const catalogCache = readCatalogCache();
const catalogFailures = new Set();
let loadingCatalog = false;
let displayedRouteLimit = routeBatchSize;
let municipalCoachRoutes = [];
let catalog = catalogRoutes();
let page = 'routes';
let filter = 'all';
let selected = null;
let browsingRoutes = false;
let direction = 0;
let stopGroups = [];
let stopLoadFailed = false;
let routeShapes = [];
let nearbyLoaded = false;
let nearbyStation = null;
let nearbyVersion = 0;
let stationLookupVersion = 0;
let nearbyRefreshTimer;
let nearbyQuery = '';
let vehicles = [];
let estimates = [];
let estimateTime = 0;
let timelineStops = [];
let chosenStop = null;
let lastAutoStop = null;
let etaRequestedAt = 0;
let map, layers, vehicleLayer, bounds;
const stopMarkers = new Map();
let followSelection = 'nearest';
let locationWatch = null;
let locatingManually = false;
const homeScreenMode = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
let locationGrantedInSession = false;
let locationVersion = 0;
let location = null;
let locationNote = '等待定位授權…';
let refreshTimer;
const vehicleInterval = 30_000;
const autoFollowRadius = 500;
let detailVersion = 0;
let lastLive = null;
let trafficRows = [];
let trafficLoaded = false;

const taoyuanCenter = [24.99, 121.275];
const busIcon = '<img src="./bus.svg" alt="">';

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
  for (const route of municipalCoachRoutes) {
    routes.delete('city:' + route.code);
    const previous = routes.get(route.key);
    routes.set(route.key, {...previous, ...route});
  }
  return [...routes.values()];
}

function updateCatalog() {
  catalog = catalogRoutes();
  const current = route => catalog.find(item => item.key === route.key) ??
    (route.type === 'city' ? municipalCoachRoutes.find(item => item.code === route.code) : undefined) ?? route;
  if (selected) selected = current(selected);
  favorites = [...new Map(favorites.map(current).map(route => [route.key, route])).values()];
  if (vehiclePageVisible()) renderDetail();
}

function catalogStatus(type) {
  if (page === 'favorites') return '';
  const types = type === 'all' ? catalogTypes : [type];
  const saved = types.filter(item => catalogCache[item]);
  if (loadingCatalog) return '正在載入路線 · ';
  if (catalogFailures.size === 0) return '';
  if (saved.length === 0 && type === 'coach') return municipalCoachRoutes.length ? '含桃園市客運資料 · ' : '常用客運 · 目錄暫時無法更新 · ';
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
  if (selected) star($('#detail-star'), selected);
  renderList();
}

function readFavoriteStations() {
  try {
    const stored = JSON.parse(localStorage.getItem(stationFavoritesKey) || '[]').filter(station =>
      typeof station?.name === 'string' && station.name.trim() &&
      Array.isArray(station.position) && station.position.length === 2 && station.position.every(Number.isFinite) &&
      Array.isArray(station.platforms) && station.platforms.length &&
      station.platforms.every(platform => Object.hasOwn(names, platform?.type) && Array.isArray(platform.stops)));
    return mergeStations(stored);
  } catch {
    return [];
  }
}

function sameStation(first, second) {
  return Boolean(first && second && normalize(first.name) === normalize(second.name) &&
    distanceMeters(first.position, second.position) <= stationMergeRadius);
}

function mergeStations(stations) {
  const groups = [];
  for (const station of stations) {
    const group = groups.find(item => sameStation(item, station));
    if (group) group.platforms.push(...station.platforms);
    else groups.push({...station, platforms: [...station.platforms]});
  }
  return groups;
}

function stationStar(button, station) {
  const saved = favoriteStations.some(item => sameStation(item, station));
  button.textContent = saved ? '★' : '☆';
  button.setAttribute('aria-pressed', saved);
  button.setAttribute('aria-label', (saved ? '移除站牌收藏 ' : '收藏站牌 ') + station.name);
}

function toggleFavoriteStation(station) {
  const saved = favoriteStations.some(item => sameStation(item, station));
  if (saved) {
    favoriteStations = favoriteStations.filter(item => !sameStation(item, station));
    if (sameStation(favoriteStation, station)) {
      favoriteStation = null;
      syncStationArrivals();
    }
  } else {
    favoriteStations.push({
      name: station.name,
      position: station.position,
      platforms: station.platforms.map(({type, stops}) => ({type, stops})),
    });
  }
  try { localStorage.setItem(stationFavoritesKey, JSON.stringify(favoriteStations)); } catch { /* Keep this tab usable. */ }
  if (favoriteStationsVisible()) renderFavoriteStations();
  const current = visibleStation();
  if (current) stationStar($('#station-star'), current);
}

function favoriteStationsVisible() {
  return page === 'favorites' && favoriteView === 'stations';
}

function visibleStation() {
  return page === 'nearby' ? nearbyStation : favoriteStationsVisible() ? favoriteStation : null;
}

function renderFavoriteStations() {
  const list = $('#favorite-stations');
  list.replaceChildren();
  if (!favoriteStations.length) {
    list.append(make('li', '在「附近站牌」選一個站牌，再點星號收藏。', 'empty'));
    return;
  }
  for (const station of favoriteStations) {
    const row = make('li');
    const open = make('button', station.name, 'route-button');
    open.type = 'button';
    if (sameStation(station, favoriteStation)) {
      row.className = 'active';
      open.setAttribute('aria-current', 'true');
    }
    open.onclick = () => {
      favoriteStation = station;
      const previous = list.querySelector('[aria-current="true"]');
      previous?.removeAttribute('aria-current');
      previous?.parentElement.classList.remove('active');
      row.classList.add('active');
      open.setAttribute('aria-current', 'true');
      showStationArrivals(station);
      if (matchMedia('(max-width: 735px)').matches) $('#station-arrivals').scrollIntoView({block: 'nearest'});
    };
    const save = make('button', '', 'star');
    save.type = 'button';
    stationStar(save, station);
    save.onclick = () => {
      toggleFavoriteStation(station);
      $('[data-favorite-view="stations"]').focus();
    };
    row.append(open, save);
    list.append(row);
  }
}

function renderList() {
  const isFavorites = page === 'favorites';
  const stations = favoriteStationsVisible();
  const routeList = $('#route-list');
  const query = normalize($('#search').value);
  const showResults = !stations && (isFavorites || Boolean(query) || browsingRoutes || filter !== 'all');
  $('#home-actions').hidden = stations || showResults;
  $('#catalog-caption').hidden = !showResults;
  routeList.hidden = !showResults;
  routeList.classList.toggle('favorites-list', isFavorites);
  if (!showResults) {
    $('#more-routes-panel').hidden = true;
    routeList.replaceChildren();
    return;
  }
  const routes = isFavorites ? favorites : catalog;
  const shown = routes.filter(route => (
    (filter === 'all' || route.type === filter) && normalize([route.code, route.title, route.operator].join(' ')).includes(query)
  ));
  const visible = isFavorites ? shown : shown.slice(0, displayedRouteLimit);
  const hasMore = visible.length < shown.length;
  $('#catalog-label').textContent = catalogStatus(filter) + shown.length + ' 條路線';
  if (hasMore) $('#catalog-label').textContent += ' · 顯示前 ' + displayedRouteLimit + ' 條';
  const retry = $('#load-catalog');
  retry.hidden = isFavorites || !catalogFailures.size || loadingCatalog;
  $('#more-routes-panel').hidden = !hasMore;
  routeList.replaceChildren();
  if (!shown.length) {
    const message = isFavorites && !favorites.length ? '點選路線旁的星號，就能在這裡找到它。'
      : loadingCatalog ? '正在載入，查詢結果會自動更新。' : '找不到符合的路線。';
    routeList.append(make('li', message, 'empty'));
  }
  for (const route of visible) {
    const item = make('li');
    const link = make('button', '', 'route-button');
    if (selected?.key === route.key) {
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
      const updated = [...routeList.querySelectorAll('li')].find(row => row.dataset.key === route.key);
      (updated?.querySelector('.star') ?? (page === 'favorites' ? $('[data-page="favorites"]') : $('#search'))).focus();
    };
    item.dataset.key = route.key;
    item.append(link, save);
    routeList.append(item);
  }
}

function setPage(value) {
  page = value;
  browsingRoutes = false;
  filter = 'all';
  displayedRouteLimit = routeBatchSize;
  $('#search').value = '';
  $$('#route-filters button').forEach(button => button.setAttribute('aria-pressed', button.dataset.filter === filter));
  $$('[data-page]').forEach(button => {
    if (button.dataset.page === page) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  const traffic = page === 'traffic';
  const nearby = page === 'nearby';
  $('#nearby-panel').hidden = !nearby;
  $('#transit').hidden = traffic || nearby;
  $('#traffic-panel').hidden = !traffic;
  $('#title').textContent = nearby ? '附近站牌' : traffic ? '即時路況' : '桃園公車與客運';
  $('#subtitle').textContent = nearby ? '看看附近哪一站有車快到了。' : traffic ? '查看桃園道路車速與公車營運異動。' : '查路線、看車到哪了，收藏每天搭的那一班。';
  $('#list-title').textContent = page === 'favorites' ? '我的最愛' : '找路線';
  const stations = favoriteStationsVisible();
  $('#favorite-views').hidden = page !== 'favorites';
  $$('[data-favorite-view]').forEach(button => button.setAttribute('aria-pressed', button.dataset.favoriteView === favoriteView));
  $('#favorite-station-panel').hidden = !stations;
  $('#search-form').hidden = stations;
  $('#route-filters').hidden = stations;
  if (stations) renderFavoriteStations();
  const arrivalHost = stations ? $('#favorite-station-details') : $('#nearby-panel');
  const arrivals = $('#station-arrivals');
  if (arrivals.parentElement !== arrivalHost) arrivalHost.append(arrivals);
  syncStationArrivals();
  if (traffic && !trafficLoaded && !$('#traffic-refresh').disabled) refreshTraffic();
  if (nearby && !nearbyLoaded) {
    if (!homeScreenMode || locationGrantedInSession) refreshNearby();
    else if (!$('#nearby-note').textContent) $('#nearby-note').textContent = '點「使用我的位置」開始定位，或直接搜尋站名。';
  }
  if (!traffic && !nearby) select(null, {autoUpdate: false});
  syncVehicleRefresh();
  syncTracking();
}

function initMap() {
  if (map || !window.L) return;
  $('#map').replaceChildren();
  map = L.map('map', {scrollWheelZoom: false, maxZoom: 19}).setView(taoyuanCenter, 12);
  loadBasemap(map);
  layers = L.layerGroup().addTo(map);
  vehicleLayer = L.layerGroup().addTo(map);
}

function setMapVisible(visible) {
  $('#route-map').hidden = !visible;
  const toggle = $('#toggle-map');
  toggle.setAttribute('aria-expanded', visible);
  toggle.textContent = visible ? '收起地圖' : '顯示地圖';
  if (visible) {
    map?.invalidateSize({pan: false});
    renderDetail(true);
  }
  syncTracking();
}

async function loadBasemap(leafletMap) {
  const warning = $('#basemap-error');
  let vector;
  let readyTimer;
  let fallback;
  const showFallback = () => {
    clearTimeout(readyTimer);
    if (fallback) return;
    if (vector && leafletMap.hasLayer(vector)) {
      try { leafletMap.removeLayer(vector); } catch { /* Keep partially initialized WebGL below the raster tiles. */ }
    }
    fallback = L.tileLayer('https://services.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}', {
      maxNativeZoom: 16,
      maxZoom: 19,
      attribution: 'Tiles © <a href="https://www.arcgis.com/home/item.html?id=291da5eab3a0412593b66d384379f89f">Esri</a> · HERE, Garmin, FAO, NOAA, USGS, © OpenStreetMap contributors',
    }).on('tileload', () => { warning.hidden = true; })
      .on('tileerror', () => { if (!leafletMap.getContainer().querySelector('.leaflet-tile-loaded')) warning.hidden = false; })
      .addTo(leafletMap);
  };
  if (!L.maplibreGL) {
    showFallback();
    return;
  }
  try {
    const response = await fetch('https://tiles.openfreemap.org/styles/positron', {signal: AbortSignal.timeout(8000)});
    if (!response.ok) throw new Error('Basemap style unavailable');
    const style = await response.json();
    style.layers = style.layers.filter(layer => layer.type !== 'symbol');
    leafletMap.createPane('vector-basemap').style.zIndex = '190';
    const BasemapLayer = L.MaplibreGL.extend({
      onRemove(leafletMap) {
        // The bridge can fail before it creates a renderer. Let Leaflet detach its listeners.
        if (this.getMaplibreMap()) L.MaplibreGL.prototype.onRemove.call(this, leafletMap);
        else this.getContainer()?.remove();
      },
    });
    vector = new BasemapLayer({
      style,
      pane: 'vector-basemap',
      interactive: false,
      attribution: '<a href="https://openfreemap.org/">OpenFreeMap</a> · © <a href="https://openmaptiles.org/">OpenMapTiles</a> · © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    });
    vector.addTo(leafletMap);
    const renderer = vector.getMaplibreMap();
    renderer.once('load', () => clearTimeout(readyTimer));
    renderer.on('error', showFallback);
    readyTimer = setTimeout(showFallback, 6000);
  } catch {
    showFallback();
  }
}

function fitMap(reset = false) {
  if (!map) return;
  if (bounds?.isValid()) map.fitBounds(bounds, {padding: [24, 24], maxZoom: 15});
  else if (reset) map.setView(taoyuanCenter, 12);
}

function displayedStops(which = direction) {
  const groups = stopGroups.filter(group => group.Direction === which || (which === 0 && group.Direction === 2));
  const name = normalize(selected.code);
  return groups.find(group => normalize(textName(group.SubRouteName)) === name) ?? groups[0];
}

function renderDetail(reframe = false) {
  if (!selected) return 0;
  $('#route-meta').textContent = [names[selected.type], selected.operator].filter(Boolean).join(' · ');
  $('#route-title').textContent = selected.code + '　' + selected.title;
  star($('#detail-star'), selected);
  $('#official').href = selected.type === 'coach' && selected.code === '9069'
    ? 'https://www.taiwanbus.tw/eBUSPage/Query/QueryResult.aspx?lan=C&rno=90690'
    : sources[selected.type];
  $('#timeline-code').textContent = selected.code;
  $$('[data-direction]').forEach(button => {
    const which = Number(button.dataset.direction);
    const routeStops = displayedStops(which)?.Stops;
    const destination = (which === 0 ? selected.to : selected.from) || textName(routeStops?.at(-1)?.StopName);
    const directionLabel = which === 0 ? '去程' : '回程';
    button.textContent = destination && selected.from !== selected.to ? '往' + destination : directionLabel;
    button.setAttribute('aria-pressed', which === direction);
  });
  const group = displayedStops();
  const stops = [...(group?.Stops ?? [])].sort((a, b) => a.StopSequence - b.StopSequence);
  const focusSubroute = row => !group?.SubRouteUID || !row.SubRouteUID || row.SubRouteUID === group.SubRouteUID;
  const arrivals = new Map(estimates.filter(row => (row.Direction === direction || (direction === 0 && row.Direction === 2)) && focusSubroute(row)).map(row => [row.StopUID || row.StopID, row]));
  const stopList = $('#stops-list');
  const previousScroll = stopList.scrollTop;
  stopList.replaceChildren();
  timelineStops = stops;
  $('#stops-empty').textContent = stops.length ? '' : stopLoadFailed ? '暫時無法載入站序，可從下方開啟官方查詢。'
    : lastLive ? '這個方向暫無站牌資料。' : '正在載入站序與到站時間…';
  const showMap = !$('#route-map').hidden;
  if (showMap) initMap();
  stopMarkers.clear();
  const coordinates = [];
  let approximate = false;
  let lines = [];
  if (showMap && map) {
    layers.clearLayers();
    lines = routeShapes.filter(row => row.Direction === direction || (direction === 0 && row.Direction === 2) || row.Direction == null)
      .filter(row => focusSubroute(row)).flatMap(row => shapeLines(row.Geometry));
    if (!lines.length) {
      const ordered = stops.map(stop => point(stop.StopPosition)).filter(Boolean);
      if (ordered.length > 1) {
        lines = [ordered];
        approximate = true;
      }
    }
    for (const line of lines) {
      L.polyline(line, {color: '#fff', weight: 8, opacity: 0.9, interactive: false}).addTo(layers);
      L.polyline(line, {color: '#167351', weight: 5, dashArray: approximate ? '7 8' : null, interactive: false}).addTo(layers);
      coordinates.push(...line);
    }

    const groups = [];
    const other = displayedStops(1 - direction)?.Stops ?? [];
    for (const [which, list] of [[direction, stops], [1 - direction, other]]) {
      for (const stop of list) {
        const position = point(stop.StopPosition);
        if (!position) continue;
        const name = textName(stop.StopName) || stop.StopUID;
        const key = normalize(name);
        const existing = groups.filter(item => item.key === key && item.entries.every(entry => entry.which !== which))
          .map(item => ({item, distance: distanceMeters(item.position, position)}))
          .filter(item => item.distance <= 80).sort((a, b) => a.distance - b.distance)[0]?.item;
        const entry = {stop, which};
        if (existing) existing.entries.push(entry);
        else groups.push({position, name, key, entries: [entry]});
      }
    }
    for (const item of groups) {
      const selectedSide = item.entries.some(entry => entry.which === direction);
      const marker = L.circleMarker(item.position, {radius: selectedSide ? 5 : 4, color: '#fff', weight: 2,
        fillColor: selectedSide ? '#167351' : '#657873', fillOpacity: 1}).addTo(layers);
      const popup = make('div', '', 'map-stop-popup');
      popup.append(make('strong', item.name));
      for (const {which, stop} of item.entries) {
        const eta = estimates.find(row => row.Direction === which && (row.StopUID || row.StopID) === (stop.StopUID || stop.StopID));
        popup.append(make('p', (which === 0 ? '去程' : '回程') + ' · ' + etaLabel(eta)));
        stopMarkers.set(stop, marker);
      }
      marker.bindPopup(popup);
      if (selectedSide) coordinates.push(item.position);
    }
  }
  $('#route-line-key').hidden = !lines.length;
  $('#route-line-key .route-swatch').classList.toggle('is-approximate', approximate);
  $('#route-line-label').textContent = approximate ? '站間示意' : '行車路線';
  let imminent = null;
  for (const stop of stops) {
    const item = make('li', '', 'timeline-stop');
    const name = textName(stop.StopName) || stop.StopUID;
    const control = make('button', name, 'stop-name');
    const id = stop.StopUID || stop.StopID;
    control.disabled = !point(stop.StopPosition);
    if (!control.disabled) control.onclick = () => {
      chosenStop = id;
      followSelection = 'off';
      if ($('#route-map').hidden) {
        setMapVisible(true);
      } else {
        syncTracking();
        for (const row of $('#stops-list').children) row.classList.toggle('chosen', row.dataset.stop === chosenStop);
      }
      const marker = stopMarkers.get(stop);
      if (marker) {
        map.setView(marker.getLatLng(), 16);
        marker.openPopup();
      }
      const toggle = $('#toggle-map');
      toggle.focus({preventScroll: true});
      toggle.scrollIntoView({block: 'start'});
    };
    item.dataset.stop = id || '';
    item.classList.toggle('chosen', Boolean(id && chosenStop === id));
    const arrival = arrivals.get(id);
    const eta = etaLabel(arrival);
    const due = eta === '即將到站';
    if (due && (!imminent || arrival.EstimateTime < imminent.seconds)) {
      imminent = {row: item, key: id || stop.StopSequence, seconds: arrival.EstimateTime};
    }
    const badge = make('span', eta === '—' ? '暫無預估' : eta, 'timeline-eta');
    badge.classList.toggle('due', due);
    item.append(badge, control, make('span', '', 'timeline-position'));
    stopList.append(item);
  }
  stopList.scrollTop = previousScroll;
  if (imminent) imminent.row.classList.add('imminent');
  scrollToImminent(imminent);
  bounds = showMap && map ? L.latLngBounds(coordinates) : null;
  const active = renderVehicles(reframe);
  return active;
}

function scrollToImminent(target) {
  if (!target) {
    lastAutoStop = null;
    return;
  }
  const list = $('#stops-list');
  if (target.key === lastAutoStop || !$('.route-timeline').open || !vehiclePageVisible()) return;
  requestAnimationFrame(() => {
    if (!target.row.isConnected || !list.clientHeight || !vehiclePageVisible()) return;
    const offset = target.row.getBoundingClientRect().top - list.getBoundingClientRect().top;
    list.scrollTop += offset - (list.clientHeight - target.row.offsetHeight) / 2;
    lastAutoStop = target.key;
  });
}

function fresh(vehicle) {
  const time = vehicle.ReceivedAt ?? Date.parse(vehicle.GPSTime || vehicle.UpdateTime);
  const age = Date.now() - time;
  return age >= -60_000 && age <= 5 * 60_000 && vehicle.BusStatus !== 99;
}

function busSegment(position, stops) {
  const lonScale = Math.cos(position[0] * Math.PI / 180) * 111_195;
  const segments = [];
  for (let index = 1; index < stops.length; index++) {
    const a = point(stops[index - 1].StopPosition);
    const b = point(stops[index].StopPosition);
    if (!a || !b) continue;
    const ax = (a[1] - position[1]) * lonScale, ay = (a[0] - position[0]) * 111_195;
    const dx = (b[1] - a[1]) * lonScale, dy = (b[0] - a[0]) * 111_195;
    const squared = dx * dx + dy * dy;
    if (squared < 4) continue;
    const progress = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / squared));
    const distance = Math.hypot(ax + dx * progress, ay + dy * progress);
    if (distance <= 100) segments.push({index, distance});
  }
  segments.sort((a, b) => a.distance - b.distance);
  const best = segments[0];
  if (!best || segments.some(item => Math.abs(item.index - best.index) > 1 && item.distance - best.distance < 25)) return null;
  return best.index;
}

function renderTimelineVehicles(vehicles) {
  const segments = new Map();
  const group = displayedStops();
  for (const vehicle of vehicles) {
    if (group?.SubRouteUID && vehicle.SubRouteUID && vehicle.SubRouteUID !== group.SubRouteUID) continue;
    const index = busSegment(point(vehicle.BusPosition), timelineStops);
    if (index === null) continue;
    if (!segments.has(index)) segments.set(index, []);
    segments.get(index).push(vehicle.PlateNumb || '公車');
  }
  $('#timeline-note').hidden = segments.size === 0;
  $('#stops-list').querySelectorAll('.timeline-position').forEach((node, index) => {
    const label = [...new Set(segments.get(index) ?? [])].join('、');
    if (node.textContent !== label) node.textContent = label;
    node.classList.toggle('has-vehicle', Boolean(label));
    if (label) node.title = 'GPS 推估：上一站與本站之間';
  });
}

function renderFollowOptions(active, plate) {
  const picker = $('#follow-vehicle');
  const plates = [...new Set(active.map(vehicle => vehicle.PlateNumb).filter(Boolean))].sort();
  const options = [
    ['nearest', '最近的車輛（自動）'],
    ...plates.map(value => ['plate:' + value, value]),
    ['off', '停止追蹤'],
  ];
  if (plate && !plates.includes(plate)) options.splice(-1, 0, [followSelection, plate + '（等待回報）']);
  if (picker.options.length !== options.length || options.some(([value, label], i) =>
    picker.options[i].value !== value || picker.options[i].textContent !== label)) {
    picker.replaceChildren(...options.map(([value, label]) => {
      const option = make('option', label);
      option.value = value;
      return option;
    }));
  }
  if (picker.value !== followSelection) picker.value = followSelection;
}

function renderVehicles(reframe = false) {
  const active = vehicles.filter(vehicle => (vehicle.Direction === direction || (direction === 0 && vehicle.Direction === 2)) && fresh(vehicle) && point(vehicle.BusPosition));
  if (vehiclePageVisible()) renderTimelineVehicles(active);
  if ($('#route-map').hidden || ['traffic', 'nearby'].includes(page)) return active.length;
  const plate = followSelection.startsWith('plate:') ? followSelection.slice(6) : '';
  renderFollowOptions(active, plate);
  const showLocation = followSelection !== 'off' && location;
  const nearest = followSelection === 'nearest' && location && map ? active.reduce((best, vehicle) => {
    const position = point(vehicle.BusPosition);
    const distance = map.distance(location, position);
    return distance <= autoFollowRadius && (!best || distance < best.distance) ? {vehicle, distance} : best;
  }, null) : null;
  const tracked = plate ? active.find(vehicle => vehicle.PlateNumb === plate) : nearest?.vehicle;
  const status = $('#follow-note');
  let message = locationNote;
  if (followSelection === 'off') message = '已停止追蹤。';
  else if (plate) message = tracked ? '追蹤中 · ' + plate : '等待 ' + plate + ' 回報位置。';
  else if (nearest) {
    const distance = Math.round(nearest.distance) + ' 公尺';
    message = ['追蹤最近車輛', nearest.vehicle.PlateNumb, '直線距離約 ' + distance].filter(Boolean).join(' · ');
  } else if (location) message = map ? autoFollowRadius + ' 公尺內暫無本方向車輛。' : '已定位，地圖尚未載入。';
  if (status.textContent !== message) status.textContent = message;
  if (!map) return active.length;

  const panel = $('#map');
  const wasTracking = panel.classList.contains('is-tracking');
  if (wasTracking !== Boolean(tracked)) {
    panel.classList.toggle('is-tracking', Boolean(tracked));
    map.invalidateSize({pan: false});
  }
  vehicleLayer.clearLayers();
  if (showLocation) {
    L.circleMarker(location, {radius: 8, color: '#fff', weight: 2, fillColor: '#2563eb', fillOpacity: 1})
      .addTo(vehicleLayer).bindTooltip('你的位置');
  }
  const vehicleBounds = L.latLngBounds([]);
  for (const vehicle of active) {
    const position = point(vehicle.BusPosition);
    const gpsTime = timeLabel(vehicle.GPSTime || vehicle.UpdateTime);
    const receivedAt = timeLabel(vehicle.ReceivedAt);
    const timestamp = gpsTime ? 'GPS ' + gpsTime : receivedAt ? '資料取得於 ' + receivedAt : '';
    const following = tracked === vehicle;
    const size = following ? 42 : 32;
    vehicleBounds.extend(position);
    const popup = make('div', [selected.code, vehicle.PlateNumb, timestamp].filter(Boolean).join(' · '));
    if (vehicle.PlateNumb && vehicle.PlateNumb !== plate) {
      const track = make('button', '追蹤這輛車', 'text-button');
      track.type = 'button';
      track.onclick = () => {
        followSelection = 'plate:' + vehicle.PlateNumb;
        syncTracking();
        $('#follow-vehicle').focus({preventScroll: true});
      };
      popup.append(make('br'), track);
    }
    L.marker(position, {
      title: (following ? '追蹤中 ' : '車輛 ') + (vehicle.PlateNumb || selected.code),
      zIndexOffset: following ? 1000 : 0,
      icon: L.divIcon({html: busIcon, className: 'bus-pin' + (following ? ' followed' : ''), iconSize: [size, size], iconAnchor: [size / 2, size / 2]}),
    }).addTo(vehicleLayer).bindPopup(popup);
  }
  if (tracked) {
    map.setView(point(tracked.BusPosition), Math.max(16, map.getZoom()), {animate: false});
  } else if (!plate && (reframe || (wasTracking && followSelection === 'nearest'))) {
    if (!bounds?.isValid() && vehicleBounds.isValid()) map.fitBounds(vehicleBounds, {padding: [24, 24], maxZoom: 15});
    else fitMap(true);
  }
  return active.length;
}

function vehiclePageVisible() {
  return Boolean(selected) && !['traffic', 'nearby'].includes(page) && !document.hidden;
}

function trackingVisible() {
  return followSelection !== 'off' && (followSelection === 'nearest' || location !== null) &&
    vehiclePageVisible() && !$('#route-map').hidden;
}

function liveRateLimited(fixes) {
  const status = fixes.reason?.status;
  return [401, 403, 429].includes(status);
}

function syncVehicleRefresh() {
  clearTimeout(refreshTimer);
  if (!vehiclePageVisible() || !lastLive || $('#live').disabled) return;
  if (selected.type !== 'city' && liveRateLimited(lastLive.fixes)) return;
  const nextDelay = Math.max(0, vehicleInterval - (Date.now() - lastLive.requestStartedAt));
  refreshTimer = setTimeout(() => refreshLive(true), nextDelay);
}

function stopLocationWatch() {
  ++locationVersion;
  if (locationWatch !== null) {
    navigator.geolocation.clearWatch(locationWatch);
    locationWatch = null;
  }
}

function locationError(error) {
  if (error?.code === 1) return homeScreenMode
    ? '主畫面版這次未獲准定位。即使 iPhone 已開啟定位服務，這次請求仍可能被拒絕。若重試沒有出現詢問，請用 Safari 開啟同一網址試一次。'
    : '瀏覽器拒絕了這次定位請求。請在網站設定的「位置」選擇「詢問」或「允許」，再試一次。';
  if (error?.code === 3) return '定位逾時。請再點一次定位。';
  return '暫時無法取得位置，請再試一次。';
}

function getDevicePosition() {
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(({coords}) => {
      locationGrantedInSession = true;
      resolve([coords.latitude, coords.longitude]);
    }, error => {
      if (error.code === 1) locationGrantedInSession = false;
      reject(error);
    }, {enableHighAccuracy: false, timeout: 15000, maximumAge: 30000});
  });
}

async function locateMe() {
  const control = $('#locate-me');
  if (locatingManually || !vehiclePageVisible() || $('#route-map').hidden) return;
  if (followSelection === 'off') followSelection = 'nearest';
  if (!navigator.geolocation) {
    syncTracking();
    return;
  }
  stopLocationWatch();
  locatingManually = true;
  control.disabled = true;
  locationNote = '正在定位…';
  renderVehicles();
  const routeVersion = detailVersion;
  let received = false;
  try {
    const position = await getDevicePosition();
    if (routeVersion !== detailVersion || !vehiclePageVisible() || $('#route-map').hidden) return;
    location = position;
    received = true;
    if (!map) renderDetail();
    updateLiveNote(renderVehicles(true));
    if (!lastLive) refreshLive();
  } catch (error) {
    if (routeVersion !== detailVersion || !vehiclePageVisible()) return;
    if (error?.code === 1) location = null;
    locationNote = locationError(error);
    renderVehicles();
  } finally {
    locatingManually = false;
    control.disabled = false;
    if (received || routeVersion !== detailVersion) syncTracking();
  }
}

function syncTracking(reframe = false) {
  if (!trackingVisible()) {
    stopLocationWatch();
    location = null;
    if (page !== 'traffic') renderVehicles(reframe);
    return;
  }
  if (locationWatch !== null || locatingManually) {
    renderVehicles(reframe);
    return;
  }
  if (homeScreenMode && !locationGrantedInSession) {
    locationNote = '點「定位我」開始定位。';
    renderVehicles(reframe);
    return;
  }
  if (!navigator.geolocation) {
    locationNote = '這個瀏覽器無法使用定位。';
    renderVehicles(reframe);
    return;
  }
  locationNote = '等待定位授權…';
  const version = ++locationVersion;
  try {
    locationWatch = navigator.geolocation.watchPosition(({coords}) => {
      if (!trackingVisible() || version !== locationVersion) return;
      locationGrantedInSession = true;
      const firstFix = !location;
      location = [coords.latitude, coords.longitude];
      updateLiveNote(renderVehicles());
      if (firstFix && !lastLive) refreshLive();
    }, error => {
      if (!trackingVisible() || version !== locationVersion) return;
      if (error.code === 1) {
        locationGrantedInSession = false;
        stopLocationWatch();
        location = null;
      }
      locationNote = locationError(error);
      renderVehicles();
    }, {enableHighAccuracy: false, timeout: 15000, maximumAge: 15000});
  } catch (error) {
    locationNote = locationError(error);
  }
  renderVehicles(reframe);
}

function select(route, {scroll = false, autoUpdate = true, initialDirection = 0, initialStop = null} = {}) {
  clearTimeout(refreshTimer);
  if (route?.key !== selected?.key && followSelection.startsWith('plate:')) followSelection = 'nearest';
  selected = route;
  $('.detail').hidden = !route;
  $('.workspace').classList.toggle('has-route', Boolean(route));
  direction = initialDirection;
  chosenStop = initialStop;
  lastAutoStop = null;
  $('#stops-list').scrollTop = 0;
  etaRequestedAt = 0;
  ++detailVersion;
  lastLive = null;
  stopGroups = [];
  stopLoadFailed = false;
  routeShapes = [];
  vehicles = [];
  estimates = [];
  estimateTime = 0;
  $('#live').disabled = false;
  $('#live-note').textContent = '點選路線即可查詢，車輛位置每 30 秒更新。';
  renderList();
  setMapVisible(false);
  if (!route) return;
  renderDetail(true);
  if (autoUpdate && vehiclePageVisible()) refreshLive();
  if (scroll) {
    const mobile = matchMedia('(max-width: 735px)').matches;
    if (mobile || page === 'favorites') $('.detail').scrollIntoView({block: mobile ? 'start' : 'nearest'});
  }
}

async function refreshLive(vehiclesOnly = false) {
  const route = selected;
  const version = detailVersion;
  const control = $('#live');
  if (!route || control.disabled || (vehiclesOnly && !vehiclePageVisible())) return;
  const requestStartedAt = Date.now();
  clearTimeout(refreshTimer);
  control.disabled = true;
  $('#live-note').textContent = '正在更新公車資料…';
  if (vehiclesOnly) {
    const refreshEta = requestStartedAt - etaRequestedAt >= (route.type === 'city' || route.cityId ? 30_000 : 90_000);
    if (refreshEta) etaRequestedAt = requestStartedAt;
    const [fixes, eta] = refreshEta ? await loadLive(route) : await Promise.allSettled([loadVehicles(route)]);
    if (version !== detailVersion) return;
    if (eta?.status === 'fulfilled') {
      estimates = eta.value;
      estimateTime = requestStartedAt;
    }
    applyVehicleResult(fixes, lastLive?.detailFailures ?? 0, eta?.status === 'fulfilled', requestStartedAt, false);
  } else {
    etaRequestedAt = requestStartedAt;
    loadShapes(route).then(shapes => {
      if (version !== detailVersion) return;
      routeShapes = shapes;
      if (vehiclePageVisible() && !control.disabled) renderDetail(true);
    }).catch(() => {});
    const [[stops], [fixes, eta]] = await Promise.all([
      Promise.allSettled([loadStops(route)]),
      loadLive(route),
    ]);
    if (version !== detailVersion) return;
    if (stops.status === 'fulfilled') stopGroups = stops.value;
    stopLoadFailed = stops.status === 'rejected' && !stopGroups.length;
    estimates = eta.status === 'fulfilled' ? eta.value : [];
    if (estimates.length) estimateTime = Date.now();
    const detailFailures = Number(stops.status === 'rejected') + Number(eta.status === 'rejected');
    applyVehicleResult(fixes, detailFailures, true, requestStartedAt);
  }
  control.disabled = false;
  syncVehicleRefresh();
}

function applyVehicleResult(fixes, detailFailures, fullRefresh, requestStartedAt, reframe = true) {
  vehicles = fixes.status === 'fulfilled' ? fixes.value : vehicles.filter(fresh);
  lastLive = {fixes, detailFailures, failed: detailFailures + Number(fixes.status === 'rejected'), time: timeLabel(new Date()), requestStartedAt};
  if (!fullRefresh && estimateTime && Date.now() - estimateTime > 3 * 60_000) {
    estimates = [];
    estimateTime = 0;
    fullRefresh = true;
  }
  updateLiveNote(fullRefresh ? renderDetail(reframe) : renderVehicles());
}

function updateLiveNote(active) {
  if (!lastLive) return;
  const {fixes, failed, time} = lastLive;
  if (liveRateLimited(fixes)) {
    $('#live-note').textContent = estimates.length
      ? '車輛 GPS 暫時無法更新，站序與到站預估仍可查看。'
      : 'TDX 暫時限制車輛定位查詢，可稍後更新或使用下方官方查詢。';
  } else if (failed === 3) {
    $('#live-note').textContent = '目前無法連線至 TDX 或訪客額度已用完，請使用下方官方查詢。';
  } else {
    const info = fixes.status === 'fulfilled' ? (active ? '本方向有 ' + active + ' 輛車回報' : '本方向暫無車輛位置') : '車輛位置暫時無法取得';
    $('#live-note').textContent = info + ' · 查詢於 ' + time + (failed ? ' · 部分資料載入失敗' : '');
  }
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
      updateCatalog();
    } catch {
      catalogFailures.add(type);
    }
    renderList();
  }));
  loadingCatalog = false;
  renderList();
}

function renderNearbyStations(stations, active) {
  const list = $('#nearby-stations');
  list.replaceChildren();
  for (const station of stations) {
    const button = make('button', station.name + (station.distance == null ? '' : ' · ' + Math.round(station.distance) + ' 公尺'));
    button.className = 'station-choice';
    button.type = 'button';
    button.setAttribute('aria-pressed', station === active);
    button.onclick = () => {
      nearbyStation = station;
      renderNearbyStations(stations, station);
      showStationArrivals(station);
    };
    list.append(button);
  }
}

function syncStationArrivals() {
  const station = visibleStation();
  if (station) {
    showStationArrivals(station);
  } else {
    clearTimeout(nearbyRefreshTimer);
    ++nearbyVersion;
    $('#station-arrivals').hidden = true;
  }
}

async function showStationArrivals(station, quiet = false) {
  clearTimeout(nearbyRefreshTimer);
  $('#station-arrivals').hidden = false;
  if (!quiet) {
    $('#next-arrival').hidden = true;
    $('#nearby-arrivals-title').textContent = station.name + ' 到站時間';
    stationStar($('#station-star'), station);
  }
  const version = ++nearbyVersion;
  const list = $('#nearby-arrivals');
  if (!quiet) list.replaceChildren();
  const note = $('#nearby-arrivals-note');
  if (!quiet) note.textContent = '正在查詢 ' + station.name + '…';
  const types = Object.keys(names).filter(type => station.platforms.some(platform => platform.type === type));
  const feeds = await Promise.allSettled(types.map(type => {
    const stops = station.platforms.filter(platform => platform.type === type).flatMap(platform => platform.stops);
    return type === 'city' && stops.some(stop => Number.isInteger(stop.MunicipalStationID))
      ? cityStationArrivals(stops) : loadStationArrivals(type, stops);
  }));
  if (version !== nearbyVersion) return;
  list.replaceChildren();
  const services = new Map();
  const etaSeconds = row => Number.isFinite(row?.EstimateTime) && row.EstimateTime >= 0 && (!row.StopStatus || row.StopStatus === 0) ? row.EstimateTime : Infinity;
  for (const platform of station.platforms) {
    for (const stop of platform.stops) {
      const code = textName(stop.RouteName) || catalog.find(route => route.uid && route.uid === stop.RouteUID)?.code;
      if (code) services.set(platform.type + ':' + code, {code, type: platform.type, times: new Map()});
    }
  }
  for (const [index, feed] of feeds.entries()) {
    if (feed.status !== 'fulfilled') continue;
    for (const row of feed.value) {
      const type = row.RouteType ?? types[index];
      const code = textName(row.RouteName) || catalog.find(route => route.uid && route.uid === row.RouteUID)?.code;
      if (!code) continue;
      const key = type + ':' + code;
      if (!services.has(key)) services.set(key, {code, type, times: new Map()});
      const times = services.get(key).times;
      const previous = times.get(row.Direction);
      if (!previous || etaSeconds(row) < etaSeconds(previous)) times.set(row.Direction, row);
    }
  }
  const timeOf = service => Math.min(...[...service.times.values()].map(etaSeconds));
  const ordered = [...services.values()].sort((a, b) => timeOf(a) - timeOf(b) || a.code.localeCompare(b.code, 'zh-TW', {numeric: true}));
  for (const service of ordered) {
    const route = catalog.find(item => item.type === service.type && item.code === service.code);
    const label = [service.code, route?.title || names[service.type]].join('　');
    const item = make('li');
    const details = [...service.times].sort(([a], [b]) => a - b).map(([which, row]) =>
      (row.DestinationName ? '往 ' + row.DestinationName + ' ' : which === 0 ? '去程 ' : which === 1 ? '回程 ' : '') + etaLabel(row)).join('／');
    const routeButton = make('button', label, 'stop-name nearby-route');
    routeButton.type = 'button';
    routeButton.title = '查看公車即時位置';
    routeButton.onclick = () => {
      const soonest = [...service.times.values()].sort((a, b) => etaSeconds(a) - etaSeconds(b))[0];
      const routeToShow = route ?? {type: service.type, code: service.code, key: service.type + ':' + service.code, title: names[service.type]};
      const cityId = Number.isInteger(soonest?.CityRouteID) ? soonest.CityRouteID : routeToShow.cityId;
      setPage('routes');
      select({...routeToShow, cityId}, {scroll: true, initialDirection: soonest?.Direction === 1 ? 1 : 0, initialStop: soonest?.StopUID || soonest?.StopID});
    };
    item.append(routeButton, make('span', details || '暫無到站預估', 'eta'));
    list.append(item);
  }
  const next = ordered[0];
  const earliest = next && [...next.times.values()].sort((a, b) => etaSeconds(a) - etaSeconds(b))[0];
  $('#next-arrival').hidden = !Number.isFinite(etaSeconds(earliest));
  if (!$('#next-arrival').hidden) {
    $('#next-arrival-text').textContent = next.code + (earliest.DestinationName ? ' 往 ' + earliest.DestinationName : '') + ' · ' + etaLabel(earliest);
  }
  const failed = feeds.some(feed => feed.status === 'rejected');
  note.textContent = station.name + ' · ' + (ordered.length ? ordered.length + ' 條停靠路線' : '暫無停靠路線資料') +
    (failed ? ' · 部分即時預估無法取得' : '');
  if (visibleStation() === station && !document.hidden) {
    nearbyRefreshTimer = setTimeout(() => showStationArrivals(station, true), 30_000);
  }
}

async function refreshNearby(search = '') {
  const control = $('#nearby-refresh');
  if (!search && control.disabled) return;
  const note = $('#nearby-note');
  if (!search && !navigator.geolocation) {
    note.textContent = '此瀏覽器無法定位，仍可搜尋站名。';
    return;
  }
  const version = ++stationLookupVersion;
  nearbyStation = null;
  syncStationArrivals();
  nearbyQuery = search;
  control.disabled = !search;
  $('#nearby-stations').replaceChildren();
  note.textContent = search ? '正在搜尋站名…' : '正在定位並尋找附近站牌…';
  try {
    const coordinates = search ? null : location ?? await getDevicePosition();
    if (version !== stationLookupVersion) return;
    const radius = Number($('#nearby-radius').value);
    const types = Object.keys(names);
    // Query far enough to include the opposite platform of a stop inside the selected radius.
    const results = await Promise.allSettled(types.map(type => type === 'city'
      ? cityStations({search, coordinates, radius: radius + stationMergeRadius}).catch(() => loadStations(type)) : loadStations(type)));
    if (version !== stationLookupVersion) return;
    const term = normalize(search);
    const stops = results.flatMap((feed, index) => feed.status === 'fulfilled' ? feed.value.map(station => {
      const position = point(station.StationPosition);
      const name = textName(station.StationName);
      if (!position || !name || (term && !normalize(name).includes(term))) return null;
      const distance = coordinates ? distanceMeters(coordinates, position) : null;
      if (distance !== null && distance > radius + stationMergeRadius) return null;
      return {position, name, type: types[index], stops: station.Stops ?? [], distance};
    }).filter(Boolean) : []);
    stops.sort((a, b) => coordinates ? a.distance - b.distance : a.name.localeCompare(b.name, 'zh-TW'));
    const stations = mergeStations(stops.map(platform => ({...platform, platforms: [platform]})))
      .filter(station => station.distance === null || station.distance <= radius);
    const partial = results.some(result => result.status === 'rejected');
    if (!stations.length) {
      note.textContent = partial ? '部分站牌來源無法讀取，請換個站名或稍後再試。' : search ? '找不到這個站牌。' : '指定範圍內找不到站牌。';
      return;
    }
    nearbyLoaded = true;
    const closest = stations.slice(0, search ? 15 : 8);
    const active = closest[0];
    nearbyStation = active;
    const resultLabel = search ? '站名搜尋結果' : '依直線距離排序';
    note.textContent = resultLabel + (partial ? ' · 部分站牌來源暫時無法讀取。' : '。');
    renderNearbyStations(closest, active);
    if (page === 'nearby') await showStationArrivals(active);
  } catch (error) {
    if (version === stationLookupVersion) note.textContent = locationError(error) + ' 也可搜尋站名。';
  } finally {
    if (version === stationLookupVersion) control.disabled = false;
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
$$('[data-favorite-view]').forEach(button => button.onclick = () => {
  if (favoriteView === button.dataset.favoriteView) return;
  favoriteView = button.dataset.favoriteView;
  setPage('favorites');
});
$$('#route-filters button').forEach(button => button.onclick = () => {
  filter = button.dataset.filter;
  displayedRouteLimit = routeBatchSize;
  $$('#route-filters button').forEach(item => item.setAttribute('aria-pressed', item === button));
  renderList();
});
$$('[data-direction]').forEach(button => button.onclick = () => {
  const nextDirection = Number(button.dataset.direction);
  const resetFollow = direction !== nextDirection && followSelection.startsWith('plate:');
  if (resetFollow) followSelection = 'nearest';
  direction = nextDirection;
  chosenStop = null;
  lastAutoStop = null;
  $('#stops-list').scrollTop = 0;
  updateLiveNote(renderDetail(true));
  if (resetFollow) syncTracking();
});
$('.route-timeline').addEventListener('toggle', () => {
  if ($('.route-timeline').open && vehiclePageVisible()) renderDetail();
});
$('#open-nearby').onclick = () => setPage('nearby');
$('#browse-routes').onclick = () => {
  browsingRoutes = true;
  renderList();
  $('#search').focus();
};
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
$('#toggle-map').onclick = () => {
  const opening = $('#route-map').hidden;
  setMapVisible(opening);
  if (opening && matchMedia('(max-width: 735px)').matches) $('#toggle-map').scrollIntoView({block: 'start'});
};
$('#locate-me').onclick = locateMe;
$('#follow-vehicle').onchange = event => {
  followSelection = event.currentTarget.value;
  syncTracking(followSelection === 'nearest');
};
document.addEventListener('visibilitychange', () => {
  syncVehicleRefresh();
  syncTracking();
  clearTimeout(nearbyRefreshTimer);
  const station = visibleStation();
  if (!document.hidden && station) showStationArrivals(station, true);
});
$('#fit').onclick = () => {
  followSelection = 'off';
  syncTracking();
  renderDetail(true);
};
$('#traffic-refresh').onclick = refreshTraffic;
$('#nearby-refresh').onclick = () => {
  $('#station-search').value = '';
  refreshNearby();
};
$('#nearby-radius').onchange = () => { if (!nearbyQuery && (!homeScreenMode || locationGrantedInSession)) refreshNearby(); };
$('#station-search-form').onsubmit = event => {
  event.preventDefault();
  const search = $('#station-search').value.trim();
  if (search) refreshNearby(search);
};
$('#station-star').onclick = () => {
  const station = visibleStation();
  if (!station) return;
  toggleFavoriteStation(station);
  if (favoriteStationsVisible()) $('[data-favorite-view="stations"]').focus();
};
$('#traffic-search').oninput = renderTraffic;
$('#official-traffic').href = sources.traffic;
if (favorites.length || favoriteStations.length) setPage('favorites');
else renderList();
loadMunicipalCoachCatalog().then(routes => {
  municipalCoachRoutes = routes;
  updateCatalog();
  renderList();
}).catch(() => {});
refreshCatalog();
window.addEventListener('load', () => {
  if (window.L) {
    if (vehiclePageVisible() && !$('#route-map').hidden) renderDetail(true);
  } else if ($('#map .map-fallback')) {
    $('#map .map-fallback').textContent = '地圖未載入。你仍可查看上方的停靠站與預估到站。';
  }
});
