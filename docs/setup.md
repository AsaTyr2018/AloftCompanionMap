# Setup

## Requirements

- Windows 10 or 11
- Node.js 20 or newer
- PowerShell 5.1 or newer
- A local Steam installation of Aloft
- .NET SDK 8 or newer only when building the runtime bridge from source
- [BepInEx 5.4.23.5](https://github.com/BepInEx/BepInEx/releases/tag/v5.4.23.5) x64 for Unity Mono only when using live mode

Savegame-only mode does not require BepInEx or the runtime bridge.

## Live-mode dependency

The companion's live integration is a BepInEx plugin. Download the official [`BepInEx_win_x64_5.4.23.5.zip`](https://github.com/BepInEx/BepInEx/releases/download/v5.4.23.5/BepInEx_win_x64_5.4.23.5.zip) asset and extract it into the same game directory as `Aloft.exe`. Do not use BepInEx 6 or an IL2CPP package. The first Aloft launch after installing BepInEx creates and initializes its folders. Close Aloft before copying or updating the companion bridge.

The project and release archive include only `AloftCompanion.RuntimeBridge.dll`; they do not bundle BepInEx, Unity, Aloft assemblies, or game assets.

## Install from a published release

Extract the release ZIP, install and initialize BepInEx 5, close Aloft, and install the bundled bridge:

```powershell
.\scripts\install-runtime-bridge.ps1
```

The installer searches all Steam libraries registered for the current Windows user and verifies the copied bridge DLL with SHA-256. If Steam discovery is unavailable, pass the directory containing `Aloft.exe` through the optional `-AloftRoot` parameter.

Then run `npm start` from the extracted directory.

## Run the companion map

From the repository root:

```powershell
npm start
```

Open `http://127.0.0.1:4173`. The server automatically discovers the latest savegame and Steam library. The initial scan may take several seconds.

## Configuration

The following environment variables override automatic discovery:

| Variable | Purpose | Default behavior |
| --- | --- | --- |
| `PORT` | Local web server port | `4173` |
| `HOST` | Web server bind address | `127.0.0.1`; keep a loopback address for normal use |
| `ALOFT_RUNTIME_URL` | Runtime bridge live endpoint | Local bridge on port `52189` |
| `ALOFT_SAVE_ROOT` | Explicit Aloft save root | Discovered below the current Windows user's local application data |
| `ALOFT_MANAGED_DIR` | Explicit Aloft managed assembly directory | Discovered through registered Steam libraries |
| `ALOFT_PROFILE` | Explicit profile directory name | Most recently modified readable profile |
| `ALOFT_WORLD` | Explicit world directory name | Most recently modified readable world |

Override values must come from the user's own Aloft installation and save directory. Do not copy example paths or profile names from another system.

## Build the runtime bridge

Install BepInEx 5 into Aloft, close the game, and run:

```powershell
.\scripts\build-runtime-bridge.ps1
```

The script discovers Aloft through all Steam libraries registered for the current user. Its optional `-AloftRoot` parameter accepts the directory containing `Aloft.exe` when discovery is not possible.

## Install the runtime bridge

```powershell
.\scripts\install-runtime-bridge.ps1
```

The installer refuses to update the DLL while Aloft is running and verifies the copied file with SHA-256. Start Aloft afterward and load a world. The map switches from `SAVE` to `LIVE` automatically.

## Validate a development checkout

```powershell
npm test
```

The test command performs JavaScript syntax checks and runs the deterministic map utility tests.
