using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using BepInEx;
using Character;
using Fusion;
using Lanes;
using Misc.Player_Waypoint;
using Player;
using Terrain.Platforms;
using Terrain.World;
using UnityEngine;

namespace AloftCompanion.RuntimeBridge
{
    [BepInPlugin(PluginGuid, PluginName, PluginVersion)]
    public sealed class RuntimeBridgePlugin : BaseUnityPlugin
    {
        public const string PluginGuid = "de.lenz.aloft.companion.runtime";
        public const string PluginName = "Aloft Companion Runtime Bridge";
        public const string PluginVersion = "0.3.0";
        public const int Port = 52189;

        private TcpListener _listener;
        private Thread _serverThread;
        private volatile bool _running;
        private volatile string _snapshot = "{\"schemaVersion\":1,\"ready\":false}";
        private volatile string _worldSnapshot = "{\"schemaVersion\":1,\"ready\":false}";
        private float _nextPlayerRefresh;
        private float _nextPlatformRefresh;
        private float _nextHomeRefresh;
        private float _nextHomeResolve;
        private long _sequence;
        private long _platformSequence;
        private long _worldSequence;
        private string _platformJson = "[]";
        private string _laneJson = "[]";
        private string _homePlatformJson = "null";
        private volatile string _requestedHomeGuid;
        private string _resolvedHomeGuid;
        private PlatformGlobalData _homePlatform;
        private bool _inWorldLastTick;
        private bool _platformsCaptured;
        private bool _lanesCaptured;
        private float _nextLaneRefresh;
        private PlayerManager _player;
        private ClusterManager _clusterManager;
        private PlatformManager _platformManager;
        private PlayerWaypointManager _waypointManager;
        private readonly ConcurrentQueue<RuntimeCommand> _runtimeCommands = new ConcurrentQueue<RuntimeCommand>();
        private readonly string _commandToken = Guid.NewGuid().ToString("N");

        private sealed class RuntimeCommand
        {
            internal string Action;
            internal Guid? IslandGuid;
            internal float? X;
            internal float? Z;
            internal int StatusCode = 200;
            internal string Result = "{\"ok\":false,\"error\":\"Runtime command did not complete.\"}";
            internal readonly ManualResetEventSlim Completed = new ManualResetEventSlim(false);
        }

        private void Awake()
        {
            var host = new GameObject("~ Aloft Companion Runtime Host ~");
            host.hideFlags = HideFlags.HideAndDontSave;
            DontDestroyOnLoad(host);
            host.AddComponent<RuntimeBridgeDriver>().Owner = this;
            try
            {
                _listener = new TcpListener(IPAddress.Loopback, Port);
                _listener.Start(4);
                _running = true;
                _serverThread = new Thread(ServeLoop)
                {
                    IsBackground = true,
                    Name = "AloftCompanionRuntimeBridge"
                };
                _serverThread.Start();
                Logger.LogInfo("Runtime bridge listening on 127.0.0.1:" + Port);
            }
            catch (Exception exception)
            {
                Logger.LogError("Runtime bridge could not start: " + exception);
            }
        }

        internal void Tick()
        {
            if (!_running) return;
            ProcessRuntimeCommands();
            if (Time.unscaledTime < _nextPlayerRefresh) return;
            _nextPlayerRefresh = Time.unscaledTime + 0.2f;

            try
            {
                ResolveManagers();
                ResolveHomePlatform();
                if (_homePlatform != null && Time.unscaledTime >= _nextHomeRefresh)
                {
                    _nextHomeRefresh = Time.unscaledTime + 1f;
                    _homePlatformJson = BuildHomePlatformJson();
                }
                var inWorld = _player && _player.Movement && _platformManager &&
                    _platformManager.PlatformGlobalList != null;
                if (!inWorld)
                {
                    if (_inWorldLastTick)
                    {
                        _platformsCaptured = false;
                        _lanesCaptured = false;
                        _platformJson = "[]";
                        _laneJson = "[]";
                        _homePlatform = null;
                        _resolvedHomeGuid = null;
                        _homePlatformJson = "null";
                        _nextHomeResolve = 0f;
                        _worldSnapshot = BuildWorldSnapshotJson();
                    }
                    _inWorldLastTick = false;
                }
                else
                {
                    if (!_inWorldLastTick)
                    {
                        _inWorldLastTick = true;
                        _nextLaneRefresh = Time.unscaledTime + 5f;
                    }
                    if (!_platformsCaptured || Time.unscaledTime >= _nextPlatformRefresh)
                    {
                        _platformsCaptured = true;
                        _nextPlatformRefresh = Time.unscaledTime + 60f;
                        _platformJson = BuildPlatformsJson();
                        _worldSnapshot = BuildWorldSnapshotJson();
                    }
                    if (!_lanesCaptured && Time.unscaledTime >= _nextLaneRefresh)
                    {
                        _nextLaneRefresh = Time.unscaledTime + 10f;
                        int laneCount;
                        var lanes = BuildLanesJson(out laneCount);
                        if (laneCount > 0)
                        {
                            _laneJson = lanes;
                            _lanesCaptured = true;
                            _worldSnapshot = BuildWorldSnapshotJson();
                            Logger.LogInfo("Captured " + laneCount + " wind lanes for the loaded world");
                        }
                    }
                }
                _snapshot = BuildSnapshotJson();
            }
            catch (Exception exception)
            {
                Logger.LogWarning("Runtime snapshot failed: " + exception.Message);
            }
        }

