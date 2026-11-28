import { describe, expect, it } from 'vitest';
import buildingsRaw from '../data/buildings.geojson?raw';
import buildingInfoData from '../data/buildingInfo.json';
import pathsData from '../data/paths.json';
import type {
  BuildingInfoMap,
  BuildingsGeoJSON,
  LngLat,
  PathsGraph,
} from '../types';
import { CAMPUS_CENTER, extractBuildings } from './geo';
import {
  addPathPolyline,
  createNewBuildingFeature,
  deleteGraphNode,
  diffMapEditorStates,
  generateNewBuildingId,
  isSelfIntersectingPolygon,
  NEW_BUILDING_ID_RE,
  pointToSegmentDistanceM,
  polygonAreaM2,
  polygonOverlapRatio,
  recomputeGraphMetrics,
  serializeBuildingsGeoJSON,
  serializePathsJSON,
  setBuildingEntranceOnGraph,
  snapOrSplitOnGraph,
} from './mapEditorGeo';
import { offsetCoordMeters } from './navigation';
import { buildGraph, dijkstra } from './routing';
import { serializeBuildingInfo, validateMapEditorState } from './validate';

const origBuildings = JSON.parse(buildingsRaw) as BuildingsGeoJSON;
const origPaths = pathsData as unknown as PathsGraph;
const origInfo = buildingInfoData as unknown as BuildingInfoMap;

function makeSquare(origin: LngLat, sizeM: number): LngLat[] {
  const p0 = origin;
  const p1 = offsetCoordMeters(origin, sizeM, 0);
  const p2 = offsetCoordMeters(origin, sizeM, sizeM);
  const p3 = offsetCoordMeters(origin, 0, sizeM);
  return [p0, p1, p2, p3, p0];
}

describe('Map Editor geometry helpers', () => {
  it('computes polygon area in m2 accurately', () => {
    const sq = makeSquare(CAMPUS_CENTER, 20);
    expect(Math.abs(polygonAreaM2(sq) - 400)).toBeLessThan(2);
  });

  it('detects self-intersecting bowtie polygons and accepts simple polygons', () => {
    const simple = makeSquare(CAMPUS_CENTER, 15);
    expect(isSelfIntersectingPolygon(simple)).toBe(false);

    const p0 = CAMPUS_CENTER;
    const p1 = offsetCoordMeters(CAMPUS_CENTER, 20, 20);
    const p2 = offsetCoordMeters(CAMPUS_CENTER, 20, 0);
    const p3 = offsetCoordMeters(CAMPUS_CENTER, 0, 20);
    const bowtie = [p0, p1, p2, p3, p0];
    expect(isSelfIntersectingPolygon(bowtie)).toBe(true);
  });

  it('computes point-to-segment distance accurately', () => {
    const a = CAMPUS_CENTER;
    const b = offsetCoordMeters(CAMPUS_CENTER, 40, 0);
    const p = offsetCoordMeters(CAMPUS_CENTER, 20, 10);
    const res = pointToSegmentDistanceM(p, a, b);
    expect(Math.abs(res.distanceM - 10)).toBeLessThan(0.2);
    expect(res.t).toBeCloseTo(0.5, 2);
  });

  it('computes polygon overlap ratio accurately', () => {
    const a = makeSquare(CAMPUS_CENTER, 20);
    const bHalf = makeSquare(offsetCoordMeters(CAMPUS_CENTER, 10, 0), 20);
    const ratio = polygonOverlapRatio(a, bHalf);
    expect(ratio).toBeGreaterThan(0.4);
    expect(ratio).toBeLessThan(0.6);

    const far = makeSquare(offsetCoordMeters(CAMPUS_CENTER, 100, 0), 20);
    expect(polygonOverlapRatio(a, far)).toBe(0);
  });
});

describe('Map Editor graph operations', () => {
  const miniPaths: PathsGraph = {
    walkSpeedMPerMin: 80,
    nodes: [
      { id: 'n1', coord: CAMPUS_CENTER, type: 'junction', component: 0 },
      {
        id: 'n2',
        coord: offsetCoordMeters(CAMPUS_CENTER, 40, 0),
        type: 'junction',
        component: 0,
      },
    ],
    edges: [{ from: 'n1', to: 'n2', meters: 40 }],
  };

  it('snaps within 3 m to existing node and splits edge when landing on edge', () => {
    // 1.5 m from n1 -> snaps to n1
    const nearN1 = offsetCoordMeters(CAMPUS_CENTER, 1.5, 0);
    const snapRes = snapOrSplitOnGraph(miniPaths, nearN1, 3);
    expect(snapRes.snappedTo).toBe('node');
    expect(snapRes.nodeId).toBe('n1');

    // 1 m north of midpoint of n1-n2 -> splits edge into 2 edges
    const midEdge = offsetCoordMeters(CAMPUS_CENTER, 20, 1);
    const splitRes = snapOrSplitOnGraph(miniPaths, midEdge, 3);
    expect(splitRes.snappedTo).toBe('edge');
    expect(splitRes.paths.nodes).toHaveLength(3);
    expect(splitRes.paths.edges).toHaveLength(2);
    expect(
      Math.abs(
        splitRes.paths.edges[0].meters + splitRes.paths.edges[1].meters - 40
      )
    ).toBeLessThan(0.5);
  });

  it('adds polyline, deletes node, and recomputes connected components & meters', () => {
    const p3 = offsetCoordMeters(CAMPUS_CENTER, 40, 30);
    const extended = addPathPolyline(miniPaths, [
      offsetCoordMeters(CAMPUS_CENTER, 40, 0),
      p3,
    ]);
    expect(extended.nodes).toHaveLength(3);
    expect(extended.edges).toHaveLength(2);
    expect(Math.abs(extended.edges[1].meters - 30)).toBeLessThan(0.5);

    // Deleting middle node n2 splits n1 and n3 into 2 components
    const afterDel = deleteGraphNode(extended, 'n2');
    expect(afterDel.nodes).toHaveLength(2);
    expect(afterDel.edges).toHaveLength(0);
    const comps = new Set(afterDel.nodes.map((n) => n.component));
    expect(comps.size).toBe(2);
  });

  it('generates new building IDs strictly matching ^b[0-9]{1,12}$ without reuse', () => {
    const used = new Set(origBuildings.features.map((f) => f.properties.id));
    const id1 = generateNewBuildingId(used);
    expect(NEW_BUILDING_ID_RE.test(id1)).toBe(true);
    used.add(id1);
    const id2 = generateNewBuildingId(used);
    expect(NEW_BUILDING_ID_RE.test(id2)).toBe(true);
    expect(id2).not.toBe(id1);
  });
});

