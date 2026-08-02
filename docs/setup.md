# Setup

## Requirements

- Windows 10 or 11
- Node.js 20 or newer
- PowerShell 5.1 or newer
- A local Steam installation of Aloft
- .NET SDK 8 or newer to build the runtime bridge
- BepInEx 5 installed in Aloft for live mode

Savegame-only mode does not require the runtime bridge.

## Install from a published release

Extract the release ZIP, install BepInEx 5 into Aloft, close the game, and install the bridge bundled with the archive:

```powershell
.\scripts\install-runtime-bridge.ps1 -AloftRoot 'E:\SteamLibrary\steamapps\common\Aloft'
```

Then run `npm start` from the extracted directory. The packaged installer verifies the bridge DLL after copying it.

## Run the companion map

From the repository root:

```powershell
npm start
```

Open `http://127.0.0.1:4173`. The server automatically discovers the latest savegame and Steam library. The initial scan may take several seconds.

## Configuration

The following environment variables override automatic discovery:

| Variable | Purpose | Example |
| --- | --- | --- |
| `PORT` | Local web server port | `4173` |
| `HOST` | Web server bind address; keep loopback for normal use | `127.0.0.1` |
| `ALOFT_RUNTIME_URL` | Runtime bridge live endpoint | `http://127.0.0.1:52189/live` |
| `ALOFT_SAVE_ROOT` | Aloft save root | `D:\Backups\Aloft` |
| `ALOFT_MANAGED_DIR` | Aloft managed assembly directory | `E:\SteamLibrary\steamapps\common\Aloft\Aloft_Data\Managed` |
| `ALOFT_PROFILE` | Explicit save profile | `Data06` |
| `ALOFT_WORLD` | Explicit world directory | `w_New_World` |

Example:

```powershell
$env:ALOFT_PROFILE='Data06'
$env:ALOFT_WORLD='w_New_World'
npm start
```

## Build the runtime bridge

Install BepInEx 5 into Aloft, close the game, and run:

```powershell
.\scripts\build-runtime-bridge.ps1
```

The script discovers Aloft through Steam. Use `-AloftRoot` when discovery is not possible:

```powershell
.\scripts\build-runtime-bridge.ps1 -AloftRoot 'E:\SteamLibrary\steamapps\common\Aloft'
```

## Install the runtime bridge

```powershell
.\scripts\install-runtime-bridge.ps1 -AloftRoot 'E:\SteamLibrary\steamapps\common\Aloft'
```

The installer refuses to update the DLL while Aloft is running and verifies the copied file with SHA-256. Start Aloft afterward and load a world. The map switches from `SAVE` to `LIVE` automatically.

## Validate a development checkout

```powershell
npm test
```

The test command performs JavaScript syntax checks and runs the deterministic map utility tests.