        private void ResolveManagers()
        {
            if (!_player)
            {
                var players = FindObjectsOfType<PlayerManager>();
                foreach (var candidate in players)
                {
                    var networkObject = candidate.GetComponentInParent<NetworkObject>();
                    if (networkObject != null && networkObject.HasInputAuthority)
                    {
                        _player = candidate;
                        break;
                    }
                }
                if (!_player && players.Length > 0) _player = players[0];
            }
            if (!_clusterManager) _clusterManager = FindObjectOfType<ClusterManager>();
            if (!_platformManager) _platformManager = FindObjectOfType<PlatformManager>();
            if (!_waypointManager) _waypointManager = FindObjectOfType<PlayerWaypointManager>();
        }

        private void ResolveHomePlatform()
        {
            var requested = _requestedHomeGuid;
            if (string.IsNullOrEmpty(requested)) return;
            if (_homePlatform != null && string.Equals(_resolvedHomeGuid, requested, StringComparison.OrdinalIgnoreCase)) return;
            if (!_platformManager || _platformManager.PlatformGlobalList == null || Time.unscaledTime < _nextHomeResolve) return;

            _nextHomeResolve = Time.unscaledTime + 5f;
            _homePlatform = null;
            foreach (var platform in _platformManager.PlatformGlobalList)
            {
                if (platform == null || !string.Equals(platform.UniqueId.ToString(), requested, StringComparison.OrdinalIgnoreCase)) continue;
                _homePlatform = platform;
                _resolvedHomeGuid = requested;
                _nextHomeRefresh = 0f;
                break;
            }
        }

        private string BuildSnapshotJson()
        {
            var builder = new StringBuilder(1024);
            builder.Append("{\"schemaVersion\":1,\"ready\":true,\"sequence\":")
                .Append(++_sequence)
                .Append(",\"platformSequence\":").Append(_platformSequence)
                .Append(",\"worldSequence\":").Append(_worldSequence)
                .Append(",\"timestamp\":\"")
                .Append(DateTime.UtcNow.ToString("o", CultureInfo.InvariantCulture))
                .Append("\",\"inWorld\":")
                .Append(_player && _player.Movement ? "true" : "false")
                .Append(",\"worldId\":");
            var currentWorld = CharacterIO.CurrentWorldData;
            if (currentWorld != null) builder.Append(currentWorld.UniqueWorldID);
            else builder.Append("null");
            builder
                .Append(",\"player\":");

            if (_player && _player.Movement)
            {
                builder.Append("{\"position\":");
                AppendVector(builder, _player.Movement.TruePosition);
                builder.Append(",\"currentIslandGuid\":");
                var island = _player.AffectedByPlatform ? _player.AffectedByPlatform.LastLandedPlatform : null;
                if (island != null) AppendString(builder, island.UniqueId.ToString());
                else builder.Append("null");
                builder.Append('}');
            }
            else
            {
                builder.Append("null");
            }

            builder.Append(",\"cluster\":");
            var cluster = _clusterManager ? _clusterManager.CurrentPlayerCluster : null;
            var sector = _clusterManager ? _clusterManager.CurrentPlayerSector : null;
            if (cluster != null)
            {
                builder.Append("{\"index\":").Append(cluster.Index)
                    .Append(",\"sectorIndex\":").Append(cluster.SectorId)
                    .Append(",\"ring\":").Append(sector != null ? sector.RingIndex : 0)
                    .Append(",\"position\":");
                AppendSerializableVector(builder, cluster.TruePosition);
                builder.Append('}');
            }
            else
            {
                builder.Append("null");
            }

            builder.Append(",\"homePlatform\":").Append(_homePlatformJson).Append('}');
            return builder.ToString();
        }

