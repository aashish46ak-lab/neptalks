const socket = io({ transports: ['websocket', 'polling'] });
const $ = (id) => document.getElementById(id);

const MEMBER_COLORS = ['#0EA5E9', '#F59E0B', '#EC4899', '#22C55E', '#8B5CF6', '#06B6D4', '#F97316', '#84CC16'];
const AVATAR_EMOJIS = ['😀', '🦊', '🐙', '🎧', '🚀', '🌙', '🔥', '💻'];
const STATUS_PRESETS = ['Online', 'In Voice', 'Coding', 'AFK', 'Do Not Disturb'];
const REACTION_OPTIONS = ['👍', '❤️', '😂', '🔥', '🎉', '👀'];
const COMPOSER_EMOJIS = ['😀', '😂', '😍', '🤔', '👍', '👎', '❤️', '🔥', '🎉', '🚀', '👀', '🙏', '💯', '🎧', '🌙', '⭐', '🙌', '😮', '😴', '🥳', '🐙', '🦊', '💻', '🎮'];

function cleanSlug(value, fallback = 'dev') {
  const slug = String(value || '').toLowerCase().trim().replace(/[^a-z0-9-_]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 32);
  return slug.length >= 2 ? slug : fallback;
}
const slug = (() => {
  const match = window.location.pathname.match(/^\/r\/([^/]+)/);
  if (match) return cleanSlug(match[1]);
  const query = new URLSearchParams(window.location.search).get('room');
  return cleanSlug(query || 'dev');
})();
if (window.location.pathname !== `/r/${slug}`) {
  window.history.replaceState({}, '', `/r/${slug}`);
}

function defaultProfile() {
  return {
    name: `Guest-${Math.floor(1000 + Math.random() * 9000)}`,
    provider: 'Guest',
    avatarEmoji: '😀',
    avatarColor: MEMBER_COLORS[Math.floor(Math.random() * MEMBER_COLORS.length)],
    avatarImage: '',
    status: 'Online',
    micDeviceId: '',
    speakerDeviceId: '',
    noiseFilter: false,
  };
}
function loadProfile() {
  try {
    const saved = JSON.parse(localStorage.getItem('neptalksProfile') || 'null');
    if (saved && typeof saved === 'object') return { ...defaultProfile(), ...saved };
  } catch {}
  return defaultProfile();
}
let profile = loadProfile();
function saveProfile() {
  try { localStorage.setItem('neptalksProfile', JSON.stringify(profile)); } catch {}
}
saveProfile();

let myId = null;
let state = null;
let joinedRoom = false;
let activeTextChannelId = localStorage.getItem(`neptalks:${slug}:text`) || 'general-chat';
let activeVoiceChannelId = localStorage.getItem(`neptalks:${slug}:voice`) || 'main-lounge';
let messagesByChannel = {};
let unreadCounts = {};
let pendingAttachment = null;
let lastRenderedSignature = '';
let draftProfile = null;
let toastTimer = null;
let lastTypingSent = 0;
let typingStopTimer = null;
const speakingPlayers = new Set();
const peers = new Map();
let spotlightPlayerId = null;
let spotlightEnteredFullscreen = false;

const call = {
  joined: false,
  channelId: null,
  muted: false,
  cameraOn: false,
  screenSharing: false,
  handRaised: false,
  noiseFilter: Boolean(profile.noiseFilter),
  audioTrack: null,
  videoTrack: null,
  screenTrack: null,
  audioStream: null,
  cameraStream: null,
  screenStream: null,
  stream: null,
};
const speakingDetection = { timer: null, audioCtx: null, source: null, analyser: null, isSpeaking: false };

// DM + 1:1 call + reply/voice state
const dmState = { peerId: null, peer: null, messages: [] };
const dmUnread = {};
let channelReplyDraft = null;
let dmReplyDraft = null;
let msgMenuContext = null;
let forwardContext = null;
const voiceAudio = new Audio();
voiceAudio.dataset.msgId = '';
const dmCall = {
  pc: null, localStream: null, remoteStream: null, remoteAudioEl: null, peerId: null, kind: 'voice',
  phase: 'idle', // idle | outgoing | incoming | connecting | connected
  muted: false, connectedAt: null, timerInt: null, wakeLock: null,
  pendingCandidates: [], incomingFrom: null, incomingKind: 'voice', incomingCaller: null,
};

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
function showToast(message, isError = false) {
  const toast = $('toast');
  toast.textContent = message;
  toast.className = `toast show${isError ? ' error' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.className = 'toast'; }, 3200);
}
function formatMessageTime(ts) {
  return new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}
function formatBytes(bytes = 0) {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const index = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** index).toFixed(index ? 1 : 0)} ${units[index]}`;
}
function memberById(id) {
  return state ? state.members.find((m) => m.id === id) || null : null;
}
function myMember() {
  return memberById(myId);
}
function textChannelById(id) {
  return state ? state.textChannels.find((c) => c.id === id) || null : null;
}
function voiceChannelById(id) {
  return state ? state.voiceChannels.find((c) => c.id === id) || null : null;
}
function avatarDisplay(person) {
  if (person && person.avatarImage) return 'image';
  if (person && person.avatarEmoji) return person.avatarEmoji;
  const name = (person && (person.displayName || person.name)) || '?';
  return name.trim().slice(0, 2).toUpperCase();
}
function makeAvatar(person, className = 'mini-avatar') {
  const el = document.createElement('div');
  el.className = className;
  const color = (person && person.color) || (person && person.avatarColor) || '#0EA5E9';
  el.style.setProperty('--person-color', color);
  el.style.setProperty('--avatar-bg', color);
  if (person && person.avatarImage) {
    const img = document.createElement('img');
    img.src = person.avatarImage;
    img.alt = '';
    el.appendChild(img);
  } else {
    el.textContent = avatarDisplay(person);
  }
  return el;
}
function inviteUrl() {
  return `${window.location.origin}/r/${slug}`;
}
function shortInviteText() {
  return `${window.location.host}/r/${slug}`;
}

/* ---------- Auth & profile ---------- */
let googleConfigured = false;
let googleUser = null;
function renderAuth() {
  const googleBtn = $('googleSignInBtn');
  const githubBtn = $('githubSignInBtn');
  googleBtn.classList.toggle('auth-active', profile.provider === 'Google');
  githubBtn.classList.toggle('auth-active', profile.provider === 'GitHub');
  $('googleLabel').textContent = profile.provider === 'Google' ? '✓ Google' : 'Sign in with Google';
  $('githubLabel').textContent = profile.provider === 'GitHub' ? '✓ GitHub' : 'Sign in with GitHub';
  const avatarBox = $('profileBtnAvatar');
  avatarBox.innerHTML = '';
  avatarBox.style.setProperty('--avatar-bg', profile.avatarColor || '#0EA5E9');
  if (profile.avatarImage) {
    const img = document.createElement('img');
    img.src = profile.avatarImage;
    avatarBox.appendChild(img);
  } else {
    avatarBox.textContent = avatarDisplay(profile);
  }
  $('profileBtnLabel').textContent = profile.provider === 'Guest' ? 'My Profile' : profile.name;
  $('profileBtn').title = profile.provider === 'Guest' ? 'My Profile (Guest)' : `${profile.name} • ${profile.provider}`;
  googleBtn.title = profile.provider === 'Google' && googleUser ? `Signed in as ${googleUser.email || googleUser.name}` : (googleConfigured ? 'Sign in with your real Google account' : 'Google login setup pending on server');
}
function emitProfile() {
  saveProfile();
  renderAuth();
  if (joinedRoom) {
    socket.emit('updateProfile', {
      name: profile.name,
      provider: profile.provider,
      avatarEmoji: profile.avatarEmoji,
      avatarColor: profile.avatarColor,
      avatarImage: profile.avatarImage || '',
      status: profile.status,
      noiseFilter: call.noiseFilter,
    });
  }
}
function signInGitHub() {
  if (profile.provider === 'GitHub') {
    showToast('Already signed in with GitHub.');
    openProfile();
    return;
  }
  const wasGuestName = !profile.name || profile.name.startsWith('Guest-');
  profile.provider = 'GitHub';
  if (wasGuestName) profile.name = 'Sam Carter';
  profile.avatarColor = '#334155';
  if (!profile.avatarImage) profile.avatarEmoji = '💻';
  emitProfile();
  showToast('Signed in with GitHub (demo profile).');
}
function startGoogleSignIn() {
  if (profile.provider === 'Google' && googleUser) {
    openProfile();
    return;
  }
  if (!googleConfigured) {
    showToast('Real Google login setup pending: server .env ma GOOGLE_CLIENT_ID ra GOOGLE_CLIENT_SECRET halna parcha.', true);
    return;
  }
  window.location.href = `/auth/google?room=${encodeURIComponent(slug)}`;
}
function applyGoogleUser(user) {
  if (!user) return;
  googleUser = user;
  profile.provider = 'Google';
  if (user.name) profile.name = user.name;
  if (user.picture) profile.avatarImage = user.picture;
  if (!profile.avatarColor) profile.avatarColor = '#0EA5E9';
  saveProfile();
  renderAuth();
}
async function loadGoogleStatus() {
  try {
    const response = await fetch('/auth/google/status', { credentials: 'same-origin', headers: { Accept: 'application/json' } });
    const data = await response.json().catch(() => ({}));
    googleConfigured = Boolean(data.configured);
    if (data.user) {
      applyGoogleUser(data.user);
      if (joinedRoom) emitProfile();
    } else if (profile.provider === 'Google') {
      // Session expired/restarted, or an old demo Google profile: do not claim a real Google login.
      profile.provider = 'Guest';
      googleUser = null;
      saveProfile();
      renderAuth();
      if (joinedRoom) emitProfile();
    }
  } catch {
    googleConfigured = false;
  }
  renderAuth();
}
(function handleAuthQueryParams() {
  const params = new URLSearchParams(window.location.search);
  const auth = params.get('auth');
  const authError = params.get('authError');
  if (auth === 'google') showToast('Google login successful!');
  if (authError) showToast(`Google login failed: ${authError}`, true);
  if (auth || authError) {
    params.delete('auth');
    params.delete('authError');
    const query = params.toString();
    window.history.replaceState({}, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
  }
})();
$('googleSignInBtn').addEventListener('click', startGoogleSignIn);
$('githubSignInBtn').addEventListener('click', signInGitHub);

function openModal(id) { $(id).classList.remove('hidden'); }
function closeModal(id) { $(id).classList.add('hidden'); }
document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
  backdrop.addEventListener('click', (event) => { if (event.target === backdrop) backdrop.classList.add('hidden'); });
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') document.querySelectorAll('.modal-backdrop').forEach((m) => m.classList.add('hidden'));
});

function renderDraftChoices() {
  const emojiBox = $('avatarEmojiChoices');
  emojiBox.innerHTML = '';
  AVATAR_EMOJIS.forEach((emoji) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `avatar-choice${draftProfile.avatarEmoji === emoji && !draftProfile.avatarImage ? ' active' : ''}`;
    btn.textContent = emoji;
    btn.addEventListener('click', () => {
      draftProfile.avatarEmoji = emoji;
      draftProfile.avatarImage = '';
      renderDraftChoices();
      updateProfilePreview();
    });
    emojiBox.appendChild(btn);
  });
  const colorBox = $('avatarColorChoices');
  colorBox.innerHTML = '';
  MEMBER_COLORS.forEach((color) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `avatar-choice color-choice${draftProfile.avatarColor === color ? ' active' : ''}`;
    btn.style.setProperty('--choice-color', color);
    btn.title = color;
    btn.addEventListener('click', () => {
      draftProfile.avatarColor = color;
      renderDraftChoices();
      updateProfilePreview();
    });
    colorBox.appendChild(btn);
  });
  const chipBox = $('statusPresetChips');
  chipBox.innerHTML = '';
  STATUS_PRESETS.forEach((status) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `status-chip${$('profileStatusInput').value === status ? ' active' : ''}`;
    btn.textContent = status;
    btn.addEventListener('click', () => {
      $('profileStatusInput').value = status;
      renderDraftChoices();
      updateProfilePreview();
    });
    chipBox.appendChild(btn);
  });
}
function updateProfilePreview() {
  if (!draftProfile) return;
  const preview = $('profileAvatarPreview');
  preview.innerHTML = '';
  preview.style.setProperty('--avatar-bg', draftProfile.avatarColor || '#0EA5E9');
  const name = $('profileNameInput').value.trim() || draftProfile.name;
  const status = $('profileStatusInput').value.trim() || 'Online';
  if (draftProfile.avatarImage) {
    const img = document.createElement('img');
    img.src = draftProfile.avatarImage;
    preview.appendChild(img);
  } else {
    preview.textContent = draftProfile.avatarEmoji || name.slice(0, 1).toUpperCase();
  }
  $('profilePreviewName').textContent = name;
  $('profilePreviewStatus').textContent = status;
  $('profileProviderBadge').textContent = draftProfile.provider === 'Guest'
    ? 'Guest session — sign in from the top-right anytime.'
    : (draftProfile.provider === 'Google' ? `Signed in with Google${googleUser && googleUser.email ? ` • ${googleUser.email}` : ''}` : 'GitHub demo profile');
}
async function refreshDevices() {
  const micSelect = $('micDeviceSelect');
  const speakerSelect = $('speakerDeviceSelect');
  const currentMic = draftProfile ? draftProfile.micDeviceId : profile.micDeviceId;
  const currentSpeaker = draftProfile ? draftProfile.speakerDeviceId : profile.speakerDeviceId;
  micSelect.innerHTML = '<option value="">Default microphone</option>';
  speakerSelect.innerHTML = '<option value="">Default speaker</option>';
  if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    let micIndex = 1;
    let speakerIndex = 1;
    devices.filter((d) => d.kind === 'audioinput').forEach((device) => {
      const option = document.createElement('option');
      option.value = device.deviceId;
      option.textContent = device.label || `Microphone ${micIndex++}`;
      micSelect.appendChild(option);
    });
    devices.filter((d) => d.kind === 'audiooutput').forEach((device) => {
      const option = document.createElement('option');
      option.value = device.deviceId;
      option.textContent = device.label || `Speaker ${speakerIndex++}`;
      speakerSelect.appendChild(option);
    });
    micSelect.value = currentMic || '';
    speakerSelect.value = currentSpeaker || '';
  } catch {}
}
function openProfile() {
  draftProfile = { ...profile };
  $('profileNameInput').value = draftProfile.name || '';
  $('profileStatusInput').value = draftProfile.status || 'Online';
  $('micDeviceSelect').value = draftProfile.micDeviceId || '';
  $('speakerDeviceSelect').value = draftProfile.speakerDeviceId || '';
  $('signOutBtn').disabled = draftProfile.provider === 'Guest';
  renderDraftChoices();
  updateProfilePreview();
  openModal('profileModal');
  refreshDevices();
  setTimeout(() => $('profileNameInput').focus(), 30);
}
$('profileBtn').addEventListener('click', openProfile);
$('closeProfileBtn').addEventListener('click', () => closeModal('profileModal'));
$('profileNameInput').addEventListener('input', updateProfilePreview);
$('profileStatusInput').addEventListener('input', () => { renderDraftChoices(); updateProfilePreview(); });
$('refreshDevicesBtn').addEventListener('click', async () => {
  draftProfile.micDeviceId = $('micDeviceSelect').value;
  draftProfile.speakerDeviceId = $('speakerDeviceSelect').value;
  await refreshDevices();
  showToast('Devices refreshed.');
});
$('avatarUploadInput').addEventListener('change', async (event) => {
  const file = event.target.files && event.target.files[0];
  if (!file || !draftProfile) return;
  if (!file.type.startsWith('image/')) {
    showToast('Please choose an image for your avatar.', true);
    return;
  }
  try {
    const dataUrl = await resizeAvatar(file);
    draftProfile.avatarImage = dataUrl;
    renderDraftChoices();
    updateProfilePreview();
  } catch {
    showToast('Could not use that avatar image.', true);
  }
});
function resizeAvatar(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const size = 256;
      const canvasEl = document.createElement('canvas');
      canvasEl.width = size;
      canvasEl.height = size;
      const c = canvasEl.getContext('2d');
      const scale = Math.max(size / img.width, size / img.height);
      const w = img.width * scale;
      const h = img.height * scale;
      c.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
      URL.revokeObjectURL(url);
      resolve(canvasEl.toDataURL('image/jpeg', 0.86));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('bad image')); };
    img.src = url;
  });
}
$('profileForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!draftProfile) return;
  const oldMic = profile.micDeviceId;
  profile = {
    ...profile,
    ...draftProfile,
    name: $('profileNameInput').value.trim() || profile.name,
    status: $('profileStatusInput').value.trim() || 'Online',
    micDeviceId: $('micDeviceSelect').value || '',
    speakerDeviceId: $('speakerDeviceSelect').value || '',
  };
  call.noiseFilter = Boolean(profile.noiseFilter);
  emitProfile();
  closeModal('profileModal');
  showToast('Profile saved.');
  if ('setSinkId' in document.createElement('audio')) {
    document.querySelectorAll('audio[data-peer]').forEach((audio) => applySpeaker(audio));
  }
  if (call.joined && oldMic !== profile.micDeviceId) {
    await replaceAudioTrack();
  }
});
$('signOutBtn').addEventListener('click', async () => {
  const hadGoogleSession = profile.provider === 'Google' || Boolean(googleUser);
  profile.provider = 'Guest';
  googleUser = null;
  if (profile.name === 'Alex Morgan' || profile.name === 'Sam Carter') {
    profile.name = `Guest-${Math.floor(1000 + Math.random() * 9000)}`;
  }
  profile.avatarImage = '';
  profile.avatarEmoji = '😀';
  if (hadGoogleSession) {
    try { await fetch('/auth/google/logout', { method: 'POST', credentials: 'same-origin' }); } catch {}
  }
  emitProfile();
  closeModal('profileModal');
  showToast('Signed out. You are browsing as a guest.');
});

