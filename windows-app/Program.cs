using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace NaqilDesktop
{
    internal static class Program
    {
        public const int AppVersionCode = 16;
        private const int DefaultPort = 3000;
        private static int _port = DefaultPort;
        private static string _runtimeDir;
        private static int _wmShowMe;

        private static readonly IntPtr HWND_BROADCAST = new IntPtr(0xFFFF);

        [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern int RegisterWindowMessage(string lpString);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool PostMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern bool SetDllDirectory(string lpPathName);

        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern IntPtr LoadLibrary(string lpFileName);

        [STAThread]
        private static void Main(string[] args)
        {
            string portEnv = Environment.GetEnvironmentVariable("PORT");
            if (!string.IsNullOrEmpty(portEnv))
            {
                int parsed;
                if (int.TryParse(portEnv, out parsed) && parsed > 0 && parsed < 65536)
                    _port = parsed;
            }

            bool headlessTest = args != null && args.Any(a => string.Equals(a, "--headless", StringComparison.OrdinalIgnoreCase));
            bool startMinimized = args != null && args.Any(a => string.Equals(a, "--minimized", StringComparison.OrdinalIgnoreCase));
            _wmShowMe = RegisterWindowMessage("NAQIL_DESKTOP_SHOW_WINDOW_" + _port);

            bool createdNew;
            Mutex mutex = new Mutex(true, "Local\\NaqilDesktopApp_" + _port, out createdNew);
            if (!createdNew)
            {
                if (!headlessTest && IsRunningInstanceOlder(_port))
                {
                    mutex.Dispose();
                    StopOtherNaqilInstances();
                    Thread.Sleep(600);
                    mutex = new Mutex(true, "Local\\NaqilDesktopApp_" + _port, out createdNew);
                }

                if (!createdNew)
                {
                    mutex.Dispose();
                    if (!headlessTest && _wmShowMe != 0)
                    {
                        PostMessage(HWND_BROADCAST, _wmShowMe, IntPtr.Zero, IntPtr.Zero);
                    }
                    return;
                }
            }

            using (mutex)
            {

                var server = new EmbeddedNaqilServer(_port);
                bool serverStarted = false;
                try
                {
                    server.Start();
                    serverStarted = true;
                }
                catch (Exception ex)
                {
                    if (headlessTest)
                    {
                        Console.Error.WriteLine("Server failed: " + ex.Message);
                        return;
                    }
                    // If port 3000 is already active (e.g., dev node server.js), still open the native window against localhost:3000
                }

                if (headlessTest)
                {
                    Console.WriteLine("NAQIL_EXE_READY:" + _port);
                    Thread.Sleep(Timeout.Infinite);
                    return;
                }

                ExtractWebView2Runtime();
                RunNativeDesktopWindow(serverStarted ? server : null, startMinimized);

                if (serverStarted)
                {
                    server.Stop();
                }
            }
        }

        private static bool IsRunningInstanceOlder(int port)
        {
            try
            {
                var req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + port + "/health");
                req.Timeout = 500;
                req.ReadWriteTimeout = 500;
                using (var resp = (HttpWebResponse)req.GetResponse())
                using (var reader = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                {
                    string body = reader.ReadToEnd();
                    var m = Regex.Match(body, "\"appVersionCode\"\\s*:\\s*(\\d+)");
                    if (!m.Success) return true;
                    int runningVer;
                    if (int.TryParse(m.Groups[1].Value, out runningVer))
                    {
                        return AppVersionCode > runningVer;
                    }
                }
            }
            catch
            {
                return true;
            }
            return false;
        }

        private static void StopOtherNaqilInstances()
        {
            int myPid = Process.GetCurrentProcess().Id;
            try
            {
                foreach (Process p in Process.GetProcessesByName("Naqil"))
                {
                    try
                    {
                        if (p.Id != myPid)
                        {
                            p.Kill();
                            p.WaitForExit(1500);
                        }
                    }
                    catch { }
                    finally { p.Dispose(); }
                }
            }
            catch { }
        }

        private static void ExtractWebView2Runtime()
        {
            _runtimeDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Naqil",
                "runtime"
            );
            Directory.CreateDirectory(_runtimeDir);

            string[] files =
            {
                "WebView2Loader.dll",
                "Microsoft.Web.WebView2.Core.dll",
                "Microsoft.Web.WebView2.WinForms.dll"
            };

            Assembly asm = Assembly.GetExecutingAssembly();
            foreach (string file in files)
            {
                string resName = "runtime/" + file;
                string destPath = Path.Combine(_runtimeDir, file);
                using (Stream src = asm.GetManifestResourceStream(resName))
                {
                    if (src == null) continue;
                    bool needsWrite = !File.Exists(destPath) || new FileInfo(destPath).Length != src.Length;
                    if (needsWrite)
                    {
                        try
                        {
                            using (FileStream fs = new FileStream(destPath, FileMode.Create, FileAccess.Write, FileShare.Read))
                            {
                                src.CopyTo(fs);
                            }
                        }
                        catch
                        {
                        }
                    }
                }
            }

            SetDllDirectory(_runtimeDir);
            string loaderPath = Path.Combine(_runtimeDir, "WebView2Loader.dll");
            if (File.Exists(loaderPath))
            {
                LoadLibrary(loaderPath);
            }

            AppDomain.CurrentDomain.AssemblyResolve += (sender, eventArgs) =>
            {
                string shortName = new AssemblyName(eventArgs.Name).Name + ".dll";
                string candidate = Path.Combine(_runtimeDir, shortName);
                if (File.Exists(candidate))
                {
                    return Assembly.LoadFrom(candidate);
                }
                return null;
            };
        }

        [MethodImpl(MethodImplOptions.NoInlining)]
        private static void RunNativeDesktopWindow(EmbeddedNaqilServer server, bool startMinimized)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
            Application.ThreadException += (s, e) => LogFatal(e.Exception);
            AppDomain.CurrentDomain.UnhandledException += (s, e) => LogFatal(e.ExceptionObject as Exception);
            try
            {
                Application.Run(new NaqilMainForm(_port, server, _wmShowMe, startMinimized));
            }
            catch (Exception ex)
            {
                LogFatal(ex);
            }
        }

        private static void LogFatal(Exception ex)
        {
            if (ex == null) return;
            try
            {
                string logDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Naqil");
                Directory.CreateDirectory(logDir);
                File.AppendAllText(Path.Combine(logDir, "error.log"), DateTime.Now + "\r\n" + ex + "\r\n\r\n");
            }
            catch { }
        }
    }

    internal sealed class LanInfo
    {
        public string IfaceName;
        public string Address;
    }

    internal sealed class PeerClient
    {
        public string DeviceId;
        public string Name;
        public string Room;
        public string Ip;
        public long ConnectedAt;
        public TcpClient Tcp;
        public NetworkStream Stream;
        public readonly object SendLock = new object();
        public volatile bool Closed;

        public void SendText(string text)
        {
            if (Closed) return;
            byte[] payload = Encoding.UTF8.GetBytes(text);
            SendFrame(0x81, payload);
        }

        public void SendPong(byte[] payload)
        {
            if (Closed) return;
            SendFrame(0x8A, payload ?? new byte[0]);
        }

        public void SendPing()
        {
            if (Closed) return;
            SendFrame(0x89, new byte[0]);
        }

        private void SendFrame(byte opcode, byte[] payload)
        {
            lock (SendLock)
            {
                if (Closed || Stream == null) return;
                try
                {
                    int len = payload.Length;
                    byte[] header;
                    if (len < 126)
                    {
                        header = new byte[2];
                        header[0] = opcode;
                        header[1] = (byte)len;
                    }
                    else if (len <= 65535)
                    {
                        header = new byte[4];
                        header[0] = opcode;
                        header[1] = 126;
                        header[2] = (byte)((len >> 8) & 0xFF);
                        header[3] = (byte)(len & 0xFF);
                    }
                    else
                    {
                        header = new byte[10];
                        header[0] = opcode;
                        header[1] = 127;
                        ulong ulen = (ulong)len;
                        for (int i = 0; i < 8; i++)
                            header[2 + i] = (byte)((ulen >> (56 - i * 8)) & 0xFF);
                    }

                    Stream.Write(header, 0, header.Length);
                    if (len > 0) Stream.Write(payload, 0, len);
                    Stream.Flush();
                }
                catch
                {
                    Close();
                }
            }
        }

        public void Close()
        {
            Closed = true;
            try { if (Stream != null) Stream.Close(); } catch { }
            try { if (Tcp != null) Tcp.Close(); } catch { }
        }
    }

    internal sealed class EmbeddedNaqilServer
    {
        private static readonly HashSet<string> RelayTypes = new HashSet<string>
        {
            "connect-request",
            "connect-response",
            "webrtc-offer",
            "webrtc-answer",
            "ice-candidate",
            "peer-hangup"
        };

        private readonly int _port;
        private readonly Assembly _asm = Assembly.GetExecutingAssembly();
        private readonly ConcurrentDictionary<string, PeerClient> _peers = new ConcurrentDictionary<string, PeerClient>();
        private readonly object _roomsLock = new object();
        private readonly Dictionary<string, HashSet<string>> _rooms = new Dictionary<string, HashSet<string>>();
        private TcpListener _listener;
        private UdpClient _udpDiscovery;
        private volatile bool _running;

        public EmbeddedNaqilServer(int port)
        {
            _port = port;
        }

        public void Start()
        {
            _listener = new TcpListener(IPAddress.Any, _port);
            _listener.Start();
            _running = true;

            Task.Run(() => AcceptLoop());
            Task.Run(() => HeartbeatLoop());
            Task.Run(() => UdpDiscoveryLoop());
        }

        public void Stop()
        {
            _running = false;
            try { if (_listener != null) _listener.Stop(); } catch { }
            try { if (_udpDiscovery != null) _udpDiscovery.Close(); } catch { }
            foreach (var kv in _peers)
                kv.Value.Close();
            _peers.Clear();
        }

        private void UdpDiscoveryLoop()
        {
            int udpPort = _port + 1;
            try
            {
                _udpDiscovery = new UdpClient();
                _udpDiscovery.Client.SetSocketOption(SocketOptionLevel.Socket, SocketOptionName.ReuseAddress, true);
                _udpDiscovery.Client.Bind(new IPEndPoint(IPAddress.Any, udpPort));

                while (_running)
                {
                    IPEndPoint remote = new IPEndPoint(IPAddress.Any, 0);
                    byte[] data = _udpDiscovery.Receive(ref remote);
                    if (data == null || data.Length == 0) continue;
                    string text = Encoding.UTF8.GetString(data).Trim();
                    if (!text.StartsWith("NAQIL_DISCOVER", StringComparison.Ordinal)) continue;

                    string ip = PickBestLanIpForRemote(remote.Address);
                    if (string.IsNullOrEmpty(ip)) continue;

                    string replyJson = "{\"app\":\"Naqil\",\"hostType\":\"pc\",\"port\":" + _port +
                                       ",\"ip\":\"" + ip + "\",\"url\":\"http://" + ip + ":" + _port +
                                       "\",\"appVersionCode\":" + Program.AppVersionCode + "}";
                    byte[] replyBytes = Encoding.UTF8.GetBytes(replyJson);
                    _udpDiscovery.Send(replyBytes, replyBytes.Length, remote);
                }
            }
            catch
            {
                // Ignore UDP socket shutdown errors
            }
        }

        private string PickBestLanIpForRemote(IPAddress remote)
        {
            var lans = GetLanAddresses();
            if (lans.Count == 0) return "";
            if (remote != null)
            {
                string rem = remote.ToString();
                int dot = rem.LastIndexOf('.');
                if (dot > 0)
                {
                    string prefix = rem.Substring(0, dot + 1);
                    foreach (var l in lans)
                    {
                        if (l.Address.StartsWith(prefix, StringComparison.Ordinal))
                            return l.Address;
                    }
                }
            }
            return lans[0].Address;
        }

        private async Task AcceptLoop()
        {
            while (_running)
            {
                try
                {
                    TcpClient client = await _listener.AcceptTcpClientAsync();
                    var _ = Task.Run(() => HandleConnection(client));
                }
                catch
                {
                    if (!_running) break;
                }
            }
        }

        private async Task HeartbeatLoop()
        {
            while (_running)
            {
                await Task.Delay(30000);
                if (!_running) break;
                foreach (var kv in _peers.Values)
                {
                    if (!kv.Closed) kv.SendPing();
                }
            }
        }

        private void HandleConnection(TcpClient tcp)
        {
            NetworkStream stream = null;
            PeerClient registeredPeer = null;
            try
            {
                tcp.NoDelay = true;
                stream = tcp.GetStream();

                string requestHeader = ReadHttpHeader(stream);
                if (string.IsNullOrEmpty(requestHeader))
                {
                    tcp.Close();
                    return;
                }

                string[] lines = requestHeader.Split(new[] { "\r\n" }, StringSplitOptions.None);
                string[] requestLine = lines[0].Split(' ');
                if (requestLine.Length < 2)
                {
                    tcp.Close();
                    return;
                }

                string rawTarget = requestLine[1];
                var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                for (int i = 1; i < lines.Length; i++)
                {
                    int colon = lines[i].IndexOf(':');
                    if (colon > 0)
                    {
                        string k = lines[i].Substring(0, colon).Trim();
                        string v = lines[i].Substring(colon + 1).Trim();
                        headers[k] = v;
                    }
                }

                string upgrade;
                if (headers.TryGetValue("Upgrade", out upgrade) &&
                    string.Equals(upgrade, "websocket", StringComparison.OrdinalIgnoreCase) &&
                    headers.ContainsKey("Sec-WebSocket-Key"))
                {
                    string wsKey = headers["Sec-WebSocket-Key"];
                    string acceptKey = ComputeWebSocketAccept(wsKey);
                    string handshake = "HTTP/1.1 101 Switching Protocols\r\n"
                                     + "Upgrade: websocket\r\n"
                                     + "Connection: Upgrade\r\n"
                                     + "Sec-WebSocket-Accept: " + acceptKey + "\r\n\r\n";
                    byte[] hsBytes = Encoding.ASCII.GetBytes(handshake);
                    stream.Write(hsBytes, 0, hsBytes.Length);
                    stream.Flush();

                    string ip = ExtractClientIp(headers, tcp);
                    string room = ResolveRoom(ip);

                    registeredPeer = new PeerClient
                    {
                        Tcp = tcp,
                        Stream = stream,
                        Ip = ip,
                        Room = room,
                        ConnectedAt = NowMs()
                    };

                    RunWebSocketLoop(registeredPeer);
                    return;
                }

                // Regular HTTP GET request
                HandleHttpRequest(stream, rawTarget);
                tcp.Close();
            }
            catch
            {
                try { tcp.Close(); } catch { }
            }
            finally
            {
                if (registeredPeer != null)
                {
                    RemovePeer(registeredPeer);
                    registeredPeer.Close();
                }
            }
        }

        private void HandleHttpRequest(NetworkStream stream, string rawTarget)
        {
            string reqPath = rawTarget;
            string query = "";
            int qIdx = rawTarget.IndexOf('?');
            if (qIdx >= 0)
            {
                reqPath = rawTarget.Substring(0, qIdx);
                query = rawTarget.Substring(qIdx + 1);
            }

            if (reqPath == "/health")
            {
                string json = "{\"ok\":true,\"service\":\"Naqil\",\"hostType\":\"pc\",\"appVersionCode\":" + Program.AppVersionCode + ",\"timestamp\":" + NowMs() + "}";
                SendHttpResponse(stream, 200, "OK", "application/json; charset=utf-8", Encoding.UTF8.GetBytes(json));
                return;
            }

            if (reqPath == "/api/device-info")
            {
                var serializer = new JavaScriptSerializer();
                var info = new Dictionary<string, object>
                {
                    { "hostname", Environment.MachineName ?? "" },
                    { "platform", "win32" }
                };
                SendHttpResponse(stream, 200, "OK", "application/json; charset=utf-8", Encoding.UTF8.GetBytes(serializer.Serialize(info)));
                return;
            }

            if (reqPath == "/api/network-info")
            {
                var serializer = new JavaScriptSerializer();
                var lanList = GetLanAddresses().Select(x => new Dictionary<string, object>
                {
                    { "ifaceName", x.IfaceName },
                    { "address", x.Address },
                    { "url", "http://" + x.Address + ":" + _port }
                }).ToList();

                var obj = new Dictionary<string, object>
                {
                    { "port", _port },
                    { "localhostUrl", "http://localhost:" + _port },
                    { "lanUrls", lanList }
                };
                SendHttpResponse(stream, 200, "OK", "application/json; charset=utf-8", Encoding.UTF8.GetBytes(serializer.Serialize(obj)));
                return;
            }

            if (reqPath == "/api/qr")
            {
                string targetUrl = GetQueryParam(query, "url");
                if (string.IsNullOrEmpty(targetUrl) || !Regex.IsMatch(targetUrl, @"^https?://\S{3,240}$", RegexOptions.IgnoreCase))
                {
                    SendHttpResponse(stream, 400, "Bad Request", "text/plain; charset=utf-8", Encoding.UTF8.GetBytes("Invalid URL"));
                    return;
                }
                string svg = QrEncoder.ToSvg(targetUrl, 240, 2);
                SendHttpResponse(stream, 200, "OK", "image/svg+xml", Encoding.UTF8.GetBytes(svg));
                return;
            }

            if (reqPath == "/download/Naqil.apk")
            {
                byte[] apkBytes = ReadEmbeddedResource("dist/Naqil.apk");
                if (apkBytes == null)
                {
                    SendHttpResponse(stream, 404, "Not Found", "text/plain; charset=utf-8", Encoding.UTF8.GetBytes("APK not embedded"));
                    return;
                }
                SendHttpResponse(stream, 200, "OK", "application/vnd.android.package-archive", apkBytes,
                    "Content-Disposition: attachment; filename=\"Naqil.apk\"\r\n");
                return;
            }

            string clean = (string.IsNullOrEmpty(reqPath) || reqPath == "/") ? "index.html" : reqPath.TrimStart('/');
            if (clean.Contains(".."))
            {
                SendHttpResponse(stream, 403, "Forbidden", "text/plain", Encoding.ASCII.GetBytes("Forbidden"));
                return;
            }

            byte[] content = ReadEmbeddedResource("www/" + clean);
            if (content == null)
            {
                SendHttpResponse(stream, 404, "Not Found", "text/plain", Encoding.ASCII.GetBytes("Not Found"));
                return;
            }

            SendHttpResponse(stream, 200, "OK", GuessMime(clean), content);
        }

        private void RunWebSocketLoop(PeerClient client)
        {
            var serializer = new JavaScriptSerializer { MaxJsonLength = 8 * 1024 * 1024 };

            while (_running && !client.Closed)
            {
                byte[] header = ReadExact(client.Stream, 2);
                if (header == null) break;

                int opcode = header[0] & 0x0F;
                bool masked = (header[1] & 0x80) != 0;
                long payloadLen = header[1] & 0x7F;

                if (payloadLen == 126)
                {
                    byte[] ext = ReadExact(client.Stream, 2);
                    if (ext == null) break;
                    payloadLen = (ext[0] << 8) | ext[1];
                }
                else if (payloadLen == 127)
                {
                    byte[] ext = ReadExact(client.Stream, 8);
                    if (ext == null) break;
                    payloadLen = 0;
                    for (int i = 0; i < 8; i++)
                        payloadLen = (payloadLen << 8) | ext[i];
                }

                if (payloadLen < 0 || payloadLen > 1024 * 1024) break;

                byte[] maskKey = masked ? ReadExact(client.Stream, 4) : null;
                if (masked && maskKey == null) break;

                byte[] payload = payloadLen > 0 ? ReadExact(client.Stream, (int)payloadLen) : new byte[0];
                if (payload == null) break;

                if (masked)
                {
                    for (int i = 0; i < payload.Length; i++)
                        payload[i] = (byte)(payload[i] ^ maskKey[i & 3]);
                }

                if (opcode == 8) break; // Close
                if (opcode == 9) { client.SendPong(payload); continue; } // Ping
                if (opcode == 10) continue; // Pong
                if (opcode != 1) continue; // Text only

                string jsonText = Encoding.UTF8.GetString(payload);
                Dictionary<string, object> msg;
                try
                {
                    msg = serializer.Deserialize<Dictionary<string, object>>(jsonText);
                }
                catch
                {
                    continue;
                }
                if (msg == null || !msg.ContainsKey("type")) continue;
                string type = Convert.ToString(msg["type"]);

                HandleSignalMessage(client, type, msg, serializer);
            }
        }

        private void HandleSignalMessage(PeerClient client, string type, Dictionary<string, object> msg, JavaScriptSerializer serializer)
        {
            if (type == "register")
            {
                string deviceId = SafeTrim(msg.ContainsKey("deviceId") ? Convert.ToString(msg["deviceId"]) : "", 32);
                string name = SafeTrim(msg.ContainsKey("name") ? Convert.ToString(msg["name"]) : "", 48);
                if (string.IsNullOrEmpty(name)) name = "جهاز غير معروف";
                if (string.IsNullOrEmpty(deviceId)) return;

                PeerClient existing;
                if (_peers.TryGetValue(deviceId, out existing) && existing != client)
                {
                    existing.DeviceId = null;
                    existing.Close();
                    lock (_roomsLock)
                    {
                        HashSet<string> oldSet;
                        if (_rooms.TryGetValue(existing.Room, out oldSet))
                            oldSet.Remove(deviceId);
                    }
                }

                client.DeviceId = deviceId;
                client.Name = name;
                _peers[deviceId] = client;

                lock (_roomsLock)
                {
                    HashSet<string> set;
                    if (!_rooms.TryGetValue(client.Room, out set))
                    {
                        set = new HashSet<string>();
                        _rooms[client.Room] = set;
                    }
                    set.Add(deviceId);
                }

                client.SendText(serializer.Serialize(new Dictionary<string, object>
                {
                    { "type", "registered" },
                    { "deviceId", deviceId },
                    { "room", client.Room },
                    { "isLocal", client.Room == "local-lan" }
                }));

                BroadcastRoomPeers(client.Room, serializer);
                return;
            }

            if (string.IsNullOrEmpty(client.DeviceId)) return;

            if (type == "update-name")
            {
                string nextName = SafeTrim(msg.ContainsKey("name") ? Convert.ToString(msg["name"]) : "", 48);
                if (string.IsNullOrEmpty(nextName)) return;
                client.Name = nextName;
                BroadcastRoomPeers(client.Room, serializer);
                return;
            }

            if (type == "lookup-peer")
            {
                string targetId = SafeTrim(msg.ContainsKey("targetId") ? Convert.ToString(msg["targetId"]) : "", 32).ToUpperInvariant();
                PeerClient target;
                if (_peers.TryGetValue(targetId, out target) && !target.Closed && target.DeviceId != client.DeviceId)
                {
                    client.SendText(serializer.Serialize(new Dictionary<string, object>
                    {
                        { "type", "peer-found" },
                        { "peer", new Dictionary<string, object>
                            {
                                { "deviceId", target.DeviceId },
                                { "name", target.Name },
                                { "room", target.Room }
                            }
                        }
                    }));
                }
                else
                {
                    client.SendText(serializer.Serialize(new Dictionary<string, object>
                    {
                        { "type", "peer-offline" },
                        { "targetId", targetId }
                    }));
                }
                return;
            }

            if (RelayTypes.Contains(type))
            {
                string targetId = SafeTrim(msg.ContainsKey("targetId") ? Convert.ToString(msg["targetId"]) : "", 32);
                if (string.IsNullOrEmpty(targetId) || targetId == client.DeviceId) return;

                PeerClient target;
                if (!_peers.TryGetValue(targetId, out target) || target.Closed)
                {
                    client.SendText(serializer.Serialize(new Dictionary<string, object>
                    {
                        { "type", "peer-offline" },
                        { "targetId", targetId }
                    }));
                    return;
                }

                var forwarded = new Dictionary<string, object>(msg);
                forwarded.Remove("targetId");
                forwarded["fromId"] = client.DeviceId;
                forwarded["fromName"] = client.Name;
                target.SendText(serializer.Serialize(forwarded));
            }
        }

        private void BroadcastRoomPeers(string room, JavaScriptSerializer serializer)
        {
            List<string> memberIds;
            lock (_roomsLock)
            {
                HashSet<string> set;
                if (!_rooms.TryGetValue(room, out set)) return;
                memberIds = set.ToList();
            }

            var activePeers = new List<PeerClient>();
            foreach (string id in memberIds)
            {
                PeerClient p;
                if (_peers.TryGetValue(id, out p) && !p.Closed)
                    activePeers.Add(p);
            }

            foreach (PeerClient recipient in activePeers)
            {
                var others = activePeers
                    .Where(p => p.DeviceId != recipient.DeviceId)
                    .Select(p => new Dictionary<string, object>
                    {
                        { "deviceId", p.DeviceId },
                        { "name", p.Name },
                        { "room", p.Room },
                        { "connectedAt", p.ConnectedAt }
                    }).ToList();

                recipient.SendText(serializer.Serialize(new Dictionary<string, object>
                {
                    { "type", "peers-list" },
                    { "room", room },
                    { "peers", others }
                }));
            }
        }

        private void RemovePeer(PeerClient client)
        {
            string id = client.DeviceId;
            if (string.IsNullOrEmpty(id)) return;

            PeerClient current;
            if (!_peers.TryGetValue(id, out current) || current != client) return;

            PeerClient removed;
            _peers.TryRemove(id, out removed);

            bool hasOthers = false;
            lock (_roomsLock)
            {
                HashSet<string> set;
                if (_rooms.TryGetValue(client.Room, out set))
                {
                    set.Remove(id);
                    if (set.Count == 0) _rooms.Remove(client.Room);
                    else hasOthers = true;
                }
            }

            if (hasOthers)
            {
                BroadcastRoomPeers(client.Room, new JavaScriptSerializer());
            }
        }

        private byte[] ReadEmbeddedResource(string resourceName)
        {
            using (Stream s = _asm.GetManifestResourceStream(resourceName))
            {
                if (s == null) return null;
                using (var ms = new MemoryStream())
                {
                    s.CopyTo(ms);
                    return ms.ToArray();
                }
            }
        }

        private static string ReadHttpHeader(NetworkStream stream)
        {
            var ms = new MemoryStream();
            byte[] buf = new byte[1];
            int matched = 0;
            while (ms.Length < 16384)
            {
                int n = stream.Read(buf, 0, 1);
                if (n <= 0) return null;
                ms.WriteByte(buf[0]);
                byte b = buf[0];
                if ((matched == 0 && b == '\r') || (matched == 1 && b == '\n') ||
                    (matched == 2 && b == '\r') || (matched == 3 && b == '\n'))
                {
                    matched++;
                    if (matched == 4) break;
                }
                else
                {
                    matched = (b == '\r') ? 1 : 0;
                }
            }
            return Encoding.ASCII.GetString(ms.ToArray());
        }

        private static byte[] ReadExact(NetworkStream stream, int count)
        {
            byte[] buf = new byte[count];
            int offset = 0;
            while (offset < count)
            {
                int n = stream.Read(buf, offset, count - offset);
                if (n <= 0) return null;
                offset += n;
            }
            return buf;
        }

        private static void SendHttpResponse(NetworkStream stream, int status, string reason, string contentType, byte[] body, string extraHeaders = "")
        {
            string head = "HTTP/1.1 " + status + " " + reason + "\r\n"
                        + "Content-Type: " + contentType + "\r\n"
                        + "Content-Length: " + body.Length + "\r\n"
                        + "Cache-Control: no-store, no-cache, must-revalidate\r\n"
                        + "Pragma: no-cache\r\n"
                        + extraHeaders
                        + "Connection: close\r\n\r\n";
            byte[] headBytes = Encoding.ASCII.GetBytes(head);
            stream.Write(headBytes, 0, headBytes.Length);
            if (body.Length > 0) stream.Write(body, 0, body.Length);
            stream.Flush();
        }

        private static string ComputeWebSocketAccept(string key)
        {
            string combined = key.Trim() + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
            using (var sha1 = SHA1.Create())
            {
                byte[] hash = sha1.ComputeHash(Encoding.ASCII.GetBytes(combined));
                return Convert.ToBase64String(hash);
            }
        }

        private static string ExtractClientIp(Dictionary<string, string> headers, TcpClient tcp)
        {
            string fwd;
            string raw = "";
            if (headers.TryGetValue("X-Forwarded-For", out fwd) && !string.IsNullOrWhiteSpace(fwd))
            {
                raw = fwd.Split(',')[0].Trim();
            }
            else if (tcp.Client.RemoteEndPoint is IPEndPoint)
            {
                IPEndPoint ep = (IPEndPoint)tcp.Client.RemoteEndPoint;
                raw = ep.Address.ToString();
            }
            return Regex.Replace(raw ?? "", @"^::ffff:", "", RegexOptions.IgnoreCase).Trim();
        }

        private static bool IsLocalIp(string ip)
        {
            if (string.IsNullOrEmpty(ip)) return true;
            if (ip == "127.0.0.1" || ip == "::1" || ip == "localhost") return true;
            if (Regex.IsMatch(ip, @"^192\.168\.\d{1,3}\.\d{1,3}$")) return true;
            if (Regex.IsMatch(ip, @"^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$")) return true;
            if (Regex.IsMatch(ip, @"^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$")) return true;
            return false;
        }

        private static string ResolveRoom(string ip)
        {
            return IsLocalIp(ip) ? "local-lan" : ("public:" + ip);
        }

        private static string GetQueryParam(string query, string key)
        {
            if (string.IsNullOrEmpty(query)) return "";
            foreach (string part in query.Split('&'))
            {
                int eq = part.IndexOf('=');
                if (eq > 0 && string.Equals(part.Substring(0, eq), key, StringComparison.OrdinalIgnoreCase))
                    return Uri.UnescapeDataString(part.Substring(eq + 1).Replace('+', ' '));
            }
            return "";
        }

        private static string GuessMime(string path)
        {
            string lower = path.ToLowerInvariant();
            if (lower.EndsWith(".html")) return "text/html; charset=utf-8";
            if (lower.EndsWith(".css")) return "text/css; charset=utf-8";
            if (lower.EndsWith(".js")) return "application/javascript; charset=utf-8";
            if (lower.EndsWith(".json")) return "application/json; charset=utf-8";
            if (lower.EndsWith(".png")) return "image/png";
            if (lower.EndsWith(".svg")) return "image/svg+xml";
            if (lower.EndsWith(".ico")) return "image/x-icon";
            return "application/octet-stream";
        }

        private static string SafeTrim(string val, int maxLen)
        {
            if (string.IsNullOrEmpty(val)) return "";
            string t = val.Trim();
            return t.Length > maxLen ? t.Substring(0, maxLen) : t;
        }

        private static long NowMs()
        {
            return (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
        }

        public static List<LanInfo> GetLanAddresses()
        {
            var list = new List<LanInfo>();
            try
            {
                foreach (NetworkInterface ni in NetworkInterface.GetAllNetworkInterfaces())
                {
                    if (ni.OperationalStatus != OperationalStatus.Up) continue;
                    if (ni.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;
                    foreach (UnicastIPAddressInformation ua in ni.GetIPProperties().UnicastAddresses)
                    {
                        if (ua.Address.AddressFamily == AddressFamily.InterNetwork && !IPAddress.IsLoopback(ua.Address))
                        {
                            list.Add(new LanInfo { IfaceName = ni.Name, Address = ua.Address.ToString() });
                        }
                    }
                }
            }
            catch { }
            return list;
        }
    }
}
