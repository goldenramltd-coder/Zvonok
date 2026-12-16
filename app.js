'use strict';
const $ = id => document.getElementById(id);
const setStatus = (message, ready = false) => {
  $('status').textContent = message;
  $('statusBox').classList.toggle('ready', ready);
};
const load = key => { try { return localStorage.getItem(key); } catch { return null; } };
const save = (key, value) => { try { localStorage.setItem(key, value); } catch {} };
const CONFIG = window.ZvonokConfig || {};
const contacts = loadContacts();
let identity = null;
let pendingInvite = parseInvite(location.hash);
let turnAvailable = false;
let peer = null;
let peerConnecting = false;
let session = null;
const pendingConnections = new Map();
function showScreen(name) {
  for (const id of ['home', 'incoming', 'talk']) $(id).hidden = id !== name;
}
function makeCode() {
  const alphabet = 'abcdefghijkmnpqrstuvwxyz23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, b => alphabet[b % alphabet.length]).join('').match(/.{4}/g).join('-');
}
function cleanCode(value) {
  const text = String(value || '').trim();
  const hashPart = text.includes('#') ? text.slice(text.lastIndexOf('#') + 1) : text;
  return hashPart.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12).match(/.{1,4}/g)?.join('-') || '';
}

const myId = load('myId') || makeCode();
save('myId', myId);
$('myCode').textContent = myId;
$('friendInput').value = pendingInvite?.id || cleanCode(location.hash.slice(1) || load('friendId') || '');
$('contactCode').value = pendingInvite?.id || '';
if (pendingInvite) $('contactHint').textContent = 'Приглашение содержит открытый ключ собеседника.';
renderContacts();

function loadContacts() {
  const raw = load('contacts');
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error('Список контактов повреждён');
    return parsed.filter(item => item && typeof item.id === 'string' &&
      typeof item.name === 'string' && /^[a-z0-9-]{14}$/i.test(item.id))
      .map(item => ({id:item.id, name:item.name.slice(0, 60), publicKey:normalizePublicKey(item.publicKey)}));
  } catch (error) {
    console.warn('Не удалось прочитать контакты:', error);
    return [];
  }
}
function persistContacts() {
  try {
    localStorage.setItem('contacts', JSON.stringify(contacts));
  } catch (error) {
    throw new Error('Не удалось сохранить контакты в этом браузере.', {cause:error});
  }
}
function normalizePublicKey(key) {
  if (!key || key.kty !== 'EC' || key.crv !== 'P-256' ||
      typeof key.x !== 'string' || typeof key.y !== 'string') return null;
  return {kty:key.kty, crv:key.crv, x:key.x, y:key.y};
}
function samePublicKey(first, second) {
  const a = normalizePublicKey(first);
  const b = normalizePublicKey(second);
  return !!a && !!b && a.kty === b.kty && a.crv === b.crv && a.x === b.x && a.y === b.y;
}
function parseInvite(hash) {
  const match = String(hash || '').match(/^#invite=([A-Za-z0-9_-]+)$/);
  if (!match) return null;
  try {
    const base64 = match[1].replace(/-/g, '+').replace(/_/g, '/');
    const bytes = Uint8Array.from(atob(base64), character => character.charCodeAt(0));
    const invite = JSON.parse(new TextDecoder().decode(bytes));
    if (invite.version !== 1 || !/^[a-z0-9-]{14}$/i.test(invite.id) ||
        !normalizePublicKey(invite.publicKey)) return null;
    return {id:cleanCode(invite.id), publicKey:normalizePublicKey(invite.publicKey)};
  } catch (error) {
    console.warn('Приглашение не распознано:', error);
    return null;
  }
}
function contactFor(id) {
  return contacts.find(contact => contact.id === id) || null;
}
function hasTrustedKey(id) {
  return !!contactFor(id)?.publicKey;
}
function canUseCallAudio(s) {
  return !!s.voiceAllowed;
}
function contactName(id) {
  return contactFor(id)?.name || id;
}
function renderContacts() {
  const list = $('contactList');
  list.replaceChildren();
  if (!contacts.length) {
    const empty = document.createElement('p');
    empty.className = 'hint';
    empty.textContent = 'Сохранённых контактов пока нет.';
    list.append(empty);
    return;
  }
  for (const contact of contacts) {
    const row = document.createElement('div');
    row.className = 'contact-row';
    const details = document.createElement('div');
    const name = document.createElement('strong');
    name.textContent = contact.name;
    const code = document.createElement('small');
    code.textContent = `${contact.id} · ${contact.publicKey ? 'ключ сохранён' : 'ключ не проверен'}`;
    details.append(name, code);
    const call = document.createElement('button');
    call.className = 'btn btn-small btn-secondary';
    call.type = 'button';
    call.textContent = 'Позвонить';
    call.addEventListener('click', () => {
      $('friendInput').value = contact.id;
      $('callBtn').click();
    });
    const remove = document.createElement('button');
    remove.className = 'btn btn-small btn-danger';
    remove.type = 'button';
    remove.textContent = 'Удалить';
    remove.setAttribute('aria-label', `Удалить контакт ${contact.name}`);
    remove.addEventListener('click', () => {
      const index = contacts.indexOf(contact);
      contacts.splice(index, 1);
      try {
        persistContacts();
        renderContacts();
        $('contactHint').textContent = 'Контакт удалён.';
      } catch (error) {
        contacts.splice(index, 0, contact);
        $('contactHint').textContent = error.message;
      }
    });
    row.append(details, call, remove);
    list.append(row);
  }
}
function addContact(id, name, publicKey) {
  const normalizedId = cleanCode(id);
  const normalizedKey = publicKey ? normalizePublicKey(publicKey) : null;
  if (normalizedId.length !== 14 || !String(name).trim()) {
    throw new Error('Укажи имя и корректный личный код.');
  }
  if (publicKey && !normalizedKey) throw new Error('Открытый ключ приглашения некорректен.');
  const existing = contactFor(normalizedId);
  if (existing?.publicKey && normalizedKey && !samePublicKey(existing.publicKey, normalizedKey)) {
    throw new Error('У этого контакта уже сохранён другой ключ. Не заменяй его без повторной сверки.');
  }
  const next = existing || {id:normalizedId, name:String(name).trim(), publicKey:null};
  const previous = existing ? {name:existing.name, publicKey:existing.publicKey} : null;
  next.name = String(name).trim().slice(0, 60);
  if (normalizedKey) next.publicKey = normalizedKey;
  if (!existing) contacts.push(next);
  try {
    persistContacts();
  } catch (error) {
    if (!existing) contacts.pop();
    else Object.assign(existing, previous);
    throw error;
  }
  renderContacts();
  return next;
}
function openIdentityDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('zvonok-identity', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('identity');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Не удалось открыть хранилище ключа.'));
  });
}
function identityRequest(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Ошибка хранилища ключа.'));
  });
}
async function loadIdentity() {
  const db = await openIdentityDatabase();
  try {
    let keyPair = await identityRequest(db.transaction('identity', 'readonly').objectStore('identity').get('main'));
    if (!keyPair) {
      keyPair = await crypto.subtle.generateKey({name:'ECDSA', namedCurve:'P-256'}, false, ['sign', 'verify']);
      const transaction = db.transaction('identity', 'readwrite');
      transaction.objectStore('identity').put(keyPair, 'main');
      await new Promise((resolve, reject) => {
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error || new Error('Не удалось сохранить ключ.'));
        transaction.onabort = () => reject(transaction.error || new Error('Сохранение ключа отменено.'));
      });
    }
    const publicKey = normalizePublicKey(await crypto.subtle.exportKey('jwk', keyPair.publicKey));
    if (!publicKey) throw new Error('Не удалось подготовить открытый ключ.');
    return {keyPair, publicKey};
  } finally {
    db.close();
  }
}
function encodeBase64Url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}
function decodeBase64Url(value) {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(base64), character => character.charCodeAt(0));
}
function randomNonce() {
  return encodeBase64Url(crypto.getRandomValues(new Uint8Array(24)));
}
function identityProofText(from, to, nonce, challenge) {
  return [from, to, nonce, challenge].join('\n');
}
async function keyFingerprint(publicKey) {
  const material = new TextEncoder().encode(JSON.stringify(normalizePublicKey(publicKey)));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', material));
  return Array.from(digest.slice(0, 16), byte => byte.toString(16).padStart(2, '0').toUpperCase())
    .join('').match(/.{1,4}/g).join('-');
}