/* ---------- Socket room ---------- */
socket.on('connect', () => {
  socket.emit('joinRoom', { slug, profile });
});
socket.on('disconnect', () => {
  joinedRoom = false;
  speakingPlayers.clear();
  $('roomStatusText').textContent = 'Reconnecting...';
});
socket.on('roomError', (message) => showToast(message, true));
socket.on('roomJoined', ({ playerId, state: roomState }) => {
  myId = playerId;
  state = roomState;
  joinedRoom = true;
  messagesByChannel = roomState.messagesByChannel || {};
  lastRenderedSignature = '';
  if (call.joined && call.channelId) {
    cleanupPeers();
    socket.emit('voiceJoin', { channelId: call.channelId });
    if (call.cameraOn) socket.emit('cameraState', { on: true, trackId: call.videoTrack ? call.videoTrack.id : '' });
    if (call.screenSharing) socket.emit('screenState', { on: true, trackId: call.screenTrack ? call.screenTrack.id : '' });
  }
  renderState(true);
  maybeRestoreIncomingCall();
  if ('Notification' in window && Notification.permission === 'granted') ensurePushSubscription(true);
});
socket.on('roomUpdated', (roomState) => {
  state = roomState;
  messagesByChannel = roomState.messagesByChannel || messagesByChannel;
  renderState(false);
  refreshDmHeader();
  refreshCallPeerLabels();
});
socket.on('channelCreated', ({ kind, channel }) => {
  if (kind === 'text') selectTextChannel(channel.id, false);
  if (kind === 'voice' && !call.joined) {
    activeVoiceChannelId = channel.id;
    localStorage.setItem(`neptalks:${slug}:voice`, channel.id);
  }
});

/* ---------- Invite ---------- */
async function copyInviteLink() {
  const link = inviteUrl();
  let copied = false;
  try {
    await navigator.clipboard.writeText(link);
    copied = true;
  } catch {
    const textarea = document.createElement('textarea');
    textarea.value = link;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    try { copied = document.execCommand('copy'); } catch {}
    textarea.remove();
  }
  if (copied) showToast('Copied! Invite link ready to share.');
  else window.prompt('Copy this invite link:', link);
  const btn = $('copyInviteBtn');
  const original = btn.innerHTML;
  btn.textContent = 'Copied!';
  setTimeout(() => { btn.innerHTML = original; }, 1600);
}
$('copyInviteBtn').addEventListener('click', copyInviteLink);
$('inviteBoxBtn').addEventListener('click', copyInviteLink);
$('joinVoiceRoomBtn').addEventListener('click', () => {
  if (call.joined) {
    showToast(`You are already in ${voiceChannelById(call.channelId)?.name || 'voice'}.`);
    if (isMobileApp()) setMobileView('voice');
    else $('voicePanel').scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
  joinVoiceChannel(activeVoiceChannelId || 'main-lounge');
});

/* ---------- Nav tabs ---------- */
document.querySelectorAll('[data-nav]').forEach((button) => {
  button.addEventListener('click', () => {
    document.querySelectorAll('.pill-tab').forEach((b) => b.classList.toggle('active', b === button));
    const target = button.dataset.nav;
    if (target === 'home') {
      if (isMobileApp()) setMobileView('chat');
      else window.scrollTo({ top: 0, behavior: 'smooth' });
    }
    if (target === 'rooms') {
      if (isMobileApp()) openChannelsDrawer();
      else $('channelsPanel').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    if (target === 'voice') {
      if (isMobileApp()) setMobileView('voice');
      else $('voicePanel').scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (!call.joined) joinVoiceChannel(activeVoiceChannelId || 'main-lounge');
    }
    if (target === 'files') openFiles();
    if (target === 'rules') openModal('rulesModal');
  });
});
/* ---------- Mobile app (Discord-style drawer + bottom tabs) ---------- */
function isMobileApp() {
  return window.matchMedia('(max-width: 900px)').matches;
}
function updateMobileTitle() {
  const title = $('mobileChannelTitle');
  if (!title) return;
  if (document.body.dataset.mobileView === 'voice') {
    title.textContent = `🔊 ${$('activeVoiceName')?.textContent || 'Voice'}`;
  } else {
    title.textContent = $('activeTextName')?.textContent || '#general-chat';
  }
}
function setMobileView(view) {
  document.body.dataset.mobileView = view;
  document.querySelectorAll('.mobile-tab[data-mobile-view]').forEach((tab) => {
    const active = tab.dataset.mobileView === view;
    tab.classList.toggle('active', active);
    if (active) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  });
  updateMobileTitle();
}
function openChannelsDrawer() {
  document.body.classList.add('channels-open');
  $('mobileMenuBtn')?.setAttribute('aria-expanded', 'true');
}
function closeChannelsDrawer() {
  document.body.classList.remove('channels-open');
  $('mobileMenuBtn')?.setAttribute('aria-expanded', 'false');
}
function updateMobileTabBadges() {
  const total = Object.values(unreadCounts).reduce((sum, n) => sum + n, 0);
  const badge = $('mobileChatBadge');
  if (badge) {
    badge.textContent = total > 9 ? '9+' : String(total);
    badge.classList.toggle('hidden', !total);
  }
  document.querySelector('.mobile-tab[data-mobile-view="voice"]')?.classList.toggle('in-call', Boolean(call.joined));
}
$('mobileMenuBtn')?.addEventListener('click', () => {
  if (document.body.classList.contains('channels-open')) closeChannelsDrawer();
  else openChannelsDrawer();
});
$('closeChannelsBtn')?.addEventListener('click', closeChannelsDrawer);
$('drawerBackdrop')?.addEventListener('click', closeChannelsDrawer);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeChannelsDrawer();
});
document.querySelectorAll('.mobile-tab[data-mobile-view]').forEach((tab) => {
  tab.addEventListener('click', () => {
    const view = tab.dataset.mobileView;
    if (view === 'voice') {
      setMobileView('voice');
      closeChannelsDrawer();
      if (!call.joined) joinVoiceChannel(activeVoiceChannelId || 'main-lounge');
    } else {
      setMobileView('chat');
      closeChannelsDrawer();
    }
  });
});
$('mobileChannelsTab')?.addEventListener('click', openChannelsDrawer);
$('mobileProfileTab')?.addEventListener('click', () => $('profileBtn')?.click());
$('mobileCopyInviteBtn')?.addEventListener('click', () => { closeChannelsDrawer(); copyInviteLink(); });
$('mobileJoinVoiceBtn')?.addEventListener('click', () => {
  closeChannelsDrawer();
  if (!call.joined) joinVoiceChannel(activeVoiceChannelId || 'main-lounge');
  else setMobileView('voice');
});
$('mobileFilesBtn')?.addEventListener('click', () => { closeChannelsDrawer(); openFiles(); });
$('mobileRulesBtn')?.addEventListener('click', () => { closeChannelsDrawer(); openModal('rulesModal'); });
$('mobileGoogleBtn')?.addEventListener('click', startGoogleSignIn);
$('mobileGithubBtn')?.addEventListener('click', signInGitHub);
try {
  window.matchMedia('(max-width: 900px)').addEventListener('change', (event) => {
    if (!event.matches) closeChannelsDrawer();
  });
} catch {}
setMobileView(document.body.dataset.mobileView || 'chat');

$('closeFilesBtn').addEventListener('click', () => closeModal('filesModal'));
$('closeRulesBtn').addEventListener('click', () => closeModal('rulesModal'));

/* ---------- Channels ---------- */
function selectTextChannel(channelId, focusComposer = false) {
  activeTextChannelId = channelId;
  localStorage.setItem(`neptalks:${slug}:text`, channelId);
  delete unreadCounts[channelId];
  lastRenderedSignature = '';
  renderSidebar();
  renderChatHeader();
  renderMessages(true);
  renderTyping([]);
  if (focusComposer) $('messageInput').focus();
  if (isMobileApp()) { closeChannelsDrawer(); setMobileView('chat'); }
}
$('addTextChannelBtn').addEventListener('click', () => {
  $('addTextChannelForm').classList.remove('hidden');
  $('newTextChannelInput').focus();
});
$('cancelTextChannelBtn').addEventListener('click', () => {
  $('addTextChannelForm').classList.add('hidden');
  $('newTextChannelInput').value = '';
});
$('addTextChannelForm').addEventListener('submit', (event) => {
  event.preventDefault();
  const name = $('newTextChannelInput').value.trim();
  if (!name) return;
  socket.emit('createTextChannel', { name }, (res) => {
    if (!res || !res.ok) {
      showToast((res && res.error) || 'Could not create channel.', true);
      return;
    }
    $('addTextChannelForm').classList.add('hidden');
    $('newTextChannelInput').value = '';
    showToast(`#${res.channel.name} created.`);
  });
});
$('addVoiceChannelBtn').addEventListener('click', () => {
  $('addVoiceChannelForm').classList.remove('hidden');
  $('newVoiceChannelInput').focus();
});
$('cancelVoiceChannelBtn').addEventListener('click', () => {
  $('addVoiceChannelForm').classList.add('hidden');
  $('newVoiceChannelInput').value = '';
});
$('addVoiceChannelForm').addEventListener('submit', (event) => {
  event.preventDefault();
  const name = $('newVoiceChannelInput').value.trim();
  if (!name) return;
  socket.emit('createVoiceChannel', { name }, (res) => {
    if (!res || !res.ok) {
      showToast((res && res.error) || 'Could not create voice channel.', true);
      return;
    }
    $('addVoiceChannelForm').classList.add('hidden');
    $('newVoiceChannelInput').value = '';
    showToast(`${res.channel.name} voice channel created. Click it to join.`);
  });
});
function renderSidebar() {
  if (!state) return;
  const textList = $('textChannelList');
  textList.innerHTML = '';
  state.textChannels.forEach((channel) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `channel-btn${channel.id === activeTextChannelId ? ' active' : ''}`;
    const hash = document.createElement('span');
    hash.textContent = '#';
    const name = document.createElement('span');
    name.className = 'channel-name';
    name.textContent = channel.name;
    btn.append(hash, name);
    if (unreadCounts[channel.id]) {
      const badge = document.createElement('span');
      badge.className = 'unread-badge';
      badge.textContent = unreadCounts[channel.id] > 9 ? '9+' : String(unreadCounts[channel.id]);
      btn.appendChild(badge);
    }
    btn.addEventListener('click', () => selectTextChannel(channel.id));
    textList.appendChild(btn);
  });

  const voiceList = $('voiceChannelList');
  voiceList.innerHTML = '';
  state.voiceChannels.forEach((channel) => {
    const wrap = document.createElement('div');
    const btn = document.createElement('button');
    btn.type = 'button';
    const activeChannelId = call.joined ? call.channelId : activeVoiceChannelId;
    btn.className = `channel-btn${channel.id === activeChannelId ? ' active' : ''}`;
    const icon = document.createElement('span');
    icon.textContent = '🔊';
    const name = document.createElement('span');
    name.className = 'channel-name';
    name.textContent = channel.name;
    const members = state.members.filter((m) => m.voiceChannelId === channel.id && m.inVoice);
    const count = document.createElement('span');
    count.className = 'channel-count';
    count.textContent = members.length ? `${members.length} in call` : '';
    btn.append(icon, name, count);
    btn.addEventListener('click', () => joinVoiceChannel(channel.id));
    wrap.appendChild(btn);
    if (members.length) {
      const stack = document.createElement('div');
      stack.className = 'voice-participants';
      members.forEach((member) => {
        const chip = document.createElement('span');
        chip.className = 'voice-participant-chip';
        chip.appendChild(makeAvatar(member, 'mini-avatar'));
        const label = document.createElement('span');
        label.textContent = `${member.displayName.split(' ')[0]}${member.muted ? ' 🎙✕' : ''}${member.cameraOn ? ' 🎥' : ''}`;
        chip.appendChild(label);
        stack.appendChild(chip);
      });
      wrap.appendChild(stack);
    }
    voiceList.appendChild(wrap);
  });
  const memberList = $('memberList');
  if (memberList) {
    memberList.innerHTML = '';
    state.members.forEach((member) => {
      if (member.id === myId) return;
      const row = document.createElement('div');
      row.className = 'member-row';
      row.appendChild(makeAvatar(member, 'mini-avatar'));
      const name = document.createElement('span');
      name.className = 'member-name';
      name.textContent = member.displayName;
      row.appendChild(name);
      if (member.inVoice) {
        const st = document.createElement('span');
        st.className = 'member-status';
        st.textContent = '🔊 in voice';
        row.appendChild(st);
      }
      if (dmUnread[member.id]) {
        const badge = document.createElement('span');
        badge.className = 'dm-unread';
        badge.textContent = dmUnread[member.id] > 9 ? '9+' : String(dmUnread[member.id]);
        row.appendChild(badge);
      }
      const callBtn = document.createElement('button');
      callBtn.type = 'button';
      callBtn.className = 'member-call-btn';
      callBtn.textContent = '📞';
      callBtn.title = `Voice call ${member.displayName}`;
      callBtn.addEventListener('click', (event) => { event.stopPropagation(); startDmCall(member.id, 'voice'); });
      row.appendChild(callBtn);
      row.addEventListener('click', () => openDm(member.id));
      memberList.appendChild(row);
    });
  }
  updateMobileTabBadges();
}
function renderChatHeader() {
  const channel = textChannelById(activeTextChannelId);
  $('activeTextName').textContent = `#${channel ? channel.name : activeTextChannelId}`;
  $('chatMemberCount').textContent = state ? `${state.members.length} online` : 'Connecting...';
  updateMobileTitle();
}

