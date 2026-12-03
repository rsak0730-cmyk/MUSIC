# Vercel provider gateway

The existing Vercel project is reused; no second project or replacement backend is required.

## What this adds

- `GET /api/provider/config` reports whether each supported provider credential is configured. It never returns credential values.
- `GET /api/provider/youtube/search?q=...` performs YouTube Data API search server-side. The API key is read only from `process.env.YOUTUBE_API_KEY`.
- The app tries the Vercel YouTube gateway first, then falls back to the existing standalone API when the gateway is absent, unconfigured, or unreachable.
- The gateway is read-only and public. It does not expose keys, user sessions, accounts, playlists, or listening-room state.

## Add keys in Vercel

Open the Vercel project **music** → Settings → Environment Variables. Add values only in the Vercel dashboard, not in GitHub, source files, chat, or a `VITE_*` variable.

| Variable | Provider | Status |
| --- | --- | --- |
| `YOUTUBE_API_KEY` | YouTube Data API v3 | Implemented |
| `AUDIUS_API_KEY` | Audius | Reserved; adapter not implemented yet |
| `JAMENDO_CLIENT_ID` | Jamendo | Reserved; adapter not implemented yet |

Set each variable for Preview and Production as needed, choose Sensitive if Vercel offers it, save, then redeploy. Environment changes apply to new deployments, not already-running ones.

## YouTube quota protection

- Successful search responses are cached at Vercel's edge for 15 minutes.
- A stale response may be served for up to an additional hour while Vercel refreshes it in the background.
- Error responses are not cached.
- Searches for the same query and cursor can reuse the edge-cached response, avoiding repeat YouTube API calls during the cache window.
- This reduces repeat quota consumption; it does not increase YouTube's daily quota. Avoid artificial multi-project quota sharding.

## Create the other free-provider credentials

### Audius

1. Open [Audius API Plans](https://api.audius.co/plans).
2. Sign in or create an Audius account.
3. Choose **Create API Key** and create a developer app if prompted.
4. Copy the API Key. Audius currently documents a free plan with 10 requests/second and 500,000 requests/month.
5. In Vercel → Settings → Environment Variables, add `AUDIUS_API_KEY`, paste the key, and select Preview and Production.
6. Save and redeploy after the Audius adapter has been implemented.

Audius read-only endpoints can work without credentials, while an API key provides higher rate limits. The API Secret/Bearer Token is not needed for read-only search; never put a Bearer Token in the app or public source. See [Audius API docs](https://docs.audius.co/api/) and [SDK setup](https://docs.audius.co/sdk/).

### Jamendo

1. Open the [Jamendo Developer Portal](https://devportal.jamendo.com/).
2. Create a developer account and sign in.
3. Create an application in the portal.
4. Open that application's credentials and copy its `client_id`.
5. Keep the application on the **Read only** plan for catalog search.
6. In Vercel → Settings → Environment Variables, add `JAMENDO_CLIENT_ID`, paste the client ID, and select Preview and Production.
7. Save and redeploy after the Jamendo adapter has been implemented.

Jamendo currently advertises up to 35,000 API requests/month for non-commercial apps. Its API terms restrict commercial use without a separate agreement and prohibit designing the app around offline access or excessive content caching. Check the current [authentication guide](https://developer.jamendo.com/v3.0/authentication), [API documentation](https://developer.jamendo.com/v3.0/docs), and [terms](https://devportal.jamendo.com/api_terms_of_use) before publishing.

**Important:** Adding Audius or Jamendo credentials alone does not activate either provider. Their search, playback, attribution, and licensing behavior still need to be implemented and tested in the app.

## Android builds

The web app on the Vercel domain calls its own gateway automatically. A separately hosted Android APK can be built with the non-secret build variable `VITE_PROVIDER_GATEWAY_URL=https://music-six-wheat.vercel.app`. This is a public endpoint URL, not a credential. Keep the existing `VITE_API_BASE` pointed at the current full backend so accounts, library, playlists, and listening rooms continue working.

## Limits and safety

- A YouTube API key enables discovery only; playback remains through YouTube's official embeddable player and follows YouTube's ads, background-play, and usage restrictions.
- Vercel edge caching reduces repeat API calls but cannot guarantee that every query is cached or eliminate quota usage.
- This Vercel project is the provider gateway, not the full app backend. The existing database, accounts, and realtime rooms remain on the current backend.