// Ненавязчивые сигналы создаются через Web Audio API, без внешних аудиофайлов.
let toneContext = null;
let toneTimer = null;
function playToneBurst(kind) {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return;
  try {
    toneContext ||= new AudioCtx();
    if (toneContext.state === 'suspended') toneContext.resume().catch(() => {});
    const ctx = toneContext;
    const now = ctx.currentTime;
    const notes = kind === 'incoming' ? [660, 880] : [440, 480];
    const duration = kind === 'incoming' ? 0.22 : 1.35;
    notes.forEach((frequency, index) => {
      const start = now + (kind === 'incoming' ? index * 0.28 : 0);
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(kind === 'incoming' ? 0.045 : 0.025, start + 0.025);
      gain.gain.setValueAtTime(kind === 'incoming' ? 0.045 : 0.025, start + duration - 0.05);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
      osc.connect(gain); gain.connect(ctx.destination);
      osc.start(start); osc.stop(start + duration + 0.02);
    });
  } catch (error) { console.warn('Звуковой сигнал:', error); }
}
document.addEventListener('pointerdown', () => {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return;
  try { toneContext ||= new AudioCtx(); if (toneContext.state === 'suspended') toneContext.resume().catch(() => {}); } catch {}
}, {once:true});
function startTone(kind) {
  stopTone();
  playToneBurst(kind);
  toneTimer = setInterval(() => playToneBurst(kind), kind === 'incoming' ? 3200 : 4000);
}
function stopTone() {
  if (toneTimer) clearInterval(toneTimer);
  toneTimer = null;
}
async function notifyIncomingCall(s) {
  if (navigator.vibrate) navigator.vibrate([250, 120, 250]);
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    const registration = 'serviceWorker' in navigator
      ? await navigator.serviceWorker.ready
      : null;
    if (registration && session === s) {
      await registration.showNotification('Входящий звонок', {
        body:`Звонит ${contactName(s.peerId)}`,
        tag:`zvonok-call-${s.peerId}`,
        data:{url:`./#${s.peerId}`}
      });
    }
  } catch (error) {
    console.warn('Локальное уведомление:', error);
  }
}
function stopIncomingAlert(s) {
  if (navigator.vibrate) navigator.vibrate(0);
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.getRegistration().then(registration =>
      registration?.getNotifications({tag:`zvonok-call-${s.peerId}`})
    ).then(notifications => notifications?.forEach(notification => notification.close()))
      .catch(error => console.warn('Закрытие уведомления:', error));
  }
}
async function requestWakeLock(s) {
  if (!navigator.wakeLock || document.hidden || session !== s || !s.connected ||
      s.wakeLock || s.wakeLockPending) return;
  s.wakeLockPending = true;
  try {
    const lock = await navigator.wakeLock.request('screen');
    if (session !== s || document.hidden) {
      await lock.release();
      return;
    }
    s.wakeLock = lock;
    s.wakeLock.addEventListener('release', () => { s.wakeLock = null; }, {once:true});
  } catch (error) {
    console.warn('Wake Lock:', error);
  } finally {
    s.wakeLockPending = false;
  }
}
async function releaseWakeLock(s) {
  if (!s.wakeLock) return;
  const lock = s.wakeLock;
  s.wakeLock = null;
  await lock.release();
}
function createInviteUrl() {
  if (!identity) throw new Error('Личный ключ ещё не готов.');
  const bytes = new TextEncoder().encode(JSON.stringify({
    version:1,
    id:myId,
    publicKey:identity.publicKey
  }));
  return `${location.origin}${location.pathname}#invite=${encodeBase64Url(bytes)}`;
}
function inviteFromInput(value) {
  const trimmed = String(value || '').trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed, location.href);
    return parseInvite(url.hash);
  } catch {
    return parseInvite(trimmed);
  }
}
function publicKeyBytes(value) {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(padded), character => character.charCodeAt(0));
}
async function registerPush() {
  const endpointText = CONFIG.pushSubscribeUrl;
  if (!('Notification' in window)) throw new Error('Уведомления не поддерживаются этим браузером.');
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    $('pushStatus').textContent = 'Разрешение на уведомления не выдано.';
    return;
  }
  if (!endpointText || !CONFIG.pushVapidPublicKey) {
    $('pushStatus').textContent = 'Локальные уведомления включены. Для push при закрытом приложении настройте backend.';
    return;
  }
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    throw new Error('Push-уведомления не поддерживаются этим браузером.');
  }
  const endpoint = new URL(endpointText, location.origin);
  if (endpoint.origin !== location.origin) throw new Error('Push endpoint должен быть на том же origin.');
  const registration = await navigator.serviceWorker.ready;
  let subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly:true,
      applicationServerKey:publicKeyBytes(CONFIG.pushVapidPublicKey)
    });
  }
  const response = await fetch(endpoint, {
    method:'POST',
    headers:{'Content-Type':'application/json'},
    credentials:'same-origin',
    body:JSON.stringify({peerId:myId, subscription:subscription.toJSON()})
  });
  if (!response.ok) throw new Error(`Push registration failed (${response.status}).`);
  $('pushStatus').textContent = 'Push-подписка сохранена на сервере.';
}
async function sendPushCall(peerId) {
  if (!CONFIG.pushCallUrl) return;
  const endpoint = new URL(CONFIG.pushCallUrl, location.origin);
  if (endpoint.origin !== location.origin) throw new Error('Push call endpoint должен быть на том же origin.');
  const response = await fetch(endpoint, {
    method:'POST',
    headers:{'Content-Type':'application/json'},
    credentials:'same-origin',
    body:JSON.stringify({from:myId, to:peerId})
  });
  if (!response.ok) throw new Error(`Push notification request failed (${response.status}).`);
}
function updateMicUI(enabled) {
  $('micStatusText').textContent = enabled ? 'Микрофон включён' : 'Микрофон выключен';
  $('micStatus').classList.toggle('on', enabled);
  $('muteBtn').classList.toggle('on', enabled);
  $('muteBtn').classList.toggle('off', !enabled);
  $('muteBtn').textContent = enabled ? 'Выключить микрофон' : 'Включить микрофон';
  $('muteBtn').setAttribute('aria-pressed', String(enabled));
}
async function copyPersonalCode() {
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(myId);
    else {
      const field = document.createElement('textarea');
      field.value = myId; field.style.position = 'fixed'; field.style.opacity = '0';
      document.body.append(field); field.select();
      const ok = document.execCommand('copy'); field.remove();
      if (!ok) throw new Error('copy failed');
    }
    $('codeCopyHint').textContent = 'Код скопирован';
    setTimeout(() => { $('codeCopyHint').textContent = 'Нажми на код, чтобы скопировать'; }, 1800);
  } catch {
    $('codeCopyHint').textContent = 'Не удалось скопировать. Выдели код вручную.';
  }
}

