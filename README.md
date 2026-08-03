# Aloft Companion Map

A local, live-updating companion map for **Aloft**. The application reads the active savegame directly from the local save directory and displays islands, statuses, biomes, quests, frescoes, beacons, points of interest, Titans, the Home Island, wind lanes, and the player position on an interactive ring map.

> This is an unofficial community project. It is not affiliated with or endorsed by Astrolabe Interactive or the publishers of Aloft. No game assets or assemblies are distributed with this repository.

![Aloft Companion Map showing the interactive world overview, map layers, cluster focus, and island inspector](docs/assets/aloft-companion-map-overview.jpg)

## Features

- Interactive SVG ring map matching the in-game world orientation
- Automatic discovery of Steam installations, profiles, worlds, and savegames
- Seamless savegame fallback when Aloft is not running
- Live player, cluster, and Home Island tracking through a read-only runtime bridge
- Island-sized markers, search, filters, close-up cluster navigation, and a detail inspector
- Wind lane, Titan, quest, fresco, beacon, knowledge, anchor, atlas, scan, and glider pattern layers
- Experimental Sandbox Save Modifier with isolated save copies, presets or custom settings, and revision restore
- Local-only operation with no account, cloud service, or telemetry

## Getting started

Savegame mode requires Windows, Node.js 20 or newer, PowerShell 5.1, and a local Steam installation of Aloft. It does **not** require BepInEx or the runtime bridge.

```powershell
npm start
```

Open `http://127.0.0.1:4173`. The first scan may take a few seconds because the decompressed world map is roughly 110 MB. Later requests use the local cache, and savegame changes trigger an automatic rescan.

### Published release archive

The release ZIP includes the compiled Aloft Companion runtime bridge, but it does not include BepInEx itself. Live mode requires **[BepInEx 5.4.23.5](https://github.com/BepInEx/BepInEx/releases/tag/v5.4.23.5) x64 for Unity Mono** installed in the directory that contains `Aloft.exe`. Download the official [`BepInEx_win_x64_5.4.23.5.zip`](https://github.com/BepInEx/BepInEx/releases/download/v5.4.23.5/BepInEx_win_x64_5.4.23.5.zip) asset; do not use BepInEx 6 or an IL2CPP build.

After installing BepInEx, start Aloft once so BepInEx can initialize, close the game, and run:

```powershell
.\scripts\install-runtime-bridge.ps1
```

The installer discovers Aloft across registered Steam libraries. Use its optional `-AloftRoot` parameter only when automatic discovery cannot locate the game.

### Source checkout

When running from source, build and install the runtime bridge while the game is closed:

```powershell
.\scripts\build-runtime-bridge.ps1
.\scripts\install-runtime-bridge.ps1
```

Detailed instructions and configuration options are available in [docs/setup.md](docs/setup.md).

## Dual mode

The map selects its data source automatically:

- **LIVE:** When Aloft is running with the runtime bridge installed, the player position and current cluster update five times per second. The Home Island updates once per second, while all other island platforms refresh once per minute. Wind lanes are captured once after the loaded world has finished initializing.
- **SAVE:** When the game or runtime bridge is unavailable, the application continues seamlessly with its cache, savegame watcher, and manual rescan option.

The runtime bridge lives in `runtime-bridge/` and is built as a BepInEx 5 plugin. It is read-only and exposes data only on `127.0.0.1:52189`. The complete world structure still comes from the savegame; runtime data is applied as a temporary live overlay.

## Experimental Sandbox Save Modifier

Open `http://127.0.0.1:4173/modifier.html` or use the warning link in the map footer. This feature is deliberately separated from the map and requires an explicit danger acknowledgement.

The active source save is always treated as read-only. Creating a sandbox clones the selected world save, its matching character save, and the Home Island data into a new game-visible world with a new identity. Changes are applied only to that sandbox while it is not loaded in Aloft.

Choose exactly one editing mode:

- **Preset:** Apply a curated configuration such as Creative Builder, Peaceful Explorer, or Unrestricted Sandbox.
- **Custom:** Select individual supported changes yourself.

The application keeps internal revisions in `%LOCALAPPDATA%\AloftCompanionMap\sandbox-revisions`, allowing a sandbox pair to be restored to an earlier state without creating another visible save for every edit. Writes use staging, post-write deserialization checks, and paired rollback handling, but this remains an experimental save editor: future Aloft updates or unsupported value combinations may still damage the sandbox or its progression. Keep the original save and never modify a world that is currently loaded.

## Automatic discovery

By default, the application discovers:

- Savegames in `%USERPROFILE%\AppData\LocalLow\Astrolabe Interactive\Aloft`
- The game installation through Steam libraries listed in `libraryfolders.vdf`
- The most recently modified profile and world combination matching `Data*\Saves\*\_map.map`

Automatic discovery can be overridden through `ALOFT_SAVE_ROOT`, `ALOFT_MANAGED_DIR`, `ALOFT_PROFILE`, and `ALOFT_WORLD`. Each variable accepts the corresponding path or directory name from the user's own installation. Most users do not need to set any of them.

## Privacy

The application binds only to `127.0.0.1`. Savegame data never leaves the computer. Aloft assemblies are loaded exclusively from the existing local installation for deserialization; they are neither copied nor distributed with this project.

## Technology

- Dependency-free Node.js HTTP server
- Server-Sent Events and recursive savegame watcher
- Automatic runtime polling with savegame fallback
- Read-only BepInEx bridge for Unity runtime data
- GZip and ZeroFormatter reader using the locally installed Aloft assemblies
- Staged and round-trip-validated ZeroFormatter sandbox writer with paired rollback
- Interactive, responsive SVG map
- Local cache at `.cache/map.json`

## Tests

```powershell
npm test
```

## Documentation

- [Architecture](docs/architecture.md)
- [Design decisions](docs/decisions.md)
- [Setup and configuration](docs/setup.md)
- [Operations and troubleshooting](docs/operation.md)
- [Security design](docs/security.md)
- [Contributing](CONTRIBUTING.md)
- [Support](SUPPORT.md)
- [Security policy](SECURITY.md)

## License

The original companion-map source code is available under the [MIT License](LICENSE). Aloft, Unity, BepInEx, and other third-party software and trademarks remain the property of their respective owners.
