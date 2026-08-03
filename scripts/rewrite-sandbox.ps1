param(
    [Parameter(Mandatory = $true)][string]$ManagedPath,
    [Parameter(Mandatory = $true)][string]$WorldPath,
    [Parameter(Mandatory = $true)][string]$CharacterPath,
    [Parameter(Mandatory = $true)][long]$SourceWorldId,
    [Parameter(Mandatory = $true)][long]$TargetWorldId,
    [Parameter(Mandatory = $true)][string]$WorldFolderName,
    [Parameter(Mandatory = $true)][string]$CharacterFolderName,
    [Parameter(Mandatory = $true)][string]$SandboxName,
    [Parameter(Mandatory = $true)][string]$ConfigurationBase64,
    [switch]$RewriteIdentity
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Read-SaveBytes([string]$Path) {
    $raw = [IO.File]::ReadAllBytes($Path)
    if ($raw.Length -ge 2 -and $raw[0] -eq 0x1f -and $raw[1] -eq 0x8b) {
        $inputStream = [IO.MemoryStream]::new($raw)
        try {
            $gzip = [IO.Compression.GZipStream]::new($inputStream, [IO.Compression.CompressionMode]::Decompress)
            try {
                $outputStream = [IO.MemoryStream]::new()
                try {
                    $gzip.CopyTo($outputStream)
                    return [ordered]@{ Bytes = $outputStream.ToArray(); Gzip = $true }
                } finally { $outputStream.Dispose() }
            } finally { $gzip.Dispose() }
        } finally { $inputStream.Dispose() }
    }
    return [ordered]@{ Bytes = $raw; Gzip = $false }
}

function Write-SaveBytes([string]$Path, [byte[]]$Bytes, [bool]$UseGzip) {
    $temporaryPath = "$Path.aloftcompanion.tmp"
    if ($UseGzip) {
        $outputStream = [IO.File]::Create($temporaryPath)
        try {
            $gzipStream = [IO.Compression.GZipStream]::new($outputStream, [IO.Compression.CompressionLevel]::Optimal)
            try { $gzipStream.Write($Bytes, 0, $Bytes.Length) } finally { $gzipStream.Dispose() }
        } finally { $outputStream.Dispose() }
    } else {
        [IO.File]::WriteAllBytes($temporaryPath, $Bytes)
    }
    Move-Item -LiteralPath $temporaryPath -Destination $Path -Force
}

function Set-IntegerProperty($Object, [string]$Name, $Value) {
    $property = $Object.GetType().GetProperty($Name)
    if (-not $property -or -not $property.CanWrite) { throw "Save field '$Name' is not writable." }
    $property.SetValue($Object, [Convert]::ChangeType($Value, $property.PropertyType), $null)
}

function Deserialize-Save([string]$Path, [Type]$Type) {
    $payload = Read-SaveBytes $Path
    return [ordered]@{
        Value = [AloftCompanion.SandboxSerializer]::Deserialize($script:deserializeMethod, $Type, $payload.Bytes)
        Gzip = [bool]$payload.Gzip
    }
}

function Serialize-Save([string]$Path, [Type]$Type, $Value, [bool]$Gzip) {
    $bytes = [AloftCompanion.SandboxSerializer]::Serialize($script:serializeMethod, $Type, $Value)
    Write-SaveBytes $Path $bytes $Gzip
}

if (-not (Test-Path -LiteralPath (Join-Path $ManagedPath 'Aloft.dll'))) {
    throw 'Aloft.dll was not found in the supplied Managed directory.'
}

$configurationJson = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($ConfigurationBase64))
$configuration = $configurationJson | ConvertFrom-Json
$requiredConfiguration = @('creativeMode', 'peacefulMode', 'startCheats', 'startKit', 'startKnowledge')
foreach ($name in $requiredConfiguration) {
    if ($null -eq $configuration.PSObject.Properties[$name]) { throw "Missing sandbox option '$name'." }
    $value = [int]$configuration.$name
    if ($value -notin 0, 1) { throw "Sandbox option '$name' must be 0 or 1." }
}

