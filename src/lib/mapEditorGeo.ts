import type {
  BuildingFeature,
  BuildingInfoEntry,
  BuildingInfoMap,
  BuildingsGeoJSON,
  LngLat,
  PathEdge,
  PathNode,
  PathsGraph,
} from '../types';
import { CAMPUS_CENTER, computePolygonCentroid } from './geo';
import { distanceMeters } from './routing';

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const EARTH_R = 6371000;

export const NEW_BUILDING_ID_RE = /^b[0-9]{1,12}$/;
export const SANE_CAMPUS_RADIUS_M = 1000;

export function toLocalXY(
  pt: LngLat,
  ref: LngLat = CAMPUS_CENTER
): [number, number] {
  const cosLat = Math.cos(ref[1] * DEG_TO_RAD);
  return [
    (pt[0] - ref[0]) * DEG_TO_RAD * cosLat * EARTH_R,
    (pt[1] - ref[1]) * DEG_TO_RAD * EARTH_R,
  ];
}

export function fromLocalXY(
  xy: [number, number],
  ref: LngLat = CAMPUS_CENTER
): LngLat {
  const cosLat = Math.cos(ref[1] * DEG_TO_RAD);
  return [
    Number((ref[0] + (xy[0] / (EARTH_R * cosLat)) * RAD_TO_DEG).toFixed(7)),
    Number((ref[1] + (xy[1] / EARTH_R) * RAD_TO_DEG).toFixed(7)),
  ];
}

/** Ensure polygon ring is closed (first === last). */
export function ensureClosedRing(ring: LngLat[]): LngLat[] {
  if (ring.length === 0) return [];
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first[0] === last[0] && first[1] === last[1]) return [...ring];
  return [...ring, [first[0], first[1]]];
}

/** Return unique vertices (excluding closing duplicate). */
export function openRingVertices(ring: LngLat[]): LngLat[] {
  if (ring.length <= 1) return [...ring];
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first[0] === last[0] && first[1] === last[1]) {
    return ring.slice(0, -1);
  }
  return [...ring];
}

/** Compute polygon area in square meters using the shoelace formula in local meters. */
export function polygonAreaM2(ring: LngLat[]): number {
  const verts = openRingVertices(ring);
  if (verts.length < 3) return 0;
  const pts = verts.map((v) => toLocalXY(v));
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) / 2;
}

function orient2D(
  a: [number, number],
  b: [number, number],
  c: [number, number]
): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function onSegment(
  a: [number, number],
  b: [number, number],
  p: [number, number]
): boolean {
  return (
    p[0] <= Math.max(a[0], b[0]) + 1e-9 &&
    p[0] >= Math.min(a[0], b[0]) - 1e-9 &&
    p[1] <= Math.max(a[1], b[1]) + 1e-9 &&
    p[1] >= Math.min(a[1], b[1]) - 1e-9
  );
}

/** Check whether two 2D segments intersect (including improper/collinear overlap). */
export function segmentsIntersect2D(
  a1: [number, number],
  a2: [number, number],
  b1: [number, number],
  b2: [number, number]
): boolean {
  const o1 = orient2D(a1, a2, b1);
  const o2 = orient2D(a1, a2, b2);
  const o3 = orient2D(b1, b2, a1);
  const o4 = orient2D(b1, b2, a2);

  if (
    ((o1 > 1e-9 && o2 < -1e-9) || (o1 < -1e-9 && o2 > 1e-9)) &&
    ((o3 > 1e-9 && o4 < -1e-9) || (o3 < -1e-9 && o4 > 1e-9))
  ) {
    return true;
  }
  if (Math.abs(o1) <= 1e-9 && onSegment(a1, a2, b1)) return true;
  if (Math.abs(o2) <= 1e-9 && onSegment(a1, a2, b2)) return true;
  if (Math.abs(o3) <= 1e-9 && onSegment(b1, b2, a1)) return true;
  if (Math.abs(o4) <= 1e-9 && onSegment(b1, b2, a2)) return true;
  return false;
}

