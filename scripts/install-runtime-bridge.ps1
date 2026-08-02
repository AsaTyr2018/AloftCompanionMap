param(
    [Parameter(Mandatory)]
    [string]$AloftRoot,
    [string]$BridgePath
)

$ErrorActionPreference = 'Stop'
$resolvedAloftRoot = (Resolve-Path -LiteralPath $AloftRoot).Path
if (-not (Test-Path -LiteralPath (Join-Path $resolvedAloftRoot 'Aloft.exe'))) {
    throw "Aloft.exe was not found below '$resolvedAloftRoot'."
}
if (Get-Process -Name Aloft -ErrorAction SilentlyContinue) {
    throw 'Close Aloft before installing or updating the runtime bridge.'
}

$projectRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
if (-not $BridgePath) {
    $bridgeCandidates = @(
        (Join-Path $projectRoot 'BepInEx\plugins\AloftCompanion\AloftCompanion.RuntimeBridge.dll'),
        (Join-Path $projectRoot 'runtime-bridge\bin\Release\netstandard2.0\AloftCompanion.RuntimeBridge.dll')
    )
    $BridgePath = $bridgeCandidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
    if (-not $BridgePath) { throw 'No built or packaged runtime bridge DLL was found.' }
}
$resolvedBridgePath = (Resolve-Path -LiteralPath $BridgePath).Path
if ([IO.Path]::GetExtension($resolvedBridgePath) -ne '.dll') { throw 'BridgePath must point to a DLL.' }

$bepInExCore = Join-Path $resolvedAloftRoot 'BepInEx\core\BepInEx.dll'
if (-not (Test-Path -LiteralPath $bepInExCore)) {
    throw 'BepInEx 5 is not installed in the selected Aloft directory.'
}

$pluginDirectory = Join-Path $resolvedAloftRoot 'BepInEx\plugins\AloftCompanion'
[IO.Directory]::CreateDirectory($pluginDirectory) | Out-Null
$destination = Join-Path $pluginDirectory 'AloftCompanion.RuntimeBridge.dll'
Copy-Item -LiteralPath $resolvedBridgePath -Destination $destination -Force

$sourceHash = (Get-FileHash -LiteralPath $resolvedBridgePath -Algorithm SHA256).Hash
$destinationHash = (Get-FileHash -LiteralPath $destination -Algorithm SHA256).Hash
if ($sourceHash -ne $destinationHash) { throw 'Runtime bridge verification failed after installation.' }

Get-Item -LiteralPath $destination
