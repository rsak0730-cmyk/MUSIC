# Security notes

## Action required: rotate the previously committed API key

The original `index.html` contained a hard-coded YouTube Data API key
(`AIzaSyDzv…`, commit `f2cfb19`). It is in public git history and **must be
treated as compromised**:

1. Go to Google Cloud Console → APIs & Services → Credentials.
2. Delete that API key and create a new one.
3. Restrict the new key to the **YouTube Data API v3**, and to your production
   HTTP referrer(s) (e.g. `https://music-six-wheat.vercel.app/*`).
4. Set it on the server as `YOUTUBE_API_KEY` — never in client code.

The client no longer ships a key: `GET /api/config` returns it at runtime, and a
per-device override exists in Settings. A static audit test
(`tests/unit/build.test.ts`) fails the build if an `AIza…` key ever appears in
`src/` or in the built bundle.

## What the server enforces

| Control | Detail |
| --- | --- |
| Host authority | Playback mutation requires the room's host token; tokens rotate on migration |
| Payload validation | Every message is parsed and structurally validated; unknown types are rejected |
| Frame size | `ws` `maxPayload` 16 KB; larger frames close the socket, the process survives |
| Rate limit | Token bucket per socket (40 burst, 20 msg/s) |
| Heartbeat | `ws` ping every 25 s; dead sockets are reaped and their rooms cleaned |
| Room limits | 32 peers, 100 queued items, 60 chat messages, 6 h idle TTL |
| Origins | Upgrade is refused when the `Origin` host does not match the request host |
| Static serving | Path traversal blocked; immutable caching only for `/assets/*` |
| Headers | CSP (YouTube-only frames/scripts), `nosniff`, `frame-ancestors 'self'`, restrictive Permissions-Policy |

### Deliberately not done

- **No accounts.** Identity is a per-device random id; anyone with the code joins.
  Anything more needs a database and an auth provider — out of scope here.
- **No persistence.** Rooms are in memory; a restart clears them. Documented
  rather than quietly implied.
- **No HTTPS termination.** Deploy behind a TLS proxy (Vercel/Render/Fly) — WebSocket
  upgrades over `wss://` are required for production, and microphone-free by design.

## Reporting

Open an issue with reproduction steps; do not include working API keys.