/** Check if a polygon ring has any self-intersecting non-adjacent edges. */
export function isSelfIntersectingPolygon(ring: LngLat[]): boolean {
  const verts = openRingVertices(ring);
  const n = verts.length;
  if (n < 4) return false;
  const pts = verts.map((v) => toLocalXY(v));

  for (let i = 0; i < n; i++) {
    const a1 = pts[i];
    const a2 = pts[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      // Skip adjacent edges (including last edge sharing vertex 0 with first edge)
      if (i === 0 && j === n - 1) continue;
      const b1 = pts[j];
      const b2 = pts[(j + 1) % n];
      if (segmentsIntersect2D(a1, a2, b1, b2)) return true;
    }
  }
  return false;
}

/** Project point `p` onto segment `a -> b` in local meters; returns distance, t in [0,1], and projected LngLat. */
export function pointToSegmentDistanceM(
  p: LngLat,
  a: LngLat,
  b: LngLat
): { distanceM: number; t: number; projected: LngLat } {
  const [px, py] = toLocalXY(p);
  const [ax, ay] = toLocalXY(a);
  const [bx, by] = toLocalXY(b);
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  const t =
    lenSq > 1e-9
      ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq))
      : 0;
  const projX = ax + dx * t;
  const projY = ay + dy * t;
  return {
    distanceM: Math.hypot(px - projX, py - projY),
    t,
    projected: fromLocalXY([projX, projY]),
  };
}

function pointInPolyXY(
  x: number,
  y: number,
  poly: [number, number][]
): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    const intersect =
      yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Estimate overlap ratio (intersectionArea / min(areaA, areaB)) between two polygons
 * using a deterministic 24x24 grid over their overlapping bounding box.
 * Works cleanly for both convex and concave footprints.
 */
export function polygonOverlapRatio(ringA: LngLat[], ringB: LngLat[]): number {
  const areaA = polygonAreaM2(ringA);
  const areaB = polygonAreaM2(ringB);
  const minArea = Math.min(areaA, areaB);
  if (minArea <= 0) return 0;

  const polyA = openRingVertices(ringA).map((v) => toLocalXY(v));
  const polyB = openRingVertices(ringB).map((v) => toLocalXY(v));
  if (polyA.length < 3 || polyB.length < 3) return 0;

  const bbox = (pts: [number, number][]) => {
    let minX = Infinity,
      maxX = -Infinity,
      minY = Infinity,
      maxY = -Infinity;
    for (const [x, y] of pts) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    return { minX, maxX, minY, maxY };
  };

  const bA = bbox(polyA);
  const bB = bbox(polyB);
  const ixMin = Math.max(bA.minX, bB.minX);
  const ixMax = Math.min(bA.maxX, bB.maxX);
  const iyMin = Math.max(bA.minY, bB.minY);
  const iyMax = Math.min(bA.maxY, bB.maxY);

  if (ixMax <= ixMin || iyMax <= iyMin) return 0;

  const GRID = 24;
  const dx = (ixMax - ixMin) / GRID;
  const dy = (iyMax - iyMin) / GRID;
  let insideCount = 0;

  for (let gx = 0; gx < GRID; gx++) {
    const x = ixMin + (gx + 0.5) * dx;
    for (let gy = 0; gy < GRID; gy++) {
      const y = iyMin + (gy + 0.5) * dy;
      if (pointInPolyXY(x, y, polyA) && pointInPolyXY(x, y, polyB)) {
        insideCount += 1;
      }
    }
  }

  const overlapArea = insideCount * dx * dy;
  return Math.min(1, overlapArea / minArea);
}

/** True if coordinate is within radiusM meters (default 1 km) of campus center. */
export function isWithinCampusRadius(
  coord: LngLat,
  radiusM = SANE_CAMPUS_RADIUS_M
): boolean {
  return distanceMeters(coord, CAMPUS_CENTER) <= radiusM;
}

/**
 * Generate a never-reused building ID matching ^b[0-9]{1,12}$ (b9000001, b9000002, ...).
 */
export function generateNewBuildingId(usedIds: Iterable<string>): string {
  const used = new Set(usedIds);
  let counter = 1;
  while (true) {
    const candidate = `b9${String(counter).padStart(6, '0')}`;
    if (!used.has(candidate)) return candidate;
    counter += 1;
  }
}

