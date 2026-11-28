/**
 * Procedural Indoor Floor Plan & Turn-by-Turn Route Generator (Prototype).
 *
 * Generates a clean architectural room layout inside any building polygon
 * using the places/rooms attached to each floor in buildingInfo.json,
 * and produces step-by-step turn directions (outdoor + indoor, with
 * wheelchair-accessible elevator routing and multi-stop support).
 */
import type { Building, LngLat } from '../types';
import { FLOOR_HEIGHT_M } from './constants';
import { formatFloorLabel } from './geo';
import { distanceMeters, type RouteResult } from './routing';

export interface IndoorRoom {
  id: string;
  name: string;
  shortLabel: string;
  floor: string;
  kind: 'room' | 'elevator' | 'stairs' | 'corridor';
  side: 'left' | 'right';
  polygon: LngLat[];
  center: LngLat;
  doorCoord: LngLat;
  corridorCoord: LngLat;
  color: string;
}

export interface IndoorFloorPlan {
  buildingId: string;
  floor: string;
  floorIndex: number; // 0-based (B1 -> 0, 1 -> 0, 2 -> 1, ...)
  baseM: number;
  topM: number;
  slabPolygon: LngLat[];
  corridorPolygon: LngLat[];
  corridorStart: LngLat;
  corridorEnd: LngLat;
  elevator: IndoorRoom;
  stairs: IndoorRoom;
  rooms: IndoorRoom[];
}

export type RouteStepIcon =
  | 'start'
  | 'straight'
  | 'left'
  | 'right'
  | 'enter'
  | 'elevator'
  | 'stairs'
  | 'arrive';

export interface RouteStep {
  id: string;
  icon: RouteStepIcon;
  text: string;
  meters?: number;
}

export interface TurnByTurnPlan {
  totalMeters: number;
  totalMinutes: number;
  floorBadge: string;
  destinationCoord: LngLat;
  destinationSide: 'left' | 'right' | null;
  steps: RouteStep[];
  indoorCoords: LngLat[];
}

const METERS_PER_DEG_LAT = 111_320;

function metersPerDegLng(lat: number): number {
  return METERS_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180);
}

function toLocal(pt: LngLat, origin: LngLat): [number, number] {
  return [
    (pt[0] - origin[0]) * metersPerDegLng(origin[1]),
    (pt[1] - origin[1]) * METERS_PER_DEG_LAT,
  ];
}

function fromLocal(xy: [number, number], origin: LngLat): LngLat {
  return [
    Number((origin[0] + xy[0] / metersPerDegLng(origin[1])).toFixed(7)),
    Number((origin[1] + xy[1] / METERS_PER_DEG_LAT).toFixed(7)),
  ];
}

function rotate([x, y]: [number, number], rad: number): [number, number] {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [x * c - y * s, x * s + y * c];
}

function makeRect(
  u0: number,
  u1: number,
  v0: number,
  v1: number,
  angle: number,
  origin: LngLat
): LngLat[] {
  const corners: [number, number][] = [
    [u0, v0],
    [u1, v0],
    [u1, v1],
    [u0, v1],
    [u0, v0],
  ];
  return corners.map((pt) => fromLocal(rotate(pt, angle), origin));
}

function pickRoomColor(name: string): string {
  const n = name.toLowerCase();
  if (
    n.includes('kantin') ||
    n.includes('food') ||
    n.includes('kopi') ||
    n.includes('cafe') ||
    n.includes('toko')
  ) {
    return '#FEF3C7'; // warm amber
  }
  if (
    n.includes('perpustakaan') ||
    n.includes('library') ||
    n.includes('lab') ||
    n.includes('studio') ||
    n.includes('komputer')
  ) {
    return '#E0F2FE'; // sky blue
  }
  if (
    n.includes('rektorat') ||
    n.includes('dekanat') ||
    n.includes('admin') ||
    n.includes('sekretariat') ||
    n.includes('keuangan') ||
    n.includes('admisi') ||
    n.includes('tata usaha')
  ) {
    return '#EDE9FE'; // soft lavender
  }
  if (
    n.includes('auditorium') ||
    n.includes('hall') ||
    n.includes('lobby') ||
    n.includes('atrium')
  ) {
    return '#FCE7F3'; // soft rose
  }
  if (
    n.includes('mushola') ||
    n.includes('masjid') ||
    n.includes('klinik') ||
    n.includes('parkir')
  ) {
    return '#DCFCE7'; // soft mint
  }
  return '#ECFDF5'; // clean sage
}

function shortenLabel(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length <= 18) return trimmed;
  return `${trimmed.slice(0, 16).trim()}…`;
}