/* ---------- Messages ---------- */
function messageSignature(messages) {
  return messages.map((m) => {
    const reactions = Object.entries(m.reactions || {}).map(([emoji, users]) => `${emoji}:${users.length}`).join(',');
    return `${m.id}|${m.ts}|${m.text}|${m.deleted ? 'DEL' : ''}${m.unsent ? 'UNSENT' : ''}|${m.replyTo ? m.replyTo.messageId : ''}|${m.forwardedFrom || ''}|${m.repostedFrom ? m.repostedFrom.authorName : ''}|${m.linkPreview ? m.linkPreview.url : ''}|${m.callMeta ? m.callMeta.status : ''}|${m.attachment ? m.attachment.name : ''}|${m.attachment && m.attachment.peaks ? m.attachment.peaks.length : ''}|${reactions}`;
  }).join(';;');
}
function linkifyText(text) {
  const fragment = document.createDocumentFragment();
  const parts = String(text || '').split(/(\bhttps?:\/\/[^\s<]+|\bwww\.[^\s<]+)/gi);
  parts.forEach((part) => {
    if (/^(https?:\/\/|www\.)/i.test(part)) {
      const a = document.createElement('a');
      a.href = part.toLowerCase().startsWith('www.') ? `https://${part}` : part;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = part;
      fragment.appendChild(a);
    } else {
      fragment.appendChild(document.createTextNode(part));
    }
  });
  return fragment;
}
function makeAttachmentElement(message) {
  const wrap = document.createElement('div');
  wrap.className = 'message-attachment';
  const attachment = message.attachment;
  if (!attachment) return wrap;
  if (attachment.type && attachment.type.startsWith('image/') && attachment.dataUrl) {
    const a = document.createElement('a');
    a.href = attachment.dataUrl;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    const img = document.createElement('img');
    img.className = 'attachment-image';
    img.src = attachment.dataUrl;
    img.alt = attachment.name || 'Image attachment';
    a.appendChild(img);
    wrap.appendChild(a);
    return wrap;
  }
  const chip = document.createElement(attachment.dataUrl ? 'a' : 'span');
  chip.className = 'file-chip';
  if (attachment.dataUrl) {
    chip.href = attachment.dataUrl;
    chip.download = attachment.name;
  }
  const icon = document.createElement('span');
  icon.textContent = '📄';
  const name = document.createElement('span');
  name.textContent = attachment.name || 'file';
  const size = document.createElement('small');
  size.textContent = formatBytes(attachment.size || 0);
  chip.append(icon, name, size);
  wrap.appendChild(chip);
  return wrap;
}
function renderMessages(force = false) {
  const box = $('messagesBox');
  const messages = messagesByChannel[activeTextChannelId] || [];
  const signature = `${activeTextChannelId}:${messageSignature(messages)}`;
  if (!force && signature === lastRenderedSignature) return;
  const wasNearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 160;
  box.innerHTML = '';
  if (!messages.length) {
    const empty = document.createElement('div');
    empty.className = 'muted';
    empty.style.padding = '18px 4px';
    empty.textContent = `No messages in #${activeTextChannelId} yet. Say hello!`;
    box.appendChild(empty);
  }
  messages.forEach((message) => {
    const row = document.createElement('div');
    row.className = `message-row${message.authorId === 'system' ? ' system-message' : ''}${message.channelId === 'posts' ? ' post-card' : ''}`;
    row.dataset.msgRow = message.id;
    const swipeHint = document.createElement('span');
    swipeHint.className = 'msg-swipe-hint';
    swipeHint.textContent = '↩';
    row.appendChild(swipeHint);
    const swipeWrap = document.createElement('div');
    swipeWrap.className = 'msg-swipe';
    if (message.authorId !== 'system') {
      swipeWrap.appendChild(makeAvatar(message, 'message-avatar'));
    }
    const body = document.createElement('div');
    body.className = 'message-body';
    if (message.authorId !== 'system') {
      const meta = document.createElement('div');
      meta.className = 'message-meta';
      const author = document.createElement('span');
      author.className = 'message-author';
      author.textContent = message.authorName;
      meta.appendChild(author);
      if (message.provider && message.provider !== 'Guest') {
        const badge = document.createElement('span');
        badge.className = 'provider-badge';
        badge.textContent = message.provider;
        meta.appendChild(badge);
      }
      const liveAuthor = memberById(message.authorId);
      if (liveAuthor && liveAuthor.status && liveAuthor.status !== 'Online') {
        const status = document.createElement('span');
        status.className = 'message-status';
        status.textContent = liveAuthor.status;
        meta.appendChild(status);
      }
      const time = document.createElement('span');
      time.className = 'message-time';
      time.textContent = formatMessageTime(message.ts);
      time.title = new Date(message.ts).toLocaleString();
      meta.appendChild(time);
      if (!message.deleted && !message.callMeta) {
        const menuBtn = document.createElement('button');
        menuBtn.type = 'button';
        menuBtn.className = 'msg-menu-btn';
        menuBtn.textContent = '⋮';
        menuBtn.title = 'Message options';
        menuBtn.setAttribute('aria-label', 'Message options');
        menuBtn.addEventListener('click', (event) => {
          event.stopPropagation();
          openMsgMenu(menuBtn, message, { scope: 'channel', channelId: activeTextChannelId });
        });
        meta.appendChild(menuBtn);
      }
      body.appendChild(meta);
    }
    if (message.deleted) {
      const tomb = document.createElement('div');
      tomb.className = 'tombstone';
      tomb.textContent = message.unsent ? '🚫 This message was unsent' : '🗑 This message was deleted';
      body.appendChild(tomb);
      swipeWrap.appendChild(body);
      row.appendChild(swipeWrap);
      box.appendChild(row);
      return;
    }
    if (message.callMeta) {
      body.appendChild(makeCallLogElement(message, null));
      swipeWrap.appendChild(body);
      row.appendChild(swipeWrap);
      box.appendChild(row);
      return;
    }
    if (message.forwardedFrom) {
      const fwd = document.createElement('div');
      fwd.className = 'forwarded-label';
      fwd.textContent = `↪ Forwarded from ${message.forwardedFrom}`;
      body.appendChild(fwd);
    }
    if (message.repostedFrom) {
      const rep = document.createElement('div');
      rep.className = 'forwarded-label';
      rep.textContent = `🔁 Reposted from ${message.repostedFrom.authorName} in #${message.repostedFrom.channelName}`;
      body.appendChild(rep);
    }
    if (message.replyTo) {
      body.appendChild(makeQuoteElement(message.replyTo));
    }
    const textEl = document.createElement('div');
    textEl.className = 'message-text';
    textEl.appendChild(linkifyText(message.text || ''));
    body.appendChild(textEl);
    if (message.attachment && message.attachment.kind === 'voice') body.appendChild(makeVoiceElement(message));
    else if (message.attachment) body.appendChild(makeAttachmentElement(message));
    if (message.linkPreview) body.appendChild(makeLinkPreviewElement(message.linkPreview));

    const reactionsRow = document.createElement('div');
    reactionsRow.className = 'reactions-row';
    Object.entries(message.reactions || {}).forEach(([emoji, users]) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = `reaction-chip${users.includes(myId) ? ' mine' : ''}`;
      chip.textContent = `${emoji} ${users.length}`;
      chip.title = 'Toggle reaction';
      chip.addEventListener('click', () => socket.emit('addReaction', { channelId: activeTextChannelId, messageId: message.id, emoji }));
      reactionsRow.appendChild(chip);
    });
    const picker = document.createElement('span');
    picker.className = 'reaction-picker hidden';
    REACTION_OPTIONS.forEach((emoji) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = emoji;
      btn.addEventListener('click', () => {
        socket.emit('addReaction', { channelId: activeTextChannelId, messageId: message.id, emoji });
        lastRenderedSignature = '';
      });
      picker.appendChild(btn);
    });
    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'reaction-add';
    addBtn.textContent = '😊 +';
    addBtn.addEventListener('click', () => picker.classList.toggle('hidden'));
    reactionsRow.append(addBtn, picker);
    body.appendChild(reactionsRow);
    swipeWrap.appendChild(body);
    row.appendChild(swipeWrap);
    attachMessageSwipe(row, swipeWrap, message, { scope: 'channel', channelId: activeTextChannelId });
    box.appendChild(row);
  });
  lastRenderedSignature = signature;
  if (wasNearBottom || force) box.scrollTop = box.scrollHeight;
}
socket.on('messageCreated', (message) => {
  messagesByChannel[message.channelId] = messagesByChannel[message.channelId] || [];
  if (!messagesByChannel[message.channelId].some((m) => m.id === message.id)) {
    messagesByChannel[message.channelId].push(message);
  }
  if (message.channelId === activeTextChannelId) {
    renderMessages(true);
    $('messagesBox').scrollTop = $('messagesBox').scrollHeight;
  } else if (message.authorId !== myId) {
    unreadCounts[message.channelId] = (unreadCounts[message.channelId] || 0) + 1;
    renderSidebar();
  }
});
socket.on('messageUpdated', ({ channelId, message }) => {
  const list = messagesByChannel[channelId] || [];
  const index = list.findIndex((m) => m.id === message.id);
  if (index >= 0) list[index] = message;
  if (channelId === activeTextChannelId) renderMessages(true);
});
/* ---------- Message actions: reply / forward / delete / swipe ---------- */
function formatClockMs(ms) {
  const s = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
function snippetOfMessage(message) {
  if (!message) return '';
  if (message.attachment && message.attachment.kind === 'voice') return '🎙 Voice message';
  const text = String(message.text || message.attachment?.name || '').trim();
  return text.length > 70 ? `${text.slice(0, 70)}…` : text;
}
function makeQuoteElement(replyTo) {
  const q = document.createElement('div');
  q.className = 'reply-quote';
  q.title = 'Jump to original message';
  const author = document.createElement('span');
  author.className = 'rq-author';
  author.textContent = replyTo.authorName || 'Unknown';
  const snippet = document.createElement('span');
  snippet.className = 'rq-snippet';
  snippet.textContent = replyTo.kind === 'voice' ? '🎙 Voice message' : (replyTo.snippet || '');
  q.append(author, snippet);
  q.addEventListener('click', () => {
    const el = document.querySelector(`[data-msg-row="${CSS.escape(replyTo.messageId)}"]`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.classList.remove('msg-flash');
      void el.offsetWidth;
      el.classList.add('msg-flash');
    }
  });
  return q;
}
function makeCallLogElement(message, callbackPeerId) {
  const meta = message.callMeta || {};
  const wrap = document.createElement('div');
  wrap.className = `call-log${meta.status === 'ended' ? ' ended' : ''}`;
  const icon = document.createElement('span');
  icon.className = 'cl-icon';
  icon.textContent = meta.status === 'missed' ? '📞' : meta.kind === 'video' ? '📹' : '📞';
  const texts = document.createElement('span');
  texts.className = 'call-log-text';
  const strong = document.createElement('strong');
  strong.textContent = meta.status === 'missed' ? 'Missed call' : `Call ended · ${formatClockMs((meta.durationSec || 0) * 1000)}`;
  const sub = document.createElement('span');
  sub.textContent = `${meta.kind === 'video' ? 'Video' : 'Voice'} call · ${formatMessageTime(message.ts)}`;
  texts.append(strong, sub);
  wrap.append(icon, texts);
  if (meta.status === 'missed') {
    const peerId = callbackPeerId || (meta.callerId === myId ? meta.calleeId : meta.callerId);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'callback-btn';
    btn.textContent = '↩ Call back';
    btn.addEventListener('click', () => startDmCall(peerId, meta.kind === 'video' ? 'video' : 'voice'));
    wrap.appendChild(btn);
  }
  return wrap;
}
function updateReplyChip(scope) {
  if (scope === 'dm') {
    const chip = $('dmReplyChip');
    if (!dmReplyDraft) { chip.classList.add('hidden'); return; }
    chip.classList.remove('hidden');
    $('dmReplyChipText').textContent = `Replying to ${dmReplyDraft.authorName}: ${dmReplyDraft.snippet}`;
  } else {
    const chip = $('replyChip');
    if (!channelReplyDraft) { chip.classList.add('hidden'); return; }
    chip.classList.remove('hidden');
    $('replyChipText').textContent = `Replying to ${channelReplyDraft.authorName}: ${channelReplyDraft.snippet}`;
  }
}
function setReplyDraft(ctx, message) {
  const draft = { messageId: message.id, authorName: message.authorName, snippet: snippetOfMessage(message) };
  if (ctx.scope === 'dm') {
    dmReplyDraft = draft;
    updateReplyChip('dm');
    $('dmInput').focus();
  } else {
    channelReplyDraft = draft;
    updateReplyChip('channel');
    $('messageInput').focus();
  }
}
function clearReplyDraft(scope) {
  if (scope === 'dm') { dmReplyDraft = null; updateReplyChip('dm'); }
  else { channelReplyDraft = null; updateReplyChip('channel'); }
}
$('replyChipCancel').addEventListener('click', () => clearReplyDraft('channel'));
$('dmReplyChipCancel').addEventListener('click', () => clearReplyDraft('dm'));

function openMsgMenu(anchor, message, ctx) {
  msgMenuContext = { message, ctx };
  const menu = $('msgMenu');
  $('msgMenuDelete').textContent = message.authorId === myId ? '🚫 Unsend' : '🗑 Delete';
  menu.classList.remove('hidden');
  const r = anchor.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - 190))}px`;
  menu.style.top = `${Math.min(r.bottom + 6, window.innerHeight - 160)}px`;
}
function closeMsgMenu() {
  $('msgMenu').classList.add('hidden');
  msgMenuContext = null;
}
$('msgMenu').addEventListener('click', (event) => {
  const btn = event.target.closest('button[data-action]');
  if (!btn || !msgMenuContext) return;
  const { message, ctx } = msgMenuContext;
  const action = btn.dataset.action;
  closeMsgMenu();
  if (action === 'reply') setReplyDraft(ctx, message);
  else if (action === 'forward') openForwardModal(message, ctx);
  else if (action === 'repost') {
    if (ctx.scope === 'dm') socket.emit('repostMessage', { scope: 'dm', withUserId: ctx.peerId, messageId: message.id });
    else socket.emit('repostMessage', { scope: 'channel', channelId: ctx.channelId, messageId: message.id });
  }
  else if (action === 'delete') {
    if (ctx.scope === 'dm') socket.emit('deleteMessage', { scope: 'dm', withUserId: ctx.peerId, messageId: message.id });
    else socket.emit('deleteMessage', { scope: 'channel', channelId: ctx.channelId, messageId: message.id });
  }
});
document.addEventListener('click', (event) => {
  const menu = $('msgMenu');
  if (!menu.classList.contains('hidden') && !menu.contains(event.target) && !event.target.closest('.msg-menu-btn')) closeMsgMenu();
});

function openForwardModal(message, ctx) {
  forwardContext = { message, ctx };
  const list = $('forwardList');
  list.innerHTML = '';
  const addItem = (label, sub, onPick) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'forward-item';
    const txt = document.createElement('span');
    txt.textContent = label;
    const small = document.createElement('span');
    small.className = 'muted';
    small.textContent = sub;
    btn.append(txt, small);
    btn.addEventListener('click', onPick);
    list.appendChild(btn);
  };
  (state?.textChannels || []).forEach((ch) => {
    if (ctx.scope === 'channel' && ch.id === ctx.channelId) return;
    addItem(`# ${ch.name}`, 'Text channel', () => doForward({ targetKind: 'channel', targetId: ch.id }));
  });
  (state?.members || []).forEach((m) => {
    if (m.id === myId) return;
    if (ctx.scope === 'dm' && m.id === ctx.peerId) return;
    addItem(m.displayName, 'Direct message', () => doForward({ targetKind: 'dm', targetId: m.id }));
  });
  if (!list.children.length) list.innerHTML = '<p class="muted">No other channels or people yet.</p>';
  openModal('forwardModal');
}
function closeForwardModal() {
  $('forwardModal').classList.add('hidden');
  forwardContext = null;
}
function doForward(target) {
  if (!forwardContext) return;
  const { message, ctx } = forwardContext;
  const payload = { scope: ctx.scope, messageId: message.id, ...target };
  if (ctx.scope === 'dm') payload.withUserId = ctx.peerId;
  else payload.channelId = ctx.channelId;
  socket.emit('forwardMessage', payload);
  closeForwardModal();
}
$('closeForwardBtn').addEventListener('click', closeForwardModal);
socket.on('messageForwarded', () => showToast('Message forwarded.'));
socket.on('messageReposted', () => showToast('Reposted to #posts.'));
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') { closeMsgMenu(); closeForwardModal(); }
});

