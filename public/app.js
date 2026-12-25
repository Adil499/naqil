(function () {
  'use strict';

  const APP_VERSION = '1.5.0';
  const APP_VERSION_CODE = 16;
  const UPDATE_MANIFEST_URLS = [
    'https://adil499.github.io/naqil/version.json',
    'https://raw.githubusercontent.com/Adil499/naqil/main/docs/version.json',
  ];

  const ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }];
  const CHUNK_SIZE = 16384; // 16KB
  const BUFFER_LOW_THRESHOLD = 65536; // 64KB
  const BUFFER_HIGH_WATER = 262144; // 256KB

  const STORAGE_KEYS = {
    DEVICE_ID: 'localdrop_device_id',
    DEVICE_NAME: 'localdrop_device_name',
    DEVICE_NAME_CUSTOM: 'localdrop_device_name_custom',
    SERVER_URL: 'localdrop_server_url',
  };

  const GENERIC_DEFAULT_NAMES = new Set([
    'هاتف أندرويد',
    'حاسوب ويندوز',
    'جهاز iOS',
    'جهاز ماك',
    'جهاز لينكس',
    'جهازي',
  ]);

  const isAndroidApk = Boolean(window.AndroidBridge);
  const canHostLocally = Boolean(isAndroidApk && typeof window.AndroidBridge.startLocalHost === 'function');

  const state = {
    myId: '',
    myName: '',
    serverUrl: '',
    ws: null,
    wsConnected: false,
    isPhoneHosting: false,
    phoneHostLanUrl: '',
    wsConsecutiveFailures: 0,
    lanScanInFlight: false,
    autoHostOnScanMiss: false,
    hostElectionTimer: null,
    room: 'local-lan',
    isLocalRoom: true,
    onlinePeers: new Map(), // peerId -> { deviceId, name, room }
    savedContacts: [], // from IndexedDB
    activeTab: 'chats', // 'chats' | 'nearby'
    searchQuery: '',
    pendingShare: null, // { text, files: [{id, name, mimeType, size}] }
    shareTargetPeerId: null,
    availableUpdate: null,
    activePeerId: null,
    sessions: new Map(), // peerId -> PeerSession
    pendingRequestsQueue: [],
    currentModalRequest: null,
    deferredInstallPrompt: null,
    activeBlobUrls: new Set(),
    mediaRecorder: null,
    recordChunks: [],
    recordStream: null,
    recordStartTime: 0,
    recordTimerInterval: null,
    recordCancelled: false,
  };

  // DOM References
  const el = {
    app: document.getElementById('app'),
    wsDot: document.getElementById('wsDot'),
    roomStatusText: document.getElementById('roomStatusText'),
    openManualConnectBtn: document.getElementById('openManualConnectBtn'),
    openProfileBtn: document.getElementById('openProfileBtn'),
    topBarAvatar: document.getElementById('topBarAvatar'),
    updateBanner: document.getElementById('updateBanner'),
    updateBannerTitle: document.getElementById('updateBannerTitle'),
    updateBannerSub: document.getElementById('updateBannerSub'),
    openUpdateModalFromBannerBtn: document.getElementById('openUpdateModalFromBannerBtn'),
    settingsUpdateDot: document.getElementById('settingsUpdateDot'),
    currentVersionPill: document.getElementById('currentVersionPill'),
    checkUpdatesBtn: document.getElementById('checkUpdatesBtn'),
    checkUpdatesLabel: document.getElementById('checkUpdatesLabel'),
    updateStatusHint: document.getElementById('updateStatusHint'),
    updateModal: document.getElementById('updateModal'),
    closeUpdateModalBtn: document.getElementById('closeUpdateModalBtn'),
    updateOldVer: document.getElementById('updateOldVer'),
    updateNewVer: document.getElementById('updateNewVer'),
    updateNotesText: document.getElementById('updateNotesText'),
    downloadUpdateNowBtn: document.getElementById('downloadUpdateNowBtn'),
    dismissUpdateBtn: document.getElementById('dismissUpdateBtn'),
    shareBannerSidebar: document.getElementById('shareBannerSidebar'),
    shareBannerTitle: document.getElementById('shareBannerTitle'),
    shareBannerSub: document.getElementById('shareBannerSub'),
    cancelShareSidebarBtn: document.getElementById('cancelShareSidebarBtn'),
    shareBannerChat: document.getElementById('shareBannerChat'),
    shareChatTitle: document.getElementById('shareChatTitle'),
    shareChatSub: document.getElementById('shareChatSub'),
    sendShareNowBtn: document.getElementById('sendShareNowBtn'),
    cancelShareChatBtn: document.getElementById('cancelShareChatBtn'),
    searchInput: document.getElementById('searchInput'),
    chatsTabPanel: document.getElementById('chatsTabPanel'),
    nearbyTabPanel: document.getElementById('nearbyTabPanel'),
    nearbyManualConnectBtn: document.getElementById('nearbyManualConnectBtn'),
    navChatsBtn: document.getElementById('navChatsBtn'),
    navNearbyBtn: document.getElementById('navNearbyBtn'),
    navProfileBtn: document.getElementById('navProfileBtn'),
    chatsUnreadDot: document.getElementById('chatsUnreadDot'),
    profileDrawer: document.getElementById('profileDrawer'),
    closeProfileBtn: document.getElementById('closeProfileBtn'),
    openServerConfigBtn: document.getElementById('openServerConfigBtn'),
    currentServerUrlLabel: document.getElementById('currentServerUrlLabel'),
    openMobileQrBtn: document.getElementById('openMobileQrBtn'),
    installPwaBtn: document.getElementById('installPwaBtn'),
    trustedCountBadge: document.getElementById('trustedCountBadge'),
    trustedDevicesList: document.getElementById('trustedDevicesList'),
    myAvatar: document.getElementById('myAvatar'),
    myNameInput: document.getElementById('myNameInput'),
    saveNameBtn: document.getElementById('saveNameBtn'),
    myDeviceId: document.getElementById('myDeviceId'),
    copyIdBtn: document.getElementById('copyIdBtn'),
    manualConnectModal: document.getElementById('manualConnectModal'),
    closeManualConnectBtn: document.getElementById('closeManualConnectBtn'),
    manualConnectForm: document.getElementById('manualConnectForm'),
    manualPeerIdInput: document.getElementById('manualPeerIdInput'),
    onlineCountBadge: document.getElementById('onlineCountBadge'),
    onlinePeersList: document.getElementById('onlinePeersList'),
    savedChatsList: document.getElementById('savedChatsList'),
    emptyState: document.getElementById('emptyState'),
    activeChatView: document.getElementById('activeChatView'),
    backToSidebarBtn: document.getElementById('backToSidebarBtn'),
    chatPeerAvatar: document.getElementById('chatPeerAvatar'),
    chatPeerName: document.getElementById('chatPeerName'),
    chatPeerIdBadge: document.getElementById('chatPeerIdBadge'),
    p2pStatusDot: document.getElementById('p2pStatusDot'),
    p2pStatusText: document.getElementById('p2pStatusText'),
    reconnectBtn: document.getElementById('reconnectBtn'),
    trustToggleBtn: document.getElementById('trustToggleBtn'),
    trustToggleLabel: document.getElementById('trustToggleLabel'),
    deleteChatBtn: document.getElementById('deleteChatBtn'),
    messagesContainer: document.getElementById('messagesContainer'),
    messagesList: document.getElementById('messagesList'),
    dropZoneOverlay: document.getElementById('dropZoneOverlay'),
    offlineBanner: document.getElementById('offlineBanner'),
    normalComposer: document.getElementById('normalComposer'),
    recordingBar: document.getElementById('recordingBar'),
    fileInput: document.getElementById('fileInput'),
    imageInput: document.getElementById('imageInput'),
    attachImageBtn: document.getElementById('attachImageBtn'),
    attachFileBtn: document.getElementById('attachFileBtn'),
    messageInput: document.getElementById('messageInput'),
    recordBtn: document.getElementById('recordBtn'),
    sendBtn: document.getElementById('sendBtn'),
    cancelRecordBtn: document.getElementById('cancelRecordBtn'),
    recordTimer: document.getElementById('recordTimer'),
    sendRecordBtn: document.getElementById('sendRecordBtn'),
    connectRequestModal: document.getElementById('connectRequestModal'),
    reqPeerName: document.getElementById('reqPeerName'),
    reqPeerId: document.getElementById('reqPeerId'),
    alwaysTrustCheckbox: document.getElementById('alwaysTrustCheckbox'),
    acceptConnectBtn: document.getElementById('acceptConnectBtn'),
    rejectConnectBtn: document.getElementById('rejectConnectBtn'),
    imageLightbox: document.getElementById('imageLightbox'),
    lightboxImg: document.getElementById('lightboxImg'),
    lightboxFilename: document.getElementById('lightboxFilename'),
    lightboxDownloadBtn: document.getElementById('lightboxDownloadBtn'),
    lightboxCloseBtn: document.getElementById('lightboxCloseBtn'),
    mobileAppModal: document.getElementById('mobileAppModal'),
    closeMobileQrBtn: document.getElementById('closeMobileQrBtn'),
    mobileQrImg: document.getElementById('mobileQrImg'),
    lanInterfaceSelect: document.getElementById('lanInterfaceSelect'),
    mobileLanUrlText: document.getElementById('mobileLanUrlText'),
    copyLanUrlBtn: document.getElementById('copyLanUrlBtn'),
    apkDownloadInModalBtn: document.getElementById('apkDownloadInModalBtn'),
    serverConfigModal: document.getElementById('serverConfigModal'),
    closeServerConfigBtn: document.getElementById('closeServerConfigBtn'),
    serverUrlInput: document.getElementById('serverUrlInput'),
    scanStatusHint: document.getElementById('scanStatusHint'),
    saveServerUrlBtn: document.getElementById('saveServerUrlBtn'),
    autoScanServerBtn: document.getElementById('autoScanServerBtn'),
    startPhoneHostBtn: document.getElementById('startPhoneHostBtn'),
    toastContainer: document.getElementById('toastContainer'),
  };

  // ==================== Utilities ====================

  function generateDeviceId() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    const randomBytes = new Uint8Array(5);
    crypto.getRandomValues(randomBytes);
    for (let i = 0; i < 5; i++) {
      code += chars[randomBytes[i] % chars.length];
    }
    return `DEV-${code}`;
  }

  function prettifyModelName(rawModel) {
    const m = String(rawModel || '').trim();
    if (!m || m.length <= 1 || m === 'K' || /^android$/i.test(m)) return '';
    if (/^SM-N\d/i.test(m)) return `Galaxy Note (${m})`;
    if (/^SM-S\d/i.test(m)) return `Galaxy S (${m})`;
    if (/^SM-A\d/i.test(m)) return `Galaxy A (${m})`;
    if (/^SM-F\d/i.test(m)) return `Galaxy Fold/Flip (${m})`;
    if (/^SM-G\d/i.test(m)) return `Samsung Galaxy (${m})`;
    if (/^SM-T\d|^SM-X\d/i.test(m)) return `Galaxy Tab (${m})`;
    return m;
  }

  function detectDefaultDeviceName() {
    // 1. Native Android APK reads exact custom device name from Android System Settings (e.g. POCO, Note, custom name)
    if (isAndroidApk && window.AndroidBridge.getDeviceName) {
      try {
        const nativeName = String(window.AndroidBridge.getDeviceName() || '').trim();
        if (nativeName) return nativeName;
      } catch {}
    }

    const ua = navigator.userAgent || '';

    // 2. Parse Android model from User-Agent when exposed (e.g. "Android 14; POCO X6 Pro Build/...")
    if (/Android/i.test(ua)) {
      const match = ua.match(/Android\s[^;]+;\s*([^;)]+?)\s*(?:Build\/|\))/i);
      if (match && match[1]) {
        const parsed = prettifyModelName(match[1].replace(/\bwv\b/gi, '').trim());
        if (parsed) return parsed;
      }
      return 'هاتف أندرويد';
    }

    if (/iPhone/i.test(ua)) return 'آيفون (iPhone)';
    if (/iPad/i.test(ua)) return 'آيباد (iPad)';
    if (/iPod/i.test(ua)) return 'جهاز iOS';
    if (/Windows/i.test(ua)) return 'حاسوب ويندوز';
    if (/Mac/i.test(ua)) return 'جهاز ماك';
    if (/Linux/i.test(ua)) return 'جهاز لينكس';
    return 'جهازي';
  }

  async function detectEnhancedDeviceName() {
    // On Android APK, native Settings name is already exact
    if (isAndroidApk && window.AndroidBridge.getDeviceName) {
      try {
        const nativeName = String(window.AndroidBridge.getDeviceName() || '').trim();
        if (nativeName) return nativeName;
      } catch {}
    }

    // On PC localhost, fetch real Windows/OS computer name from local server
    if (!isAndroidApk && (location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      try {
        const res = await fetch('/api/device-info', { cache: 'no-store' });
        if (res.ok) {
          const info = await res.json();
          const host = String(info.hostname || '').trim();
          if (host) return host;
        }
      } catch {}
    }

    // On Android Chrome/Edge PWA, Client Hints API returns exact hardware model (e.g. POCO X6, Redmi Note 13, SM-N986B)
    if (navigator.userAgentData && typeof navigator.userAgentData.getHighEntropyValues === 'function') {
      try {
        const hints = await navigator.userAgentData.getHighEntropyValues(['model', 'platform']);
        const pretty = prettifyModelName(hints && hints.model);
        if (pretty) return pretty;
      } catch {}
    }

    return '';
  }

  function getInitial(name) {
    const trimmed = String(name || 'ج').trim();
    return trimmed ? trimmed[0].toUpperCase() : 'ج';
  }

  function formatTime(ts) {
    if (!ts) return '';
    try {
      return new Intl.DateTimeFormat('ar', {
        hour: '2-digit',
        minute: '2-digit',
      }).format(new Date(ts));
    } catch {
      const d = new Date(ts);
      return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    }
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    let idx = 0;
    let val = bytes;
    while (val >= 1024 && idx < units.length - 1) {
      val /= 1024;
      idx++;
    }
    return `${val < 10 && idx > 0 ? val.toFixed(1) : Math.round(val)} ${units[idx]}`;
  }

  function formatDuration(sec) {
    const s = Math.max(0, Math.round(sec || 0));
    const mins = Math.floor(s / 60);
    const rem = s % 60;
    return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }

  function showToast(message, variant = 'info', duration = 3800) {
    const toast = document.createElement('div');
    toast.className = `toast ${variant}`;
    toast.textContent = message;
    el.toastContainer.appendChild(toast);
    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transition = 'opacity 0.2s';
      setTimeout(() => toast.remove(), 220);
    }, duration);
  }

  function createTrackedBlobUrl(blob) {
    const url = URL.createObjectURL(blob);
    state.activeBlobUrls.add(url);
    return url;
  }

  function revokeActiveBlobUrls() {
    for (const url of state.activeBlobUrls) {
      URL.revokeObjectURL(url);
    }
    state.activeBlobUrls.clear();
  }

  function scrollToBottom() {
    requestAnimationFrame(() => {
      el.messagesContainer.scrollTop = el.messagesContainer.scrollHeight;
    });
  }

  // ==================== Identity & LocalStorage ====================

  function applyDeviceNameUI(name) {
    state.myName = name;
    el.myNameInput.value = name;
    const initChar = getInitial(name);
    el.myAvatar.textContent = initChar;
    el.topBarAvatar.textContent = initChar;
  }

  function loadIdentity() {
    let id = localStorage.getItem(STORAGE_KEYS.DEVICE_ID);
    if (!id) {
      id = generateDeviceId();
      localStorage.setItem(STORAGE_KEYS.DEVICE_ID, id);
    }

    let name = localStorage.getItem(STORAGE_KEYS.DEVICE_NAME);
    const isCustom = localStorage.getItem(STORAGE_KEYS.DEVICE_NAME_CUSTOM) === '1';

    if (!name || !isCustom) {
      const detected = detectDefaultDeviceName();
      if (detected) {
        name = detected;
        localStorage.setItem(STORAGE_KEYS.DEVICE_NAME, name);
      }
    }

    state.myId = id;
    el.myDeviceId.textContent = id;
    applyDeviceNameUI(name);
  }

  async function refineAutoDeviceName() {
    const isCustom = localStorage.getItem(STORAGE_KEYS.DEVICE_NAME_CUSTOM) === '1';
    if (isCustom) return;
    const current = state.myName;
    if (current && !GENERIC_DEFAULT_NAMES.has(current)) return;

    const detected = await detectEnhancedDeviceName();
    if (detected && detected !== state.myName) {
      localStorage.setItem(STORAGE_KEYS.DEVICE_NAME, detected);
      applyDeviceNameUI(detected);
      sendSignal({ type: 'update-name', name: detected });
    }
  }

  function saveDeviceName() {
    const nextName = el.myNameInput.value.trim();
    if (!nextName) {
      el.myNameInput.value = state.myName;
      showToast('لا يمكن أن يكون اسم الجهاز فارغاً', 'warning');
      return;
    }
    localStorage.setItem(STORAGE_KEYS.DEVICE_NAME, nextName);
    localStorage.setItem(STORAGE_KEYS.DEVICE_NAME_CUSTOM, '1');
    applyDeviceNameUI(nextName);
    sendSignal({ type: 'update-name', name: nextName });
    showToast('تم تحديث اسم الجهاز بنجاح', 'success');
  }

  // ==================== Signaling WebSocket ====================

  let reconnectTimer = null;

  function normalizeServerUrl(raw) {
    let val = String(raw || '').trim().replace(/\/+$/, '');
    if (!val) return '';
    if (!/^https?:\/\//i.test(val)) {
      val = `http://${val}`;
    }
    return val;
  }

  function resolveWsUrl() {
    if (isAndroidApk) {
      const base = normalizeServerUrl(state.serverUrl);
      if (!base) return '';
      return base.replace(/^http:\/\//i, 'ws://').replace(/^https:\/\//i, 'wss://');
    }
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${location.host}`;
  }

  function connectSignaling(forceReconnect = false) {
    if (forceReconnect && state.ws) {
      try {
        state.ws.onclose = null;
        state.ws.close();
      } catch {}
      state.ws = null;
      state.wsConnected = false;
    }

    if (state.ws && (state.ws.readyState === WebSocket.OPEN || state.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const wsUrl = resolveWsUrl();
    if (!wsUrl) {
      updateWsStatus('offline', 'اضغط «الخادم» للبحث عن الكمبيوتر');
      return;
    }

    updateWsStatus('connecting', 'جاري الاتصال بخادم الإشارة...');

    const ws = new WebSocket(wsUrl);
    state.ws = ws;

    ws.onopen = () => {
      state.wsConnected = true;
      state.wsConsecutiveFailures = 0;
      sendSignal({
        type: 'register',
        deviceId: state.myId,
        name: state.myName,
      });
    };

    ws.onmessage = (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      handleSignalMessage(msg);
    };

    ws.onclose = () => {
      state.wsConnected = false;
      state.wsConsecutiveFailures += 1;

      if (isAndroidApk && !state.lanScanInFlight && !state.isPhoneHosting && state.wsConsecutiveFailures >= 2) {
        state.wsConsecutiveFailures = 0;
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        updateWsStatus('connecting', 'تغيّرت الشبكة — جاري البحث التلقائي عن مضيف...');
        startAndroidLanScan({ autoHost: true, silent: true });
        return;
      }

      if (state.isPhoneHosting && canHostLocally && state.wsConsecutiveFailures >= 2) {
        state.wsConsecutiveFailures = 0;
        startPhoneHostMode({ silent: true });
        return;
      }

      updateWsStatus('offline', 'انقطع الاتصال بالخادم — جاري المحاولة...');
      scheduleWsReconnect();
    };

    ws.onerror = () => {
      state.wsConnected = false;
    };
  }

  function scheduleWsReconnect() {
    if (reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connectSignaling();
    }, 2500);
  }

  function sendSignal(payload) {
    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      state.ws.send(JSON.stringify(payload));
      return true;
    }
    return false;
  }

  function updateWsStatus(status, label) {
    el.wsDot.className = `status-dot ${status}`;
    el.roomStatusText.textContent = label;
  }

  async function handleSignalMessage(msg) {
    switch (msg.type) {
      case 'registered': {
        state.room = msg.room;
        state.isLocalRoom = Boolean(msg.isLocal);
        let roomLabel;
        if (state.isPhoneHosting) {
          roomLabel = 'هاتفك يستضيف الشبكة (جاهز بدون كمبيوتر)';
          startHostElectionLoop();
        } else {
          stopHostElectionLoop();
          roomLabel = state.isLocalRoom ? 'متصل بشبكة الواي فاي المحلية' : 'متصل عبر الإنترنت (غرفة الشبكة)';
        }
        updateWsStatus('online', roomLabel);
        break;
      }

      case 'peers-list': {
        state.onlinePeers.clear();
        for (const p of msg.peers || []) {
          if (p.deviceId && p.deviceId !== state.myId) {
            state.onlinePeers.set(p.deviceId, p);
          }
        }
        renderSidebar();
        updateActiveChatHeader();
        autoConnectEligiblePeers();
        break;
      }

      case 'peer-found': {
        if (msg.peer && msg.peer.deviceId) {
          initiateConnection(msg.peer.deviceId, msg.peer.name);
        }
        break;
      }

      case 'peer-offline': {
        const targetId = msg.targetId;
        const session = state.sessions.get(targetId);
        const wasSilent = Boolean(session && session.silent);
        if (session && session.state === 'requesting') {
          session.state = 'disconnected';
          session.silent = false;
          updateActiveChatHeader();
        }
        if (!wasSilent) {
          showToast(`الجهاز (${targetId}) غير متصل حالياً بخادم الإشارة`, 'warning');
        }
        break;
      }

      case 'connect-request': {
        await onIncomingConnectRequest(msg.fromId, msg.fromName || msg.fromId, Boolean(msg.silent));
        break;
      }

      case 'connect-response': {
        await onConnectResponse(msg.fromId, msg.fromName, Boolean(msg.accepted));
        break;
      }

      case 'webrtc-offer': {
        await onWebRTCOffer(msg.fromId, msg.fromName, msg.sdp);
        break;
      }

      case 'webrtc-answer': {
        await onWebRTCAnswer(msg.fromId, msg.sdp);
        break;
      }

      case 'ice-candidate': {
        await onRemoteIceCandidate(msg.fromId, msg.candidate);
        break;
      }

      case 'peer-hangup': {
        closePeerSession(msg.fromId);
        showToast(`أنهى الجهاز (${msg.fromId}) الاتصال المباشر`, 'info');
        break;
      }
    }
  }

  // ==================== Session & WebRTC P2P ====================

  function getOrCreateSession(peerId, peerName) {
    let session = state.sessions.get(peerId);
    if (!session) {
      session = {
        peerId,
        peerName: peerName || peerId,
        pc: null,
        dc: null,
        state: 'disconnected', // disconnected | requesting | connecting | connected
        silent: false,
        lastAutoAttemptAt: 0,
        rejectedAt: 0,
        pendingCandidates: [],
        remoteDescSet: false,
        incomingTransfers: new Map(),
      };
      state.sessions.set(peerId, session);
    } else if (peerName && peerName !== peerId) {
      session.peerName = peerName;
    }
    return session;
  }

  function closePeerSession(peerId) {
    const session = state.sessions.get(peerId);
    if (!session) return;
    if (session.dc) {
      try {
        session.dc.onopen = null;
        session.dc.onclose = null;
        session.dc.onerror = null;
        session.dc.onmessage = null;
        session.dc.close();
      } catch {}
      session.dc = null;
    }
    if (session.pc) {
      try {
        session.pc.onicecandidate = null;
        session.pc.ondatachannel = null;
        session.pc.onconnectionstatechange = null;
        session.pc.oniceconnectionstatechange = null;
        session.pc.close();
      } catch {}
      session.pc = null;
    }
    session.state = 'disconnected';
    session.pendingCandidates = [];
    session.remoteDescSet = false;
    session.incomingTransfers.clear();
    renderSidebar();
    updateActiveChatHeader();
  }

  function resolvePeerDisplayName(peerId) {
    const online = state.onlinePeers.get(peerId);
    if (online && online.name) return online.name;
    const saved = state.savedContacts.find((c) => c.peerId === peerId);
    if (saved && saved.name) return saved.name;
    const session = state.sessions.get(peerId);
    if (session && session.peerName) return session.peerName;
    return peerId;
  }

  function requestP2PConnection(peerId, peerName, { silent = false } = {}) {
    if (!peerId || peerId === state.myId || !state.wsConnected) return false;
    const name = peerName || resolvePeerDisplayName(peerId);
    const existing = state.sessions.get(peerId);
    if (existing && (existing.state === 'connected' || existing.state === 'connecting' || existing.state === 'requesting')) {
      return true;
    }

    closePeerSession(peerId);
    const freshSession = getOrCreateSession(peerId, name);
    freshSession.state = 'requesting';
    freshSession.silent = silent;
    freshSession.lastAutoAttemptAt = Date.now();
    updateActiveChatHeader();

    sendSignal({
      type: 'connect-request',
      targetId: peerId,
      silent,
    });
    return true;
  }

  async function autoConnectEligiblePeers() {
    if (!state.wsConnected) return;
    const now = Date.now();

    // 1. If user is currently inside a chat with an online peer, auto-connect immediately
    if (state.activePeerId && state.onlinePeers.has(state.activePeerId)) {
      const activePeer = state.onlinePeers.get(state.activePeerId);
      const activeSession = state.sessions.get(state.activePeerId);
      const recentlyRejected = activeSession && now - (activeSession.rejectedAt || 0) < 15000;
      if (!recentlyRejected && (!activeSession || activeSession.state === 'disconnected')) {
        requestP2PConnection(state.activePeerId, activePeer.name, { silent: false });
      }
    }

    // 2. Silently pre-connect trusted online peers in the background so chats are instantly ready
    for (const peer of state.onlinePeers.values()) {
      const trusted = await LocalDropDB.isTrusted(peer.deviceId);
      if (!trusted) continue;

      const session = state.sessions.get(peer.deviceId);
      if (session && session.state !== 'disconnected') continue;
      if (session && now - (session.lastAutoAttemptAt || 0) < 8000) continue;

      if (state.myId < peer.deviceId) {
        requestP2PConnection(peer.deviceId, peer.name, { silent: true });
      } else {
        const targetId = peer.deviceId;
        const targetName = peer.name;
        setTimeout(() => {
          if (!state.wsConnected || !state.onlinePeers.has(targetId)) return;
          const s = state.sessions.get(targetId);
          if (!s || s.state === 'disconnected') {
            requestP2PConnection(targetId, targetName, { silent: true });
          }
        }, 1200);
      }
    }
  }

  async function initiateConnection(peerId, peerName) {
    if (!peerId || peerId === state.myId) {
      showToast('لا يمكنك الاتصال بنفس جهازك', 'warning');
      return;
    }

    const name = peerName || resolvePeerDisplayName(peerId);
    getOrCreateSession(peerId, name);

    await LocalDropDB.upsertContact({
      peerId,
      name,
      updatedAt: Date.now(),
    });
    await refreshSavedContacts();
    await openChat(peerId, { autoConnect: false });

    const session = state.sessions.get(peerId);
    if (session && session.state === 'connected' && session.dc && session.dc.readyState === 'open') {
      return;
    }

    if (!state.wsConnected) {
      showToast('غير متصل بخادم الإشارة حالياً', 'warning');
      return;
    }

    requestP2PConnection(peerId, name, { silent: false });
  }

  async function onIncomingConnectRequest(fromId, fromName, silent = false) {
    getOrCreateSession(fromId, fromName);
    await LocalDropDB.upsertContact({
      peerId: fromId,
      name: fromName,
      updatedAt: Date.now(),
    });
    await refreshSavedContacts();

    const trusted = await LocalDropDB.isTrusted(fromId);
    if (trusted) {
      closePeerSession(fromId);
      const nextSession = getOrCreateSession(fromId, fromName);
      nextSession.state = 'connecting';
      sendSignal({
        type: 'connect-response',
        targetId: fromId,
        accepted: true,
      });
      if (!silent) {
        showToast(`تم الاتصال التلقائي مع الجهاز الموثوق ${fromName}`, 'success');
      }
      updateActiveChatHeader();
      return;
    }

    // Background silent pre-connect should never interrupt with an unsolicited popup
    if (silent) {
      return;
    }

    // Queue modal if already open or duplicate
    const alreadyQueued =
      (state.currentModalRequest && state.currentModalRequest.fromId === fromId) ||
      state.pendingRequestsQueue.some((r) => r.fromId === fromId);

    if (!alreadyQueued) {
      state.pendingRequestsQueue.push({ fromId, fromName });
    }
    processRequestModalQueue();
  }

  function processRequestModalQueue() {
    if (state.currentModalRequest || state.pendingRequestsQueue.length === 0) return;

    const req = state.pendingRequestsQueue.shift();
    state.currentModalRequest = req;
    el.reqPeerName.textContent = req.fromName;
    el.reqPeerId.textContent = req.fromId;
    el.alwaysTrustCheckbox.checked = false;
    el.connectRequestModal.classList.remove('hidden');
  }

  async function handleModalDecision(accepted) {
    const req = state.currentModalRequest;
    if (!req) return;

    const trustChecked = el.alwaysTrustCheckbox.checked;
    el.connectRequestModal.classList.add('hidden');
    state.currentModalRequest = null;

    if (accepted) {
      if (trustChecked) {
        await LocalDropDB.trustDevice(req.fromId, req.fromName);
      }
      closePeerSession(req.fromId);
      const session = getOrCreateSession(req.fromId, req.fromName);
      session.state = 'connecting';
      sendSignal({
        type: 'connect-response',
        targetId: req.fromId,
        accepted: true,
      });
      await openChat(req.fromId, { autoConnect: false });
    } else {
      sendSignal({
        type: 'connect-response',
        targetId: req.fromId,
        accepted: false,
      });
    }

    processRequestModalQueue();
  }

  function createPeerConnection(peerId, peerName) {
    closePeerSession(peerId);
    const session = getOrCreateSession(peerId, peerName);
    session.state = 'connecting';

    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    session.pc = pc;

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        sendSignal({
          type: 'ice-candidate',
          targetId: peerId,
          candidate: event.candidate,
        });
      }
    };

    pc.onconnectionstatechange = () => {
      const st = pc.connectionState;
      if (st === 'failed' || st === 'closed' || st === 'disconnected') {
        if (session.pc === pc) {
          session.state = 'disconnected';
          renderSidebar();
          updateActiveChatHeader();
        }
      }
    };

    pc.ondatachannel = (event) => {
      attachDataChannel(session, event.channel);
    };

    updateActiveChatHeader();
    return session;
  }

  function attachDataChannel(session, dc) {
    session.dc = dc;
    dc.binaryType = 'arraybuffer';
    dc.bufferedAmountLowThreshold = BUFFER_LOW_THRESHOLD;

    dc.onopen = async () => {
      session.state = 'connected';
      await LocalDropDB.upsertContact({
        peerId: session.peerId,
        name: resolvePeerDisplayName(session.peerId),
      });
      await refreshSavedContacts();
      renderSidebar();
      updateActiveChatHeader();
      showToast(`تم إنشاء اتصال P2P مباشر مع ${resolvePeerDisplayName(session.peerId)}`, 'success');

      if (state.pendingShare && state.shareTargetPeerId === session.peerId && state.activePeerId === session.peerId) {
        await sendPendingShareToActivePeer();
      }
      await sendPendingReadReceipts(session.peerId);
    };

    dc.onclose = () => {
      session.state = 'disconnected';
      renderSidebar();
      updateActiveChatHeader();
    };

    dc.onerror = () => {
      session.state = 'disconnected';
      updateActiveChatHeader();
    };

    dc.onmessage = async (event) => {
      await handleDataChannelMessage(session, event.data);
    };
  }

  async function onConnectResponse(fromId, fromName, accepted) {
    const session = getOrCreateSession(fromId, fromName);
    if (!accepted) {
      closePeerSession(fromId);
      const s = getOrCreateSession(fromId, fromName);
      s.rejectedAt = Date.now();
      showToast(`تم رفض طلب الاتصال من ${fromName || fromId}`, 'warning');
      return;
    }

    try {
      const nextSession = createPeerConnection(fromId, fromName);
      const dc = nextSession.pc.createDataChannel('naqil', { ordered: true });
      attachDataChannel(nextSession, dc);

      const offer = await nextSession.pc.createOffer();
      await nextSession.pc.setLocalDescription(offer);

      sendSignal({
        type: 'webrtc-offer',
        targetId: fromId,
        sdp: nextSession.pc.localDescription,
      });
    } catch (err) {
      console.error('Offer error:', err);
      closePeerSession(fromId);
      showToast('حدث خطأ أثناء بدء اتصال WebRTC', 'warning');
    }
  }

  async function onWebRTCOffer(fromId, fromName, sdp) {
    try {
      const session = createPeerConnection(fromId, fromName);
      await session.pc.setRemoteDescription(new RTCSessionDescription(sdp));
      session.remoteDescSet = true;

      for (const cand of session.pendingCandidates) {
        await session.pc.addIceCandidate(new RTCIceCandidate(cand));
      }
      session.pendingCandidates = [];

      const answer = await session.pc.createAnswer();
      await session.pc.setLocalDescription(answer);

      sendSignal({
        type: 'webrtc-answer',
        targetId: fromId,
        sdp: session.pc.localDescription,
      });
    } catch (err) {
      console.error('Answer error:', err);
      closePeerSession(fromId);
    }
  }

  async function onWebRTCAnswer(fromId, sdp) {
    const session = state.sessions.get(fromId);
    if (!session || !session.pc) return;
    try {
      await session.pc.setRemoteDescription(new RTCSessionDescription(sdp));
      session.remoteDescSet = true;
      for (const cand of session.pendingCandidates) {
        await session.pc.addIceCandidate(new RTCIceCandidate(cand));
      }
      session.pendingCandidates = [];
    } catch (err) {
      console.error('Set remote answer error:', err);
    }
  }

  async function onRemoteIceCandidate(fromId, candidate) {
    if (!candidate) return;
    const session = state.sessions.get(fromId);
    if (!session || !session.pc) return;
    if (session.remoteDescSet) {
      try {
        await session.pc.addIceCandidate(new RTCIceCandidate(candidate));
      } catch (err) {
        console.warn('Failed adding ICE candidate:', err);
      }
    } else {
      session.pendingCandidates.push(candidate);
    }
  }

  // ==================== Messaging & Binary Chunking ====================

  function ensureActiveDataChannel() {
    if (!state.activePeerId) return null;
    const session = state.sessions.get(state.activePeerId);
    if (!session || !session.dc || session.dc.readyState !== 'open') {
      showToast('الاتصال المباشر P2P غير نشط. اضغط «اتصال P2P» أولاً.', 'warning');
      return null;
    }
    return session;
  }

  async function sendTextString(text) {
    const cleaned = String(text || '').trim();
    if (!cleaned) return false;

    const session = ensureActiveDataChannel();
    if (!session) return false;

    const msgId = `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const timestamp = Date.now();
    const payload = {
      type: 'text',
      id: msgId,
      text: cleaned,
      timestamp,
    };

    try {
      session.dc.send(JSON.stringify(payload));
    } catch (err) {
      showToast('تعذر إرسال الرسالة عبر القناة المباشرة', 'warning');
      return false;
    }

    const record = {
      id: msgId,
      peerId: session.peerId,
      sender: 'me',
      type: 'text',
      text: cleaned,
      status: 'sent',
      timestamp,
    };

    await LocalDropDB.saveMessage(record);
    await LocalDropDB.upsertContact({
      peerId: session.peerId,
      name: resolvePeerDisplayName(session.peerId),
      lastMessage: cleaned,
      lastMessageTime: timestamp,
      lastMessageId: msgId,
      lastMessageSender: 'me',
      lastMessageStatus: 'sent',
      unreadCount: 0,
      updatedAt: timestamp,
    });
    await refreshSavedContacts();
    appendMessageBubble(record);
    scrollToBottom();
    return true;
  }

  async function sendTextMessage() {
    const text = el.messageInput.value.trim();
    if (!text) return;
    const ok = await sendTextString(text);
    if (!ok) return;
    el.messageInput.value = '';
    autoResizeTextarea();
    updateComposerActionButton();
  }

  function waitForLowBuffer(dc) {
    return new Promise((resolve, reject) => {
      if (dc.readyState !== 'open') {
        reject(new Error('DataChannel closed'));
        return;
      }
      if (dc.bufferedAmount <= BUFFER_HIGH_WATER) {
        resolve();
        return;
      }

      const cleanup = () => {
        dc.removeEventListener('bufferedamountlow', onLow);
        dc.removeEventListener('close', onClose);
      };

      const onLow = () => {
        cleanup();
        resolve();
      };

      const onClose = () => {
        cleanup();
        reject(new Error('DataChannel closed during transfer'));
      };

      dc.addEventListener('bufferedamountlow', onLow);
      dc.addEventListener('close', onClose);
    });
  }

  function encodeChunkFrame(transferId, chunkBuffer) {
    const idBytes = new TextEncoder().encode(transferId);
    const frame = new Uint8Array(1 + idBytes.length + chunkBuffer.byteLength);
    frame[0] = idBytes.length;
    frame.set(idBytes, 1);
    frame.set(new Uint8Array(chunkBuffer), 1 + idBytes.length);
    return frame.buffer;
  }

  function decodeChunkFrame(arrayBuffer) {
    const view = new Uint8Array(arrayBuffer);
    const idLen = view[0];
    const idBytes = view.slice(1, 1 + idLen);
    const transferId = new TextDecoder().decode(idBytes);
    const payload = arrayBuffer.slice(1 + idLen);
    return { transferId, payload };
  }

  async function sendBinaryFile(fileOrBlob, { name, mimeType, category, duration = 0 }) {
    const session = ensureActiveDataChannel();
    if (!session) return;

    const dc = session.dc;
    const transferId = `tr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const timestamp = Date.now();
    const totalSize = fileOrBlob.size;
    const totalChunks = Math.max(1, Math.ceil(totalSize / CHUNK_SIZE));

    const progressBubble = createProgressBubble({
      sender: 'me',
      name,
      totalSize,
      category,
      timestamp,
    });
    el.messagesList.appendChild(progressBubble.row);
    scrollToBottom();

    const startPayload = {
      type: 'file-start',
      transferId,
      name,
      size: totalSize,
      mimeType: mimeType || 'application/octet-stream',
      category,
      totalChunks,
      duration,
      timestamp,
    };

    try {
      dc.send(JSON.stringify(startPayload));

      const fullBuffer = await fileOrBlob.arrayBuffer();
      let sentBytes = 0;
      let chunkIdx = 0;

      for (let offset = 0; offset < fullBuffer.byteLength; offset += CHUNK_SIZE) {
        if (dc.readyState !== 'open') {
          throw new Error('Channel closed');
        }
        if (dc.bufferedAmount > BUFFER_HIGH_WATER) {
          await waitForLowBuffer(dc);
        }

        const chunk = fullBuffer.slice(offset, offset + CHUNK_SIZE);
        const frame = encodeChunkFrame(transferId, chunk);
        dc.send(frame);

        sentBytes += chunk.byteLength;
        chunkIdx++;
        progressBubble.update(sentBytes, totalSize);

        // Yield occasionally so UI progress repaints smoothly on huge files
        if (chunkIdx % 16 === 0) {
          await new Promise((r) => setTimeout(r, 0));
        }
      }

      if (fullBuffer.byteLength === 0) {
        progressBubble.update(0, 0);
      }

      dc.send(JSON.stringify({ type: 'file-end', transferId }));

      const storedBlob =
        fileOrBlob instanceof Blob
          ? new Blob([fileOrBlob], { type: mimeType || fileOrBlob.type })
          : new Blob([fullBuffer], { type: mimeType });

      const record = {
        id: transferId,
        peerId: session.peerId,
        sender: 'me',
        type: category,
        blob: storedBlob,
        fileName: name,
        fileSize: totalSize,
        mimeType: mimeType || 'application/octet-stream',
        duration,
        status: 'sent',
        timestamp,
      };

      await LocalDropDB.saveMessage(record);
      await LocalDropDB.upsertContact({
        peerId: session.peerId,
        name: resolvePeerDisplayName(session.peerId),
        lastMessage: previewLabelForMessage(record),
        lastMessageTime: timestamp,
        lastMessageId: transferId,
        lastMessageSender: 'me',
        lastMessageStatus: 'sent',
        unreadCount: 0,
        updatedAt: timestamp,
      });
      await refreshSavedContacts();

      const finalRow = buildMessageRow(record);
      progressBubble.row.replaceWith(finalRow);
      scrollToBottom();
    } catch (err) {
      console.error('File send failed:', err);
      progressBubble.fail('فشل الإرسال (انقطع الاتصال)');
      showToast(`فشل إرسال ${name}`, 'warning');
    }
  }

  function isChatActivelyVisible(peerId) {
    if (!peerId || state.activePeerId !== peerId) return false;
    if (document.visibilityState !== 'visible') return false;
    if (window.innerWidth <= 768 && !el.app.classList.contains('mobile-chat-open')) return false;
    return true;
  }

  function sendReceiptPacket(session, status, ids) {
    if (!session || !session.dc || session.dc.readyState !== 'open') return;
    if (!Array.isArray(ids) || ids.length === 0) return;
    try {
      session.dc.send(JSON.stringify({ type: 'receipt', status, ids }));
    } catch {}
  }

  async function sendPendingReadReceipts(peerId) {
    if (!isChatActivelyVisible(peerId)) return;
    const session = state.sessions.get(peerId);
    if (!session || !session.dc || session.dc.readyState !== 'open') return;
    const unreadIds = await LocalDropDB.collectUnreadIncomingIds(peerId);
    if (unreadIds.length > 0) {
      sendReceiptPacket(session, 'read', unreadIds);
    }
  }

  function renderTicksHtml(status) {
    const st = status || 'sent';
    if (st === 'read') {
      // Double checkmark in Naqil logo colors: emerald green + vibrant purple
      return `<span class="msg-ticks read" title="تمت القراءة">
        <svg viewBox="0 0 22 14" width="19" height="13" fill="none" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="1.5 7.5 5.5 11.5 13 3" stroke="#00E676"></polyline>
          <polyline points="7.5 7.5 11.5 11.5 19.5 2.5" stroke="#A855F7"></polyline>
        </svg>
      </span>`;
    }
    if (st === 'delivered') {
      return `<span class="msg-ticks delivered" title="تم الاستلام">
        <svg viewBox="0 0 22 14" width="19" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="1.5 7.5 5.5 11.5 13 3"></polyline>
          <polyline points="7.5 7.5 11.5 11.5 19.5 2.5"></polyline>
        </svg>
      </span>`;
    }
    return `<span class="msg-ticks sent" title="تم الإرسال">
      <svg viewBox="0 0 16 14" width="14" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <polyline points="2 7.5 6 11.5 14 2.5"></polyline>
      </svg>
    </span>`;
  }

  function updateVisibleTicks(ids, nextStatus) {
    if (!Array.isArray(ids) || ids.length === 0) return;
    for (const id of ids) {
      const row = el.messagesList.querySelector(`[data-msg-id="${CSS.escape(id)}"]`);
      if (!row) continue;
      const oldTick = row.querySelector('.msg-ticks');
      if (oldTick) {
        oldTick.outerHTML = renderTicksHtml(nextStatus);
      }
    }
  }

  async function handleDataChannelMessage(session, data) {
    if (typeof data === 'string') {
      let msg;
      try {
        msg = JSON.parse(data);
      } catch {
        return;
      }

      if (msg.type === 'receipt') {
        const nextStatus = msg.status === 'read' ? 'read' : 'delivered';
        const ids = Array.isArray(msg.ids) ? msg.ids : [];
        const updated = await LocalDropDB.updateMessagesStatus(ids, nextStatus);
        if (updated.length > 0) {
          if (state.activePeerId === session.peerId) {
            updateVisibleTicks(updated, nextStatus);
          }
          const contact = await LocalDropDB.getContact(session.peerId);
          if (contact && contact.lastMessageSender === 'me' && updated.includes(contact.lastMessageId)) {
            await LocalDropDB.upsertContact({
              peerId: session.peerId,
              lastMessageStatus: nextStatus,
            });
            await refreshSavedContacts();
          }
        }
        return;
      }

      if (msg.type === 'text') {
        const isActivelyReading = isChatActivelyVisible(session.peerId);
        const record = {
          id: msg.id || `msg-${Date.now()}`,
          peerId: session.peerId,
          sender: 'peer',
          type: 'text',
          text: msg.text || '',
          readSent: isActivelyReading,
          timestamp: msg.timestamp || Date.now(),
        };

        const isViewing = state.activePeerId === session.peerId;
        await LocalDropDB.saveMessage(record);
        await LocalDropDB.upsertContact({
          peerId: session.peerId,
          name: resolvePeerDisplayName(session.peerId),
          lastMessage: record.text,
          lastMessageTime: record.timestamp,
          lastMessageId: record.id,
          lastMessageSender: 'peer',
          lastMessageStatus: '',
          updatedAt: record.timestamp,
        });
        if (!isActivelyReading) {
          await LocalDropDB.incrementUnread(session.peerId);
        }
        await refreshSavedContacts();

        // Always send delivered receipt immediately; send read receipt if actively viewing chat
        sendReceiptPacket(session, isActivelyReading ? 'read' : 'delivered', [record.id]);

        if (isViewing) {
          appendMessageBubble(record);
          scrollToBottom();
        } else {
          showToast(`رسالة جديدة من ${resolvePeerDisplayName(session.peerId)}`, 'info');
        }
        return;
      }

      if (msg.type === 'file-start') {
        const isViewing = state.activePeerId === session.peerId;
        let progressBubble = null;
        if (isViewing) {
          progressBubble = createProgressBubble({
            sender: 'peer',
            name: msg.name,
            totalSize: msg.size,
            category: msg.category,
            timestamp: msg.timestamp || Date.now(),
          });
          el.messagesList.appendChild(progressBubble.row);
          scrollToBottom();
        }

        session.incomingTransfers.set(msg.transferId, {
          meta: msg,
          chunks: [],
          receivedBytes: 0,
          progressBubble,
        });
        return;
      }

      if (msg.type === 'file-end') {
        const transfer = session.incomingTransfers.get(msg.transferId);
        if (!transfer) return;
        session.incomingTransfers.delete(msg.transferId);

        const { meta, chunks, progressBubble } = transfer;
        const blob = new Blob(chunks, { type: meta.mimeType || 'application/octet-stream' });

        const isActivelyReading = isChatActivelyVisible(session.peerId);
        const record = {
          id: msg.transferId,
          peerId: session.peerId,
          sender: 'peer',
          type: meta.category || 'file',
          blob,
          fileName: meta.name || 'ملف',
          fileSize: meta.size || blob.size,
          mimeType: meta.mimeType || 'application/octet-stream',
          duration: meta.duration || 0,
          readSent: isActivelyReading,
          timestamp: meta.timestamp || Date.now(),
        };

        const isViewing = state.activePeerId === session.peerId;
        await LocalDropDB.saveMessage(record);
        await LocalDropDB.upsertContact({
          peerId: session.peerId,
          name: resolvePeerDisplayName(session.peerId),
          lastMessage: previewLabelForMessage(record),
          lastMessageTime: record.timestamp,
          lastMessageId: record.id,
          lastMessageSender: 'peer',
          lastMessageStatus: '',
          updatedAt: record.timestamp,
        });
        if (!isActivelyReading) {
          await LocalDropDB.incrementUnread(session.peerId);
        }
        await refreshSavedContacts();

        sendReceiptPacket(session, isActivelyReading ? 'read' : 'delivered', [record.id]);

        if (isViewing) {
          const finalRow = buildMessageRow(record);
          if (progressBubble && progressBubble.row.isConnected) {
            progressBubble.row.replaceWith(finalRow);
          } else {
            el.messagesList.appendChild(finalRow);
          }
          scrollToBottom();
        } else {
          showToast(`استلمت ${previewLabelForMessage(record)} من ${resolvePeerDisplayName(session.peerId)}`, 'info');
        }
      }
      return;
    }

    // Binary chunk
    const buffer = data instanceof Blob ? await data.arrayBuffer() : data;
    if (!(buffer instanceof ArrayBuffer)) return;

    const { transferId, payload } = decodeChunkFrame(buffer);
    const transfer = session.incomingTransfers.get(transferId);
    if (!transfer) return;

    transfer.chunks.push(payload);
    transfer.receivedBytes += payload.byteLength;
    if (transfer.progressBubble && transfer.progressBubble.row.isConnected) {
      transfer.progressBubble.update(transfer.receivedBytes, transfer.meta.size);
    }
  }

  function previewLabelForMessage(msg) {
    if (msg.type === 'text') return msg.text;
    if (msg.type === 'image') return 'صورة';
    if (msg.type === 'audio') return 'رسالة صوتية';
    return `ملف: ${msg.fileName || 'مرفق'}`;
  }

  // ==================== Voice Notes Recording ====================

  function pickSupportedAudioMime() {
    if (typeof MediaRecorder === 'undefined') return '';
    const candidates = [
      'audio/webm;codecs=opus',
      'audio/webm',
      'audio/mp4',
      'audio/ogg;codecs=opus',
    ];
    for (const type of candidates) {
      if (MediaRecorder.isTypeSupported(type)) return type;
    }
    return '';
  }

  async function startVoiceRecording() {
    const session = ensureActiveDataChannel();
    if (!session) return;

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showToast(
        'تعذر الوصول للميكروفون: المتصفح يمنع تسجيل الصوت عبر اتصال HTTP غير مشفر على الشبكة. استخدم HTTPS أو localhost لتفعيل التسجيل.',
        'warning',
        6000
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = pickSupportedAudioMime();
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);

      state.recordStream = stream;
      state.mediaRecorder = recorder;
      state.recordChunks = [];
      state.recordCancelled = false;
      state.recordStartTime = Date.now();

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          state.recordChunks.push(e.data);
        }
      };

      recorder.onstop = async () => {
        stopRecordingStream();
        const elapsedSec = Math.max(1, Math.round((Date.now() - state.recordStartTime) / 1000));
        const finalMime = recorder.mimeType || mimeType || 'audio/webm';
        const ext = finalMime.includes('mp4') ? 'm4a' : finalMime.includes('ogg') ? 'ogg' : 'webm';
        const chunks = state.recordChunks;
        const wasCancelled = state.recordCancelled;
        state.recordChunks = [];
        state.mediaRecorder = null;

        toggleRecordingUI(false);

        if (wasCancelled || chunks.length === 0) return;

        const audioBlob = new Blob(chunks, { type: finalMime });
        await sendBinaryFile(audioBlob, {
          name: `voice-${Date.now()}.${ext}`,
          mimeType: finalMime,
          category: 'audio',
          duration: elapsedSec,
        });
      };

      recorder.start(250);
      toggleRecordingUI(true);
    } catch (err) {
      stopRecordingStream();
      const isSecurityOrDenied =
        err && (err.name === 'NotAllowedError' || err.name === 'SecurityError' || err.name === 'PermissionDeniedError');
      if (isSecurityOrDenied && location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
        showToast(
          'تم حظر الميكروفون لأن الاتصال غير مشفر (HTTP). افتح الموقع عبر localhost أو HTTPS لتسجيل الصوت.',
          'warning',
          6000
        );
      } else {
        showToast('تعذر تشغيل الميكروفون. تأكد من منح صلاحية الوصول للصوت.', 'warning', 4500);
      }
    }
  }

  function stopRecordingStream() {
    if (state.recordTimerInterval) {
      clearInterval(state.recordTimerInterval);
      state.recordTimerInterval = null;
    }
    if (state.recordStream) {
      for (const track of state.recordStream.getTracks()) {
        track.stop();
      }
      state.recordStream = null;
    }
  }

  function toggleRecordingUI(active) {
    if (active) {
      el.normalComposer.classList.add('hidden');
      el.recordingBar.classList.remove('hidden');
      el.recordTimer.textContent = '00:00';
      state.recordTimerInterval = setInterval(() => {
        const secs = Math.floor((Date.now() - state.recordStartTime) / 1000);
        el.recordTimer.textContent = formatDuration(secs);
      }, 300);
    } else {
      el.recordingBar.classList.add('hidden');
      el.normalComposer.classList.remove('hidden');
    }
  }

  function finishVoiceRecording(cancel) {
    state.recordCancelled = cancel;
    if (state.mediaRecorder && state.mediaRecorder.state !== 'inactive') {
      state.mediaRecorder.stop();
    } else {
      stopRecordingStream();
      toggleRecordingUI(false);
    }
  }

  // ==================== Rendering UI ====================

  async function refreshSavedContacts() {
    state.savedContacts = await LocalDropDB.getContacts();
    renderSidebar();
  }

  function switchTab(tab) {
    closeProfileDrawer();
    state.activeTab = tab === 'nearby' ? 'nearby' : 'chats';

    el.chatsTabPanel.classList.toggle('hidden', state.activeTab !== 'chats');
    el.nearbyTabPanel.classList.toggle('hidden', state.activeTab !== 'nearby');

    el.navChatsBtn.classList.toggle('active', state.activeTab === 'chats');
    el.navNearbyBtn.classList.toggle('active', state.activeTab === 'nearby');
    el.navProfileBtn.classList.remove('active');
  }

  async function openProfileDrawer() {
    el.profileDrawer.classList.remove('hidden');
    el.navChatsBtn.classList.remove('active');
    el.navNearbyBtn.classList.remove('active');
    el.navProfileBtn.classList.add('active');
    if (el.currentServerUrlLabel) {
      el.currentServerUrlLabel.textContent = state.serverUrl || 'بحث تلقائي على الواي فاي';
    }
    await renderTrustedDevicesList();
  }

  function closeProfileDrawer() {
    el.profileDrawer.classList.add('hidden');
    el.navChatsBtn.classList.toggle('active', state.activeTab === 'chats');
    el.navNearbyBtn.classList.toggle('active', state.activeTab === 'nearby');
    el.navProfileBtn.classList.remove('active');
  }

  async function renderTrustedDevicesList() {
    const list = await LocalDropDB.getTrustedDevices();
    el.trustedCountBadge.textContent = String(list.length);
    el.trustedDevicesList.innerHTML = '';

    if (list.length === 0) {
      el.trustedDevicesList.innerHTML = '<div class="empty-mini-hint">لا توجد أجهزة موثوقة مضافة حالياً</div>';
      return;
    }

    for (const dev of list) {
      const item = document.createElement('div');
      item.className = 'trusted-item';
      item.innerHTML = `
        <div class="trusted-item-info">
          <strong>${escapeHtml(dev.name || dev.peerId)}</strong>
          <code>${escapeHtml(dev.peerId)}</code>
        </div>
        <button type="button" class="btn-mini danger">إلغاء الثقة</button>
      `;
      item.querySelector('button').addEventListener('click', async () => {
        await LocalDropDB.untrustDevice(dev.peerId);
        showToast(`تمت إزالة ${dev.name || dev.peerId} من الأجهزة الموثوقة`, 'info');
        await renderTrustedDevicesList();
        await updateActiveChatHeader();
      });
      el.trustedDevicesList.appendChild(item);
    }
  }

  function openManualConnectModal() {
    el.manualConnectModal.classList.remove('hidden');
    setTimeout(() => el.manualPeerIdInput.focus(), 60);
  }

  function closeManualConnectModal() {
    el.manualConnectModal.classList.add('hidden');
  }

  function renderSidebar() {
    const q = state.searchQuery.trim().toLowerCase();

    // 1. Nearby Online Peers (Tab 2: الأجهزة القريبة)
    const allOnline = Array.from(state.onlinePeers.values());
    el.onlineCountBadge.textContent = String(allOnline.length);
    el.onlineCountBadge.classList.toggle('hidden', allOnline.length === 0);

    const filteredOnline = q
      ? allOnline.filter(
          (p) =>
            (p.name || '').toLowerCase().includes(q) ||
            (p.deviceId || '').toLowerCase().includes(q)
        )
      : allOnline;

    el.onlinePeersList.innerHTML = '';

    if (filteredOnline.length === 0) {
      el.onlinePeersList.innerHTML = `
        <div class="empty-tab-card">
          <h3>${q ? 'لا توجد نتائج مطابقة' : 'لا توجد أجهزة أخرى على الواي فاي حالياً'}</h3>
          <p>${q ? 'جرّب البحث باسم آخر أو معرف جهاز مختلف.' : 'افتح تطبيق «ناقل» على جهازك الآخر المتصل بنفس الراوتر ليظهر هنا تلقائياً خلال ثوانٍ.'}</p>
        </div>
      `;
    } else {
      for (const peer of filteredOnline) {
        const session = state.sessions.get(peer.deviceId);
        const isConnected = session && session.state === 'connected';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `peer-item ${state.activePeerId === peer.deviceId ? 'active' : ''}`;
        btn.innerHTML = `
          <div class="peer-avatar-wrap">
            <div class="device-avatar nearby-avatar">${escapeHtml(getInitial(peer.name))}</div>
            <span class="peer-online-ring"></span>
          </div>
          <div class="peer-item-body">
            <div class="peer-item-top">
              <span class="peer-item-name">${escapeHtml(peer.name)}</span>
              ${isConnected ? '<span class="p2p-pill">متصل P2P</span>' : '<span class="peer-id-chip">' + escapeHtml(peer.deviceId) + '</span>'}
            </div>
            <div class="peer-item-sub">
              <span class="peer-item-preview">${isConnected ? 'قناة مباشرة مشفّرة وجاهزة' : 'اضغط لبدء محادثة ونقل مباشر'}</span>
            </div>
          </div>
        `;
        btn.addEventListener('click', async () => {
          if (state.pendingShare) {
            state.shareTargetPeerId = peer.deviceId;
          }
          await initiateConnection(peer.deviceId, peer.name);
          const s = state.sessions.get(peer.deviceId);
          if (state.pendingShare && s && s.state === 'connected') {
            await sendPendingShareToActivePeer();
          }
        });
        el.onlinePeersList.appendChild(btn);
      }
    }

    // 2. Active & Saved Chats ONLY (Tab 1: المحادثات)
    const totalUnread = state.savedContacts.reduce((acc, c) => acc + (c.unreadCount || 0), 0);
    el.chatsUnreadDot.textContent = totalUnread > 99 ? '99+' : String(totalUnread);
    el.chatsUnreadDot.classList.toggle('hidden', totalUnread === 0);
    document.title = totalUnread > 0
      ? `(${totalUnread}) ناقل (Naqil)`
      : 'ناقل (Naqil) — مراسلة ونقل ملفات محلي P2P';

    const filteredChats = q
      ? state.savedContacts.filter(
          (c) =>
            (c.name || '').toLowerCase().includes(q) ||
            (c.peerId || '').toLowerCase().includes(q) ||
            (c.lastMessage || '').toLowerCase().includes(q)
        )
      : state.savedContacts;

    el.savedChatsList.innerHTML = '';

    if (filteredChats.length === 0) {
      const emptyCard = document.createElement('div');
      emptyCard.className = 'empty-tab-card';
      if (q) {
        emptyCard.innerHTML = `
          <h3>لا توجد محادثات مطابقة</h3>
          <p>لم يتم العثور على رسائل أو أجهزة تطابق بحثك.</p>
        `;
      } else {
        emptyCard.innerHTML = `
          <h3>لا توجد محادثات نشطة بعد</h3>
          <p>ابدأ محادثة مشفّرة ومباشرة باختيار جهاز من «الأجهزة القريبة» أو بإدخال معرّف الجهاز.</p>
          <button type="button" class="btn-primary btn-sm">اكتشف الأجهزة القريبة</button>
        `;
        emptyCard.querySelector('button').addEventListener('click', () => switchTab('nearby'));
      }
      el.savedChatsList.appendChild(emptyCard);
    } else {
      for (const contact of filteredChats) {
        const isOnline = state.onlinePeers.has(contact.peerId);
        const session = state.sessions.get(contact.peerId);
        const isConnected = session && session.state === 'connected';
        const unreadCount = contact.unreadCount || 0;
        const hasUnread = unreadCount > 0;
        const unreadHtml = hasUnread
          ? `<span class="unread-badge">${unreadCount > 99 ? '99+' : unreadCount}</span>`
          : '';
        const p2pHtml = isConnected ? '<span class="p2p-pill">P2P</span>' : '';

        const previewTicks = contact.lastMessageSender === 'me'
          ? `<span class="preview-ticks">${renderTicksHtml(contact.lastMessageStatus || 'sent')}</span>`
          : '';

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `peer-item ${state.activePeerId === contact.peerId ? 'active' : ''} ${hasUnread ? 'has-unread' : ''}`;
        btn.innerHTML = `
          <div class="peer-avatar-wrap">
            <div class="device-avatar">${escapeHtml(getInitial(contact.name))}</div>
            <span class="peer-online-ring ${isOnline ? '' : 'offline'}"></span>
          </div>
          <div class="peer-item-body">
            <div class="peer-item-top">
              <span class="peer-item-name">${escapeHtml(contact.name || contact.peerId)}</span>
              <span class="peer-item-time ${hasUnread ? 'unread-time' : ''}">${contact.lastMessageTime ? formatTime(contact.lastMessageTime) : ''}</span>
            </div>
            <div class="peer-item-sub">
              <span class="peer-item-preview ${hasUnread ? 'unread-preview' : ''}">${previewTicks}${escapeHtml(contact.lastMessage || contact.peerId)}</span>
              <span class="peer-item-badges">${p2pHtml}${unreadHtml}</span>
            </div>
          </div>
        `;
        btn.addEventListener('click', async () => {
          if (state.pendingShare) {
            state.shareTargetPeerId = contact.peerId;
            await initiateConnection(contact.peerId, contact.name);
            const s = state.sessions.get(contact.peerId);
            if (s && s.state === 'connected') {
              await sendPendingShareToActivePeer();
            }
          } else {
            await openChat(contact.peerId);
          }
        });
        el.savedChatsList.appendChild(btn);
      }
    }
  }

  async function openChat(peerId, { autoConnect = true } = {}) {
    state.activePeerId = peerId;
    el.emptyState.classList.add('hidden');
    el.activeChatView.classList.remove('hidden');
    el.app.classList.add('mobile-chat-open');

    await LocalDropDB.resetUnread(peerId);
    await refreshSavedContacts();
    await updateActiveChatHeader();
    await renderMessages(peerId);
    await sendPendingReadReceipts(peerId);

    // Auto-initiate P2P as soon as the user enters the chat (silent auto-accept if trusted, or shows trust modal if new)
    if (autoConnect && state.wsConnected && state.onlinePeers.has(peerId)) {
      const session = state.sessions.get(peerId);
      if (!session || session.state === 'disconnected') {
        requestP2PConnection(peerId, resolvePeerDisplayName(peerId), { silent: false });
      }
    }
  }

  function closeMobileChat() {
    el.app.classList.remove('mobile-chat-open');
  }

  async function updateActiveChatHeader() {
    const peerId = state.activePeerId;
    if (!peerId) return;

    const name = resolvePeerDisplayName(peerId);
    el.chatPeerName.textContent = name;
    el.chatPeerAvatar.textContent = getInitial(name);
    el.chatPeerIdBadge.textContent = peerId;

    const session = state.sessions.get(peerId);
    const p2pState = session ? session.state : 'disconnected';

    if (p2pState === 'connected') {
      el.p2pStatusDot.className = 'status-dot online';
      el.p2pStatusText.textContent = 'متصل P2P مباشر';
      el.reconnectBtn.classList.add('hidden');
      el.offlineBanner.classList.add('hidden');
    } else if (p2pState === 'connecting') {
      el.p2pStatusDot.className = 'status-dot connecting';
      el.p2pStatusText.textContent = 'جاري إنشاء اتصال P2P...';
      el.reconnectBtn.classList.add('hidden');
      el.offlineBanner.classList.add('hidden');
    } else if (p2pState === 'requesting') {
      el.p2pStatusDot.className = 'status-dot connecting';
      el.p2pStatusText.textContent = 'بانتظار موافقة الجهاز الآخر...';
      el.reconnectBtn.classList.add('hidden');
      el.offlineBanner.classList.add('hidden');
    } else {
      el.p2pStatusDot.className = 'status-dot offline';
      el.p2pStatusText.textContent = state.onlinePeers.has(peerId) ? 'متاح على الشبكة (غير متصل P2P)' : 'غير متصل';
      el.reconnectBtn.classList.remove('hidden');
      el.offlineBanner.classList.remove('hidden');
    }

    const trusted = await LocalDropDB.isTrusted(peerId);
    el.trustToggleBtn.classList.toggle('trusted', trusted);
    el.trustToggleLabel.textContent = trusted ? 'موثوق' : 'غير موثوق';
    updatePendingShareUI();
  }

  async function renderMessages(peerId) {
    revokeActiveBlobUrls();
    el.messagesList.innerHTML = '';

    const messages = await LocalDropDB.getMessagesByPeer(peerId);
    if (messages.length === 0) {
      const notice = document.createElement('div');
      notice.className = 'chat-empty-notice';
      notice.textContent = 'جميع الرسائل والملفات تُنقل مباشرة P2P ولا تمر عبر الخادم. ابدأ بإرسال أول رسالة!';
      el.messagesList.appendChild(notice);
      return;
    }

    for (const msg of messages) {
      el.messagesList.appendChild(buildMessageRow(msg));
    }
    scrollToBottom();
  }

  function appendMessageBubble(msg) {
    const emptyNotice = el.messagesList.querySelector('.chat-empty-notice');
    if (emptyNotice) emptyNotice.remove();
    el.messagesList.appendChild(buildMessageRow(msg));
  }

  function renderLinkifiedText(container, text) {
    const str = String(text || '');
    const urlRegex = /((?:https?:\/\/|www\.)[^\s<>"']+)/gi;
    let lastIndex = 0;
    let match;

    while ((match = urlRegex.exec(str)) !== null) {
      if (match.index > lastIndex) {
        container.appendChild(document.createTextNode(str.slice(lastIndex, match.index)));
      }

      let rawUrl = match[0];
      let trailing = '';
      while (/[.,!?;:)\]]$/.test(rawUrl)) {
        trailing = rawUrl.slice(-1) + trailing;
        rawUrl = rawUrl.slice(0, -1);
      }

      const href = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
      const a = document.createElement('a');
      a.className = 'msg-link';
      a.href = href;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = rawUrl;
      if (isAndroidApk && window.AndroidBridge.openExternalUrl) {
        a.addEventListener('click', (e) => {
          e.preventDefault();
          window.AndroidBridge.openExternalUrl(href);
        });
      }
      container.appendChild(a);

      if (trailing) {
        container.appendChild(document.createTextNode(trailing));
      }
      lastIndex = match.index + match[0].length;
    }

    if (lastIndex < str.length) {
      container.appendChild(document.createTextNode(str.slice(lastIndex)));
    }
  }

  function buildMessageRow(msg) {
    const row = document.createElement('div');
    row.className = `msg-row ${msg.sender === 'me' ? 'me' : 'peer'}`;
    if (msg.id) row.dataset.msgId = msg.id;

    const bubble = document.createElement('div');
    bubble.className = 'msg-bubble';

    if (msg.type === 'text') {
      const textEl = document.createElement('div');
      textEl.className = 'msg-text';
      renderLinkifiedText(textEl, msg.text);
      bubble.appendChild(textEl);
    } else if (msg.type === 'image' && msg.blob) {
      const blobUrl = createTrackedBlobUrl(msg.blob);
      const wrap = document.createElement('div');
      wrap.className = 'msg-image-wrap';

      const img = document.createElement('img');
      img.className = 'msg-image';
      img.src = blobUrl;
      img.alt = msg.fileName || 'صورة';
      img.addEventListener('click', () => openLightbox(blobUrl, msg.fileName || 'image.png'));

      const actions = document.createElement('div');
      actions.className = 'msg-image-actions';

      const info = document.createElement('span');
      info.textContent = formatBytes(msg.fileSize || msg.blob.size);

      const dl = document.createElement('a');
      dl.className = 'btn-download-chip';
      dl.href = blobUrl;
      dl.download = msg.fileName || 'image.png';
      dl.textContent = 'تحميل';
      if (isAndroidApk) {
        dl.addEventListener('click', (e) => {
          e.preventDefault();
          downloadBlobNative(msg.blob, msg.fileName || 'image.png');
        });
      }

      actions.appendChild(info);
      actions.appendChild(dl);
      wrap.appendChild(img);
      wrap.appendChild(actions);
      bubble.appendChild(wrap);
    } else if (msg.type === 'audio' && msg.blob) {
      const blobUrl = createTrackedBlobUrl(msg.blob);
      const wrap = document.createElement('div');
      wrap.className = 'msg-audio-wrap';

      const head = document.createElement('div');
      head.className = 'msg-audio-head';
      head.innerHTML = `<span>رسالة صوتية</span><span dir="ltr">${formatDuration(msg.duration || 0)}</span>`;

      const audio = document.createElement('audio');
      audio.className = 'msg-audio-player';
      audio.controls = true;
      audio.preload = 'metadata';
      audio.src = blobUrl;

      wrap.appendChild(head);
      wrap.appendChild(audio);
      bubble.appendChild(wrap);
    } else if (msg.blob) {
      const blobUrl = createTrackedBlobUrl(msg.blob);
      const card = document.createElement('div');
      card.className = 'msg-file-card';

      card.innerHTML = `
        <div class="file-icon-box">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
            <polyline points="14 2 14 8 20 8"></polyline>
          </svg>
        </div>
        <div class="file-card-info">
          <div class="file-card-name">${escapeHtml(msg.fileName || 'ملف')}</div>
          <div class="file-card-size">${formatBytes(msg.fileSize || msg.blob.size)}</div>
        </div>
      `;

      const dl = document.createElement('a');
      dl.className = 'btn-download-chip';
      dl.href = blobUrl;
      dl.download = msg.fileName || 'file';
      dl.textContent = 'تنزيل';
      if (isAndroidApk) {
        dl.addEventListener('click', (e) => {
          e.preventDefault();
          downloadBlobNative(msg.blob, msg.fileName || 'file');
        });
      }

      card.appendChild(dl);
      bubble.appendChild(card);
    }

    const meta = document.createElement('div');
    meta.className = 'msg-meta';
    const timeSpan = document.createElement('span');
    timeSpan.textContent = formatTime(msg.timestamp);
    meta.appendChild(timeSpan);
    if (msg.sender === 'me') {
      meta.insertAdjacentHTML('beforeend', renderTicksHtml(msg.status || 'sent'));
    }
    bubble.appendChild(meta);

    row.appendChild(bubble);
    return row;
  }

  function createProgressBubble({ sender, name, totalSize, category, timestamp }) {
    const emptyNotice = el.messagesList.querySelector('.chat-empty-notice');
    if (emptyNotice) emptyNotice.remove();

    const row = document.createElement('div');
    row.className = `msg-row ${sender === 'me' ? 'me' : 'peer'}`;

    const label =
      sender === 'me'
        ? category === 'audio'
          ? 'جاري إرسال رسالة صوتية...'
          : `جاري إرسال: ${name}`
        : category === 'audio'
          ? 'جاري استلام رسالة صوتية...'
          : `جاري استلام: ${name}`;

    row.innerHTML = `
      <div class="msg-bubble">
        <div class="transfer-progress-box">
          <div class="transfer-progress-top">
            <span class="transfer-name">${escapeHtml(label)}</span>
            <span class="transfer-pct" dir="ltr">0%</span>
          </div>
          <div class="transfer-progress-bar">
            <div class="transfer-progress-fill"></div>
          </div>
          <div class="transfer-progress-sub" dir="ltr">0 B / ${formatBytes(totalSize)}</div>
        </div>
        <div class="msg-meta">${formatTime(timestamp)}</div>
      </div>
    `;

    const pctEl = row.querySelector('.transfer-pct');
    const fillEl = row.querySelector('.transfer-progress-fill');
    const subEl = row.querySelector('.transfer-progress-sub');

    return {
      row,
      update(done, total) {
        const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 100;
        pctEl.textContent = `${pct}%`;
        fillEl.style.width = `${pct}%`;
        subEl.textContent = `${formatBytes(done)} / ${formatBytes(total)}`;
      },
      fail(reason) {
        pctEl.textContent = 'فشل';
        fillEl.style.background = '#EF4444';
        subEl.textContent = reason;
      },
    };
  }

  function openLightbox(src, filename) {
    el.lightboxImg.src = src;
    el.lightboxFilename.textContent = filename || 'image';
    el.lightboxDownloadBtn.href = src;
    el.lightboxDownloadBtn.download = filename || 'image.png';
    el.imageLightbox.classList.remove('hidden');
  }

  function downloadBlobNative(blob, filename) {
    if (!isAndroidApk || !window.AndroidBridge.saveBase64File) return;
    const reader = new FileReader();
    reader.onloadend = () => {
      const dataUrl = String(reader.result || '');
      const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
      window.AndroidBridge.saveBase64File(filename, blob.type || 'application/octet-stream', base64);
    };
    reader.readAsDataURL(blob);
  }

  function updatePendingShareUI() {
    const share = state.pendingShare;
    if (!share) {
      el.shareBannerSidebar.classList.add('hidden');
      el.shareBannerChat.classList.add('hidden');
      return;
    }

    const fileCount = (share.files || []).length;
    let summary = '';
    if (fileCount === 1) {
      summary = `جاهز للنقل: ${share.files[0].name} (${formatBytes(share.files[0].size)})`;
    } else if (fileCount > 1) {
      const totalBytes = share.files.reduce((sum, f) => sum + (f.size || 0), 0);
      summary = `جاهز للنقل: ${fileCount} ملفات (${formatBytes(totalBytes)})`;
    } else if (share.text) {
      const snippet = share.text.length > 36 ? share.text.slice(0, 36) + '...' : share.text;
      summary = `نص جاهز للنقل: «${snippet}»`;
    }

    el.shareBannerTitle.textContent = summary || 'جاهز للنقل عبر ناقل';
    el.shareBannerSub.textContent = 'اختر جهازاً من القائمة لإرسال المحتوى فوراً';
    el.shareChatTitle.textContent = summary || 'ملفات مشارَكة جاهزة للإرسال';

    const session = state.activePeerId ? state.sessions.get(state.activePeerId) : null;
    const isConnected = session && session.state === 'connected';
    el.shareChatSub.textContent = isConnected
      ? 'اضغط «إرسال الآن» لنقلها مباشرة عبر P2P'
      : 'اضغط «اتصال P2P» أولاً ثم «إرسال الآن»';

    el.shareBannerSidebar.classList.remove('hidden');
    el.shareBannerChat.classList.remove('hidden');
  }

  function clearPendingShareState() {
    state.pendingShare = null;
    state.shareTargetPeerId = null;
    updatePendingShareUI();
    if (isAndroidApk && window.AndroidBridge.clearPendingShare) {
      window.AndroidBridge.clearPendingShare();
    }
  }

  function checkPendingAndroidShare() {
    if (!isAndroidApk || !window.AndroidBridge.getPendingShareJson) return;
    try {
      const raw = window.AndroidBridge.getPendingShareJson();
      const parsed = JSON.parse(raw || '{}');
      const files = Array.isArray(parsed.files) ? parsed.files : [];
      const text = String(parsed.text || '').trim();
      if (files.length === 0 && !text) return;

      state.pendingShare = { text, files };
      state.shareTargetPeerId = null;
      updatePendingShareUI();

      // Guide user straight to Nearby devices if not already inside a chat
      if (!el.app.classList.contains('mobile-chat-open')) {
        switchTab('nearby');
      }
      showToast('تم استلام الملفات للمشاركة — اختر الجهاز للإرسال', 'success', 4000);
    } catch (err) {
      console.warn('Share parse error:', err);
    }
  }

  async function sendPendingShareToActivePeer() {
    const share = state.pendingShare;
    if (!share) return;

    const session = ensureActiveDataChannel();
    if (!session) return;

    state.pendingShare = null;
    state.shareTargetPeerId = null;
    updatePendingShareUI();

    try {
      if (share.files && share.files.length > 0) {
        for (const f of share.files) {
          const res = await fetch(`/__shared/${encodeURIComponent(f.id)}`);
          if (!res.ok) throw new Error('Shared file unavailable');
          const blob = await res.blob();
          const mimeType = f.mimeType || blob.type || 'application/octet-stream';
          const isImage = mimeType.startsWith('image/');
          await sendBinaryFile(blob, {
            name: f.name || 'shared-file',
            mimeType,
            category: isImage ? 'image' : 'file',
          });
        }
      } else if (share.text) {
        await sendTextString(share.text);
      }
    } catch (err) {
      console.error('Send shared error:', err);
      showToast('حدث خطأ أثناء إرسال الملفات المشارَكة', 'warning');
    } finally {
      if (isAndroidApk && window.AndroidBridge.clearPendingShare) {
        window.AndroidBridge.clearPendingShare();
      }
    }
  }

  window.onAndroidShareReceived = function () {
    checkPendingAndroidShare();
  };

  function openServerConfigModal() {
    el.serverUrlInput.value = state.isPhoneHosting ? (state.phoneHostLanUrl || '') : (state.serverUrl || '');
    if (state.isPhoneHosting) {
      el.scanStatusHint.textContent = state.phoneHostLanUrl
        ? `هاتفك يعمل حالياً كمضيف للشبكة (${state.phoneHostLanUrl})`
        : 'هاتفك يعمل حالياً كمضيف للشبكة المحلية (بدون كمبيوتر)';
      el.scanStatusHint.classList.remove('hidden');
    } else {
      el.scanStatusHint.classList.add('hidden');
    }
    if (el.startPhoneHostBtn) {
      el.startPhoneHostBtn.classList.toggle('hidden', !canHostLocally);
    }
    el.serverConfigModal.classList.remove('hidden');
  }

  function closeServerConfigModal() {
    el.serverConfigModal.classList.add('hidden');
  }

  function stopHostElectionLoop() {
    if (state.hostElectionTimer) {
      clearInterval(state.hostElectionTimer);
      state.hostElectionTimer = null;
    }
  }

  function startHostElectionLoop() {
    stopHostElectionLoop();
    if (!canHostLocally || !window.AndroidBridge.probeBetterHost) return;
    state.hostElectionTimer = setInterval(() => {
      if (!state.isPhoneHosting || state.lanScanInFlight) return;
      if (state.onlinePeers.size > 0) return;
      try {
        window.AndroidBridge.probeBetterHost();
      } catch {}
    }, 5000);
  }

  function stopPhoneHostMode() {
    stopHostElectionLoop();
    state.isPhoneHosting = false;
    state.phoneHostLanUrl = '';
    if (canHostLocally && window.AndroidBridge.stopLocalHost) {
      try {
        window.AndroidBridge.stopLocalHost();
      } catch {}
    }
    if (isAndroidApk && el.openMobileQrBtn) {
      el.openMobileQrBtn.classList.add('hidden');
    }
  }

  function startPhoneHostMode({ silent = false } = {}) {
    if (!canHostLocally) return false;
    try {
      const raw = window.AndroidBridge.startLocalHost();
      const info = JSON.parse(raw || '{}');
      if (!info.running) {
        if (!silent) {
          showToast('تعذر تشغيل استضافة الشبكة على الهاتف', 'warning');
        }
        return false;
      }

      state.isPhoneHosting = true;
      state.phoneHostLanUrl = info.lanUrl || '';
      state.serverUrl = info.localUrl || 'http://127.0.0.1:3000';
      state.wsConsecutiveFailures = 0;

      if (el.currentServerUrlLabel) {
        el.currentServerUrlLabel.textContent = state.phoneHostLanUrl
          ? `هاتفك هو المضيف (${state.phoneHostLanUrl})`
          : 'هاتفك يستضيف الشبكة المحلية';
      }
      if (el.openMobileQrBtn) {
        el.openMobileQrBtn.classList.remove('hidden');
      }
      closeServerConfigModal();
      connectSignaling(true);
      if (!silent) {
        showToast('هاتفك يستضيف الشبكة الآن — افتح ناقل على هاتف صديقك للاتصال الفوري!', 'success', 4500);
      }
      return true;
    } catch (err) {
      console.warn('Phone host start error:', err);
      return false;
    }
  }

  function startAndroidLanScan({ autoHost = true, silent = false } = {}) {
    if (!isAndroidApk || !window.AndroidBridge.scanLanForServer) return;
    if (state.lanScanInFlight) return;
    state.lanScanInFlight = true;
    state.autoHostOnScanMiss = Boolean(autoHost);

    if (state.isPhoneHosting) {
      stopPhoneHostMode();
    }

    updateWsStatus('connecting', 'جاري البحث عن أجهزة ناقل على الواي فاي...');
    if (!silent) {
      el.scanStatusHint.textContent = 'جاري البحث السريع عن كمبيوتر أو هاتف مضيف على الواي فاي...';
      el.scanStatusHint.classList.remove('hidden');
    }
    window.AndroidBridge.scanLanForServer();
  }

  window.onLanServerFound = function (foundUrl) {
    state.lanScanInFlight = false;
    if (foundUrl) {
      stopPhoneHostMode();
      state.serverUrl = normalizeServerUrl(foundUrl);
      state.wsConsecutiveFailures = 0;
      localStorage.setItem(STORAGE_KEYS.SERVER_URL, state.serverUrl);
      el.serverUrlInput.value = state.serverUrl;
      if (el.currentServerUrlLabel) {
        el.currentServerUrlLabel.textContent = state.serverUrl;
      }
      el.scanStatusHint.textContent = `تم العثور على المضيف: ${state.serverUrl}`;
      el.scanStatusHint.classList.remove('hidden');
      closeServerConfigModal();
      showToast(`تم الاتصال التلقائي بشبكة ناقل (${state.serverUrl})`, 'success');
      connectSignaling(true);
    } else if (state.autoHostOnScanMiss && canHostLocally) {
      startPhoneHostMode({ silent: false });
    } else {
      el.scanStatusHint.textContent = 'لم يتم العثور على خادم شغال على الواي فاي. يمكنك تشغيل «استضافة الشبكة من هاتفي» أو إدخال الرابط يدوياً.';
      el.scanStatusHint.classList.remove('hidden');
      openServerConfigModal();
    }
  };

  window.onBetterHostFound = function (betterUrl) {
    if (!betterUrl || !state.isPhoneHosting || state.onlinePeers.size > 0) return;
    stopPhoneHostMode();
    state.serverUrl = normalizeServerUrl(betterUrl);
    state.wsConsecutiveFailures = 0;
    localStorage.setItem(STORAGE_KEYS.SERVER_URL, state.serverUrl);
    if (el.currentServerUrlLabel) {
      el.currentServerUrlLabel.textContent = state.serverUrl;
    }
    showToast(`تم الانضمام تلقائياً لمضيف الشبكة (${state.serverUrl})`, 'success');
    connectSignaling(true);
  };

  async function quickProbeServerHealth(baseUrl, timeoutMs = 1500) {
    if (!baseUrl) return false;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(`${baseUrl}/health`, { cache: 'no-store', signal: ctrl.signal });
      if (!res.ok) return false;
      const text = await res.text();
      return text.includes('Naqil') || text.includes('LocalDrop');
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  window.handleAndroidBack = function () {
    if (!el.imageLightbox.classList.contains('hidden')) {
      closeLightbox();
      return true;
    }
    if (!el.updateModal.classList.contains('hidden')) {
      closeUpdateModal();
      return true;
    }
    if (!el.manualConnectModal.classList.contains('hidden')) {
      closeManualConnectModal();
      return true;
    }
    if (!el.serverConfigModal.classList.contains('hidden')) {
      closeServerConfigModal();
      return true;
    }
    if (!el.mobileAppModal.classList.contains('hidden')) {
      closeMobileQrModal();
      return true;
    }
    if (el.app.classList.contains('mobile-chat-open')) {
      closeMobileChat();
      return true;
    }
    if (!el.profileDrawer.classList.contains('hidden')) {
      closeProfileDrawer();
      return true;
    }
    if (state.activeTab !== 'chats') {
      switchTab('chats');
      return true;
    }
    return false;
  };

  function closeLightbox() {
    el.imageLightbox.classList.add('hidden');
    el.lightboxImg.src = '';
  }

  function updateMobileQrDisplay(url) {
    el.mobileLanUrlText.textContent = url;
    el.mobileQrImg.src = `/api/qr?url=${encodeURIComponent(url)}`;
  }

  async function openMobileQrModal() {
    el.mobileAppModal.classList.remove('hidden');
    if (el.apkDownloadInModalBtn) {
      el.apkDownloadInModalBtn.classList.toggle('hidden', isAndroidApk);
    }
    try {
      const res = await fetch('/api/network-info');
      const data = await res.json();
      const urls = Array.isArray(data.lanUrls) ? data.lanUrls : [];
      el.lanInterfaceSelect.innerHTML = '';

      if (urls.length > 0) {
        for (const item of urls) {
          const opt = document.createElement('option');
          opt.value = item.url;
          opt.textContent = `${item.url} (${item.ifaceName})`;
          el.lanInterfaceSelect.appendChild(opt);
        }
        el.lanInterfaceSelect.classList.toggle('hidden', urls.length <= 1);
        updateMobileQrDisplay(urls[0].url);
      } else {
        el.lanInterfaceSelect.classList.add('hidden');
        updateMobileQrDisplay(location.origin);
      }
    } catch {
      el.lanInterfaceSelect.classList.add('hidden');
      updateMobileQrDisplay(location.origin);
    }
  }

  function openUpdateModal(info) {
    if (!info) return;
    el.updateOldVer.textContent = `v${APP_VERSION}`;
    el.updateNewVer.textContent = `v${info.version}`;
    el.updateNotesText.textContent = info.notes || 'يتوفر إصدار جديد بتحسينات وإصلاحات لتطبيق ناقل.';
    el.updateModal.classList.remove('hidden');
  }

  function closeUpdateModal() {
    el.updateModal.classList.add('hidden');
  }

  function triggerUpdateDownload() {
    const info = state.availableUpdate;
    if (!info) return;

    const ua = navigator.userAgent || '';
    const isIosNative = isAndroidApk && window.AndroidBridge.platform === 'ios';
    let targetUrl = info.pageUrl || 'https://adil499.github.io/naqil/';
    if (isIosNative) {
      targetUrl = info.ipaUrl || targetUrl;
    } else if (isAndroidApk || /Android/i.test(ua)) {
      targetUrl = info.apkUrl || targetUrl;
    } else if (/Windows/i.test(ua)) {
      targetUrl = info.exeUrl || targetUrl;
    }

    closeUpdateModal();

    if (isAndroidApk && window.AndroidBridge.openExternalUrl) {
      window.AndroidBridge.openExternalUrl(targetUrl);
      showToast('جاري تحميل التحديث — اضغط على الملف بعد اكتمال التحميل للتثبيت', 'success', 5000);
    } else {
      window.open(targetUrl, '_blank', 'noopener');
      showToast('بدأ تحميل الإصدار الجديد من ناقل', 'success');
    }
  }

  async function fetchRemoteVersionInfo() {
    const bust = Date.now();
    for (const baseUrl of UPDATE_MANIFEST_URLS) {
      try {
        const res = await fetch(`${baseUrl}?t=${bust}`, { cache: 'no-store' });
        if (!res.ok) continue;
        const data = await res.json();
        if (data && typeof data.versionCode === 'number' && data.version) {
          return data;
        }
      } catch {
        // try next fallback URL
      }
    }
    return null;
  }

  async function checkForUpdates({ silent = false } = {}) {
    if (!silent) {
      el.checkUpdatesLabel.textContent = 'جاري البحث عن تحديثات...';
      el.updateStatusHint.textContent = 'يتم التحقق من آخر إصدار على GitHub...';
    }

    const remote = await fetchRemoteVersionInfo();

    if (!remote) {
      if (!silent) {
        el.checkUpdatesLabel.textContent = 'البحث عن تحديثات';
        el.updateStatusHint.textContent = 'تعذر التحقق — تأكد من وجود اتصال بالإنترنت';
        showToast('تعذر الاتصال بخادم التحديثات. تأكد من اتصالك بالإنترنت.', 'warning');
      }
      return;
    }

    if (remote.versionCode > APP_VERSION_CODE) {
      state.availableUpdate = remote;
      el.settingsUpdateDot.classList.remove('hidden');
      el.updateBannerTitle.textContent = `تحديث جديد متوفر: الإصدار v${remote.version}`;
      el.updateBannerSub.textContent = remote.notes || 'اضغط للتحديث المباشر بدون مسح المحادثات';
      el.updateBanner.classList.remove('hidden');
      el.checkUpdatesLabel.textContent = `تحديث متوفر (v${remote.version})`;
      el.updateStatusHint.textContent = 'اضغط هنا لتنزيل الإصدار الأحدث';
      if (!silent) {
        openUpdateModal(remote);
      }
    } else {
      state.availableUpdate = null;
      el.settingsUpdateDot.classList.add('hidden');
      el.updateBanner.classList.add('hidden');
      el.checkUpdatesLabel.textContent = 'البحث عن تحديثات';
      el.updateStatusHint.textContent = `تطبيقك محدّث لآخر إصدار (v${APP_VERSION})`;
      if (!silent) {
        showToast(`أنت تستخدم أحدث إصدار من ناقل (v${APP_VERSION})`, 'success');
      }
    }
  }

  function closeMobileQrModal() {
    el.mobileAppModal.classList.add('hidden');
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // ==================== Composer & File Pickers ====================

  function autoResizeTextarea() {
    el.messageInput.style.height = 'auto';
    el.messageInput.style.height = `${Math.min(el.messageInput.scrollHeight, 120)}px`;
  }

  function updateComposerActionButton() {
    const hasText = el.messageInput.value.trim().length > 0;
    el.sendBtn.classList.toggle('hidden', !hasText);
    el.recordBtn.classList.toggle('hidden', hasText);
  }

  async function handleFilesSelected(files) {
    if (!files || files.length === 0) return;
    for (const file of files) {
      const isImage = file.type && file.type.startsWith('image/');
      await sendBinaryFile(file, {
        name: file.name,
        mimeType: file.type || 'application/octet-stream',
        category: isImage ? 'image' : 'file',
      });
    }
  }

  // ==================== Event Bindings & PWA ====================

  function bindEvents() {
    // Tabs & Profile Drawer
    el.navChatsBtn.addEventListener('click', () => switchTab('chats'));
    el.navNearbyBtn.addEventListener('click', () => switchTab('nearby'));
    el.navProfileBtn.addEventListener('click', openProfileDrawer);
    el.openProfileBtn.addEventListener('click', openProfileDrawer);
    el.closeProfileBtn.addEventListener('click', closeProfileDrawer);

    // Send read receipts whenever user switches back to this window/tab while inside a chat
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && state.activePeerId) {
        LocalDropDB.resetUnread(state.activePeerId).then(refreshSavedContacts);
        sendPendingReadReceipts(state.activePeerId);
      }
    });
    window.addEventListener('focus', () => {
      if (state.activePeerId) {
        LocalDropDB.resetUnread(state.activePeerId).then(refreshSavedContacts);
        sendPendingReadReceipts(state.activePeerId);
      }
    });

    // App Update controls
    el.checkUpdatesBtn.addEventListener('click', () => {
      if (state.availableUpdate) {
        openUpdateModal(state.availableUpdate);
      } else {
        checkForUpdates({ silent: false });
      }
    });
    el.openUpdateModalFromBannerBtn.addEventListener('click', () => openUpdateModal(state.availableUpdate));
    el.closeUpdateModalBtn.addEventListener('click', closeUpdateModal);
    el.dismissUpdateBtn.addEventListener('click', closeUpdateModal);
    el.downloadUpdateNowBtn.addEventListener('click', triggerUpdateDownload);
    el.updateModal.addEventListener('click', (e) => {
      if (e.target === el.updateModal) closeUpdateModal();
    });

    // Pending Share Banner controls
    el.cancelShareSidebarBtn.addEventListener('click', clearPendingShareState);
    el.cancelShareChatBtn.addEventListener('click', clearPendingShareState);
    el.sendShareNowBtn.addEventListener('click', sendPendingShareToActivePeer);

    // Search filter
    el.searchInput.addEventListener('input', () => {
      state.searchQuery = el.searchInput.value;
      renderSidebar();
    });

    // Manual ID Connect Modal
    el.openManualConnectBtn.addEventListener('click', openManualConnectModal);
    el.nearbyManualConnectBtn.addEventListener('click', openManualConnectModal);
    el.closeManualConnectBtn.addEventListener('click', closeManualConnectModal);
    el.manualConnectModal.addEventListener('click', (e) => {
      if (e.target === el.manualConnectModal) closeManualConnectModal();
    });

    el.saveNameBtn.addEventListener('click', saveDeviceName);
    el.myNameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        saveDeviceName();
        el.myNameInput.blur();
      }
    });

    el.copyIdBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(state.myId);
        showToast(`تم نسخ المعرف: ${state.myId}`, 'success');
      } catch {
        showToast(`معرفك هو: ${state.myId}`, 'info');
      }
    });

    el.manualConnectForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const rawId = el.manualPeerIdInput.value.trim().toUpperCase();
      if (!rawId) return;
      if (rawId === state.myId) {
        showToast('لا يمكنك الاتصال بنفس جهازك', 'warning');
        return;
      }
      if (!state.wsConnected) {
        showToast('غير متصل بخادم الإشارة', 'warning');
        return;
      }
      sendSignal({ type: 'lookup-peer', targetId: rawId });
      el.manualPeerIdInput.value = '';
      closeManualConnectModal();
    });

    el.backToSidebarBtn.addEventListener('click', closeMobileChat);

    el.reconnectBtn.addEventListener('click', () => {
      if (state.activePeerId) {
        initiateConnection(state.activePeerId, resolvePeerDisplayName(state.activePeerId));
      }
    });

    el.trustToggleBtn.addEventListener('click', async () => {
      const peerId = state.activePeerId;
      if (!peerId) return;
      const trusted = await LocalDropDB.isTrusted(peerId);
      if (trusted) {
        await LocalDropDB.untrustDevice(peerId);
        showToast('تمت إزالة الجهاز من الأجهزة الموثوقة', 'info');
      } else {
        await LocalDropDB.trustDevice(peerId, resolvePeerDisplayName(peerId));
        showToast('تمت إضافة الجهاز إلى الأجهزة الموثوقة دائماً', 'success');
      }
      await updateActiveChatHeader();
    });

    el.deleteChatBtn.addEventListener('click', async () => {
      const peerId = state.activePeerId;
      if (!peerId) return;
      const name = resolvePeerDisplayName(peerId);
      if (!confirm(`هل تريد حذف سجل المحادثة مع "${name}"؟`)) return;

      await LocalDropDB.deleteChat(peerId);
      revokeActiveBlobUrls();
      state.activePeerId = null;
      el.activeChatView.classList.add('hidden');
      el.emptyState.classList.remove('hidden');
      closeMobileChat();
      await refreshSavedContacts();
      showToast('تم حذف سجل المحادثة', 'info');
    });

    el.messageInput.addEventListener('input', () => {
      autoResizeTextarea();
      updateComposerActionButton();
    });

    el.messageInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendTextMessage();
      }
    });

    el.sendBtn.addEventListener('click', sendTextMessage);

    el.attachImageBtn.addEventListener('click', () => el.imageInput.click());
    el.attachFileBtn.addEventListener('click', () => el.fileInput.click());

    el.imageInput.addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      e.target.value = '';
      await handleFilesSelected(files);
    });

    el.fileInput.addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      e.target.value = '';
      await handleFilesSelected(files);
    });

    // Drag and Drop onto chat
    let dragCounter = 0;
    el.messagesContainer.addEventListener('dragenter', (e) => {
      e.preventDefault();
      dragCounter++;
      el.dropZoneOverlay.classList.remove('hidden');
    });
    el.messagesContainer.addEventListener('dragover', (e) => {
      e.preventDefault();
    });
    el.messagesContainer.addEventListener('dragleave', () => {
      dragCounter = Math.max(0, dragCounter - 1);
      if (dragCounter === 0) {
        el.dropZoneOverlay.classList.add('hidden');
      }
    });
    el.messagesContainer.addEventListener('drop', async (e) => {
      e.preventDefault();
      dragCounter = 0;
      el.dropZoneOverlay.classList.add('hidden');
      const files = Array.from(e.dataTransfer?.files || []);
      await handleFilesSelected(files);
    });

    // Voice Recording
    el.recordBtn.addEventListener('click', startVoiceRecording);
    el.cancelRecordBtn.addEventListener('click', () => finishVoiceRecording(true));
    el.sendRecordBtn.addEventListener('click', () => finishVoiceRecording(false));

    // Incoming Request Modal
    el.acceptConnectBtn.addEventListener('click', () => handleModalDecision(true));
    el.rejectConnectBtn.addEventListener('click', () => handleModalDecision(false));

    // Lightbox
    el.lightboxCloseBtn.addEventListener('click', closeLightbox);
    el.lightboxDownloadBtn.addEventListener('click', async (e) => {
      if (!isAndroidApk) return;
      e.preventDefault();
      try {
        const res = await fetch(el.lightboxImg.src);
        const blob = await res.blob();
        downloadBlobNative(blob, el.lightboxFilename.textContent || 'image.png');
      } catch {
        showToast('تعذر حفظ الصورة', 'warning');
      }
    });
    el.imageLightbox.addEventListener('click', (e) => {
      if (e.target === el.imageLightbox || e.target.classList.contains('lightbox-content')) {
        closeLightbox();
      }
    });

    // Mobile QR Pairing Modal
    el.openMobileQrBtn.addEventListener('click', openMobileQrModal);
    el.closeMobileQrBtn.addEventListener('click', closeMobileQrModal);
    el.mobileAppModal.addEventListener('click', (e) => {
      if (e.target === el.mobileAppModal) closeMobileQrModal();
    });
    el.lanInterfaceSelect.addEventListener('change', () => {
      if (el.lanInterfaceSelect.value) {
        updateMobileQrDisplay(el.lanInterfaceSelect.value);
      }
    });
    el.copyLanUrlBtn.addEventListener('click', async () => {
      const url = el.mobileLanUrlText.textContent.trim();
      try {
        await navigator.clipboard.writeText(url);
        showToast('تم نسخ رابط الجوال', 'success');
      } catch {
        showToast(url, 'info');
      }
    });

    // Android APK Server Config Modal
    el.openServerConfigBtn.addEventListener('click', openServerConfigModal);
    el.closeServerConfigBtn.addEventListener('click', closeServerConfigModal);
    el.serverConfigModal.addEventListener('click', (e) => {
      if (e.target === el.serverConfigModal) closeServerConfigModal();
    });
    el.saveServerUrlBtn.addEventListener('click', () => {
      const cleaned = normalizeServerUrl(el.serverUrlInput.value);
      if (!cleaned) {
        showToast('يرجى إدخال رابط الخادم (مثال: http://192.168.1.6:3000)', 'warning');
        return;
      }
      stopPhoneHostMode();
      state.serverUrl = cleaned;
      state.wsConsecutiveFailures = 0;
      localStorage.setItem(STORAGE_KEYS.SERVER_URL, cleaned);
      if (el.currentServerUrlLabel) {
        el.currentServerUrlLabel.textContent = cleaned;
      }
      closeServerConfigModal();
      connectSignaling(true);
    });
    el.autoScanServerBtn.addEventListener('click', () => startAndroidLanScan({ autoHost: true, silent: false }));
    if (el.startPhoneHostBtn) {
      el.startPhoneHostBtn.addEventListener('click', () => startPhoneHostMode({ silent: false }));
    }

    window.addEventListener('online', () => {
      if (isAndroidApk && !state.wsConnected && !state.lanScanInFlight) {
        startAndroidLanScan({ autoHost: true, silent: true });
      }
    });

    // PWA Install Prompt
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      state.deferredInstallPrompt = e;
      el.installPwaBtn.classList.remove('hidden');
    });

    el.installPwaBtn.addEventListener('click', async () => {
      if (!state.deferredInstallPrompt) return;
      state.deferredInstallPrompt.prompt();
      await state.deferredInstallPrompt.userChoice;
      state.deferredInstallPrompt = null;
      el.installPwaBtn.classList.add('hidden');
    });
  }

  function registerServiceWorker() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch((err) => {
        console.warn('SW registration failed:', err);
      });
    }
  }

  // ==================== Bootstrap ====================

  async function init() {
    loadIdentity();
    if (el.currentVersionPill) {
      el.currentVersionPill.textContent = `v${APP_VERSION}`;
    }
    renderSidebar();
    await LocalDropDB.init();
    await refreshSavedContacts();
    bindEvents();
    refineAutoDeviceName();

    // Silent background update check after startup (does not affect LAN speed)
    setTimeout(() => checkForUpdates({ silent: true }), 2500);

    if (isAndroidApk) {
      el.openServerConfigBtn.classList.remove('hidden');
      el.openMobileQrBtn.classList.add('hidden');
      const savedUrl = normalizeServerUrl(localStorage.getItem(STORAGE_KEYS.SERVER_URL) || '');
      state.serverUrl = savedUrl;
      if (el.currentServerUrlLabel) {
        el.currentServerUrlLabel.textContent = savedUrl || 'بحث تلقائي أو استضافة من هاتفك';
      }
      checkPendingAndroidShare();

      if (savedUrl && !savedUrl.includes('127.0.0.1') && !savedUrl.includes('localhost')) {
        updateWsStatus('connecting', 'جاري التحقق من الشبكة المحلية...');
        const reachable = await quickProbeServerHealth(savedUrl, 1500);
        if (reachable) {
          connectSignaling();
        } else {
          updateWsStatus('connecting', 'تغيّرت الشبكة — جاري البحث التلقائي عن مضيف...');
          startAndroidLanScan({ autoHost: true, silent: true });
        }
      } else {
        updateWsStatus('connecting', 'جاري البحث عن أجهزة ناقل على الواي فاي...');
        startAndroidLanScan({ autoHost: true, silent: true });
      }
    } else {
      registerServiceWorker();
      connectSignaling();
    }
  }

  init();
})();