async function getIceServers() {
  const iceServers = [
    {urls:['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302']}
  ];
  turnAvailable = false;
  if (!CONFIG.turnCredentialsUrl) return iceServers;
  const endpoint = new URL(CONFIG.turnCredentialsUrl, location.origin);
  if (endpoint.origin !== location.origin) {
    throw new Error('TURN credentials endpoint must use the application origin.');
  }
  const response = await fetch(endpoint, {cache:'no-store', credentials:'same-origin'});
  if (!response.ok) throw new Error(`TURN credentials request failed (${response.status}).`);
  const payload = await response.json();
  if (!Array.isArray(payload.iceServers)) throw new Error('TURN endpoint returned an invalid response.');
  const validServers = payload.iceServers.length > 0 && payload.iceServers.every(server => {
    const urls = Array.isArray(server?.urls) ? server.urls : [server?.urls];
    return urls.length > 0 && urls.every(url => typeof url === 'string' && /^(stun|stuns|turn|turns):/i.test(url));
  });
  if (!validServers) throw new Error('TURN endpoint returned an invalid ICE server.');
  const customServers = payload.iceServers;
  turnAvailable = customServers.some(server =>
    (Array.isArray(server.urls) ? server.urls : [server.urls]).some(url => /^turns?:/i.test(url))
  );
  return iceServers.concat(customServers);
}
async function connectServer() {
  if (typeof Peer === 'undefined') {
    setStatus('Не загрузилась библиотека звонков. Проверь интернет.');
    return;
  }
  if (peer && !peer.destroyed) return;
  if (peerConnecting) return;
  peerConnecting = true;
  let iceServers;
  try {
    iceServers = await getIceServers();
  } catch (error) {
    peerConnecting = false;
    console.warn('TURN configuration:', error);
    setStatus('Не удалось получить TURN-настройки. Проверь сервер конфигурации.');
    throw error;
  }
  try {
    peer = new Peer(myId, {
      config: {
        iceServers,
        sdpSemantics: 'unified-plan'
      },
      debug: 2
    });
  } catch (error) {
    peerConnecting = false;
    throw error;
  }
  peerConnecting = false;
  const currentPeer = peer;

  peer.on('open', () => {
    if (peer !== currentPeer) return;
    $('callBtn').disabled = false;
    if (!session) setStatus('Готов к звонку', true);
  });
  peer.on('disconnected', () => {
    if (peer !== currentPeer) return;
    $('callBtn').disabled = true;
    setStatus('Восстанавливаю связь с сервером…');
    setTimeout(() => {
      if (peer === currentPeer && !currentPeer.destroyed && currentPeer.disconnected) {
        try { currentPeer.reconnect(); } catch {}
      }
    }, 1800);
  });
  peer.on('close', () => {
    if (peer !== currentPeer) return;
    peer = null;
    $('callBtn').disabled = true;
    setTimeout(() => connectServer().catch(error => console.warn('Peer reconnect:', error)), 2500);
  });
  peer.on('error', err => {
    console.warn('PeerJS:', err.type, err.message);
    if (err.type === 'peer-unavailable') {
      if (session && !session.incoming) finish('Собеседник не в сети. Попроси его открыть приложение.');
    } else if (err.type === 'unavailable-id') {
      setStatus('Этот код уже используется в другой вкладке.');
    } else if (!session) {
      setStatus('Ошибка соединения: ' + err.type);
    }
  });

  peer.on('connection', conn => {
    pendingConnections.set(conn.peer, conn);
    if (session && session.peerId === conn.peer) {
      attachChannel(session, conn);
    } else if (session) {
      pendingConnections.delete(conn.peer);
      sendBye(conn, 'Собеседник занят');
    }
  });
  peer.on('call', call => {
    const conn = pendingConnections.get(call.peer) || null;
    if (session) {
      if (conn) {
        pendingConnections.delete(call.peer);
        sendBye(conn, 'Собеседник занят');
      }
      call.close();
      return;
    }
    const s = session = {incoming:true, peerId:call.peer, call, conn:null, startedAt:0, voiceAllowed:false};
    $('livePeer').textContent = contactName(call.peer);
    watchCall(s, call);
    if (conn) attachChannel(s, conn);
    $('callerCode').textContent = contactName(call.peer);
    const hasSavedKey = hasTrustedKey(call.peer);
    $('callerIdentity').textContent = hasSavedKey
      ? 'Проверяем сохранённый ключ. Можно ответить один раз без проверки.'
      : 'Непроверенный контакт. Отвечайте, только если ожидаете этот звонок.';
    $('callerFingerprint').textContent = '';
    $('answerBtn').disabled = false;
    $('answerBtn').textContent = hasSavedKey ? 'Ответить один раз' : 'Ответить без проверки';
    setStatus('Входящий звонок');
    showScreen('incoming');
    startTone('incoming');
    notifyIncomingCall(s);
    s.ringTimer = setTimeout(() => {
      if (session === s) finish('Пропущенный звонок', 'Нет ответа');
    }, 60000);
  });
}

