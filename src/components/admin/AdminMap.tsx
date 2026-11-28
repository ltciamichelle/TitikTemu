import { useEffect, useMemo, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import contextRaw from '../../data/context.geojson?raw';
import {
  CAMPUS_CENTER,
  computeCampusBounds,
  DEMO_USER_POSITION,
  INITIAL_ZOOM,
  MAX_ZOOM,
  MIN_ZOOM,
} from '../../lib/geo';
import {
  edgeKey,
  openRingVertices,
  polygonAreaM2,
  ensureClosedRing,
} from '../../lib/mapEditorGeo';
import type {
  Building,
  BuildingsGeoJSON,
  LngLat,
  PathsGraph,
} from '../../types';

export type EditorTool =
  | 'select'
  | 'draw_building'
  | 'edit_building'
  | 'draw_path'
  | 'edit_path'
  | 'set_entrance'
  | 'test_route';

export type EditorSelection =
  | { type: 'building'; id: string }
  | { type: 'node'; id: string }
  | { type: 'edge'; key: string }
  | null;

export interface EditorVisibility {
  context: boolean;
  nodes: boolean;
  edges: boolean;
  labels: boolean;
}

export interface TestRouteOverlay {
  coords: LngLat[];
  usesManual: boolean;
}

interface AdminMapProps {
  buildingsGeoJSON: BuildingsGeoJSON;
  buildings: Building[];
  paths: PathsGraph;
  tool: EditorTool;
  selection: EditorSelection;
  visibility: EditorVisibility;
  draftBuildingVertices: LngLat[];
  draftPathPoints: LngLat[];
  testRoute: TestRouteOverlay | null;
  focusTarget: { coord: LngLat; seq: number } | null;
  onSelect: (sel: EditorSelection) => void;
  onAddBuildingVertex: (coord: LngLat) => void;
  onFinishBuildingDraft: () => void;
  onCancelDraft: () => void;
  onUpdateBuildingRing: (buildingId: string, newRing: LngLat[]) => void;
  onMoveBuilding: (buildingId: string, dLng: number, dLat: number) => void;
  onAddPathPoint: (coord: LngLat) => void;
  onFinishPathDraft: () => void;
  onMoveNode: (nodeId: string, coord: LngLat) => void;
  onSetEntrance: (coord: LngLat) => void;
  onTestRoutePickBuilding: (buildingId: string) => void;
}

const CONTEXT_GEOJSON = JSON.parse(contextRaw) as GeoJSON.FeatureCollection;

function createEditorMapStyle(): maplibregl.StyleSpecification {
  const emptyFC: GeoJSON.FeatureCollection = {
    type: 'FeatureCollection',
    features: [],
  };
  return {
    version: 8,
    sources: {
      context: { type: 'geojson', data: CONTEXT_GEOJSON },
      buildings: { type: 'geojson', data: emptyFC },
      'edges-regular': { type: 'geojson', data: emptyFC },
      'edges-manual': { type: 'geojson', data: emptyFC },
      'edges-selected': { type: 'geojson', data: emptyFC },
      nodes: { type: 'geojson', data: emptyFC },
      'draft-poly': { type: 'geojson', data: emptyFC },
      'draft-line': { type: 'geojson', data: emptyFC },
      'draft-points': { type: 'geojson', data: emptyFC },
      'test-route': { type: 'geojson', data: emptyFC },
    },
    layers: [
      {
        id: 'bg',
        type: 'background',
        paint: { 'background-color': '#EEF2F0' },
      },
      {
        id: 'context-fill',
        type: 'fill',
        source: 'context',
        paint: {
          'fill-color': '#DCE3E0',
          'fill-opacity': 0.35,
        },
      },
      {
        id: 'context-line',
        type: 'line',
        source: 'context',
        paint: {
          'line-color': '#B9C4BF',
          'line-width': 1,
          'line-opacity': 0.5,
        },
      },
      {
        id: 'buildings-fill',
        type: 'fill',
        source: 'buildings',
        paint: {
          'fill-color': '#D6DFDC',
          'fill-opacity': 0.92,
        },
      },
      {
        id: 'buildings-outline',
        type: 'line',
        source: 'buildings',
        paint: {
          'line-color': '#7A8C86',
          'line-width': 1.5,
        },
      },
      {
        id: 'buildings-selected-fill',
        type: 'fill',
        source: 'buildings',
        filter: ['==', ['get', 'id'], ''],
        paint: {
          'fill-color': '#B8EED8',
          'fill-opacity': 0.95,
        },
      },
      {
        id: 'buildings-selected-outline',
        type: 'line',
        source: 'buildings',
        filter: ['==', ['get', 'id'], ''],
        paint: {
          'line-color': '#0E9F6E',
          'line-width': 2.5,
        },
      },
      // Wide transparent hit targets for edges
      {
        id: 'edges-regular-hit',
        type: 'line',
        source: 'edges-regular',
        paint: { 'line-color': '#000000', 'line-opacity': 0, 'line-width': 14 },
      },
      {
        id: 'edges-manual-hit',
        type: 'line',
        source: 'edges-manual',
        paint: { 'line-color': '#000000', 'line-opacity': 0, 'line-width': 14 },
      },
      {
        id: 'edges-regular-casing',
        type: 'line',
        source: 'edges-regular',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#FFFFFF', 'line-width': 5.5, 'line-opacity': 0.9 },
      },
      {
        id: 'edges-regular-line',
        type: 'line',
        source: 'edges-regular',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#475569', 'line-width': 3 },
      },
      {
        id: 'edges-manual-line',
        type: 'line',
        source: 'edges-manual',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#D97706',
          'line-width': 3,
          'line-dasharray': [2.2, 1.8],
        },
      },
      {
        id: 'edges-selected-line',
        type: 'line',
        source: 'edges-selected',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#2563EB',
          'line-width': 5,
        },
      },
      {
        id: 'test-route-casing',
        type: 'line',
        source: 'test-route',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#FFFFFF', 'line-width': 8, 'line-opacity': 0.95 },
      },
      {
        id: 'test-route-line',
        type: 'line',
        source: 'test-route',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': [
            'case',
            ['boolean', ['get', 'usesManual'], false],
            '#D97706',
            '#10B981',
          ],
          'line-width': 4.5,
        },
      },
      {
        id: 'nodes-circle',
        type: 'circle',
        source: 'nodes',
        paint: {
          'circle-radius': [
            'case',
            ['boolean', ['get', 'selected'], false],
            7.5,
            ['==', ['get', 'type'], 'entrance'],
            6,
            4.5,
          ],
          'circle-color': [
            'case',
            ['boolean', ['get', 'selected'], false],
            '#2563EB',
            ['==', ['get', 'type'], 'entrance'],
            '#10B981',
            '#FFFFFF',
          ],
          'circle-stroke-width': 2,
          'circle-stroke-color': [
            'case',
            ['boolean', ['get', 'selected'], false],
            '#FFFFFF',
            ['==', ['get', 'type'], 'entrance'],
            '#FFFFFF',
            '#1E293B',
          ],
        },
      },
      {
        id: 'draft-poly-fill',
        type: 'fill',
        source: 'draft-poly',
        paint: { 'fill-color': '#10B981', 'fill-opacity': 0.22 },
      },
      {
        id: 'draft-line-stroke',
        type: 'line',
        source: 'draft-line',
        paint: {
          'line-color': '#059669',
          'line-width': 2.5,
          'line-dasharray': [2, 1.5],
        },
      },
      {
        id: 'draft-points-circle',
        type: 'circle',
        source: 'draft-points',
        paint: {
          'circle-radius': ['case', ['boolean', ['get', 'first'], false], 6.5, 4.5],
          'circle-color': ['case', ['boolean', ['get', 'first'], false], '#059669', '#FFFFFF'],
          'circle-stroke-width': 2,
          'circle-stroke-color': '#059669',
        },
      },
    ],
  };
}

