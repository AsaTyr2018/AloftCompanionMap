param(
    [string]$SaveRoot,
    [string]$ManagedPath,
    [string]$Profile,
    [string]$World
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Find-AloftManagedPath {
    if ($ManagedPath -and (Test-Path -LiteralPath (Join-Path $ManagedPath 'Aloft.dll'))) {
        return (Resolve-Path -LiteralPath $ManagedPath).Path
    }

    $libraries = New-Object System.Collections.Generic.List[string]
    $steamPath = (Get-ItemProperty -Path 'HKCU:\Software\Valve\Steam' -Name SteamPath -ErrorAction SilentlyContinue).SteamPath
    if ($steamPath) {
        $libraries.Add(($steamPath -replace '/', '\'))
        $vdf = Join-Path $steamPath 'steamapps\libraryfolders.vdf'
        if (Test-Path -LiteralPath $vdf) {
            foreach ($match in [regex]::Matches((Get-Content -LiteralPath $vdf -Raw), '"path"\s+"([^"]+)"')) {
                $libraries.Add(($match.Groups[1].Value -replace '\\\\', '\'))
            }
        }
    }

    foreach ($library in $libraries | Select-Object -Unique) {
        $candidate = Join-Path $library 'steamapps\common\Aloft\Aloft_Data\Managed'
        if (Test-Path -LiteralPath (Join-Path $candidate 'Aloft.dll')) { return $candidate }
    }

    throw 'Aloft installation not found. Set ALOFT_MANAGED_DIR to specify the Managed directory explicitly.'
}

function Find-AloftSaveRoot {
    if ($SaveRoot -and (Test-Path -LiteralPath $SaveRoot)) {
        return (Resolve-Path -LiteralPath $SaveRoot).Path
    }
    $candidate = Join-Path ([Environment]::GetFolderPath('UserProfile')) 'AppData\LocalLow\Astrolabe Interactive\Aloft'
    if (Test-Path -LiteralPath $candidate) { return $candidate }
    throw 'Aloft savegame not found. Set ALOFT_SAVE_ROOT to specify the path explicitly.'
}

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
                    return $outputStream.ToArray()
                } finally { $outputStream.Dispose() }
            } finally { $gzip.Dispose() }
        } finally { $inputStream.Dispose() }
    }
    return $raw
}

function Get-BoolAt($Values, [int]$Index) {
    return $null -ne $Values -and $Values.Count -gt $Index -and [bool]$Values[$Index]
}

function Get-Vector($Value) {
    if ($null -eq $Value) { return $null }
    return [ordered]@{ x = [single]$Value.X; y = [single]$Value.Y; z = [single]$Value.Z }
}

function Get-EnumName($Value) {
    if ($null -eq $Value) { return 'None' }
    return $Value.ToString()
}

$resolvedSaveRoot = Find-AloftSaveRoot
$resolvedManagedPath = Find-AloftManagedPath
$env:PATH = $resolvedManagedPath + ';' + $env:PATH

[Reflection.Assembly]::LoadFrom((Join-Path $resolvedManagedPath 'ZeroFormatter.Interfaces.dll')) | Out-Null
$zeroFormatterAssembly = [Reflection.Assembly]::LoadFrom((Join-Path $resolvedManagedPath 'ZeroFormatter.dll'))
$aloftAssembly = [Reflection.Assembly]::LoadFrom((Join-Path $resolvedManagedPath 'Aloft.dll'))

if (-not ('AloftCompanion.GenericDeserializer' -as [type])) {
    Add-Type -TypeDefinition @'
namespace AloftCompanion {
    public static class GenericDeserializer {
        public static object Invoke(System.Reflection.MethodInfo method, System.Type type, byte[] data) {
            return method.MakeGenericMethod(type).Invoke(null, new object[] { data });
        }
    }
}
'@
}

$initializer = $aloftAssembly.GetType('ZeroFormatter.ZeroFormatterInitializer')
$initializer.GetMethod('Register').Invoke($null, @()) | Out-Null
$deserializeMethod = $zeroFormatterAssembly.GetType('ZeroFormatter.ZeroFormatterSerializer').GetMethods() |
    Where-Object {
        $_.Name -eq 'Deserialize' -and $_.IsGenericMethodDefinition -and
        $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType -eq [byte[]]
    } | Select-Object -First 1
$entityDataMethod = $aloftAssembly.GetType('Creator.Creator_IO.CreatorEntityExport').GetMethod(
    'GetEntityDatas',
    [Reflection.BindingFlags]'Public,NonPublic,Static'
)