function attachMessageSwipe(row, wrap, message, ctx) {
  if (message.deleted || message.callMeta || message.authorId === 'system') return;
  const hint = row.querySelector('.msg-swipe-hint');
  let startX = 0; let startY = 0; let dragging = false; let decided = false;
  row.addEventListener('pointerdown', (event) => {
    if (event.target.closest('button, a, input, textarea, img, .voice-msg, .reply-quote')) return;
    startX = event.clientX; startY = event.clientY; dragging = false; decided = false;
  });
  row.addEventListener('pointermove', (event) => {
    if (!startX) return;
    const dx = event.clientX - startX;
    const dy = event.clientY - startY;
    if (!decided && Math.abs(dx) > 9) {
      decided = true;
      if (Math.abs(dx) > Math.abs(dy) * 1.4 && dx > 0) { dragging = true; row.classList.add('swiping'); }
    }
    if (dragging) {
      const x = Math.max(0, Math.min(dx, 96));
      wrap.style.transform = `translateX(${x}px)`;
      if (hint) hint.style.opacity = String(Math.min(1, x / 64));
    }
  });
  const endSwipe = (event) => {
    if (dragging && event.clientX - startX > 64) setReplyDraft(ctx, message);
    dragging = false;
    wrap.style.transform = '';
    if (hint) hint.style.opacity = '0';
    row.classList.remove('swiping');
    startX = 0;
  };
  row.addEventListener('pointerup', endSwipe);
  row.addEventListener('pointercancel', endSwipe);
}

/* ---------- Voice messages ---------- */
function seededBars(id, count) {
  let h = 2166136261;
  const s = String(id || 'voice');
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  let a = h >>> 0 || 1;
  const rnd = () => { a = (Math.imul(a, 1664525) + 1013904223) >>> 0; return a / 4294967296; };
  const bars = [];
  let v = 0.5;
  for (let i = 0; i < count; i++) {
    v = Math.min(1, Math.max(0.18, v + (rnd() - 0.5) * 0.6));
    bars.push(v);
  }
  return bars;
}
function refreshVoiceButtons() {
  document.querySelectorAll('.voice-msg').forEach((el) => {
    const btn = el.querySelector('.voice-play-btn');
    if (!btn) return;
    const mine = el.dataset.voiceId === voiceAudio.dataset.msgId;
    btn.textContent = mine && !voiceAudio.paused ? '⏸' : '▶';
    const bars = el.querySelectorAll('.voice-wave span');
    const ratio = mine && voiceAudio.duration ? voiceAudio.currentTime / voiceAudio.duration : 0;
    bars.forEach((b, i) => b.classList.toggle('played', i < ratio * bars.length));
  });
}
voiceAudio.addEventListener('play', refreshVoiceButtons);
voiceAudio.addEventListener('pause', refreshVoiceButtons);
voiceAudio.addEventListener('ended', refreshVoiceButtons);
voiceAudio.addEventListener('timeupdate', refreshVoiceButtons);
function toggleVoiceMessage(message) {
  if (voiceAudio.dataset.msgId === message.id) {
    if (voiceAudio.paused) voiceAudio.play().catch(() => {});
    else voiceAudio.pause();
    return;
  }
  voiceAudio.src = message.attachment.dataUrl;
  voiceAudio.dataset.msgId = message.id;
  voiceAudio.play().catch(() => showToast('Could not play this voice message.', true));
}
function makeLinkPreviewElement(preview) {
  const card = document.createElement('a');
  card.className = 'link-preview';
  card.href = preview.url;
  card.target = '_blank';
  card.rel = 'noopener noreferrer';
  if (preview.image) {
    const img = document.createElement('img');
    img.className = 'lp-image';
    img.src = preview.image;
    img.alt = '';
    img.loading = 'lazy';
    card.appendChild(img);
  }
  const body = document.createElement('span');
  body.className = 'lp-body';
  const title = document.createElement('span');
  title.className = 'lp-title';
  title.textContent = preview.title || preview.url;
  body.appendChild(title);
  if (preview.description) {
    const desc = document.createElement('span');
    desc.className = 'lp-desc';
    desc.textContent = preview.description;
    body.appendChild(desc);
  }
  let host = '';
  try { host = new URL(preview.url).hostname.replace(/^www\./, ''); } catch {}
  const domain = document.createElement('span');
  domain.className = 'lp-domain';
  domain.textContent = host;
  body.appendChild(domain);
  card.appendChild(body);
  return card;
}
function makeVoiceElement(message) {
  const att = message.attachment;
  const wrap = document.createElement('div');
  wrap.className = 'voice-msg';
  wrap.dataset.voiceId = message.id;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'voice-play-btn';
  btn.textContent = '▶';
  btn.title = 'Play voice message';
  btn.setAttribute('aria-label', 'Play voice message');
  btn.addEventListener('click', (event) => { event.stopPropagation(); toggleVoiceMessage(message); });
  const wave = document.createElement('div');
  wave.className = 'voice-wave';
  const peaks = att.peaks && att.peaks.length ? att.peaks : seededBars(message.id, 26);
  peaks.forEach((p) => {
    const bar = document.createElement('span');
    bar.style.height = `${Math.max(14, Math.round(p * 100))}%`;
    wave.appendChild(bar);
  });
  const dur = document.createElement('span');
  dur.className = 'voice-dur';
  dur.textContent = formatClockMs(att.durationMs || 0);
  wrap.append(btn, wave, dur);
  return wrap;
}

/* Voice recorder (shared by channel + DM composers) */
const voiceRec = { mr: null, stream: null, owned: false, chunks: [], startedAt: 0, peaks: [], timerInt: null, analyserInt: null, actx: null, target: 'channel' };
function recEls(target) {
  return target === 'dm'
    ? { bar: $('dmRecordBar'), time: $('dmRecordTime'), bars: $('dmRecordBars') }
    : { bar: $('recordBar'), time: $('recordTime'), bars: $('recordBars') };
}
function downsamplePeaks(peaks, max) {
  if (!peaks.length || peaks.length <= max) return peaks;
  const out = [];
  const group = peaks.length / max;
  for (let i = 0; i < max; i++) {
    const slice = peaks.slice(Math.floor(i * group), Math.floor((i + 1) * group));
    out.push(slice.reduce((a, b) => a + b, 0) / Math.max(1, slice.length));
  }
  return out;
}
async function startVoiceRecording(target) {
  if (voiceRec.mr) return;
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    showToast('Voice recording is not supported in this browser.', true);
    return;
  }
  let stream; let owned = true;
  if (call.audioTrack) { stream = new MediaStream([call.audioTrack]); owned = false; }
  else {
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints() }); }
    catch { showToast('Microphone permission denied for voice message.', true); return; }
  }
  voiceRec.stream = stream; voiceRec.owned = owned; voiceRec.target = target;
  voiceRec.chunks = []; voiceRec.peaks = []; voiceRec.startedAt = Date.now();
  const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find((m) => MediaRecorder.isTypeSupported(m));
  try { voiceRec.mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined); }
  catch { try { voiceRec.mr = new MediaRecorder(stream); } catch { showToast('Could not start the recorder.', true); return; } }
  voiceRec.mr.ondataavailable = (e) => { if (e.data && e.data.size) voiceRec.chunks.push(e.data); };
  const els = recEls(target);
  els.bar.classList.remove('hidden');
  els.bars.innerHTML = '';
  els.time.textContent = '0:00';
  try {
    if (!voiceRec.actx) voiceRec.actx = new (window.AudioContext || window.webkitAudioContext)();
    const src = voiceRec.actx.createMediaStreamSource(stream);
    const analyser = voiceRec.actx.createAnalyser();
    analyser.fftSize = 256;
    src.connect(analyser);
    voiceRec.analyserInt = setInterval(() => {
      const data = new Uint8Array(analyser.fftSize);
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) { const v = (data[i] - 128) / 128; sum += v * v; }
      const peak = Math.min(1, Math.max(0.12, Math.sqrt(sum / data.length) * 3.4));
      voiceRec.peaks.push(peak);
      const bar = document.createElement('span');
      bar.style.height = `${Math.round(15 + peak * 85)}%`;
      els.bars.appendChild(bar);
      while (els.bars.children.length > 56) els.bars.firstChild.remove();
    }, 120);
  } catch {}
  voiceRec.timerInt = setInterval(() => { els.time.textContent = formatClockMs(Date.now() - voiceRec.startedAt); }, 200);
  voiceRec.mr.start(200);
}
function stopVoiceRecording(send) {
  if (!voiceRec.mr) return;
  const target = voiceRec.target;
  const startedAt = voiceRec.startedAt;
  const peaks = [...voiceRec.peaks];
  clearInterval(voiceRec.timerInt); clearInterval(voiceRec.analyserInt);
  voiceRec.timerInt = null; voiceRec.analyserInt = null;
  const mr = voiceRec.mr;
  voiceRec.mr = null;
  recEls(target).bar.classList.add('hidden');
  if (voiceRec.owned && voiceRec.stream) voiceRec.stream.getTracks().forEach((t) => { try { t.stop(); } catch {} });
  voiceRec.stream = null;
  mr.onstop = async () => {
    if (!send) return;
    const mime = mr.mimeType || 'audio/webm';
    const blob = new Blob(voiceRec.chunks, { type: mime });
    if (blob.size < 800) { showToast('Voice message is too short.', true); return; }
    const dataUrl = await new Promise((res) => {
      const r = new FileReader();
      r.onload = () => res(String(r.result || ''));
      r.onerror = () => res('');
      r.readAsDataURL(blob);
    });
    if (!dataUrl) return;
    const attachment = { kind: 'voice', name: 'Voice message', type: mime, size: blob.size, dataUrl, durationMs: Date.now() - startedAt, peaks: downsamplePeaks(peaks, 48) };
    if (target === 'dm' && dmState.peerId) {
      socket.emit('sendDm', { toUserId: dmState.peerId, text: '', attachment, replyToId: dmReplyDraft ? dmReplyDraft.messageId : null });
      clearReplyDraft('dm');
    } else if (target === 'channel') {
      socket.emit('sendMessage', { channelId: activeTextChannelId, text: '', attachment, replyToId: channelReplyDraft ? channelReplyDraft.messageId : null });
      clearReplyDraft('channel');
    }
  };
  try { mr.stop(); } catch {}
}
$('voiceNoteBtn').addEventListener('click', () => startVoiceRecording('channel'));
$('dmMicBtn').addEventListener('click', () => startVoiceRecording('dm'));
$('recordCancelBtn').addEventListener('click', () => stopVoiceRecording(false));
$('recordSendBtn').addEventListener('click', () => stopVoiceRecording(true));
$('dmRecordCancelBtn').addEventListener('click', () => stopVoiceRecording(false));
$('dmRecordSendBtn').addEventListener('click', () => stopVoiceRecording(true));

/* ---------- Direct messages ---------- */
function refreshDmHeader() {
  if (!dmState.peerId) return;
  const peer = memberById(dmState.peerId) || dmState.peer;
  if (!peer) return;
  dmState.peer = peer;
  $('dmName').textContent = peer.displayName;
  $('dmStatus').textContent = memberById(peer.id) ? 'Online' : 'Offline';
  const av = $('dmAvatar');
  av.innerHTML = '';
  av.appendChild(makeAvatar(peer, 'mini-avatar'));
}
function makeDmMessageNode(message) {
  const row = document.createElement('div');
  row.className = 'message-row';
  row.dataset.msgRow = message.id;
  const hint = document.createElement('span');
  hint.className = 'msg-swipe-hint';
  hint.textContent = '↩';
  row.appendChild(hint);
  const wrap = document.createElement('div');
  wrap.className = 'msg-swipe';
  if (message.authorId !== 'system') wrap.appendChild(makeAvatar(message, 'message-avatar'));
  const body = document.createElement('div');
  body.className = 'message-body';
  const ctx = { scope: 'dm', peerId: dmState.peerId };
  if (message.deleted) {
    const meta = document.createElement('div');
    meta.className = 'message-meta';
    const time = document.createElement('span');
    time.className = 'message-time';
    time.textContent = formatMessageTime(message.ts);
    meta.appendChild(time);
    body.appendChild(meta);
    const tomb = document.createElement('div');
    tomb.className = 'tombstone';
    tomb.textContent = message.unsent ? '🚫 This message was unsent' : '🗑 This message was deleted';
    body.appendChild(tomb);
    wrap.appendChild(body);
    row.appendChild(wrap);
    return row;
  }
  if (message.authorId !== 'system' || message.callMeta) {
    const meta = document.createElement('div');
    meta.className = 'message-meta';
    if (message.authorId !== 'system') {
      const author = document.createElement('span');
      author.className = 'message-author';
      author.textContent = message.authorName;
      meta.appendChild(author);
    }
    const time = document.createElement('span');
    time.className = 'message-time';
    time.textContent = formatMessageTime(message.ts);
    time.title = new Date(message.ts).toLocaleString();
    meta.appendChild(time);
    if (!message.callMeta) {
      const menuBtn = document.createElement('button');
      menuBtn.type = 'button';
      menuBtn.className = 'msg-menu-btn';
      menuBtn.textContent = '⋮';
      menuBtn.title = 'Message options';
      menuBtn.addEventListener('click', (event) => { event.stopPropagation(); openMsgMenu(menuBtn, message, ctx); });
      meta.appendChild(menuBtn);
    }
    body.appendChild(meta);
  }
  if (message.callMeta) {
    body.appendChild(makeCallLogElement(message, dmState.peerId));
  } else {
    if (message.forwardedFrom) {
      const fwd = document.createElement('div');
      fwd.className = 'forwarded-label';
      fwd.textContent = `↪ Forwarded from ${message.forwardedFrom}`;
      body.appendChild(fwd);
    }
    if (message.repostedFrom) {
      const rep = document.createElement('div');
      rep.className = 'forwarded-label';
      rep.textContent = `🔁 Reposted from ${message.repostedFrom.authorName} in #${message.repostedFrom.channelName}`;
      body.appendChild(rep);
    }
    if (message.replyTo) body.appendChild(makeQuoteElement(message.replyTo));
    if (message.text) {
      const textEl = document.createElement('div');
      textEl.className = 'message-text';
      textEl.appendChild(linkifyText(message.text));
      body.appendChild(textEl);
    }
    if (message.attachment && message.attachment.kind === 'voice') body.appendChild(makeVoiceElement(message));
    else if (message.attachment) body.appendChild(makeAttachmentElement(message));
    if (message.linkPreview) body.appendChild(makeLinkPreviewElement(message.linkPreview));
    attachMessageSwipe(row, wrap, message, ctx);
  }
  wrap.appendChild(body);
  row.appendChild(wrap);
  return row;
}
function renderDm(force = false) {
  const box = $('dmMessages');
  const wasNearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 160;
  box.innerHTML = '';
  if (!dmState.messages.length) {
    const empty = document.createElement('div');
    empty.className = 'muted';
    empty.style.padding = '18px 4px';
    empty.textContent = `No messages with ${dmState.peer?.displayName || 'them'} yet. Say hello!`;
    box.appendChild(empty);
  }
  dmState.messages.forEach((m) => box.appendChild(makeDmMessageNode(m)));
  if (wasNearBottom || force) box.scrollTop = box.scrollHeight;
}
function openDm(peerId) {
  if (!peerId || peerId === myId) return;
  dmState.peerId = peerId;
  dmUnread[peerId] = 0;
  renderSidebar();
  socket.emit('dmHistory', { withUserId: peerId }, (res) => {
    dmState.peer = (res && res.peer) || memberById(peerId);
    dmState.messages = (res && res.messages) || [];
    refreshDmHeader();
    renderDm(true);
    $('dmPanel').classList.remove('hidden');
    $('dmInput').focus();
  });
}
function closeDm() {
  dmState.peerId = null;
  $('dmPanel').classList.add('hidden');
}
$('dmCloseBtn').addEventListener('click', closeDm);
$('dmForm').addEventListener('submit', (event) => {
  event.preventDefault();
  const input = $('dmInput');
  const text = input.value.trim();
  if (!text || !dmState.peerId) return;
  socket.emit('sendDm', { toUserId: dmState.peerId, text, replyToId: dmReplyDraft ? dmReplyDraft.messageId : null });
  input.value = '';
  clearReplyDraft('dm');
  input.focus();
});
socket.on('dmMessage', ({ withUserId, message }) => {
  if (dmState.peerId === withUserId) {
    if (!dmState.messages.some((m) => m.id === message.id)) dmState.messages.push(message);
    renderDm(false);
  } else {
    dmUnread[withUserId] = (dmUnread[withUserId] || 0) + 1;
    renderSidebar();
    if (message.callMeta && message.callMeta.status === 'missed' && message.callMeta.calleeId === myId) {
      const p = memberById(withUserId);
      showToast(`Missed call from ${p?.displayName || 'them'}`);
    }
  }
});
socket.on('dmUpdated', ({ withUserId, message }) => {
  if (dmState.peerId !== withUserId) return;
  const idx = dmState.messages.findIndex((m) => m.id === message.id);
  if (idx >= 0) dmState.messages[idx] = message;
  renderDm(true);
});

