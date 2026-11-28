/**
 * Live Campus Data loader for TitikTemu.
 * Reads baseline static data files, and in the browser merges any saved
 * local Map Editor draft from localStorage so buildings/paths added by
 * university staff appear immediately on the main campus map.
 */
import buildingsRaw from '../data/buildings.geojson?raw';
import buildingInfoData from '../data/buildingInfo.json';
import pathsData from '../data/paths.json';
import type {
  Building,
  BuildingInfoMap,
  BuildingsGeoJSON,
  PathsGraph,
} from '../types';
import { extractBuildings } from './geo';

export const LS_EDITOR_KEY = 'titiktemu_map_editor_v1';
const CHANGE_EVENT = 'titiktemu:campus-data-changed';

export interface LiveCampusData {
  buildingsGeoJSON: BuildingsGeoJSON;
  paths: PathsGraph;
  info: BuildingInfoMap;
  buildings: Building[];
  isCustomDraft: boolean;
}

const BASE_BUILDINGS = JSON.parse(buildingsRaw) as BuildingsGeoJSON;
const BASE_PATHS = pathsData as unknown as PathsGraph;
const BASE_INFO = buildingInfoData as unknown as BuildingInfoMap;

export function getLiveCampusData(): LiveCampusData {
  if (typeof window !== 'undefined') {
    try {
      const raw = window.localStorage.getItem(LS_EDITOR_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as {
          version?: number;
          state?: {
            buildings?: BuildingsGeoJSON;
            paths?: PathsGraph;
            info?: BuildingInfoMap;
          };
        };
        if (
          parsed?.version === 1 &&
          parsed.state?.buildings?.type === 'FeatureCollection' &&
          Array.isArray(parsed.state.buildings.features) &&
          Array.isArray(parsed.state.paths?.nodes) &&
          Array.isArray(parsed.state.paths?.edges) &&
          parsed.state.info &&
          typeof parsed.state.info === 'object'
        ) {
          const buildingsGeoJSON = parsed.state.buildings;
          const paths = parsed.state.paths;
          const info = parsed.state.info;
          return {
            buildingsGeoJSON,
            paths,
            info,
            buildings: extractBuildings(buildingsGeoJSON, info),
            isCustomDraft: true,
          };
        }
      }
    } catch {
      // Fall back to baseline static data
    }
  }

  return {
    buildingsGeoJSON: BASE_BUILDINGS,
    paths: BASE_PATHS,
    info: BASE_INFO,
    buildings: extractBuildings(BASE_BUILDINGS, BASE_INFO),
    isCustomDraft: false,
  };
}

export function notifyCampusDataChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(CHANGE_EVENT));
  }
}

export function subscribeCampusData(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener(CHANGE_EVENT, listener);
  window.addEventListener('storage', listener);
  return () => {
    window.removeEventListener(CHANGE_EVENT, listener);
    window.removeEventListener('storage', listener);
  };
}
