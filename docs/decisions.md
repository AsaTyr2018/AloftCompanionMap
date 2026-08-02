# Architecture Decisions

## Local-first operation

The application is intentionally local-only. Savegames can contain personal world and character information, and the runtime bridge has no authentication layer. Binding both services to loopback avoids unnecessary data transfer and reduces the exposed attack surface.

## Dual data sources

Savegames provide complete and stable world structure but update only when written by the game. Runtime data provides current movement but is more expensive and exists only while Aloft is running. The application therefore treats save data as authoritative structure and runtime data as a temporary overlay with automatic fallback.

## Dependency-free web server and client

The Node.js server uses standard library modules, and the client uses native browser APIs. This minimizes installation work, supply-chain exposure, and release size. Node.js 20 is the minimum because the server uses built-in `fetch`, `AbortSignal.timeout`, recursive Windows file watching, and modern ECMAScript modules.

## Local game assemblies for deserialization

Aloft save data uses game-specific serialized types. The reader loads required assemblies from the user's own installation rather than redistributing proprietary binaries. This keeps the repository source-only and ensures type definitions match the installed game version as closely as possible.

## Read-only runtime bridge

The BepInEx plugin reads state but exposes no mutation endpoint and patches no gameplay methods. Unity object access stays on the main thread; the HTTP thread serves immutable strings only. This avoids unsafe cross-thread Unity access.

## Tiered refresh rates

Early versions serialized every platform and searched all lane managers frequently, which could create allocation pressure and frame-time spikes. The current design updates only player data at 5 Hz, the cached Home Island at 1 Hz, all islands every 60 seconds, and lanes once per loaded world after delayed initialization.

## SVG ring projection

SVG provides scalable interaction, accessible titles, filters, and stable marker sizes without a mapping framework. The projection includes a 180-degree orientation correction derived from the in-game table and removes Unity's shared floating-origin offset by using a robust median across matching platforms.

## MIT license

MIT was selected as a permissive default for the original application code. Aloft, BepInEx, Unity, and other third-party names and software remain governed by their respective owners and licenses. No Aloft assets or assemblies are included.
