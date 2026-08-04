# Architecture

## Overview

Aloft Companion Map is a local three-part application:

1. A Node.js HTTP server coordinates data sources and serves the web interface.
2. A PowerShell save reader deserializes the selected Aloft savegame through assemblies from the user's local game installation.
3. An optional BepInEx plugin exposes lightweight Unity runtime data and explicitly enabled native map actions over loopback-only HTTP endpoints.

The browser receives the persistent world model from the save reader and applies runtime data as an in-memory overlay. Telemetry is never written back. Only explicitly enabled waypoint and experimental teleport tools can request a native runtime action; source-save reading remains non-mutating.

## Components

### Save reader

`scripts/read-save.ps1` discovers the latest profile and world unless explicit environment overrides are provided. It reads compressed or uncompressed save files, loads ZeroFormatter and Aloft types from the local installation, and emits normalized JSON to standard output.

The normalized model contains source metadata, world geometry, player state, Home Island data, islands, sectors, clusters, Titans, and points of interest. Game assemblies are referenced in place and are not copied into the project.

### Application server

`server.mjs` binds to `127.0.0.1:4173`. It:

- launches the save reader in a hidden PowerShell process;
- stores the last successful normalized map in `.cache/map.json`;
- watches the save directory and debounces changes;
- polls the runtime bridge four times per second;
- merges slow world snapshots with lightweight player snapshots;
- publishes status, map, and runtime changes through Server-Sent Events;
- serves static files from `public/` with path-boundary validation.

If the runtime bridge disconnects, the server immediately returns to cached savegame mode.

### Runtime bridge

`runtime-bridge/RuntimeBridgePlugin.cs` is a BepInEx 5 plugin that binds to `127.0.0.1:52189`. Unity objects are read on the Unity main thread and converted to immutable JSON strings. A background listener serves only those prepared snapshots.

Refresh rates intentionally reflect runtime cost:

- Player and current cluster: 5 Hz.
- Cached Home Island platform: 1 Hz.
- Full platform collection: once at world load and every 60 seconds.
- Wind lanes: delayed until world initialization and captured once after a successful result.

The bridge provides `/live`, `/world`, `/health`, and a session-authenticated `/command` endpoint. The server supplies the saved Home Island GUID in the `/live` query so the bridge can resolve and cache only that platform. Island contents are inspected on demand for the selected GUID and throttled in the web client; no full-world content scan runs in the live loop.

### Web client

The dependency-free web client uses HTML, CSS, JavaScript modules, and SVG. `public/map-utils.js` contains deterministic projection, status, search, clustering, marker-scaling, and floating-origin correction functions. `public/app.js` handles rendering, filters, interaction, Server-Sent Events, and runtime overlays.

## Data flow

```text
Aloft save files ──> PowerShell reader ──> normalized map ──> Node cache/API
                                                            │
Aloft Unity runtime ──> BepInEx bridge ──> live/world JSON ──┤
                                                            v
                                                   SSE + HTTP API
                                                            │
                                                            v
                                                     SVG web client
```

## Trust boundaries

The game installation and save directory are local trusted inputs selected by discovery or explicit configuration. Browser requests are limited to local endpoints. The server rejects static paths outside `public/`, and neither service is intended for network exposure.
