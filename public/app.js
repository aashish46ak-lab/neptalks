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
});
socket.on('roomUpdated', (roomState) => {
  state = roomState;
  messagesByChannel = roomState.messagesByChannel || messagesByChannel;
  renderState(false);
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
    $('voicePanel').scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
  joinVoiceChannel(activeVoiceChannelId || 'main-lounge');
});

/* ---------- Nav tabs ---------- */
document.querySelectorAll('[data-nav]').forEach((button) => {
  button.addEventListener('click', () => {
    document.querySelectorAll('.pill-tab').forEach((b) => b.classList.toggle('active', b === button));
    const target = button.dataset.nav;
    if (target === 'home') window.scrollTo({ top: 0, behavior: 'smooth' });
    if (target === 'rooms') $('channelsPanel').scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (target === 'voice') {
      $('voicePanel').scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (!call.joined) joinVoiceChannel(activeVoiceChannelId || 'main-lounge');
    }
    if (target === 'files') openFiles();
    if (target === 'rules') openModal('rulesModal');
  });
});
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
}
function renderChatHeader() {
  const channel = textChannelById(activeTextChannelId);
  $('activeTextName').textContent = `#${channel ? channel.name : activeTextChannelId}`;
  $('chatMemberCount').textContent = state ? `${state.members.length} online` : 'Connecting...';
}

/* ---------- Messages ---------- */
function messageSignature(messages) {
  return messages.map((m) => {
    const reactions = Object.entries(m.reactions || {}).map(([emoji, users]) => `${emoji}:${users.length}`).join(',');
    return `${m.id}|${m.ts}|${m.text}|${m.attachment ? m.attachment.name : ''}|${reactions}`;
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
    row.className = `message-row${message.authorId === 'system' ? ' system-message' : ''}`;
    if (message.authorId !== 'system') {
      row.appendChild(makeAvatar(message, 'message-avatar'));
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
      body.appendChild(meta);
    }
    const textEl = document.createElement('div');
    textEl.className = 'message-text';
    textEl.appendChild(linkifyText(message.text || ''));
    body.appendChild(textEl);
    if (message.attachment) body.appendChild(makeAttachmentElement(message));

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
    row.appendChild(body);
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
  });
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
