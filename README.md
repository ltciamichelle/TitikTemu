# TitikTemu

A mobile-first, desktop-responsive campus navigation, indoor floor guide, opt-in social map, and local staff map editor prototype for **Universitas Tarumanagara (UNTAR) Kampus 1** (Jakarta).

Built with **Vite + React + TypeScript + Tailwind CSS + MapLibre GL JS + Zustand** — completely tile-free and API-key-free.

---

## Features

### Student & Visitor Map
- **Custom Pastel & Illustrated Map (MapLibre GL JS)**
  - No external map tiles, no glyphs, and no API keys required.
  - **2D Top View**, **Overview 3D** (isometric pastel extrusions with roof-lifted pins), and **Navigation 3D** (behind-the-user follow camera at `pitch: 66°`, glowing route split into walked vs. remaining segments, flat ground heading cone, maneuver arrow + distance bubble, top instruction banner, and arrival card).
  - **Illustrated visual style**: precomputed soft SE shadows, floor bands with glass tint, inset roof caps, deterministic pastel context blocks, warm road curbs, campus paving tint, and Poisson-disc decorative trees that keep clear of all buildings and walking paths.
- **2D & 3D Cutaway Indoor Floor Plans**
  - Selecting any building lets users inspect the interior of each floor (`B1`, `L1..L{n}`) in **both 2D and 3D** using a floating vertical floor slider and horizontal floor chips.
  - Procedurally generates an architectural layout from the rooms attached to each floor in [buildingInfo.json](src/data/buildingInfo.json) — including a central corridor, **Lift** & **Stairs** core, color-coded room blocks, and clickable room labels.
  - In **3D mode**, the roof and floors above the selected level cleanly slice away so users look straight into the active floor at its elevation.
- **Exact Floor & Side Turn-by-Turn Routing**
  - Pure TypeScript binary-heap Dijkstra engine ([routing.ts](src/lib/routing.ts)) over [paths.json](src/data/paths.json) combined with indoor corridor routing ([indoorFloorPlan.ts](src/lib/indoorFloorPlan.ts)).
  - Routes extend **all the way inside the building** to the exact target room, floor, and corridor side (`left` or `right`), with a 3D elevated route ribbon in cutaway view.
  - Includes **Accessible route (wheelchair)** toggle (routes via elevator instead of stairs), step-by-step directions, **`+ Add destination`** multi-stop support, **`Share`** (copies route steps to clipboard), and **Simulated walk** (`1x`, `3x`, `6x`, play/pause) in **both 2D and 3D** as well as real GPS mode.
- **Live Open / Closed Operating Hours**
  - Real-time operating-hours evaluator ([hours.ts](src/lib/hours.ts)) displaying live **Open** / **Closed** badges and opening/closing times on Building Cards, Campus Spots carousel cards, and Search Results.
- **Interactive First-Visit App Tour**
  - Spotlight step-by-step guide ([AppTour.tsx](src/components/AppTour.tsx)) pointing at real buttons in the app (Search, 2D/3D toggle, Friends tab, Map controls, and Guide button).
  - Auto-shows once per device (`localStorage`), with a small **`i`** button on the map to replay anytime.
- **Responsive Single-Tree Layout & Onboarding**
  - **Mobile (`< 768px`)**: edge-to-edge `100dvh` map, floating search bar, bottom sheet (peek/expand/swipe-down), Campus Spots carousel, and floating bottom tab bar.
  - **Tablet (`768–1023px`)**: full-screen map with a `340px` floating left panel.
  - **Desktop (`≥ 1024px`)**: `400px` docked left sidebar + edge-to-edge map, plus split-screen desktop onboarding/login flow.
- **Privacy-First Friends Tab (Mock Repository)**
  - Clean `FriendsRepo` interface ([friendsRepo.ts](src/lib/friendsRepo.ts)) backed by `MockFriendsRepo` so Supabase can drop in later without changing UI components.
  - Enforces all visibility rules in `isVisibleOnMap`: accepted friendship, `shareOn`, `!ghost`, non-expired, and toggled on in your list.
  - Building-level presence only, first-time privacy consent modal, instant Ghost mode, automatic stop after 2 hours (or 60 seconds in `?demo=1`), and one-tap *"Stop sharing and clear my data"*.

---

### University Staff Map Editor (`#/admin`)
A local-only campus map editor built for university staff to maintain buildings, walking paths, entrances, and room directories without a backend:

- **Tools**:
  - **Select**: inspect and edit any building, path node, or path edge.
  - **Draw building**: click to place corners (live area in `m²`, click first corner or press `Enter` to finish, `Esc` to cancel), fill in the **Add New Building** modal (name, short name, category, floors, hours, description), and optionally auto-connect an entrance to the nearest walking path. Newly drawn buildings sync live to the prototype map via `localStorage`.
  - **Edit building**: drag vertices, click `+` midpoints to insert corners, right-click corners to remove (minimum 3), `Shift + drag` to move the whole building, or delete with confirmation.
  - **Draw & Edit path**: click to draw walking paths (auto-snaps to nodes within 3 m and splits edges), drag nodes with connected edges following, merge two nodes, toggle `manual: true` (estimated edges), or delete nodes/edges.
  - **Set entrance**: click near a building to place/reconnect its entrance node and display connection distance (warns above 20 m).
  - **Test route**: pick any two buildings and run the existing Dijkstra router to verify distance, walk time, estimated-edge usage, or disconnected components.
  - **Layer toggles**: toggle `context`, `nodes`, `edges`, and `labels`.