export function getFloorElevationM(floorKey: string): {
  floorIndex: number;
  baseM: number;
  topM: number;
} {
  if (floorKey === 'B1') {
    return { floorIndex: 0, baseM: 0.2, topM: FLOOR_HEIGHT_M };
  }
  const num = Math.max(1, parseInt(floorKey, 10) || 1);
  const floorIndex = num - 1;
  return {
    floorIndex,
    baseM: floorIndex * FLOOR_HEIGHT_M,
    topM: (floorIndex + 1) * FLOOR_HEIGHT_M,
  };
}

/** Format compact floor badge like GF, B1, L2, L3 */
export function formatCompactFloorBadge(floorKey: string): string {
  if (floorKey === '1') return 'GF';
  if (floorKey === 'B1') return 'B1';
  return formatFloorLabel(floorKey);
}

/**
 * Generate an architectural indoor floor plan inside a building's polygon
 * based on the rooms attached to `floorKey` in buildingInfo.json.
 */
export function generateIndoorFloorPlan(
  building: Building,
  floorKey: string
): IndoorFloorPlan {
  const ring = building.polygon[0] ?? [];
  const origin = building.centroid;

  // Find longest edge to align rooms cleanly with the building's architecture
  const localRing = ring.map((pt) => toLocal(pt, origin));
  let bestAngle = 0;
  let bestLen = 0;
  for (let i = 1; i < localRing.length; i++) {
    const dx = localRing[i][0] - localRing[i - 1][0];
    const dy = localRing[i][1] - localRing[i - 1][1];
    const len = Math.hypot(dx, dy);
    if (len > bestLen) {
      bestLen = len;
      bestAngle = Math.atan2(dy, dx);
    }
  }

  // Rotate local polygon into building-aligned frame (u = along length, v = across width)
  const aligned = localRing.map((pt) => rotate(pt, -bestAngle));
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (const [u, v] of aligned) {
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }

  const rawLen = Math.max(8, maxU - minU);
  const rawWid = Math.max(6, maxV - minV);

  // Shrink inward by 16% on each side so the inner layout stays cleanly inside concave/L polygons
  const insetU = Math.min(3.0, rawLen * 0.12);
  const insetV = Math.min(2.6, rawWid * 0.14);
  const uStart = minU + insetU;
  const uEnd = maxU - insetU;
  const vStart = minV + insetV;
  const vEnd = maxV - insetV;
  const uSpan = Math.max(4, uEnd - uStart);
  const vSpan = Math.max(4, vEnd - vStart);
  const vMid = (vStart + vEnd) / 2;

  // Determine which end of the u-axis is closer to the building entrance
  const entLocal = rotate(toLocal(building.entrance, origin), -bestAngle);
  const entranceAtLowU =
    Math.abs(entLocal[0] - uStart) <= Math.abs(entLocal[0] - uEnd);

  // Corridor along main axis
  const corridorHalfW = Math.max(1.1, Math.min(2.2, vSpan * 0.14));
  const corridorPolygon = makeRect(
    uStart,
    uEnd,
    vMid - corridorHalfW,
    vMid + corridorHalfW,
    bestAngle,
    origin
  );

  // Reserve a compact vertical core zone (Elevator + Stairs) near the entrance end
  const coreLen = Math.max(2.6, Math.min(5.2, uSpan * 0.18));
  const coreU0 = entranceAtLowU ? uStart : uEnd - coreLen;
  const coreU1 = entranceAtLowU ? uStart + coreLen : uEnd;
  const roomsU0 = entranceAtLowU ? coreU1 + 0.4 : uStart;
  const roomsU1 = entranceAtLowU ? uEnd : coreU0 - 0.4;

  const coreCenterU = (coreU0 + coreU1) / 2;
  const elevPoly = makeRect(
    coreU0,
    coreU1,
    vMid + corridorHalfW + 0.25,
    vEnd,
    bestAngle,
    origin
  );
  const stairsPoly = makeRect(
    coreU0,
    coreU1,
    vStart,
    vMid - corridorHalfW - 0.25,
    bestAngle,
    origin
  );

  // When walking from corridorStart -> corridorEnd:
  // If entranceAtLowU (+u direction), +v is LEFT and -v is RIGHT.
  // If !entranceAtLowU (-u direction), +v is RIGHT and -v is LEFT.
  const topSide: 'left' | 'right' = entranceAtLowU ? 'left' : 'right';
  const botSide: 'left' | 'right' = entranceAtLowU ? 'right' : 'left';

  const elevator: IndoorRoom = {
    id: `${building.id}-${floorKey}-elevator`,
    name: 'Elevator',
    shortLabel: 'Lift',
    floor: floorKey,
    kind: 'elevator',
    side: topSide,
    polygon: elevPoly,
    center: fromLocal(
      rotate([coreCenterU, (vMid + corridorHalfW + vEnd) / 2], bestAngle),
      origin
    ),
    doorCoord: fromLocal(
      rotate([coreCenterU, vMid + corridorHalfW], bestAngle),
      origin
    ),
    corridorCoord: fromLocal(rotate([coreCenterU, vMid], bestAngle), origin),
    color: '#DBEAFE',
  };

  const stairs: IndoorRoom = {
    id: `${building.id}-${floorKey}-stairs`,
    name: 'Stairs',
    shortLabel: 'Stairs',
    floor: floorKey,
    kind: 'stairs',
    side: botSide,
    polygon: stairsPoly,
    center: fromLocal(
      rotate([coreCenterU, (vStart + vMid - corridorHalfW) / 2], bestAngle),
      origin
    ),
    doorCoord: fromLocal(
      rotate([coreCenterU, vMid - corridorHalfW], bestAngle),
      origin
    ),
    corridorCoord: fromLocal(rotate([coreCenterU, vMid], bestAngle), origin),
    color: '#E2E8F0',
  };

  // Layout rooms attached to this floor on both sides of the corridor
  const rawRoomNames = building.rooms[floorKey] ?? [];
  const roomNames =
    rawRoomNames.length > 0
      ? rawRoomNames
      : [`${building.shortName} ${formatFloorLabel(floorKey)} Hall`];

  const topRooms: string[] = [];
  const bottomRooms: string[] = [];
  roomNames.forEach((r, idx) => {
    if (idx % 2 === 0) topRooms.push(r);
    else bottomRooms.push(r);
  });

  const rooms: IndoorRoom[] = [];
  const gap = 0.35;

  const buildRow = (
    list: string[],
    v0: number,
    v1: number,
    doorV: number,
    sideTag: string,
    side: 'left' | 'right'
  ) => {
    if (list.length === 0) return;
    const availU = Math.max(2, roomsU1 - roomsU0);
    const slotW = (availU - gap * (list.length - 1)) / list.length;

    list.forEach((name, idx) => {
      const rU0 = roomsU0 + idx * (slotW + gap);
      const rU1 = rU0 + slotW;
      const rCenterU = (rU0 + rU1) / 2;
      const rCenterV = (v0 + v1) / 2;

      rooms.push({
        id: `${building.id}-${floorKey}-${sideTag}-${idx}`,
        name,
        shortLabel: shortenLabel(name),
        floor: floorKey,
        kind: 'room',
        side,
        polygon: makeRect(rU0, rU1, v0, v1, bestAngle, origin),
        center: fromLocal(rotate([rCenterU, rCenterV], bestAngle), origin),
        doorCoord: fromLocal(rotate([rCenterU, doorV], bestAngle), origin),
        corridorCoord: fromLocal(rotate([rCenterU, vMid], bestAngle), origin),
        color: pickRoomColor(name),
      });
    });
  };

  buildRow(
    topRooms,
    vMid + corridorHalfW + 0.25,
    vEnd,
    vMid + corridorHalfW,
    'top',
    topSide
  );
  buildRow(
    bottomRooms,
    vStart,
    vMid - corridorHalfW - 0.25,
    vMid - corridorHalfW,
    'bot',
    botSide
  );

  const { floorIndex, baseM, topM } = getFloorElevationM(floorKey);

  return {
    buildingId: building.id,
    floor: floorKey,
    floorIndex,
    baseM,
    topM,
    slabPolygon: ring,
    corridorPolygon,
    corridorStart: fromLocal(
      rotate([entranceAtLowU ? uStart : uEnd, vMid], bestAngle),
      origin
    ),
    corridorEnd: fromLocal(
      rotate([entranceAtLowU ? uEnd : uStart, vMid], bestAngle),
      origin
    ),
    elevator,
    stairs,
    rooms,
  };
}

