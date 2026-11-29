import {cityCatalog, cityRouteDetail, cityStopGroups, cityRouteArrivals, cityRouteShapes, cityRouteVehicles} from './city-feed.js?v=2';
export const sources = {
  city: 'https://tao.ibus.lhy.com.tw/ibusWeb/v0/',
  coach: 'https://www.taiwanbus.tw/',
  traffic: 'https://traffic.tycg.gov.tw/',
  tdx: 'https://tdx.transportdata.tw/api/basic/v2/Bus',
  road: 'https://tdx.transportdata.tw/api/basic/v2/Road/Traffic/',
};

const common = [
  ['city', '206', '桃園', '高鐵桃園站', '桃園客運'],
  ['city', '1', '桃園', '中壢', '桃園客運、中壢客運'],
  ['city', '101', '桃園', '果菜市場', '桃園客運'],
  ['city', '706', '桃園火車站', '桃園機場第一航廈', '統聯客運'],
  ['coach', '1816', '桃園', '臺北車站', '國光客運'],
  ['coach', '9005', '桃園', '市府轉運站', '桃園客運'],
];
export const defaults = common.map(([type, code, from, to, operator]) => ({type, code, from, to, operator, title: from + '－' + to, key: type + ':' + code}));
export const names = {city: '市區公車', coach: '公路／國道客運'};
export const normalize = value => String(value ?? '').normalize('NFKC').toLowerCase().replaceAll('台', '臺').replace(/\s/g, '');
export const textName = name => name?.Zh_tw ?? name?.En ?? '';
const taoyuan = /桃園|中壢|平鎮|內壢|埔心|楊梅|富岡|龍潭|大溪|大園|觀音|新屋|八德|龜山|蘆竹|南崁|青埔|長庚轉運站|林口長庚|經國轉運站|復興區|巴陵|拉拉山|石門水庫|小烏來|迴龍/;
const scope = {city: 'City/Taoyuan', coach: 'InterCity'};
const worker = ''; // Optional deployed API origin. See README.md.
const cache = new Map();

export async function loadMunicipalCoachCatalog() {
  return (await cityCatalog()).filter(route => route.type === 'coach' && taoyuan.test(normalize(route.title)));
}

async function json(url, signal) {
  const response = await fetch(url, {signal, headers: {Accept: 'application/json'}});
  if (!response.ok) throw Object.assign(new Error('HTTP ' + response.status), {status: response.status});
  return response.json();
}

const api = (path, direct) => worker ? worker.replace(/\/$/, '') + '/' + path : direct;

function bus(kind, type, query, timeout = 10_000) {
  const params = new URLSearchParams({'$format': 'JSON', ...query});
  const path = kind + '/' + scope[type] + '?' + params;
  return json(api('bus/' + path, sources.tdx + '/' + path), AbortSignal.timeout(timeout)).then(rows => {
    if (!Array.isArray(rows)) throw new Error('Unexpected feed');
    return rows;
  });
}

export async function loadCatalog(type) {
  if (type === 'city') {
    try { return (await cityCatalog()).filter(route => route.type === type); } catch { /* Try TDX when the municipal catalog is unavailable. */ }
  }
  const rows = await bus('Route', type, {'$select': 'RouteUID,RouteName,DepartureStopNameZh,DestinationStopNameZh,Operators'});
  return rows.map(row => {
    const code = textName(row.RouteName);
    const from = row.DepartureStopNameZh || '';
    const to = row.DestinationStopNameZh || '';
    const operator = (row.Operators ?? []).map(op => textName(op.OperatorName)).filter(Boolean).join('、');
    const key = type + ':' + code;
    return {type, code, from, to, operator, uid: row.RouteUID, title: [from, to].filter(Boolean).join('－') || code, key};
  }).filter(route => route.code && (type === 'city' || taoyuan.test(normalize(route.title)) || defaults.some(item => item.key === route.key)));
}

export function routeQuery(route) {
  return route.uid ? { '$filter': "RouteUID eq '" + route.uid.replaceAll("'", "''") + "'" }
    : { '$filter': "RouteName/Zh_tw eq '" + route.code.replaceAll("'", "''") + "'" };
}

export async function loadStops(route) {
  try { return cityStopGroups(await cityRouteDetail(route)); } catch { /* Fall back to the TDX stop sequence. */ }
  const previous = cache.get(route.key);
  if (previous && Date.now() - previous.at < 30 * 60_000) return previous.rows;
  const rows = (await bus('StopOfRoute', route.type, routeQuery(route))).filter(row => normalize(textName(row.RouteName)) === normalize(route.code) || (route.uid && row.RouteUID === route.uid));
  cache.set(route.key, {rows, at: Date.now()});
  return rows;
}

let vehicleRetryAt = 0;
let vehicleLimitError;
export async function loadVehicles(route) {
  try { return cityRouteVehicles(await cityRouteDetail(route)); } catch { /* Try the TDX vehicle feed. */ }
  if (Date.now() < vehicleRetryAt) throw vehicleLimitError;
  try {
    return await bus('RealTimeByFrequency', route.type, routeQuery(route));
  } catch (error) {
    if ([401, 403, 429].includes(error.status)) {
      vehicleLimitError = error;
      vehicleRetryAt = Date.now() + 5 * 60_000;
    }
    throw error;
  }
}

async function loadRouteArrivals(route) {
  try { return cityRouteArrivals(await cityRouteDetail(route)); } catch { /* Use the TDX ETA feed if available. */ }
  return bus('EstimatedTimeOfArrival', route.type, routeQuery(route));
}