$env:PATH = $ManagedPath + ';' + $env:PATH
[Reflection.Assembly]::LoadFrom((Join-Path $ManagedPath 'ZeroFormatter.Interfaces.dll')) | Out-Null
$zeroFormatterAssembly = [Reflection.Assembly]::LoadFrom((Join-Path $ManagedPath 'ZeroFormatter.dll'))
$aloftAssembly = [Reflection.Assembly]::LoadFrom((Join-Path $ManagedPath 'Aloft.dll'))

if (-not ('AloftCompanion.SandboxSerializer' -as [type])) {
    Add-Type -TypeDefinition @'
namespace AloftCompanion {
    public static class SandboxSerializer {
        public static object Deserialize(System.Reflection.MethodInfo method, System.Type type, byte[] data) {
            return method.MakeGenericMethod(type).Invoke(null, new object[] { data });
        }
        public static byte[] Serialize(System.Reflection.MethodInfo method, System.Type type, object value) {
            return (byte[])method.MakeGenericMethod(type).Invoke(null, new object[] { value });
        }
    }
}
'@
}

$initializer = $aloftAssembly.GetType('ZeroFormatter.ZeroFormatterInitializer')
$initializer.GetMethod('Register').Invoke($null, @()) | Out-Null
$script:deserializeMethod = $zeroFormatterAssembly.GetType('ZeroFormatter.ZeroFormatterSerializer').GetMethods() |
    Where-Object {
        $_.Name -eq 'Deserialize' -and $_.IsGenericMethodDefinition -and
        $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType -eq [byte[]]
    } | Select-Object -First 1
$script:serializeMethod = $zeroFormatterAssembly.GetType('ZeroFormatter.ZeroFormatterSerializer').GetMethods() |
    Where-Object {
        $_.Name -eq 'Serialize' -and $_.IsGenericMethodDefinition -and
        $_.ReturnType -eq [byte[]] -and $_.GetParameters().Count -eq 1
    } | Select-Object -First 1
if (-not $script:deserializeMethod -or -not $script:serializeMethod) {
    throw 'Compatible ZeroFormatter methods were not found.'
}

$mapPath = Join-Path $WorldPath '_map.map'
$settingsPath = Join-Path $WorldPath '_settings.json'
$overviewPath = Join-Path $WorldPath '_overview.json'
$characterFilePath = Join-Path $CharacterPath '_character.json'
foreach ($requiredPath in @($mapPath, $settingsPath, $overviewPath, $characterFilePath)) {
    if (-not (Test-Path -LiteralPath $requiredPath)) { throw "Required save file is missing: $requiredPath" }
}

$mapType = $aloftAssembly.GetType('Utilities.SaveMethod01+SavedMapData')
$settingsType = $aloftAssembly.GetType('Level_Manager.MapSetting')
$characterType = $aloftAssembly.GetType('Character.CharacterIO+CharacterData')
$homeType = $aloftAssembly.GetType('Utilities.SaveMethod01+SavedIslandData')

$mapPayload = Deserialize-Save $mapPath $mapType
$settingsPayload = Deserialize-Save $settingsPath $settingsType
$characterPayload = Deserialize-Save $characterFilePath $characterType
$mapData = $mapPayload.Value
$settingsData = $settingsPayload.Value
$characterData = $characterPayload.Value

if ([long]$mapData.UniqueWorldID -ne $SourceWorldId -and [long]$mapData.UniqueWorldID -ne $TargetWorldId) {
    throw 'The staged map does not match the expected source or sandbox identity.'
}

$worldData = @($characterData.World.WorldDatas) |
    Where-Object { [long]$_.UniqueWorldID -eq $SourceWorldId -or [long]$_.UniqueWorldID -eq $TargetWorldId } |
    Select-Object -First 1
if (-not $worldData) { throw 'The character does not contain a matching per-world record.' }

