const { io } = require('socket.io-client');

const SERVER_URL = process.env.SERVER_URL || 'http://localhost:3000';
const clients = [];
const slug = `test-${Date.now().toString(36)}`;
const passes = [];

function assert(condition, message) {
  if (!condition) throw new Error(message);
  passes.push(message);
  console.log(`PASS ${message}`);
}
function waitFor(socket, event, predicate = () => true, timeoutMs = 12000, label = event) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`Timeout waiting for ${label}`));
    }, timeoutMs);
    function handler(data) {
      let ok = false;
      try { ok = predicate(data); } catch {}
      if (ok) {
        clearTimeout(timer);
        socket.off(event, handler);
        resolve(data);
      }
    }
    socket.on(event, handler);
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function emitAck(socket, event, payload) {
  return new Promise((resolve) => socket.emit(event, payload, resolve));
}
async function connectClient(name, provider = 'Guest') {
  const socket = io(SERVER_URL, { transports: ['websocket', 'polling'], forceNew: true });
  clients.push(socket);
  const info = { socket, name, id: null, state: null };
  socket.on('roomUpdated', (state) => { info.state = state; });
  await waitFor(socket, 'connect', () => true, 10000, `${name} connect`);
  const joinedPromise = waitFor(socket, 'roomJoined', () => true, 10000, `${name} roomJoined`);
  socket.emit('joinRoom', {
    slug,
    profile: { name, provider, avatarEmoji: '😀', avatarColor: '#0EA5E9', status: 'Online' },
  });
  const joined = await joinedPromise;
  info.id = joined.playerId;
  info.state = joined.state;
  return info;
}

