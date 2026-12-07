# OurCall security model

## Authentication and authorization

- Account creation requires a server-generated registration code stored in the private data directory. Passwords are stored as salted scrypt hashes.
- Session tokens are random and stored as hashes in SQLite. The session cookie uses `HttpOnly` and `SameSite=Strict`, and uses `Secure` in production. Sessions expire and logout revokes the token and disconnects its sockets.
- Protected HTTP routes resolve the session before applying resource permissions. Socket.IO requires a valid session on connection and rechecks it for incoming packets. Room membership, call identifiers, friendship state, and conversation permissions constrain access to live events and private records.
- Browser write requests require `X-OurCall-Request: 1` and reject conflicting origins or cross-site fetch metadata. Socket.IO also checks origin and fetch metadata on its handshake. Session and resource checks still apply to clients that omit a browser origin header.

## Request and media controls

The API and Socket.IO apply rate and payload limits, including limits for authentication, signaling, and uploads. API responses use restrictive security headers. Upload handlers bound the number and size of files, inspect supported media types, and use server-generated storage names. Downloads pass through authorization and are served from private storage. The optional FFmpeg conversion uses a bounded subprocess and restricts permitted input protocols and formats.

TURN credentials have a limited lifetime and are derived server-side from the shared secret. Protect the relay and publish only the listeners intended for clients. WebRTC media travels on peer or relay paths. Private messages and attachments are stored on the application server and are accessible to its operators.

## Secrets and private data

| Item | Handling |
| --- | --- |
| SMTP credentials and TURN shared secret | Set only in the server environment or private `server/.env`. Keep them out of source control and browser builds. |
| Registration code and VAPID private key | Keep `server/data/` readable only by the service account and authorized operators. Treat backup copies as sensitive. |
| Databases, SQLite sidecar files, and uploads | Keep outside the public document root. Restrict backups and establish retention and restore procedures. |
| Frontend build | Review the published contents of `client/dist/`. Values supplied through Vite's `VITE_*` mechanism are visible to browser users. |
| Test fixtures | Integration tests create their own users, tokens, and data. Configuration, SQLite files, temporary outputs, and other local data are ignored by Git. |

`server/.env.example` is the configuration reference. It contains placeholders and local defaults.

## Deployment boundary

Use an HTTPS reverse proxy with the exact `PUBLIC_APP_URL`. Bind the application to loopback and configure the proxy to control forwarded headers and handle Socket.IO upgrades. Serve only the frontend build from the public web root. Lock down production environment files and writable directories, provide authenticated TURN and SMTP services, and keep dependency and runtime updates under review.

The repository includes a production-check script tied to a specific deployment layout. The portable checks are lint, build, backend syntax validation, and the isolated integration suite. Before any public deployment, validate proxy behavior, real media and relay paths, email and push delivery, and restore procedures in the target environment.