function getMic() {
  if (!navigator.mediaDevices?.getUserMedia) {
    return Promise.reject(new Error('Микрофон недоступен. Открой сайт по HTTPS.'));
  }
  return navigator.mediaDevices.getUserMedia({
    audio: {echoCancellation:true, noiseSuppression:true, autoGainControl:true}
  }).then(stream => {
    // Безопасный режим: после получения разрешения микрофон остаётся выключенным.
    stream.getAudioTracks().forEach(track => { track.enabled = false; });
    return stream;
  });
}
const stopMic = stream => stream?.getTracks().forEach(track => track.stop());
const MIC_ERROR = 'Нет доступа к микрофону. Разреши его в настройках браузера.';

async function startCall() {
  if (session || !peer || !peer.open) return;
  const friendId = cleanCode($('friendInput').value);
  if (!friendId) return setStatus('Введи код собеседника.');
  if (friendId.length !== 14) return setStatus('Проверь код. Он должен состоять из 12 символов.');
  if (friendId === myId) return setStatus('Это твой код. Введи код другого человека.');
  save('friendId', friendId);
  const s = session = {incoming:false, peerId:friendId, conn:null, call:null, startedAt:0, voiceAllowed:true};
  $('livePeer').textContent = contactName(friendId);
  sendPushCall(friendId).catch(error => {
    console.warn('Push call notification:', error);
    $('pushStatus').textContent = 'Не удалось отправить push-уведомление. Обычный вызов продолжается.';
  });
  openTalkScreen('Вызываю собеседника…');
  try { s.mic = await getMic(); }
  catch (error) { console.warn(error); if (session === s) finish(MIC_ERROR); return; }
  if (session !== s) return stopMic(s.mic);
  $('muteBtn').disabled = false;
  updateMicUI(false);
  if (!peer || !peer.open) return finish('Нет связи с сервером. Попробуй ещё раз.');
  const conn = peer.connect(friendId, {serialization:'json', reliable:true});
  attachChannel(s, conn);
  const call = peer.call(friendId, s.mic);
  if (!call) return finish('Не удалось создать звонок.');
  watchCall(s, call);
  startTone('outgoing');
  watchNetwork(s);
  s.ringTimer = setTimeout(() => {
    if (session === s && !s.connected) finish('Нет ответа', 'Пропущенный звонок');
  }, 45000);
}

function attachChannel(s, conn) {
  if (!conn || s.conn === conn) return;
  if (s.conn && s.conn.open) return;
  s.conn = conn;
  pendingConnections.delete(conn.peer);
  const channelOpened = () => {
    if (session !== s) return;
    $('chatState').textContent = 'Канал готов';
    $('sendBtn').disabled = !s.identity?.ready || !$('chatInput').value.trim();
    beginIdentityHandshake(s, conn).catch(error => rejectIdentity(s, error));
  };
  conn.on('open', channelOpened);
  if (conn.open) channelOpened();
  conn.on('data', data => {
    s.dataQueue = (s.dataQueue || Promise.resolve())
      .then(() => handleChannelData(s, conn, data))
      .catch(error => rejectIdentity(s, error));
  });
  conn.on('error', error => {
    console.warn('Data channel:', error);
    if (session === s) $('chatState').textContent = 'Чат временно недоступен';
  });
  conn.on('close', () => {
    if (session === s) {
      $('chatState').textContent = 'Чат отключён';
      $('sendBtn').disabled = true;
    }
  });
}

