# Changelog

All notable changes to this project are documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and releases use [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Provenance-rich SQLite research snapshot of public Aloft Wiki items, categories, recipes, aliases, revisions, and raw table data.
- Reproducible, throttled MediaWiki importer with interrupted-import recovery, confidence metadata, and CC BY-SA attribution.
- ItemDB integrity validator, parser tests, CI coverage, and documentation for the future ItemDB companion page.

## [0.3.0] - 2026-08-04

### Added

- Optional click-to-mark map tool using Aloft's native island and world waypoint systems.
- Warning-gated experimental teleport from a selected island marker.
- Resource, flora, and fauna inspection with separate expected, saved, and targeted live sources.
- Spoiler control that hides contents for undiscovered islands by default.
- Raw Aloft population IDs retained for inspection and future reference documentation.

### Changed

- Runtime island-content inspection is targeted to the selected island and limited to one request per minute.
- Island template analysis is cached per Aloft game version.

### Safety

- Runtime commands use a random per-session token, matching loopback-origin checks, and Unity main-thread execution.
- Teleport requires explicit acknowledgement and supports island targets only.

## [0.2.0] - 2026-08-04

### Added

- Experimental Sandbox Save Modifier on a dedicated warning-gated page.
- Mutually exclusive curated preset and custom editing modes.
- Isolated cloning of the world, character, and Home Island save data under a new world identity.
- Internal sandbox revision history with restore support.

### Changed

- Added a Sandbox Modifier entry to the map footer.
- Included the sandbox manager, ZeroFormatter writer, modifier UI, and tests in release packaging.

### Safety

- The active source save remains read-only.
- Sandbox changes require explicit danger acknowledgement and are rejected while the target world is loaded.
- Writes use a stable source snapshot, staging, round-trip validation, and paired transaction rollback.

## [0.1.0] - 2026-08-03

### Added

- Interactive ring-based companion map generated from local Aloft savegames.
- Automatic savegame discovery, caching, file watching, and manual rescans.
- Dual savegame and live-runtime modes with automatic fallback.
- Live player and current-cluster tracking.
- Dedicated Home Island tracking with a cached runtime platform reference.
- Island status, size, quest, fresco, beacon, knowledge, anchor, atlas, scan, glider pattern, Titan, and wind lane layers.
- Current-cluster close-up mode, search, filters, zoom, pan, and island inspection.
- Read-only BepInEx runtime bridge bound exclusively to `127.0.0.1`.