function Get-IslandFootprint($Island) {
    $template = $Island.IslandWithPqp.Island
    $exports = @($template.ExportDatas)
    if (-not $entityDataMethod -or $exports.Count -eq 0) { return $null }

    try {
        $arguments = New-Object object[] 2
        $arguments[0] = $template.ExportDatas
        $arguments[1] = [single]$template.FloatPrecision
        $entities = @($entityDataMethod.Invoke($null, $arguments))
        $positions = @($entities | Where-Object { $null -ne $_ -and $null -ne $_.Position } | ForEach-Object { $_.Position })
        if ($positions.Count -eq 0) { return $null }

        $minX = ($positions | Measure-Object X -Minimum).Minimum
        $maxX = ($positions | Measure-Object X -Maximum).Maximum
        $minZ = ($positions | Measure-Object Z -Minimum).Minimum
        $maxZ = ($positions | Measure-Object Z -Maximum).Maximum
        $width = [math]::Max(1, [double]$maxX - [double]$minX)
        $depth = [math]::Max(1, [double]$maxZ - [double]$minZ)
        return [ordered]@{
            width = [math]::Round($width, 2)
            depth = [math]::Round($depth, 2)
            diameter = [math]::Round([math]::Max($width, $depth), 2)
            entityCount = $positions.Count
        }
    } catch {
        return $null
    }
}

$worldCandidates = Get-ChildItem -LiteralPath $resolvedSaveRoot -Directory -Filter 'Data*' | ForEach-Object {
    if ($Profile -and $_.Name -ne $Profile) { return }
    $profileDirectory = $_
    $savesDirectory = Join-Path $_.FullName 'Saves'
    if (Test-Path -LiteralPath $savesDirectory) {
        Get-ChildItem -LiteralPath $savesDirectory -Directory | ForEach-Object {
            if ($World -and $_.Name -ne $World) { return }
            $mapPath = Join-Path $_.FullName '_map.map'
            if (Test-Path -LiteralPath $mapPath) {
                [pscustomobject]@{
                    Profile = $profileDirectory.Name
                    ProfilePath = $profileDirectory.FullName
                    World = $_.Name
                    WorldPath = $_.FullName
                    MapPath = $mapPath
                    LastWriteTime = (Get-Item -LiteralPath $mapPath).LastWriteTime
                }
            }
        }
    }
}

$selected = $worldCandidates | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $selected) { throw 'No readable Aloft world savegame was found.' }

$mapType = $aloftAssembly.GetType('Utilities.SaveMethod01+SavedMapData')
$mapData = [AloftCompanion.GenericDeserializer]::Invoke($deserializeMethod, $mapType, (Read-SaveBytes $selected.MapPath))

$overviewPath = Join-Path $selected.WorldPath '_overview.json'
$overview = if (Test-Path -LiteralPath $overviewPath) { Get-Content -LiteralPath $overviewPath -Raw | ConvertFrom-Json } else { $null }

$characterPath = Get-ChildItem -LiteralPath (Join-Path $selected.ProfilePath 'Characters') -File -Filter '_character.json' -Recurse -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -notlike '*_backup$*' } | Sort-Object LastWriteTime -Descending | Select-Object -First 1 -ExpandProperty FullName
$characterName = if ($characterPath) { Split-Path (Split-Path $characterPath -Parent) -Leaf } else { $null }
$player = $null
$worldCharacterData = $null
$homePath = $null
$homeIsland = $null

if ($characterPath) {
    $characterType = $aloftAssembly.GetType('Character.CharacterIO+CharacterData')
    $characterData = [AloftCompanion.GenericDeserializer]::Invoke($deserializeMethod, $characterType, (Read-SaveBytes $characterPath))
    $worldCharacterData = $characterData.World.WorldDatas | Where-Object { $_.UniqueWorldID -eq $mapData.UniqueWorldID } | Select-Object -First 1
    if ($worldCharacterData) {
        $player = [ordered]@{
            character = ($characterName -replace '^c_', '')
            position = Get-Vector $worldCharacterData.LastWorldPosition
            lastPlatformGuid = $worldCharacterData.LastPlatformVisitedGuid
            homeIslandName = $worldCharacterData.HomeIslandName
            homePosition = Get-Vector $worldCharacterData.HomeIslandPosition
            knowledgeStones = @($worldCharacterData.KnowledgeStoneUniqueIDs).Count
        }
    }

    $homeDirectory = Join-Path (Split-Path $characterPath -Parent) 'HomeIslands'
    if (Test-Path -LiteralPath $homeDirectory) {
        $homePath = Get-ChildItem -LiteralPath $homeDirectory -File | Sort-Object LastWriteTime -Descending | Select-Object -First 1 -ExpandProperty FullName
        if ($homePath) {
            $savedIslandType = $aloftAssembly.GetType('Utilities.SaveMethod01+SavedIslandData')
            $homeData = [AloftCompanion.GenericDeserializer]::Invoke($deserializeMethod, $savedIslandType, (Read-SaveBytes $homePath))
            $homeIsland = [ordered]@{
                index = [int]$homeData.InGameIndex
                guid = $homeData.UniquePlatformId.ToString()
                name = $homeData.IslandName
                position = Get-Vector $homeData.Position
                rotation = Get-Vector $homeData.Rotation
                size = Get-IslandFootprint $homeData
                biome = Get-EnumName $homeData.SavedAdditionalData.BiomeID
                context = Get-EnumName $homeData.SavedAdditionalData.ContextID
                discovered = $true
                spawned = $true
                isHome = $true
            }
        }
    }
}