function bearingDeg(a: LngLat, b: LngLat): number {
  const [dx, dy] = toLocal(b, a);
  return (Math.atan2(dx, dy) * 180) / Math.PI;
}

function turnDirection(prevBearing: number, nextBearing: number): 'left' | 'right' | 'straight' {
  let diff = ((nextBearing - prevBearing + 540) % 360) - 180;
  if (diff > 32) return 'right';
  if (diff < -32) return 'left';
  return 'straight';
}

function extractPolylineSteps(
  coords: LngLat[],
  prefix: string
): { steps: RouteStep[]; totalM: number } {
  if (coords.length < 2) return { steps: [], totalM: 0 };

  const steps: RouteStep[] = [];
  let accumM = 0;
  let totalM = 0;
  let prevB = bearingDeg(coords[0], coords[1]);

  for (let i = 1; i < coords.length; i++) {
    const segM = distanceMeters(coords[i - 1], coords[i]);
    if (segM < 0.8) continue;
    const b = bearingDeg(coords[i - 1], coords[i]);
    const dir = i === 1 ? 'straight' : turnDirection(prevB, b);

    if (dir !== 'straight') {
      if (accumM >= 2) {
        const rounded = Math.max(5, Math.round(accumM / 5) * 5);
        steps.push({
          id: `${prefix}-go-${i}`,
          icon: 'straight',
          text: `Go straight for ${rounded} m`,
          meters: accumM,
        });
        accumM = 0;
      }
      steps.push({
        id: `${prefix}-turn-${i}`,
        icon: dir,
        text: dir === 'right' ? 'Turn right' : 'Turn left',
      });
    }

    accumM += segM;
    totalM += segM;
    prevB = b;
  }

  if (accumM >= 1.5) {
    const rounded = Math.max(5, Math.round(accumM / 5) * 5);
    steps.push({
      id: `${prefix}-go-end`,
      icon: 'straight',
      text: `Go straight for ${rounded} m`,
      meters: accumM,
    });
  }

  return { steps, totalM };
}

