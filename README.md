# NEPTALKS

NEPTALKS is a sleek dark-navy virtual chat room for text, voice, camera and screen sharing. Open an invite link such as `/r/dev` — anyone with the link can join instantly as a guest, or sign in with a demo Google/GitHub profile.

## Features

- Shared room by short slug link (`/r/dev`, `/r/team-sync`, ...)
- Google/GitHub instant demo sign-in state with provider badge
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

## Run locally

```bash
npm install
npm start
```

Open <http://localhost:3000/r/dev>.

Voice, camera and screen sharing require a secure context (`localhost` or HTTPS).

## Automated test

```bash
SERVER_URL=http://localhost:3000 npm test
```

## Deploy

Run `npm start` on a long-running Node host (Render, Railway, Fly.io, VPS, etc.) behind HTTPS. Rooms and messages are held in memory for the session, so restarting the server resets them.

> Google/GitHub buttons currently use a realistic instant demo sign-in because no OAuth client credentials are configured. To enable real OAuth, add a backend OAuth callback flow with Google/GitHub client ID/secret and replace `signIn()` in `public/app.js`.