export function generateNewNodeId(existingNodes: PathNode[]): string {
  let maxNum = 0;
  for (const n of existingNodes) {
    const m = /^n(\d+)$/.exec(n.id);
    if (m) {
      const val = Number.parseInt(m[1], 10);
      if (val > maxNum) maxNum = val;
    }
  }
  return `n${maxNum + 1}`;
}

export function edgeKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

/**
 * Recompute edge meters (equirectangular distance) and connected component IDs
 * (0 = largest / main component) across the entire walking graph.
 */
export function recomputeGraphMetrics(paths: PathsGraph): PathsGraph {
  const nodeMap = new Map<string, PathNode>();
  for (const n of paths.nodes) {
    nodeMap.set(n.id, { ...n });
  }

  const seenEdges = new Set<string>();
  const cleanEdges: PathEdge[] = [];
  const adj = new Map<string, string[]>();
  for (const id of nodeMap.keys()) adj.set(id, []);

  for (const e of paths.edges) {
    const fromNode = nodeMap.get(e.from);
    const toNode = nodeMap.get(e.to);
    if (!fromNode || !toNode || e.from === e.to) continue;
    const key = edgeKey(e.from, e.to);
    if (seenEdges.has(key)) continue;
    seenEdges.add(key);

    const meters = Number(distanceMeters(fromNode.coord, toNode.coord).toFixed(2));
    const nextEdge: PathEdge = { from: e.from, to: e.to, meters };
    if (e.manual) nextEdge.manual = true;
    cleanEdges.push(nextEdge);
    adj.get(e.from)!.push(e.to);
    adj.get(e.to)!.push(e.from);
  }

  // BFS to find connected components, sorted descending by size so main = 0
  const visited = new Set<string>();
  const comps: string[][] = [];
  for (const id of nodeMap.keys()) {
    if (visited.has(id)) continue;
    const comp: string[] = [];
    const q: string[] = [id];
    visited.add(id);
    while (q.length > 0) {
      const curr = q.shift()!;
      comp.push(curr);
      for (const nb of adj.get(curr) ?? []) {
        if (!visited.has(nb)) {
          visited.add(nb);
          q.push(nb);
        }
      }
    }
    comps.push(comp);
  }
  comps.sort((a, b) => b.length - a.length);

  comps.forEach((comp, compIdx) => {
    for (const id of comp) {
      const n = nodeMap.get(id);
      if (n) n.component = compIdx;
    }
  });

  const nextNodes = paths.nodes.map((n) => nodeMap.get(n.id)!);

  return {
    ...paths,
    nodes: nextNodes,
    edges: cleanEdges,
  };
}

/**
 * Snap `coord` to an existing node within `snapM` (default 3 m), OR split an existing
 * edge within `snapM` and insert a new junction node, OR create a brand new junction node.
 */
export function snapOrSplitOnGraph(
  paths: PathsGraph,
  coord: LngLat,
  snapM = 3
): { paths: PathsGraph; nodeId: string; snappedTo: 'node' | 'edge' | 'new' } {
  // 1. Check nearest existing node within snapM
  let bestNodeId: string | null = null;
  let bestNodeDist = Infinity;
  for (const n of paths.nodes) {
    const d = distanceMeters(coord, n.coord);
    if (d < bestNodeDist) {
      bestNodeDist = d;
      bestNodeId = n.id;
    }
  }
  if (bestNodeId && bestNodeDist <= snapM) {
    return { paths, nodeId: bestNodeId, snappedTo: 'node' };
  }

  // 2. Check nearest existing edge within snapM -> split edge!
  const nodeMap = new Map(paths.nodes.map((n) => [n.id, n]));
  let bestEdgeIdx = -1;
  let bestEdgeDist = Infinity;
  let bestProj: LngLat = coord;

  paths.edges.forEach((e, idx) => {
    const a = nodeMap.get(e.from);
    const b = nodeMap.get(e.to);
    if (!a || !b) return;
    const proj = pointToSegmentDistanceM(coord, a.coord, b.coord);
    if (proj.distanceM < bestEdgeDist && proj.t > 0.01 && proj.t < 0.99) {
      bestEdgeDist = proj.distanceM;
      bestEdgeIdx = idx;
      bestProj = proj.projected;
    }
  });

  const newId = generateNewNodeId(paths.nodes);

  if (bestEdgeIdx !== -1 && bestEdgeDist <= snapM) {
    const targetEdge = paths.edges[bestEdgeIdx];
    const newNode: PathNode = {
      id: newId,
      coord: bestProj,
      type: 'junction',
      component: 0,
    };
    const nextNodes = [...paths.nodes, newNode];
    const nextEdges = [...paths.edges];
    const e1: PathEdge = {
      from: targetEdge.from,
      to: newId,
      meters: 0,
      ...(targetEdge.manual ? { manual: true } : {}),
    };
    const e2: PathEdge = {
      from: newId,
      to: targetEdge.to,
      meters: 0,
      ...(targetEdge.manual ? { manual: true } : {}),
    };
    nextEdges.splice(bestEdgeIdx, 1, e1, e2);
    return {
      paths: recomputeGraphMetrics({ ...paths, nodes: nextNodes, edges: nextEdges }),
      nodeId: newId,
      snappedTo: 'edge',
    };
  }

  // 3. Create new junction node
  const newNode: PathNode = {
    id: newId,
    coord: [Number(coord[0].toFixed(7)), Number(coord[1].toFixed(7))],
    type: 'junction',
    component: 0,
  };
  return {
    paths: recomputeGraphMetrics({
      ...paths,
      nodes: [...paths.nodes, newNode],
    }),
    nodeId: newId,
    snappedTo: 'new',
  };
}

