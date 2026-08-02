# Operations

## Starting and stopping

Start the server from the project or extracted release directory:

```powershell
npm start
```

Stop it with `Ctrl+C` in the same terminal. The server closes its save watcher, runtime polling timer, and Server-Sent Event connections during shutdown.

## Health checks

- `GET http://127.0.0.1:4173/api/status` reports mode, phase, last update, and runtime connectivity.
- `GET http://127.0.0.1:4173/api/map` returns the current normalized map or HTTP 503 before initial data is available.
- `GET http://127.0.0.1:4173/api/runtime` returns merged runtime data while the bridge is connected.
- `GET http://127.0.0.1:52189/health` confirms that the bridge listener is running.

## Logs and diagnostics

The Node server writes operational failures to its terminal. BepInEx writes plugin startup and snapshot errors to `BepInEx/LogOutput.log`. Aloft writes Unity messages to its standard `Player.log` location below `%USERPROFILE%\AppData\LocalLow`.

Before sharing logs, remove local paths, account identifiers, character and world names, save contents, and unrelated game data.

## Common failure modes

### The map remains in SAVE mode

Confirm Aloft is running, BepInEx loaded the bridge, port `52189` is not occupied, and `/health` responds. Restart Aloft after installing a new bridge DLL.

### Wind lanes do not appear immediately

Lane managers initialize after basic world state. The bridge waits five seconds and retries every ten seconds until at least one lane is captured. It stops scanning after the first successful snapshot.

### The Home Island does not move

Confirm that the save reader found a Home Island GUID and `/api/runtime` contains `homePlatform`. The bridge resolves that GUID once and then samples only the cached platform at 1 Hz.

### The first scan is slow

The decompressed world map can be large. Later starts use `.cache/map.json`, and save writes trigger debounced background rescans.

### Runtime mode affects frame pacing

Use the latest bridge. Current refresh rates avoid repeated global lane scans and limit full platform serialization to once per minute. If a regression persists, capture sanitized timestamps from `LogOutput.log` and report the Aloft and bridge versions.

## Updating

1. Close Aloft.
2. Stop the companion server.
3. Replace application files with the new release.
4. Install the matching runtime bridge DLL.
5. Start the server and Aloft.
6. Verify `/api/status`, player movement, Home Island movement, and wind lanes.

## Release process

Run the release packager on a machine with Aloft, BepInEx, Node.js, and the .NET SDK installed:

```powershell
.\scripts\package-release.ps1 -Version 0.1.0
```

The script runs tests, builds the bridge against local assemblies, creates a source-and-plugin archive below `dist/`, and writes a SHA-256 checksum file. Review the archive contents before attaching both files to a GitHub release.