        private string BuildHomePlatformJson()
        {
            if (_homePlatform == null) return "null";
            var builder = new StringBuilder(160);
            builder.Append("{\"guid\":");
            AppendString(builder, _homePlatform.UniqueId.ToString());
            builder.Append(",\"position\":");
            AppendVector(builder, _homePlatform.Position);
            builder.Append('}');
            return builder.ToString();
        }

        private string BuildWorldSnapshotJson()
        {
            var builder = new StringBuilder(256 + _platformJson.Length + _laneJson.Length);
            builder.Append("{\"schemaVersion\":1,\"ready\":true,\"worldSequence\":")
                .Append(++_worldSequence)
                .Append(",\"platformSequence\":").Append(_platformSequence)
                .Append(",\"platforms\":").Append(_platformJson)
                .Append(",\"lanes\":").Append(_laneJson).Append('}');
            return builder.ToString();
        }

        private static string BuildLanesJson(out int laneCount)
        {
            var managers = Resources.FindObjectsOfTypeAll<LaneManager>();
            var seen = new HashSet<string>();
            var builder = new StringBuilder(4096);
            builder.Append('[');
            var first = true;
            foreach (var manager in managers)
            {
                if (manager == null) continue;
                List<int> clusters;
                try { clusters = manager.GetConnectedClusters(); }
                catch { continue; }
                if (clusters == null || clusters.Count < 2) continue;
                clusters.Sort();
                var from = clusters[0];
                var to = clusters[clusters.Count - 1];
                var key = from + ":" + to;
                if (!seen.Add(key)) continue;
                if (!first) builder.Append(',');
                first = false;
                builder.Append("{\"id\":\"").Append(key)
                    .Append("\",\"from\":").Append(from)
                    .Append(",\"to\":").Append(to)
                    .Append(",\"active\":").Append(manager.gameObject.activeInHierarchy ? "true" : "false")
                    .Append('}');
            }
            builder.Append(']');
            laneCount = seen.Count;
            return builder.ToString();
        }

        private string BuildPlatformsJson()
        {
            if (!_platformManager || _platformManager.PlatformGlobalList == null) return "[]";
            _platformSequence++;
            var builder = new StringBuilder(65536);
            builder.Append('[');
            var first = true;
            foreach (var platform in _platformManager.PlatformGlobalList)
            {
                if (platform == null) continue;
                if (!first) builder.Append(',');
                first = false;
                builder.Append("{\"guid\":");
                AppendString(builder, platform.UniqueId.ToString());
                builder.Append(",\"index\":").Append(platform.InGameIndex)
                    .Append(",\"position\":");
                AppendVector(builder, platform.Position);
                builder.Append(",\"stateAvailable\":").Append(platform.Soul != null ? "true" : "false")
                    .Append(",\"discovered\":").Append(GetBool(platform, 3) ? "true" : "false")
                    .Append(",\"corrupted\":").Append(GetBool(platform, 1) ? "true" : "false")
                    .Append(",\"restored\":").Append(GetBool(platform, 38) ? "true" : "false")
                    .Append(",\"hidden\":").Append(GetBool(platform, 25) ? "true" : "false")
                    .Append('}');
            }
            builder.Append(']');
            return builder.ToString();
        }

        private static bool GetBool(PlatformGlobalData platform, int index)
        {
            try { return platform.Soul != null && platform.Soul.GetBool(index); }
            catch { return false; }
        }

        private static void AppendVector(StringBuilder builder, Vector3 value)
        {
            builder.Append("{\"x\":").Append(Float(value.x))
                .Append(",\"y\":").Append(Float(value.y))
                .Append(",\"z\":").Append(Float(value.z)).Append('}');
        }

        private static void AppendSerializableVector(StringBuilder builder, Utilities.SaveMethod01.SerializableVector value)
        {
            builder.Append("{\"x\":").Append(Float(value.X))
                .Append(",\"y\":").Append(Float(value.Y))
                .Append(",\"z\":").Append(Float(value.Z)).Append('}');
        }

        private static string Float(float value)
        {
            return value.ToString("R", CultureInfo.InvariantCulture);
        }

