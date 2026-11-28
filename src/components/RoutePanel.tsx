import { useMemo, useState } from 'react';
import {
  Accessibility,
  AlertTriangle,
  ArrowLeft,
  ArrowUp,
  ArrowUpDown,
  Check,
  CircleDot,
  Compass,
  CornerUpLeft,
  CornerUpRight,
  DoorOpen,
  Eye,
  Footprints,
  MapPin,
  Navigation,
  Pause,
  Play,
  Plus,
  Share2,
  X,
} from 'lucide-react';
import { getLiveCampusData } from '../lib/campusData';
import { ENABLE_NAV3D, SHOW_DEV_TOOLS } from '../lib/constants';
import {
  buildTurnByTurnPlan,
  type RouteStepIcon,
} from '../lib/indoorFloorPlan';
import { distanceMeters, type RouteResult } from '../lib/routing';
import {
  useAppStore,
  type RouteStatus,
  type SimSpeed,
} from '../store/useAppStore';
import type { Building } from '../types';

interface RoutePanelProps {
  building: Building;
  route: RouteResult | null;
  routeStatus: RouteStatus;
  onEndRoute: () => void;
  onBackToBuilding: () => void;
  onDriftTest?: () => void;
  variant?: 'sheet' | 'sidebar';
}

const SIM_SPEEDS: SimSpeed[] = [1, 3, 6];

function StepIcon({ icon }: { icon: RouteStepIcon }) {
  switch (icon) {
    case 'start':
      return <CircleDot size={17} strokeWidth={2} className="shrink-0 text-ink" />;
    case 'straight':
      return <ArrowUp size={17} strokeWidth={2} className="shrink-0 text-ink" />;
    case 'right':
      return (
        <CornerUpRight size={17} strokeWidth={2} className="shrink-0 text-ink" />
      );
    case 'left':
      return (
        <CornerUpLeft size={17} strokeWidth={2} className="shrink-0 text-ink" />
      );
    case 'enter':
      return (
        <DoorOpen size={17} strokeWidth={2} className="shrink-0 text-primary" />
      );
    case 'elevator':
      return (
        <Accessibility
          size={17}
          strokeWidth={2}
          className="shrink-0 text-[#2563EB]"
        />
      );
    case 'stairs':
      return (
        <ArrowUpDown size={17} strokeWidth={2} className="shrink-0 text-ink" />
      );
    case 'arrive':
      return <MapPin size={17} strokeWidth={2} className="shrink-0 text-accent" />;
  }
}

