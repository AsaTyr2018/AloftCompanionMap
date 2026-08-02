using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using BepInEx;
using Fusion;
using Lanes;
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
        public const string PluginVersion = "0.1.0";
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
            if (!_running || Time.unscaledTime < _nextPlayerRefresh) return;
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
                            string line;
                            do { line = reader.ReadLine(); } while (!string.IsNullOrEmpty(line));
                            var isLive = requestLine.StartsWith("GET /live ", StringComparison.Ordinal) ||
                                requestLine.StartsWith("GET /live?", StringComparison.Ordinal);
                            var isWorld = requestLine.StartsWith("GET /world ", StringComparison.Ordinal);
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
                            var body = isLive ? _snapshot : isWorld ? _worldSnapshot :
                                "{\"ok\":true,\"bridgeVersion\":\"" + PluginVersion + "\"}";
                            var status = isLive || isWorld || requestLine.StartsWith("GET /health ", StringComparison.Ordinal)
                                ? "200 OK" : "404 Not Found";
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