socket.on('typingUpdated', ({ channelId, users }) => {
  if (channelId === activeTextChannelId) renderTyping(users);
});
function renderTyping(users) {
  const el = $('typingIndicator');
  const others = (users || []).filter((u) => u.id !== myId);
  if (!others.length) {
    el.textContent = '';
    return;
  }
  if (others.length === 1) el.textContent = `${others[0].name} is typing...`;
  else if (others.length === 2) el.textContent = `${others[0].name} and ${others[1].name} are typing...`;
  else el.textContent = `${others[0].name} and ${others.length - 1} others are typing...`;
}
$('messageInput').addEventListener('input', () => {
  if (!joinedRoom) return;
  const hasText = $('messageInput').value.trim().length > 0;
  if (!hasText) {
    socket.emit('typing', { channelId: activeTextChannelId, isTyping: false });
    clearTimeout(typingStopTimer);
    return;
  }
  const now = Date.now();
  if (now - lastTypingSent > 1600) {
    socket.emit('typing', { channelId: activeTextChannelId, isTyping: true });
    lastTypingSent = now;
  }
  clearTimeout(typingStopTimer);
  typingStopTimer = setTimeout(() => socket.emit('typing', { channelId: activeTextChannelId, isTyping: false }), 2200);
});
$('messageInput').addEventListener('blur', () => socket.emit('typing', { channelId: activeTextChannelId, isTyping: false }));