/** Add a multi-point walking path polyline with 3 m snap/split and automatic meters. */
export function addPathPolyline(
  paths: PathsGraph,
  coords: LngLat[],
  estimated = false
): PathsGraph {
  if (coords.length < 2) return paths;
  let current = paths;
  const nodeIds: string[] = [];

  for (const pt of coords) {
    const res = snapOrSplitOnGraph(current, pt, 3);
    current = res.paths;
    if (nodeIds[nodeIds.length - 1] !== res.nodeId) {
      nodeIds.push(res.nodeId);
    }
  }

  const nextEdges = [...current.edges];
  for (let i = 1; i < nodeIds.length; i++) {
    const from = nodeIds[i - 1];
    const to = nodeIds[i];
    if (from === to) continue;
    nextEdges.push({
      from,
      to,
      meters: 0,
      ...(estimated ? { manual: true } : {}),
    });
  }

  return recomputeGraphMetrics({ ...current, edges: nextEdges });
}

export function moveGraphNode(
  paths: PathsGraph,
  nodeId: string,
  newCoord: LngLat
): PathsGraph {
  const rounded: LngLat = [
    Number(newCoord[0].toFixed(7)),
    Number(newCoord[1].toFixed(7)),
  ];
  const nextNodes = paths.nodes.map((n) =>
    n.id === nodeId ? { ...n, coord: rounded } : n
  );
  return recomputeGraphMetrics({ ...paths, nodes: nextNodes });
}

export function deleteGraphNode(paths: PathsGraph, nodeId: string): PathsGraph {
  const nextNodes = paths.nodes.filter((n) => n.id !== nodeId);
  const nextEdges = paths.edges.filter(
    (e) => e.from !== nodeId && e.to !== nodeId
  );
  return recomputeGraphMetrics({
    ...paths,
    nodes: nextNodes,
    edges: nextEdges,
  });
}

export function deleteGraphEdge(
  paths: PathsGraph,
  from: string,
  to: string
): PathsGraph {
  const target = edgeKey(from, to);
  const nextEdges = paths.edges.filter((e) => edgeKey(e.from, e.to) !== target);
  return recomputeGraphMetrics({ ...paths, edges: nextEdges });
}

export function mergeGraphNodes(
  paths: PathsGraph,
  keepId: string,
  removeId: string
): PathsGraph {
  if (keepId === removeId) return paths;
  const nextNodes = paths.nodes.filter((n) => n.id !== removeId);
  const nextEdges = paths.edges
    .map((e) => ({
      ...e,
      from: e.from === removeId ? keepId : e.from,
      to: e.to === removeId ? keepId : e.to,
    }))
    .filter((e) => e.from !== e.to);
  return recomputeGraphMetrics({
    ...paths,
    nodes: nextNodes,
    edges: nextEdges,
  });
}

