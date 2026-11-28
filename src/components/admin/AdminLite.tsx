/**
 * Local Map Editor — Extended Admin Lite for campus staff.
 *
 * HONESTY & SECURITY NOTE:
 * Local map editor. No login. Changes stay in this browser until you export.
 * No backend, no accounts, no analytics, no network calls.
 * Gated behind VITE_ENABLE_ADMIN=true (default false) so public builds
 * contain zero admin/editor code.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Building2,
  CheckCircle2,
  ChevronDown,
  DoorOpen,
  Download,
  Eye,
  FileJson,
  FileText,
  GitCommitHorizontal,
  Layers,
  Merge,
  MousePointer2,
  Move,
  Package,
  PenTool,
  Plus,
  Redo2,
  RotateCcw,
  Route,
  ShieldAlert,
  Trash2,
  Undo2,
  Upload,
  Waypoints,
  X,
} from 'lucide-react';
import buildingsRaw from '../../data/buildings.geojson?raw';
import buildingInfoData from '../../data/buildingInfo.json';
import pathsData from '../../data/paths.json';
import { extractBuildings, formatFloorLabel } from '../../lib/geo';
import { notifyCampusDataChanged } from '../../lib/campusData';
import {
  addPathPolyline,
  createNewBuildingFeature,
  deleteBuildingCompletely,
  deleteGraphEdge,
  deleteGraphNode,
  diffMapEditorStates,
  edgeKey,
  generateNewBuildingId,
  isSelfIntersectingPolygon,
  mergeGraphNodes,
  moveGraphNode,
  polygonAreaM2,
  recomputeGraphMetrics,
  serializeBuildingsGeoJSON,
  serializePathsJSON,
  setBuildingEntranceOnGraph,
  toggleEdgeManual,
  translateBuildingPolygon,
  type MapEditorDiffSummary,
} from '../../lib/mapEditorGeo';
import { buildGraph, dijkstra } from '../../lib/routing';
import {
  ALLOWED_CATEGORIES,
  generateMapEditorReportMd,
  runGraphChecks,
  serializeBuildingInfo,
  validateImportShape,
  validateMapEditorState,
  type ValidationIssue,
} from '../../lib/validate';
import type {
  BuildingCategory,
  BuildingInfoEntry,
  BuildingInfoMap,
  BuildingsGeoJSON,
  LngLat,
  PathsGraph,
} from '../../types';
import { BuildingCard } from '../BuildingCard';
import {
  AdminMap,
  type EditorSelection,
  type EditorTool,
  type EditorVisibility,
  type TestRouteOverlay,
} from './AdminMap';
import { AdminValidationPanel } from './AdminValidationPanel';

const LS_EDITOR_KEY = 'titiktemu_map_editor_v1';
const MAX_HISTORY = 60; // >= 50 undo/redo steps

const ORIGINAL_BUILDINGS = JSON.parse(buildingsRaw) as BuildingsGeoJSON;
const ORIGINAL_PATHS = recomputeGraphMetrics(pathsData as unknown as PathsGraph);
const ORIGINAL_INFO = buildingInfoData as unknown as BuildingInfoMap;

interface MapEditorState {
  buildings: BuildingsGeoJSON;
  paths: PathsGraph;
  info: BuildingInfoMap;
}

function cloneState(s: MapEditorState): MapEditorState {
  return JSON.parse(JSON.stringify(s)) as MapEditorState;
}

function createOriginalState(): MapEditorState {
  return cloneState({
    buildings: ORIGINAL_BUILDINGS,
    paths: ORIGINAL_PATHS,
    info: ORIGINAL_INFO,
  });
}

interface PersistedDraft {
  version: 1;
  state: MapEditorState;
  usedBuildingIds: string[];
}

function loadPersistedDraft(): {
  state: MapEditorState;
  usedBuildingIds: string[];
} {
  const defaultIds = ORIGINAL_BUILDINGS.features.map((f) => f.properties.id);
  try {
    const raw = window.localStorage.getItem(LS_EDITOR_KEY);
    if (!raw) return { state: createOriginalState(), usedBuildingIds: defaultIds };
    const parsed = JSON.parse(raw) as Partial<PersistedDraft>;
    if (
      parsed.version === 1 &&
      parsed.state?.buildings?.type === 'FeatureCollection' &&
      Array.isArray(parsed.state.buildings.features) &&
      Array.isArray(parsed.state.paths?.nodes) &&
      Array.isArray(parsed.state.paths?.edges) &&
      parsed.state.info &&
      typeof parsed.state.info === 'object'
    ) {
      const ids = Array.isArray(parsed.usedBuildingIds)
        ? parsed.usedBuildingIds
        : defaultIds;
      return {
        state: {
          buildings: parsed.state.buildings,
          paths: recomputeGraphMetrics(parsed.state.paths),
          info: parsed.state.info,
        },
        usedBuildingIds: Array.from(
          new Set([
            ...defaultIds,
            ...ids,
            ...parsed.state.buildings.features.map((f) => f.properties.id),
          ])
        ),
      };
    }
  } catch {
    // Fallback to original data
  }
  return { state: createOriginalState(), usedBuildingIds: defaultIds };
}

function downloadTextFile(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

type InspectorTab = 'inspect' | 'preview' | 'validate';

export default function AdminLite() {
  const initial = useMemo(() => loadPersistedDraft(), []);
  const [editorState, setEditorState] = useState<MapEditorState>(initial.state);
  const [usedBuildingIds, setUsedBuildingIds] = useState<string[]>(
    initial.usedBuildingIds
  );
  const [historyPast, setHistoryPast] = useState<MapEditorState[]>([]);
  const [historyFuture, setHistoryFuture] = useState<MapEditorState[]>([]);
  const [exportedSnapshot, setExportedSnapshot] = useState<string>(() =>
    JSON.stringify(initial.state)
  );

  // Tool & interaction states
  const [tool, setTool] = useState<EditorTool>('select');
  const [selection, setSelection] = useState<EditorSelection>(() =>
    initial.state.buildings.features[0]
      ? { type: 'building', id: initial.state.buildings.features[0].properties.id }
      : null
  );
  const [visibility, setVisibility] = useState<EditorVisibility>({
    context: true,
    nodes: true,
    edges: true,
    labels: true,
  });
  const [draftBuildingVertices, setDraftBuildingVertices] = useState<LngLat[]>([]);
  const [draftPathPoints, setDraftPathPoints] = useState<LngLat[]>([]);
  const [focusTarget, setFocusTarget] = useState<{
    coord: LngLat;
    seq: number;
  } | null>(null);

  // Inspector UI states
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('inspect');
  const [activeFloor, setActiveFloor] = useState<string>('1');
  const [newRoomName, setNewRoomName] = useState('');
  const [mergeTargetNodeId, setMergeTargetNodeId] = useState<string>('');
  const [lastEntranceNotice, setLastEntranceNotice] = useState<{
    distanceM: number;
    warnOver20m: boolean;
  } | null>(null);

  // Test route states
  const [routeFromId, setRouteFromId] = useState<string>(
    () => initial.state.buildings.features[0]?.properties.id ?? ''
  );
  const [routeToId, setRouteToId] = useState<string>(
    () => initial.state.buildings.features[1]?.properties.id ?? ''
  );

  // Menus & Modals
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [confirmAction, setConfirmAction] = useState<
    | null
    | { kind: 'delete_building'; buildingId: string; name: string }
    | { kind: 'reset_building'; buildingId: string; name: string }
    | { kind: 'reset_all' }
  >(null);
  const [pendingImport, setPendingImport] = useState<{
    nextState: MapEditorState;
    diff: MapEditorDiffSummary;
    sourceLabel: string;
  } | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [pendingNewBuilding, setPendingNewBuilding] = useState<{
    ring: LngLat[];
    areaM2: number;
    selfIntersecting: boolean;
    name: string;
    shortName: string;
    category: BuildingCategory;
    floors: number;
    hours: string;
    description: string;
    autoConnectEntrance: boolean;
  } | null>(null);
  const [editorToast, setEditorToast] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Derived public-compatible buildings list + routing graph
  const buildings = useMemo(
    () => extractBuildings(editorState.buildings, editorState.info),
    [editorState.buildings, editorState.info]
  );

  const routingGraph = useMemo(
    () => buildGraph(editorState.paths),
    [editorState.paths]
  );

  const originalState = useMemo(() => createOriginalState(), []);
  const diffFromOriginal = useMemo(
    () => diffMapEditorStates(originalState, editorState),
    [originalState, editorState]
  );

  const hasUnexportedChanges = useMemo(
    () => JSON.stringify(editorState) !== exportedSnapshot,
    [editorState, exportedSnapshot]
  );

  // Validation & Graph Checks
  const validation = useMemo(
    () =>
      validateMapEditorState(
        editorState.buildings,
        editorState.paths,
        editorState.info
      ),
    [editorState.buildings, editorState.paths, editorState.info]
  );

  const graphChecks = useMemo(
    () => runGraphChecks(buildings, editorState.paths, routingGraph),
    [buildings, editorState.paths, routingGraph]
  );

  // Persist to localStorage and notify the main campus map
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        const payload: PersistedDraft = {
          version: 1,
          state: editorState,
          usedBuildingIds,
        };
        window.localStorage.setItem(LS_EDITOR_KEY, JSON.stringify(payload));
        notifyCampusDataChanged();
      } catch {
        // Ignore storage quota errors
      }
    }, 150);
    return () => window.clearTimeout(timer);
  }, [editorState, usedBuildingIds]);

  useEffect(() => {
    if (!editorToast) return;
    const t = window.setTimeout(() => setEditorToast(null), 4500);
    return () => window.clearTimeout(t);
  }, [editorToast]);

  // Warn before closing tab if unexported changes exist
  useEffect(() => {
    if (!hasUnexportedChanges) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [hasUnexportedChanges]);

  // History helpers (at least 50 steps)
  const commitState = useCallback((next: MapEditorState) => {
    setEditorState((prev) => {
      setHistoryPast((past) => [...past.slice(-(MAX_HISTORY - 1)), prev]);
      setHistoryFuture([]);
      return next;
    });
  }, []);

  const handleUndo = useCallback(() => {
    setHistoryPast((past) => {
      if (past.length === 0) return past;
      const previous = past[past.length - 1];
      setEditorState((curr) => {
        setHistoryFuture((fut) => [curr, ...fut.slice(0, MAX_HISTORY - 1)]);
        return previous;
      });
      return past.slice(0, -1);
    });
  }, []);

  const handleRedo = useCallback(() => {
    setHistoryFuture((fut) => {
      if (fut.length === 0) return fut;
      const next = fut[0];
      setEditorState((curr) => {
        setHistoryPast((past) => [...past.slice(-(MAX_HISTORY - 1)), curr]);
        return next;
      });
      return fut.slice(1);
    });
  }, []);

  const focusCoord = useCallback((coord: LngLat) => {
    setFocusTarget((prev) => ({ coord, seq: (prev?.seq ?? 0) + 1 }));
  }, []);

  // Selected entities
  const selectedBuildingId =
    selection?.type === 'building' ? selection.id : null;
  const selectedBuilding = useMemo(
    () =>
      selectedBuildingId
        ? buildings.find((b) => b.id === selectedBuildingId) ?? null
        : null,
    [buildings, selectedBuildingId]
  );
  const selectedBuildingFeature = useMemo(
    () =>
      selectedBuildingId
        ? editorState.buildings.features.find(
            (f) => f.properties.id === selectedBuildingId
          ) ?? null
        : null,
    [editorState.buildings.features, selectedBuildingId]
  );

  const selectedEntry: BuildingInfoEntry = useMemo(() => {
    if (!selectedBuildingId) {
      return {
        category: null,
        floorsOverride: 1,
        hours: null,
        description: null,
        photo: null,
        entranceOverride: null,
        verified: false,
        rooms: {},
      };
    }
    return (
      editorState.info[selectedBuildingId] ?? {
        category: selectedBuildingFeature?.properties.category ?? null,
        floorsOverride: selectedBuildingFeature?.properties.floors ?? 1,
        hours: selectedBuildingFeature?.properties.hours ?? null,
        description: selectedBuildingFeature?.properties.description ?? null,
        photo: selectedBuildingFeature?.properties.photo ?? null,
        entranceOverride: null,
        verified: false,
        rooms: {},
      }
    );
  }, [editorState.info, selectedBuildingFeature, selectedBuildingId]);

  const selectedNode = useMemo(
    () =>
      selection?.type === 'node'
        ? editorState.paths.nodes.find((n) => n.id === selection.id) ?? null
        : null,
    [editorState.paths.nodes, selection]
  );

  const selectedEdge = useMemo(
    () =>
      selection?.type === 'edge'
        ? editorState.paths.edges.find(
            (e) => edgeKey(e.from, e.to) === selection.key
          ) ?? null
        : null,
    [editorState.paths.edges, selection]
  );

  // Building field mutations (sync both buildings.geojson properties and buildingInfo.json)
  function updateSelectedBuildingProps(
    propPatch: Partial<BuildingsGeoJSON['features'][number]['properties']>,
    infoPatch?: Partial<BuildingInfoEntry>
  ) {
    if (!selectedBuildingId) return;
    const next = cloneState(editorState);
    const feat = next.buildings.features.find(
      (f) => f.properties.id === selectedBuildingId
    );
    if (!feat) return;
    Object.assign(feat.properties, propPatch);
    if (propPatch.floors !== undefined && propPatch.floors !== null) {
      feat.properties.heightM = Number((propPatch.floors * 3.5).toFixed(1));
    }
    if (infoPatch) {
      next.info[selectedBuildingId] = {
        ...selectedEntry,
        ...infoPatch,
      };
    }
    commitState(next);
  }

  function updateSelectedEntry(patch: Partial<BuildingInfoEntry>) {
    if (!selectedBuildingId) return;
    const next = cloneState(editorState);
    next.info[selectedBuildingId] = {
      ...selectedEntry,
      ...patch,
    };
    const feat = next.buildings.features.find(
      (f) => f.properties.id === selectedBuildingId
    );
    if (feat) {
      if (patch.category !== undefined) feat.properties.category = patch.category;
      if (patch.floorsOverride !== undefined && patch.floorsOverride !== null) {
        feat.properties.floors = patch.floorsOverride;
        feat.properties.heightM = Number(
          (patch.floorsOverride * 3.5).toFixed(1)
        );
      }
      if (patch.hours !== undefined) feat.properties.hours = patch.hours;
      if (patch.description !== undefined)
        feat.properties.description = patch.description;
      if (patch.photo !== undefined) feat.properties.photo = patch.photo;
    }
    commitState(next);
  }

  // Drawing building handlers: open the New Building form modal on finish
  const handleFinishBuildingDraft = useCallback(() => {
    if (draftBuildingVertices.length < 3) return;
    const areaM2 = Math.round(polygonAreaM2(draftBuildingVertices));
    const selfIntersecting = isSelfIntersectingPolygon(draftBuildingVertices);
    const nextNum = editorState.buildings.features.length + 1;
    setPendingNewBuilding({
      ring: [...draftBuildingVertices],
      areaM2,
      selfIntersecting,
      name: `Gedung Baru ${nextNum}`,
      shortName: `GB${nextNum}`,
      category: 'faculty',
      floors: 4,
      hours: '07:00-18:00',
      description: '',
      autoConnectEntrance: true,
    });
  }, [draftBuildingVertices, editorState.buildings.features.length]);

  const handleConfirmNewBuilding = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      if (!pendingNewBuilding) return;
      const allIds = Array.from(
        new Set([
          ...usedBuildingIds,
          ...editorState.buildings.features.map((f) => f.properties.id),
        ])
      );
      const newId = generateNewBuildingId(allIds);
      const trimmedName = pendingNewBuilding.name.trim() || `Building ${newId}`;
      const trimmedShort =
        pendingNewBuilding.shortName.trim() ||
        trimmedName.slice(0, 6).toUpperCase();
      const floors = Math.max(1, Math.min(60, Math.round(pendingNewBuilding.floors || 1)));

      const { feature, infoEntry } = createNewBuildingFeature({
        id: newId,
        ring: pendingNewBuilding.ring,
        name: trimmedName,
        shortName: trimmedShort,
        floors,
        category: pendingNewBuilding.category,
      });

      const hoursVal = pendingNewBuilding.hours.trim() || null;
      const descVal = pendingNewBuilding.description.trim() || null;
      feature.properties.hours = hoursVal;
      feature.properties.description = descVal;
      infoEntry.hours = hoursVal;
      infoEntry.description = descVal;

      const next = cloneState(editorState);
      next.buildings.features.push(feature);
      next.info[newId] = infoEntry;

      // Auto-connect entrance to nearest road so the new building is immediately routable!
      if (pendingNewBuilding.autoConnectEntrance) {
        const res = setBuildingEntranceOnGraph({
          buildings: next.buildings,
          paths: next.paths,
          buildingId: newId,
          coord: feature.properties.entrance,
        });
        next.buildings = res.buildings;
        next.paths = res.paths;
      }

      const nextUsedIds = Array.from(new Set([...usedBuildingIds, newId]));
      try {
        window.localStorage.setItem(
          LS_EDITOR_KEY,
          JSON.stringify({ version: 1, state: next, usedBuildingIds: nextUsedIds })
        );
        notifyCampusDataChanged();
      } catch {
        // Ignore storage quota errors
      }

      commitState(next);
      setUsedBuildingIds(nextUsedIds);
      setDraftBuildingVertices([]);
      setPendingNewBuilding(null);
      setSelection({ type: 'building', id: newId });
      setInspectorTab('inspect');
      setTool('select');
      setEditorToast(
        `Added "${trimmedName}" (${newId}) — live on the campus map!`
      );
    },
    [commitState, editorState, pendingNewBuilding, usedBuildingIds]
  );

  // Drawing path handlers
  const handleFinishPathDraft = useCallback(() => {
    if (draftPathPoints.length < 2) {
      setDraftPathPoints([]);
      return;
    }
    const next = cloneState(editorState);
    next.paths = addPathPolyline(next.paths, draftPathPoints, false);
    commitState(next);
    setDraftPathPoints([]);
  }, [commitState, draftPathPoints, editorState]);

  // Edit building ring / translate
  const handleUpdateBuildingRing = useCallback(
    (buildingId: string, newRing: LngLat[]) => {
      const next = cloneState(editorState);
      const feat = next.buildings.features.find(
        (f) => f.properties.id === buildingId
      );
      if (!feat) return;
      feat.geometry.coordinates = [newRing];
      commitState(next);
    },
    [commitState, editorState]
  );

  const handleMoveBuilding = useCallback(
    (buildingId: string, dLng: number, dLat: number) => {
      setEditorState((prev) => ({
        ...prev,
        buildings: translateBuildingPolygon(prev.buildings, buildingId, dLng, dLat),
      }));
    },
    []
  );

  // Edit path node drag
  const handleMoveNode = useCallback(
    (nodeId: string, coord: LngLat) => {
      const next = cloneState(editorState);
      next.paths = moveGraphNode(next.paths, nodeId, coord);
      // If this node is a building entrance, keep building.properties.entrance in sync
      const movedNode = next.paths.nodes.find((n) => n.id === nodeId);
      if (movedNode?.type === 'entrance') {
        for (const feat of next.buildings.features) {
          if (feat.properties.entranceNode === nodeId) {
            feat.properties.entrance = coord;
          }
        }
      }
      commitState(next);
    },
    [commitState, editorState]
  );

  // Set entrance handler
  const handleSetEntrance = useCallback(
    (coord: LngLat) => {
      if (!selectedBuildingId) return;
      const next = cloneState(editorState);
      const res = setBuildingEntranceOnGraph({
        buildings: next.buildings,
        paths: next.paths,
        buildingId: selectedBuildingId,
        coord,
      });
      next.buildings = res.buildings;
      next.paths = res.paths;
      if (next.info[selectedBuildingId]) {
        next.info[selectedBuildingId].entranceOverride = null;
      }
      commitState(next);
      setLastEntranceNotice({
        distanceM: Math.round(res.connectionDistanceM),
        warnOver20m: res.connectionDistanceM > 20,
      });
      setTool('select');
    },
    [commitState, editorState, selectedBuildingId]
  );

  // Delete selected item
  const handleDeleteSelected = useCallback(() => {
    if (!selection) return;
    if (selection.type === 'building') {
      const b = buildings.find((x) => x.id === selection.id);
      setConfirmAction({
        kind: 'delete_building',
        buildingId: selection.id,
        name: b?.name ?? selection.id,
      });
      return;
    }
    if (selection.type === 'node') {
      const next = cloneState(editorState);
      next.paths = deleteGraphNode(next.paths, selection.id);
      for (const feat of next.buildings.features) {
        if (feat.properties.entranceNode === selection.id) {
          feat.properties.entranceNode = '';
        }
      }
      commitState(next);
      setSelection(null);
      return;
    }
    if (selection.type === 'edge') {
      const e = editorState.paths.edges.find(
        (edge) => edgeKey(edge.from, edge.to) === selection.key
      );
      if (!e) return;
      const next = cloneState(editorState);
      next.paths = deleteGraphEdge(next.paths, e.from, e.to);
      commitState(next);
      setSelection(null);
    }
  }, [buildings, commitState, editorState, selection]);

  // Keyboard shortcuts: Esc, Enter, Delete, Ctrl+Z, Ctrl+Y
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditable =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        if (isEditable) return;
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        if (isEditable) return;
        e.preventDefault();
        handleRedo();
        return;
      }

      if (e.key === 'Escape') {
        setDraftBuildingVertices([]);
        setDraftPathPoints([]);
        setExportMenuOpen(false);
        setTool('select');
        return;
      }

      if (e.key === 'Enter' && !isEditable) {
        if (tool === 'draw_building' && draftBuildingVertices.length >= 3) {
          e.preventDefault();
          handleFinishBuildingDraft();
        } else if (tool === 'draw_path' && draftPathPoints.length >= 2) {
          e.preventDefault();
          handleFinishPathDraft();
        }
        return;
      }

      if ((e.key === 'Delete' || e.key === 'Backspace') && !isEditable) {
        if (selection) {
          e.preventDefault();
          handleDeleteSelected();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    draftBuildingVertices.length,
    draftPathPoints.length,
    handleDeleteSelected,
    handleFinishBuildingDraft,
    handleFinishPathDraft,
    handleRedo,
    handleUndo,
    selection,
    tool,
  ]);

  // Test Route calculation (using existing Dijkstra)
  const testRouteResult = useMemo(() => {
    if (tool !== 'test_route' || !routeFromId || !routeToId) return null;
    const fromB = buildings.find((b) => b.id === routeFromId);
    const toB = buildings.find((b) => b.id === routeToId);
    if (!fromB || !toB) return null;
    const res = dijkstra(routingGraph, fromB.entranceNode, toB.entranceNode);
    const fromNode = routingGraph.nodes.get(fromB.entranceNode);
    const toNode = routingGraph.nodes.get(toB.entranceNode);
    const mainComp = 0;

    if (!res) {
      const fromDisconnected = !fromNode || fromNode.component !== mainComp;
      const toDisconnected = !toNode || toNode.component !== mainComp;
      return {
        ok: false as const,
        fromB,
        toB,
        fromDisconnected,
        toDisconnected,
      };
    }
    return {
      ok: true as const,
      fromB,
      toB,
      distanceM: Math.round(res.meters),
      minutes: res.minutes,
      usesManual: res.usesManual,
      coords: res.coords,
    };
  }, [tool, routeFromId, routeToId, buildings, routingGraph]);

  const testRouteOverlay: TestRouteOverlay | null =
    testRouteResult && testRouteResult.ok
      ? { coords: testRouteResult.coords, usesManual: testRouteResult.usesManual }
      : null;

  // Go to issue & Quick Fix handlers
  function handleGoToIssue(issue: ValidationIssue) {
    if (issue.targetType === 'node' && issue.targetId) {
      const node = editorState.paths.nodes.find((n) => n.id === issue.targetId);
      setSelection({ type: 'node', id: issue.targetId });
      setInspectorTab('inspect');
      if (node) focusCoord(node.coord);
      return;
    }
    if (issue.targetType === 'edge' && issue.targetId) {
      setSelection({ type: 'edge', key: issue.targetId });
      setInspectorTab('inspect');
      const e = editorState.paths.edges.find(
        (ed) => edgeKey(ed.from, ed.to) === issue.targetId
      );
      if (e) {
        const a = editorState.paths.nodes.find((n) => n.id === e.from);
        const b = editorState.paths.nodes.find((n) => n.id === e.to);
        if (a && b) {
          focusCoord([(a.coord[0] + b.coord[0]) / 2, (a.coord[1] + b.coord[1]) / 2]);
        }
      }
      return;
    }
    if (issue.buildingId && issue.buildingId !== 'paths') {
      const b = buildings.find((x) => x.id === issue.buildingId);
      setSelection({ type: 'building', id: issue.buildingId });
      if (issue.floor) setActiveFloor(issue.floor);
      setInspectorTab('inspect');
      if (b) focusCoord(b.centroid);
      window.setTimeout(() => {
        const el = document.getElementById(`admin-field-${issue.field}`);
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        if (el instanceof HTMLElement) el.focus();
      }, 60);
    }
  }

  function handleQuickFix(issue: ValidationIssue) {
    const qf = issue.quickFix;
    if (!qf) return;
    const next = cloneState(editorState);

    if (qf.kind === 'connect_entrance') {
      const buildingId = qf.targetId;
      const feat = next.buildings.features.find(
        (f) => f.properties.id === buildingId
      );
      if (!feat) return;
      const b = buildings.find((x) => x.id === buildingId);
      const coord: LngLat =
        Array.isArray(feat.properties.entrance) &&
        feat.properties.entrance.length === 2
          ? feat.properties.entrance
          : b?.centroid ?? feat.geometry.coordinates[0][0];
      const res = setBuildingEntranceOnGraph({
        buildings: next.buildings,
        paths: next.paths,
        buildingId,
        coord,
      });
      next.buildings = res.buildings;
      next.paths = res.paths;
      commitState(next);
      setSelection({ type: 'building', id: buildingId });
      return;
    }

    if (qf.kind === 'delete_node') {
      next.paths = deleteGraphNode(next.paths, qf.targetId);
      commitState(next);
      if (selection?.type === 'node' && selection.id === qf.targetId) {
        setSelection(null);
      }
      return;
    }

    if (qf.kind === 'delete_edge' && qf.secondaryId) {
      next.paths = deleteGraphEdge(next.paths, qf.targetId, qf.secondaryId);
      commitState(next);
      return;
    }

    if (qf.kind === 'merge_nodes' && qf.secondaryId) {
      next.paths = mergeGraphNodes(next.paths, qf.targetId, qf.secondaryId);
      for (const feat of next.buildings.features) {
        if (feat.properties.entranceNode === qf.secondaryId) {
          feat.properties.entranceNode = qf.targetId;
        }
      }
      commitState(next);
    }
  }

  // Export handlers
  function markExported() {
    setExportedSnapshot(JSON.stringify(editorState));
    setExportMenuOpen(false);
  }

  function handleExportBuildings() {
    downloadTextFile(
      'buildings.geojson',
      serializeBuildingsGeoJSON(
        editorState.buildings,
        ORIGINAL_BUILDINGS as unknown as Record<string, unknown>
      ),
      'application/geo+json'
    );
    markExported();
  }

  function handleExportPaths() {
    downloadTextFile(
      'paths.json',
      serializePathsJSON(
        editorState.paths,
        ORIGINAL_PATHS as unknown as Record<string, unknown>
      ),
      'application/json'
    );
    markExported();
  }

  function handleExportInfo() {
    downloadTextFile(
      'buildingInfo.json',
      serializeBuildingInfo(
        editorState.info as unknown as Record<string, unknown>,
        ORIGINAL_INFO as unknown as Record<string, unknown>
      ),
      'application/json'
    );
    markExported();
  }

  function handleExportBundle() {
    const bundle = {
      _meta: {
        format: 'titiktemu-map-bundle',
        version: 1,
        exportedAt: new Date().toISOString(),
      },
      buildings: JSON.parse(
        serializeBuildingsGeoJSON(
          editorState.buildings,
          ORIGINAL_BUILDINGS as unknown as Record<string, unknown>
        )
      ),
      paths: JSON.parse(
        serializePathsJSON(
          editorState.paths,
          ORIGINAL_PATHS as unknown as Record<string, unknown>
        )
      ),
      buildingInfo: JSON.parse(
        serializeBuildingInfo(
          editorState.info as unknown as Record<string, unknown>,
          ORIGINAL_INFO as unknown as Record<string, unknown>
        )
      ),
    };
    downloadTextFile(
      'titiktemu-map-bundle.json',
      `${JSON.stringify(bundle, null, 2)}\n`,
      'application/json'
    );
    markExported();
  }

  function handleExportReport() {
    const md = generateMapEditorReportMd(
      validation,
      graphChecks,
      buildings,
      diffFromOriginal
    );
    downloadTextFile('campus-map-report.md', md, 'text/markdown');
    setExportMenuOpen(false);
  }

  // Import handler: accepts 1..3 individual files OR titiktemu-map-bundle.json
  async function handleFilesImport(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 0) return;
    setImportError(null);

    try {
      const next = cloneState(editorState);
      const labels: string[] = [];

      for (const file of files) {
        const text = await file.text();
        const parsed = JSON.parse(text) as Record<string, unknown>;

        // Combined bundle
        if (
          parsed &&
          typeof parsed === 'object' &&
          'buildings' in parsed &&
          'paths' in parsed &&
          'buildingInfo' in parsed
        ) {
          const b = parsed.buildings as BuildingsGeoJSON;
          const p = parsed.paths as PathsGraph;
          const infoCheck = validateImportShape(parsed.buildingInfo);
          if (
            b?.type !== 'FeatureCollection' ||
            !Array.isArray(b.features) ||
            !Array.isArray(p?.nodes) ||
            !Array.isArray(p?.edges) ||
            !infoCheck.ok
          ) {
            setImportError(
              `Bundle "${file.name}" has invalid shape for buildings, paths, or buildingInfo.`
            );
            return;
          }
          next.buildings = b;
          next.paths = recomputeGraphMetrics(p);
          next.info = infoCheck.data;
          labels.push(file.name);
          continue;
        }

        // buildings.geojson
        if (parsed?.type === 'FeatureCollection' && Array.isArray(parsed.features)) {
          next.buildings = parsed as unknown as BuildingsGeoJSON;
          labels.push(file.name);
          continue;
        }

        // paths.json
        if (Array.isArray(parsed?.nodes) && Array.isArray(parsed?.edges)) {
          next.paths = recomputeGraphMetrics(parsed as unknown as PathsGraph);
          labels.push(file.name);
          continue;
        }

        // buildingInfo.json
        const infoCheck = validateImportShape(parsed);
        if (infoCheck.ok) {
          next.info = infoCheck.data;
          labels.push(file.name);
          continue;
        }

        setImportError(
          `File "${file.name}" is not a valid buildings.geojson, paths.json, buildingInfo.json, or map bundle.`
        );
        return;
      }

      const diff = diffMapEditorStates(editorState, next);
      setPendingImport({
        nextState: next,
        diff,
        sourceLabel: labels.join(', '),
      });
    } catch {
      setImportError('Invalid JSON/GeoJSON syntax. Please check the selected file(s).');
    }
  }

  // Confirm dialog execution
  function executeConfirmAction() {
    if (!confirmAction) return;
    if (confirmAction.kind === 'delete_building') {
      const next = deleteBuildingCompletely({
        buildings: editorState.buildings,
        info: editorState.info,
        paths: editorState.paths,
        buildingId: confirmAction.buildingId,
      });
      commitState(next);
      setSelection(
        next.buildings.features[0]
          ? { type: 'building', id: next.buildings.features[0].properties.id }
          : null
      );
    } else if (confirmAction.kind === 'reset_building') {
      const origFeat = ORIGINAL_BUILDINGS.features.find(
        (f) => f.properties.id === confirmAction.buildingId
      );
      const next = cloneState(editorState);
      if (origFeat) {
        const idx = next.buildings.features.findIndex(
          (f) => f.properties.id === confirmAction.buildingId
        );
        if (idx !== -1) {
          next.buildings.features[idx] = JSON.parse(JSON.stringify(origFeat));
        }
      }
      if (ORIGINAL_INFO[confirmAction.buildingId]) {
        next.info[confirmAction.buildingId] = JSON.parse(
          JSON.stringify(ORIGINAL_INFO[confirmAction.buildingId])
        );
      }
      commitState(next);
    } else if (confirmAction.kind === 'reset_all') {
      commitState(createOriginalState());
      setSelection(
        ORIGINAL_BUILDINGS.features[0]
          ? { type: 'building', id: ORIGINAL_BUILDINGS.features[0].properties.id }
          : null
      );
    }
    setConfirmAction(null);
  }

  // Floors & rooms helpers
  const maxFloors = Math.max(
    1,
    Math.min(60, selectedEntry.floorsOverride ?? selectedBuilding?.floors ?? 1)
  );
  const floorTabs = useMemo(() => {
    const tabs: string[] = [];
    if (selectedEntry.rooms && 'B1' in selectedEntry.rooms) tabs.push('B1');
    for (let i = 1; i <= maxFloors; i++) tabs.push(String(i));
    return tabs;
  }, [maxFloors, selectedEntry.rooms]);
  const currentFloorRooms = selectedEntry.rooms?.[activeFloor] ?? [];

  function updateFloorRooms(floorKey: string, nextList: string[]) {
    const nextRooms = { ...(selectedEntry.rooms ?? {}) };
    nextRooms[floorKey] = nextList;
    updateSelectedEntry({ rooms: nextRooms });
  }

  function handleAddRoom(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = newRoomName.trim();
    if (!trimmed) return;
    updateFloorRooms(activeFloor, [...currentFloorRooms, trimmed]);
    setNewRoomName('');
  }

  const statusDotColor = (status: 'error' | 'unverified' | 'verified') =>
    status === 'error'
      ? 'bg-[#EF4444]'
      : status === 'verified'
        ? 'bg-primary'
        : 'bg-[#F59E0B]';

  const tools: { id: EditorTool; label: string; icon: typeof MousePointer2 }[] = [
    { id: 'select', label: 'Select', icon: MousePointer2 },
    { id: 'draw_building', label: 'Draw building', icon: Building2 },
    { id: 'edit_building', label: 'Edit building', icon: Move },
    { id: 'draw_path', label: 'Draw path', icon: PenTool },
    { id: 'edit_path', label: 'Edit path', icon: Waypoints },
    { id: 'set_entrance', label: 'Set entrance', icon: DoorOpen },
    { id: 'test_route', label: 'Test route', icon: Route },
  ];

  const selectedAreaM2 = selectedBuildingFeature
    ? Math.round(polygonAreaM2(selectedBuildingFeature.geometry.coordinates[0] ?? []))
    : null;

  return (
    <div className="flex h-dvh w-screen flex-col overflow-hidden bg-[#F5FAF8] text-ink">
      {/* Honest Local Banner + Top Actions */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[#DCE7E2] bg-ink px-3 py-2 text-white">
        <div className="flex items-center gap-2">
          <a
            href="#/"
            className="inline-flex min-h-[34px] items-center gap-1 rounded-full bg-white/10 px-2.5 text-xs font-bold text-white transition-colors hover:bg-white/20"
          >
            <ArrowLeft size={14} strokeWidth={2} />
            <span className="hidden sm:inline">Back to Map</span>
          </a>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 rounded-full bg-[#F59E0B] px-2.5 py-0.5 text-[10px] font-extrabold uppercase tracking-wide text-ink">
              <ShieldAlert size={12} strokeWidth={2.5} />
              University Staff Only
            </span>
            <span className="text-[11px] font-semibold sm:text-xs">
              Local map editor. No login. Changes stay in this browser until you
              export.
            </span>
          </div>
          {hasUnexportedChanges && (
            <span className="hidden rounded-full bg-[#F59E0B]/20 px-2 py-0.5 text-[10px] font-bold text-[#FCD34D] md:inline">
              Unexported changes
            </span>
          )}
        </div>

        {/* History, Import, Export, Reset */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={handleUndo}
            disabled={historyPast.length === 0}
            title="Undo (Ctrl+Z)"
            className="inline-flex min-h-[34px] items-center gap-1 rounded-full bg-white/10 px-2.5 text-xs font-bold text-white hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Undo2 size={13} />
            <span className="hidden md:inline">Undo</span>
          </button>
          <button
            type="button"
            onClick={handleRedo}
            disabled={historyFuture.length === 0}
            title="Redo (Ctrl+Y)"
            className="inline-flex min-h-[34px] items-center gap-1 rounded-full bg-white/10 px-2.5 text-xs font-bold text-white hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Redo2 size={13} />
            <span className="hidden md:inline">Redo</span>
          </button>

          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".json,.geojson,application/json,application/geo+json"
            onChange={handleFilesImport}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex min-h-[34px] items-center gap-1 rounded-full bg-white/10 px-2.5 text-xs font-bold text-white hover:bg-white/20"
          >
            <Upload size={13} />
            <span>Import</span>
          </button>

          {/* Export dropdown */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setExportMenuOpen((v) => !v)}
              className="inline-flex min-h-[34px] items-center gap-1 rounded-full bg-primary px-3 text-xs font-bold text-ink transition-colors hover:bg-[#25be89]"
            >
              <Download size={13} />
              <span>Export</span>
              <ChevronDown size={13} />
            </button>

            {exportMenuOpen && (
              <>
                <div
                  className="fixed inset-0 z-30"
                  onClick={() => setExportMenuOpen(false)}
                  aria-hidden="true"
                />
                <div className="absolute right-0 top-10 z-40 w-60 max-w-[calc(100vw-24px)] rounded-card border border-[#DCE7E2] bg-white p-1.5 text-ink shadow-soft">
                  <button
                    type="button"
                    onClick={handleExportBundle}
                    className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-bold hover:bg-mint/40"
                  >
                    <Package size={14} className="text-primary" />
                    <span>Combined bundle (.json)</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleExportBuildings}
                    className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-semibold hover:bg-[#F4F8F6]"
                  >
                    <FileJson size={14} className="text-muted" />
                    <span>buildings.geojson</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleExportPaths}
                    className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-semibold hover:bg-[#F4F8F6]"
                  >
                    <FileJson size={14} className="text-muted" />
                    <span>paths.json</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleExportInfo}
                    className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-semibold hover:bg-[#F4F8F6]"
                  >
                    <FileJson size={14} className="text-muted" />
                    <span>buildingInfo.json</span>
                  </button>
                  <div className="my-1 border-t border-[#EEF1F0]" />
                  <button
                    type="button"
                    onClick={handleExportReport}
                    className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-semibold hover:bg-[#F4F8F6]"
                  >
                    <FileText size={14} className="text-muted" />
                    <span>Export report (.md)</span>
                  </button>
                </div>
              </>
            )}
          </div>

          <button
            type="button"
            onClick={() => setConfirmAction({ kind: 'reset_all' })}
            className="inline-flex min-h-[34px] items-center gap-1 rounded-full bg-[#EF4444]/20 px-2.5 text-xs font-bold text-[#FCA5A5] hover:bg-[#EF4444]/30"
          >
            <RotateCcw size={12} />
            <span className="hidden lg:inline">Reset all</span>
          </button>
        </div>
      </header>

      {editorToast && (
        <div className="flex items-center justify-between gap-2 bg-[#ECFDF5] px-4 py-2 text-xs font-bold text-[#065F46] border-b border-[#A7F3D0]">
          <span className="flex items-center gap-1.5">
            <CheckCircle2 size={14} />
            {editorToast}
          </span>
          <div className="flex items-center gap-2">
            <a
              href="#/"
              className="rounded-full bg-[#059669] px-3 py-1 text-[11px] font-bold text-white hover:bg-[#047857]"
            >
              View on Main Map →
            </a>
            <button
              type="button"
              onClick={() => setEditorToast(null)}
              className="rounded-full p-1 hover:bg-[#D1FAE5]"
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      {importError && (
        <div className="flex items-center justify-between bg-[#FEF2F2] px-4 py-2 text-xs font-semibold text-[#991B1B]">
          <span>Import failed: {importError}</span>
          <button
            type="button"
            onClick={() => setImportError(null)}
            className="rounded-full p-1 hover:bg-[#FEE2E2]"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Desktop: Left Toolbar | Center Map | Right Inspector. Mobile: Top Toolbar | Map | Bottom Sheet */}
      <div className="flex min-h-0 flex-1 flex-col lg:grid lg:grid-cols-12">
        {/* Left Toolbar (Top strip on mobile) */}
        <aside className="flex shrink-0 flex-col gap-2 border-b border-[#E2EAE6] bg-white p-2.5 lg:col-span-2 lg:overflow-y-auto lg:border-b-0 lg:border-r">
          <div>
            <p className="mb-1.5 hidden px-1 text-[11px] font-bold uppercase tracking-wider text-muted lg:block">
              Tools
            </p>
            <div className="no-scrollbar flex gap-1.5 overflow-x-auto lg:flex-col">
              {tools.map(({ id, label, icon: Icon }) => {
                const active = tool === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      setDraftBuildingVertices([]);
                      setDraftPathPoints([]);
                      setTool(id);
                      if (id === 'test_route') setInspectorTab('inspect');
                    }}
                    className={`flex min-h-[38px] shrink-0 items-center gap-2 rounded-button px-2.5 text-xs font-bold transition-colors ${
                      active
                        ? 'bg-ink text-white shadow-sm'
                        : 'bg-[#F4F8F6] text-ink hover:bg-mint/50'
                    }`}
                  >
                    <Icon size={14} strokeWidth={2} />
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Visibility Toggles + Mobile Building Quick Picker */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#EEF1F0] pt-2 lg:flex-col lg:items-stretch">
            <p className="hidden items-center gap-1 px-1 text-[11px] font-bold uppercase tracking-wider text-muted lg:flex">
              <Layers size={12} /> Layers
            </p>
            <div className="no-scrollbar flex gap-1.5 overflow-x-auto lg:grid lg:grid-cols-2">
              {(['context', 'nodes', 'edges', 'labels'] as const).map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() =>
                    setVisibility((v) => ({ ...v, [key]: !v[key] }))
                  }
                  className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-bold capitalize transition-colors ${
                    visibility[key]
                      ? 'bg-mint text-[#156A4D]'
                      : 'bg-[#EEF1F0] text-muted'
                  }`}
                >
                  {key}
                </button>
              ))}
            </div>
            <select
              aria-label="Jump to building"
              value={selection?.type === 'building' ? selection.id : ''}
              onChange={(e) => {
                const id = e.target.value;
                if (!id) return;
                const b = buildings.find((x) => x.id === id);
                setSelection({ type: 'building', id });
                setActiveFloor('1');
                setInspectorTab('inspect');
                if (b) focusCoord(b.centroid);
              }}
              className="min-h-[32px] rounded-full bg-[#F4F8F6] px-2.5 text-[11px] font-bold text-ink lg:hidden"
            >
              <option value="">Jump to building…</option>
              {buildings.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>

          {/* Buildings Quick List (desktop) */}
          <div className="hidden flex-1 flex-col border-t border-[#EEF1F0] pt-2 lg:flex">
            <p className="mb-1.5 px-1 text-[11px] font-bold uppercase tracking-wider text-muted">
              Buildings ({buildings.length})
            </p>
            <ul className="flex flex-col gap-1 overflow-y-auto">
              {buildings.map((b) => {
                const summary = validation.byBuilding[b.id];
                const isSelected =
                  selection?.type === 'building' && selection.id === b.id;
                return (
                  <li key={b.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setSelection({ type: 'building', id: b.id });
                        setActiveFloor('1');
                        setInspectorTab('inspect');
                        focusCoord(b.centroid);
                      }}
                      className={`flex min-h-[36px] w-full items-center gap-2 rounded-button px-2.5 py-1.5 text-left text-xs transition-colors ${
                        isSelected
                          ? 'bg-mint font-bold text-ink'
                          : 'bg-[#F7FAF9] font-semibold text-ink hover:bg-mint/40'
                      }`}
                    >
                      <span
                        className={`h-2 w-2 shrink-0 rounded-full ${statusDotColor(
                          summary?.status ?? 'unverified'
                        )}`}
                      />
                      <span className="truncate">{b.name}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        </aside>

        {/* Center Map */}
        <div className="relative h-[38vh] min-h-[230px] shrink-0 lg:col-span-6 lg:h-full">
          <AdminMap
            buildingsGeoJSON={editorState.buildings}
            buildings={buildings}
            paths={editorState.paths}
            tool={tool}
            selection={selection}
            visibility={visibility}
            draftBuildingVertices={draftBuildingVertices}
            draftPathPoints={draftPathPoints}
            testRoute={testRouteOverlay}
            focusTarget={focusTarget}
            onSelect={(sel) => {
              setSelection(sel);
              if (sel) setInspectorTab('inspect');
            }}
            onAddBuildingVertex={(coord) =>
              setDraftBuildingVertices((prev) => [...prev, coord])
            }
            onFinishBuildingDraft={handleFinishBuildingDraft}
            onCancelDraft={() => {
              setDraftBuildingVertices([]);
              setDraftPathPoints([]);
            }}
            onUpdateBuildingRing={handleUpdateBuildingRing}
            onMoveBuilding={handleMoveBuilding}
            onAddPathPoint={(coord) =>
              setDraftPathPoints((prev) => [...prev, coord])
            }
            onFinishPathDraft={handleFinishPathDraft}
            onMoveNode={handleMoveNode}
            onSetEntrance={handleSetEntrance}
            onTestRoutePickBuilding={(id) => {
              if (!routeFromId || (routeFromId && routeToId && routeFromId !== routeToId)) {
                setRouteFromId(id);
                setRouteToId('');
              } else {
                setRouteToId(id);
              }
            }}
          />
        </div>

        {/* Right Inspector (Bottom sheet on mobile) */}
        <section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-t-card bg-white shadow-soft lg:col-span-4 lg:rounded-none lg:border-l lg:border-[#E2EAE6] lg:shadow-none">
          {/* Inspector Sub-tabs */}
          <div className="flex shrink-0 items-center gap-1.5 border-b border-[#EEF1F0] px-3 py-2">
            <button
              type="button"
              onClick={() => setInspectorTab('inspect')}
              className={`min-h-[34px] rounded-full px-3 text-xs font-bold transition-colors ${
                inspectorTab === 'inspect'
                  ? 'bg-ink text-white'
                  : 'bg-[#F4F8F6] text-muted hover:text-ink'
              }`}
            >
              {tool === 'test_route'
                ? 'Test Route'
                : selection?.type === 'node'
                  ? 'Node'
                  : selection?.type === 'edge'
                    ? 'Edge'
                    : 'Inspector'}
            </button>
            {selectedBuilding && (
              <button
                type="button"
                onClick={() => setInspectorTab('preview')}
                className={`inline-flex min-h-[34px] items-center gap-1 rounded-full px-3 text-xs font-bold transition-colors ${
                  inspectorTab === 'preview'
                    ? 'bg-ink text-white'
                    : 'bg-[#F4F8F6] text-muted hover:text-ink'
                }`}
              >
                <Eye size={13} />
                Preview
              </button>
            )}
            <button
              type="button"
              onClick={() => setInspectorTab('validate')}
              className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-full px-3 text-xs font-bold transition-colors ${
                inspectorTab === 'validate'
                  ? 'bg-ink text-white'
                  : 'bg-[#F4F8F6] text-muted hover:text-ink'
              }`}
            >
              <span>Validate</span>
              <span className="rounded-full bg-mint px-1.5 py-0.5 text-[10px] text-[#156A4D]">
                {validation.warnings.length}w
              </span>
            </button>
          </div>

          {/* Inspector Body */}
          <div className="flex-1 overflow-y-auto p-3.5">
            {inspectorTab === 'validate' && (
              <AdminValidationPanel
                validation={validation}
                graphChecks={graphChecks}
                buildings={buildings}
                onGoToIssue={handleGoToIssue}
                onQuickFix={handleQuickFix}
              />
            )}

            {inspectorTab === 'preview' && selectedBuilding && (
              <div className="flex flex-col gap-3">
                <p className="text-xs font-semibold text-muted">
                  Live preview of the public Building Card:
                </p>
                <BuildingCard
                  building={selectedBuilding}
                  onClose={() => setInspectorTab('inspect')}
                  variant="sidebar"
                />
              </div>
            )}

            {inspectorTab === 'inspect' && tool === 'test_route' && (
              <div className="flex flex-col gap-3">
                <h2 className="text-sm font-bold text-ink">
                  Test Walking Route (Dijkstra)
                </h2>
                <div className="grid grid-cols-1 gap-2.5">
                  <div>
                    <label className="mb-1 block text-xs font-bold text-ink">
                      From building
                    </label>
                    <select
                      value={routeFromId}
                      onChange={(e) => setRouteFromId(e.target.value)}
                      className="min-h-[40px] w-full rounded-button bg-[#F4F8F6] px-3 text-xs font-semibold text-ink"
                    >
                      <option value="">Pick start…</option>
                      {buildings.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name} ({b.shortName})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-bold text-ink">
                      To building
                    </label>
                    <select
                      value={routeToId}
                      onChange={(e) => setRouteToId(e.target.value)}
                      className="min-h-[40px] w-full rounded-button bg-[#F4F8F6] px-3 text-xs font-semibold text-ink"
                    >
                      <option value="">Pick destination…</option>
                      {buildings.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name} ({b.shortName})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {testRouteResult && testRouteResult.ok && (
                  <div className="rounded-button bg-mint/40 p-3.5 text-xs">
                    <p className="text-sm font-bold text-ink">
                      {testRouteResult.distanceM} m • ~{testRouteResult.minutes}{' '}
                      min walk
                    </p>
                    <p className="mt-1 text-muted">
                      {testRouteResult.fromB.name} → {testRouteResult.toB.name}
                    </p>
                    {testRouteResult.usesManual ? (
                      <p className="mt-2 flex items-center gap-1 font-bold text-[#9A5B13]">
                        <AlertTriangle size={13} />
                        Uses estimated (manual) path edge(s)
                      </p>
                    ) : (
                      <p className="mt-2 flex items-center gap-1 font-bold text-[#156A4D]">
                        <CheckCircle2 size={13} />
                        Uses verified path edges only
                      </p>
                    )}
                  </div>
                )}

                {testRouteResult && !testRouteResult.ok && (
                  <div className="rounded-button bg-[#FEF2F2] p-3.5 text-xs text-[#991B1B]">
                    <p className="font-bold">No walking path found</p>
                    <ul className="mt-1.5 list-disc pl-4">
                      {testRouteResult.fromDisconnected && (
                        <li>
                          Start ({testRouteResult.fromB.name}) is disconnected
                          from the main network.
                        </li>
                      )}
                      {testRouteResult.toDisconnected && (
                        <li>
                          Destination ({testRouteResult.toB.name}) is
                          disconnected from the main network.
                        </li>
                      )}
                      {!testRouteResult.fromDisconnected &&
                        !testRouteResult.toDisconnected && (
                          <li>
                            Both buildings are in separate disconnected
                            components.
                          </li>
                        )}
                    </ul>
                  </div>
                )}
              </div>
            )}

            {/* Node Inspector */}
            {inspectorTab === 'inspect' &&
              tool !== 'test_route' &&
              selectedNode && (
                <div className="flex flex-col gap-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <h2 className="text-base font-bold text-ink">
                        Path Node <code>{selectedNode.id}</code>
                      </h2>
                      <p className="text-xs text-muted">
                        Type: <strong>{selectedNode.type}</strong> • Component:{' '}
                        <strong>{selectedNode.component}</strong>
                      </p>
                    </div>
                  </div>
                  <div className="rounded-button bg-[#F7FAF9] p-3 text-xs">
                    <p className="font-semibold text-ink">
                      Coordinates: [{selectedNode.coord[0]},{' '}
                      {selectedNode.coord[1]}]
                    </p>
                    <p className="mt-1 text-muted">
                      Connected edges:{' '}
                      {
                        editorState.paths.edges.filter(
                          (e) =>
                            e.from === selectedNode.id ||
                            e.to === selectedNode.id
                        ).length
                      }
                    </p>
                  </div>

                  {/* Merge with another node */}
                  <div className="rounded-button border border-[#E5ECE9] p-3">
                    <p className="mb-1.5 text-xs font-bold text-ink">
                      Merge into another node
                    </p>
                    <div className="flex gap-2">
                      <select
                        value={mergeTargetNodeId}
                        onChange={(e) => setMergeTargetNodeId(e.target.value)}
                        className="min-h-[38px] flex-1 rounded-xl bg-[#F4F8F6] px-2.5 text-xs font-semibold text-ink"
                      >
                        <option value="">Select target node…</option>
                        {editorState.paths.nodes
                          .filter((n) => n.id !== selectedNode.id)
                          .map((n) => (
                            <option key={n.id} value={n.id}>
                              {n.id} ({n.type})
                            </option>
                          ))}
                      </select>
                      <button
                        type="button"
                        disabled={!mergeTargetNodeId}
                        onClick={() => {
                          if (!mergeTargetNodeId) return;
                          const next = cloneState(editorState);
                          next.paths = mergeGraphNodes(
                            next.paths,
                            mergeTargetNodeId,
                            selectedNode.id
                          );
                          for (const feat of next.buildings.features) {
                            if (feat.properties.entranceNode === selectedNode.id) {
                              feat.properties.entranceNode = mergeTargetNodeId;
                            }
                          }
                          commitState(next);
                          setSelection({ type: 'node', id: mergeTargetNodeId });
                          setMergeTargetNodeId('');
                        }}
                        className="inline-flex min-h-[38px] items-center gap-1 rounded-xl bg-ink px-3 text-xs font-bold text-white disabled:opacity-40"
                      >
                        <Merge size={13} />
                        Merge
                      </button>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={handleDeleteSelected}
                    className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-button bg-[#FEF2F2] text-xs font-bold text-[#B91C1C] hover:bg-[#FEE2E2]"
                  >
                    <Trash2 size={14} />
                    Delete node
                  </button>
                </div>
              )}

            {/* Edge Inspector */}
            {inspectorTab === 'inspect' &&
              tool !== 'test_route' &&
              selectedEdge && (
                <div className="flex flex-col gap-3">
                  <div>
                    <h2 className="flex items-center gap-1.5 text-base font-bold text-ink">
                      <GitCommitHorizontal size={16} className="text-primary" />
                      Path Edge
                    </h2>
                    <p className="text-xs text-muted">
                      <code>{selectedEdge.from}</code> ↔{' '}
                      <code>{selectedEdge.to}</code>
                    </p>
                  </div>

                  <div className="rounded-button bg-[#F7FAF9] p-3 text-xs">
                    <p className="font-bold text-ink">
                      Length: {selectedEdge.meters} m
                    </p>
                  </div>

                  <label className="flex min-h-[44px] cursor-pointer items-center justify-between rounded-button bg-[#FFFBEB] px-3 text-xs font-bold text-[#854D0E]">
                    <span>Mark as estimated (manual: true)</span>
                    <input
                      type="checkbox"
                      checked={Boolean(selectedEdge.manual)}
                      onChange={() => {
                        const next = cloneState(editorState);
                        next.paths = toggleEdgeManual(
                          next.paths,
                          selectedEdge.from,
                          selectedEdge.to
                        );
                        commitState(next);
                      }}
                      className="h-4 w-4 accent-[#D97706]"
                    />
                  </label>

                  <button
                    type="button"
                    onClick={handleDeleteSelected}
                    className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-button bg-[#FEF2F2] text-xs font-bold text-[#B91C1C] hover:bg-[#FEE2E2]"
                  >
                    <Trash2 size={14} />
                    Delete edge
                  </button>
                </div>
              )}

            {/* Building Inspector */}
            {inspectorTab === 'inspect' &&
              tool !== 'test_route' &&
              selectedBuilding &&
              selectedBuildingFeature && (
                <div className="flex flex-col gap-3.5">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h2 className="text-base font-bold text-ink">
                        {selectedBuilding.name}
                      </h2>
                      <p className="text-[11px] font-medium text-muted">
                        ID: <code>{selectedBuilding.id}</code> • Area:{' '}
                        <strong>{selectedAreaM2} m²</strong> • Height:{' '}
                        <strong>{selectedBuildingFeature.properties.heightM} m</strong>
                      </p>
                    </div>
                    <div className="flex gap-1">
                      {ORIGINAL_BUILDINGS.features.some(
                        (f) => f.properties.id === selectedBuilding.id
                      ) && (
                        <button
                          type="button"
                          title="Reset item to original data"
                          onClick={() =>
                            setConfirmAction({
                              kind: 'reset_building',
                              buildingId: selectedBuilding.id,
                              name: selectedBuilding.name,
                            })
                          }
                          className="inline-flex h-8 items-center gap-1 rounded-full bg-[#EEF1F0] px-2.5 text-[11px] font-bold text-ink hover:bg-[#E2E7E5]"
                        >
                          <RotateCcw size={12} />
                          Reset
                        </button>
                      )}
                      <button
                        type="button"
                        title="Delete building"
                        onClick={() =>
                          setConfirmAction({
                            kind: 'delete_building',
                            buildingId: selectedBuilding.id,
                            name: selectedBuilding.name,
                          })
                        }
                        className="inline-flex h-8 items-center gap-1 rounded-full bg-[#FEF2F2] px-2.5 text-[11px] font-bold text-[#B91C1C] hover:bg-[#FEE2E2]"
                      >
                        <Trash2 size={12} />
                        Delete
                      </button>
                    </div>
                  </div>

                  {/* Name & Short Name */}
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <div>
                      <label
                        htmlFor="admin-field-name"
                        className="mb-1 block text-xs font-bold text-ink"
                      >
                        Name
                      </label>
                      <input
                        id="admin-field-name"
                        type="text"
                        value={selectedBuildingFeature.properties.name}
                        onChange={(e) =>
                          updateSelectedBuildingProps({ name: e.target.value })
                        }
                        className="min-h-[38px] w-full rounded-button bg-[#F4F8F6] px-3 text-xs font-semibold text-ink focus:bg-white focus:outline-none focus:ring-2 focus:ring-primary"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="admin-field-shortName"
                        className="mb-1 block text-xs font-bold text-ink"
                      >
                        Short name
                      </label>
                      <input
                        id="admin-field-shortName"
                        type="text"
                        value={selectedBuildingFeature.properties.shortName}
                        onChange={(e) =>
                          updateSelectedBuildingProps({
                            shortName: e.target.value,
                          })
                        }
                        className="min-h-[38px] w-full rounded-button bg-[#F4F8F6] px-3 text-xs font-semibold text-ink focus:bg-white focus:outline-none focus:ring-2 focus:ring-primary"
                      />
                    </div>
                  </div>

                  {/* Category + Floors + Verified */}
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label
                        htmlFor="admin-field-category"
                        className="mb-1 block text-xs font-bold text-ink"
                      >
                        Category
                      </label>
                      <select
                        id="admin-field-category"
                        value={selectedEntry.category ?? ''}
                        onChange={(e) =>
                          updateSelectedEntry({
                            category: (e.target.value ||
                              null) as BuildingCategory,
                          })
                        }
                        className="min-h-[38px] w-full rounded-button bg-[#F4F8F6] px-2 text-xs font-semibold text-ink"
                      >
                        <option value="">None</option>
                        {ALLOWED_CATEGORIES.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label
                        htmlFor="admin-field-floorsOverride"
                        className="mb-1 block text-xs font-bold text-ink"
                      >
                        Floors
                      </label>
                      <input
                        id="admin-field-floorsOverride"
                        type="number"
                        min={1}
                        max={60}
                        value={selectedEntry.floorsOverride ?? ''}
                        onChange={(e) => {
                          const raw = e.target.value;
                          updateSelectedEntry({
                            floorsOverride: raw === '' ? null : Number(raw),
                          });
                        }}
                        className="min-h-[38px] w-full rounded-button bg-[#F4F8F6] px-2.5 text-xs font-semibold text-ink"
                      />
                    </div>
                    <div className="flex items-end">
                      <label className="flex min-h-[38px] w-full cursor-pointer items-center justify-between rounded-button bg-[#F4F8F6] px-2.5 text-xs font-bold text-ink">
                        <span>Verified</span>
                        <input
                          type="checkbox"
                          checked={Boolean(selectedEntry.verified)}
                          onChange={(e) =>
                            updateSelectedEntry({ verified: e.target.checked })
                          }
                          className="h-4 w-4 accent-primary"
                        />
                      </label>
                    </div>
                  </div>

                  {/* Hours + Photo */}
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <div>
                      <label
                        htmlFor="admin-field-hours"
                        className="mb-1 block text-xs font-bold text-ink"
                      >
                        Hours
                      </label>
                      <input
                        id="admin-field-hours"
                        type="text"
                        value={selectedEntry.hours ?? ''}
                        onChange={(e) =>
                          updateSelectedEntry({
                            hours: e.target.value === '' ? null : e.target.value,
                          })
                        }
                        placeholder="07:00-18:00"
                        className="min-h-[38px] w-full rounded-button bg-[#F4F8F6] px-2.5 text-xs font-semibold text-ink"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="admin-field-photo"
                        className="mb-1 block text-xs font-bold text-ink"
                      >
                        Photo
                      </label>
                      <input
                        id="admin-field-photo"
                        type="text"
                        value={selectedEntry.photo ?? ''}
                        onChange={(e) =>
                          updateSelectedEntry({
                            photo: e.target.value === '' ? null : e.target.value,
                          })
                        }
                        placeholder="/places/gedung-m.jpg"
                        className="min-h-[38px] w-full rounded-button bg-[#F4F8F6] px-2.5 text-xs font-semibold text-ink"
                      />
                    </div>
                  </div>

                  {/* Description */}
                  <div>
                    <label
                      htmlFor="admin-field-description"
                      className="mb-1 block text-xs font-bold text-ink"
                    >
                      Description
                    </label>
                    <textarea
                      id="admin-field-description"
                      rows={2}
                      value={selectedEntry.description ?? ''}
                      onChange={(e) =>
                        updateSelectedEntry({
                          description:
                            e.target.value === '' ? null : e.target.value,
                        })
                      }
                      className="w-full rounded-button bg-[#F4F8F6] p-2.5 text-xs font-medium text-ink"
                    />
                  </div>

                  {/* Entrance connection */}
                  <div
                    id="admin-field-entrance"
                    tabIndex={-1}
                    className="rounded-button bg-[#F7FAF9] p-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="text-xs font-bold text-ink">Entrance</p>
                        <p className="text-[11px] text-muted">
                          Node:{' '}
                          <code>
                            {selectedBuildingFeature.properties.entranceNode ||
                              'Not set'}
                          </code>
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setTool(
                            tool === 'set_entrance' ? 'select' : 'set_entrance'
                          )
                        }
                        className={`inline-flex min-h-[34px] items-center gap-1 rounded-full px-3 text-xs font-bold ${
                          tool === 'set_entrance'
                            ? 'bg-accent text-white'
                            : 'bg-white text-ink shadow-sm hover:bg-mint/50'
                        }`}
                      >
                        <DoorOpen size={13} />
                        {tool === 'set_entrance' ? 'Cancel' : 'Set on map'}
                      </button>
                    </div>
                    {lastEntranceNotice && (
                      <p
                        className={`mt-2 flex items-center gap-1 text-[11px] font-semibold ${
                          lastEntranceNotice.warnOver20m
                            ? 'text-[#B45309]'
                            : 'text-[#156A4D]'
                        }`}
                      >
                        {lastEntranceNotice.warnOver20m ? (
                          <AlertTriangle size={12} />
                        ) : (
                          <CheckCircle2 size={12} />
                        )}
                        Connected ({lastEntranceNotice.distanceM} m to path
                        {lastEntranceNotice.warnOver20m ? ' — warning: > 20 m' : ''})
                      </p>
                    )}
                  </div>

                  {/* Rooms per floor */}
                  <div
                    id="admin-field-rooms"
                    tabIndex={-1}
                    className="rounded-button border border-[#E5ECE9] p-3"
                  >
                    <div className="mb-2 flex items-center justify-between">
                      <p className="text-xs font-bold uppercase tracking-wider text-ink">
                        Rooms per floor
                      </p>
                      {!(selectedEntry.rooms && 'B1' in selectedEntry.rooms) && (
                        <button
                          type="button"
                          onClick={() => {
                            updateFloorRooms('B1', []);
                            setActiveFloor('B1');
                          }}
                          className="text-xs font-bold text-[#156A4D] hover:underline"
                        >
                          + Add B1
                        </button>
                      )}
                    </div>
                    <div className="no-scrollbar mb-2.5 flex gap-1 overflow-x-auto pb-1">
                      {floorTabs.map((fk) => {
                        const active = activeFloor === fk;
                        const count = selectedEntry.rooms?.[fk]?.length ?? 0;
                        return (
                          <button
                            key={fk}
                            type="button"
                            onClick={() => setActiveFloor(fk)}
                            className={`min-h-[30px] shrink-0 rounded-full px-2.5 text-[11px] font-bold ${
                              active
                                ? 'bg-primary text-white'
                                : 'bg-[#EEF1F0] text-ink hover:bg-mint/60'
                            }`}
                          >
                            {formatFloorLabel(fk)}
                            {count > 0 ? ` (${count})` : ''}
                          </button>
                        );
                      })}
                    </div>

                    <ul className="mb-2.5 flex flex-col gap-1.5">
                      {currentFloorRooms.length === 0 ? (
                        <li className="text-xs text-muted">
                          No rooms on {formatFloorLabel(activeFloor)}.
                        </li>
                      ) : (
                        currentFloorRooms.map((room, idx) => (
                          <li
                            key={`${activeFloor}-${idx}`}
                            className="flex items-center gap-1"
                          >
                            <input
                              type="text"
                              value={room}
                              onChange={(e) => {
                                const copy = [...currentFloorRooms];
                                copy[idx] = e.target.value;
                                updateFloorRooms(activeFloor, copy);
                              }}
                              className="min-h-[34px] flex-1 rounded-xl bg-[#F4F8F6] px-2.5 text-xs font-semibold text-ink"
                            />
                            <button
                              type="button"
                              disabled={idx === 0}
                              onClick={() => {
                                const copy = [...currentFloorRooms];
                                [copy[idx], copy[idx - 1]] = [
                                  copy[idx - 1],
                                  copy[idx],
                                ];
                                updateFloorRooms(activeFloor, copy);
                              }}
                              className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#F4F8F6] disabled:opacity-35"
                            >
                              <ArrowUp size={13} />
                            </button>
                            <button
                              type="button"
                              disabled={idx === currentFloorRooms.length - 1}
                              onClick={() => {
                                const copy = [...currentFloorRooms];
                                [copy[idx], copy[idx + 1]] = [
                                  copy[idx + 1],
                                  copy[idx],
                                ];
                                updateFloorRooms(activeFloor, copy);
                              }}
                              className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#F4F8F6] disabled:opacity-35"
                            >
                              <ArrowDown size={13} />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                updateFloorRooms(
                                  activeFloor,
                                  currentFloorRooms.filter((_, i) => i !== idx)
                                )
                              }
                              className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#FEF2F2] text-[#B91C1C]"
                            >
                              <Trash2 size={13} />
                            </button>
                          </li>
                        ))
                      )}
                    </ul>

                    <form onSubmit={handleAddRoom} className="flex gap-1.5">
                      <input
                        type="text"
                        value={newRoomName}
                        onChange={(e) => setNewRoomName(e.target.value)}
                        placeholder={`Add room on ${formatFloorLabel(activeFloor)}…`}
                        className="min-h-[36px] flex-1 rounded-xl bg-[#F4F8F6] px-2.5 text-xs font-medium text-ink"
                      />
                      <button
                        type="submit"
                        className="inline-flex min-h-[36px] items-center gap-1 rounded-xl bg-primary px-3 text-xs font-bold text-white"
                      >
                        <Plus size={13} />
                        Add
                      </button>
                    </form>
                  </div>
                </div>
              )}

            {inspectorTab === 'inspect' &&
              tool !== 'test_route' &&
              !selectedBuilding &&
              !selectedNode &&
              !selectedEdge && (
                <div className="rounded-button bg-[#F7FAF9] p-4 text-center text-xs text-muted">
                  Click any building, path node, or edge on the map to inspect
                  or edit it.
                </div>
              )}
          </div>
        </section>
      </div>

      {/* New Building Details Modal */}
      {pendingNewBuilding && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4 backdrop-blur-[2px]"
        >
          <form
            onSubmit={handleConfirmNewBuilding}
            className="w-full max-w-[440px] rounded-card bg-white p-5 shadow-soft"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-ink">
                  Add New Building
                </h2>
                <p className="mt-0.5 text-xs font-medium text-muted">
                  Footprint area: <strong>{pendingNewBuilding.areaM2} m²</strong>{' '}
                  • {pendingNewBuilding.ring.length} corners
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPendingNewBuilding(null)}
                className="rounded-full p-1 text-muted hover:bg-[#F4F8F6] hover:text-ink"
              >
                <X size={16} />
              </button>
            </div>

            {(pendingNewBuilding.areaM2 < 10 ||
              pendingNewBuilding.selfIntersecting) && (
              <div className="mt-3 rounded-button bg-[#FEF2F2] px-3 py-2 text-xs font-semibold text-[#991B1B]">
                {pendingNewBuilding.selfIntersecting
                  ? 'Warning: polygon edges cross each other (self-intersecting).'
                  : 'Warning: building footprint is smaller than 10 m².'}
              </div>
            )}

            <div className="mt-3.5 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-bold text-ink">
                  Building name *
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  value={pendingNewBuilding.name}
                  onChange={(e) =>
                    setPendingNewBuilding((p) =>
                      p ? { ...p, name: e.target.value } : p
                    )
                  }
                  placeholder="Gedung Baru"
                  className="min-h-[38px] w-full rounded-button bg-[#F4F8F6] px-3 text-xs font-semibold text-ink focus:bg-white focus:outline-none focus:ring-2 focus:ring-primary"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-bold text-ink">
                  Short name *
                </label>
                <input
                  type="text"
                  required
                  value={pendingNewBuilding.shortName}
                  onChange={(e) =>
                    setPendingNewBuilding((p) =>
                      p ? { ...p, shortName: e.target.value } : p
                    )
                  }
                  placeholder="GB"
                  className="min-h-[38px] w-full rounded-button bg-[#F4F8F6] px-3 text-xs font-semibold text-ink focus:bg-white focus:outline-none focus:ring-2 focus:ring-primary"
                />
              </div>
            </div>

            <div className="mt-3 grid grid-cols-3 gap-2.5">
              <div>
                <label className="mb-1 block text-xs font-bold text-ink">
                  Category
                </label>
                <select
                  value={pendingNewBuilding.category ?? ''}
                  onChange={(e) =>
                    setPendingNewBuilding((p) =>
                      p
                        ? {
                            ...p,
                            category: (e.target.value || null) as BuildingCategory,
                          }
                        : p
                    )
                  }
                  className="min-h-[38px] w-full rounded-button bg-[#F4F8F6] px-2 text-xs font-semibold text-ink"
                >
                  <option value="">None</option>
                  {ALLOWED_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-bold text-ink">
                  Floors (1–60)
                </label>
                <input
                  type="number"
                  min={1}
                  max={60}
                  value={pendingNewBuilding.floors}
                  onChange={(e) =>
                    setPendingNewBuilding((p) =>
                      p ? { ...p, floors: Number(e.target.value) || 1 } : p
                    )
                  }
                  className="min-h-[38px] w-full rounded-button bg-[#F4F8F6] px-2.5 text-xs font-semibold text-ink"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-bold text-ink">
                  Hours
                </label>
                <input
                  type="text"
                  value={pendingNewBuilding.hours}
                  onChange={(e) =>
                    setPendingNewBuilding((p) =>
                      p ? { ...p, hours: e.target.value } : p
                    )
                  }
                  placeholder="07:00-18:00"
                  className="min-h-[38px] w-full rounded-button bg-[#F4F8F6] px-2.5 text-xs font-semibold text-ink"
                />
              </div>
            </div>

            <div className="mt-3">
              <label className="mb-1 block text-xs font-bold text-ink">
                Description
              </label>
              <textarea
                rows={2}
                value={pendingNewBuilding.description}
                onChange={(e) =>
                  setPendingNewBuilding((p) =>
                    p ? { ...p, description: e.target.value } : p
                  )
                }
                placeholder="Optional building description…"
                className="w-full rounded-button bg-[#F4F8F6] p-2.5 text-xs font-medium text-ink focus:bg-white focus:outline-none focus:ring-2 focus:ring-primary"
              />
            </div>

            <label className="mt-3 flex cursor-pointer items-center gap-2 rounded-button bg-[#F4F8F6] px-3 py-2.5 text-xs font-semibold text-ink">
              <input
                type="checkbox"
                checked={pendingNewBuilding.autoConnectEntrance}
                onChange={(e) =>
                  setPendingNewBuilding((p) =>
                    p ? { ...p, autoConnectEntrance: e.target.checked } : p
                  )
                }
                className="h-4 w-4 accent-primary"
              />
              <span>
                Auto-connect entrance to nearest walking path (enables routing)
              </span>
            </label>

            <div className="mt-4 flex gap-2">
              <button
                type="button"
                onClick={() => setPendingNewBuilding(null)}
                className="min-h-[42px] flex-1 rounded-button bg-[#EEF1F0] text-sm font-bold text-ink"
              >
                Keep drawing
              </button>
              <button
                type="submit"
                className="min-h-[42px] flex-1 rounded-button bg-primary text-sm font-bold text-[#14201C] hover:bg-[#25be89]"
              >
                Add Building
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Confirm Delete / Reset Modal */}
      {confirmAction && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4 backdrop-blur-[2px]"
        >
          <div className="w-full max-w-[360px] rounded-card bg-white p-5 shadow-soft">
            <h2 className="text-base font-bold text-ink">
              {confirmAction.kind === 'delete_building'
                ? `Delete ${confirmAction.name}?`
                : confirmAction.kind === 'reset_all'
                  ? 'Reset all to original data?'
                  : `Reset ${confirmAction.name}?`}
            </h2>
            <p className="mt-1.5 text-xs font-medium text-muted">
              {confirmAction.kind === 'delete_building'
                ? 'This removes the building polygon, info, and its entrance node link. You can still Undo right after.'
                : 'This reverts your local draft back to the original campus data files. You can still Undo right after.'}
            </p>
            <div className="mt-4 flex gap-2">
              <button
                type="button"
                onClick={() => setConfirmAction(null)}
                className="min-h-[42px] flex-1 rounded-button bg-[#EEF1F0] text-sm font-bold text-ink"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={executeConfirmAction}
                className="min-h-[42px] flex-1 rounded-button bg-[#EF4444] text-sm font-bold text-white"
              >
                {confirmAction.kind === 'delete_building' ? 'Delete' : 'Reset'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Import Diff Confirmation Modal */}
      {pendingImport && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4 backdrop-blur-[2px]"
        >
          <div className="w-full max-w-[440px] rounded-card bg-white p-5 shadow-soft">
            <h2 className="text-base font-bold text-ink">Confirm Map Import</h2>
            <p className="mt-1 text-xs font-medium text-muted">
              Source: <code>{pendingImport.sourceLabel}</code>
            </p>

            {pendingImport.diff.totalChanges === 0 ? (
              <div className="mt-3 flex items-center gap-2 rounded-button bg-mint/50 p-3 text-xs font-bold text-[#156A4D]">
                <CheckCircle2 size={15} />
                <span>Zero diff — imported data matches your current draft.</span>
              </div>
            ) : (
              <div className="mt-3 rounded-button bg-[#F7FAF9] p-3 text-xs">
                <ul className="flex flex-col gap-1 font-medium text-ink">
                  <li>
                    Buildings added: <strong>{pendingImport.diff.buildingsAdded.length}</strong>
                  </li>
                  <li>
                    Buildings changed: <strong>{pendingImport.diff.buildingsChanged.length}</strong>
                  </li>
                  <li>
                    Buildings removed: <strong>{pendingImport.diff.buildingsRemoved.length}</strong>
                  </li>
                  <li>
                    Nodes added / removed:{' '}
                    <strong>
                      +{pendingImport.diff.nodesAdded} / -
                      {pendingImport.diff.nodesRemoved}
                    </strong>
                  </li>
                  <li>
                    Edges added / removed:{' '}
                    <strong>
                      +{pendingImport.diff.edgesAdded} / -
                      {pendingImport.diff.edgesRemoved}
                    </strong>
                  </li>
                </ul>
              </div>
            )}

            <div className="mt-4 flex gap-2">
              <button
                type="button"
                onClick={() => setPendingImport(null)}
                className="min-h-[42px] flex-1 rounded-button bg-[#EEF1F0] text-sm font-bold text-ink"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  commitState(pendingImport.nextState);
                  setUsedBuildingIds((prev) =>
                    Array.from(
                      new Set([
                        ...prev,
                        ...pendingImport.nextState.buildings.features.map(
                          (f) => f.properties.id
                        ),
                      ])
                    )
                  );
                  setPendingImport(null);
                }}
                className="min-h-[42px] flex-1 rounded-button bg-primary text-sm font-bold text-ink"
              >
                Apply import
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