$islands = foreach ($island in $mapData.Islands) {
    $boolData = $island.SyncedDataKit.BoolData
    $pqpCategories = @($island.IslandWithPqp.PqpData | ForEach-Object { Get-EnumName $_.PqpCategory } | Where-Object { $_ -and $_ -ne 'None' } | Select-Object -Unique)
    $hasBeacon = (27..31 | Where-Object { Get-BoolAt $boolData $_ }).Count -gt 0
    [ordered]@{
        index = [int]$island.InGameIndex
        guid = $island.UniquePlatformId.ToString()
        name = $island.IslandName
        position = Get-Vector $island.Position
        rotation = Get-Vector $island.Rotation
        size = Get-IslandFootprint $island
        biome = Get-EnumName $island.SavedAdditionalData.BiomeID
        context = Get-EnumName $island.SavedAdditionalData.ContextID
        quest = Get-EnumName $island.SavedAdditionalData.QuestID
        template = $island.IslandWithPqp.Island.IslandJsonName
        spawned = [bool]$island.SavedAdditionalData.SpawnedIslandAtleastOnce
        discovered = Get-BoolAt $boolData 3
        corrupted = Get-BoolAt $boolData 1
        initiallyCorrupted = Get-BoolAt $boolData 33
        restored = Get-BoolAt $boolData 38
        tooHeavy = Get-BoolAt $boolData 4
        hasFresco = (Get-BoolAt $boolData 7) -or $island.SavedAdditionalData.ContextID.ToString().StartsWith('Fresco')
        hasBeacon = $hasBeacon
        hidden = Get-BoolAt $boolData 25
        hasLifeTree = Get-BoolAt $boolData 36
        hasLifeSapling = Get-BoolAt $boolData 37
        pqpCategories = $pqpCategories
    }
}

$sectors = foreach ($sector in $mapData.SectorDatas) {
    [ordered]@{
        ring = [int]$sector.RingIndex
        index = [int]$sector.SectorIndex
        biome = Get-EnumName $sector.BiomeID
        angleStart = [single]$sector.AngleStart
        angleEnd = [single]$sector.AngleEnd
        corruptionDifficulty = [int]$sector.CorruptionDifficultyLevel
        clusterCount = [int]$sector.ClusterCount
    }
}

$clusters = foreach ($sector in $mapData.SectorDatas) {
    foreach ($cluster in @($sector.ClustersData)) {
        if ($null -eq $cluster -or $null -eq $cluster.TruePosition) { continue }
        [ordered]@{
            id = "$($sector.SectorIndex):$($cluster.Index)"
            index = [int]$cluster.Index
            sectorIndex = [int]$sector.SectorIndex
            ring = [int]$sector.RingIndex
            position = Get-Vector $cluster.TruePosition
            biome = Get-EnumName $cluster.BiomeID
            secondaryBiome = Get-EnumName $cluster.SecondaryBiomeId
            hidden = [bool]$cluster.IsHidden
            linkedClusters = @($cluster.LinkedClusters | ForEach-Object { [int]$_ })
            tags = @($cluster.Tags | ForEach-Object { Get-EnumName $_ })
        }
    }
}

$titans = foreach ($titan in $mapData.Titans) {
    [ordered]@{ index = [int]$titan.TitanIndex; position = Get-Vector $titan.Position }
}

$result = [ordered]@{
    schemaVersion = 1
    generatedAt = [DateTimeOffset]::Now.ToString('o')
    source = [ordered]@{
        saveRoot = $resolvedSaveRoot
        managedPath = $resolvedManagedPath
        profile = $selected.Profile
        world = $selected.World
        worldPath = $selected.WorldPath
        mapPath = $selected.MapPath
        characterPath = $characterPath
        homePath = $homePath
        mapLastWriteTime = $selected.LastWriteTime.ToString('o')
    }
    world = [ordered]@{
        name = $mapData.MapName
        displayName = if ($overview) { $overview.MapName -replace '^w_', '' -replace '_', ' ' } else { $mapData.MapName }
        version = $mapData.GameVersion
        seed = [int]$mapData.Seed
        uniqueId = [long]$mapData.UniqueWorldID
        worldTime = [double]$mapData.WorldTimeDouble
        lastPlayed = if ($overview) { $overview.DateLastTimePlayed } else { $null }
        ringRotations = @($mapData.RingRotations | ForEach-Object { [single]$_ })
    }
    player = $player
    homeIsland = $homeIsland
    islands = @($islands)
    sectors = @($sectors)
    clusters = @($clusters)
    titans = @($titans)
}

$result | ConvertTo-Json -Depth 8 -Compress
