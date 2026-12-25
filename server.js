const dgram = require('dgram');
const http = require('http');
const os = require('os');
const path = require('path');
const express = require('express');
const QRCode = require('qrcode');
const { WebSocketServer, WebSocket } = require('ws');

const PORT = Number(process.env.PORT) || 3000;
const DISCOVERY_UDP_PORT = PORT + 1;
const app = express();

app.set('trust proxy', true);
app.use(express.static(path.join(__dirname, 'public')));

app.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'Naqil', hostType: 'pc', appVersionCode: 16, timestamp: Date.now() });
});

app.get('/api/device-info', (_req, res) => {
  res.json({
    hostname: os.hostname() || '',
    platform: os.platform(),
  });
});

app.get('/download/Naqil.apk', (_req, res) => {
  const apkPath = path.join(__dirname, 'dist', 'Naqil.apk');
  res.download(apkPath, 'Naqil.apk', (err) => {
    if (err && !res.headersSent) {
      res.status(404).send('APK not found. Run npm run build:apk first.');
    }
  });
});

app.get('/api/network-info', (_req, res) => {
  const lanAddresses = getLocalLanAddresses().map((item) => ({
    ifaceName: item.ifaceName,
    address: item.address,
    url: `http://${item.address}:${PORT}`,
  }));
  res.json({
    port: PORT,
    localhostUrl: `http://localhost:${PORT}`,
    lanUrls: lanAddresses,
  });
});

app.get('/api/qr', async (req, res) => {
  const target = String(req.query.url || '').trim();
  if (!/^https?:\/\/[^\s]{3,240}$/i.test(target)) {
    return res.status(400).send('Invalid URL');
  }
  try {
    const svg = await QRCode.toString(target, {
      type: 'svg',
      margin: 2,
      width: 240,
      color: {
        dark: '#0A0A0A',
        light: '#FFFFFF',
      },
    });
    res.setHeader('Content-Type', 'image/svg+xml');
    res.setHeader('Cache-Control', 'no-store');
    res.send(svg);
  } catch {
    res.status(500).send('Failed to generate QR');
  }
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

/** @type {Map<string, { ws: WebSocket, deviceId: string, name: string, room: string, ip: string, connectedAt: number }>} */
const peers = new Map();

/** @type {Map<string, Set<string>>} */
const rooms = new Map();

function extractClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  let rawIp = '';
  if (typeof forwarded === 'string' && forwarded.trim().length > 0) {
    rawIp = forwarded.split(',')[0].trim();
  } else if (Array.isArray(forwarded) && forwarded.length > 0) {
    rawIp = String(forwarded[0]).split(',')[0].trim();
  } else {
    rawIp = req.socket?.remoteAddress || '';
  }

  return rawIp.replace(/^::ffff:/i, '').trim();
}

function isLocalIp(ip) {
  if (!ip) return true;
  if (ip === '127.0.0.1' || ip === '::1' || ip === 'localhost') return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(ip)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(ip)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(ip)) return true;
  return false;
}

function resolveRoom(ip) {
  if (isLocalIp(ip)) return 'local-lan';
  return `public:${ip}`;
}

function safeSend(ws, payload) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function broadcastRoomPeers(room) {
  const memberIds = rooms.get(room);
  if (!memberIds) return;

  const roomList = [];
  for (const id of memberIds) {
    const peer = peers.get(id);
    if (peer && peer.ws.readyState === WebSocket.OPEN) {
      roomList.push({
        deviceId: peer.deviceId,
        name: peer.name,
        room: peer.room,
        connectedAt: peer.connectedAt,
      });
    }
  }

  for (const id of memberIds) {
    const peer = peers.get(id);
    if (!peer) continue;
    safeSend(peer.ws, {
      type: 'peers-list',
      room,
      peers: roomList.filter((p) => p.deviceId !== id),
    });
  }
}

function removePeer(ws) {
  const deviceId = ws.deviceId;
  if (!deviceId) return;

  const current = peers.get(deviceId);
  // Only remove if this socket is still the active socket for deviceId
  if (!current || current.ws !== ws) return;

  peers.delete(deviceId);
  const memberIds = rooms.get(current.room);
  if (memberIds) {
    memberIds.delete(deviceId);
    if (memberIds.size === 0) {
      rooms.delete(current.room);
    } else {
      broadcastRoomPeers(current.room);
    }
  }
}

const RELAY_TYPES = new Set([
  'connect-request',
  'connect-response',
  'webrtc-offer',
  'webrtc-answer',
  'ice-candidate',
  'peer-hangup',
]);

