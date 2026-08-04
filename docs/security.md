# Security Design

## Objectives

- Keep savegame and runtime data on the local computer.
- Prevent browser requests from reading arbitrary local files.
- Modify Aloft runtime state only after an explicit local operator action; keep telemetry and source-save reading non-mutating.
- Avoid redistributing proprietary game assemblies or assets.
- Keep the dependency and supply-chain surface small.

## Network controls

The Node server and runtime bridge bind to `127.0.0.1` by default. The bridge bind address is fixed in code. The Node `HOST` override exists for development but must remain a loopback address for normal use because the application provides no authentication, authorization, TLS, rate limiting, or cross-origin access policy for hostile networks.

## Filesystem controls

Static requests are resolved below `public/` and rejected when the normalized path escapes that directory. Save locations are either discovered from known Aloft paths or provided explicitly by the local operator. Cache output is confined to `.cache/map.json`.

Release tooling validates staging paths before recursive cleanup. The bridge installer requires an explicit Aloft root, refuses installation while the game is running, and verifies the destination hash.

## Runtime bridge controls

The bridge exposes read-only snapshots plus a command endpoint for explicitly enabled waypoint and experimental teleport tools. Each plugin session generates a random command token that the Node server obtains from `/health`; commands are accepted only with that token and are queued onto Unity's main thread. The web server accepts runtime actions only from its matching loopback browser origin, validates island GUIDs against the active map, and requires a separate teleport acknowledgement. The listener thread otherwise reads immutable prepared JSON strings, reducing race and thread-safety risks.

## Sensitive information

Map data may reveal local paths, world names, character names, coordinates, and progression. Do not publish cache files, savegames, raw API responses, or unsanitized screenshots and logs. `.gitignore` excludes known generated and private artifacts.

## Third-party software

The save reader and bridge require assemblies from the user's local Aloft and BepInEx installations. Those binaries are not vendored. Contributors must not attach them to issues, commits, or release archives.

## Roles

The application has one local operator role and no remote users. Repository maintainers control releases and vulnerability handling; contributors submit code through reviewed pull requests. There is no application-level identity or role system because no authenticated multi-user service exists.
