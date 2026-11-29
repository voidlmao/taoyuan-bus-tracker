const tdx = 'https://tdx.transportdata.tw/api/basic/v2/Bus/';
const tokenUrl = 'https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token';
const road = 'https://tdx.transportdata.tw/api/basic/v2/Road/Traffic/';
const roadPaths = new Map([
  ['/traffic/live', 'Live/City/Taoyuan'],
  ['/traffic/sections', 'Section/City/Taoyuan'],
]);

let token;
let tokenRequest;

async function accessToken(env) {
  if (token?.until > Date.now()) return token.value;
  if (!tokenRequest) {
    tokenRequest = (async () => {
      const response = await fetch(tokenUrl, {
        method: 'POST',
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: env.TDX_CLIENT_ID,
          client_secret: env.TDX_CLIENT_SECRET,
        }),
        signal: AbortSignal.timeout(7000),
      });
      if (!response.ok) throw new Error('TDX authorization failed');
      const data = await response.json();
      if (!data.access_token) throw new Error('TDX access token missing');
      token = {value: data.access_token, until: Date.now() + Math.max(0, data.expires_in - 30) * 1000};
      return token.value;
    })().finally(() => { tokenRequest = null; });
  }
  return tokenRequest;
}

function allowedBusPath(path, params) {
  const match = /^\/bus\/(Route|Shape|Station|Stop|StopOfRoute|RealTimeByFrequency|EstimatedTimeOfArrival)\/(City\/Taoyuan|InterCity)$/.exec(path);
  if (!match) return null;
  const options = new URLSearchParams({'$format': 'JSON'});
  if (match[1] === 'Route') {
    options.set('$select', 'RouteUID,RouteName,DepartureStopNameZh,DestinationStopNameZh,Operators');
  } else if (match[1] === 'Station') {
    options.set('$select', 'StationUID,StationName,StationPosition,Stops');
  } else if (match[1] === 'Stop') {
    options.set('$select', 'StopUID,StopName,StopPosition');
  } else {
    const filter = params.get('$filter') || '';
    const byStop = match[1] === 'EstimatedTimeOfArrival' && /^(?:StopUID eq '[\w-]{1,40}')(?: or StopUID eq '[\w-]{1,40}'){0,29}$/.test(filter);
    if (!byStop && !/^(RouteUID|RouteName\/Zh_tw) eq '[\p{L}\p{N} -]{1,32}'$/u.test(filter)) return null;
    options.set('$filter', filter);
  }
  return {url: tdx + match[1] + '/' + match[2] + '?' + options, kind: match[1]};
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin');
    if (!env.PAGES_ORIGIN || origin !== env.PAGES_ORIGIN) return new Response('Forbidden', {status: 403});
    const headers = {'Access-Control-Allow-Origin': origin, Vary: 'Origin'};
    if (request.method !== 'GET') return new Response('Method not allowed', {status: 405, headers});
    const url = new URL(request.url);
    const bus = allowedBusPath(url.pathname, url.searchParams);
    const roadPath = roadPaths.get(url.pathname);
    if (!roadPath && !bus) return new Response('Not found', {status: 404, headers});
    try {
      const bearer = await accessToken(env);
      const options = {signal: AbortSignal.timeout(9000), headers: {Authorization: 'Bearer ' + bearer, Accept: 'application/json'}};
      const upstream = await fetch(bus ? bus.url : road + roadPath + '?%24format=JSON', options);
      headers['Content-Type'] = upstream.headers.get('Content-Type') || 'application/octet-stream';
      headers['Cache-Control'] = upstream.ok ? 'public, max-age=' + (['Route', 'Shape', 'Station', 'Stop'].includes(bus?.kind) || roadPath?.startsWith('Section/') ? 3600 : bus?.kind === 'StopOfRoute' ? 600 : 20) : 'no-store';
      return new Response(upstream.body, {status: upstream.status, headers});
    } catch {
      return new Response('Upstream unavailable', {status: 502, headers});
    }
  },
};
