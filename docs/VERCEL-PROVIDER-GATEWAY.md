# Vercel provider gateway

The existing Vercel project is reused; no second project or replacement backend is required.

## What this adds

- `GET /api/provider/config` reports whether each supported provider credential is configured. It never returns credential values.
- `GET /api/provider/youtube/search?q=...` performs YouTube Data API search server-side. The API key is read only from `process.env.YOUTUBE_API_KEY`.
- The app tries the Vercel YouTube gateway first, then falls back to the existing standalone API when the gateway is absent, unconfigured, or unreachable.
- The gateway is read-only and public. It does not expose keys, user sessions, accounts, playlists, or listening-room state.

## Add keys in Vercel

Open the Vercel project **music** → Settings → Environment Variables. Add the values only in the Vercel dashboard, not in GitHub, source files, chat, or a `VITE_*` variable.

| Variable | Provider | Needed now |
| --- | --- | --- |
| `YOUTUBE_API_KEY` | YouTube Data API v3 | Yes, for YouTube search |
| `AUDIUS_API_KEY` | Audius | Reserved; Audius adapter is not implemented yet |
| `JAMENDO_CLIENT_ID` | Jamendo | Reserved; Jamendo adapter is not implemented yet |

Set the variable for Preview and Production as needed, choose the Sensitive option if Vercel offers it, save, then redeploy. Vercel environment changes apply to new deployments, not already-running ones.

## Android builds

The web app on the Vercel domain calls its own gateway automatically. A separately hosted Android APK can be built with the non-secret build variable `VITE_PROVIDER_GATEWAY_URL=https://music-six-wheat.vercel.app`. This is a public endpoint URL, not a credential. Keep the existing `VITE_API_BASE` pointed at the current full backend so accounts, library, playlists, and listening rooms continue working.

## Limits and safety

- A YouTube API key enables discovery only; playback remains through YouTube's official embeddable player and follows YouTube's ads, background-play, and usage restrictions.
- YouTube search consumes quota. Responses are edge-cached briefly; do not expose the API key in client code.
- This Vercel project is the provider gateway, not the full app backend. The existing database, accounts, and realtime rooms remain on the current backend.
- Audius and Jamendo credentials are not yet used by the app; adding their env vars alone does not add provider functionality.