async function beginIdentityHandshake(s, conn) {
  if (session !== s || s.identity?.helloSent) return;
  if (!identity) throw new Error('Личный ключ ещё не готов.');
  s.identity ||= {localNonce:randomNonce(), helloSent:false, proofSent:false, proofReceived:false};
  s.identity.localNonce ||= randomNonce();
  s.identity.helloSent = true;
  conn.send({
    type:'identity-hello',
    peerId:myId,
    nonce:s.identity.localNonce,
    publicKey:identity.publicKey
  });
}
async function handleChannelData(s, conn, data) {
  if (session !== s || !data || typeof data !== 'object') return;
  if (data.type === 'identity-hello') {
    if (data.peerId !== conn.peer || typeof data.nonce !== 'string' || data.nonce.length < 20) {
      throw new Error('Идентификатор собеседника не совпадает с каналом.');
    }
    const remoteKey = normalizePublicKey(data.publicKey);
    if (!remoteKey) throw new Error('Открытый ключ собеседника некорректен.');
    const existing = contactFor(s.peerId);
    if (existing?.publicKey && !samePublicKey(existing.publicKey, remoteKey)) {
      throw new Error('Ключ не совпадает с сохранённым ключом доверенного контакта.');
    }
    if (s.identity?.remoteNonce && s.identity.remoteNonce !== data.nonce) {
      throw new Error('Ключевой обмен содержит противоречивые данные.');
    }
    s.identity ||= {localNonce:randomNonce(), helloSent:false, proofSent:false, proofReceived:false};
    s.identity.remoteNonce = data.nonce;
    s.identity.remoteJwk = remoteKey;
    s.identity.remoteKey = await crypto.subtle.importKey(
      'jwk', remoteKey, {name:'ECDSA', namedCurve:'P-256'}, false, ['verify']
    );
    const signature = await crypto.subtle.sign(
      {name:'ECDSA', hash:'SHA-256'},
      identity.keyPair.privateKey,
      new TextEncoder().encode(identityProofText(myId, s.peerId, s.identity.localNonce, data.nonce))
    );
    conn.send({
      type:'identity-proof',
      peerId:myId,
      nonce:s.identity.localNonce,
      challenge:data.nonce,
      signature:encodeBase64Url(new Uint8Array(signature))
    });
    s.identity.proofSent = true;
    await updateIdentityUI(s);
    return;
  }
  if (data.type === 'identity-proof') {
    if (!s.identity?.remoteKey || data.peerId !== conn.peer ||
        data.nonce !== s.identity.remoteNonce || data.challenge !== s.identity.localNonce ||
        typeof data.signature !== 'string') {
      throw new Error('Подтверждение ключа не соответствует этому звонку.');
    }
    const valid = await crypto.subtle.verify(
      {name:'ECDSA', hash:'SHA-256'},
      s.identity.remoteKey,
      decodeBase64Url(data.signature),
      new TextEncoder().encode(identityProofText(conn.peer, myId, data.nonce, data.challenge))
    );
    if (!valid) throw new Error('Не удалось подтвердить ключ собеседника.');
    s.identity.proofReceived = true;
    await updateIdentityUI(s);
    return;
  }
  if (data.type === 'bye') {
    finish(typeof data.text === 'string' ? data.text : 'Собеседник завершил разговор');
  } else if (data.type === 'chat' && typeof data.text === 'string') {
    if (!s.identity?.ready) throw new Error('Получено сообщение до проверки ключа собеседника.');
    addMessage(data.text, false, data.time);
  }
}
async function updateIdentityUI(s) {
  if (session !== s || !s.identity?.proofReceived || !s.identity.proofSent) return;
  s.identity.ready = true;
  const contact = contactFor(s.peerId);
  s.identity.trusted = !!contact?.publicKey && samePublicKey(contact.publicKey, s.identity.remoteJwk);
  const fingerprint = await keyFingerprint(s.identity.remoteJwk);
  if (session !== s) return;
  s.identity.fingerprint = fingerprint;
  const status = s.identity.trusted
    ? 'Ключ совпадает с сохранённым ключом контакта.'
    : 'Ключ не проверен. Сверьте отпечаток с собеседником перед сохранением.';
  if (s.incoming) {
    $('callerIdentity').textContent = status;
    $('callerFingerprint').textContent = `Ключ: ${s.identity.fingerprint}`;
    $('answerBtn').disabled = false;
    $('answerBtn').textContent = s.incoming && !s.answered
      ? (s.identity.trusted ? 'Ответить' : 'Ответить один раз')
      : 'Ответить';
  }
  $('peerIdentity').textContent = status;
  $('peerFingerprint').textContent = `Ключ: ${s.identity.fingerprint}`;
  $('trustPeerBtn').hidden = s.identity.trusted || !s.connected;
  if (s.connected) $('chatToggle').hidden = false;
  $('sendBtn').disabled = !$('chatInput').value.trim();
  if (s.identity.ready && s.pendingRemoteStream) attachRemoteStream(s, s.pendingRemoteStream);
}
function rejectIdentity(s, error) {
  if (session !== s) return;
  console.warn('Проверка ключа собеседника:', error);
  if (s.incoming) {
    $('callerIdentity').textContent = 'Ключ не прошёл проверку. Звонок отклонён.';
    $('answerBtn').disabled = true;
  } else {
    $('peerIdentity').textContent = 'Ключ не прошёл проверку. Звонок завершён.';
  }
  finish('Ключ собеседника не прошёл проверку.', 'Проверка ключа не пройдена');
}

async function answerCall() {
  const s = session;
  if (!s || !s.incoming || s.answered) return;
  if (!s.identity?.ready || (hasTrustedKey(s.peerId) && !s.identity.trusted)) {
    s.acceptedUnverified = true;
  }
  s.answered = true;
  s.voiceAllowed = true;
  clearTimeout(s.ringTimer);
  s.ringTimer = null;
  stopIncomingAlert(s);
  stopTone();
  openTalkScreen('Подключаемся…');
  try { s.mic = await getMic(); }
  catch (error) { console.warn(error); if (session === s) finish(MIC_ERROR, 'Не удалось включить микрофон'); return; }
  if (session !== s) return stopMic(s.mic);
  $('muteBtn').disabled = false;
  updateMicUI(false);
  s.call.answer(s.mic);
  watchNetwork(s);
}