wss.on('connection', (ws, req) => {
  const clientIp = extractClientIp(req);
  const room = resolveRoom(clientIp);
  ws.isAlive = true;

  ws.on('pong', () => {
    ws.isAlive = true;
  });

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (!msg || typeof msg.type !== 'string') return;

    if (msg.type === 'register') {
      const deviceId = String(msg.deviceId || '').trim().slice(0, 32);
      const name = String(msg.name || 'جهاز غير معروف').trim().slice(0, 48) || 'جهاز غير معروف';
      if (!deviceId) return;

      const existing = peers.get(deviceId);
      if (existing && existing.ws !== ws) {
        try {
          existing.ws.deviceId = null;
          existing.ws.close(4001, 'Replaced by new session');
        } catch {
          // Ignore close errors
        }
        const oldRoom = rooms.get(existing.room);
        if (oldRoom) oldRoom.delete(deviceId);
      }

      ws.deviceId = deviceId;
      peers.set(deviceId, {
        ws,
        deviceId,
        name,
        room,
        ip: clientIp,
        connectedAt: Date.now(),
      });

      if (!rooms.has(room)) {
        rooms.set(room, new Set());
      }
      rooms.get(room).add(deviceId);

      safeSend(ws, {
        type: 'registered',
        deviceId,
        room,
        isLocal: room === 'local-lan',
      });

      broadcastRoomPeers(room);
      return;
    }

    const sender = ws.deviceId ? peers.get(ws.deviceId) : null;
    if (!sender) return;

    if (msg.type === 'update-name') {
      const nextName = String(msg.name || '').trim().slice(0, 48);
      if (!nextName) return;
      sender.name = nextName;
      broadcastRoomPeers(sender.room);
      return;
    }

    if (msg.type === 'lookup-peer') {
      const targetId = String(msg.targetId || '').trim().toUpperCase();
      const target = peers.get(targetId);
      if (target && target.ws.readyState === WebSocket.OPEN && target.deviceId !== sender.deviceId) {
        safeSend(ws, {
          type: 'peer-found',
          peer: {
            deviceId: target.deviceId,
            name: target.name,
            room: target.room,
          },
        });
      } else {
        safeSend(ws, {
          type: 'peer-offline',
          targetId,
        });
      }
      return;
    }

    if (RELAY_TYPES.has(msg.type)) {
      const targetId = String(msg.targetId || '').trim();
      if (!targetId || targetId === sender.deviceId) return;

      const target = peers.get(targetId);
      if (!target || target.ws.readyState !== WebSocket.OPEN) {
        safeSend(ws, {
          type: 'peer-offline',
          targetId,
        });
        return;
      }

      const forwarded = {
        ...msg,
        fromId: sender.deviceId,
        fromName: sender.name,
      };
      delete forwarded.targetId;

      safeSend(target.ws, forwarded);
    }
  });

  ws.on('close', () => {
    removePeer(ws);
  });

  ws.on('error', () => {
    removePeer(ws);
  });
});

// Keepalive sweep for stale mobile/Wi-Fi connections
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) {
      removePeer(ws);
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
}, 30000);

wss.on('close', () => {
  clearInterval(heartbeat);
});

function getLocalLanAddresses() {
  const interfaces = os.networkInterfaces();
  const addresses = [];
  for (const [ifaceName, entries] of Object.entries(interfaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family === 'IPv4' && !entry.internal) {
        addresses.push({ ifaceName, address: entry.address });
      }
    }
  }
  return addresses;
}

function startUdpDiscoveryResponder() {
  try {
    const udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    udp.on('error', () => {
      try { udp.close(); } catch {}
    });
    udp.on('message', (msg, rinfo) => {
      const text = msg.toString('utf8').trim();
      if (!text.startsWith('NAQIL_DISCOVER')) return;
      const lans = getLocalLanAddresses();
      if (lans.length === 0) return;

      const remoteDot = String(rinfo.address || '').lastIndexOf('.');
      const remotePrefix = remoteDot > 0 ? rinfo.address.slice(0, remoteDot + 1) : '';
      const matched = (remotePrefix && lans.find((l) => l.address.startsWith(remotePrefix))) || lans[0];

      const reply = JSON.stringify({
        app: 'Naqil',
        hostType: 'pc',
        port: PORT,
        ip: matched.address,
        url: `http://${matched.address}:${PORT}`,
        appVersionCode: 16,
      });
      udp.send(Buffer.from(reply, 'utf8'), rinfo.port, rinfo.address);
    });
    udp.bind(DISCOVERY_UDP_PORT);
  } catch {
    // Ignore UDP bind errors
  }
}

server.listen(PORT, '0.0.0.0', () => {
  startUdpDiscoveryResponder();
  const lanAddresses = getLocalLanAddresses();
  console.log('\n==================================================');
  console.log('  Naqil (ناقل) Signaling Server Running');
  console.log('==================================================');
  console.log(`  Local PC URL : http://localhost:${PORT}`);
  if (lanAddresses.length > 0) {
    for (const item of lanAddresses) {
      console.log(`  LAN Wi-Fi URL: http://${item.address}:${PORT}  (${item.ifaceName})`);
    }
  } else {
    console.log('  LAN Wi-Fi URL: No external IPv4 interface detected');
  }
  console.log('==================================================\n');
});