        private static void AppendString(StringBuilder builder, string value)
        {
            builder.Append('"').Append(value.Replace("\\", "\\\\").Replace("\"", "\\\"")).Append('"');
        }

        private void ProcessRuntimeCommands()
        {
            RuntimeCommand command;
            while (_runtimeCommands.TryDequeue(out command))
            {
                try
                {
                    ResolveManagers();
                    if (!_player || !_player.Movement || !_platformManager || _platformManager.PlatformGlobalList == null)
                        throw new InvalidOperationException("Aloft is not in a loaded world.");

                    PlatformGlobalData platform = null;
                    if (command.IslandGuid.HasValue)
                    {
                        foreach (var candidate in _platformManager.PlatformGlobalList)
                        {
                            if (candidate != null && candidate.UniqueId == command.IslandGuid.Value)
                            {
                                platform = candidate;
                                break;
                            }
                        }
                        if (platform == null || platform.Soul == null)
                            throw new InvalidOperationException("The selected island is not currently available in the loaded world.");
                    }

                    if (string.Equals(command.Action, "inspect", StringComparison.Ordinal))
                    {
                        command.Result = BuildIslandDetailsJson(platform);
                    }
                    else if (string.Equals(command.Action, "mark", StringComparison.Ordinal))
                    {
                        if (!_waypointManager) _waypointManager = FindObjectOfType<PlayerWaypointManager>();
                        if (!_waypointManager) throw new InvalidOperationException("Aloft's waypoint manager is not ready.");
                        if (platform != null)
                            _waypointManager.Input_TryAddWaypointFromTableMap(platform.InGameIndex);
                        else
                            _waypointManager.Input_TryAddWaypointFromTableMap(
                                new Vector3(command.X.Value, _player.Movement.TruePosition.y, command.Z.Value));
                        command.Result = SuccessResult("mark", command.IslandGuid, "In-game waypoint updated.");
                    }
                    else if (string.Equals(command.Action, "teleport", StringComparison.Ordinal))
                    {
                        if (!platform.UniqueId.Equals(command.IslandGuid.Value))
                            throw new InvalidOperationException("The teleport destination is invalid.");
                        if (_player.Movement.IsTeleportingToIsland)
                            throw new InvalidOperationException("Aloft is already teleporting the player.");
                        _player.Movement.TeleportPlayerToIsland(
                            platform.UniqueId,
                            Utilities.LText.Value("UI_TELEPORTING"),
                            "Companion Map experimental teleport",
                            -1f,
                            true,
                            null);
                        command.Result = SuccessResult("teleport", command.IslandGuid, "Aloft accepted the teleport request.");
                    }
                    else
                    {
                        throw new InvalidOperationException("Unknown runtime command.");
                    }
                }
                catch (Exception exception)
                {
                    command.StatusCode = 400;
                    command.Result = ErrorResult(exception.Message);
                    Logger.LogWarning("Runtime command failed: " + exception.Message);
                }
                finally
                {
                    command.Completed.Set();
                }
            }
        }

        private static void IncrementCount(Dictionary<string, int> counts, string id)
        {
            if (string.IsNullOrEmpty(id) || string.Equals(id, "None", StringComparison.Ordinal)) return;
            int count;
            counts.TryGetValue(id, out count);
            counts[id] = count + 1;
        }

        private static void AppendCounts(StringBuilder builder, Dictionary<string, int> counts)
        {
            var ids = new List<string>(counts.Keys);
            ids.Sort(StringComparer.Ordinal);
            builder.Append('[');
            for (var index = 0; index < ids.Count; index++)
            {
                if (index > 0) builder.Append(',');
                builder.Append("{\"id\":");
                AppendString(builder, ids[index]);
                builder.Append(",\"count\":").Append(counts[ids[index]]).Append('}');
            }
            builder.Append(']');
        }

        private static string BuildIslandDetailsJson(PlatformGlobalData platform)
        {
            var populations = new Dictionary<string, int>(StringComparer.Ordinal);
            foreach (var population in platform.PopulationSouls.Values)
            {
                if (population != null) IncrementCount(populations, population.PopulationID.ToString());
            }

            var npcs = new Dictionary<string, int>(StringComparer.Ordinal);
            if (platform.NpcTrackers != null)
            {
                foreach (var tracker in platform.NpcTrackers)
                {
                    if (tracker != null && tracker.NpcData != null) IncrementCount(npcs, tracker.NpcData.NpcId.ToString());
                }
            }

            var builder = new StringBuilder(2048);
            builder.Append("{\"ok\":true,\"action\":\"inspect\",\"guid\":");
            AppendString(builder, platform.UniqueId.ToString());
            builder.Append(",\"populations\":");
            AppendCounts(builder, populations);
            builder.Append(",\"npcs\":");
            AppendCounts(builder, npcs);
            return builder.Append('}').ToString();
        }