export function RoutePanel({
  building,
  route,
  routeStatus,
  onEndRoute,
  onBackToBuilding,
  onDriftTest,
  variant = 'sheet',
}: RoutePanelProps) {
  const cameraMode = useAppStore((s) => s.cameraMode);
  const setCameraMode = useAppStore((s) => s.setCameraMode);
  const enterNav3D = useAppStore((s) => s.enterNav3D);
  const positionSource = useAppStore((s) => s.positionSource);
  const setPositionSource = useAppStore((s) => s.setPositionSource);
  const distanceAlongM = useAppStore((s) => s.distanceAlongM);
  const simSpeed = useAppStore((s) => s.simSpeed);
  const setSimSpeed = useAppStore((s) => s.setSimSpeed);
  const simPlaying = useAppStore((s) => s.simPlaying);
  const setSimPlaying = useAppStore((s) => s.setSimPlaying);
  const selectedFloor = useAppStore((s) => s.selectedFloor);
  const selectedRoomName = useAppStore((s) => s.selectedRoomName);
  const accessibleRoute = useAppStore((s) => s.accessibleRoute);
  const setAccessibleRoute = useAppStore((s) => s.setAccessibleRoute);
  const extraDestinations = useAppStore((s) => s.extraDestinations);
  const addExtraDestination = useAppStore((s) => s.addExtraDestination);
  const removeExtraDestination = useAppStore((s) => s.removeExtraDestination);

  const [addingStop, setAddingStop] = useState(false);
  const [nextStopBuildingId, setNextStopBuildingId] = useState('');
  const [sharedCopied, setSharedCopied] = useState(false);

  const allBuildings = useMemo(() => getLiveCampusData().buildings, []);

  const turnByTurn = useMemo(() => {
    if (!route) return null;
    const extraStops = extraDestinations.map((stop) => {
      const targetB = allBuildings.find((b) => b.id === stop.buildingId);
      const estM = targetB
        ? distanceMeters(building.entrance, targetB.entrance)
        : 45;
      return {
        buildingName: stop.buildingName,
        floor: stop.floor,
        roomName: stop.roomName,
        estimatedExtraM: estM,
      };
    });
    return buildTurnByTurnPlan({
      route,
      building,
      floorKey: selectedFloor,
      targetRoomName: selectedRoomName,
      accessibleRoute,
      extraStops,
    });
  }, [
    route,
    building,
    selectedFloor,
    selectedRoomName,
    accessibleRoute,
    extraDestinations,
    allBuildings,
  ]);

  const isSheet = variant === 'sheet';
  const isNav3D = ENABLE_NAV3D && cameraMode === 'nav3d';

  if (routeStatus === 'no_path' || !route || !turnByTurn) {
    return (
      <section
        aria-label="No walking path found"
        className={
          isSheet
            ? 'pointer-events-auto mx-4 mb-3 flex flex-col gap-3 rounded-card bg-white p-4 shadow-soft'
            : 'flex flex-col gap-3 rounded-card bg-[#F7FAF9] p-4 shadow-soft-sm'
        }
      >
        <div className="flex items-start gap-3">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[#FFF3EB] text-accent">
            <AlertTriangle size={20} strokeWidth={1.8} />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-bold text-ink md:text-lg">
              No walking path found
            </h2>
            <p className="mt-0.5 text-xs font-medium text-muted md:text-sm">
              Could not find a connected campus path to {building.name}.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onBackToBuilding}
          className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-button bg-[#EEF1F0] px-4 py-2.5 text-sm font-bold text-ink transition-colors hover:bg-[#E2E7E5] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <ArrowLeft size={16} strokeWidth={1.8} />
          <span>Back</span>
        </button>
      </section>
    );
  }

  const remainingMeters = Math.max(0, turnByTurn.totalMeters - Math.round(distanceAlongM));
  const remainingMin = Math.max(1, Math.ceil(remainingMeters / 80));

  async function handleShareRoute() {
    if (!turnByTurn) return;
    const summary = [
      `TitikTemu Route to ${selectedRoomName ? `${selectedRoomName} — ` : ''}${building.name} (${turnByTurn.floorBadge})`,
      `about ${remainingMin} min (${remainingMeters} m)${accessibleRoute ? ' • Accessible (wheelchair)' : ''}`,
      ...turnByTurn.steps.map((s, i) => `${i + 1}. ${s.text}`),
    ].join('\n');
    try {
      await navigator.clipboard.writeText(summary);
      setSharedCopied(true);
      window.setTimeout(() => setSharedCopied(false), 2200);
    } catch {
      // Fallback ignored
    }
  }

  function handleConfirmAddStop() {
    if (!nextStopBuildingId) return;
    const b = allBuildings.find((x) => x.id === nextStopBuildingId);
    if (!b) return;
    addExtraDestination({
      buildingId: b.id,
      buildingName: b.name,
      floor: '1',
      roomName: b.rooms['1']?.[0] ?? null,
    });
    setNextStopBuildingId('');
    setAddingStop(false);
  }

  return (
    <section
      aria-label={`Walking route to ${building.name}`}
      className={
        isSheet
          ? 'pointer-events-auto mx-3 mb-2 flex max-h-[62dvh] flex-col gap-3 overflow-y-auto overscroll-contain rounded-card bg-white p-4 shadow-soft sm:mx-4 sm:mb-3'
          : 'flex flex-col gap-3.5 rounded-card bg-[#F7FAF9] p-4 shadow-soft-sm'
      }
    >
      {/* Top Bar: Badge + Close */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-mint px-2.5 py-0.5 text-xs font-bold text-[#156A4D]">
              <Footprints size={13} strokeWidth={2} />
              {isNav3D ? 'Navigation 3D' : 'Walking route'}
            </span>
            {isNav3D && positionSource === 'sim' && (
              <span className="rounded-full bg-[#EEF1F0] px-2.5 py-0.5 text-[11px] font-bold text-ink">
                Simulated walk
              </span>
            )}
          </div>
          <h2 className="mt-1.5 text-base font-bold leading-snug text-ink md:text-lg">
            {selectedRoomName ? `${selectedRoomName}` : building.name}
          </h2>
          {selectedRoomName && (
            <p className="text-xs font-medium text-muted">{building.name}</p>
          )}
        </div>

        <button
          type="button"
          onClick={onEndRoute}
          aria-label="End route"
          className="-mr-1 -mt-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-muted transition-colors hover:bg-[#EEF1F0] hover:text-ink"
        >
          <X size={18} strokeWidth={1.8} />
        </button>
      </div>

      {/* Accessible route (wheelchair) checkbox — matching reference UI */}
      <label className="flex cursor-pointer items-center gap-2.5 text-sm font-medium text-ink">
        <input
          type="checkbox"
          checked={accessibleRoute}
          onChange={(e) => setAccessibleRoute(e.target.checked)}
          className="h-4 w-4 rounded border-[#CBD5E1] accent-primary"
        />
        <span>Accessible route (wheelchair)</span>
      </label>

      {/* Summary line: about X min  Y m  [GF] */}
      <div className="flex items-center gap-2.5">
        <span className="text-base font-extrabold text-ink">
          about {remainingMin} min
        </span>
        <span className="text-sm font-semibold text-muted">
          {remainingMeters} m
        </span>
        <span className="rounded-md border border-[#D4DFDA] bg-white px-2 py-0.5 text-xs font-bold text-ink">
          {turnByTurn.floorBadge}
        </span>
      </div>

      {/* Estimated / manual edge note */}
      {route.usesManual && (
        <div className="flex items-start gap-2 rounded-button bg-[#FFF7F0] px-3 py-2 text-xs font-medium text-[#8C4A1C]">
          <AlertTriangle
            size={15}
            strokeWidth={1.8}
            className="mt-0.5 shrink-0 text-accent"
          />
          <span>Part of this route is estimated. Path to be verified.</span>
        </div>
      )}

      {/* Turn-by-Turn Directions List */}
      <ol className="flex flex-col gap-2.5 rounded-button bg-white p-3 shadow-soft-sm">
        {turnByTurn.steps.map((step) => (
          <li
            key={step.id}
            className="flex items-center gap-3 text-sm font-medium text-ink"
          >
            <StepIcon icon={step.icon} />
            <span className="leading-snug">{step.text}</span>
          </li>
        ))}
      </ol>

      {/* Extra stops chips (if added) */}
      {extraDestinations.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {extraDestinations.map((stop, idx) => (
            <span
              key={`${stop.buildingId}-${idx}`}
              className="inline-flex items-center gap-1 rounded-full bg-mint px-2.5 py-1 text-xs font-bold text-[#156A4D]"
            >
              <span>+ {stop.buildingName}</span>
              <button
                type="button"
                aria-label={`Remove ${stop.buildingName}`}
                onClick={() => removeExtraDestination(idx)}
                className="rounded-full p-0.5 hover:bg-white/60"
              >
                <X size={12} />
              </button>
            </span>
          ))}
        </div>
      )}

      {/* + Add destination + Share (matching reference UI) */}
      <div className="flex flex-col gap-2">
        {addingStop ? (
          <div className="flex items-center gap-1.5 rounded-button bg-white p-2 shadow-soft-sm">
            <select
              value={nextStopBuildingId}
              onChange={(e) => setNextStopBuildingId(e.target.value)}
              className="min-h-[38px] flex-1 rounded-xl bg-[#F4F8F6] px-2.5 text-xs font-semibold text-ink"
            >
              <option value="">Choose next building…</option>
              {allBuildings
                .filter((b) => b.id !== building.id)
                .map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} ({b.shortName})
                  </option>
                ))}
            </select>
            <button
              type="button"
              disabled={!nextStopBuildingId}
              onClick={handleConfirmAddStop}
              className="min-h-[38px] rounded-xl bg-primary px-3 text-xs font-bold text-white disabled:opacity-40"
            >
              Add
            </button>
            <button
              type="button"
              onClick={() => setAddingStop(false)}
              className="min-h-[38px] rounded-xl bg-[#EEF1F0] px-2.5 text-xs font-bold text-ink"
            >
              Cancel
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setAddingStop(true)}
            className="inline-flex min-h-[40px] items-center justify-center gap-1.5 self-start rounded-button border border-[#DCE4E1] bg-white px-3.5 text-xs font-bold text-ink transition-colors hover:bg-[#F4F8F6]"
          >
            <Plus size={15} strokeWidth={2.2} />
            <span>Add destination</span>
          </button>
        )}

        <button
          type="button"
          onClick={handleShareRoute}
          className="flex min-h-[42px] w-full items-center justify-center gap-2 rounded-button border border-[#DCE4E1] bg-white px-4 text-sm font-bold text-ink transition-colors hover:bg-[#F4F8F6]"
        >
          {sharedCopied ? (
            <>
              <Check size={15} strokeWidth={2.2} className="text-primary" />
              <span>Route copied to clipboard</span>
            </>
          ) : (
            <>
              <Share2 size={15} strokeWidth={2} />
              <span>Share</span>
            </>
          )}
        </button>
      </div>

      {/* Navigation 3D controls */}
      {isNav3D ? (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-button bg-[#F4F8F6] px-3 py-2 md:bg-white">
            <button
              type="button"
              onClick={() =>
                setPositionSource(positionSource === 'sim' ? 'gps' : 'sim')
              }
              aria-pressed={positionSource === 'sim'}
              className={`min-h-[36px] rounded-full px-3 text-xs font-bold transition-colors ${
                positionSource === 'sim'
                  ? 'bg-mint text-[#156A4D]'
                  : 'bg-[#EEF1F0] text-muted hover:text-ink'
              }`}
            >
              Simulate walk: {positionSource === 'sim' ? 'On' : 'Off'}
            </button>

            {positionSource === 'sim' && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setSimPlaying(!simPlaying)}
                  aria-label={
                    simPlaying ? 'Pause simulated walk' : 'Play simulated walk'
                  }
                  className="flex h-9 w-9 items-center justify-center rounded-full bg-primary text-white shadow-soft-sm hover:bg-[#25be89]"
                >
                  {simPlaying ? (
                    <Pause size={15} strokeWidth={2.2} />
                  ) : (
                    <Play size={15} strokeWidth={2.2} />
                  )}
                </button>
                {SIM_SPEEDS.map((spd) => (
                  <button
                    key={spd}
                    type="button"
                    aria-pressed={simSpeed === spd}
                    onClick={() => setSimSpeed(spd)}
                    className={`min-h-[36px] min-w-[36px] rounded-full px-2 text-xs font-bold ${
                      simSpeed === spd
                        ? 'bg-ink text-white'
                        : 'bg-[#EEF1F0] text-ink hover:bg-mint/60'
                    }`}
                  >
                    {spd}x
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setCameraMode('overview3d')}
              className="flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-button bg-[#EEF1F0] px-3 text-xs font-bold text-ink hover:bg-mint/60"
            >
              <Compass size={15} strokeWidth={1.8} />
              <span>Overview</span>
            </button>
            <button
              type="button"
              onClick={() => setCameraMode('2d')}
              className="flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-button bg-[#EEF1F0] px-3 text-xs font-bold text-ink hover:bg-mint/60"
            >
              <Eye size={15} strokeWidth={1.8} />
              <span>2D</span>
            </button>
            {SHOW_DEV_TOOLS && onDriftTest && (
              <button
                type="button"
                onClick={onDriftTest}
                className="flex min-h-[40px] items-center justify-center rounded-button bg-[#FFF3EB] px-3 text-xs font-bold text-[#8C4A1C]"
              >
                Drift 40 m
              </button>
            )}
          </div>
        </div>
      ) : (
        ENABLE_NAV3D && (
          <button
            type="button"
            onClick={enterNav3D}
            className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-button bg-primary px-4 py-2.5 text-sm font-bold text-white shadow-soft-sm transition-colors hover:bg-[#25be89]"
          >
            <Navigation size={16} strokeWidth={1.8} />
            <span>Start walking</span>
          </button>
        )
      )}

      {/* Action Buttons: Back to building + End route */}
      <div className="flex items-center gap-2.5">
        <button
          type="button"
          onClick={onBackToBuilding}
          className="flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-button bg-[#EEF1F0] px-3.5 py-2.5 text-sm font-bold text-ink transition-colors hover:bg-[#E2E7E5]"
        >
          <ArrowLeft size={16} strokeWidth={1.8} />
          <span>Back</span>
        </button>

        <button
          type="button"
          onClick={onEndRoute}
          className="flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-button bg-accent px-4 py-2.5 text-sm font-bold text-white shadow-soft-sm transition-colors hover:bg-[#f07b2e]"
        >
          <span>End route</span>
        </button>
      </div>
    </section>
  );
}