/* Attachments + emoji picker */
$('fileInput').addEventListener('change', (event) => {
  const file = event.target.files && event.target.files[0];
  if (!file) return;
  if (file.size > 3 * 1024 * 1024) {
    showToast('File is too large. Please choose a file under 3 MB.', true);
    event.target.value = '';
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    pendingAttachment = { name: file.name, type: file.type || 'application/octet-stream', size: file.size, dataUrl: String(reader.result || '') };
    $('attachmentPreviewText').textContent = `📎 ${file.name} • ${formatBytes(file.size)}`;
    $('attachmentPreview').classList.remove('hidden');
  };
  reader.onerror = () => showToast('Could not read that file.', true);
  reader.readAsDataURL(file);
});
$('removeAttachmentBtn').addEventListener('click', () => {
  pendingAttachment = null;
  $('fileInput').value = '';
  $('attachmentPreview').classList.add('hidden');
});
const emojiPicker = $('emojiPicker');
COMPOSER_EMOJIS.forEach((emoji) => {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = emoji;
  btn.addEventListener('click', () => {
    const input = $('messageInput');
    input.focus();
    const start = input.selectionStart || input.value.length;
    const end = input.selectionEnd || input.value.length;
    input.setRangeText(emoji, start, end, 'end');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  emojiPicker.appendChild(btn);
});
$('emojiPickerBtn').addEventListener('click', () => emojiPicker.classList.toggle('hidden'));
document.addEventListener('click', (event) => {
  if (!emojiPicker.classList.contains('hidden') && !emojiPicker.contains(event.target) && event.target !== $('emojiPickerBtn')) {
    emojiPicker.classList.add('hidden');
  }
});
$('composerForm').addEventListener('submit', (event) => {
  event.preventDefault();
  const input = $('messageInput');
  const text = input.value.trim();
  if (!joinedRoom) {
    showToast('Connecting to the room...', true);
    return;
  }
  if (!text && !pendingAttachment) return;
  socket.emit('sendMessage', {
    channelId: activeTextChannelId,
    text,
    attachment: pendingAttachment,
    replyToId: channelReplyDraft ? channelReplyDraft.messageId : null,
  });
  clearReplyDraft('channel');
  input.value = '';
  pendingAttachment = null;
  $('fileInput').value = '';
  $('attachmentPreview').classList.add('hidden');
  socket.emit('typing', { channelId: activeTextChannelId, isTyping: false });
  input.focus();
});

/* Files */
function allFiles() {
  const files = [];
  Object.entries(messagesByChannel).forEach(([channelId, messages]) => {
    (messages || []).forEach((message) => {
      if (message.attachment) files.push({ channelId, message });
    });
  });
  return files.sort((a, b) => b.message.ts - a.message.ts);
}
function renderFiles() {
  const box = $('filesList');
  box.innerHTML = '';
  const files = allFiles();
  if (!files.length) {
    box.innerHTML = '<p class="muted">No files have been shared in this room yet. Use the paperclip button in chat to attach one.</p>';
    return;
  }
  files.forEach(({ channelId, message }) => {
    const attachment = message.attachment;
    const row = document.createElement('div');
    row.className = 'file-row';
    const icon = document.createElement('div');
    icon.className = 'file-row-icon';
    icon.textContent = attachment.type && attachment.type.startsWith('image/') ? '🖼️' : '📄';
    const main = document.createElement('div');
    main.className = 'file-row-main';
    main.innerHTML = `<strong>${escapeHtml(attachment.name || 'file')}</strong><span>${escapeHtml(message.authorName)} • #${escapeHtml(channelId)} • ${formatBytes(attachment.size || 0)} • ${formatMessageTime(message.ts)}</span>`;
    row.append(icon, main);
    if (attachment.dataUrl) {
      const open = document.createElement('a');
      open.className = 'btn sky small';
      open.href = attachment.dataUrl;
      open.target = '_blank';
      open.rel = 'noopener noreferrer';
      open.textContent = 'Open';
      const download = document.createElement('a');
      download.className = 'btn ghost small';
      download.href = attachment.dataUrl;
      download.download = attachment.name || 'file';
      download.textContent = 'Download';
      row.append(open, download);
    } else {
      const note = document.createElement('span');
      note.className = 'muted';
      note.textContent = 'Preview unavailable';
      row.appendChild(note);
    }
    box.appendChild(row);
  });
}
function openFiles() {
  renderFiles();
  openModal('filesModal');
}

/* ---------- Voice / video / screen ---------- */
function mediaSupported() {
  return Boolean(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.RTCPeerConnection);
}
function audioConstraints() {
  return {
    deviceId: profile.micDeviceId ? { exact: profile.micDeviceId } : undefined,
    echoCancellation: true,
    noiseSuppression: Boolean(call.noiseFilter),
    autoGainControl: true,
  };
}
function videoConstraints() {
  const portrait = window.matchMedia && window.matchMedia('(orientation: portrait)').matches;
  return portrait
    ? { facingMode: 'user', width: { ideal: 480 }, height: { ideal: 640 }, frameRate: { ideal: 20 } }
    : { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 20 } };
}
function refreshLocalStreams() {
  call.audioStream = call.audioTrack ? new MediaStream([call.audioTrack]) : null;
  call.cameraStream = call.videoTrack ? new MediaStream([call.videoTrack]) : null;
  call.screenStream = call.screenTrack ? new MediaStream([call.screenTrack]) : null;
  const tracks = [];
  if (call.audioTrack) tracks.push(call.audioTrack);
  if (call.videoTrack) tracks.push(call.videoTrack);
  if (call.screenTrack) tracks.push(call.screenTrack);
  call.stream = tracks.length ? new MediaStream(tracks) : null;
}
async function activateCall(channelId) {
  call.joined = true;
  call.channelId = channelId;
  activeVoiceChannelId = channelId;
  localStorage.setItem(`neptalks:${slug}:voice`, channelId);
  refreshLocalStreams();
  if (call.audioTrack) startSpeakingDetection();
  socket.emit('voiceJoin', { channelId });
  if (call.cameraOn && call.videoTrack) socket.emit('cameraState', { on: true, trackId: call.videoTrack.id });
  if (call.screenSharing && call.screenTrack) socket.emit('screenState', { on: true, trackId: call.screenTrack.id });
  socket.emit('noiseFilterState', { on: call.noiseFilter });
  if (call.muted) socket.emit('voiceMuted', { muted: true });
  if (call.handRaised) socket.emit('handState', { on: true });
  updateCallControls();
  syncVoiceTiles();
}
async function ensureCallMedia(wantVideo = false, channelId = activeVoiceChannelId) {
  if (!mediaSupported()) {
    showToast('Voice/video is not supported here, or HTTPS/localhost is required.', true);
    return false;
  }
  if (call.joined) {
    if (channelId && channelId !== call.channelId) return switchVoiceChannel(channelId, wantVideo);
    if (wantVideo && !call.cameraOn) await enableCamera();
    return true;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: audioConstraints(),
      video: wantVideo ? videoConstraints() : false,
    });
    call.audioTrack = stream.getAudioTracks()[0] || null;
    call.videoTrack = stream.getVideoTracks()[0] || null;
    call.cameraOn = Boolean(call.videoTrack);
    await activateCall(channelId || (state && state.voiceChannels[0] && state.voiceChannels[0].id) || 'main-lounge');
    showToast(call.cameraOn ? 'Voice + camera on!' : 'Voice joined!');
    return true;
  } catch (error) {
    console.error(error);
    if (wantVideo && ['NotFoundError', 'OverconstrainedError'].includes(error.name)) {
      try {
        const audioOnly = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints(), video: false });
        call.audioTrack = audioOnly.getAudioTracks()[0] || null;
        call.videoTrack = null;
        call.cameraOn = false;
        await activateCall(channelId || 'main-lounge');
        showToast('Camera unavailable — voice only.', true);
        return true;
      } catch (fallbackError) {
        console.error(fallbackError);
      }
    }
    showToast(error && error.name === 'NotAllowedError' ? 'Mic/camera permission denied. Allow it in browser settings.' : 'Could not open mic/camera. Try HTTPS/localhost.', true);
    return false;
  }
}
async function switchVoiceChannel(channelId, wantVideo = false) {
  cleanupPeers();
  socket.emit('voiceLeave');
  call.joined = false;
  call.channelId = null;
  await activateCall(channelId);
  if (wantVideo && !call.cameraOn) await enableCamera();
  showToast(`Switched to ${voiceChannelById(channelId)?.name || channelId}.`);
  return true;
}
function joinVoiceChannel(channelId) {
  if (isMobileApp()) { closeChannelsDrawer(); setMobileView('voice'); }
  activeVoiceChannelId = channelId;
  localStorage.setItem(`neptalks:${slug}:voice`, channelId);
  renderSidebar();
  syncVoiceTiles();
  return ensureCallMedia(false, channelId);
}
async function renegotiatePeer(remoteId, pc) {
  try {
    if (!['stable', 'have-local-pranswer', 'have-remote-pranswer'].includes(pc.signalingState)) return;
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    socket.emit('voiceSignal', { to: remoteId, data: { type: 'offer', offer: pc.localDescription } });
  } catch (error) {
    console.warn('Renegotiation failed', error);
  }
}
async function enableCamera() {
  if (!call.joined) return ensureCallMedia(true, activeVoiceChannelId);
  if (call.cameraOn) return true;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: videoConstraints() });
    const track = stream.getVideoTracks()[0];
    if (!track) throw new Error('No camera track');
    call.videoTrack = track;
    call.cameraOn = true;
    refreshLocalStreams();
    socket.emit('cameraState', { on: true, trackId: track.id });
    syncVoiceTiles();
    updateCallControls();
    const tasks = [];
    peers.forEach(({ pc }, remoteId) => {
      const sender = pc.getSenders().find((s) => s.track && s.track.kind === 'video' && s.track.id === track.id);
      const cameraSender = sender || pc.getSenders().find((s) => s.track && s.track.kind === 'video' && (!call.screenTrack || s.track.id !== call.screenTrack.id));
      if (cameraSender) tasks.push(cameraSender.replaceTrack(track).then(() => renegotiatePeer(remoteId, pc)));
      else {
        pc.addTrack(track, call.stream);
        tasks.push(renegotiatePeer(remoteId, pc));
      }
    });
    await Promise.allSettled(tasks);
    showToast('Camera on!');
    return true;
  } catch (error) {
    console.error(error);
    showToast(error && error.name === 'NotAllowedError' ? 'Camera permission denied.' : 'Could not open camera.', true);
    return false;
  }
}
async function turnCameraOff() {
  const track = call.videoTrack;
  call.videoTrack = null;
  call.cameraOn = false;
  refreshLocalStreams();
  socket.emit('cameraState', { on: false, trackId: '' });
  syncVoiceTiles();
  updateCallControls();
  if (!track) return;
  const tasks = [];
  peers.forEach(({ pc }, remoteId) => {
    const sender = pc.getSenders().find((s) => s.track && s.track.id === track.id);
    if (sender) tasks.push(sender.replaceTrack(null).then(() => renegotiatePeer(remoteId, pc)));
  });
  await Promise.allSettled(tasks);
  try { track.stop(); } catch {}
}
async function toggleCamera() {
  if (call.cameraOn) await turnCameraOff();
  else await ensureCallMedia(true, call.joined ? call.channelId : activeVoiceChannelId);
}
async function startScreenShare() {
  if (!call.joined) {
    const ok = await ensureCallMedia(false, activeVoiceChannelId);
    if (!ok) return;
  }
  if (call.screenTrack) return stopScreenShare(false);
  if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
    showToast('Screen sharing is not supported in this browser.', true);
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    const track = stream.getVideoTracks()[0];
    if (!track) throw new Error('No screen track');
    call.screenTrack = track;
    call.screenSharing = true;
    refreshLocalStreams();
    track.addEventListener('ended', () => stopScreenShare(true), { once: true });
    socket.emit('screenState', { on: true, trackId: track.id });
    syncVoiceTiles();
    updateCallControls();
    const tasks = [];
    peers.forEach(({ pc }, remoteId) => {
      pc.addTrack(track, call.stream);
      tasks.push(renegotiatePeer(remoteId, pc));
    });
    await Promise.allSettled(tasks);
    showToast('You are sharing your screen.');
  } catch (error) {
    console.error(error);
    showToast('Screen sharing was cancelled or unavailable.', true);
  }
}
async function stopScreenShare(fromEnded = false) {
  const track = call.screenTrack;
  if (!track) return;
  call.screenTrack = null;
  call.screenSharing = false;
  refreshLocalStreams();
  socket.emit('screenState', { on: false, trackId: '' });
  syncVoiceTiles();
  updateCallControls();
  const tasks = [];
  peers.forEach(({ pc }, remoteId) => {
    const sender = pc.getSenders().find((s) => s.track && s.track.id === track.id);
    if (sender) tasks.push(sender.replaceTrack(null).then(() => renegotiatePeer(remoteId, pc)));
  });
  await Promise.allSettled(tasks);
  try { track.stop(); } catch {}
}
async function toggleScreenShare() {
  if (call.screenSharing) await stopScreenShare(false);
  else await startScreenShare();
}
function setSpeaking(isSpeaking) {
  speakingDetection.isSpeaking = isSpeaking;
  if (isSpeaking) speakingPlayers.add(myId); else speakingPlayers.delete(myId);
  socket.emit('voiceSpeaking', { speaking: isSpeaking });
  document.querySelectorAll(`[data-speaking-for="${CSS.escape(myId)}"]`).forEach((node) => node.classList.toggle('speaking', isSpeaking));
}
function startSpeakingDetection() {
  stopSpeakingDetection();
  if (!call.audioStream) return;
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    speakingDetection.audioCtx = new AudioContextClass();
    speakingDetection.source = speakingDetection.audioCtx.createMediaStreamSource(call.audioStream);
    speakingDetection.analyser = speakingDetection.audioCtx.createAnalyser();
    speakingDetection.analyser.fftSize = 512;
    speakingDetection.source.connect(speakingDetection.analyser);
    const data = new Uint8Array(speakingDetection.analyser.fftSize);
    speakingDetection.timer = setInterval(() => {
      if (!speakingDetection.analyser) return;
      speakingDetection.analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i += 1) {
        const v = (data[i] - 128) / 128;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / data.length);
      const speaking = call.muted ? false : (speakingDetection.isSpeaking ? rms > 0.018 : rms > 0.04);
      if (speaking !== speakingDetection.isSpeaking) setSpeaking(speaking);
    }, 180);
  } catch (error) {
    console.warn('Speaking detection unavailable', error);
  }
}
function stopSpeakingDetection() {
  if (speakingDetection.timer) clearInterval(speakingDetection.timer);
  speakingDetection.timer = null;
  if (speakingDetection.source) { try { speakingDetection.source.disconnect(); } catch {} }
  if (speakingDetection.audioCtx) { try { speakingDetection.audioCtx.close(); } catch {} }
  speakingDetection.source = null;
  speakingDetection.analyser = null;
  speakingDetection.audioCtx = null;
  speakingDetection.isSpeaking = false;
}
async function toggleMute() {
  if (!call.joined) {
    showToast('Join voice first, then unmute yourself.');
    return;
  }
  call.muted = !call.muted;
  if (call.audioTrack) call.audioTrack.enabled = !call.muted;
  socket.emit('voiceMuted', { muted: call.muted });
  if (call.muted) setSpeaking(false);
  updateCallControls();
  syncVoiceTiles();
}
async function replaceAudioTrack() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints(), video: false });
    const newTrack = stream.getAudioTracks()[0];
    if (!newTrack) throw new Error('No microphone track');
    const oldTrack = call.audioTrack;
    call.audioTrack = newTrack;
    newTrack.enabled = !call.muted;
    refreshLocalStreams();
    startSpeakingDetection();
    const tasks = [];
    peers.forEach(({ pc }, remoteId) => {
      const sender = pc.getSenders().find((s) => s.track && s.track.kind === 'audio');
      if (sender) tasks.push(sender.replaceTrack(newTrack).then(() => renegotiatePeer(remoteId, pc)));
      else {
        pc.addTrack(newTrack, call.stream);
        tasks.push(renegotiatePeer(remoteId, pc));
      }
    });
    await Promise.allSettled(tasks);
    if (oldTrack && oldTrack !== newTrack) { try { oldTrack.stop(); } catch {} }
    return true;
  } catch (error) {
    console.error(error);
    showToast('Could not switch microphone/filter. Your previous mic may still be active.', true);
    return false;
  }
}
async function toggleNoiseFilter() {
  const next = !call.noiseFilter;
  call.noiseFilter = next;
  profile.noiseFilter = next;
  saveProfile();
  socket.emit('noiseFilterState', { on: next });
  updateCallControls();
  if (!call.joined) {
    showToast(`Noise filter ${next ? 'on' : 'off'} — it will apply when you join voice.`);
    return;
  }
  const ok = await replaceAudioTrack();
  if (!ok) {
    call.noiseFilter = !next;
    profile.noiseFilter = call.noiseFilter;
    saveProfile();
    socket.emit('noiseFilterState', { on: call.noiseFilter });
    updateCallControls();
    return;
  }
  showToast(`Noise filter ${next ? 'on' : 'off'}.`);
}
function toggleHand() {
  if (!call.joined) {
    showToast('Join voice first, then raise your hand.');
    return;
  }
  call.handRaised = !call.handRaised;
  socket.emit('handState', { on: call.handRaised });
  updateCallControls();
  syncVoiceTiles();
}
function applySpeaker(audioEl) {
  if (audioEl && profile.speakerDeviceId && typeof audioEl.setSinkId === 'function') {
    audioEl.setSinkId(profile.speakerDeviceId).catch(() => {});
  }
}
function createPeer(remoteId, initiator = false) {
  if (peers.has(remoteId)) return peers.get(remoteId).pc;
  const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
  const peer = {
    pc,
    audioStream: new MediaStream(),
    cameraStream: new MediaStream(),
    screenStream: new MediaStream(),
    screenTrackIds: new Set(),
    audioEl: null,
  };
  peers.set(remoteId, peer);
  if (call.stream) {
    call.stream.getTracks().forEach((track) => {
      try { pc.addTrack(track, call.stream); } catch {}
    });
  }
  pc.onicecandidate = (event) => {
    if (event.candidate) socket.emit('voiceSignal', { to: remoteId, data: { type: 'candidate', candidate: event.candidate.toJSON() } });
  };
  pc.ontrack = (event) => {
    const currentPeer = peers.get(remoteId);
    if (!currentPeer) return;
    const track = event.track;
    if (track.kind === 'audio') {
      if (!currentPeer.audioStream.getTracks().includes(track)) currentPeer.audioStream.addTrack(track);
      if (!currentPeer.audioEl) {
        const audio = document.createElement('audio');
        audio.dataset.peer = remoteId;
        audio.autoplay = true;
        $('remoteAudioBox').appendChild(audio);
        currentPeer.audioEl = audio;
        applySpeaker(audio);
      }
      currentPeer.audioEl.srcObject = currentPeer.audioStream;
      currentPeer.audioEl.play().catch(() => {});
    } else if (track.kind === 'video') {
      const targetStream = currentPeer.screenTrackIds.has(track.id) ? currentPeer.screenStream : currentPeer.cameraStream;
      if (!targetStream.getTracks().includes(track)) targetStream.addTrack(track);
    }
    if (track.addEventListener) {
      track.addEventListener('mute', () => syncVoiceTiles());
      track.addEventListener('unmute', () => syncVoiceTiles());
      track.addEventListener('ended', () => syncVoiceTiles());
    }
    syncVoiceTiles();
  };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'failed' || pc.connectionState === 'closed') closePeer(remoteId);
  };
  if (initiator) renegotiatePeer(remoteId, pc);
  return pc;
}
function cleanupPeers() {
  peers.forEach(({ pc }) => { try { pc.close(); } catch {} });
  peers.clear();
  $('remoteAudioBox').innerHTML = '';
}
function closePeer(remoteId) {
  const peer = peers.get(remoteId);
  if (peer) { try { peer.pc.close(); } catch {} }
  peers.delete(remoteId);
  document.querySelectorAll(`audio[data-peer="${CSS.escape(remoteId)}"]`).forEach((audio) => audio.remove());
  document.querySelectorAll(`[data-voice-tile="${CSS.escape(remoteId)}"]`).forEach((tile) => tile.remove());
}
function leaveVoice() {
  const wasJoined = call.joined;
  spotlightPlayerId = null;
  if (getFullscreenElement()) exitCallFullscreen();
  if (wasJoined) socket.emit('voiceLeave');
  stopSpeakingDetection();
  cleanupPeers();
  const tracks = new Set();
  [call.audioTrack, call.videoTrack, call.screenTrack].forEach((t) => { if (t) tracks.add(t); });
  if (call.stream) call.stream.getTracks().forEach((t) => tracks.add(t));
  tracks.forEach((t) => { try { t.stop(); } catch {} });
  call.audioTrack = null;
  call.videoTrack = null;
  call.screenTrack = null;
  call.audioStream = null;
  call.cameraStream = null;
  call.screenStream = null;
  call.stream = null;
  call.joined = false;
  call.channelId = null;
  call.muted = false;
  call.cameraOn = false;
  call.screenSharing = false;
  call.handRaised = false;
  speakingPlayers.clear();
  const member = myMember();
  if (wasJoined && member && member.status === 'In Voice') {
    profile.status = 'Online';
    saveProfile();
    socket.emit('updateProfile', { status: 'Online' });
  }
  updateCallControls();
  syncVoiceTiles();
  if (wasJoined) showToast('You left voice.');
}
/* ---------- 1:1 DM calls (incoming popup, ringback, PiP, missed) ---------- */
let callSoundCtx = null;
let ringNodes = null;
let ringTimerInt = null;
let pipMovedAt = 0;
function fmtCallTime(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
function ensureCallAudio() {
  try {
    if (!callSoundCtx) callSoundCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (callSoundCtx.state === 'suspended') callSoundCtx.resume();
    return callSoundCtx;
  } catch { return null; }
}
function stopCallSounds() {
  clearInterval(ringTimerInt);
  ringTimerInt = null;
  if (ringNodes) {
    ringNodes.forEach((o) => { try { o.stop(); } catch {} try { o.disconnect(); } catch {} });
    ringNodes = null;
  }
}
function startRingback() {
  stopCallSounds();
  const ctx = ensureCallAudio();
  if (!ctx) return;
  const gain = ctx.createGain();
  gain.gain.value = 0;
  gain.connect(ctx.destination);
  const o1 = ctx.createOscillator(); o1.type = 'sine'; o1.frequency.value = 440;
  const o2 = ctx.createOscillator(); o2.type = 'sine'; o2.frequency.value = 480;
  o1.connect(gain); o2.connect(gain);
  o1.start(); o2.start();
  ringNodes = [o1, o2];
  // "Toot-toot" ringback: three short dual-tone beeps, then a pause.
  const cycle = () => {
    const t = ctx.currentTime;
    gain.gain.cancelScheduledValues(t);
    gain.gain.setValueAtTime(0.0001, t);
    for (const off of [0, 0.35, 0.7]) {
      gain.gain.exponentialRampToValueAtTime(0.055, t + off + 0.02);
      gain.gain.setValueAtTime(0.055, t + off + 0.18);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + off + 0.22);
    }
  };
  cycle();
  ringTimerInt = setInterval(cycle, 4200);
}
function startIncomingRing() {
  stopCallSounds();
  const ctx = ensureCallAudio();
  if (!ctx) return;
  // iPhone-style marimba ringtone, synthesized live (woody decay per note).
  const melody = [659.25, 783.99, 1046.5, 1318.51, 1567.98, 1318.51, 1046.5, 783.99,
                  659.25, 783.99, 1046.5, 1318.51, 1174.66, 1046.5, 783.99, 659.25, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  let step = 0;
  const playStep = () => {
    const freq = melody[step % melody.length];
    step += 1;
    if (!freq) return;
    const t = ctx.currentTime;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.16, t + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
    gain.connect(ctx.destination);
    const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = freq;
    const harmonic = ctx.createOscillator(); harmonic.type = 'sine'; harmonic.frequency.value = freq * 4;
    const hg = ctx.createGain();
    hg.gain.setValueAtTime(0.045, t);
    hg.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
    o.connect(gain); harmonic.connect(hg); hg.connect(gain);
    o.start(t); harmonic.start(t);
    o.stop(t + 0.5); harmonic.stop(t + 0.15);
    if (!ringNodes) ringNodes = [];
    if (ringNodes.length > 40) ringNodes = ringNodes.slice(-20);
    ringNodes.push(o, harmonic);
  };
  playStep();
  ringTimerInt = setInterval(playStep, 170);
}
function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) output[i] = raw.charCodeAt(i);
  return output;
}
async function ensurePushSubscription(quiet = false) {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    if (!quiet) showToast('Push call alerts are not supported in this browser.', true);
    return false;
  }
  try {
    const reg = await navigator.serviceWorker.register('/sw.js');
    let perm = Notification.permission;
    if (perm === 'default') perm = await Notification.requestPermission();
    if (perm !== 'granted') {
      if (!quiet) showToast('Allow notifications to get call alerts even when NEPTALKS is closed.', true);
      return false;
    }
    const keyRes = await fetch('/push/vapid-public-key');
    if (!keyRes.ok) throw new Error('vapid unavailable');
    const { publicKey } = await keyRes.json();
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(publicKey) });
    socket.emit('pushSubscribe', { subscription: sub.toJSON() });
    if (!quiet) showToast('Call alerts on — you will be notified even if the app is closed.');
    return true;
  } catch (e) {
    console.error(e);
    if (!quiet) showToast('Could not enable call alerts.', true);
    return false;
  }
}
$('dmPushBtn').addEventListener('click', () => ensurePushSubscription(false));
async function acquireWakeLock() {
  try {
    if ('wakeLock' in navigator && !dmCall.wakeLock) dmCall.wakeLock = await navigator.wakeLock.request('screen');
  } catch {}
}
async function releaseWakeLock() {
  try { await dmCall.wakeLock?.release(); } catch {}
  dmCall.wakeLock = null;
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && dmCall.phase !== 'idle') acquireWakeLock();
});
function setAvatarInto(el, person) {
  if (!el) return;
  el.innerHTML = '';
  el.appendChild(makeAvatar(person || { avatarEmoji: '👤', color: '#334155', provider: 'Guest' }, 'big-avatar'));
}
function showCallScreenUI(name) {
  const peer = memberById(dmCall.peerId);
  setAvatarInto($('dmCallAvatar'), peer);
  setAvatarInto($('dmPipAvatar'), peer);
  $('dmCallName').textContent = name || peer?.displayName || 'Calling';
  $('dmCallAvatarWrap').classList.remove('hidden');
  $('dmPipAvatar').style.display = 'grid';
  $('callScreen').classList.remove('hidden');
  $('callPiP').classList.add('hidden');
}
function setCallStatus(text) { $('dmCallStatus').textContent = text; }
function startCallTimer() {
  clearInterval(dmCall.timerInt);
  dmCall.timerInt = setInterval(() => {
    if (!dmCall.connectedAt) return;
    const s = Math.floor((Date.now() - dmCall.connectedAt) / 1000);
    $('dmCallTimer').textContent = fmtCallTime(s);
    $('dmPipTimer').textContent = fmtCallTime(s);
  }, 500);
}
function markCallConnected() {
  if (dmCall.phase === 'connected') return;
  dmCall.phase = 'connected';
  if (!dmCall.connectedAt) dmCall.connectedAt = Date.now();
  stopCallSounds();
  setCallStatus('');
  startCallTimer();
  updateDmCallButtons();
}
function refreshCallPeerLabels() {
  if (dmCall.peerId) {
    const peer = memberById(dmCall.peerId);
    if (peer) $('dmCallName').textContent = peer.displayName;
  }
}
async function getDmMedia(kind) {
  if (!mediaSupported()) throw new Error('unsupported');
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: audioConstraints(), video: kind === 'video' ? videoConstraints() : false });
  } catch (e) {
    if (kind === 'video') return navigator.mediaDevices.getUserMedia({ audio: audioConstraints(), video: false });
    throw e;
  }
}
function attachLocalPreview() {
  const video = $('dmLocalVideo');
  const hasVideo = Boolean(dmCall.localStream && dmCall.localStream.getVideoTracks().length);
  video.classList.toggle('hidden', !hasVideo);
  if (dmCall.localStream) video.srcObject = dmCall.localStream;
}
function attachRemoteTrack(track, stream) {
  if (!dmCall.remoteStream) dmCall.remoteStream = new MediaStream();
  if (stream && stream.getTracks().includes(track)) dmCall.remoteStream = stream;
  else if (!dmCall.remoteStream.getTracks().includes(track)) dmCall.remoteStream.addTrack(track);
  $('dmRemoteVideo').srcObject = dmCall.remoteStream;
  $('dmPipVideo').srcObject = dmCall.remoteStream;
  // Dedicated audio element so voice is heard even when the call screen is
  // minimized/hidden (video elements alone get paused by some browsers).
  if (!dmCall.remoteAudioEl) {
    const audio = document.createElement('audio');
    audio.autoplay = true;
    audio.dataset.dmRemote = '1';
    $('remoteAudioBox').appendChild(audio);
    dmCall.remoteAudioEl = audio;
    applySpeaker(audio);
  }
  if (dmCall.remoteAudioEl.srcObject !== dmCall.remoteStream) dmCall.remoteAudioEl.srcObject = dmCall.remoteStream;
  dmCall.remoteAudioEl.play().catch(() => {});
  [$('dmRemoteVideo'), $('dmPipVideo')].forEach((v) => { if (v) v.play().catch(() => {}); });
  const hasVideo = dmCall.remoteStream.getVideoTracks().length > 0;
  $('dmCallAvatarWrap').classList.toggle('hidden', hasVideo);
  $('dmPipAvatar').style.display = hasVideo ? 'none' : 'grid';
  markCallConnected();
}
function createDmPeer(peerId) {
  if (dmCall.pc) return dmCall.pc;
  const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
  dmCall.pc = pc;
  if (dmCall.localStream) {
    dmCall.localStream.getTracks().forEach((t) => { try { pc.addTrack(t, dmCall.localStream); } catch {} });
  }
  pc.onicecandidate = (event) => {
    if (event.candidate) socket.emit('callSignal', { to: peerId, data: { type: 'candidate', candidate: event.candidate.toJSON() } });
  };
  pc.ontrack = (event) => attachRemoteTrack(event.track, event.streams && event.streams[0]);
  pc.onconnectionstatechange = () => { if (pc.connectionState === 'connected') markCallConnected(); };
  dmCall.pendingCandidates.splice(0).forEach((c) => pc.addIceCandidate(c).catch(() => {}));
  return pc;
}
function updateDmCallButtons() {
  const muted = dmCall.muted;
  $('dmMuteBtn').textContent = muted ? '🔇' : '🎙';
  $('dmMuteBtn').classList.toggle('off', muted);
  $('dmPipMuteBtn').textContent = muted ? '🔇' : '🎙';
  const hasVideo = Boolean(dmCall.localStream && dmCall.localStream.getVideoTracks().length);
  $('dmVideoToggleBtn').textContent = hasVideo ? '📹' : '🚫';
}
function toggleDmMute() {
  const track = dmCall.localStream && dmCall.localStream.getAudioTracks()[0];
  if (!track) return;
  track.enabled = !track.enabled;
  dmCall.muted = !track.enabled;
  updateDmCallButtons();
}
async function switchDmCamera() {
  if (!dmCall.localStream) return;
  const currentTrack = dmCall.localStream.getVideoTracks()[0];
  const nextFacing = dmCall._facing === 'environment' ? 'user' : 'environment';
  try {
    const constraints = nextFacing === 'environment' ? { facingMode: { exact: 'environment' } } : { facingMode: 'user' };
    const stream = await navigator.mediaDevices.getUserMedia({ video: constraints });
    const track = stream.getVideoTracks()[0];
    if (!track) return;
    dmCall._facing = nextFacing;
    if (currentTrack && dmCall.pc) {
      const sender = dmCall.pc.getSenders().find((s) => s.track === currentTrack);
      if (sender) {
        await sender.replaceTrack(track);
        dmCall.localStream.removeTrack(currentTrack);
        currentTrack.stop();
        dmCall.localStream.addTrack(track);
        attachLocalPreview();
        updateDmCallButtons();
        return;
      }
    }
    if (currentTrack) {
      dmCall.localStream.removeTrack(currentTrack);
      currentTrack.stop();
    }
    dmCall.localStream.addTrack(track);
    dmCall.kind = 'video';
    if (dmCall.pc) {
      dmCall.pc.addTrack(track, dmCall.localStream);
      const offer = await dmCall.pc.createOffer();
      await dmCall.pc.setLocalDescription(offer);
      socket.emit('callSignal', { to: dmCall.peerId, data: { type: 'offer', offer: dmCall.pc.localDescription } });
    }
    attachLocalPreview();
    updateDmCallButtons();
  } catch { showToast('Could not switch camera.', true); }
}
async function toggleDmVideo() {
  const existing = dmCall.localStream && dmCall.localStream.getVideoTracks()[0];
  if (existing) {
    existing.enabled = !existing.enabled;
    attachLocalPreview();
    updateDmCallButtons();
    return;
  }
  try {
    const vs = await navigator.mediaDevices.getUserMedia({ video: videoConstraints() });
    const track = vs.getVideoTracks()[0];
    if (!track) return;
    if (!dmCall.localStream) dmCall.localStream = new MediaStream();
    dmCall.localStream.addTrack(track);
    dmCall.kind = 'video';
    attachLocalPreview();
    if (dmCall.pc) {
      dmCall.pc.addTrack(track, dmCall.localStream);
      const offer = await dmCall.pc.createOffer();
      await dmCall.pc.setLocalDescription(offer);
      socket.emit('callSignal', { to: dmCall.peerId, data: { type: 'offer', offer: dmCall.pc.localDescription } });
    }
    updateDmCallButtons();
  } catch { showToast('Camera unavailable.', true); }
}
function cleanupDmCall() {
  stopCallSounds();
  clearInterval(dmCall.timerInt);
  dmCall.timerInt = null;
  try { dmCall.pc?.close(); } catch {}
  dmCall.pc = null;
  if (dmCall.localStream) dmCall.localStream.getTracks().forEach((t) => { try { t.stop(); } catch {} });
  dmCall.localStream = null;
  dmCall.remoteStream = null;
  if (dmCall.remoteAudioEl) {
    try { dmCall.remoteAudioEl.pause(); dmCall.remoteAudioEl.srcObject = null; dmCall.remoteAudioEl.remove(); } catch {}
    dmCall.remoteAudioEl = null;
  }
  $('dmRemoteVideo').srcObject = null;
  $('dmLocalVideo').srcObject = null;
  $('dmPipVideo').srcObject = null;
  $('callScreen').classList.add('hidden');
  $('callPiP').classList.add('hidden');
  $('incomingCall').classList.add('hidden');
  $('dmCallTimer').textContent = '';
  $('dmPipTimer').textContent = '0:00';
  dmCall.peerId = null;
  dmCall.phase = 'idle';
  dmCall.connectedAt = null;
  dmCall.muted = false;
  dmCall.pendingCandidates = [];
  dmCall.incomingFrom = null;
  dmCall.incomingCaller = null;
  releaseWakeLock();
}
async function startDmCall(peerId, kind = 'voice') {
  if (!peerId || peerId === myId) { showToast('Pick someone else to call.', true); return; }
  if (dmCall.phase !== 'idle') { showToast('A call is already in progress.'); return; }
  const peer = memberById(peerId);
  if (!peer) { showToast('That person is not online.', true); return; }
  if (!mediaSupported()) { showToast('Calls need HTTPS/localhost and a supported browser.', true); return; }
  dmCall.peerId = peerId;
  dmCall.kind = kind === 'video' ? 'video' : 'voice';
  dmCall.phase = 'outgoing';
  dmCall.muted = false;
  try { dmCall.localStream = await getDmMedia(dmCall.kind); }
  catch (e) {
    dmCall.peerId = null; dmCall.phase = 'idle';
    showToast('Mic/camera permission denied. Allow it in browser settings.', true);
    return;
  }
  createDmPeer(peerId);
  showCallScreenUI(peer.displayName);
  setCallStatus('Calling…');
  attachLocalPreview();
  updateDmCallButtons();
  socket.emit('callInvite', { to: peerId, kind: dmCall.kind });
  startRingback();
  acquireWakeLock();
}
async function acceptIncomingCall() {
  const from = dmCall.incomingFrom;
  if (!from) return;
  ensurePushSubscription(true);
  stopCallSounds();
  $('incomingCall').classList.add('hidden');
  dmCall.peerId = from;
  dmCall.kind = dmCall.incomingKind;
  dmCall.phase = 'connecting';
  dmCall.incomingFrom = null;
  try { dmCall.localStream = await getDmMedia(dmCall.kind); }
  catch (e) {
    showToast('Mic/camera permission denied.', true);
    socket.emit('callDecline', { to: from });
    cleanupDmCall();
    return;
  }
  createDmPeer(from);
  const peer = memberById(from);
  showCallScreenUI(peer?.displayName || 'Calling');
  setCallStatus('Connecting…');
  attachLocalPreview();
  updateDmCallButtons();
  socket.emit('callAccept', { to: from });
  acquireWakeLock();
}
function declineIncomingCall() {
  const from = dmCall.incomingFrom;
  stopCallSounds();
  $('incomingCall').classList.add('hidden');
  dmCall.incomingFrom = null;
  dmCall.incomingCaller = null;
  if (from) socket.emit('callDecline', { to: from });
}
function hangupDmCall() {
  const peerId = dmCall.peerId || dmCall.incomingFrom;
  const secs = dmCall.connectedAt ? Math.floor((Date.now() - dmCall.connectedAt) / 1000) : 0;
  if (peerId) socket.emit('callHangup', { to: peerId, durationSec: secs });
  cleanupDmCall();
}
function showIncomingPopup(from, kind, caller) {
  dmCall.incomingFrom = from;
  dmCall.incomingKind = kind === 'video' ? 'video' : 'voice';
  dmCall.incomingCaller = caller || null;
  const peer = memberById(from) || caller || {};
  $('incomingName').textContent = peer.displayName || peer.name || 'Someone';
  $('incomingKind').textContent = dmCall.incomingKind === 'video' ? 'Incoming video call…' : 'Incoming voice call…';
  setAvatarInto($('incomingAvatar'), peer);
  $('incomingCall').classList.remove('hidden');
  startIncomingRing();
  if (navigator.vibrate) navigator.vibrate([280, 120, 280]);
}
socket.on('callIncoming', ({ from, kind, caller }) => {
  if (dmCall.phase !== 'idle') {
    socket.emit('callDecline', { to: from });
    return;
  }
  showIncomingPopup(from, kind, caller);
});
function maybeRestoreIncomingCall() {
  const params = new URLSearchParams(window.location.search);
  const fromParam = params.get('incomingCall');
  const autoAccept = params.get('autoAccept') === '1';
  if (fromParam) window.history.replaceState({}, '', window.location.pathname);
  if (dmCall.phase !== 'idle') return;
  socket.emit('requestPendingCall', (pending) => {
    if (!pending || dmCall.phase !== 'idle') return;
    showIncomingPopup(pending.from, pending.kind, pending.caller);
    if (autoAccept) setTimeout(() => acceptIncomingCall(), 700);
  });
}
socket.on('callAccepted', async ({ from }) => {
  if (dmCall.phase !== 'outgoing' || dmCall.peerId !== from || !dmCall.pc) return;
  stopCallSounds();
  dmCall.phase = 'connecting';
  setCallStatus('Connecting…');
  try {
    const offer = await dmCall.pc.createOffer();
    await dmCall.pc.setLocalDescription(offer);
    socket.emit('callSignal', { to: from, data: { type: 'offer', offer: dmCall.pc.localDescription } });
  } catch (e) { console.error(e); }
});
socket.on('callSignal', async ({ from, data }) => {
  if (!data) return;
  if (data.type === 'candidate') {
    if (dmCall.pc) dmCall.pc.addIceCandidate(data.candidate).catch(() => {});
    else dmCall.pendingCandidates.push(data.candidate);
    return;
  }
  if (!dmCall.pc) {
    if (dmCall.localStream && (dmCall.phase === 'connecting' || dmCall.phase === 'connected')) createDmPeer(from);
    else return;
  }
  if (!dmCall.pc) return;
  try {
    if (data.type === 'offer') {
      await dmCall.pc.setRemoteDescription(data.offer);
      const answer = await dmCall.pc.createAnswer();
      await dmCall.pc.setLocalDescription(answer);
      socket.emit('callSignal', { to: from, data: { type: 'answer', answer: dmCall.pc.localDescription } });
    } else if (data.type === 'answer') {
      await dmCall.pc.setRemoteDescription(data.answer);
    }
  } catch (e) { console.error(e); }
});
socket.on('callDeclined', ({ from }) => {
  if (dmCall.peerId === from) { cleanupDmCall(); showToast('Call declined.'); }
});
socket.on('callMissed', ({ withUserId }) => {
  if (dmCall.peerId === withUserId) { cleanupDmCall(); showToast('No answer — missed call.'); }
});
socket.on('callMissedIncoming', ({ withUserId }) => {
  if (dmCall.incomingFrom === withUserId) {
    stopCallSounds();
    $('incomingCall').classList.add('hidden');
    dmCall.incomingFrom = null;
    const p = memberById(withUserId);
    showToast(`Missed call from ${p?.displayName || 'them'}`);
  }
});
socket.on('callEnded', ({ from, durationSec }) => {
  const wasActive = dmCall.phase !== 'idle';
  const secs = durationSec || (dmCall.connectedAt ? Math.floor((Date.now() - dmCall.connectedAt) / 1000) : 0);
  cleanupDmCall();
  if (wasActive) showToast(secs ? `Call ended · ${fmtCallTime(secs)}` : 'Call ended.');
});
socket.on('callFailed', ({ reason }) => {
  cleanupDmCall();
  showToast(reason === 'busy' ? 'That person is busy on another call.' : 'Could not place the call.', true);
});
$('acceptCallBtn').addEventListener('click', acceptIncomingCall);
$('declineCallBtn').addEventListener('click', declineIncomingCall);
$('dmHangupBtn').addEventListener('click', hangupDmCall);
$('dmPipHangupBtn').addEventListener('click', hangupDmCall);
$('dmMuteBtn').addEventListener('click', toggleDmMute);
$('dmPipMuteBtn').addEventListener('click', toggleDmMute);
$('dmVideoToggleBtn').addEventListener('click', toggleDmVideo);
$('dmSwitchCamBtn').addEventListener('click', switchDmCamera);
document.addEventListener('pointerdown', () => ensureCallAudio(), { once: true });
$('dmMinimizeBtn').addEventListener('click', () => {
  $('callScreen').classList.add('hidden');
  $('callPiP').classList.remove('hidden');
});
$('callPiPMain').addEventListener('click', () => {
  if (Date.now() - pipMovedAt < 250) return;
  $('callPiP').classList.add('hidden');
  if (dmCall.phase !== 'idle') $('callScreen').classList.remove('hidden');
});
$('dmVoiceBtn').addEventListener('click', () => { if (dmState.peerId) startDmCall(dmState.peerId, 'voice'); });
$('dmVideoBtn').addEventListener('click', () => { if (dmState.peerId) startDmCall(dmState.peerId, 'video'); });
// Draggable PiP
(() => {
  const pip = $('callPiP');
  let drag = null;
  pip.addEventListener('pointerdown', (event) => {
    if (event.target.closest('button')) return;
    const r = pip.getBoundingClientRect();
    drag = { dx: event.clientX - r.left, dy: event.clientY - r.top, moved: false };
    pip.setPointerCapture(event.pointerId);
  });
  pip.addEventListener('pointermove', (event) => {
    if (!drag) return;
    drag.moved = true;
    const x = Math.max(4, Math.min(event.clientX - drag.dx, window.innerWidth - pip.offsetWidth - 4));
    const y = Math.max(4, Math.min(event.clientY - drag.dy, window.innerHeight - pip.offsetHeight - 4));
    pip.style.left = `${x}px`;
    pip.style.top = `${y}px`;
    pip.style.right = 'auto';
    pip.style.bottom = 'auto';
  });
  const endDrag = () => {
    if (drag && drag.moved) pipMovedAt = Date.now();
    drag = null;
  };
  pip.addEventListener('pointerup', endDrag);
  pip.addEventListener('pointercancel', endDrag);
})();

