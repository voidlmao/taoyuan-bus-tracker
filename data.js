export const sources = {
  city: 'https://tao.ibus.lhy.com.tw/ibusWeb/v0/',
  coach: 'https://www.taiwanbus.tw/',
  traffic: 'https://traffic.tycg.gov.tw/',
  tdx: 'https://tdx.transportdata.tw/api/basic/v2/Bus',
  road: 'https://opendata.tycg.gov.tw/api/dataset/7b879012-ec7f-4ea6-8af4-9e5ea1bcb39c/resource/65b918a0-f2e4-4f76-8577-378b4fbb7795/download',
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

async function get(url, mode, signal) {
  const location = worker && mode === 'tdx' ? worker.replace(/\/$/, '') + '/bus/' + url.slice(sources.tdx.length + 1)
    : worker && mode === 'road' ? worker.replace(/\/$/, '') + '/traffic' : url;
  const options = {signal, headers: {Accept: mode === 'tdx' ? 'application/json' : 'application/xml, text/xml'}};
  const response = await fetch(location, options);
  if (!response.ok) throw Object.assign(new Error('HTTP ' + response.status), {status: response.status});
  return mode === 'tdx' ? response.json() : response.text();
}

function bus(kind, type, query, timeout = 10_000) {
  const params = new URLSearchParams({'$format': 'JSON', ...query});
  const url = sources.tdx + '/' + kind + '/' + scope[type] + '?' + params;
  return get(url, 'tdx', AbortSignal.timeout(timeout)).then(rows => {
    if (!Array.isArray(rows)) throw new Error('Unexpected feed');
    return rows;
  });
}

export async function loadCatalog(type) {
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
  const previous = cache.get(route.key);
  if (previous && Date.now() - previous.at < 30 * 60_000) return previous.rows;
  const rows = (await bus('StopOfRoute', route.type, routeQuery(route))).filter(row => normalize(textName(row.RouteName)) === normalize(route.code) || (route.uid && row.RouteUID === route.uid));
  cache.set(route.key, {rows, at: Date.now()});
  return rows;
}

export function loadLive(route) {
  const query = routeQuery(route);
  return Promise.allSettled([
    bus('RealTimeByFrequency', route.type, query),
    bus('EstimatedTimeOfArrival', route.type, query),
  ]);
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
  const {EstimateTime, StopStatus, NextBusTime} = row;
  if (StopStatus === 1 && NextBusTime && timeLabel(NextBusTime)) return timeLabel(NextBusTime) + ' 發車';
  const status = {1: '尚未發車', 2: '交管不停靠', 3: '末班已過', 4: '今日未營運'};
  if (status[StopStatus]) return status[StopStatus];
  if (!Number.isFinite(EstimateTime) || EstimateTime < 0) return '—';
  if (EstimateTime < 60) return '即將到站';
  return Math.ceil(EstimateTime / 60) + ' 分鐘';
}

export async function loadTraffic() {
  const xml = new DOMParser().parseFromString(await get(sources.road, 'road', AbortSignal.timeout(9000)), 'application/xml');
  if (xml.querySelector('parsererror')) throw new Error('Invalid road feed');
  const value = (node, tag) => node.getElementsByTagNameNS('*', tag)[0]?.textContent.trim() || '';
  const nodes = Array.from(xml.getElementsByTagNameNS('*', 'SectionID'), element => element.parentElement);
  if (!nodes.length && !/Section(List|Lives?)$/i.test(xml.documentElement.localName)) throw new Error('Unexpected road feed');
  return nodes.map(node => {
    const speed = value(node, 'TravelSpeed');
    return {
      id: value(node, 'SectionID'), name: value(node, 'SectionName'),
      speed: speed && +speed >= 0 ? +speed : null,
      level: value(node, 'CongestionLevel'), at: value(node, 'DataCollectTime'),
    };
  }).filter(row => row.id);
}
