const express = require('express');
const http = require('http');
const os = require('os');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { Server } = require('socket.io');
const webPush = require('web-push');

// Minimal .env loader (KEY=value lines). Real environment variables take precedence.
(function loadDotEnv() {
  try {
    const envPath = path.join(__dirname, '.env');
    if (!fs.existsSync(envPath)) return;
    fs.readFileSync(envPath, 'utf8').split(/\r?\n/).forEach((line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) return;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) return;
      const key = trimmed.slice(0, eq).trim();
      let value = trimmed.slice(eq + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
      if (key && process.env[key] === undefined) process.env[key] = value;
    });
  } catch {}
})();

const app = express();
app.set('trust proxy', 1);
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: true },
  maxHttpBufferSize: 8 * 1024 * 1024,
});

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || '';
const GOOGLE_AUTH_URL = process.env.GOOGLE_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_URL = process.env.GOOGLE_USERINFO_URL || 'https://openidconnect.googleapis.com/v1/userinfo';
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const SESSION_COOKIE = 'neptalks_session';
const SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_MEMBERS = 30;
const MAX_TEXT_CHANNELS = 30;
const MAX_VOICE_CHANNELS = 20;
const MEMBER_COLORS = ['#0ea5e9', '#f59e0b', '#ec4899', '#22c55e', '#8b5cf6', '#06b6d4', '#f97316', '#84cc16', '#eab308', '#14b8a6'];
const PROVIDERS = ['Guest', 'Google', 'GitHub'];
const STATUSES = ['Online', 'In Voice', 'Coding', 'AFK', 'Do Not Disturb'];
const rooms = new Map();
// 1:1 DM calls awaiting an answer, keyed by callee socket id:
// { callerId, kind, startedAt, answeredAt, timer }
const pendingCalls = new Map();

// Web Push (call alerts even when the tab/app is closed).
// Keys come from env, else a local .vapid.json generated on first run.
function loadVapidKeys() {
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    return { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
  }
  const file = path.join(__dirname, '.vapid.json');
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (saved.publicKey && saved.privateKey) return saved;
  } catch {}
  const keys = webPush.generateVAPIDKeys();
  try { fs.writeFileSync(file, JSON.stringify(keys, null, 2)); } catch {}
  return keys;
}
const vapidKeys = loadVapidKeys();
try {
  webPush.setVapidDetails(
    process.env.VAPID_SUBJECT || 'mailto:admin@neptalks.local',
    vapidKeys.publicKey,
    vapidKeys.privateKey,
  );
} catch (e) { console.error('VAPID setup failed:', e.message); }
// memberId (socket id) -> push subscription JSON
const pushSubs = new Map();
async function sendCallPush(room, calleeId, callerMember, kind) {
  const sub = pushSubs.get(calleeId);
  if (!sub) return;
  const payload = JSON.stringify({
    title: callerMember.displayName || 'Someone',
    body: kind === 'video' ? 'Incoming video call…' : 'Incoming voice call…',
    tag: `call-${callerMember.id}`,
    url: `/r/${room.slug}?incomingCall=${callerMember.id}`,
    acceptUrl: `/r/${room.slug}?incomingCall=${callerMember.id}&autoAccept=1`,
  });
  try {
    await webPush.sendNotification(sub, payload);
  } catch (e) {
    if (e.statusCode === 404 || e.statusCode === 410) pushSubs.delete(calleeId);
  }
}