socket.on('voiceMembers', ({ ids }) => {
  (ids || []).forEach((id) => { if (id !== myId) createPeer(id, true); });
});
socket.on('voicePeerJoined', () => {});
socket.on('voicePeerLeft', ({ playerId }) => {
  closePeer(playerId);
  speakingPlayers.delete(playerId);
  syncVoiceTiles();
});
socket.on('mediaStateUpdated', ({ playerId, screenTrackId }) => {
  const peer = peers.get(playerId);
  if (peer && screenTrackId) peer.screenTrackIds.add(screenTrackId);
  syncVoiceTiles();
});
socket.on('voiceSpeaking', ({ playerId, speaking }) => {
  if (speaking) speakingPlayers.add(playerId); else speakingPlayers.delete(playerId);
  if (state) {
    const member = memberById(playerId);
    if (member) member.speaking = speaking;
  }
  document.querySelectorAll(`[data-speaking-for="${CSS.escape(playerId)}"]`).forEach((node) => node.classList.toggle('speaking', speaking));
});
socket.on('voiceSignal', async ({ from, data }) => {
  if (!call.joined || !data) return;
  const pc = createPeer(from, false);
  try {
    if (data.type === 'offer') {
      if (pc.signalingState === 'have-local-offer') {
        const polite = myId < from;
        if (!polite) return;
        await pc.setLocalDescription({ type: 'rollback' });
      }
      await pc.setRemoteDescription(data.offer);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      socket.emit('voiceSignal', { to: from, data: { type: 'answer', answer: pc.localDescription } });
    } else if (data.type === 'answer') {
      await pc.setRemoteDescription(data.answer);
    } else if (data.type === 'candidate' && data.candidate) {
      await pc.addIceCandidate(data.candidate);
    }
  } catch (error) {
    console.warn('Voice/video signaling failed', error);
  }
});

