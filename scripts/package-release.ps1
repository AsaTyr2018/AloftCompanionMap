param(
    [string]$Version,
    [string]$AloftRoot
)

$ErrorActionPreference = 'Stop'
$projectRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$packageJson = Get-Content -LiteralPath (Join-Path $projectRoot 'package.json') -Raw | ConvertFrom-Json
if (-not $Version) { $Version = [string]$packageJson.version }
if ($Version -notmatch '^\d+\.\d+\.\d+([-.][0-9A-Za-z.-]+)?$') {
    throw "'$Version' is not a valid release version."
}

Push-Location $projectRoot
try {
    npm test
    if ($LASTEXITCODE -ne 0) { throw "Tests failed with exit code $LASTEXITCODE." }
    npm run itemdb:validate
    if ($LASTEXITCODE -ne 0) { throw "ItemDB validation failed with exit code $LASTEXITCODE." }
    & (Join-Path $PSScriptRoot 'build-runtime-bridge.ps1') -AloftRoot $AloftRoot -Configuration Release | Out-Null

    $distRoot = Join-Path $projectRoot 'dist'
    $stageRoot = Join-Path $distRoot "AloftCompanion-$Version"
    $archivePath = Join-Path $distRoot "AloftCompanion-$Version.zip"
    $resolvedProjectRoot = [IO.Path]::GetFullPath($projectRoot).TrimEnd('\')
    $resolvedStageRoot = [IO.Path]::GetFullPath($stageRoot)
    if (-not $resolvedStageRoot.StartsWith($resolvedProjectRoot + '\', [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Refusing to stage a release outside the project directory.'
    }

    if (Test-Path -LiteralPath $stageRoot) { Remove-Item -LiteralPath $stageRoot -Recurse -Force }
    if (Test-Path -LiteralPath $archivePath) { Remove-Item -LiteralPath $archivePath -Force }
    [IO.Directory]::CreateDirectory($stageRoot) | Out-Null

    Copy-Item -LiteralPath (Join-Path $projectRoot 'public') -Destination $stageRoot -Recurse
    Copy-Item -LiteralPath (Join-Path $projectRoot 'docs') -Destination $stageRoot -Recurse
    [IO.Directory]::CreateDirectory((Join-Path $stageRoot 'scripts')) | Out-Null
    Copy-Item -LiteralPath (Join-Path $projectRoot 'scripts\read-save.ps1'),(Join-Path $projectRoot 'scripts\rewrite-sandbox.ps1'),(Join-Path $projectRoot 'scripts\install-runtime-bridge.ps1') -Destination (Join-Path $stageRoot 'scripts')
    Copy-Item -LiteralPath (Join-Path $projectRoot 'server.mjs'),(Join-Path $projectRoot 'sandbox-manager.mjs'),(Join-Path $projectRoot 'runtime-actions.mjs'),(Join-Path $projectRoot 'package.json'),(Join-Path $projectRoot 'README.md'),(Join-Path $projectRoot 'LICENSE'),(Join-Path $projectRoot 'CHANGELOG.md'),(Join-Path $projectRoot 'CODE_OF_CONDUCT.md'),(Join-Path $projectRoot 'CONTRIBUTING.md'),(Join-Path $projectRoot 'SECURITY.md'),(Join-Path $projectRoot 'SUPPORT.md') -Destination $stageRoot

    $pluginStage = Join-Path $stageRoot 'BepInEx\plugins\AloftCompanion'
    [IO.Directory]::CreateDirectory($pluginStage) | Out-Null
    Copy-Item -LiteralPath (Join-Path $projectRoot 'runtime-bridge\bin\Release\netstandard2.0\AloftCompanion.RuntimeBridge.dll') -Destination $pluginStage

    Compress-Archive -LiteralPath $stageRoot -DestinationPath $archivePath -CompressionLevel Optimal
    $hash = Get-FileHash -LiteralPath $archivePath -Algorithm SHA256
    Set-Content -LiteralPath "$archivePath.sha256" -Value "$($hash.Hash)  $([IO.Path]::GetFileName($archivePath))" -Encoding ASCII
    Get-Item -LiteralPath $archivePath
} finally {
    Pop-Location
}