export function toggleEdgeManual(
  paths: PathsGraph,
  from: string,
  to: string
): PathsGraph {
  const target = edgeKey(from, to);
  const nextEdges = paths.edges.map((e) => {
    if (edgeKey(e.from, e.to) !== target) return e;
    const next: PathEdge = { from: e.from, to: e.to, meters: e.meters };
    if (!e.manual) next.manual = true;
    return next;
  });
  return { ...paths, edges: nextEdges };
}

/**
 * Set a building's entrance at `coord`: creates/updates an entrance node and connects it
 * to the nearest junction node or splits the nearest road edge if closer.
 */
export function setBuildingEntranceOnGraph(params: {
  buildings: BuildingsGeoJSON;
  paths: PathsGraph;
  buildingId: string;
  coord: LngLat;
}): {
  buildings: BuildingsGeoJSON;
  paths: PathsGraph;
  entranceNodeId: string;
  connectionDistanceM: number;
} {
  const { buildings, paths, buildingId, coord } = params;
  const rounded: LngLat = [
    Number(coord[0].toFixed(7)),
    Number(coord[1].toFixed(7)),
  ];

  // Remove old entrance node & its stub edges for this building
  const existingFeature = buildings.features.find(
    (f) => f.properties.id === buildingId
  );
  const oldEntranceId = existingFeature?.properties.entranceNode;
  const entranceNodeId =
    oldEntranceId && oldEntranceId.startsWith('e_')
      ? oldEntranceId
      : `e_${buildingId}`;

  let cleanedNodes = paths.nodes.filter(
    (n) => n.id !== entranceNodeId && n.id !== oldEntranceId
  );
  let cleanedEdges = paths.edges.filter(
    (e) =>
      e.from !== entranceNodeId &&
      e.to !== entranceNodeId &&
      e.from !== oldEntranceId &&
      e.to !== oldEntranceId
  );

  // Find nearest junction node AND nearest edge between junction nodes
  const nodeMap = new Map(cleanedNodes.map((n) => [n.id, n]));
  let nearestNodeId: string | null = null;
  let nearestNodeDist = Infinity;

  for (const n of cleanedNodes) {
    if (n.type !== 'junction') continue;
    const d = distanceMeters(rounded, n.coord);
    if (d < nearestNodeDist) {
      nearestNodeDist = d;
      nearestNodeId = n.id;
    }
  }

  let nearestEdgeIdx = -1;
  let nearestEdgeDist = Infinity;
  let nearestEdgeProj: LngLat = rounded;

  cleanedEdges.forEach((e, idx) => {
    const a = nodeMap.get(e.from);
    const b = nodeMap.get(e.to);
    if (!a || !b || a.type !== 'junction' || b.type !== 'junction') return;
    const proj = pointToSegmentDistanceM(rounded, a.coord, b.coord);
    if (proj.distanceM < nearestEdgeDist && proj.t > 0.05 && proj.t < 0.95) {
      nearestEdgeDist = proj.distanceM;
      nearestEdgeProj = proj.projected;
      nearestEdgeIdx = idx;
    }
  });

  let targetConnectId = nearestNodeId;
  let connectionDistanceM = nearestNodeDist;

  // Split edge if it's meaningfully closer than the nearest junction node
  if (nearestEdgeIdx !== -1 && nearestEdgeDist + 1 < nearestNodeDist) {
    const splitId = generateNewNodeId(cleanedNodes);
    const targetEdge = cleanedEdges[nearestEdgeIdx];
    cleanedNodes = [
      ...cleanedNodes,
      { id: splitId, coord: nearestEdgeProj, type: 'junction', component: 0 },
    ];
    const e1: PathEdge = {
      from: targetEdge.from,
      to: splitId,
      meters: 0,
      ...(targetEdge.manual ? { manual: true } : {}),
    };
    const e2: PathEdge = {
      from: splitId,
      to: targetEdge.to,
      meters: 0,
      ...(targetEdge.manual ? { manual: true } : {}),
    };
    cleanedEdges = [...cleanedEdges];
    cleanedEdges.splice(nearestEdgeIdx, 1, e1, e2);
    targetConnectId = splitId;
    connectionDistanceM = nearestEdgeDist;
  }

  // Add entrance node & connecting stub edge
  const entranceNode: PathNode = {
    id: entranceNodeId,
    coord: rounded,
    type: 'entrance',
    buildingId,
    component: 0,
  };
  cleanedNodes = [...cleanedNodes, entranceNode];

  if (targetConnectId) {
    cleanedEdges = [
      ...cleanedEdges,
      { from: entranceNodeId, to: targetConnectId, meters: 0 },
    ];
  } else {
    connectionDistanceM = Infinity;
  }

  const nextPaths = recomputeGraphMetrics({
    ...paths,
    nodes: cleanedNodes,
    edges: cleanedEdges,
  });

  const nextBuildings: BuildingsGeoJSON = {
    ...buildings,
    features: buildings.features.map((f) =>
      f.properties.id === buildingId
        ? {
            ...f,
            properties: {
              ...f.properties,
              entrance: rounded,
              entranceNode: entranceNodeId,
            },
          }
        : f
    ),
  };

  return {
    buildings: nextBuildings,
    paths: nextPaths,
    entranceNodeId,
    connectionDistanceM,
  };
}