function getFullscreenElement() {
  return document.fullscreenElement || document.webkitFullscreenElement || null;
}
function updateFullscreenButton() {
  const btn = $('fullscreenCallBtn');
  const panel = $('voicePanel');
  if (!btn || !panel) return;
  const active = Boolean(getFullscreenElement());
  panel.classList.toggle('is-fullscreen', active);
  btn.classList.toggle('active', active);
  btn.setAttribute('aria-pressed', String(active));
  btn.textContent = active ? '⛶ Exit' : '⛶ Fullscreen';
  if (!active) spotlightEnteredFullscreen = false;
}
async function requestCallFullscreen(fromSpotlight = false) {
  const panel = $('voicePanel');
  if (!panel || getFullscreenElement()) return true;
  const request = panel.requestFullscreen || panel.webkitRequestFullscreen;
  if (!request) {
    if (fromSpotlight) showToast('Fullscreen yee browser ma supported chaina — zoom mode on bhayo.', true);
    else showToast('Fullscreen yee browser ma supported chaina.', true);
    return false;
  }
  try {
    await request.call(panel);
    spotlightEnteredFullscreen = fromSpotlight;
    updateFullscreenButton();
    return true;
  } catch (error) {
    console.warn('Fullscreen failed', error);
    if (fromSpotlight) showToast('Fullscreen kholna sakiena — zoom mode on bhayo.', true);
    updateFullscreenButton();
    return false;
  }
}
async function exitCallFullscreen() {
  const exit = document.exitFullscreen || document.webkitExitFullscreen;
  if (getFullscreenElement() && exit) {
    try { await exit.call(document); } catch {}
  }
  updateFullscreenButton();
}
async function toggleCallFullscreen() {
  if (getFullscreenElement()) await exitCallFullscreen();
  else {
    spotlightEnteredFullscreen = false;
    await requestCallFullscreen(false);
  }
}
document.addEventListener('fullscreenchange', updateFullscreenButton);
document.addEventListener('webkitfullscreenchange', updateFullscreenButton);
function clearSpotlight(exitFullscreenToo = true) {
  const wasSpotlight = spotlightPlayerId;
  spotlightPlayerId = null;
  syncVoiceTiles();
  if (exitFullscreenToo && spotlightEnteredFullscreen) exitCallFullscreen();
  return wasSpotlight;
}
async function toggleSpotlight(playerId) {
  if (spotlightPlayerId === playerId) {
    clearSpotlight(true);
    return;
  }
  spotlightPlayerId = playerId;
  syncVoiceTiles();
  const member = memberById(playerId);
  const hasVideo = Boolean(member && (member.cameraOn || member.screenSharing));
  if (hasVideo && !getFullscreenElement()) await requestCallFullscreen(true);
}
$('fullscreenCallBtn')?.addEventListener('click', toggleCallFullscreen);
$('closeSpotlightBtn')?.addEventListener('click', () => clearSpotlight(true));
$('callStage')?.addEventListener('click', (event) => {
  if (event.target.closest('#closeSpotlightBtn')) return;
  if (event.target === $('callStage') && spotlightPlayerId) clearSpotlight(true);
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && spotlightPlayerId && !getFullscreenElement()) clearSpotlight(false);
});

function syncVoiceTiles() {
  const grid = $('videoGrid');
  if (!grid) return;
  if (!state) return;
  const channelId = call.joined ? call.channelId : activeVoiceChannelId;
  const channel = voiceChannelById(channelId);
  $('activeVoiceName').textContent = channel ? channel.name : channelId;
  updateMobileTitle();
  const desired = state.members.filter((m) => m.inVoice && m.voiceChannelId === channelId);
  $('voicePanelCount').textContent = `${desired.length} in call`;
  $('voiceEmptyState').classList.toggle('hidden', desired.length > 0);
  const desiredIds = new Set(desired.map((m) => m.id));
  if (spotlightPlayerId && !desiredIds.has(spotlightPlayerId)) spotlightPlayerId = null;
  const stageWrap = $('callStageWrap');
  const stage = $('callStage');
  grid.classList.toggle('spotlight-active', Boolean(spotlightPlayerId));
  if (stageWrap) stageWrap.classList.toggle('hidden', !spotlightPlayerId);
  document.querySelectorAll('#voicePanel [data-voice-tile]').forEach((tile) => {
    if (!desiredIds.has(tile.dataset.voiceTile)) tile.remove();
  });
  const tileById = new Map();
  desired.forEach((member) => {
    let tile = document.querySelector(`#voicePanel [data-voice-tile="${CSS.escape(member.id)}"]`);
    if (!tile) {
      tile = document.createElement('div');
      tile.className = 'video-tile';
      tile.dataset.voiceTile = member.id;
      tile.dataset.speakingFor = member.id;
      tile.setAttribute('role', 'button');
      tile.tabIndex = 0;
      tile.title = 'Click to zoom fullscreen';
      tile.setAttribute('aria-label', `Zoom ${member.displayName}`);
      tile.addEventListener('click', () => toggleSpotlight(member.id));
      tile.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          toggleSpotlight(member.id);
        }
      });
      tile.innerHTML = `
        <video autoplay playsinline muted></video>
        <div class="avatar-stage"><div class="big-person-avatar"></div><div class="voice-wave"><i></i><i></i><i></i><i></i><i></i></div></div>
        <div class="video-placeholder">Camera / screen starting...</div>
        <span class="tile-badge speaking-badge hidden">● SPEAKING</span>
        <span class="tile-badge screen-badge hidden">SCREEN SHARING</span>
        <span class="tile-hand hidden">✋</span>
        <div class="tile-label"></div>`;
      grid.appendChild(tile);
    }
    tileById.set(member.id, tile);
    const isSelf = member.id === myId;
    tile.classList.toggle('local-tile', isSelf);
    const speaking = speakingPlayers.has(member.id) || member.speaking;
    tile.classList.toggle('speaking', speaking);
    tile.querySelector('.speaking-badge').classList.toggle('hidden', !speaking);
    tile.querySelector('.screen-badge').classList.toggle('hidden', !member.screenSharing);
    tile.querySelector('.tile-hand').classList.toggle('hidden', !member.handRaised);
    tile.querySelector('.tile-label').textContent = `${member.displayName}${isSelf ? ' (You)' : ''}${member.muted ? ' • 🎙✕' : ''}${member.handRaised ? ' • ✋' : ''}`;

    const avatarStage = tile.querySelector('.avatar-stage');
    const bigAvatar = tile.querySelector('.big-person-avatar');
    bigAvatar.innerHTML = '';
    bigAvatar.style.setProperty('--person-color', member.color || '#0EA5E9');
    if (member.avatarImage) {
      const img = document.createElement('img');
      img.src = member.avatarImage;
      bigAvatar.appendChild(img);
    } else {
      bigAvatar.textContent = avatarDisplay(member);
    }

    let stream = null;
    const peer = peers.get(member.id);
    if (isSelf) stream = member.screenSharing ? call.screenStream : call.cameraStream;
    else if (peer) stream = member.screenSharing ? peer.screenStream : peer.cameraStream;
    const video = tile.querySelector('video');
    if (stream && video.srcObject !== stream) video.srcObject = stream;
    const hasVideo = Boolean(stream && stream.getVideoTracks().some((t) => t.readyState === 'live' && !t.muted));
    tile.classList.toggle('has-video', hasVideo || Boolean(member.cameraOn || member.screenSharing));
    tile.classList.toggle('is-spotlight', spotlightPlayerId === member.id);
    tile.title = spotlightPlayerId === member.id ? 'Click to go back to grid' : 'Click to zoom fullscreen';
    video.style.display = hasVideo ? 'block' : 'none';
    avatarStage.style.display = hasVideo ? 'none' : 'flex';
    video.classList.toggle('screen-video', Boolean(member.screenSharing));
    video.classList.toggle('camera-video', !member.screenSharing);
    tile.querySelector('.video-placeholder').style.display = member.screenSharing && !hasVideo ? 'grid' : 'none';
    if (hasVideo) video.play().catch(() => {});
  });
  if (stage) {
    if (spotlightPlayerId && tileById.has(spotlightPlayerId)) {
      const stageTile = tileById.get(spotlightPlayerId);
      if (stageTile.parentElement !== stage) stage.appendChild(stageTile);
      desired.forEach((member) => {
        if (member.id === spotlightPlayerId) return;
        const tile = tileById.get(member.id);
        if (tile && tile.parentElement !== grid) grid.appendChild(tile);
      });
    } else {
      desired.forEach((member) => {
        const tile = tileById.get(member.id);
        if (tile && tile.parentElement !== grid) grid.appendChild(tile);
        else if (tile) grid.appendChild(tile);
      });
    }
  }
}
function updateCallControls() {
  const channelName = voiceChannelById(call.channelId || activeVoiceChannelId)?.name || 'voice';
  const noiseBtn = $('noiseToggleBtn');
  noiseBtn.classList.toggle('active', call.noiseFilter);
  noiseBtn.setAttribute('aria-pressed', String(call.noiseFilter));
  noiseBtn.textContent = `🔊 Noise Filter${call.noiseFilter ? ' On' : ''}`;

  const muteText = call.muted ? '🔊 Unmute' : '🎙 Mute';
  const muteBtn = $('muteBtn');
  muteBtn.disabled = !call.joined;
  muteBtn.textContent = muteText;
  muteBtn.classList.toggle('active', call.muted);

  const cameraText = call.cameraOn ? '🎥 Camera On' : '🎥 Camera Off';
  const cameraBtn = $('cameraBtn');
  cameraBtn.textContent = cameraText;
  cameraBtn.classList.toggle('active', call.cameraOn);

  const shareBtn = $('shareBtn');
  shareBtn.textContent = call.screenSharing ? '🖥 Stop Share' : '🖥 Share Screen';
  shareBtn.classList.toggle('active', call.screenSharing);

  const handBtn = $('handBtn');
  handBtn.disabled = !call.joined;
  handBtn.textContent = call.handRaised ? '✋ Hand Raised' : '✋ Raise Hand';
  handBtn.classList.toggle('active', call.handRaised);
  handBtn.setAttribute('aria-pressed', String(call.handRaised));

  const leaveCallBtn = $('leaveCallBtn');
  if (leaveCallBtn) leaveCallBtn.disabled = !call.joined;

  $('dockMuteBtn').textContent = call.muted ? '🔊 Unmute' : '🎙 Mute';
  $('dockMuteBtn').disabled = !call.joined;
  $('dockMuteBtn').classList.toggle('active', call.muted);
  $('dockCameraBtn').textContent = call.cameraOn ? '🎥 On' : '🎥 Camera';
  $('dockCameraBtn').classList.toggle('active', call.cameraOn);
  $('dockShareBtn').textContent = call.screenSharing ? '🖥 Stop' : '🖥 Share';
  $('dockShareBtn').classList.toggle('active', call.screenSharing);
  $('dockLeaveBtn').disabled = !call.joined;

  const heroBtn = $('joinVoiceRoomBtn');
  heroBtn.innerHTML = call.joined ? `In Voice — ${escapeHtml(channelName)} 🔊` : 'Join Voice Room <span aria-hidden="true">🔊</span>';
  updateMobileTabBadges();
}
$('noiseToggleBtn').addEventListener('click', toggleNoiseFilter);
$('muteBtn').addEventListener('click', toggleMute);
$('dockMuteBtn').addEventListener('click', toggleMute);
$('cameraBtn').addEventListener('click', toggleCamera);
$('dockCameraBtn').addEventListener('click', toggleCamera);
$('shareBtn').addEventListener('click', toggleScreenShare);
$('dockShareBtn').addEventListener('click', toggleScreenShare);
$('handBtn').addEventListener('click', toggleHand);
$('leaveCallBtn')?.addEventListener('click', async () => {
  await exitCallFullscreen();
  leaveVoice();
});
$('dockLeaveBtn').addEventListener('click', leaveVoice);

/* ---------- Render room ---------- */
function renderMetrics() {
  if (!state) return;
  const members = state.members.length;
  const inVoice = state.members.filter((m) => m.inVoice).length;
  $('onlineCount').textContent = `${members} Member${members === 1 ? '' : 's'}`;
  $('inVoiceCount').textContent = `${inVoice} Active`;
  $('roomStatusText').textContent = joinedRoom ? 'Live Room' : 'Connecting...';
  $('inviteLinkText').textContent = shortInviteText();
}
function renderState(forceMessages = false) {
  if (!state) return;
  if (!state.textChannels.some((c) => c.id === activeTextChannelId)) {
    activeTextChannelId = state.textChannels[0] ? state.textChannels[0].id : 'general-chat';
  }
  if (!state.voiceChannels.some((c) => c.id === activeVoiceChannelId)) {
    activeVoiceChannelId = call.joined && call.channelId ? call.channelId : (state.voiceChannels[0] ? state.voiceChannels[0].id : 'main-lounge');
  }
  if (call.joined && call.channelId) activeVoiceChannelId = call.channelId;
  delete unreadCounts[activeTextChannelId];
  renderMetrics();
  renderAuth();
  renderSidebar();
  renderChatHeader();
  syncVoiceTiles();
  updateCallControls();
  renderMessages(forceMessages);
  const typing = (state.typingByChannel && state.typingByChannel[activeTextChannelId]) || [];
  renderTyping(typing);
}
renderAuth();
updateCallControls();
loadGoogleStatus();
