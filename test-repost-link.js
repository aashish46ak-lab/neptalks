// Integration test: link OG unfurl + repost to #posts.
// Run the server first: PORT=3000 node server.js, then: node test-repost-link.js
const { io } = require('socket.io-client');
const BASE = process.env.SERVER_URL || 'http://localhost:3000';
const slug = `test-repost-${Date.now().toString(36)}`;
let pass = 0; let fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  PASS ${name}`); }
  else { fail++; console.log(`  FAIL ${name} ${extra}`); }
}
function connect(name) {
  return new Promise((resolve, reject) => {
    const s = io(BASE, { transports: ['websocket'] });
    const timer = setTimeout(() => reject(new Error('connect timeout')), 8000);
    s.on('connect', () => s.emit('joinRoom', { slug, profile: { name, provider: 'Guest', avatarEmoji: '😀', avatarColor: '#0ea5e9', status: 'Online' } }));
    s.on('roomJoined', ({ playerId }) => { clearTimeout(timer); resolve({ s, id: playerId, name }); });
    s.on('connect_error', (e) => { clearTimeout(timer); reject(e); });
  });
}
function waitFor(socket, event, predicate = () => true, timeout = 12000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.off(event, handler); reject(new Error(`timeout waiting ${event}`)); }, timeout);
    const handler = (data) => { try { if (predicate(data)) { clearTimeout(timer); socket.off(event, handler); resolve(data); } } catch {} };
    socket.on(event, handler);
  });
}
(async () => {
  console.log(`Testing ${BASE}/r/${slug}`);
  const A = await connect('Alice');
  const B = await connect('Bob');

  // 1) link message gets an OG preview after server unfurl
  const p1 = waitFor(B.s, 'messageCreated', (m) => (m.text || '').includes('example.com'));
  A.s.emit('sendMessage', { channelId: 'general-chat', text: 'check this https://example.com/ please' });
  const linkMsg = await p1;
  check('link message delivered', !!linkMsg.id);
  const p2 = waitFor(B.s, 'messageUpdated', (d) => d.message.id === linkMsg.id && d.message.linkPreview, 12000);
  const upd = await p2.catch(() => null);
  check('og preview attached', !!(upd && upd.message.linkPreview && upd.message.linkPreview.url.includes('example.com')),
    upd ? JSON.stringify(upd.message.linkPreview) : 'no update received');

  // 2) repost copies the message into #posts with attribution
  const p3 = waitFor(A.s, 'messageCreated', (m) => m.channelId === 'posts' && m.repostedFrom);
  B.s.emit('repostMessage', { scope: 'channel', channelId: 'general-chat', messageId: linkMsg.id });
  const reposted = await p3;
  check('repost landed in #posts', reposted.channelId === 'posts' && reposted.text.includes('example.com'));
  check('repost attribution', !!reposted.repostedFrom && reposted.repostedFrom.authorName.includes('Alice') && reposted.repostedFrom.channelName === 'general-chat',
    JSON.stringify(reposted.repostedFrom));

  // 3) repost keeps working from the posts channel itself
  const p4 = waitFor(A.s, 'messageCreated', (m) => m.channelId === 'posts' && m.id !== reposted.id);
  A.s.emit('repostMessage', { scope: 'channel', channelId: 'posts', messageId: reposted.id });
  const reposted2 = await p4;
  check('repost of a repost keeps original attribution', reposted2.repostedFrom.authorName.includes('Alice'));

  console.log(`\n${pass} passed, ${fail} failed`);
  A.s.disconnect(); B.s.disconnect();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('TEST ERROR', e); process.exit(1); });