export function AdminMap({
  buildingsGeoJSON,
  buildings,
  paths,
  tool,
  selection,
  visibility,
  draftBuildingVertices,
  draftPathPoints,
  testRoute,
  focusTarget,
  onSelect,
  onAddBuildingVertex,
  onFinishBuildingDraft,
  onCancelDraft,
  onUpdateBuildingRing,
  onMoveBuilding,
  onAddPathPoint,
  onFinishPathDraft,
  onMoveNode,
  onSetEntrance,
  onTestRoutePickBuilding,
}: AdminMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const [cursorCoord, setCursorCoord] = useState<LngLat | null>(null);

  // Refs for latest props inside MapLibre event handlers
  const toolRef = useRef(tool);
  toolRef.current = tool;
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const draftBuildingRef = useRef(draftBuildingVertices);
  draftBuildingRef.current = draftBuildingVertices;
  const buildingsGeoRef = useRef(buildingsGeoJSON);
  buildingsGeoRef.current = buildingsGeoJSON;

  const cbRef = useRef({
    onSelect,
    onAddBuildingVertex,
    onFinishBuildingDraft,
    onUpdateBuildingRing,
    onMoveBuilding,
    onAddPathPoint,
    onFinishPathDraft,
    onMoveNode,
    onSetEntrance,
    onTestRoutePickBuilding,
  });
  cbRef.current = {
    onSelect,
    onAddBuildingVertex,
    onFinishBuildingDraft,
    onUpdateBuildingRing,
    onMoveBuilding,
    onAddPathPoint,
    onFinishPathDraft,
    onMoveNode,
    onSetEntrance,
    onTestRoutePickBuilding,
  };

  // Shift+drag building move state
  const dragMoveRef = useRef<{
    buildingId: string;
    lastLngLat: LngLat;
  } | null>(null);

  const style = useMemo(() => createEditorMapStyle(), []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const map = new maplibregl.Map({
      container: el,
      style,
      center: CAMPUS_CENTER,
      zoom: INITIAL_ZOOM,
      minZoom: MIN_ZOOM,
      maxZoom: MAX_ZOOM + 1,
      pitch: 0,
      maxPitch: 0,
      bearing: 0,
      dragRotate: false,
      pitchWithRotate: false,
      attributionControl: false,
    });

    mapRef.current = map;

    map.on('load', () => {
      setMapReady(true);
      const bounds = computeCampusBounds(buildings, DEMO_USER_POSITION);
      map.fitBounds(bounds, { padding: 52, maxZoom: 18, duration: 0 });
    });

    map.on('mousemove', (e) => {
      const coord: LngLat = [
        Number(e.lngLat.lng.toFixed(7)),
        Number(e.lngLat.lat.toFixed(7)),
      ];
      setCursorCoord(coord);

      if (dragMoveRef.current) {
        const dLng = coord[0] - dragMoveRef.current.lastLngLat[0];
        const dLat = coord[1] - dragMoveRef.current.lastLngLat[1];
        if (Math.abs(dLng) > 1e-8 || Math.abs(dLat) > 1e-8) {
          dragMoveRef.current.lastLngLat = coord;
          cbRef.current.onMoveBuilding(dragMoveRef.current.buildingId, dLng, dLat);
        }
      }
    });

    map.on('mousedown', (e) => {
      if (toolRef.current !== 'edit_building') return;
      if (!e.originalEvent.shiftKey) return;
      const sel = selectionRef.current;
      if (!sel || sel.type !== 'building') return;
      const hits = map.queryRenderedFeatures(e.point, {
        layers: ['buildings-fill'],
      });
      const hitSelected = hits.some((f) => f.properties?.id === sel.id);
      if (!hitSelected) return;

      e.preventDefault();
      map.dragPan.disable();
      dragMoveRef.current = {
        buildingId: sel.id,
        lastLngLat: [e.lngLat.lng, e.lngLat.lat],
      };
    });

    const stopBuildingDrag = () => {
      if (dragMoveRef.current) {
        dragMoveRef.current = null;
        map.dragPan.enable();
      }
    };
    map.on('mouseup', stopBuildingDrag);
    window.addEventListener('mouseup', stopBuildingDrag);

    map.on('click', (e) => {
      const coord: LngLat = [
        Number(e.lngLat.lng.toFixed(7)),
        Number(e.lngLat.lat.toFixed(7)),
      ];
      const activeTool = toolRef.current;

      if (activeTool === 'draw_building') {
        const verts = draftBuildingRef.current;
        if (verts.length >= 3) {
          const firstPx = map.project(verts[0]);
          const distPx = Math.hypot(
            firstPx.x - e.point.x,
            firstPx.y - e.point.y
          );
          if (distPx <= 14) {
            cbRef.current.onFinishBuildingDraft();
            return;
          }
        }
        cbRef.current.onAddBuildingVertex(coord);
        return;
      }

      if (activeTool === 'draw_path') {
        cbRef.current.onAddPathPoint(coord);
        return;
      }

      if (activeTool === 'set_entrance') {
        cbRef.current.onSetEntrance(coord);
        return;
      }

      if (activeTool === 'test_route') {
        const bHits = map.queryRenderedFeatures(e.point, {
          layers: ['buildings-fill'],
        });
        if (bHits.length > 0 && bHits[0].properties?.id) {
          cbRef.current.onTestRoutePickBuilding(String(bHits[0].properties.id));
        }
        return;
      }

      // Select / edit_building / edit_path: hit-test priority nodes -> edges -> buildings
      const nodeHits = map.queryRenderedFeatures(e.point, {
        layers: ['nodes-circle'],
      });
      if (nodeHits.length > 0 && nodeHits[0].properties?.id) {
        cbRef.current.onSelect({
          type: 'node',
          id: String(nodeHits[0].properties.id),
        });
        return;
      }

      const edgeHits = map.queryRenderedFeatures(e.point, {
        layers: ['edges-regular-hit', 'edges-manual-hit'],
      });
      if (edgeHits.length > 0 && edgeHits[0].properties?.edgeKey) {
        cbRef.current.onSelect({
          type: 'edge',
          key: String(edgeHits[0].properties.edgeKey),
        });
        return;
      }

      const buildingHits = map.queryRenderedFeatures(e.point, {
        layers: ['buildings-fill'],
      });
      if (buildingHits.length > 0 && buildingHits[0].properties?.id) {
        cbRef.current.onSelect({
          type: 'building',
          id: String(buildingHits[0].properties.id),
        });
        return;
      }

      if (activeTool === 'select') {
        cbRef.current.onSelect(null);
      }
    });

    map.on('dblclick', (e) => {
      if (toolRef.current === 'draw_path') {
        e.preventDefault();
        cbRef.current.onFinishPathDraft();
      } else if (
        toolRef.current === 'draw_building' &&
        draftBuildingRef.current.length >= 3
      ) {
        e.preventDefault();
        cbRef.current.onFinishBuildingDraft();
      }
    });

    const ro = new ResizeObserver(() => map.resize());
    ro.observe(el);

    return () => {
      window.removeEventListener('mouseup', stopBuildingDrag);
      ro.disconnect();
      map.remove();
      mapRef.current = null;
      setMapReady(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [style]);

  // Cursor style
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const crosshair =
      tool === 'draw_building' ||
      tool === 'draw_path' ||
      tool === 'set_entrance';
    map.getCanvas().style.cursor = crosshair ? 'crosshair' : '';
  }, [tool, mapReady]);

  // Sync buildings GeoJSON source + selected building filter
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const src = map.getSource('buildings') as maplibregl.GeoJSONSource | undefined;
    src?.setData(buildingsGeoJSON as unknown as GeoJSON.FeatureCollection);

    const selBuildingId = selection?.type === 'building' ? selection.id : '';
    map.setFilter('buildings-selected-fill', ['==', ['get', 'id'], selBuildingId]);
    map.setFilter('buildings-selected-outline', ['==', ['get', 'id'], selBuildingId]);
  }, [buildingsGeoJSON, selection, mapReady]);

  // Sync paths (edges + nodes) GeoJSON sources
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    const nodeById = new Map(paths.nodes.map((n) => [n.id, n]));
    const regularFeatures: GeoJSON.Feature[] = [];
    const manualFeatures: GeoJSON.Feature[] = [];
    const selectedEdgeFeatures: GeoJSON.Feature[] = [];

    const selEdgeKey = selection?.type === 'edge' ? selection.key : null;

    for (const e of paths.edges) {
      const a = nodeById.get(e.from);
      const b = nodeById.get(e.to);
      if (!a || !b) continue;
      const k = edgeKey(e.from, e.to);
      const feat: GeoJSON.Feature = {
        type: 'Feature',
        properties: { edgeKey: k, from: e.from, to: e.to, meters: e.meters },
        geometry: { type: 'LineString', coordinates: [a.coord, b.coord] },
      };
      if (e.manual) manualFeatures.push(feat);
      else regularFeatures.push(feat);
      if (selEdgeKey && k === selEdgeKey) {
        selectedEdgeFeatures.push(feat);
      }
    }

    const selNodeId = selection?.type === 'node' ? selection.id : null;
    const nodeFeatures: GeoJSON.Feature[] = paths.nodes.map((n) => ({
      type: 'Feature',
      properties: {
        id: n.id,
        type: n.type,
        selected: selNodeId === n.id,
      },
      geometry: { type: 'Point', coordinates: n.coord },
    }));

    (map.getSource('edges-regular') as maplibregl.GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: regularFeatures,
    });
    (map.getSource('edges-manual') as maplibregl.GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: manualFeatures,
    });
    (map.getSource('edges-selected') as maplibregl.GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: selectedEdgeFeatures,
    });
    (map.getSource('nodes') as maplibregl.GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: nodeFeatures,
    });
  }, [paths, selection, mapReady]);

  // Visibility toggles
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const setVis = (layerId: string, visible: boolean) => {
      if (map.getLayer(layerId)) {
        map.setLayoutProperty(layerId, 'visibility', visible ? 'visible' : 'none');
      }
    };
    setVis('context-fill', visibility.context);
    setVis('context-line', visibility.context);
    setVis('nodes-circle', visibility.nodes);
    setVis('edges-regular-hit', visibility.edges);
    setVis('edges-manual-hit', visibility.edges);
    setVis('edges-regular-casing', visibility.edges);
    setVis('edges-regular-line', visibility.edges);
    setVis('edges-manual-line', visibility.edges);
    setVis('edges-selected-line', visibility.edges);
  }, [visibility, mapReady]);

  // Test route overlay
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const src = map.getSource('test-route') as maplibregl.GeoJSONSource | undefined;
    if (testRoute && testRoute.coords.length >= 2) {
      src?.setData({
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: { usesManual: testRoute.usesManual },
            geometry: { type: 'LineString', coordinates: testRoute.coords },
          },
        ],
      });
    } else {
      src?.setData({ type: 'FeatureCollection', features: [] });
    }
  }, [testRoute, mapReady]);

  // Draft building / path preview overlay
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    const polySrc = map.getSource('draft-poly') as maplibregl.GeoJSONSource | undefined;
    const lineSrc = map.getSource('draft-line') as maplibregl.GeoJSONSource | undefined;
    const ptsSrc = map.getSource('draft-points') as maplibregl.GeoJSONSource | undefined;

    if (tool === 'draw_building' && draftBuildingVertices.length > 0) {
      const previewPts = cursorCoord
        ? [...draftBuildingVertices, cursorCoord]
        : draftBuildingVertices;
      if (previewPts.length >= 3) {
        polySrc?.setData({
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              properties: {},
              geometry: {
                type: 'Polygon',
                coordinates: [ensureClosedRing(previewPts)],
              },
            },
          ],
        });
      } else {
        polySrc?.setData({ type: 'FeatureCollection', features: [] });
      }
      lineSrc?.setData({
        type: 'FeatureCollection',
        features:
          previewPts.length >= 2
            ? [
                {
                  type: 'Feature',
                  properties: {},
                  geometry: {
                    type: 'LineString',
                    coordinates:
                      previewPts.length >= 3
                        ? [...previewPts, previewPts[0]]
                        : previewPts,
                  },
                },
              ]
            : [],
      });
      ptsSrc?.setData({
        type: 'FeatureCollection',
        features: draftBuildingVertices.map((c, idx) => ({
          type: 'Feature',
          properties: { first: idx === 0 },
          geometry: { type: 'Point', coordinates: c },
        })),
      });
    } else if (tool === 'draw_path' && draftPathPoints.length > 0) {
      polySrc?.setData({ type: 'FeatureCollection', features: [] });
      const previewPts = cursorCoord
        ? [...draftPathPoints, cursorCoord]
        : draftPathPoints;
      lineSrc?.setData({
        type: 'FeatureCollection',
        features:
          previewPts.length >= 2
            ? [
                {
                  type: 'Feature',
                  properties: {},
                  geometry: { type: 'LineString', coordinates: previewPts },
                },
              ]
            : [],
      });
      ptsSrc?.setData({
        type: 'FeatureCollection',
        features: draftPathPoints.map((c, idx) => ({
          type: 'Feature',
          properties: { first: idx === 0 },
          geometry: { type: 'Point', coordinates: c },
        })),
      });
    } else {
      polySrc?.setData({ type: 'FeatureCollection', features: [] });
      lineSrc?.setData({ type: 'FeatureCollection', features: [] });
      ptsSrc?.setData({ type: 'FeatureCollection', features: [] });
    }
  }, [tool, draftBuildingVertices, draftPathPoints, cursorCoord, mapReady]);

  // Focus camera when "Go to" or list item is triggered
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !focusTarget) return;
    map.easeTo({
      center: focusTarget.coord,
      zoom: Math.max(map.getZoom(), 18),
      duration: 380,
    });
  }, [focusTarget, mapReady]);

  // Building shortName labels (HTML markers, zero external glyphs)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !visibility.labels) return;

    const markers: maplibregl.Marker[] = [];
    for (const b of buildings) {
      const el = document.createElement('div');
      el.className =
        'pointer-events-none select-none rounded-full bg-white/90 px-2 py-0.5 text-[11px] font-bold text-[#14201C] shadow-sm border border-[#D4DFDA]';
      el.textContent = b.shortName;
      const m = new maplibregl.Marker({ element: el, anchor: 'center' })
        .setLngLat(b.centroid)
        .addTo(map);
      markers.push(m);
    }
    return () => {
      for (const m of markers) m.remove();
    };
  }, [buildings, visibility.labels, mapReady]);

  // Draggable vertex + midpoint handles in edit_building mode
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || tool !== 'edit_building') return;
    if (!selection || selection.type !== 'building') return;

    const feat = buildingsGeoJSON.features.find(
      (f) => f.properties.id === selection.id
    );
    if (!feat) return;

    const openVerts = openRingVertices(feat.geometry.coordinates[0] ?? []);
    const markers: maplibregl.Marker[] = [];

    openVerts.forEach((coord, idx) => {
      // Vertex handle (draggable, right-click to delete if >= 4 vertices)
      const handle = document.createElement('div');
      handle.title =
        openVerts.length > 3
          ? 'Drag to move vertex • Right-click to delete'
          : 'Drag to move vertex (min 3 vertices)';
      handle.className =
        'h-3.5 w-3.5 cursor-grab rounded-full border-2 border-[#059669] bg-white shadow-sm hover:scale-125 transition-transform';
      handle.addEventListener('contextmenu', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (openVerts.length <= 3) return;
        const next = openVerts.filter((_, i) => i !== idx);
        cbRef.current.onUpdateBuildingRing(selection.id, ensureClosedRing(next));
      });

      const vm = new maplibregl.Marker({
        element: handle,
        draggable: true,
        anchor: 'center',
      })
        .setLngLat(coord)
        .addTo(map);

      vm.on('dragend', () => {
        const pos = vm.getLngLat();
        const next = [...openVerts];
        next[idx] = [Number(pos.lng.toFixed(7)), Number(pos.lat.toFixed(7))];
        cbRef.current.onUpdateBuildingRing(selection.id, ensureClosedRing(next));
      });
      markers.push(vm);

      // Midpoint handle to insert a new vertex
      const nextCoord = openVerts[(idx + 1) % openVerts.length];
      const midCoord: LngLat = [
        Number(((coord[0] + nextCoord[0]) / 2).toFixed(7)),
        Number(((coord[1] + nextCoord[1]) / 2).toFixed(7)),
      ];
      const midEl = document.createElement('button');
      midEl.type = 'button';
      midEl.title = 'Click to add vertex';
      midEl.textContent = '+';
      midEl.className =
        'flex h-4 w-4 items-center justify-center rounded-full border border-[#059669] bg-[#ECFDF5] text-[10px] font-bold text-[#059669] opacity-85 hover:opacity-100 hover:scale-110 transition-all';
      midEl.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const next = [
          ...openVerts.slice(0, idx + 1),
          midCoord,
          ...openVerts.slice(idx + 1),
        ];
        cbRef.current.onUpdateBuildingRing(selection.id, ensureClosedRing(next));
      });
      const mm = new maplibregl.Marker({ element: midEl, anchor: 'center' })
        .setLngLat(midCoord)
        .addTo(map);
      markers.push(mm);
    });

    return () => {
      for (const m of markers) m.remove();
    };
  }, [tool, selection, buildingsGeoJSON, mapReady]);

  // Draggable node handles in edit_path mode
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || tool !== 'edit_path' || !visibility.nodes) return;

    const markers: maplibregl.Marker[] = [];
    for (const node of paths.nodes) {
      const isSelected = selection?.type === 'node' && selection.id === node.id;
      const el = document.createElement('div');
      el.title = `Drag to move ${node.id} (${node.type})`;
      el.className = `h-4 w-4 cursor-grab rounded-full border-2 shadow-sm ${
        isSelected
          ? 'border-white bg-[#2563EB] scale-125'
          : node.type === 'entrance'
            ? 'border-white bg-[#10B981]'
            : 'border-[#1E293B] bg-white'
      }`;
      el.addEventListener('click', (ev) => {
        ev.stopPropagation();
        cbRef.current.onSelect({ type: 'node', id: node.id });
      });

      const m = new maplibregl.Marker({
        element: el,
        draggable: true,
        anchor: 'center',
      })
        .setLngLat(node.coord)
        .addTo(map);

      m.on('dragend', () => {
        const pos = m.getLngLat();
        cbRef.current.onMoveNode(node.id, [
          Number(pos.lng.toFixed(7)),
          Number(pos.lat.toFixed(7)),
        ]);
      });
      markers.push(m);
    }

    return () => {
      for (const m of markers) m.remove();
    };
  }, [tool, paths.nodes, selection, visibility.nodes, mapReady]);

  // Live area calculation when drawing a building
  const liveDraftAreaM2 = useMemo(() => {
    if (tool !== 'draw_building') return null;
    const pts =
      cursorCoord && draftBuildingVertices.length >= 2
        ? [...draftBuildingVertices, cursorCoord]
        : draftBuildingVertices;
    if (pts.length < 3) return 0;
    return Math.round(polygonAreaM2(pts));
  }, [tool, draftBuildingVertices, cursorCoord]);

  const hudHint = useMemo(() => {
    switch (tool) {
      case 'draw_building':
        return draftBuildingVertices.length < 3
          ? `Click map to place building corners (${draftBuildingVertices.length}/3 min) • Esc to cancel`
          : `Click first corner or press Enter to finish • Area: ${liveDraftAreaM2 ?? 0} m²`;
      case 'edit_building':
        return selection?.type === 'building'
          ? 'Drag corners • Click + to add corner • Right-click corner to delete • Shift+drag building to move'
          : 'Click a building to edit its corners or move it';
      case 'draw_path':
        return draftPathPoints.length < 2
          ? 'Click to draw walking path (snaps within 3 m & splits edges) • Esc to cancel'
          : `${draftPathPoints.length} points • Double-click or press Enter to finish`;
      case 'edit_path':
        return 'Drag any node to move it • Click a node or edge to inspect, merge, toggle estimated, or delete';
      case 'set_entrance':
        return 'Click near the selected building to place & connect its entrance';
      case 'test_route':
        return 'Click two buildings on the map (or choose in the inspector) to test Dijkstra route';
      default:
        return null;
    }
  }, [tool, draftBuildingVertices.length, liveDraftAreaM2, selection, draftPathPoints.length]);

  return (
    <div className="relative h-full w-full">
      <div ref={containerRef} className="h-full w-full" />

      {hudHint && (
        <div className="pointer-events-none absolute inset-x-0 top-3 z-10 flex flex-wrap items-center justify-center gap-2 px-3">
          <span className="rounded-full bg-[#1E2A3A] px-4 py-1.5 text-xs font-semibold text-white shadow-soft">
            {hudHint}
          </span>
          {tool === 'draw_building' && draftBuildingVertices.length >= 3 && (
            <button
              type="button"
              onClick={onFinishBuildingDraft}
              className="pointer-events-auto rounded-full bg-primary px-3.5 py-1.5 text-xs font-bold text-[#14201C] shadow-soft hover:bg-[#25be89]"
            >
              Finish ({liveDraftAreaM2 ?? 0} m²)
            </button>
          )}
          {tool === 'draw_path' && draftPathPoints.length >= 2 && (
            <button
              type="button"
              onClick={onFinishPathDraft}
              className="pointer-events-auto rounded-full bg-primary px-3.5 py-1.5 text-xs font-bold text-[#14201C] shadow-soft hover:bg-[#25be89]"
            >
              Finish path
            </button>
          )}
          {((tool === 'draw_building' && draftBuildingVertices.length > 0) ||
            (tool === 'draw_path' && draftPathPoints.length > 0)) && (
            <button
              type="button"
              onClick={onCancelDraft}
              className="pointer-events-auto rounded-full bg-white px-3 py-1.5 text-xs font-bold text-[#1E2A3A] shadow-soft hover:bg-[#F1F5F9]"
            >
              Cancel
            </button>
          )}
        </div>
      )}

      <div className="pointer-events-none absolute bottom-3 right-3 rounded-full bg-white/90 px-2.5 py-1 text-[11px] font-medium text-muted shadow-soft-sm">
        © OpenStreetMap contributors
      </div>
    </div>
  );
}