(async () => {
  try {
    const host = await connectClient('HostUser');
    assert(host.state && host.state.slug === slug, 'host joined dynamic room slug');
    assert(host.state.textChannels.some((c) => c.id === 'general-chat'), 'default text channels exist');
    assert(host.state.voiceChannels.some((c) => c.id === 'main-lounge'), 'default voice channels exist');

    const bee = await connectClient('BeeUser');
    const cee = await connectClient('CeeUser');
    await waitFor(host.socket, 'roomUpdated', (s) => s.members.length === 3, 10000, '3 members');
    assert(true, 'three members present in same room');

    const chatPromise = waitFor(bee.socket, 'messageCreated', (m) => m.text === 'Hello NEPTALKS', 10000, 'chat message');
    host.socket.emit('sendMessage', { channelId: 'general-chat', text: 'Hello NEPTALKS' });
    const chatMessage = await chatPromise;
    assert(chatMessage.authorId === host.id, 'chat message relayed with author');

    const textBroadcastPromise = waitFor(host.socket, 'roomUpdated', (s) => s.textChannels.some((c) => c.id === 'dev-links'), 10000, 'text channel broadcast');
    const createdText = await emitAck(bee.socket, 'createTextChannel', { name: 'dev-links' });
    assert(createdText.ok && createdText.channel.id === 'dev-links', 'member created text channel inside room');
    await textBroadcastPromise;
    const createdVoice = await emitAck(cee.socket, 'createVoiceChannel', { name: 'Focus Den' });
    assert(createdVoice.ok && createdVoice.channel.name === 'Focus Den', 'member created voice channel inside room');

    const newChannelPromise = waitFor(host.socket, 'messageCreated', (m) => m.channelId === 'dev-links' && m.text === 'Useful link inside', 10000, 'new channel message');
    bee.socket.emit('sendMessage', { channelId: 'dev-links', text: 'Useful link inside' });
    await newChannelPromise;
    assert(true, 'message works in newly created text channel');

    const attachmentPromise = waitFor(cee.socket, 'messageCreated', (m) => m.attachment && m.attachment.name === 'hello.txt', 10000, 'attachment message');
    host.socket.emit('sendMessage', {
      channelId: 'general-chat',
      text: 'Sharing a test file',
      attachment: { name: 'hello.txt', type: 'text/plain', size: 11, dataUrl: 'data:text/plain;base64,aGVsbG8gdGVzdA==' },
    });
    await attachmentPromise;
    assert(true, 'file attachment message relayed');

    const reactionPromise = waitFor(host.socket, 'messageUpdated', (m) => m.message.id === chatMessage.id && (m.message.reactions['👍'] || []).includes(bee.id), 10000, 'reaction update');
    bee.socket.emit('addReaction', { channelId: 'general-chat', messageId: chatMessage.id, emoji: '👍' });
    await reactionPromise;
    assert(true, 'emoji reaction added and broadcast');

    const typingPromise = waitFor(host.socket, 'typingUpdated', (t) => t.channelId === 'general-chat' && t.users.some((u) => u.id === bee.id), 10000, 'typing indicator');
    bee.socket.emit('typing', { channelId: 'general-chat', isTyping: true });
    await typingPromise;
    assert(true, 'typing indicator relayed');

    host.socket.emit('voiceJoin', { channelId: 'main-lounge' });
    bee.socket.emit('voiceJoin', { channelId: 'main-lounge' });
    cee.socket.emit('voiceJoin', { channelId: 'main-lounge' });
    await waitFor(host.socket, 'roomUpdated', (s) => s.stats.inVoice === 3, 10000, '3 in voice');
    assert(true, 'voice membership counts 3 active');

    host.socket.emit('cameraState', { on: true, trackId: 'fake-camera-track' });
    await waitFor(bee.socket, 'roomUpdated', (s) => s.members.some((m) => m.id === host.id && m.cameraOn), 10000, 'camera state');
    assert(true, 'camera-on state syncs to room members');

    bee.socket.emit('screenState', { on: true, trackId: 'fake-screen-track' });
    await waitFor(host.socket, 'roomUpdated', (s) => s.members.some((m) => m.id === bee.id && m.screenSharing), 10000, 'screen state');
    assert(true, 'screen-sharing state syncs to room members');

    const signalPromise = waitFor(bee.socket, 'voiceSignal', (m) => m.from === host.id && m.data.type === 'offer', 10000, 'voice signal');
    host.socket.emit('voiceSignal', { to: bee.id, data: { type: 'offer', offer: { type: 'offer', sdp: 'fake' } } });
    await signalPromise;
    assert(true, 'voice signaling relayed inside same voice channel');

    cee.socket.emit('voiceJoin', { channelId: 'quick-sync' });
    await waitFor(host.socket, 'roomUpdated', (s) => s.members.some((m) => m.id === cee.id && m.voiceChannelId === 'quick-sync'), 10000, 'cee switched channel');
    const noSignalPromise = waitFor(cee.socket, 'voiceSignal', () => true, 900, 'unexpected cross-channel signal').then(() => false).catch(() => true);
    host.socket.emit('voiceSignal', { to: cee.id, data: { type: 'offer', offer: { type: 'offer', sdp: 'cross-channel' } } });
    const blocked = await noSignalPromise;
    assert(blocked, 'voice signaling blocked across different voice channels');

    bee.socket.emit('updateProfile', { provider: 'Google', status: 'Coding', avatarEmoji: '🚀' });
    await waitFor(host.socket, 'roomUpdated', (s) => s.members.some((m) => m.id === bee.id && m.provider === 'Google' && m.status === 'Coding'), 10000, 'profile sync');
    assert(true, 'profile/provider/status syncs to room');

    cee.socket.disconnect();
    await waitFor(host.socket, 'roomUpdated', (s) => s.members.length === 2, 10000, 'member leaves');
    assert(true, 'disconnect removes member from room');

    console.log('\nAll NEPTALKS simulation checks passed:');
    passes.forEach((line) => console.log(`- PASS ${line}`));
  } finally {
    clients.forEach((socket) => { try { socket.disconnect(); } catch {} });
  }
})().catch((error) => {
  console.error(`\nFAIL ${error.message}`);
  clients.forEach((socket) => { try { socket.disconnect(); } catch {} });
  process.exit(1);
});
