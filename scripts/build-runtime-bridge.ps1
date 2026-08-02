param(
    [string]$AloftRoot,
    [ValidateSet('Debug', 'Release')]
    [string]$Configuration = 'Release'
)

$ErrorActionPreference = 'Stop'
$projectRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path

function Find-AloftRoot {
    if ($AloftRoot) {
        $resolved = (Resolve-Path -LiteralPath $AloftRoot).Path
        if (Test-Path -LiteralPath (Join-Path $resolved 'Aloft.exe')) { return $resolved }
        throw "Aloft.exe was not found below '$resolved'."
    }

    $libraries = [Collections.Generic.List[string]]::new()
    $steamPath = (Get-ItemProperty -Path 'HKCU:\Software\Valve\Steam' -Name SteamPath -ErrorAction SilentlyContinue).SteamPath
    if ($steamPath) {
        $libraries.Add(($steamPath -replace '/', '\'))
        $vdfPath = Join-Path $steamPath 'steamapps\libraryfolders.vdf'
        if (Test-Path -LiteralPath $vdfPath) {
            foreach ($match in [regex]::Matches((Get-Content -LiteralPath $vdfPath -Raw), '"path"\s+"([^"]+)"')) {
                $libraries.Add(($match.Groups[1].Value -replace '\\\\', '\'))
            }
        }
    }

    foreach ($library in $libraries | Select-Object -Unique) {
        $candidate = Join-Path $library 'steamapps\common\Aloft'
        if (Test-Path -LiteralPath (Join-Path $candidate 'Aloft.exe')) { return $candidate }
    }

    throw 'Aloft installation not found. Pass -AloftRoot explicitly.'
}

if (-not (Get-Command dotnet -ErrorAction SilentlyContinue)) {
    throw '.NET SDK 8 or newer is required to build the runtime bridge.'
}

$resolvedAloftRoot = Find-AloftRoot
$managedPath = Join-Path $resolvedAloftRoot 'Aloft_Data\Managed'
$bepInExPath = Join-Path $resolvedAloftRoot 'BepInEx\core'
$requiredFiles = @(
    (Join-Path $managedPath 'Aloft.dll'),
    (Join-Path $managedPath 'UnityEngine.dll'),
    (Join-Path $managedPath 'UnityEngine.CoreModule.dll'),
    (Join-Path $managedPath 'Fusion.Runtime.dll'),
    (Join-Path $bepInExPath 'BepInEx.dll')
)
$missingFiles = @($requiredFiles | Where-Object { -not (Test-Path -LiteralPath $_) })
if ($missingFiles.Count) {
    throw "Required local game or BepInEx files are missing:`n$($missingFiles -join "`n")"
}

$projectPath = Join-Path $projectRoot 'runtime-bridge\AloftCompanion.RuntimeBridge.csproj'
dotnet build $projectPath -c $Configuration "-p:BepInExDir=$bepInExPath" "-p:AloftManagedDir=$managedPath"
if ($LASTEXITCODE -ne 0) { throw "Runtime bridge build failed with exit code $LASTEXITCODE." }

$outputPath = Join-Path $projectRoot "runtime-bridge\bin\$Configuration\netstandard2.0\AloftCompanion.RuntimeBridge.dll"
if (-not (Test-Path -LiteralPath $outputPath)) { throw 'The build completed without producing the expected DLL.' }
Get-Item -LiteralPath $outputPath
