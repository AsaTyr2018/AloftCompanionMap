# Contributing

Thank you for helping improve Aloft Companion Map.

## Before opening an issue

- Search existing issues to avoid duplicates.
- Verify the problem against the latest release.
- Remove personal paths, character names, world names, and savegame data from screenshots and logs.
- Never upload Aloft game assemblies or copyrighted game assets.

## Development setup

Follow [docs/setup.md](docs/setup.md). Run the complete validation suite before submitting a change:

```powershell
npm test
```

Runtime bridge changes must also build successfully against a locally installed copy of Aloft and BepInEx:

```powershell
.\scripts\build-runtime-bridge.ps1
```

## Pull requests

- Keep each pull request focused on one change.
- Explain user-visible behavior and technical tradeoffs.
- Add or update tests for behavior changes.
- Update documentation when configuration, installation, data formats, or runtime behavior changes.
- Do not commit generated caches, savegames, logs, game assemblies, compiled bridge binaries, or release archives.
- Use clear, imperative commit messages such as `Fix delayed wind lane capture`.

By participating, you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