function watchCall(s, call) {
  s.call = call;
  call.on('stream', stream => {
    if (session !== s) return;
    s.pendingRemoteStream = stream;
    if (canUseCallAudio(s)) attachRemoteStream(s, stream);
  });
  call.on('close', () => { if (session === s) finish('Звонок завершён'); });
  call.on('error', error => {
    console.warn('Media call:', error);
    if (session === s) finish('Ошибка голосового соединения.');
  });
}
function attachRemoteStream(s, stream) {
  if (session !== s || !canUseCallAudio(s)) return;
  s.pendingRemoteStream = null;
  const audio = $('remoteAudio');
  audio.srcObject = stream;
  audio.play().catch(() => { $('soundBtn').hidden = false; });
}

function watchNetwork(s) {
  if (s.networkWatchStarted) return;
  s.networkWatchStarted = true;
  $('callState').textContent = 'Создаём голосовой канал…';
  let attempts = 0;
  s.pcPoll = setInterval(() => {
    if (session !== s) return clearInterval(s.pcPoll);
    const pc = s.call?.peerConnection;
    if (pc) {
      clearInterval(s.pcPoll);
      s.pcPoll = null;
      attachPeerConnectionWatch(s, pc);
    } else if (++attempts >= 100) {
      clearInterval(s.pcPoll);
      s.pcPoll = null;
      finish('Браузер не создал голосовой канал. Обнови страницу и попробуй снова.');
    }
  }, 100);
}

function attachPeerConnectionWatch(s, pc) {
  if (s.pc === pc) return;
  s.pc = pc;

  const update = async () => {
    if (session !== s) return;
    const state = pc.connectionState;
    const ice = pc.iceConnectionState;
    console.info('[WebRTC]', {
      connectionState: state,
      iceConnectionState: ice,
      iceGatheringState: pc.iceGatheringState,
      signalingState: pc.signalingState
    });

    if (state === 'connected' || ice === 'connected' || ice === 'completed') {
      if (!s.connected) {
        s.connected = true;
        s.startedAt = Date.now();
        requestWakeLock(s);
        updateIdentityUI(s).catch(error => rejectIdentity(s, error));
        stopTone();
        clearTimeout(s.ringTimer);
        clearTimeout(s.iceTimer);
        $('callState').textContent = 'Соединение установлено';
        $('encryptionState').innerHTML = '<span class="encryption-dot"></span> Канал установлен · WebRTC';
        $('encryptionState').classList.remove('waiting');
        $('safetyPanel').hidden = false;
        $('chatToggle').hidden = !s.identity?.ready;
        startClock(s);
        try {
          const code = await safetyCode(pc);
          if (session === s) $('safety').textContent = code;
        } catch (error) {
          console.warn('Safety code:', error);
          if (session === s) $('safety').textContent = 'Код пока недоступен';
        }
      }
      return;
    }

    if (state === 'connecting' || ice === 'checking') {
      $('callState').textContent = 'Проверяем маршрут соединения…';
      $('encryptionState').textContent = 'Проверка защищённого канала';
      $('encryptionState').classList.add('waiting');
      return;
    }

    if (state === 'disconnected' || ice === 'disconnected') {
      $('callState').textContent = 'Связь прервалась. Пытаемся восстановить…';
      clearTimeout(s.iceTimer);
      s.iceTimer = setTimeout(() => {
        if (session === s && pc.connectionState !== 'connected' &&
            pc.iceConnectionState !== 'connected' && pc.iceConnectionState !== 'completed') {
          finish('Связь не восстановилась. Проверь интернет у обоих участников.');
        }
      }, 15000);
      return;
    }

    if (state === 'failed' || ice === 'failed') {
      const stats = await getIceDiagnostics(pc);
      console.warn('[WebRTC] ICE failed:', stats);
      finish(stats.hasRelay
        ? 'Не удалось установить соединение даже через резервный маршрут. Попробуйте ещё раз.'
        : turnAvailable
          ? 'Сети не смогли установить маршрут через TURN. Попробуйте ещё раз.'
          : 'Сети не смогли установить прямой маршрут. TURN не настроен; добавьте свой сервер в конфигурацию.');
    }
  };

  pc.addEventListener('connectionstatechange', update);
  pc.addEventListener('iceconnectionstatechange', update);
  update();
}

async function getIceDiagnostics(pc) {
  const result = {hasRelay:false, selectedPair:null};
  try {
    const report = await pc.getStats();
    report.forEach(item => {
      if (item.type === 'local-candidate' || item.type === 'remote-candidate') {
        if (item.candidateType === 'relay') result.hasRelay = true;
      }
      if (item.type === 'candidate-pair' && item.state === 'succeeded' && item.nominated) {
        result.selectedPair = {
          localCandidateId: item.localCandidateId,
          remoteCandidateId: item.remoteCandidateId,
          currentRoundTripTime: item.currentRoundTripTime
        };
      }
    });
  } catch (error) {
    console.warn('ICE diagnostics:', error);
  }
  return result;
}
async function safetyCode(pc) {
  const local = pc.localDescription?.sdp || '';
  const remote = pc.remoteDescription?.sdp || '';
  const prints = sdp => [...new Set(
    [...sdp.matchAll(/^a=fingerprint:(\S+) (\S+)/gim)].map(m => (m[1] + ' ' + m[2]).toLowerCase())
  )].sort().join(',');
  const both = [prints(local), prints(remote)].sort().join('|');
  if (!both.replace('|','')) throw new Error('No DTLS fingerprint');
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(both)));
  return Array.from({length:5}, (_,i) => {
    const n = (hash[i*3] << 16) | (hash[i*3+1] << 8) | hash[i*3+2];
    return String(n % 10000).padStart(4,'0');
  }).join(' ');
}

