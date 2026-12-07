# OurCall architecture

## Runtime topology

OurCall has two application processes in development. Vite serves the React application and proxies `/api` and `/socket.io` to the Node.js backend. Express and Socket.IO share an HTTP server bound to the IPv4 loopback interface. In production, a reverse proxy can serve the built frontend and forward those same paths over a single public HTTPS origin.

The React client handles user interaction, media capture, playback, and peer connections. The backend owns accounts, permission decisions, persistent conversations, and live room coordination. SMTP and Web Push provide external delivery. STUN and TURN take part in browser ICE connectivity.

See the [system diagram](../README.md#system-architecture) for the network boundaries.

## Accounts and sessions

1. Registration checks the server-generated invite code and validates the username, display name, and password. A supplied email can trigger a verification message.
2. Login verifies the scrypt password hash and issues an opaque session cookie. SQLite stores the hash of the session token with an expiry, while the browser carries the original token in its cookie.
3. HTTP middleware resolves the session for protected requests. Socket.IO authenticates at connection time and checks the session again as packets arrive. Logout revokes the session and disconnects its sockets.
4. Features apply resource-level checks. For example, conversation history and attachments require membership and the relevant friendship state. Saved rooms and spaces have their own ownership and membership rules.

## Calling and signaling

- The backend coordinates who can join a room and which participants are ready. When both participants in a two-person room are ready, it emits a call identifier, an initiator, and ICE server settings.
- The browsers create their WebRTC peer connections and gather ICE candidates. Socket.IO forwards SDP offers, answers, and ICE candidates within the authorized room. The group calling module has its own membership and signaling events.
- WebRTC carries audio, video, and shared screens over a direct path or through a TURN relay. Express and Socket.IO handle control traffic. The backend generates time-limited relay credentials when TURN is configured.
- The client contains readiness, connection diagnostics, and ICE recovery logic. Live room and call state lives in process memory, so a restart interrupts the active session even where related history persists.

## Persistence and messaging

| Storage | Data |
| --- | --- |
| `server/data/ourcall.sqlite` | Accounts, sessions, friendships, saved room information, conversations, messages, and call history |
| `server/data/spaces.sqlite` | Shared spaces, memberships, items, and private space photos |
| `server/uploads/private/` | Uploaded private media, referenced by application records, and cached compatibility audio |
| `server/uploads/temporary/` | Upload staging files |
| Process memory | Active call rooms, rate-limit counters, and transient events |

The main database enables foreign keys and write-ahead logging. Persistent messages are written through the API and distributed to connected participants via Socket.IO. Message identifiers allow duplicate submissions to return an existing record. Media downloads use dedicated, authorized routes. Feature databases and upload directories are created at runtime.

## PWA and delivery

The build generates app-version metadata and a public service worker. The worker caches a small set of public assets and can serve an offline navigation fallback. Account routes and signaling stay online-only. The backend keeps VAPID keys in private runtime storage and sends Web Push notifications through supported browser push services. SMTP is used for verification and password recovery links.

## Verification boundary

The integration suite runs isolated backend instances on loopback with synthetic users and ephemeral ports. It exercises HTTP, sessions, resource access, attachments, and Socket.IO offer, answer, and ICE forwarding. Separate Playwright checks established a two-person WebRTC session between isolated Chromium contexts on one machine. The test supplied synthetic audio and a canvas video stream. Both peers received increasing RTP audio bytes and decoded video frames over a host-to-host ICE path. Hanging up and rejoining produced a new connection. The checks also exercised the service worker's offline navigation fallback in Chromium. Physical devices, real TURN relay traffic, cross-network calls, and operating-system PWA installation remain outside the verified scope.
