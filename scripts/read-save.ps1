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

if (-not ('AloftCompanion.IslandEntityAnalyzer' -as [type])) {
    Add-Type -TypeDefinition @'
namespace AloftCompanion {
    public sealed class IslandEntitySummary {
        public int EntityCount;
        public double MinX = double.MaxValue;
        public double MaxX = double.MinValue;
        public double MinZ = double.MaxValue;
        public double MaxZ = double.MinValue;
        public readonly System.Collections.Generic.Dictionary<int, int> PopulationCounts = new System.Collections.Generic.Dictionary<int, int>();
        public readonly System.Collections.Generic.Dictionary<int, int> FoliageCounts = new System.Collections.Generic.Dictionary<int, int>();
    }

    public static class IslandEntityAnalyzer {
        private static void Increment(System.Collections.Generic.Dictionary<int, int> values, int id) {
            int count;
            values.TryGetValue(id, out count);
            values[id] = count + 1;
        }

        public static IslandEntitySummary Analyze(System.Array entities) {
            var result = new IslandEntitySummary();
            if (entities == null || entities.Length == 0) return result;
            var elementType = entities.GetType().GetElementType();
            var positionField = elementType.GetField("Position");
            var typeField = elementType.GetField("EntityDataType");
            var idField = elementType.GetField("EntityDataID");
            var vectorType = positionField.FieldType;
            var xField = vectorType.GetField("x");
            var zField = vectorType.GetField("z");
            foreach (var entity in entities) {
                if (entity == null) continue;
                var position = positionField.GetValue(entity);
                var x = System.Convert.ToDouble(xField.GetValue(position));
                var z = System.Convert.ToDouble(zField.GetValue(position));
                result.EntityCount++;
                if (x < result.MinX) result.MinX = x;
                if (x > result.MaxX) result.MaxX = x;
                if (z < result.MinZ) result.MinZ = z;
                if (z > result.MaxZ) result.MaxZ = z;
                var entityType = System.Convert.ToInt32(typeField.GetValue(entity));
                var entityId = System.Convert.ToInt32(idField.GetValue(entity));
                if (entityType == 2) Increment(result.FoliageCounts, entityId);
                else if (entityType == 3) Increment(result.PopulationCounts, entityId);
            }
            return result;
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
$populationIdType = $aloftAssembly.GetType('Utilities.PopulationID+ID')
$foliageIdType = $aloftAssembly.GetType('Creator.SCreatorFoliage+CreatorFoliageID')
$templateAnalysisCache = @{}
$templateCacheHits = 0
$templateCacheMisses = 0

function New-ContentBuckets {
    return @{ resources = @{}; flora = @{}; fauna = @{} }
}

function Add-ContentEntry($Bucket, [string]$Name, [string]$Id, [int]$Count = 1) {
    if (-not $Bucket.ContainsKey($Name)) {
        $Bucket[$Name] = [pscustomobject]@{
            Name = $Name
            Count = 0
            Ids = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        }
    }
    $Bucket[$Name].Count += $Count
    if ($Id) { $Bucket[$Name].Ids.Add($Id) | Out-Null }
}

function Get-NaturalPopulationClassification([string]$Id) {
    if (-not $Id) { return $null }
    if ($Id -match '^Pod(Alpaca|Goat|Sheep|Pheasant)$') {
        return [pscustomobject]@{ Category = 'fauna'; Name = $Matches[1] }
    }
    if ($Id -match '^CritterHabitat') {
        return [pscustomobject]@{ Category = 'fauna'; Name = 'Critter habitat' }
    }
    if ($Id -match '^(Coal|Salt|Windstone|Biome02Firestone|Biome03WhistlingStone|WindstoneGem)') {
        $name = if ($Id -match 'Firestone') { 'Firestone' } elseif ($Id -match 'WhistlingStone') { 'Whistling Stone' } elseif ($Id -match 'Windstone') { 'Windstone' } elseif ($Id -match '^Coal') { 'Coal' } else { 'Salt' }
        return [pscustomobject]@{ Category = 'resources'; Name = $name }
    }
    if ($Id -match '^(Clay01|Biome03ClayDeposit|ClayRubble)') {
        return [pscustomobject]@{ Category = 'resources'; Name = 'Clay' }
    }
    if ($Id -match '^(IronStump)') {
        return [pscustomobject]@{ Category = 'resources'; Name = 'Ironwood' }
    }
    if ($Id -match '^(HardStone)') {
        return [pscustomobject]@{ Category = 'resources'; Name = 'Hardstone' }
    }
    if ($Id -match '^(Stone\d|Biome0[123]Stone|Biome03StonePile|RockPile|Bones)') {
        $name = if ($Id -match '^Bones') { 'Bones' } else { 'Stone' }
        return [pscustomobject]@{ Category = 'resources'; Name = $name }
    }
    if ($Id -match '^(FallenLog|Stump)') {
        return [pscustomobject]@{ Category = 'resources'; Name = 'Wood' }
    }
    if ($Id -match '^(Veggie)(.+)$') {
        return [pscustomobject]@{ Category = 'flora'; Name = $Matches[2] }
    }
    if ($Id -match '^(TreeFir|FirElder)') {
        return [pscustomobject]@{ Category = 'flora'; Name = 'Fir Tree' }
    }
    if ($Id -match '^(Tree\d|BalancingTree)') {
        return [pscustomobject]@{ Category = 'flora'; Name = 'Tree' }
    }
    if ($Id -match '(Cactus)') {
        return [pscustomobject]@{ Category = 'flora'; Name = 'Cactus' }
    }
    if ($Id -match '^(AloeVera)') {
        return [pscustomobject]@{ Category = 'flora'; Name = 'Aloe Vera' }
    }
    if ($Id -match '^(FlaxGroup|FlaxBreak)') {
        return [pscustomobject]@{ Category = 'flora'; Name = 'Flax' }
    }
    if ($Id -match '(Sunflower)') {
        return [pscustomobject]@{ Category = 'flora'; Name = 'Sunflower' }
    }
    if ($Id -match '(BerryBush)') {
        return [pscustomobject]@{ Category = 'flora'; Name = 'Berry Bush' }
    }
    if ($Id -match '(Fern)') {
        return [pscustomobject]@{ Category = 'flora'; Name = 'Fern' }
    }
    if ($Id -match '(Vines|Vine)') {
        return [pscustomobject]@{ Category = 'flora'; Name = 'Vines' }
    }
    if ($Id -match '(Flower|Crystanthemeum)') {
        return [pscustomobject]@{ Category = 'flora'; Name = 'Flowers' }
    }
    if ($Id -match '(Bush)') {
        return [pscustomobject]@{ Category = 'flora'; Name = 'Bushes' }
    }
    if ($Id -match '^(Plant|DeadPlant|SickPlant)') {
        return [pscustomobject]@{ Category = 'flora'; Name = 'Plants' }
    }
    return $null
}

function Add-PopulationContent($Buckets, [int]$Id, [int]$Count = 1) {
    if (-not [Enum]::IsDefined($populationIdType, $Id)) { return }
    $rawId = [Enum]::GetName($populationIdType, $Id)
    $classification = Get-NaturalPopulationClassification $rawId
    if ($classification) { Add-ContentEntry $Buckets[$classification.Category] $classification.Name $rawId $Count }
}

function Convert-ContentBuckets($Buckets) {
    $result = [ordered]@{}
    foreach ($category in @('resources', 'flora', 'fauna')) {
        $result[$category] = @($Buckets[$category].Values | Sort-Object Name | ForEach-Object {
            [ordered]@{ name = $_.Name; count = $_.Count; ids = @($_.Ids | Sort-Object) }
        })
    }
    return $result
}

function Get-IslandAnalysis($Island) {
    $template = $Island.IslandWithPqp.Island
    $exports = @($template.ExportDatas)
    $cacheKey = if ($Island.IslandName) {
        "instance:$($Island.UniquePlatformId)"
    } else {
        "template:$($template.IslandJsonName):$($template.FloatPrecision):$($exports.Count)"
    }
    if ($templateAnalysisCache.ContainsKey($cacheKey)) {
        $script:templateCacheHits++
        return $templateAnalysisCache[$cacheKey]
    }
    $script:templateCacheMisses++
    $emptyContents = Convert-ContentBuckets (New-ContentBuckets)
    if (-not $entityDataMethod -or $exports.Count -eq 0) {
        $emptyResult = [ordered]@{ size = $null; expected = $emptyContents }
        $templateAnalysisCache[$cacheKey] = $emptyResult
        return $emptyResult
    }

    try {
        $arguments = New-Object object[] 2
        $arguments[0] = $template.ExportDatas
        $arguments[1] = [single]$template.FloatPrecision
        $entities = $entityDataMethod.Invoke($null, $arguments)
        $summary = [AloftCompanion.IslandEntityAnalyzer]::Analyze($entities)
        $buckets = New-ContentBuckets
        $foliageIds = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        foreach ($entry in $summary.PopulationCounts.GetEnumerator()) {
            Add-PopulationContent $buckets ([int]$entry.Key) ([int]$entry.Value)
        }
        $foliageCount = 0
        foreach ($entry in $summary.FoliageCounts.GetEnumerator()) {
            $foliageCount += [int]$entry.Value
            if ([Enum]::IsDefined($foliageIdType, [int]$entry.Key)) {
                $foliageIds.Add([Enum]::GetName($foliageIdType, [int]$entry.Key)) | Out-Null
            }
        }
        if ($foliageCount -gt 0) {
            Add-ContentEntry $buckets.flora 'Decorative foliage' $null $foliageCount
            foreach ($foliageId in $foliageIds) { $buckets.flora['Decorative foliage'].Ids.Add($foliageId) | Out-Null }
        }

        $size = $null
        if ($summary.EntityCount -gt 0) {
            $width = [math]::Max(1, $summary.MaxX - $summary.MinX)
            $depth = [math]::Max(1, $summary.MaxZ - $summary.MinZ)
            $size = [ordered]@{
                width = [math]::Round($width, 2)
                depth = [math]::Round($depth, 2)
                diameter = [math]::Round([math]::Max($width, $depth), 2)
                entityCount = $summary.EntityCount
            }
        }

        $result = [ordered]@{ size = $size; expected = Convert-ContentBuckets $buckets }
        $templateAnalysisCache[$cacheKey] = $result
        return $result
    } catch {
        $failedResult = [ordered]@{ size = $null; expected = $emptyContents }
        $templateAnalysisCache[$cacheKey] = $failedResult
        return $failedResult
    }
}

function Get-SavedContent($Island) {
    $buckets = New-ContentBuckets
    foreach ($population in @($Island.Populations)) {
        if ($null -ne $population) { Add-PopulationContent $buckets ([int]$population.ID) }
    }
    return Convert-ContentBuckets $buckets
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
$contentCatalogPath = Join-Path (Split-Path $PSScriptRoot -Parent) '.cache\island-template-catalog.json'
if (Test-Path -LiteralPath $contentCatalogPath) {
    try {
        $catalog = Get-Content -LiteralPath $contentCatalogPath -Raw | ConvertFrom-Json
        if ($catalog.schemaVersion -eq 1 -and [string]$catalog.gameVersion -eq [string]$mapData.GameVersion) {
            foreach ($entry in $catalog.entries.psobject.Properties) { $templateAnalysisCache[$entry.Name] = $entry.Value }
        }
    } catch {
        $templateAnalysisCache.Clear()
    }
}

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
            $homeAnalysis = Get-IslandAnalysis $homeData
            $homeIsland = [ordered]@{
                index = [int]$homeData.InGameIndex
                guid = $homeData.UniquePlatformId.ToString()
                name = $homeData.IslandName
                position = Get-Vector $homeData.Position
                rotation = Get-Vector $homeData.Rotation
                size = $homeAnalysis.size
                biome = Get-EnumName $homeData.SavedAdditionalData.BiomeID
                context = Get-EnumName $homeData.SavedAdditionalData.ContextID
                discovered = $true
                spawned = $true
                isHome = $true
                contents = [ordered]@{
                    expected = $homeAnalysis.expected
                    saved = Get-SavedContent $homeData
                    savedAvailable = $true
                }
            }
        }
    }
}

$islands = foreach ($island in $mapData.Islands) {
    $boolData = $island.SyncedDataKit.BoolData
    $analysis = Get-IslandAnalysis $island
    $pqpCategories = @($island.IslandWithPqp.PqpData | ForEach-Object { Get-EnumName $_.PqpCategory } | Where-Object { $_ -and $_ -ne 'None' } | Select-Object -Unique)
    $hasBeacon = (27..31 | Where-Object { Get-BoolAt $boolData $_ }).Count -gt 0
    [ordered]@{
        index = [int]$island.InGameIndex
        guid = $island.UniquePlatformId.ToString()
        name = $island.IslandName
        position = Get-Vector $island.Position
        rotation = Get-Vector $island.Rotation
        size = $analysis.size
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
        contents = [ordered]@{
            expected = $analysis.expected
            saved = Get-SavedContent $island
            savedAvailable = [bool]$island.SavedAdditionalData.SpawnedIslandAtleastOnce
        }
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

if ($env:ALOFT_CONTENT_CACHE_DIAGNOSTICS -eq '1') {
    [Console]::Error.WriteLine("Island content cache: $templateCacheHits hit(s), $templateCacheMisses miss(es), $($templateAnalysisCache.Count) entries")
}

try {
    $persistedEntries = [ordered]@{}
    foreach ($entry in $templateAnalysisCache.GetEnumerator() | Where-Object { $_.Key.StartsWith('template:') } | Sort-Object Key) {
        $persistedEntries[$entry.Key] = $entry.Value
    }
    $catalogDirectory = Split-Path $contentCatalogPath -Parent
    [IO.Directory]::CreateDirectory($catalogDirectory) | Out-Null
    $temporaryCatalogPath = "$contentCatalogPath.tmp"
    [ordered]@{ schemaVersion = 1; gameVersion = [string]$mapData.GameVersion; entries = $persistedEntries } |
        ConvertTo-Json -Depth 8 -Compress | Set-Content -LiteralPath $temporaryCatalogPath -Encoding UTF8
    Move-Item -LiteralPath $temporaryCatalogPath -Destination $contentCatalogPath -Force
} catch {
    # Content caching is an optimization; a cache failure must never block map loading.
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