function openTalkScreen(message) {
  $('timer').textContent = '00:00';
  $('safety').textContent = 'Ожидание…';
  $('safetyPanel').hidden = true;
  $('chatToggle').hidden = true;
  $('chatCard').hidden = true;
  $('chatToggle').classList.remove('open');
  $('chatChevron').textContent = '⌄';
  $('encryptionState').innerHTML = '<span class="encryption-dot"></span> Ожидаем защищённый канал';
  $('encryptionState').classList.add('waiting');
  updateMicUI(false);
  $('muteBtn').disabled = true;
  $('soundBtn').hidden = true;
  $('chatLog').replaceChildren();
  const empty = document.createElement('div');
  empty.className = 'empty-chat';
  empty.id = 'emptyChat';
  empty.textContent = 'Сообщения появятся здесь. История не сохраняется.';
  $('chatLog').append(empty);
  $('chatState').textContent = session?.conn?.open ? 'Канал готов' : 'Подключаем чат…';
  $('sendBtn').disabled = true;
  $('peerIdentity').textContent = 'Проверяем ключ собеседника…';
  $('peerFingerprint').textContent = '';
  $('trustPeerBtn').hidden = true;
  if (session) session.unreadMessages = 0;
  updateUnreadBadge(session);
  $('callState').textContent = message;
  showScreen('talk');
}
function startClock(s) {
  if (s.clock) return;
  const started = s.startedAt || Date.now();
  s.clock = setInterval(() => {
    const seconds = Math.floor((Date.now() - started) / 1000);
    $('timer').textContent = String(Math.floor(seconds/60)).padStart(2,'0') + ':' + String(seconds%60).padStart(2,'0');
  }, 1000);
}
function addMessage(text, mine, timestamp) {
  $('emptyChat')?.remove();
  const item = document.createElement('div');
  item.className = 'message' + (mine ? ' mine' : '');
  const body = document.createElement('div');
  body.className = 'message-text';
  body.textContent = text;
  const time = document.createElement('div');
  time.className = 'message-time';
  const date = new Date(Number(timestamp) || Date.now());
  time.textContent = date.toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'});
  item.append(body,time);
  $('chatLog').append(item);
  while ($('chatLog').children.length > 100) $('chatLog').firstElementChild.remove();
  $('chatLog').scrollTop = $('chatLog').scrollHeight;
  if (!mine && session && $('chatCard').hidden) {
    session.unreadMessages = (session.unreadMessages || 0) + 1;
    updateUnreadBadge(session);
  }
}
function updateUnreadBadge(s) {
  const count = s?.unreadMessages || 0;
  $('chatUnread').hidden = count === 0;
  $('chatUnread').textContent = count > 99 ? '99+' : String(count);
}
function sendChatPayload(s, message) {
  if (s.conn?.open) {
    try { s.conn.send({type:'chat', text:message.text, time:message.time}); return true; }
    catch (error) { console.warn('Chat send:', error); }
  }
  return false;
}
function sendChat(event) {
  event.preventDefault();
  const s = session;
  if (!s) return;
  const text = $('chatInput').value.trim();
  if (!text) return;
  if (!s.identity?.ready) {
    $('chatState').textContent = 'Сначала дождись проверки ключа';
    return;
  }
  if (!s.conn?.open) {
    $('chatState').textContent = 'Чат ещё не подключён';
    return;
  }
  const message = {text, time:Date.now()};
  if (sendChatPayload(s, message)) {
    addMessage(text, true, message.time);
    $('chatInput').value = '';
  }
}
function sendBye(conn, text) {
  if (!conn) return;
  const send = () => {
    try { conn.send({type:'bye', text}); } catch {}
    setTimeout(() => { try { conn.close(); } catch {} }, 300);
  };
  if (conn.open) send();
  else conn.on('open', send);
}
function finish(message, reason) {
  const s = session;
  if (!s) return;
  session = null;
  stopTone();
  if (s.incoming) stopIncomingAlert(s);
  releaseWakeLock(s).catch(error => console.warn('Освобождение Wake Lock:', error));
  clearTimeout(s.ringTimer);
  clearTimeout(s.iceTimer);
  clearInterval(s.pcPoll);
  clearInterval(s.clock);
  if (reason) sendBye(s.conn, reason);
  else if (s.conn) setTimeout(() => { try { s.conn.close(); } catch {} }, 250);
  if (s.call) { try { s.call.close(); } catch {} }
  stopMic(s.mic);
  $('remoteAudio').srcObject = null;
  $('sendBtn').disabled = true;
  $('chatCard').hidden = true;
  $('chatToggle').hidden = true;
  $('chatInput').value = '';
  $('answerBtn').disabled = true;
  $('answerBtn').textContent = 'Ответить';
  $('trustPeerBtn').hidden = true;
  showScreen('home');
  if (peer?.open) setStatus('Готов к звонку', true);
  else setStatus(message, false);
}

