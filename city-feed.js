import {query, QUERIES, arrivalStatus, routeTargets} from './municipal-transit.js?v=2';

const lang = 'zh';
const fetchCity = (key, variables = {}) => query(QUERIES[key], {...variables, lang}, AbortSignal.timeout(12_000));
const nodes = connection => (connection?.edges ?? []).map(edge => edge.node).filter(Boolean);
const name = Zh_tw => ({Zh_tw: String(Zh_tw ?? '')});
const routeCode = value => String(value ?? '').normalize('NFKC').trim().toUpperCase();
const position = ({lat, lon}) => ({PositionLat: Number(lat), PositionLon: Number(lon)});
const stationUID = id => 'MUNI-' + id;
const municipalRouteType = row => row.opType === 1 ? 'coach' : 'city';
let catalogRequest;
const details = new Map();

export function cityCatalog() {
  if (!catalogRequest) {
    catalogRequest = fetchCity('routeList').then(data => {
      const routes = nodes(data.routes).filter(row => row.name && Number.isInteger(Number(row.id)));
      if (!routes.length) throw new Error('No municipal routes');
      return routes.map(row => ({
        type: municipalRouteType(row), key: municipalRouteType(row) + ':' + row.name, cityId: Number(row.id), code: row.name,
        from: row.departure, to: row.destination,
        title: [row.departure, row.destination].filter(Boolean).join('－') || row.name,
      }));
    }).catch(error => { catalogRequest = null; throw error; });
  }
  return catalogRequest;
}

export async function cityRouteDetail(route) {
  let id = route.cityId;
  if (!Number.isInteger(id)) {
    const matches = (await cityCatalog()).filter(item => routeCode(item.code) === routeCode(route.code));
    id = (matches.find(item => item.type === route.type) ?? matches[0])?.cityId;
  }
  if (!Number.isInteger(id)) throw new Error('Municipal route missing');
  const cached = details.get(id);
  if (cached && Date.now() - cached.started < 20_000) return cached.result;
  const result = fetchCity('routeDetail', {id}).then(data => {
    if (!data.route?.stations?.edges?.length) throw new Error('Municipal route has no stops');
    return {...data.route, receivedAt: Date.now()};
  }).catch(error => { details.delete(id); throw error; });
  details.set(id, {started: Date.now(), result});
  return result;
}

export function cityRouteVehicles(route) {
  if (!Array.isArray(route.buses?.edges)) throw new Error('Municipal vehicle feed unavailable');
  return route.buses.edges.filter(({goBack, node}) => [1, 2].includes(goBack) &&
    Number.isFinite(node?.lat) && Number.isFinite(node?.lon) && node.dutyStatus !== 1)
    .map(({goBack, node}) => ({
      Direction: goBack - 1, PlateNumb: node.id, BusPosition: position(node), ReceivedAt: route.receivedAt,
    }));
}

export function cityRouteShapes(route) {
  return [route.routePoint?.go, route.routePoint?.back].flatMap((encoded, Direction) => {
    if (typeof encoded !== 'string' || !encoded) return [];
    let index = 0;
    const readDelta = () => {
      let value = 0;
      let shift = 0;
      while (index < encoded.length && shift <= 25) {
        const chunk = encoded.charCodeAt(index++) - 63;
        if (chunk < 0 || chunk > 63) break;
        value |= (chunk & 31) << shift;
        if (chunk < 32) return (value & 1) ? ~(value >> 1) : value >> 1;
        shift += 5;
      }
      return NaN;
    };
    let lat = 0;
    let lon = 0;
    const points = [];
    while (index < encoded.length) {
      lat += readDelta();
      lon += readDelta();
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return [];
      points.push(lon / 100_000 + ' ' + lat / 100_000);
    }
    return points.length > 1 ? [{Direction, Geometry: 'LINESTRING (' + points.join(', ') + ')'}] : [];
  });
}

export function cityStopGroups(route) {
  const groups = new Map();
  for (const edge of route.stations.edges) {
    const goBack = Number(edge.goBack);
    if (!edge.node || ![1, 2].includes(goBack)) continue;
    const Direction = goBack - 1;
    if (!groups.has(Direction)) groups.set(Direction, {Direction, RouteName: name(route.name), Stops: []});
    groups.get(Direction).Stops.push({
      StopUID: stationUID(edge.node.id), StopName: name(edge.node.name),
      StopPosition: position(edge.node), StopSequence: Number(edge.orderNo),
    });
  }
  return [...groups.values()];
}

function cityEstimate(value, route, id, goBack) {
  const status = arrivalStatus(value);
  const departure = !status.live && String(value?.comeTime ?? '').match(/(?:^|[T ])(\d{1,2}:\d{2})/);
  return {
    RouteName: name(route.name), Direction: goBack - 1, StopUID: stationUID(id),
    DestinationName: goBack === 1 ? route.destination : route.departure,
    CityRouteID: Number(route.id ?? route.xno), RouteType: municipalRouteType(route),
    EstimateTime: status.live ? status.rank * 60 : null,
    CityArrivalLabel: status.live ? '' : departure && status.text.includes(value.comeTime) ? departure[1] + ' 發車' : status.text,
  };
}

export function cityRouteArrivals(route) {
  return nodes(route.estimateTimes).filter(row => [1, 2].includes(Number(row.goBack)))
    .map(row => cityEstimate(row, route, row.id, Number(row.goBack)));
}

export async function cityStations({search, coordinates, radius}) {
  const data = search ? await fetchCity('search', {name: search}) : await fetchCity('nearby', {
    location: {lat: coordinates[0], lon: coordinates[1], radius},
  });
  return nodes(search ? data.stationsByName : data.nearStations).filter(row => row.name && row.lat != null && row.lon != null)
    .map(row => ({StationName: name(row.name), StationPosition: position(row), Stops: [{MunicipalStationID: Number(row.id)}]}));
}

export async function cityStationArrivals(stops) {
  const ids = [...new Set(stops.map(stop => stop.MunicipalStationID).filter(Number.isInteger))];
  if (!ids.length) return [];
  const stations = nodes((await fetchCity('routes', {ids})).stations);
  const routes = routeTargets(stations);
  if (!routes.length) return [];
  const targets = routes.map(({xno, stationId, goBack}) => ({xno, stationId, goBack}));
  try {
    const data = await fetchCity('estimates', {targets});
    const estimates = data.stationEstimates?.edges?.map(edge => edge?.node);
    if (estimates?.length !== targets.length) throw new Error('Municipal arrival response incomplete');
    return routes.map((route, index) => cityEstimate(estimates[index], route, route.stationId, route.goBack));
  } catch {
    return routes.map(route => cityEstimate(null, route, route.stationId, route.goBack));
  }
}
