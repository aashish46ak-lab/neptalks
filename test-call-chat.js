// Integration test: reply quotes, voice attachments, forward, delete/unsend,
// DMs, and the 1:1 call lifecycle (invite -> decline -> missed log,
// invite -> accept -> hangup -> ended log).
// Run the server first: PORT=3000 node server.js, then: node test-call-chat.js
const { io } = require('socket.io-client');

const BASE = process.env.SERVER_URL || 'http://localhost:3000';
const slug = `test-call-${Date.now().toString(36)}`;
let pass = 0;
let fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  PASS ${name}`); }
  else { fail++; console.log(`  FAIL ${name} ${extra}`); }
}
function connect(name) {
  return new Promise((resolve, reject) => {
    const s = io(BASE, { transports: ['websocket'] });
    const timer = setTimeout(() => reject(new Error('connect timeout')), 8000);
    s.on('connect', () => {
      s.emit('joinRoom', {
        slug,
        profile: { name, provider: 'Guest', avatarEmoji: '😀', avatarColor: '#0ea5e9', status: 'Online' },
      });
    });
    s.on('roomJoined', ({ playerId }) => { clearTimeout(timer); resolve({ s, id: playerId, name }); });
    s.on('connect_error', (e) => { clearTimeout(timer); reject(e); });
  });
}
function waitFor(socket, event, predicate = () => true, timeout = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.off(event, handler); reject(new Error(`timeout waiting ${event}`)); }, timeout);
    const handler = (data) => {
      try {
        if (predicate(data)) { clearTimeout(timer); socket.off(event, handler); resolve(data); }
      } catch {}
    };
    socket.on(event, handler);
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  console.log(`Testing ${BASE}/r/${slug}`);
  const A = await connect('Alice');
  const B = await connect('Bob');

  // 1) plain message + reply quote
  const p1 = waitFor(B.s, 'messageCreated', (m) => m.text === 'hello world');
  A.s.emit('sendMessage', { channelId: 'general-chat', text: 'hello world' });
  const m1 = await p1;
  check('basic message', !!m1.id);

  const p2 = waitFor(A.s, 'messageCreated', (m) => m.text === 'replying to you');
  B.s.emit('sendMessage', { channelId: 'general-chat', text: 'replying to you', replyToId: m1.id });
  const m2 = await p2;
  check('reply quote attached', m2.replyTo && m2.replyTo.snippet.includes('hello world') && m2.replyTo.authorName.includes('Alice'), JSON.stringify(m2.replyTo));

  // 2) voice attachment
  const p3 = waitFor(B.s, 'messageCreated', (m) => m.attachment && m.attachment.kind === 'voice');
  A.s.emit('sendMessage', {
    channelId: 'general-chat', text: '',
    attachment: { kind: 'voice', type: 'audio/webm', size: 4321, dataUrl: 'data:audio/webm;base64,AAAA', durationMs: 3200, peaks: [0.2, 0.9, 0.4] },
  });
  const m3 = await p3;
  check('voice attachment stored', m3.attachment.peaks.length === 3 && m3.attachment.durationMs === 3200, JSON.stringify(m3.attachment).slice(0, 120));

  // 3) forward to another channel
  const p4 = waitFor(A.s, 'messageCreated', (m) => m.channelId === 'announcements' && m.forwardedFrom);
  B.s.emit('forwardMessage', { scope: 'channel', channelId: 'general-chat', messageId: m1.id, targetKind: 'channel', targetId: 'announcements' });
  const m4 = await p4;
  check('forwarded message', m4.text === 'hello world' && !!m4.forwardedFrom, JSON.stringify(m4.forwardedFrom));

  // 4) unsend own + delete other's
  const p5 = waitFor(B.s, 'messageUpdated', (d) => d.message.id === m1.id && d.message.deleted);
  A.s.emit('deleteMessage', { scope: 'channel', channelId: 'general-chat', messageId: m1.id });
  const d1 = await p5;
  check('unsend own message', d1.message.unsent === true && d1.message.text === '');

  const p6 = waitFor(A.s, 'messageUpdated', (d) => d.message.id === m3.id && d.message.deleted);
  B.s.emit('deleteMessage', { scope: 'channel', channelId: 'general-chat', messageId: m3.id });
  const d2 = await p6;
  check('delete others message (not unsent)', d2.message.unsent === false && d2.message.attachment === null);

  // 5) DM text
  const p7 = waitFor(B.s, 'dmMessage', (d) => d.message.text === 'hi bob dm');
  A.s.emit('sendDm', { toUserId: B.id, text: 'hi bob dm' });
  const dm1 = await p7;
  check('dm delivered with peer id', dm1.withUserId === A.id && !!dm1.message.dmId);

  // 6) call invite -> decline -> missed call logged in DM
  const p8 = waitFor(B.s, 'callIncoming', (d) => d.from === A.id && d.kind === 'voice');
  A.s.emit('callInvite', { to: B.id, kind: 'voice' });
  await p8;
  check('incoming call popup event', true);
  const p9 = waitFor(A.s, 'callDeclined', (d) => d.from === B.id);
  B.s.emit('callDecline', { to: A.id });
  await p9;
  check('decline relayed to caller', true);
  await sleep(300);
  const hist1 = await new Promise((res) => A.s.emit('dmHistory', { withUserId: B.id }, res));
  check('missed call logged in dm', hist1.messages.some((m) => m.callMeta && m.callMeta.status === 'missed' && m.callMeta.kind === 'voice'),
    JSON.stringify(hist1.messages.map((m) => m.callMeta).filter(Boolean)));

  // 7) call invite -> accept -> hangup -> ended logged
  const p10 = waitFor(B.s, 'callIncoming', (d) => d.kind === 'video');
  A.s.emit('callInvite', { to: B.id, kind: 'video' });
  await p10;
  const p11 = waitFor(A.s, 'callAccepted', (d) => d.from === B.id);
  B.s.emit('callAccept', { to: A.id });
  await p11;
  check('accept relayed to caller', true);
  const p12 = waitFor(B.s, 'callEnded', (d) => d.from === A.id);
  A.s.emit('callHangup', { to: B.id, durationSec: 0 });
  await p12;
  await sleep(300);
  const hist2 = await new Promise((res) => B.s.emit('dmHistory', { withUserId: A.id }, res));
  check('ended call logged in dm', hist2.messages.some((m) => m.callMeta && m.callMeta.status === 'ended'),
    JSON.stringify(hist2.messages.map((m) => m.callMeta).filter(Boolean)));

  console.log(`\n${pass} passed, ${fail} failed`);
  A.s.disconnect(); B.s.disconnect();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('TEST ERROR', e); process.exit(1); });