$homeGuid = $null
$homeName = $worldData.HomeIslandName
$homeDirectory = Join-Path $CharacterPath 'HomeIslands'
if ($RewriteIdentity) {
    $mapData.MapName = $WorldFolderName
    $mapData.UniqueWorldID = $TargetWorldId
    $settingsData.FileName = $WorldFolderName
    $settingsData.UniqueWorldID = $TargetWorldId
    $characterData.IO.FileName = $CharacterFolderName
    $worldData.UniqueWorldID = $TargetWorldId

    $displayName = [string]$characterData.Customization.DisplayName
    if ($displayName -notmatch '\[Sandbox\]$') {
        $characterData.Customization.DisplayName = ($displayName + ' [Sandbox]').Trim()
    }

    if ($homeName -and (Test-Path -LiteralPath $homeDirectory)) {
        $oldHomePath = Join-Path $homeDirectory ("H_{0}.json" -f $homeName)
        if (Test-Path -LiteralPath $oldHomePath) {
            $homePayload = Deserialize-Save $oldHomePath $homeType
            $homeData = $homePayload.Value
            $oldHomeGuid = $homeData.UniquePlatformId.ToString()
            $newHomeName = "$homeName [Sandbox]"
            $newHomeGuid = [Guid]::NewGuid()
            $homeData.IslandName = $newHomeName
            $homeData.UniquePlatformId = $newHomeGuid
            $newHomePath = Join-Path $homeDirectory ("H_{0}.json" -f $newHomeName)
            Serialize-Save $newHomePath $homeType $homeData $homePayload.Gzip
            Remove-Item -LiteralPath $oldHomePath
            $worldData.HomeIslandName = $newHomeName
            if ([string]$worldData.LastPlatformVisitedGuid -eq $oldHomeGuid) {
                $worldData.LastPlatformVisitedGuid = $newHomeGuid.ToString()
            }
            $homeGuid = $newHomeGuid.ToString()
            $homeName = $newHomeName
        }
    }

    $overview = Get-Content -LiteralPath $overviewPath -Raw | ConvertFrom-Json
    $overview.MapName = $WorldFolderName
    $overviewJson = $overview | ConvertTo-Json -Depth 5 -Compress
    [IO.File]::WriteAllText($overviewPath, $overviewJson, [Text.UTF8Encoding]::new($false))
}

Set-IntegerProperty $settingsData 'CreativeMode' $configuration.creativeMode
Set-IntegerProperty $settingsData 'PeacefulMode' $configuration.peacefulMode
Set-IntegerProperty $settingsData 'StartCheats' $configuration.startCheats
Set-IntegerProperty $settingsData 'StartKit' $configuration.startKit
Set-IntegerProperty $settingsData 'StartKnowledge' $configuration.startKnowledge

Serialize-Save $mapPath $mapType $mapData $mapPayload.Gzip
Serialize-Save $settingsPath $settingsType $settingsData $settingsPayload.Gzip
Serialize-Save $characterFilePath $characterType $characterData $characterPayload.Gzip

# Read everything back from disk. A successful round-trip is required before the
# staging directory is allowed to replace or enter the game's save directory.
$verifiedMap = (Deserialize-Save $mapPath $mapType).Value
$verifiedSettings = (Deserialize-Save $settingsPath $settingsType).Value
$verifiedCharacter = (Deserialize-Save $characterFilePath $characterType).Value
$verifiedWorldData = @($verifiedCharacter.World.WorldDatas) |
    Where-Object { [long]$_.UniqueWorldID -eq $TargetWorldId } | Select-Object -First 1
if ([long]$verifiedMap.UniqueWorldID -ne $TargetWorldId -or
    [long]$verifiedSettings.UniqueWorldID -ne $TargetWorldId -or
    -not $verifiedWorldData) {
    throw 'Sandbox identity verification failed after serialization.'
}
foreach ($name in $requiredConfiguration) {
    $propertyName = $name.Substring(0,1).ToUpperInvariant() + $name.Substring(1)
    if ([int]$verifiedSettings.$propertyName -ne [int]$configuration.$name) {
        throw "Sandbox option verification failed for '$name'."
    }
}

[ordered]@{
    schemaVersion = 1
    worldId = $TargetWorldId.ToString()
    worldFolderName = $WorldFolderName
    characterFolderName = $CharacterFolderName
    characterDisplayName = $verifiedCharacter.Customization.DisplayName
    homeIslandName = $verifiedWorldData.HomeIslandName
    homeIslandGuid = $homeGuid
    configuration = [ordered]@{
        creativeMode = [int]$verifiedSettings.CreativeMode
        peacefulMode = [int]$verifiedSettings.PeacefulMode
        startCheats = [int]$verifiedSettings.StartCheats
        startKit = [int]$verifiedSettings.StartKit
        startKnowledge = [int]$verifiedSettings.StartKnowledge
    }
} | ConvertTo-Json -Depth 5 -Compress