$('callBtn').addEventListener('click', startCall);
$('myCode').addEventListener('click', copyPersonalCode);
$('myCode').addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); copyPersonalCode(); } });
$('answerBtn').addEventListener('click', answerCall);
$('declineBtn').addEventListener('click', () => finish('Звонок отклонён', 'Собеседник отклонил звонок'));
$('hangBtn').addEventListener('click', () => finish('Звонок завершён', 'Собеседник завершил разговор'));
$('soundBtn').addEventListener('click', () => {
  $('remoteAudio').play().then(() => {$('soundBtn').hidden = true;}).catch(() => {});
});
$('muteBtn').addEventListener('click', () => {
  const track = session?.mic?.getAudioTracks?.()[0];
  if (!track) return;
  track.enabled = !track.enabled;
  updateMicUI(track.enabled);
});
$('chatForm').addEventListener('submit', sendChat);
$('chatToggle').addEventListener('click', () => {
  const open = $('chatCard').hidden;
  $('chatCard').hidden = !open;
  if (open && session) {
    session.unreadMessages = 0;
    updateUnreadBadge(session);
  }
  $('chatToggle').classList.toggle('open', open);
  $('chatToggle').querySelector('strong').textContent = open ? 'Скрыть чат' : 'Открыть чат';
  $('chatChevron').textContent = open ? '⌃' : '⌄';
  if (open) setTimeout(() => $('chatInput').focus(), 80);
});
$('chatInput').addEventListener('input', () => {
  $('sendBtn').disabled = !session || !session.identity?.ready ||
    !session.conn?.open || !$('chatInput').value.trim();
});
$('contactForm').addEventListener('submit', event => {
  event.preventDefault();
  const rawCode = $('contactCode').value.trim();
  const invite = inviteFromInput(rawCode) ||
    (pendingInvite?.id === cleanCode(rawCode) ? pendingInvite : null);
  const id = invite?.id || cleanCode(rawCode);
  try {
    addContact(id, $('contactName').value, invite?.publicKey);
    $('contactHint').textContent = invite
      ? 'Контакт сохранён вместе с открытым ключом из приглашения.'
      : 'Контакт сохранён. Его ключ будет не проверен до сверки.';
    $('contactName').value = '';
    $('contactCode').value = '';
    if (pendingInvite?.id === id) pendingInvite = null;
  } catch (error) {
    $('contactHint').textContent = error.message;
  }
});
$('qrBtn').addEventListener('click', () => {
  if (!$('qrPanel').hidden) {
    $('qrPanel').hidden = true;
    $('qrBtn').textContent = 'Показать QR-код';
    return;
  }
  try {
    const url = createInviteUrl();
    const code = qrcode(0, 'M');
    code.addData(url);
    code.make();
    const image = new Image();
    image.onload = () => {
      const canvas = $('qrCanvas');
      const context = canvas.getContext('2d');
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
    };
    image.onerror = () => { $('inviteUrl').textContent = 'Не удалось создать QR-код.'; };
    image.src = code.createDataURL(5, 2);
    $('inviteUrl').textContent = url;
    $('qrPanel').hidden = false;
    $('qrBtn').textContent = 'Скрыть QR-код';
  } catch (error) {
    $('contactHint').textContent = `QR-код недоступен: ${error.message}`;
  }
});
$('copyInviteBtn').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(createInviteUrl());
    $('contactHint').textContent = 'Защищённая ссылка скопирована.';
  } catch (error) {
    $('contactHint').textContent = `Не удалось скопировать ссылку: ${error.message}`;
  }
});
$('shareBtn').addEventListener('click', async () => {
  try {
    const link = createInviteUrl();
    if (navigator.share) await navigator.share({title:'Наш звонок', text:'Позвони мне', url:link});
    else if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(link);
      setStatus('Ссылка скопирована', true);
    } else {
      window.prompt('Скопируй ссылку:', link);
    }
  } catch (error) {
    if (error.name !== 'AbortError') $('codeCopyHint').textContent = `Не удалось поделиться: ${error.message}`;
  }
});
$('pushBtn').addEventListener('click', () => {
  registerPush().catch(error => {
    console.warn('Push registration:', error);
    $('pushStatus').textContent = `Не удалось включить push: ${error.message}`;
  });
});
$('trustPeerBtn').addEventListener('click', async () => {
  const s = session;
  if (!s?.connected || !s.identity?.ready || s.identity.trusted) return;
  const name = window.prompt('Как назвать этот контакт?', contactName(s.peerId));
  if (!name?.trim()) return;
  const confirmed = window.confirm(
    `Вы сверили отпечаток ключа с собеседником?\n\n${s.identity.fingerprint}\n\nСохранить этот ключ как доверенный?`
  );
  if (!confirmed) return;
  try {
    addContact(s.peerId, name, s.identity.remoteJwk);
    $('livePeer').textContent = name.trim();
    await updateIdentityUI(s);
  } catch (error) {
    $('peerIdentity').textContent = error.message;
  }
});
$('friendInput').addEventListener('input', () => {
  const value = cleanCode($('friendInput').value);
  if (value.length === 14) $('friendInput').value = value;
});
window.addEventListener('hashchange', () => {
  pendingInvite = parseInvite(location.hash);
  $('friendInput').value = pendingInvite?.id || cleanCode(location.hash.slice(1));
  $('contactCode').value = pendingInvite?.id || '';
  $('contactHint').textContent = pendingInvite ? 'Приглашение содержит открытый ключ собеседника.' : '';
});
window.addEventListener('online', () => {
  if (!peer || peer.destroyed) connectServer().catch(error => console.warn('Peer reconnect:', error));
  else if (peer.disconnected) { try { peer.reconnect(); } catch {} }
});
window.addEventListener('offline', () => setStatus('Нет интернета. Проверь подключение.'));
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && peer?.disconnected) { try { peer.reconnect(); } catch {} }
  if (!document.hidden && session?.connected && !session.wakeLock) requestWakeLock(session);
});
window.addEventListener('beforeunload', () => {
  if (session) {
    stopIncomingAlert(session);
    stopMic(session.mic);
    try { session.call?.close(); session.conn?.close(); } catch {}
  }
});

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(error => {
      console.warn('PWA:', error);
      $('pushStatus').textContent = 'Service Worker недоступен: push и офлайн-режим не работают.';
    });
  });
}
async function initialize() {
  try {
    identity = await loadIdentity();
    $('shareBtn').disabled = false;
    $('qrBtn').disabled = false;
    connectServer().catch(error => console.warn('Peer startup:', error));
  } catch (error) {
    console.error('Личный ключ:', error);
    $('shareBtn').disabled = true;
    $('qrBtn').disabled = true;
    $('callBtn').disabled = true;
    setStatus('Не удалось создать личный ключ. Используй актуальный браузер с HTTPS.');
  }
}
initialize();
