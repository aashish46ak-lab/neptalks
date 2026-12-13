# NEPTALKS

NEPTALKS is a sleek dark-navy virtual chat room for text, voice, camera and screen sharing. Open an invite link such as `/r/dev` — anyone with the link can join instantly as a guest, or sign in with a real Google account.

## Features

- Shared room by short slug link (`/r/dev`, `/r/team-sync`, ...)
- Real Google OAuth sign-in (authorization-code flow with signed session cookie + provider badge/avatar from Google); GitHub remains a demo profile button
- Editable profile: display name, emoji/image avatar, avatar color, custom status, mic and speaker devices
- Dynamically add text channels inside the active room
- Dynamically add voice channels inside the active room
- Real-time text chat per channel with timestamps, avatars, clickable links, emoji reactions, typing indicators, and file/image attachments
- Room Files drawer listing shared attachments
- WebRTC voice mesh per voice channel with speaking indicators
- Camera on/off video tiles
- Screen sharing with `getDisplayMedia`
- Noise-filter toggle (re-acquires the mic with noise suppression on/off), mute, raise hand
- Live online / in-voice metric cards
- **Direct messages + 1:1 calls**: click any online member to open a DM; 📞/📹 buttons place a private voice/video call with incoming-call popup + iPhone-style marimba ringtone, tooth-tooth ringback tone while calling out, Instagram-style call screens (full-screen incoming call with pulsing avatar + Accept/Decline, frosted-pill controls with mute/video/switch-camera/minimize/end), minimize to a draggable in-app PiP window, screen wake-lock during calls, and missed/ended calls logged in the thread with a **Call back** button
- **Calls even when the app is closed**: optional Web Push alerts (🔔 in the DM header, VAPID keys auto-generated to `.vapid.json` or set `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY`/`VAPID_SUBJECT`) — the service worker wakes the device with an Accept/Decline notification; accepting opens the app straight into the ringing call. Push needs an HTTPS origin (localhost works)
- **Message actions**: ⋮ menu with Reply / Forward / **Repost** / Delete — or **Unsend** for your own messages; swipe any message right to reply, with the quoted original shown in the bubble
- **Posts & link previews**: reposting publishes a message as a card in the room's **#posts** channel (with 🔁 attribution to the original author/channel, preserved across re-reposts); links shared anywhere unfurl server-side into **Open Graph cards** (image, title, description, domain) attached to the message
- **Voice messages**: mic button records a voice note with a live pitch-varying waveform; bubbles show play/pause + animated waveform progress

## Run locally

```bash
npm install
npm start
```

Open <http://localhost:3000/r/dev>.

Voice, camera and screen sharing require a secure context (`localhost` or HTTPS).

## Real Google login setup

1. In Google Cloud Console, create/select a project and configure the OAuth consent screen.
2. Create an **OAuth client ID (Web application)**.
3. Add these Authorized JavaScript origins:
   - `http://localhost:3002`
   - your public HTTPS origin, for example `https://your-domain.example`
4. Add this Authorized redirect URI for each origin:
   - `http://localhost:3002/auth/google/callback`
   - `https://your-domain.example/auth/google/callback`
5. Copy `.env.example` to `.env` and set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and a long random `SESSION_SECRET`.
6. Restart the server. The Google button then redirects to Google, the callback exchanges the code server-side, and NEPTALKS stores only a signed HttpOnly session cookie (name/email/avatar from Google userinfo).

> The redirect URI must exactly match the public origin users open. Temporary tunnel hostnames change when the tunnel restarts, so use a stable domain for production Google login.

## Automated test

```bash
SERVER_URL=http://localhost:3000 npm test
npm run test:google
npm run test:call-chat   # reply/forward/delete/voice/DM/call-signaling integration test
npm run test:repost-link # OG link unfurl + repost-to-#posts integration test
```

## Deploy

Run `npm start` on a long-running Node host (Render, Railway, Fly.io, VPS, etc.) behind HTTPS. Rooms and messages are held in memory for the session, so restarting the server resets them.

> If `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` are not set in `.env`, `/auth/google/status` reports `configured: false` and the Google button shows a setup-pending toast instead of pretending to sign in.