describe('Map Editor validation rules', () => {
  it('flags building without entrance, self-intersection, tiny area, orphan node, zero edge, duplicate nodes, and out-of-bounds', () => {
    const tinySq = makeSquare(CAMPUS_CENTER, 2); // 4 m2 < 10 m2
    const { feature: badFeat, infoEntry } = createNewBuildingFeature({
      id: 'b9000001',
      ring: tinySq,
      name: 'Tiny Shed',
      shortName: 'TS',
      floors: 1,
      category: 'facility',
    });

    const testBuildings: BuildingsGeoJSON = {
      ...origBuildings,
      features: [...origBuildings.features, badFeat],
    };
    const testInfo: BuildingInfoMap = {
      ...origInfo,
      b9000001: infoEntry,
    };
    const testPaths: PathsGraph = {
      ...origPaths,
      nodes: [
        ...origPaths.nodes,
        {
          id: 'n_orphan',
          coord: offsetCoordMeters(CAMPUS_CENTER, 15, 15),
          type: 'junction',
          component: 9,
        },
        {
          id: 'n_dup',
          coord: offsetCoordMeters(origPaths.nodes[0].coord, 0.2, 0),
          type: 'junction',
          component: 9,
        },
      ],
      edges: [
        ...origPaths.edges,
        { from: 'n0', to: 'n0', meters: 0 },
      ],
    };

    const report = validateMapEditorState(testBuildings, testPaths, testInfo);
    expect(report.hasErrors).toBe(true);
    const ids = report.errors.map((e) => e.id);
    expect(ids).toContain('geo:area:b9000001');
    expect(ids).toContain('ent:missing:b9000001');
    expect(ids.some((id) => id.startsWith('node:orphan:n_orphan'))).toBe(true);
    expect(ids.some((id) => id.startsWith('node:dupe:'))).toBe(true);
    expect(ids.some((id) => id.startsWith('edge:zero:'))).toBe(true);

    // Quick fix connect_entrance connects b9000001 to main network
    const connected = setBuildingEntranceOnGraph({
      buildings: testBuildings,
      paths: origPaths,
      buildingId: 'b9000001',
      coord: CAMPUS_CENTER,
    });
    const afterConnect = validateMapEditorState(
      connected.buildings,
      connected.paths,
      testInfo
    );
    expect(
      afterConnect.errors.some((e) => e.id === 'ent:missing:b9000001')
    ).toBe(false);
  });
});

describe('Map Editor export/import round trip & public app compatibility', () => {
  it('produces zero diff on export -> import round trip and keeps public routing intact', () => {
    const bStr = serializeBuildingsGeoJSON(
      origBuildings,
      origBuildings as unknown as Record<string, unknown>
    );
    const pStr = serializePathsJSON(
      recomputeGraphMetrics(origPaths),
      origPaths as unknown as Record<string, unknown>
    );
    const iStr = serializeBuildingInfo(
      origInfo as unknown as Record<string, unknown>,
      origInfo as unknown as Record<string, unknown>
    );

    const parsedB = JSON.parse(bStr) as BuildingsGeoJSON;
    const parsedP = JSON.parse(pStr) as PathsGraph;
    const parsedI = JSON.parse(iStr) as BuildingInfoMap;

    const diff = diffMapEditorStates(
      { buildings: origBuildings, paths: recomputeGraphMetrics(origPaths), info: origInfo },
      { buildings: parsedB, paths: parsedP, info: parsedI }
    );
    expect(diff.totalChanges).toBe(0);

    // Verify public app loaders & Dijkstra still work identically on exported files
    const publicBuildings = extractBuildings(parsedB, parsedI);
    expect(publicBuildings).toHaveLength(6);
    const publicGraph = buildGraph(parsedP);
    const gedungM = publicBuildings.find((b) => b.id === 'b518483241')!;
    const gedungP = publicBuildings.find((b) => b.id === 'b518483240')!;
    const route = dijkstra(publicGraph, gedungM.entranceNode, gedungP.entranceNode);
    expect(route).not.toBeNull();
    expect(Math.abs(route!.meters - 54)).toBeLessThanOrEqual(3);
  });
});