/** Create a brand-new building feature + default buildingInfo entry. */
export function createNewBuildingFeature(params: {
  id: string;
  ring: LngLat[];
  name: string;
  shortName: string;
  floors: number;
  category: BuildingFeature['properties']['category'];
}): { feature: BuildingFeature; infoEntry: BuildingInfoEntry } {
  const closed = ensureClosedRing(params.ring);
  const centroid = computePolygonCentroid(closed);
  const floors = Math.max(1, Math.min(60, Math.round(params.floors || 1)));
  const feature: BuildingFeature = {
    type: 'Feature',
    id: params.id,
    geometry: {
      type: 'Polygon',
      coordinates: [closed],
    },
    properties: {
      id: params.id,
      osmId: null as unknown as string,
      name: params.name,
      shortName: params.shortName,
      kind: 'building',
      category: params.category,
      floors,
      heightM: Number((floors * 3.5).toFixed(1)),
      entrance: centroid,
      entranceNode: '',
      hours: null,
      description: null,
      photo: null,
      review: [],
    },
  };
  const infoEntry: BuildingInfoEntry = {
    category: params.category,
    floorsOverride: floors,
    verified: false,
    hours: null,
    description: null,
    photo: null,
    entranceOverride: null,
    rooms: {},
  };
  return { feature, infoEntry };
}

/** Delete a building, its info entry, and its entrance node/edges cleanly. */
export function deleteBuildingCompletely(params: {
  buildings: BuildingsGeoJSON;
  info: BuildingInfoMap;
  paths: PathsGraph;
  buildingId: string;
}): { buildings: BuildingsGeoJSON; info: BuildingInfoMap; paths: PathsGraph } {
  const { buildings, info, paths, buildingId } = params;
  const target = buildings.features.find((f) => f.properties.id === buildingId);
  const entNodeId = target?.properties.entranceNode;

  const nextBuildings: BuildingsGeoJSON = {
    ...buildings,
    features: buildings.features.filter((f) => f.properties.id !== buildingId),
  };

  const nextInfo = { ...info };
  delete nextInfo[buildingId];

  const nextPaths = entNodeId
    ? deleteGraphNode(paths, entNodeId)
    : paths;

  return { buildings: nextBuildings, info: nextInfo, paths: nextPaths };
}

/** Move all vertices of a building polygon by (dLng, dLat). */
export function translateBuildingPolygon(
  buildings: BuildingsGeoJSON,
  buildingId: string,
  dLng: number,
  dLat: number
): BuildingsGeoJSON {
  return {
    ...buildings,
    features: buildings.features.map((f) => {
      if (f.properties.id !== buildingId) return f;
      const movedRings = f.geometry.coordinates.map((ring) =>
        ring.map(
          ([lng, lat]): LngLat => [
            Number((lng + dLng).toFixed(7)),
            Number((lat + dLat).toFixed(7)),
          ]
        )
      );
      return {
        ...f,
        geometry: { ...f.geometry, coordinates: movedRings },
      };
    }),
  };
}