function cleanText(value, max = 300) {
  return String(value || '').replace(/[<>&"']/g, '').trim().replace(/\s+/g, ' ').slice(0, max);
}
function cleanName(value) {
  const clean = cleanText(value, 32);
  return clean || `Guest-${Math.floor(1000 + Math.random() * 9000)}`;
}
function cleanSlug(value, fallback = 'dev') {
  const slug = String(value || '').toLowerCase().trim().replace(/[^a-z0-9-_]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 32);
  return slug.length >= 2 ? slug : fallback;
}
function cleanChannelName(value) {
  return cleanSlug(value, '').slice(0, 32);
}
function cleanVoiceName(value) {
  return cleanText(value, 40);
}
function cleanColor(value, fallback = '#0ea5e9') {
  const color = String(value || '').toLowerCase();
  return /^#[0-9a-f]{6}$/.test(color) ? color : fallback;
}
function cleanEmoji(value, fallback = '😀') {
  const emoji = String(value || '').trim();
  return emoji && Array.from(emoji).length <= 4 ? emoji : fallback;
}
function cleanAvatarImage(value) {
  if (typeof value !== 'string') return '';
  if (/^https:\/\/[a-z0-9-]+\.googleusercontent\.com\/[^\s"'<>]+$/i.test(value)) {
    return value.length <= 2048 ? value : '';
  }
  if (!/^data:image\/(png|jpeg|jpg|webp|gif);base64,[a-z0-9+/=]+$/i.test(value)) return '';
  return value.length <= 1200000 ? value : '';
}
function cleanProvider(value) {
  return PROVIDERS.includes(value) ? value : 'Guest';
}
function cleanStatus(value) {
  const status = cleanText(value, 40);
  return status || 'Online';
}
function googleConfigured() {
  return Boolean(GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET);
}
function base64UrlEncode(input) {
  return Buffer.from(input).toString('base64url');
}
function signPayload(payload) {
  const body = base64UrlEncode(JSON.stringify(payload));
  const signature = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  return `${body}.${signature}`;
}
function verifySignedPayload(token) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [body, signature] = token.split('.');
  if (!body || !signature) return null;
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  const actualBuf = Buffer.from(signature);
  const expectedBuf = Buffer.from(expected);
  if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (payload.exp && Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}
function parseCookies(req) {
  const header = req.headers.cookie || '';
  const cookies = {};
  header.split(';').forEach((part) => {
    const index = part.indexOf('=');
    if (index <= 0) return;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    try { cookies[key] = decodeURIComponent(value); } catch { cookies[key] = value; }
  });
  return cookies;
}
function isHttpsRequest(req) {
  const forwarded = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  return forwarded === 'https' || Boolean(req.secure);
}
function requestBaseUrl(req) {
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`).split(',')[0].trim();
  return `${proto}://${host}`;
}
function getSessionUser(req) {
  const token = parseCookies(req)[SESSION_COOKIE];
  const payload = verifySignedPayload(token);
  if (!payload || payload.provider !== 'Google' || !payload.sub) return null;
  return {
    id: payload.sub,
    email: payload.email || '',
    name: payload.name || '',
    picture: payload.picture || '',
    provider: 'Google',
  };
}
function setSessionCookie(req, res, user) {
  const now = Date.now();
  const token = signPayload({
    provider: 'Google',
    sub: user.id,
    email: user.email || '',
    name: user.name || '',
    picture: user.picture || '',
    iat: now,
    exp: now + SESSION_MAX_AGE_MS,
  });
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    `Max-Age=${Math.floor(SESSION_MAX_AGE_MS / 1000)}`,
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (isHttpsRequest(req)) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}
function clearSessionCookie(req, res) {
  const parts = [
    `${SESSION_COOKIE}=`,
    'Path=/',
    'Max-Age=0',
    'HttpOnly',
    'SameSite=Lax',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ];
  if (isHttpsRequest(req)) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}
function makeOAuthState(roomSlug) {
  return signPayload({
    room: cleanSlug(roomSlug, 'dev'),
    nonce: crypto.randomBytes(16).toString('hex'),
    exp: Date.now() + 10 * 60 * 1000,
  });
}
function makeId(prefix = '') {
  return `${prefix}${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}
function nextColor(room) {
  const used = new Set(room.members.map((m) => m.color));
  return MEMBER_COLORS.find((c) => !used.has(c)) || MEMBER_COLORS[room.members.length % MEMBER_COLORS.length];
}
function authorSnapshot(member) {
  return {
    id: member.id,
    name: member.displayName,
    provider: member.provider,
    color: member.color,
    avatarEmoji: member.avatarEmoji,
    avatarImage: member.avatarImage || '',
  };
}
function guideAuthor() {
  return { id: 'system', name: 'NEPTALKS Guide', provider: 'NEPTALKS', color: '#0ea5e9', avatarEmoji: '🎙', avatarImage: '' };
}
function buildMessage(author, text, attachment, isSystem, extra = {}) {
  return {
    id: makeId('msg-'),
    channelId: extra.channelId || null,
    dmId: extra.dmId || null,
    authorId: author.id,
    authorName: author.name,
    provider: author.provider || 'Guest',
    color: author.color || '#0ea5e9',
    avatarEmoji: author.avatarEmoji || '😀',
    avatarImage: author.avatarImage || '',
    text: cleanText(text, 2000),
    attachment: attachment || null,
    replyTo: extra.replyTo || null,
    forwardedFrom: extra.forwardedFrom || null,
    repostedFrom: extra.repostedFrom || null,
    linkPreview: extra.linkPreview || null,
    callMeta: extra.callMeta || null,
    deleted: false,
    unsent: false,
    reactions: {},
    isSystem,
    ts: Date.now(),
  };
}
function addMessage(room, channelId, author, text, attachment = null, isSystem = false, extra = {}) {
  if (!room.textChannels.some((c) => c.id === channelId)) return null;
  const message = buildMessage(author, text, attachment, isSystem, { ...extra, channelId });
  if (!message.text && !message.attachment && !message.callMeta) return null;
  room.messagesByChannel[channelId].push(message);
  if (room.messagesByChannel[channelId].length > 250) {
    room.messagesByChannel[channelId].splice(0, room.messagesByChannel[channelId].length - 250);
  }
  io.to(room.slug).emit('messageCreated', message);
  return message;
}
function dmKeyOf(a, b) { return [String(a), String(b)].sort().join('__'); }
function getDm(room, a, b) {
  if (!room.dms) room.dms = {};
  const key = dmKeyOf(a, b);
  if (!room.dms[key]) room.dms[key] = { id: `dm-${key}`, userA: String(a), userB: String(b), messages: [] };
  return room.dms[key];
}
function emitDmMessage(room, convo, message) {
  io.to(convo.userA).emit('dmMessage', { withUserId: convo.userB, message });
  io.to(convo.userB).emit('dmMessage', { withUserId: convo.userA, message });
}
function addDmMessage(room, userA, userB, author, text, attachment = null, extra = {}) {
  const convo = getDm(room, userA, userB);
  const message = buildMessage(author, text, attachment, Boolean(extra.isSystem) || author.id === 'system', { ...extra, dmId: convo.id });
  convo.messages.push(message);
  if (convo.messages.length > 250) convo.messages.splice(0, convo.messages.length - 250);
  emitDmMessage(room, convo, message);
  return message;
}
function systemAuthor() {
  return { id: 'system', name: 'NEPTALKS', provider: 'NEPTALKS', color: '#0ea5e9', avatarEmoji: '📞', avatarImage: '' };
}
function logCallMessage(room, callerId, calleeId, kind, status, durationSec = 0) {
  return addDmMessage(room, callerId, calleeId, systemAuthor(), '', null, {
    isSystem: true,
    callMeta: { kind: kind === 'video' ? 'video' : 'voice', status, durationSec: Math.max(0, Math.round(durationSec || 0)), callerId, calleeId },
  });
}
// ─── Link previews (Open Graph unfurl) ─────────────────────────────────────
const unfurlCache = new Map();
function decodeHtmlEntities(s) {
  return String(s || '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => { try { return String.fromCharCode(Number(n)); } catch { return ''; } });
}
function firstUrl(text) {
  const m = String(text || '').match(/https?:\/\/[^\s<>"']+/);
  return m ? m[0].replace(/[).,]+$/, '') : null;
}
function isPrivateHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === 'localhost' || h.endsWith('.local') || h === '::1' || h === '0.0.0.0'
    || h.startsWith('127.') || h.startsWith('10.') || h.startsWith('192.168.')
    || /^172\.(1[6-9]|2\d|3[01])\./.test(h);
}
async function fetchLinkPreview(url) {
  if (unfurlCache.has(url)) return unfurlCache.get(url);
  let u;
  try { u = new URL(url); } catch { return null; }
  if (!['http:', 'https:'].includes(u.protocol) || isPrivateHost(u.hostname)) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 4500);
  try {
    const r = await fetch(url, {
      signal: ctrl.signal,
      redirect: 'follow',
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; NEPTALKS-LinkPreview/1.0)' },
    });
    const ct = r.headers.get('content-type') || '';
    if (!ct.includes('text/html')) return null;
    let html = '';
    if (r.body) {
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      while (html.length < 262144) {
        const { done, value } = await reader.read();
        if (done) break;
        html += dec.decode(value, { stream: true });
      }
      try { reader.cancel(); } catch {}
    } else {
      html = (await r.text()).slice(0, 262144);
    }
    const meta = (prop) => {
      const m = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']*)["']`, 'i'))
        || html.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${prop}["']`, 'i'));
      return m ? decodeHtmlEntities(m[1].trim()) : '';
    };
    const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
    const title = decodeHtmlEntities(meta('og:title') || (titleMatch ? titleMatch[1].trim() : '')).slice(0, 140);
    let image = meta('og:image') || meta('twitter:image');
    if (image) { try { image = new URL(image, url).href; } catch { image = ''; } }
    const preview = {
      url,
      title,
      description: decodeHtmlEntities(meta('og:description') || meta('description')).slice(0, 220),
      image: image || '',
    };
    if (!preview.title && !preview.image && !preview.description) return null;
    unfurlCache.set(url, preview);
    if (unfurlCache.size > 400) unfurlCache.delete(unfurlCache.keys().next().value);
    return preview;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
function unfurlMessage(message, emitUpdate) {
  const url = firstUrl(message.text);
  if (!url) return;
  fetchLinkPreview(url).then((preview) => {
    if (!preview || message.deleted) return;
    message.linkPreview = preview;
    emitUpdate();
  }).catch(() => {});
}

function quoteOf(target) {
  if (!target || target.deleted) return null;
  const kind = target.attachment && target.attachment.kind === 'voice' ? 'voice' : target.attachment ? 'file' : 'text';
  const fallback = kind === 'voice' ? 'Voice message' : target.attachment ? (target.attachment.name || 'Attachment') : '';
  return {
    messageId: target.id,
    authorName: target.authorName,
    snippet: cleanText(target.text || fallback, 90),
    kind,
  };
}
function seedRoom(room) {
  const guide = guideAuthor();
  const now = Date.now();
  const seed = [
    ['general-chat', 'Welcome to NEPTALKS! Copy the invite link above and send it to anyone.', now - 1000 * 60 * 12],
    ['general-chat', 'Tip: click + Add in the sidebar to create your own text or voice channel.', now - 1000 * 60 * 8],
    ['announcements', 'This room is live. Anyone with the link can join, chat, voice-call, turn on camera, or share their screen.', now - 1000 * 60 * 5],
    ['design-ideas', 'Drop links, files and ideas here. Use the paperclip button in the composer to attach a file or image.', now - 1000 * 60 * 2],
  ];
  seed.forEach(([channelId, text, ts]) => {
    const message = addMessage(room, channelId, guide, text, null, true);
    if (message) message.ts = ts;
  });
}
function createRoom(slug) {
  const room = {
    slug,
    createdAt: Date.now(),
    members: [],
    textChannels: [
      { id: 'general-chat', name: 'general-chat' },
      { id: 'announcements', name: 'announcements' },
      { id: 'design-ideas', name: 'design-ideas' },
      { id: 'posts', name: 'posts' },
    ],
    voiceChannels: [
      { id: 'main-lounge', name: 'Main Lounge' },
      { id: 'quick-sync', name: 'Quick Sync' },
      { id: 'silent-focus', name: 'Silent Focus' },
    ],
    messagesByChannel: {
      'general-chat': [],
      announcements: [],
      'design-ideas': [],
      posts: [],
    },
    typingByChannel: {},
    dms: {},
  };
  rooms.set(slug, room);
  seedRoom(room);
  return room;
}
function getRoom(slug) {
  const clean = cleanSlug(slug, 'dev');
  return rooms.get(clean) || createRoom(clean);
}
function getMember(room, id) {
  return room.members.find((m) => m.id === id) || null;
}
function typingUsers(room, channelId) {
  const map = room.typingByChannel[channelId] || {};
  const now = Date.now();
  return Object.entries(map)
    .filter(([, expires]) => expires > now)
    .map(([id]) => getMember(room, id))
    .filter(Boolean)
    .map((m) => ({ id: m.id, name: m.displayName }));
}
function publicMember(member, room) {
  return {
    id: member.id,
    displayName: member.displayName,
    provider: member.provider,
    color: member.color,
    avatarEmoji: member.avatarEmoji,
    avatarImage: member.avatarImage || '',
    status: member.status,
    inVoice: Boolean(member.mediaJoined),
    voiceChannelId: member.voiceChannelId || null,
    cameraOn: Boolean(member.cameraOn),
    screenSharing: Boolean(member.screenSharing),
    muted: Boolean(member.muted),
    speaking: Boolean(member.speaking),
    handRaised: Boolean(member.handRaised),
    noiseFilter: Boolean(member.noiseFilter),
    joinedAt: member.joinedAt,
  };
}
function publicState(room) {
  const typing = {};
  Object.keys(room.typingByChannel || {}).forEach((channelId) => {
    typing[channelId] = typingUsers(room, channelId);
  });
  return {
    slug: room.slug,
    createdAt: room.createdAt,
    members: room.members.map((m) => publicMember(m, room)),
    textChannels: room.textChannels,
    voiceChannels: room.voiceChannels,
    messagesByChannel: room.messagesByChannel,
    typingByChannel: typing,
    stats: {
      online: room.members.length,
      inVoice: room.members.filter((m) => m.mediaJoined).length,
      cameraOn: room.members.filter((m) => m.cameraOn).length,
    },
  };
}
function emitRoom(room) {
  io.to(room.slug).emit('roomUpdated', publicState(room));
}
function emitTyping(room, channelId) {
  io.to(room.slug).emit('typingUpdated', { channelId, users: typingUsers(room, channelId) });
}
setInterval(() => {
  rooms.forEach((room) => {
    let changed = false;
    const now = Date.now();
    Object.entries(room.typingByChannel).forEach(([channelId, map]) => {
      const before = Object.keys(map).length;
      Object.entries(map).forEach(([id, expires]) => { if (expires <= now) delete map[id]; });
      if (Object.keys(map).length !== before) {
        changed = true;
        emitTyping(room, channelId);
      }
    });
    if (changed) emitRoom(room);
  });
}, 1200);

function applyProfile(member, profile = {}) {
  if (profile.name !== undefined) member.displayName = cleanName(profile.name);
  if (profile.provider !== undefined) member.provider = cleanProvider(profile.provider);
  if (profile.avatarEmoji !== undefined) member.avatarEmoji = cleanEmoji(profile.avatarEmoji, member.avatarEmoji);
  if (profile.avatarColor !== undefined) member.color = cleanColor(profile.avatarColor, member.color);
  if (profile.avatarImage !== undefined) member.avatarImage = cleanAvatarImage(profile.avatarImage);
  if (profile.status !== undefined) member.status = cleanStatus(profile.status);
  if (profile.noiseFilter !== undefined) member.noiseFilter = Boolean(profile.noiseFilter);
}
function cleanAttachment(value) {
  if (!value || typeof value !== 'object') return null;
  if (value.kind === 'voice' || String(value.type || '').startsWith('audio/')) {
    const dataUrl = typeof value.dataUrl === 'string' && value.dataUrl.startsWith('data:audio/') && value.dataUrl.length <= 4000000 ? value.dataUrl : '';
    if (!dataUrl) return null;
    const peaks = Array.isArray(value.peaks)
      ? value.peaks.slice(0, 64).map((n) => { const x = Number(n); return Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0.3; })
      : [];
    const size = Number(value.size);
    return {
      kind: 'voice',
      name: 'Voice message',
      type: cleanText(value.type, 80) || 'audio/webm',
      size: Number.isFinite(size) ? Math.min(size, 4 * 1024 * 1024) : 0,
      dataUrl,
      durationMs: Math.min(Math.max(Number(value.durationMs) || 0, 0), 120000),
      peaks,
    };
  }
  const name = cleanText(value.name, 120) || 'file';
  const type = cleanText(value.type, 80) || 'application/octet-stream';
  const size = Number(value.size);
  let dataUrl = '';
  if (typeof value.dataUrl === 'string' && value.dataUrl.startsWith('data:') && value.dataUrl.length <= 3000000) {
    dataUrl = value.dataUrl;
  }
  return {
    name,
    type,
    size: Number.isFinite(size) ? Math.min(size, 50 * 1024 * 1024) : 0,
    dataUrl,
  };
}
function removeMemberFromRoom(socket) {
  const slug = socket.data.roomSlug;
  if (!slug) return;
  const room = rooms.get(slug);
  socket.data.roomSlug = null;
  if (!room) return;
  const member = getMember(room, socket.id);
  pushSubs.delete(socket.id);
  // End any ringing/active 1:1 call involving this socket.
  pendingCalls.forEach((pending, calleeId) => {
    if (pending.callerId === socket.id || calleeId === socket.id) {
      if (pending.timer) clearTimeout(pending.timer);
      pendingCalls.delete(calleeId);
      const otherId = pending.callerId === socket.id ? calleeId : pending.callerId;
      io.to(otherId).emit('callEnded', { from: socket.id, reason: 'disconnected' });
    }
  });
  const wasInVoice = member && member.mediaJoined;
  room.members = room.members.filter((m) => m.id !== socket.id);
  Object.values(room.typingByChannel).forEach((map) => delete map[socket.id]);
  if (wasInVoice) io.to(room.slug).emit('voicePeerLeft', { playerId: socket.id });
  if (!room.members.length) {
    rooms.delete(room.slug);
    return;
  }
  emitRoom(room);
  if (member) addMessage(room, 'general-chat', guideAuthor(), `${member.displayName} left the room.`, null, true);
}

app.get('/push/vapid-public-key', (req, res) => {
  res.json({ publicKey: vapidKeys.publicKey });
});

app.get('/auth/google/status', (req, res) => {
  res.json({ configured: googleConfigured(), user: getSessionUser(req) });
});
app.get('/auth/google', (req, res) => {
  if (!googleConfigured()) {
    return res.status(503).json({
      ok: false,
      error: 'Google login is not configured on the server yet. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env, then restart NEPTALKS.',
    });
  }
  const roomSlug = cleanSlug(req.query.room || 'dev', 'dev');
  const state = makeOAuthState(roomSlug);
  const redirectUri = `${requestBaseUrl(req)}/auth/google/callback`;
  const params = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    access_type: 'online',
    prompt: 'select_account',
    state,
  });
  res.redirect(`${GOOGLE_AUTH_URL}?${params.toString()}`);
});
app.get('/auth/google/callback', async (req, res) => {
  const statePayload = verifySignedPayload(String(req.query.state || ''));
  const roomSlug = cleanSlug((statePayload && statePayload.room) || req.query.room || 'dev', 'dev');
  const fail = (code) => res.redirect(`/r/${roomSlug}?authError=${encodeURIComponent(code)}`);
  if (!googleConfigured()) return fail('not_configured');
  if (!statePayload) return fail('invalid_state');
  if (req.query.error) return fail('google_denied');
  const code = String(req.query.code || '');
  if (!code) return fail('missing_code');
  try {
    const redirectUri = `${requestBaseUrl(req)}/auth/google/callback`;
    const tokenResponse = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: GOOGLE_CLIENT_ID,
        client_secret: GOOGLE_CLIENT_SECRET,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      }),
    });
    const tokenData = await tokenResponse.json().catch(() => ({}));
    if (!tokenResponse.ok || !tokenData.access_token) {
      console.error('Google token exchange failed', tokenResponse.status, tokenData.error || '');
      return fail('token_exchange_failed');
    }
    const userResponse = await fetch(GOOGLE_USERINFO_URL, {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    const info = await userResponse.json().catch(() => ({}));
    if (!userResponse.ok || !info.sub) {
      console.error('Google userinfo failed', userResponse.status);
      return fail('userinfo_failed');
    }
    const user = {
      id: String(info.sub),
      email: String(info.email || ''),
      name: cleanName(info.name || info.email || 'Google User'),
      picture: cleanAvatarImage(info.picture || ''),
    };
    setSessionCookie(req, res, user);
    res.redirect(`/r/${roomSlug}?auth=google`);
  } catch (error) {
    console.error('Google OAuth callback failed', error);
    return fail('oauth_failed');
  }
});
app.post('/auth/google/logout', (req, res) => {
  clearSessionCookie(req, res);
  res.json({ ok: true });
});
app.use(express.static(path.join(__dirname, 'public')));
app.get('/api/health', (req, res) => res.json({ ok: true, app: 'NEPTALKS', rooms: rooms.size, googleConfigured: googleConfigured() }));
app.get('/r/:slug', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/socket.io/') || req.path.startsWith('/api/')) return next();
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

io.on('connection', (socket) => {
  socket.on('joinRoom', ({ slug, profile } = {}) => {
    removeMemberFromRoom(socket);
    const room = getRoom(slug);
    if (room.members.length >= MAX_MEMBERS) {
      socket.emit('roomError', 'This room is full.');
      return;
    }
    const member = {
      id: socket.id,
      displayName: cleanName(profile && profile.name),
      provider: cleanProvider(profile && profile.provider),
      color: cleanColor(profile && profile.avatarColor, nextColor(room)),
      avatarEmoji: cleanEmoji(profile && profile.avatarEmoji, '😀'),
      avatarImage: cleanAvatarImage(profile && profile.avatarImage),
      status: cleanStatus(profile && profile.status),
      mediaJoined: false,
      voiceChannelId: null,
      cameraOn: false,
      screenSharing: false,
      muted: false,
      speaking: false,
      handRaised: false,
      noiseFilter: Boolean(profile && profile.noiseFilter),
      joinedAt: Date.now(),
    };
    if (!member.color || room.members.some((m) => m.color === member.color && m.id !== member.id)) {
      // Keep a requested color when possible; only fall back if another member already uses it.
      if (profile && profile.avatarColor && room.members.some((m) => m.color === cleanColor(profile.avatarColor))) {
        member.color = nextColor(room);
      }
    }
    room.members.push(member);
    socket.join(room.slug);
    socket.data.roomSlug = room.slug;
    socket.emit('roomJoined', { playerId: socket.id, slug: room.slug, state: publicState(room) });
    emitRoom(room);
    addMessage(room, 'general-chat', guideAuthor(), `${member.displayName} joined #general-chat.`, null, true);
  });

  socket.on('updateProfile', (profile = {}) => {
    const room = rooms.get(socket.data.roomSlug || '');
    if (!room) return;
    const member = getMember(room, socket.id);
    if (!member) return;
    applyProfile(member, profile);
    emitRoom(room);
  });

  socket.on('createTextChannel', ({ name } = {}, callback) => {
    const room = rooms.get(socket.data.roomSlug || '');
    const done = (payload) => { if (typeof callback === 'function') callback(payload); };
    if (!room) return done({ ok: false, error: 'Join a room first.' });
    const member = getMember(room, socket.id);
    if (!member) return done({ ok: false, error: 'Member not found.' });
    const channelName = cleanChannelName(name);
    if (!channelName) return done({ ok: false, error: 'Channel name is invalid.' });
    if (room.textChannels.length >= MAX_TEXT_CHANNELS) return done({ ok: false, error: 'Maximum text channels reached.' });
    if (room.textChannels.some((c) => c.id === channelName)) return done({ ok: false, error: 'That text channel already exists.' });
    const channel = { id: channelName, name: channelName };
    room.textChannels.push(channel);
    room.messagesByChannel[channel.id] = [];
    addMessage(room, channel.id, guideAuthor(), `#${channel.name} created by ${member.displayName}.`, null, true);
    emitRoom(room);
    socket.emit('channelCreated', { kind: 'text', channel });
    done({ ok: true, channel });
  });

  socket.on('createVoiceChannel', ({ name } = {}, callback) => {
    const room = rooms.get(socket.data.roomSlug || '');
    const done = (payload) => { if (typeof callback === 'function') callback(payload); };
    if (!room) return done({ ok: false, error: 'Join a room first.' });
    const member = getMember(room, socket.id);
    if (!member) return done({ ok: false, error: 'Member not found.' });
    const channelName = cleanVoiceName(name);
    if (!channelName) return done({ ok: false, error: 'Voice channel name is invalid.' });
    if (room.voiceChannels.length >= MAX_VOICE_CHANNELS) return done({ ok: false, error: 'Maximum voice channels reached.' });
    if (room.voiceChannels.some((c) => c.name.toLowerCase() === channelName.toLowerCase())) return done({ ok: false, error: 'That voice channel already exists.' });
    const channel = { id: cleanSlug(channelName, `voice-${room.voiceChannels.length + 1}`), name: channelName };
    if (room.voiceChannels.some((c) => c.id === channel.id)) channel.id = `${channel.id}-${Math.floor(Math.random() * 900 + 100)}`;
    room.voiceChannels.push(channel);
    addMessage(room, 'general-chat', guideAuthor(), `${member.displayName} created voice channel “${channel.name}”.`, null, true);
    emitRoom(room);
    socket.emit('channelCreated', { kind: 'voice', channel });
    done({ ok: true, channel });
  });

  socket.on('sendMessage', ({ channelId, text, attachment, replyToId } = {}) => {
    const room = rooms.get(socket.data.roomSlug || '');
    if (!room) return;
    const member = getMember(room, socket.id);
    const channel = room.textChannels.find((c) => c.id === channelId);
    if (!member || !channel) return;
    const clean = cleanAttachment(attachment);
    const finalText = cleanText(text, 2000) || (clean && clean.kind !== 'voice' ? `Shared ${clean.name}` : '');
    if (!finalText && !clean) return;
    delete room.typingByChannel[channel.id]?.[socket.id];
    emitTyping(room, channel.id);
    const target = replyToId ? (room.messagesByChannel[channel.id] || []).find((m) => m.id === replyToId) : null;
    const created = addMessage(room, channel.id, authorSnapshot(member), finalText, clean, false, { replyTo: quoteOf(target) });
    if (created) unfurlMessage(created, () => io.to(room.slug).emit('messageUpdated', { channelId: created.channelId, message: created }));
  });

  socket.on('sendDm', ({ toUserId, text, attachment, replyToId } = {}) => {
    const room = rooms.get(socket.data.roomSlug || '');
    if (!room) return;
    const member = getMember(room, socket.id);
    const peer = getMember(room, String(toUserId || ''));
    if (!member || !peer || peer.id === member.id) return;
    const clean = cleanAttachment(attachment);
    const finalText = cleanText(text, 2000) || (clean && clean.kind !== 'voice' ? `Shared ${clean.name}` : '');
    if (!finalText && !clean) return;
    const convo = getDm(room, member.id, peer.id);
    const target = replyToId ? convo.messages.find((m) => m.id === replyToId) : null;
    const created = addDmMessage(room, member.id, peer.id, authorSnapshot(member), finalText, clean, { replyTo: quoteOf(target) });
    if (created) unfurlMessage(created, () => {
      io.to(convo.userA).emit('dmUpdated', { withUserId: convo.userB, message: created });
      io.to(convo.userB).emit('dmUpdated', { withUserId: convo.userA, message: created });
    });
  });

  socket.on('dmHistory', ({ withUserId } = {}, callback) => {
    const done = (payload) => { if (typeof callback === 'function') callback(payload); };
    const room = rooms.get(socket.data.roomSlug || '');
    if (!room) return done({ ok: false, messages: [] });
    const member = getMember(room, socket.id);
    const peer = getMember(room, String(withUserId || ''));
    if (!member || !peer) return done({ ok: false, messages: [] });
    const convo = getDm(room, member.id, peer.id);
    done({ ok: true, peer: publicMember(peer, room), messages: convo.messages });
  });

  socket.on('deleteMessage', ({ scope, channelId, withUserId, messageId } = {}) => {
    const room = rooms.get(socket.data.roomSlug || '');
    if (!room) return;
    const member = getMember(room, socket.id);
    if (!member || !messageId) return;
    let message = null;
    if (scope === 'dm') {
      const peer = getMember(room, String(withUserId || ''));
      if (!peer) return;
      const convo = getDm(room, member.id, peer.id);
      message = convo.messages.find((m) => m.id === messageId);
      if (!message || message.deleted) return;
      const mine = message.authorId === member.id;
      message.deleted = true;
      message.unsent = mine;
      message.text = '';
      message.attachment = null;
      message.replyTo = null;
      io.to(convo.userA).emit('dmUpdated', { withUserId: convo.userB, message });
      io.to(convo.userB).emit('dmUpdated', { withUserId: convo.userA, message });
    } else {
      const messages = room.messagesByChannel[channelId] || [];
      message = messages.find((m) => m.id === messageId);
      if (!message || message.deleted) return;
      const mine = message.authorId === member.id;
      message.deleted = true;
      message.unsent = mine;
      message.text = '';
      message.attachment = null;
      message.replyTo = null;
      io.to(room.slug).emit('messageUpdated', { channelId, message });
    }
  });

  socket.on('forwardMessage', ({ scope, channelId, withUserId, messageId, targetKind, targetId } = {}) => {
    const room = rooms.get(socket.data.roomSlug || '');
    if (!room) return;
    const member = getMember(room, socket.id);
    if (!member || !messageId) return;
    let source = null;
    if (scope === 'dm') {
      const peer = getMember(room, String(withUserId || ''));
      if (!peer) return;
      source = getDm(room, member.id, peer.id).messages.find((m) => m.id === messageId);
    } else {
      source = (room.messagesByChannel[channelId] || []).find((m) => m.id === messageId);
    }
    if (!source || source.deleted || source.callMeta) return;
    const attachmentCopy = source.attachment ? JSON.parse(JSON.stringify(source.attachment)) : null;
    const extra = { forwardedFrom: source.authorName };
    if (targetKind === 'dm') {
      const target = getMember(room, String(targetId || ''));
      if (!target || target.id === member.id) return;
      addDmMessage(room, member.id, target.id, authorSnapshot(member), source.text || '', attachmentCopy, extra);
    } else {
      const targetChannel = room.textChannels.find((c) => c.id === targetId);
      if (!targetChannel) return;
      addMessage(room, targetChannel.id, authorSnapshot(member), source.text || '', attachmentCopy, false, extra);
    }
    socket.emit('messageForwarded', { ok: true });
  });

  socket.on('repostMessage', ({ scope, channelId, withUserId, messageId } = {}) => {
    const room = rooms.get(socket.data.roomSlug || '');
    if (!room) return;
    const member = getMember(room, socket.id);
    if (!member || !messageId) return;
    if (!room.textChannels.some((c) => c.id === 'posts')) return;
    let source = null;
    let sourceChannelName = 'DM';
    if (scope === 'dm') {
      const peer = getMember(room, String(withUserId || ''));
      if (!peer) return;
      source = getDm(room, member.id, peer.id).messages.find((m) => m.id === messageId);
    } else {
      source = (room.messagesByChannel[channelId] || []).find((m) => m.id === messageId);
      sourceChannelName = (room.textChannels.find((c) => c.id === channelId) || {}).name || 'chat';
    }
    if (!source || source.deleted || source.callMeta) return;
    const attribution = source.repostedFrom || { authorName: source.authorName, channelName: sourceChannelName };
    const attachmentCopy = source.attachment ? JSON.parse(JSON.stringify(source.attachment)) : null;
    const created = addMessage(room, 'posts', authorSnapshot(member), source.text || '', attachmentCopy, false, { repostedFrom: attribution });
    if (created && firstUrl(created.text)) {
      // reuse the source preview when we already unfurled it
      if (source.linkPreview) {
        created.linkPreview = source.linkPreview;
        io.to(room.slug).emit('messageUpdated', { channelId: 'posts', message: created });
      } else {
        unfurlMessage(created, () => io.to(room.slug).emit('messageUpdated', { channelId: 'posts', message: created }));
      }
    }
    socket.emit('messageReposted', { ok: true });
  });

  socket.on('pushSubscribe', ({ subscription } = {}) => {
    if (!subscription || !subscription.endpoint || !subscription.keys) return;
    pushSubs.set(socket.id, subscription);
  });

  socket.on('requestPendingCall', (callback) => {
    const done = (payload) => { if (typeof callback === 'function') callback(payload); };
    const room = rooms.get(socket.data.roomSlug || '');
    const pending = pendingCalls.get(socket.id);
    if (!room || !pending || pending.answeredAt) return done(null);
    const caller = getMember(room, pending.callerId);
    if (!caller) return done(null);
    done({ from: pending.callerId, kind: pending.kind, caller: authorSnapshot(caller) });
  });

  socket.on('callInvite', ({ to, kind } = {}) => {
    const room = rooms.get(socket.data.roomSlug || '');
    if (!room) return;
    const caller = getMember(room, socket.id);
    const callee = getMember(room, String(to || ''));
    if (!caller || !callee || callee.id === caller.id) return;
    if (pendingCalls.has(callee.id)) {
      socket.emit('callFailed', { reason: 'busy', withUserId: callee.id });
      return;
    }
    const cleanKind = kind === 'video' ? 'video' : 'voice';
    const pending = { callerId: caller.id, kind: cleanKind, startedAt: Date.now(), answeredAt: null, timer: null };
    pending.timer = setTimeout(() => {
      const current = pendingCalls.get(callee.id);
      if (!current || current !== pending || current.answeredAt) return;
      pendingCalls.delete(callee.id);
      logCallMessage(room, caller.id, callee.id, cleanKind, 'missed');
      io.to(caller.id).emit('callMissed', { withUserId: callee.id, kind: cleanKind });
      io.to(callee.id).emit('callMissedIncoming', { withUserId: caller.id, kind: cleanKind });
    }, 35000);
    pendingCalls.set(callee.id, pending);
    io.to(callee.id).emit('callIncoming', { from: caller.id, kind: cleanKind, caller: authorSnapshot(caller) });
    // Wake the callee's device even if the app/tab is closed.
    sendCallPush(room, callee.id, caller, cleanKind).catch(() => {});
  });

  socket.on('callAccept', ({ to } = {}) => {
    const pending = pendingCalls.get(socket.id);
    if (!pending || pending.callerId !== String(to || '') || pending.answeredAt) return;
    pending.answeredAt = Date.now();
    if (pending.timer) clearTimeout(pending.timer);
    pending.timer = null;
    io.to(pending.callerId).emit('callAccepted', { from: socket.id });
  });

  socket.on('callDecline', ({ to } = {}) => {
    const room = rooms.get(socket.data.roomSlug || '');
    const pending = pendingCalls.get(socket.id);
    if (!room || !pending || pending.callerId !== String(to || '')) return;
    if (pending.timer) clearTimeout(pending.timer);
    pendingCalls.delete(socket.id);
    logCallMessage(room, pending.callerId, socket.id, pending.kind, 'missed');
    io.to(pending.callerId).emit('callDeclined', { from: socket.id });
    io.to(socket.id).emit('callMissedIncoming', { withUserId: pending.callerId, kind: pending.kind });
  });

  socket.on('callHangup', ({ to, durationSec } = {}) => {
    const room = rooms.get(socket.data.roomSlug || '');
    if (!room) return;
    const me = socket.id;
    const other = String(to || '');
    const pending = pendingCalls.get(me) && pendingCalls.get(me).callerId === other
      ? pendingCalls.get(me)
      : pendingCalls.get(other) && pendingCalls.get(other).callerId === me
        ? pendingCalls.get(other)
        : null;
    if (pending) {
      if (pending.timer) clearTimeout(pending.timer);
      const calleeId = pending.callerId === me ? other : me;
      pendingCalls.delete(calleeId);
      if (pending.answeredAt) {
        const secs = Math.max(0, Math.round((Date.now() - pending.answeredAt) / 1000));
        logCallMessage(room, pending.callerId, calleeId, pending.kind, 'ended', secs);
      } else if (pending.callerId === me) {
        // caller hung up before an answer — that is a missed call for the callee
        logCallMessage(room, pending.callerId, calleeId, pending.kind, 'missed');
        io.to(calleeId).emit('callMissedIncoming', { withUserId: me, kind: pending.kind });
      }
    }
    io.to(other).emit('callEnded', { from: me, durationSec: Math.max(0, Math.round(Number(durationSec) || 0)) });
  });

  socket.on('callSignal', ({ to, data } = {}) => {
    const room = rooms.get(socket.data.roomSlug || '');
    if (!room || !to || !data) return;
    const sender = getMember(room, socket.id);
    const target = getMember(room, String(to));
    if (!sender || !target) return;
    io.to(String(to)).emit('callSignal', { from: socket.id, data });
  });

  socket.on('addReaction', ({ channelId, messageId, emoji } = {}) => {
    const room = rooms.get(socket.data.roomSlug || '');
    if (!room) return;
    const member = getMember(room, socket.id);
    const cleanEmojiValue = String(emoji || '').trim();
    if (!member || !cleanEmojiValue || Array.from(cleanEmojiValue).length > 4) return;
    const messages = room.messagesByChannel[channelId] || [];
    const message = messages.find((m) => m.id === messageId);
    if (!message) return;
    message.reactions = message.reactions || {};
    const users = message.reactions[cleanEmojiValue] || [];
    const index = users.indexOf(member.id);
    if (index >= 0) users.splice(index, 1); else users.push(member.id);
    if (!users.length) delete message.reactions[cleanEmojiValue]; else message.reactions[cleanEmojiValue] = users;
    io.to(room.slug).emit('messageUpdated', { channelId, message });
  });

  socket.on('typing', ({ channelId, isTyping } = {}) => {
    const room = rooms.get(socket.data.roomSlug || '');
    if (!room || !room.textChannels.some((c) => c.id === channelId)) return;
    room.typingByChannel[channelId] = room.typingByChannel[channelId] || {};
    if (isTyping) room.typingByChannel[channelId][socket.id] = Date.now() + 3500;
    else delete room.typingByChannel[channelId][socket.id];
    emitTyping(room, channelId);
  });

  socket.on('voiceJoin', ({ channelId } = {}) => {
    const room = rooms.get(socket.data.roomSlug || '');
    if (!room) return;
    const member = getMember(room, socket.id);
    const channel = room.voiceChannels.find((c) => c.id === channelId) || room.voiceChannels[0];
    if (!member || !channel) return;
    member.mediaJoined = true;
    member.voiceChannelId = channel.id;
    member.status = member.status === 'Online' ? 'In Voice' : member.status;
    const ids = room.members.filter((m) => m.id !== member.id && m.mediaJoined && m.voiceChannelId === channel.id).map((m) => m.id);
    socket.emit('voiceMembers', { ids, channelId: channel.id });
    io.to(room.slug).emit('voicePeerJoined', { playerId: member.id, channelId: channel.id });
    emitRoom(room);
  });

  socket.on('voiceLeave', () => {
    const room = rooms.get(socket.data.roomSlug || '');
    if (!room) return;
    const member = getMember(room, socket.id);
    if (!member) return;
    member.mediaJoined = false;
    member.voiceChannelId = null;
    member.cameraOn = false;
    member.screenSharing = false;
    member.speaking = false;
    member.handRaised = false;
    io.to(room.slug).emit('voicePeerLeft', { playerId: member.id });
    emitRoom(room);
  });

  socket.on('voiceSignal', ({ to, data } = {}) => {
    const room = rooms.get(socket.data.roomSlug || '');
    if (!room || !to || !data) return;
    const sender = getMember(room, socket.id);
    const target = getMember(room, String(to));
    if (!sender || !target || !sender.mediaJoined || !target.mediaJoined || sender.voiceChannelId !== target.voiceChannelId) return;
    io.to(String(to)).emit('voiceSignal', { from: socket.id, data });
  });

  socket.on('voiceSpeaking', ({ speaking } = {}) => {
    const room = rooms.get(socket.data.roomSlug || '');
    if (!room) return;
    const member = getMember(room, socket.id);
    if (member) member.speaking = Boolean(speaking);
    socket.to(room.slug).emit('voiceSpeaking', { playerId: socket.id, speaking: Boolean(speaking) });
  });

  socket.on('voiceMuted', ({ muted } = {}) => {
    const room = rooms.get(socket.data.roomSlug || '');
    if (!room) return;
    const member = getMember(room, socket.id);
    if (!member) return;
    member.muted = Boolean(muted);
    member.speaking = false;
    emitRoom(room);
  });

  socket.on('cameraState', ({ on, trackId } = {}) => {
    const room = rooms.get(socket.data.roomSlug || '');
    if (!room) return;
    const member = getMember(room, socket.id);
    if (!member || !member.mediaJoined) return;
    member.cameraOn = Boolean(on);
    io.to(room.slug).emit('mediaStateUpdated', {
      playerId: member.id,
      cameraOn: member.cameraOn,
      screenSharing: member.screenSharing,
      cameraTrackId: on ? String(trackId || '') : '',
    });
    emitRoom(room);
  });

  socket.on('screenState', ({ on, trackId } = {}) => {
    const room = rooms.get(socket.data.roomSlug || '');
    if (!room) return;
    const member = getMember(room, socket.id);
    if (!member || !member.mediaJoined) return;
    member.screenSharing = Boolean(on);
    io.to(room.slug).emit('mediaStateUpdated', {
      playerId: member.id,
      cameraOn: member.cameraOn,
      screenSharing: member.screenSharing,
      screenTrackId: on ? String(trackId || '') : '',
    });
    emitRoom(room);
  });

  socket.on('handState', ({ on } = {}) => {
    const room = rooms.get(socket.data.roomSlug || '');
    if (!room) return;
    const member = getMember(room, socket.id);
    if (!member) return;
    member.handRaised = Boolean(on);
    emitRoom(room);
  });

  socket.on('noiseFilterState', ({ on } = {}) => {
    const room = rooms.get(socket.data.roomSlug || '');
    if (!room) return;
    const member = getMember(room, socket.id);
    if (!member) return;
    member.noiseFilter = Boolean(on);
    emitRoom(room);
  });

  socket.on('leaveRoom', () => {
    removeMemberFromRoom(socket);
    socket.leave(socket.data.roomSlug || '');
    socket.emit('roomLeft');
  });
  socket.on('disconnect', () => removeMemberFromRoom(socket));
});

server.listen(PORT, HOST, () => {
  console.log(`NEPTALKS running at http://localhost:${PORT}`);
  Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).forEach((i) => {
    console.log(`LAN: http://${i.address}:${PORT}`);
  });
});
