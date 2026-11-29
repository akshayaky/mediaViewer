# Veyview Chrome Extension (Manifest V3)

Browser companion for **Veyview** that detects movies, TV shows, and games on supported websites or via manual search and adds them directly to your local Veyview library or wishlist.

## Supported Websites

- **Movies & TV Shows**: IMDb, TMDB, Wikipedia, Google Search
- **Games**: Steam, IGDB, Wikipedia, Google Search
- **Fallback**: Manual search across TMDB and IGDB/RAWG on any tab

## Build

From the repository root:

```bash
node chrome-extension/scripts/build.mjs
```

The unpacked Chrome extension bundle is output to `chrome-extension/dist/`.

## Load in Chrome (Windows)

1. Open `chrome://extensions` in Chrome.
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select `chrome-extension/dist`.
4. Open **Veyview Desktop** → **Settings → Integrations → Chrome Extension Bridge** and copy your **Extension Authentication Token**.
5. Click the **Veyview** extension icon in Chrome, paste the token, and click **Connect**.