/**
 * Build full turn-by-turn route instructions (outdoor + indoor + floor change + extra stops).
 */
export function buildTurnByTurnPlan(params: {
  route: RouteResult;
  building: Building;
  floorKey: string;
  targetRoomName: string | null;
  accessibleRoute: boolean;
  startLabel?: string;
  extraStops?: {
    buildingName: string;
    floor: string;
    roomName: string | null;
    estimatedExtraM: number;
  }[];
}): TurnByTurnPlan {
  const {
    route,
    building,
    floorKey,
    targetRoomName,
    accessibleRoute,
    startLabel = 'Your current location',
    extraStops = [],
  } = params;

  const floorPlan = generateIndoorFloorPlan(building, floorKey);
  const targetRoom = targetRoomName
    ? floorPlan.rooms.find((r) => r.name === targetRoomName) ?? null
    : floorPlan.rooms[0] ?? null;

  const steps: RouteStep[] = [
    {
      id: 'step-start',
      icon: 'start',
      text: `Start at ${startLabel}`,
    },
  ];

  // 1. Outdoor walking steps from Dijkstra polyline
  const outdoor = extractPolylineSteps(route.coords, 'out');
  steps.push(...outdoor.steps);

  // 2. Enter building
  const floorBadge = formatCompactFloorBadge(floorKey);
  steps.push({
    id: 'step-enter',
    icon: 'enter',
    text: `Enter ${building.name} (GF)`,
  });

  // 3. Build indoor corridor coords & steps
  const indoorCoords: LngLat[] = [building.entrance, floorPlan.corridorStart];
  const core = accessibleRoute ? floorPlan.elevator : floorPlan.stairs;
  let indoorMeters = distanceMeters(building.entrance, floorPlan.corridorStart);

  if (floorKey !== '1') {
    indoorCoords.push(core.corridorCoord);
    indoorMeters += distanceMeters(floorPlan.corridorStart, core.corridorCoord);
    const liftOrStairs = accessibleRoute ? 'elevator' : 'stairs';
    steps.push({
      id: 'step-vertical',
      icon: accessibleRoute ? 'elevator' : 'stairs',
      text: `Take ${liftOrStairs} (${core.side} side) to ${formatFloorLabel(floorKey)}`,
    });
  }

  let destinationCoord: LngLat = building.entrance;
  let destinationSide: 'left' | 'right' | null = null;

  if (targetRoom) {
    destinationCoord = targetRoom.center;
    destinationSide = targetRoom.side;
    const prevPt = indoorCoords[indoorCoords.length - 1];
    const corridorDist = distanceMeters(prevPt, targetRoom.corridorCoord);
    const doorDist = distanceMeters(targetRoom.corridorCoord, targetRoom.center);
    indoorCoords.push(
      targetRoom.corridorCoord,
      targetRoom.doorCoord,
      targetRoom.center
    );
    indoorMeters += corridorDist + doorDist;

    if (corridorDist >= 2) {
      const roundedCorr = Math.max(5, Math.round(corridorDist / 5) * 5);
      steps.push({
        id: 'step-in-corridor',
        icon: 'straight',
        text: `Walk along ${floorBadge} corridor for ${roundedCorr} m`,
        meters: corridorDist,
      });
    }

    steps.push({
      id: 'step-in-turn',
      icon: targetRoom.side,
      text: `Turn ${targetRoom.side} into ${targetRoom.name} (${targetRoom.side} side of ${floorBadge})`,
    });
  }

  const destName = targetRoom
    ? `${targetRoom.name} — ${floorBadge} (${targetRoom.side} side)`
    : `${building.name} (${floorBadge})`;

  steps.push({
    id: 'step-arrive-main',
    icon: 'arrive',
    text: `Arrive at ${destName}`,
  });

  // 4. Optional extra destinations (+ Add destination)
  let extraM = 0;
  extraStops.forEach((stop, idx) => {
    const segM = Math.max(20, Math.round(stop.estimatedExtraM));
    extraM += segM;
    steps.push({
      id: `extra-go-${idx}`,
      icon: 'straight',
      text: `Continue for ${segM} m toward ${stop.buildingName}`,
      meters: segM,
    });
    if (stop.floor !== '1') {
      steps.push({
        id: `extra-vert-${idx}`,
        icon: accessibleRoute ? 'elevator' : 'stairs',
        text: `Take ${accessibleRoute ? 'elevator' : 'stairs'} to ${formatFloorLabel(stop.floor)}`,
      });
    }
    steps.push({
      id: `extra-arrive-${idx}`,
      icon: 'arrive',
      text: `Arrive at ${
        stop.roomName
          ? `${stop.roomName} (${formatCompactFloorBadge(stop.floor)})`
          : stop.buildingName
      }`,
    });
  });

  const totalMeters = Math.round(route.meters + indoorMeters + extraM);
  const totalMinutes = Math.max(1, Math.ceil(totalMeters / 80));

  return {
    totalMeters,
    totalMinutes,
    floorBadge,
    destinationCoord,
    destinationSide,
    steps,
    indoorCoords,
  };
}