        private static string SuccessResult(string action, Guid? guid, string message)
        {
            var builder = new StringBuilder(192);
            builder.Append("{\"ok\":true,\"action\":");
            AppendString(builder, action);
            builder.Append(",\"guid\":");
            if (guid.HasValue) AppendString(builder, guid.Value.ToString()); else builder.Append("null");
            builder.Append(",\"message\":");
            AppendString(builder, message);
            return builder.Append('}').ToString();
        }

        private static string ErrorResult(string message)
        {
            var builder = new StringBuilder(128);
            builder.Append("{\"ok\":false,\"error\":");
            AppendString(builder, message);
            return builder.Append('}').ToString();
        }

        private static Dictionary<string, string> ParseForm(string body)
        {
            var values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (var pair in (body ?? string.Empty).Split('&'))
            {
                if (string.IsNullOrEmpty(pair)) continue;
                var separator = pair.IndexOf('=');
                var key = separator >= 0 ? pair.Substring(0, separator) : pair;
                var value = separator >= 0 ? pair.Substring(separator + 1) : string.Empty;
                values[Uri.UnescapeDataString(key.Replace("+", " "))] = Uri.UnescapeDataString(value.Replace("+", " "));
            }
            return values;
        }

        private static RuntimeCommand ParseRuntimeCommand(string body)
        {
            var values = ParseForm(body);
            string action;
            if (!values.TryGetValue("action", out action) ||
                (!string.Equals(action, "mark", StringComparison.Ordinal) &&
                 !string.Equals(action, "teleport", StringComparison.Ordinal) &&
                 !string.Equals(action, "inspect", StringComparison.Ordinal)))
                throw new InvalidOperationException("Unknown runtime command.");

            var command = new RuntimeCommand { Action = action };
            string guidText;
            Guid guid;
            if (values.TryGetValue("guid", out guidText) && Guid.TryParse(guidText, out guid)) command.IslandGuid = guid;

            string xText;
            string zText;
            float x;
            float z;
            if (values.TryGetValue("x", out xText) && values.TryGetValue("z", out zText) &&
                float.TryParse(xText, NumberStyles.Float, CultureInfo.InvariantCulture, out x) &&
                float.TryParse(zText, NumberStyles.Float, CultureInfo.InvariantCulture, out z))
            {
                command.X = x;
                command.Z = z;
            }

            if (string.Equals(action, "mark", StringComparison.Ordinal) && !command.IslandGuid.HasValue && (!command.X.HasValue || !command.Z.HasValue))
                throw new InvalidOperationException("A waypoint requires an island or position.");
            if (string.Equals(action, "teleport", StringComparison.Ordinal) && !command.IslandGuid.HasValue)
                throw new InvalidOperationException("Teleport requires an island.");
            if (string.Equals(action, "inspect", StringComparison.Ordinal) && !command.IslandGuid.HasValue)
                throw new InvalidOperationException("Live island details require an island.");
            return command;
        }

        private static void WriteHttpResponse(NetworkStream stream, int statusCode, string body)
        {
            var status = statusCode == 200 ? "200 OK" : statusCode == 401 ? "401 Unauthorized" :
                statusCode == 404 ? "404 Not Found" : statusCode == 503 ? "503 Service Unavailable" : "400 Bad Request";
            var bytes = Encoding.UTF8.GetBytes(body);
            var header = Encoding.ASCII.GetBytes(
                "HTTP/1.1 " + status + "\r\n" +
                "Content-Type: application/json; charset=utf-8\r\n" +
                "Cache-Control: no-store\r\n" +
                "Connection: close\r\n" +
                "Content-Length: " + bytes.Length + "\r\n\r\n");
            stream.Write(header, 0, header.Length);
            stream.Write(bytes, 0, bytes.Length);
        }