/** Serialize buildings.geojson preserving copyright, key order, and `_` keys. */
export function serializeBuildingsGeoJSON(
  draft: BuildingsGeoJSON,
  original: Record<string, unknown>
): string {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(original)) {
    if (k.startsWith('_')) out[k] = original[k];
  }
  out.type = 'FeatureCollection';
  if (draft.copyright ?? original.copyright) {
    out.copyright = draft.copyright ?? original.copyright;
  }
  out.features = draft.features;
  return JSON.stringify(out, null, 2) + '\n';
}

/** Serialize paths.json preserving copyright, walkSpeedMPerMin, mainComponent, and `_` keys. */
export function serializePathsJSON(
  draft: PathsGraph,
  original: Record<string, unknown>
): string {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(original)) {
    if (k.startsWith('_')) out[k] = original[k];
  }
  if ('copyright' in original) out.copyright = original.copyright;
  out.walkSpeedMPerMin = draft.walkSpeedMPerMin;
  if ('mainComponent' in original) out.mainComponent = original.mainComponent;
  out.nodes = draft.nodes;
  out.edges = draft.edges;
  return JSON.stringify(out, null, 2) + '\n';
}

export interface MapEditorDiffSummary {
  buildingsAdded: string[];
  buildingsChanged: string[];
  buildingsRemoved: string[];
  nodesAdded: number;
  nodesRemoved: number;
  edgesAdded: number;
  edgesRemoved: number;
  infoFieldsChanged: number;
  totalChanges: number;
}

/** Compute exact diff summary between two map states (0 changes on export -> import round trip). */
export function diffMapEditorStates(
  current: {
    buildings: BuildingsGeoJSON;
    paths: PathsGraph;
    info: BuildingInfoMap;
  },
  incoming: {
    buildings: BuildingsGeoJSON;
    paths: PathsGraph;
    info: BuildingInfoMap;
  }
): MapEditorDiffSummary {
  const curB = new Map(current.buildings.features.map((f) => [f.properties.id, f]));
  const incB = new Map(incoming.buildings.features.map((f) => [f.properties.id, f]));

  const buildingsAdded: string[] = [];
  const buildingsChanged: string[] = [];
  const buildingsRemoved: string[] = [];

  for (const [id, feat] of incB) {
    const old = curB.get(id);
    if (!old) {
      buildingsAdded.push(id);
    } else if (JSON.stringify(old) !== JSON.stringify(feat)) {
      buildingsChanged.push(id);
    }
  }
  for (const id of curB.keys()) {
    if (!incB.has(id)) buildingsRemoved.push(id);
  }

  const curNodes = new Set(current.paths.nodes.map((n) => n.id));
  const incNodes = new Set(incoming.paths.nodes.map((n) => n.id));
  let nodesAdded = 0;
  let nodesRemoved = 0;
  for (const id of incNodes) if (!curNodes.has(id)) nodesAdded++;
  for (const id of curNodes) if (!incNodes.has(id)) nodesRemoved++;

  const curEdges = new Set(current.paths.edges.map((e) => edgeKey(e.from, e.to)));
  const incEdges = new Set(incoming.paths.edges.map((e) => edgeKey(e.from, e.to)));
  let edgesAdded = 0;
  let edgesRemoved = 0;
  for (const k of incEdges) if (!curEdges.has(k)) edgesAdded++;
  for (const k of curEdges) if (!incEdges.has(k)) edgesRemoved++;

  let infoFieldsChanged = 0;
  const allInfoIds = new Set([
    ...Object.keys(current.info).filter((k) => !k.startsWith('_')),
    ...Object.keys(incoming.info).filter((k) => !k.startsWith('_')),
  ]);
  for (const id of allInfoIds) {
    if (JSON.stringify(current.info[id] ?? null) !== JSON.stringify(incoming.info[id] ?? null)) {
      infoFieldsChanged++;
    }
  }

  const totalChanges =
    buildingsAdded.length +
    buildingsChanged.length +
    buildingsRemoved.length +
    nodesAdded +
    nodesRemoved +
    edgesAdded +
    edgesRemoved +
    infoFieldsChanged;

  return {
    buildingsAdded,
    buildingsChanged,
    buildingsRemoved,
    nodesAdded,
    nodesRemoved,
    edgesAdded,
    edgesRemoved,
    infoFieldsChanged,
    totalChanges,
  };
}