/**
 * Extend an outdoor Dijkstra RouteResult so its polyline, segments, distance,
 * and destination pin go all the way inside the building to the exact target room.
 */
export function extendRouteWithIndoor(params: {
  outdoorRoute: RouteResult;
  building: Building;
  floorKey: string;
  targetRoomName: string | null;
  accessibleRoute: boolean;
}): RouteResult {
  const { outdoorRoute, building, floorKey, targetRoomName, accessibleRoute } =
    params;
  const plan = buildTurnByTurnPlan({
    route: outdoorRoute,
    building,
    floorKey,
    targetRoomName,
    accessibleRoute,
  });

  const coords = [...outdoorRoute.coords];
  const segments = [...outdoorRoute.segments];
  let addedM = 0;

  for (let i = 0; i < plan.indoorCoords.length; i++) {
    const pt = plan.indoorCoords[i];
    const prev = coords[coords.length - 1];
    if (prev && distanceMeters(prev, pt) < 0.3) continue;
    if (prev) {
      addedM += distanceMeters(prev, pt);
      segments.push({ coords: [prev, pt], manual: false });
    }
    coords.push(pt);
  }

  const totalMeters = Math.round(outdoorRoute.meters + addedM);
  return {
    ...outdoorRoute,
    coords,
    segments,
    meters: totalMeters,
    minutes: Math.max(1, Math.ceil(totalMeters / 80)),
    destinationEntrance: plan.destinationCoord,
  };
}

/**
 * Build a 3D-extrudable ribbon polygon GeoJSON along `coords` at elevation `baseM`
 * so indoor routes float cleanly on top of Floor 1, 2, 3, etc. in 3D cutaway mode.
 */
export function buildIndoorRibbonGeoJSON(
  coords: LngLat[],
  baseM: number,
  halfWidthM = 0.55
): GeoJSON.FeatureCollection {
  const features: GeoJSON.Feature[] = [];
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1];
    const b = coords[i];
    const [dx, dy] = toLocal(b, a);
    const len = Math.hypot(dx, dy);
    if (len < 0.25) continue;
    const nx = (-dy / len) * halfWidthM;
    const ny = (dx / len) * halfWidthM;
    const p1 = fromLocal([nx, ny], a);
    const p2 = fromLocal([dx + nx, dy + ny], a);
    const p3 = fromLocal([dx - nx, dy - ny], a);
    const p4 = fromLocal([-nx, -ny], a);
    features.push({
      type: 'Feature',
      properties: {
        baseM: baseM + 0.04,
        topM: baseM + 0.24,
      },
      geometry: {
        type: 'Polygon',
        coordinates: [[p1, p2, p3, p4, p1]],
      },
    });
  }
  return { type: 'FeatureCollection', features };
}
