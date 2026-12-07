# OurCall

[![CI](https://github.com/kostasmariostheodoridis/ourcall/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/kostasmariostheodoridis/ourcall/actions/workflows/ci.yml)

![React 19](https://img.shields.io/badge/React-19-087ea4?style=flat-square)
![Node.js 22 and 24](https://img.shields.io/badge/Node.js-22%20%7C%2024-339933?style=flat-square)
![WebRTC](https://img.shields.io/badge/WebRTC-media-3c4043?style=flat-square)
![Socket.IO 4](https://img.shields.io/badge/Socket.IO-4-252525?style=flat-square)
![SQLite](https://img.shields.io/badge/SQLite-storage-0f80cc?style=flat-square)

OurCall is a browser-based real-time communication platform for voice and video calls, screen sharing, and private conversations. Friends can save call rooms, organize shared spaces, and stay in touch through messages and media attachments.

## Project overview

OurCall combines a React progressive web app with a Node.js service. Express handles accounts, persistent records, and uploads. Socket.IO coordinates live events and call setup. WebRTC carries media between browsers, with TURN available when a relay is needed. SQLite stores application records on the server.

## Key features

- One-to-one and group WebRTC calling, with camera, microphone, and screen-sharing controls.
- Invite-code registration, username or verified-email sign-in, and session-based authentication.
- Friend requests, saved call rooms, and shared spaces with invitations, member controls, and shared memories and meetups.
- Private messages, replies, and media attachments, with live updates over Socket.IO.
- A PWA manifest, service worker, offline fallback, and support for Web Push subscriptions.

## Screenshots

Desktop captures use a 1440 × 900 viewport and fictional demo accounts.

![Private conversation with a fictional friend in OurCall](docs/screenshots/messaging.png)

*Private messaging with a saved conversation and messages delivered live.*

![Two-person OurCall video call carrying a synthetic test pattern](docs/screenshots/video-call.png)

*An active WebRTC call with synthetic media. The room code is masked in the capture.*

More views: [sign-in](docs/screenshots/login.png), [calls dashboard](docs/screenshots/dashboard.png), [friends](docs/screenshots/friends.png), [saved rooms](docs/screenshots/rooms.png), [shared space](docs/screenshots/spaces.png), and [mobile messaging](docs/screenshots/mobile-view.png).

## Technology stack

| Layer | Technologies |
| --- | --- |
| Frontend | React 19, Vite 8, JavaScript and JSX, CSS, Service Worker API |
| Backend | Node.js, Express 5, Socket.IO 4, Multer and file-type |
| Calling | WebRTC, SDP offer and answer, ICE, STUN, and optional TURN in development |
| Storage | SQLite via `node:sqlite`, plus server-side files for private media |
| Integrations | Nodemailer over SMTP, Web Push with VAPID, optional FFmpeg for audio conversion |
| Quality checks | ESLint, Vite production build, Node.js test runner, GitHub Actions workflow |

## System architecture

```mermaid
flowchart LR
    subgraph browsers["Browser clients"]
        caller["React PWA · Browser A"]
        peer["React PWA · Browser B"]
    end
    subgraph backend["Node.js backend"]
        api["Express HTTP API"]
        signaling["Socket.IO"]
    end
    subgraph storage["Private server storage"]
        sqlite[("SQLite databases")]
        uploads[("Media files")]
    end
    subgraph external["External services"]
        stun["STUN server"]
        turn["TURN relay"]
        smtp["SMTP provider"]
        push["Web Push services"]
    end
    caller -->|"HTTP API"| api
    peer -->|"HTTP API"| api
    caller <-->|"Live events and SDP / ICE signaling"| signaling
    peer <-->|"Live events and SDP / ICE signaling"| signaling
    caller <-->|"WebRTC media on a direct path"| peer
    caller -.->|"ICE discovery"| stun
    peer -.->|"ICE discovery"| stun
    caller <-.->|"Relayed WebRTC media when needed"| turn
    peer <-.->|"Relayed WebRTC media when needed"| turn
    api -->|"Accounts, sessions, messages, spaces"| sqlite
    signaling -->|"Authorization and call history"| sqlite
    api -->|"Authorized upload and download"| uploads
    api -.->|"Verification and recovery email"| smtp
    api -.->|"Notification delivery"| push
    signaling -.->|"Call invitations"| push
```

The Vite development server proxies `/api` and `/socket.io` to the loopback backend. The backend supplies ICE settings and forwards signaling. Browsers participate in ICE and exchange media directly or through TURN. See [Architecture](docs/ARCHITECTURE.md) for request flows and persistence details.

## Project directory structure

```text
OurCall/
├── .github/workflows/ci.yml     # Node.js matrix checks
├── client/
│   ├── public/                 # PWA manifest, icons, and offline assets
│   ├── scripts/                # PWA build metadata generation
│   ├── src/                    # React views, signaling, and media helpers
│   └── vite.config.js         # Development server and proxy
├── server/
│   ├── .env.example           # Server configuration template
│   ├── index.js               # HTTP API and Socket.IO entry point
│   ├── auth.js                # Password hashes, sessions, and request guards
│   ├── database.js            # SQLite schema and data access
│   └── test/                  # Isolated backend integration tests
└── docs/
    ├── ARCHITECTURE.md
    └── SECURITY.md
```

The server creates private runtime state under `server/data/` and `server/uploads/`. The frontend build writes `client/dist/`.

## Prerequisites

- Node.js **22.13 or later in the 22.x line**, or Node.js **24.x**. The backend uses built-in `node:sqlite`. The repository includes an `.nvmrc` for Node.js 24.20.0.
- npm **10.x or 11.x**. The package manifests record npm 11.19.0.
- A browser with WebRTC support. Camera, microphone, and screen sharing depend on browser and operating-system permissions.
- Optional FFmpeg for compatibility conversion of supported audio attachments.

## Installation and configuration

From the repository root, confirm the toolchain and install both sets of locked dependencies.

```sh
node --version
npm --version
npm --prefix client ci
npm --prefix server ci
```

Create a local server configuration if one does not already exist. The example uses loopback addresses and leaves credentials empty.

```sh
if [ ! -e server/.env ]; then
  (umask 077 && cp server/.env.example server/.env)
fi
```

| Variable | Purpose |
| --- | --- |
| `NODE_ENV` | Use `development` locally. Production mode enables strict environment validation and secure session cookies. |
| `PUBLIC_APP_URL` | Exact browser origin. The local default is `http://127.0.0.1:5173`. Use the public HTTPS origin for production. |
| `PORT` | Backend loopback port. The Vite proxy expects `3000` by default. |
| `TURN_HOST`, `TURN_SECRET` | Set together to enable relay credentials. Leave both empty for STUN-only development. Production requires both and expects a 64-character hexadecimal shared secret matching the TURN service. |
| `TURN_TLS_URL` | Optional extra TURN TLS endpoint in the form `turns:host:port?transport=tcp`. Requires a matching TLS listener. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` | SMTP transport and sender settings. Configure these for verification and password recovery email. Production mode requires all six settings. |
| `FFMPEG_PATH` | Optional FFmpeg executable path. The server searches `PATH` when the setting is empty. |

The backend reads `server/.env`. Keep server credentials out of client configuration because Vite exposes `VITE_*` values to the browser.

## Local development

Run the backend and frontend in separate terminals, from the repository root.

```sh
npm --prefix server start
```

```sh
npm --prefix client run dev
```

Open [http://127.0.0.1:5173](http://127.0.0.1:5173). The backend listens on `127.0.0.1:3000`. Use the exact frontend address above so the browser origin matches the server configuration.

On first startup, the backend generates a registration code in `server/data/registration-code.txt`. Read it locally and enter it in the **Create account** form. Use a disposable address such as `local-user@example.invalid` for a local account with SMTP disabled, then sign in with the username. Verification and password recovery require a working SMTP setup.

## Automated tests and checks

From the repository root:

```sh
npm --prefix client run lint
npm --prefix client run build
npm --prefix server run check
npm --prefix server test
```

The backend suite starts loopback servers with temporary databases, generated credentials, and ephemeral ports. It covers session and authorization boundaries, saved rooms, private messages and attachments, Socket.IO signaling without TURN, TURN credential generation, configuration validation, and the missing-FFmpeg error path. Its SDP and ICE payloads are synthetic. The CI workflow runs these checks on Ubuntu with Node.js 22 and 24 for pushes and pull requests targeting `main`.

### Browser verification

Playwright drove two isolated Chromium browser contexts through local sign-in, a private conversation, and a saved-room call. Browser checks also covered account registration, sending and accepting a friend request, creating a saved room, and opening shared space content. In the call, browser RTP statistics showed increasing received audio bytes and decoded video frames on both peers. A hang-up and rejoin established a new media connection. The test used Chromium's fake microphone and a synthetic canvas video track on one machine. Both peers selected host ICE candidates. Additional browser checks confirmed that a synthetic screen-share stream reached the remote peer and that two users exchanged synthetic audio in a group call.

The mobile messaging view was checked at 390 × 844. Chromium's service worker served the offline fallback during a simulated network outage, and the workspace loaded again after connectivity was restored.

## Security considerations

Registration requires an invite code. Passwords are hashed with scrypt, sessions use HTTP-only cookies, and protected routes and socket events enforce authentication and relevant permissions. Browser write requests use an origin check and a custom request header. Keep environment files, registration codes, databases, uploads, and VAPID private keys outside the public web root and source control. See [Security](docs/SECURITY.md) for controls and deployment boundaries.

## Production deployment requirements

- Build the frontend with `npm --prefix client run build`. Serve `client/dist/` over HTTPS and forward `/api` and `/socket.io` to the loopback backend on the same origin. Enable WebSocket upgrades and control forwarded headers at the reverse proxy.
- Run the backend with `NODE_ENV=production`, an exact HTTPS `PUBLIC_APP_URL`, working SMTP credentials, and a TURN service configured with the matching shared secret. Configure TURN DNS, listeners, firewall rules, and certificates for any TURN TLS endpoint.
- Persist and restrict access to `server/data/` and `server/uploads/`. Include SQLite, private media, and VAPID keys in the backup and restore plan.
- Provide FFmpeg if compatibility audio downloads are needed. Validate real calls, relay connectivity, email delivery, and push subscriptions on the intended browsers and networks before exposing the service.

## Known limitations

- The browser call used synthetic devices and a local direct path. Physical cameras and microphones, cross-device calls, TURN relay connectivity, and network handoffs remain unverified.
- Active calls and some live room state are process-local. A restart interrupts them, so horizontal scaling would require shared coordination.
- The service worker caches public fallback assets. Accounts, messages, and calls require network access. Installation to the operating system and push delivery remain unverified.
- Email verification, password recovery, and push delivery depend on external services. Successful real-media conversion requires FFmpeg.

## Future improvements

- Extend the local two-browser media checks to forced TURN relay, physical devices, and network changes.
- Add browser coverage for PWA installation, offline navigation, and push subscriptions.
- Exercise email delivery with a local SMTP test service and add upload and audio conversion fixtures.
- Document and test a repeatable backup and restore procedure for SQLite and private media.

## Author

**Konstantinos Theodoridis**