        private void ServeLoop()
        {
            while (_running)
            {
                try
                {
                    using (var client = _listener.AcceptTcpClient())
                    {
                        client.ReceiveTimeout = 1000;
                        client.SendTimeout = 1000;
                        using (var stream = client.GetStream())
                        using (var reader = new StreamReader(stream, Encoding.ASCII, false, 1024, true))
                        {
                            var requestLine = reader.ReadLine() ?? string.Empty;
                            var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                            string line;
                            while (!string.IsNullOrEmpty(line = reader.ReadLine()))
                            {
                                var separator = line.IndexOf(':');
                                if (separator > 0) headers[line.Substring(0, separator).Trim()] = line.Substring(separator + 1).Trim();
                            }
                            var contentLength = 0;
                            string contentLengthText;
                            if (headers.TryGetValue("Content-Length", out contentLengthText)) int.TryParse(contentLengthText, out contentLength);
                            if (contentLength < 0 || contentLength > 4096)
                            {
                                WriteHttpResponse(stream, 400, ErrorResult("Runtime command body is too large."));
                                continue;
                            }
                            var bodyChars = new char[contentLength];
                            var bodyRead = 0;
                            while (bodyRead < contentLength)
                            {
                                var count = reader.Read(bodyChars, bodyRead, contentLength - bodyRead);
                                if (count <= 0) break;
                                bodyRead += count;
                            }
                            var requestBody = new string(bodyChars, 0, bodyRead);
                            var isLive = requestLine.StartsWith("GET /live ", StringComparison.Ordinal) ||
                                requestLine.StartsWith("GET /live?", StringComparison.Ordinal);
                            var isWorld = requestLine.StartsWith("GET /world ", StringComparison.Ordinal);
                            var isHealth = requestLine.StartsWith("GET /health ", StringComparison.Ordinal);
                            var isCommand = requestLine.StartsWith("POST /command ", StringComparison.Ordinal);
                            if (isLive)
                            {
                                var guidStart = requestLine.IndexOf("homeGuid=", StringComparison.Ordinal);
                                if (guidStart >= 0)
                                {
                                    guidStart += 9;
                                    var guidEnd = requestLine.IndexOfAny(new[] { '&', ' ' }, guidStart);
                                    if (guidEnd < 0) guidEnd = requestLine.Length;
                                    _requestedHomeGuid = Uri.UnescapeDataString(requestLine.Substring(guidStart, guidEnd - guidStart));
                                }
                            }
                            if (isCommand)
                            {
                                string suppliedToken;
                                if (!headers.TryGetValue("X-Aloft-Companion-Token", out suppliedToken) ||
                                    !string.Equals(suppliedToken, _commandToken, StringComparison.Ordinal))
                                {
                                    WriteHttpResponse(stream, 401, ErrorResult("Runtime command token is invalid."));
                                    continue;
                                }
                                try
                                {
                                    var command = ParseRuntimeCommand(requestBody);
                                    _runtimeCommands.Enqueue(command);
                                    if (!command.Completed.Wait(2500))
                                        WriteHttpResponse(stream, 503, ErrorResult("Aloft did not process the command in time."));
                                    else
                                        WriteHttpResponse(stream, command.StatusCode, command.Result);
                                }
                                catch (Exception exception)
                                {
                                    WriteHttpResponse(stream, 400, ErrorResult(exception.Message));
                                }
                                continue;
                            }

                            var responseBody = isLive ? _snapshot : isWorld ? _worldSnapshot : isHealth
                                ? "{\"ok\":true,\"bridgeVersion\":\"" + PluginVersion + "\",\"commandToken\":\"" + _commandToken + "\"}"
                                : ErrorResult("Not found.");
                            WriteHttpResponse(stream, isLive || isWorld || isHealth ? 200 : 404, responseBody);
                        }
                    }
                }
                catch (SocketException) { if (!_running) return; }
                catch (ObjectDisposedException) { return; }
                catch (Exception exception) { Logger.LogDebug("Runtime request failed: " + exception.Message); }
            }
        }

        private void OnDestroy()
        {
            Logger.LogWarning("BepInEx component destroyed; persistent runtime host remains active");
        }

        internal void StopBridge()
        {
            _running = false;
            try { _listener?.Stop(); } catch { }
            try { _serverThread?.Join(500); } catch { }
        }
    }

    public sealed class RuntimeBridgeDriver : MonoBehaviour
    {
        internal RuntimeBridgePlugin Owner;

        private void Update()
        {
            Owner?.Tick();
        }

        private void OnApplicationQuit()
        {
            Owner?.StopBridge();
        }
    }
}