export function loadLive(route) {
  return Promise.allSettled([loadVehicles(route), loadRouteArrivals(route)]);
}

export function point(position) {
  const {PositionLat: lat, PositionLon: lon} = position ?? {};
  return Number.isFinite(lat) && Number.isFinite(lon) && lat >= 21 && lat <= 27 && lon >= 118 && lon <= 123 ? [lat, lon] : null;
}

export function timeLabel(value) {
  const date = new Date(value);
  return value && Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat('zh-TW', {timeZone: 'Asia/Taipei', hourCycle: 'h23', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit'}).format(date) : '';
}

export function etaLabel(row) {
  if (!row) return '—';
  if (row.CityArrivalLabel) return row.CityArrivalLabel;
  const {EstimateTime, StopStatus, NextBusTime} = row;
  if (StopStatus === 1 && NextBusTime) {
    const departure = new Date(NextBusTime);
    if (Number.isFinite(departure.getTime())) {
      const time = new Intl.DateTimeFormat('zh-TW', {timeZone: 'Asia/Taipei', hourCycle: 'h23', hour: '2-digit', minute: '2-digit'}).format(departure);
      return time + ' 發車';
    }
  }
  const status = {1: '尚未發車', 2: '交管不停靠', 3: '末班已過', 4: '今日未營運'};
  if (status[StopStatus]) return status[StopStatus];
  if (!Number.isFinite(EstimateTime) || EstimateTime < 0) return '—';
  if (EstimateTime < 60) return '即將到站';
  return Math.ceil(EstimateTime / 60) + ' 分鐘';
}

let roadSections;

function roadFeed(kind, path) {
  return json(api('traffic/' + kind, sources.road + path + '?%24format=JSON'), AbortSignal.timeout(9000));
}

export async function loadTraffic() {
  const sectionRequest = roadSections ? Promise.resolve(roadSections) : roadFeed('sections', 'Section/City/Taoyuan')
    .then(feed => {
      roadSections = new Map((feed.Sections ?? []).map(section => [section.SectionID, section.SectionName || section.RoadName]));
      return roadSections;
    }).catch(() => new Map());
  const [live, sections] = await Promise.all([roadFeed('live', 'Live/City/Taoyuan'), sectionRequest]);
  if (!Array.isArray(live.LiveTraffics)) throw new Error('Unexpected road feed');
  const rows = live.LiveTraffics.filter(row => row.SectionID).map(row => ({
    id: row.SectionID, name: sections.get(row.SectionID) || '',
    speed: +row.CongestionLevel !== 0 && Number.isFinite(row.TravelSpeed) && row.TravelSpeed >= 0 ? row.TravelSpeed : null,
    level: /^[1-5]$/.test(row.CongestionLevel) ? Number(row.CongestionLevel) : null,
    at: row.DataCollectTime || live.SrcUpdateTime || live.UpdateTime,
  }));
  return {rows, at: live.SrcUpdateTime || live.UpdateTime};
}

const shapeCache = new Map();
export async function loadShapes(route) {
  if (shapeCache.has(route.key)) return shapeCache.get(route.key);
  try {
    const municipal = cityRouteShapes(await cityRouteDetail(route)).filter(row => shapeLines(row.Geometry).length);
    if (municipal.length) {
      shapeCache.set(route.key, municipal);
      return municipal;
    }
  } catch { /* Try TDX if the municipal route shape is unavailable. */ }
  const rows = await bus('Shape', route.type, routeQuery(route));
  shapeCache.set(route.key, rows);
  return rows;
}

export function shapeLines(geometry) {
  if (typeof geometry !== 'string' || !/^(?:MULTI)?LINESTRING\s*\(/i.test(geometry.trim())) return [];
  return Array.from(geometry.matchAll(/\(([^()]+)\)/g), match => {
    const points = match[1].split(',').map(pair => {
      const [PositionLon, PositionLat] = pair.trim().split(/\s+/).map(Number);
      return point({PositionLon, PositionLat});
    });
    return points.length > 1 && points.every(Boolean) ? points : null;
  }).filter(Boolean);
}

export function distanceMeters(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b[0] - a[0]) * rad;
  const dLon = (b[1] - a[1]) * rad;
  const value = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLon / 2) ** 2;
  return 12_742_000 * Math.asin(Math.min(1, Math.sqrt(value)));
}

const stationCache = new Map();
export async function loadStations(type) {
  if (!stationCache.has(type)) {
    const platforms = () => bus('Stop', type, {'$select': 'StopUID,StopName,StopPosition'}).then(rows =>
      rows.map(stop => ({StationName: stop.StopName, StationPosition: stop.StopPosition, Stops: [stop]})));
    stationCache.set(type, bus('Station', type, {'$select': 'StationUID,StationName,StationPosition,Stops'})
      .then(rows => rows.length ? rows : platforms(), error => {
        if ([400, 404, 405, 501].includes(error.status)) return platforms();
        throw error;
      })
      .catch(error => { stationCache.delete(type); throw error; }));
  }
  return stationCache.get(type);
}

export function loadStationArrivals(type, stops) {
  const ids = [...new Set(stops.map(stop => stop.StopUID).filter(id => /^[\w-]{1,40}$/.test(id ?? '')))];
  const requests = [];
  for (let i = 0; i < ids.length; i += 30) {
    requests.push(bus('EstimatedTimeOfArrival', type, {'$filter': ids.slice(i, i + 30).map(id => "StopUID eq '" + id + "'").join(' or ')}));
  }
  return Promise.all(requests).then(rows => rows.flat());
}