- **Safety Nets, Validation & Import/Export**:
  - 60-step Undo/Redo (`Ctrl+Z` / `Ctrl+Y`), keyboard shortcuts (`Esc`, `Enter`, `Delete`), debounced `localStorage` autosave, `beforeunload` warning for unexported changes, **Reset item**, and **Reset all to original data**.
  - **Validation & Graph Checks**: checks geometry, connectivity, estimated edges, and full building-to-building route matrix, with **Go to** links and one-click **Quick Fixes**.
  - **Import & Export**: download `buildings.geojson`, `paths.json`, `buildingInfo.json`, a combined bundle (`titiktemu-map-bundle.json`), or a Markdown report (`campus-map-report.md`); import individual files or a bundle with shape validation and a diff confirmation modal.

> **Honesty & Security Note:** The Map Editor is **local-only** with **no login, no backend, and no network calls**. Changes stay in your browser until you export. It is gated behind `VITE_ENABLE_ADMIN=true` (defaults to `false`, so standard public builds contain **zero** admin code). For prototype & judge evaluation on Vercel, `vercel.json` builds with `VITE_ENABLE_ADMIN=true` and exposes a clearly labeled **"University Staff Login (Map Editor) · FOR DEMO ONLY · STAFF ONLY"** link on the onboarding/login screen.

---

## Data & Honesty Notes

- **Real geometry**: Building footprints (`src/data/buildings.geojson`), surrounding context footprints (`src/data/context.geojson`), and walking paths (`src/data/paths.json`) are derived from **© OpenStreetMap contributors (ODbL)**.
- **Prototype campus directory**: Room/floor listings in `src/data/buildingInfo.json` were transcribed from the official UNTAR Kampus S Parman map (mapped from old building letters A–H to current names I, M, P, J dan L, K, R), and operating hours are prototype estimates until confirmed on site.
- **Estimated heights & interiors**: 3D building heights (`floors × 3.5 m`) and procedural room layouts are visual prototype representations.
- **Demo friends**: All users and presence data in the Friends tab are mock demo data labeled with a **"Demo data"** chip.

---

## Getting Started

### Prerequisites
- Node.js 18+ and npm

### Install & Run
```bash
npm install
npm run dev
```
Open http://localhost:5173/ (or http://localhost:5173/?demo=1 for demo mode).

To run locally with the **Staff Map Editor** enabled:
```powershell
# PowerShell
$env:VITE_ENABLE_ADMIN='true'; npm run dev
```
```bash
# macOS / Linux / Git Bash
VITE_ENABLE_ADMIN=true npm run dev
```
Then open http://localhost:5173/#/admin (or use the **University Staff Login** button on the onboarding screen).

### Test & Build
```bash
npm test        # Run all 5 Vitest suites (40 tests: routing, navigation, friends, validation, map editor)
npm run build   # TypeScript check (tsc -b) + zero-admin public Vite bundle (VITE_ENABLE_ADMIN=false)
```

---

## Feature Flags (`.env` / Environment Variables)

| Variable | Default | Description |
| --- | --- | --- |
| `VITE_ENABLE_3D` | `true` | Enables the 2D/3D toggle and 3D fill-extrusion view. |
| `VITE_ENABLE_NAV3D` | `true` | Enables Navigation 3D follow camera (requires `VITE_ENABLE_3D`). |
| `VITE_ENABLE_ILLUSTRATED` | `true` | Enables decorative illustrated map layers (shadows, bands, roofs, trees). |
| `VITE_SHOW_DEV_TOOLS` | `false` | Dev-only controls: `"Flat / Illustrated"` switch and `"Drift 40 m"` off-route test button. |
| `VITE_SHOW_DATA_NOTES` | `false` | Dev-only floor source verification note on Building Cards. |
| `VITE_ENABLE_ADMIN` | `false` | Enables the local Staff Map Editor (`#/admin`). When `false`, Vite tree-shakes all admin code out of the production bundle. Enabled in [vercel.json](vercel.json) for prototype demos. |

---

## Project Structure

```text
src/
├── components/
│   ├── admin/           # AdminLite (Map Editor), AdminMap, AdminValidationPanel
│   ├── AppTour.tsx      # First-visit interactive spotlight tour
│   ├── OnboardingFlow.tsx
│   ├── Layout.tsx, Sidebar.tsx, BottomTabBar.tsx
│   ├── MapView.tsx, MapControls.tsx, ViewModeToggle.tsx, VerticalFloorControl.tsx
│   ├── BuildingCard.tsx, PlaceCardsCarousel.tsx, SearchBar.tsx, SearchResults.tsx
│   ├── RoutePanel.tsx, ArrivalCard.tsx, NavBanner.tsx, NavGroundMarkers.tsx
│   └── FriendsPanel.tsx, FriendPin.tsx, FriendCard.tsx, PrivacyConsentModal.tsx, AddFriendModal.tsx
├── data/                # buildings.geojson, context.geojson, paths.json,
│                        # buildingInfo.json, buildingStyle.json, featuredPlaces.json
├── hooks/               # useMediaQuery.ts
├── lib/                 # routing.ts (+ tests), navigation.ts (+ tests),
│                        # friendsRepo.ts (+ tests), validate.ts (+ tests),
│                        # mapEditorGeo.ts (+ mapEditor.test.ts), indoorFloorPlan.ts,
│                        # campusData.ts, hours.ts, illustrated.ts, mapStyle.ts,
│                        # geo.ts, cameraConfig.ts, constants.ts
├── store/               # useAppStore.ts (Zustand)
└── types/               # index.ts
```

---

## Attribution

Map data © OpenStreetMap contributors (ODbL).
