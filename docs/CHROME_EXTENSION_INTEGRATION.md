# Chrome Extension Integration Architecture

This document records the verified integration points between the **Veyview** Tauri desktop application and the **Veyview Chrome Extension (Manifest V3)** prior to implementation.

---

## 1. Existing Veyview Systems Reused

### 1.1 Database Persistence (`src/services/DatabaseService.ts`)
- **Driver**: `@tauri-apps/plugin-sql` targeting `sqlite:test.db` inside the Tauri WebView.
- **Canonical Media (`media` table)**: Stores each movie (`Film`), TV series (`TV Series`), or game (`VideoGame`) once with genres, cast, seasons JSON, artwork URLs, and company metadata.
- **History & Wishlist Model (`media_history` table)**:
  - The legacy `wishlist` table is dropped during migration (`DROP TABLE IF EXISTS wishlist`), and `WishlistProvider` in `src/providers/interfaces.ts` is an unintegrated contract.
  - Active Veyview code models planned/wishlist entries in `media_history` using `status = 'Planned'` (e.g., `MediaSearchService.addMetadataResultToLibrary` inserts `status: 'Planned'`, and `MediaGridView` filters by `status:planned`).
  - **Extension integration**:
    - **Add to Library** inserts canonical `media` + `external_ids` + `media_history` with `status: 'Planned'` and `source: 'Extension'`.
    - **Add to Wishlist** inserts canonical `media` + `external_ids` + `media_history` with `status: 'Planned'`, `context: 'Wishlist'`, and `source: 'Extension'`.
    - Both reuse `dbService.saveMedia()`, `dbService.saveHistory()`, and `dbService.saveExternalId()`, preserving delta-sync columns (`device_id`, `updated_at`, `deleted_at`) and UI refresh events (`window.dispatchEvent(new CustomEvent('library-scanned'))`).

### 1.2 External IDs & Duplicate Detection (`external_ids` table)
- Unique active index: `idx_external_ids_provider_ext ON external_ids(provider, external_id) WHERE deleted_at IS NULL`.
- Existing conventions:
  - TMDB: `provider = 'TMDB'`, `external_id = 'movie:<id>'` or `'tv:<id>'`.
  - IGDB: `provider = 'IGDB'`, `external_id = 'igdb:<id>'`.
  - RAWG: `provider = 'RAWG'`, `external_id = 'rawg:<id>'`.
- Additional provider IDs stored when resolved:
  - IMDb: `provider = 'IMDb'`, `external_id = 'tt...'` (resolved via TMDB `/external_ids` or supplied by IMDb detection).
  - Steam: `provider = 'Steam'`, `external_id = '<appid>'` (when resolved from Steam store pages).
- Secondary duplicate check reuses `dbService.findSuspectedDuplicates(title, release_year)` filtered by `type` (normalized title + release year + media type).

### 1.3 Metadata Providers (`src/providers/TMDBProvider.ts`, `src/providers/IGDBProvider.ts`)
- API credentials (`tmdb_api_key`, `twitch_client_id`, `twitch_client_secret`, `rawg_api_key`) remain exclusively in SQLite `settings` and are never sent to or requested by the Chrome extension.
- Reuses `searchMediaMetadata()` and `getMediaDetails()` directly.
- Minimal additive lookup helpers:
  - `TMDBProvider.findByImdbId(imdbId)` via TMDB `/find/{imdb_id}?external_source=imdb_id`.
  - `TMDBProvider.getSearchResultById(mediaType, tmdbId)` for direct TMDB URLs.
  - `IGDBProvider.findByExternalOrSlug({ igdbId, igdbSlug, steamAppId })` for direct IGDB/Steam URLs, falling back to title search.

---

## 2. Local Desktop Communication Bridge

### 2.1 Rust HTTP Server (`src-tauri/src/extension_server.rs`)
Follows the same non-blocking `TcpListener` + `app.emit` + `mpsc` response-bridge pattern proven in `src-tauri/src/sync_server.rs`, avoiding direct SQLite contention with `tauri-plugin-sql` and reusing all TypeScript metadata providers.

- **Binding**: Strictly bound to `127.0.0.1` (default port `47891`, fallback to ephemeral port if occupied).
- **Security**:
  - Loopback peer IP verification.
  - `Origin` header validation: rejects non-extension origins (requires `chrome-extension://` when `Origin` is present) and handles `OPTIONS` CORS preflight.
  - App-generated 256-bit hex token stored in `settings.extension_api_token`, verified in Rust via constant-time comparison on `Authorization: Bearer <token>` or `X-Veyview-Token: <token>`.
  - Strict route/method allowlist; max 1 MB request body; no filesystem or raw SQL exposure.
- **Window Activation**: `extension_focus_main_window` Tauri command unminimizes, shows, and focuses the main window when opening an entry from the extension.

### 2.2 Local HTTP API Contract
- `GET /api/status` — Returns `{ running: true, authenticated: true, version, port, providers }` when authenticated, or `401` with `{ running: true, authenticated: false }` when token is missing/invalid.
- `GET /api/media/search?q=...&type=...` — Searches TMDB/IGDB and annotates duplicate/library status.
- `POST /api/media/resolve` — Resolves extracted webpage metadata (IMDb ID, TMDB ID, IGDB slug/ID, Steam AppID, or title/year/type) into candidate matches with duplicate annotations.
- `POST /api/media/check` — Checks primary external IDs and secondary normalized `(title, release_year, type)` duplicates.
- `POST /api/media/add` — Resolves metadata, checks duplicates, inserts canonical `Media` + `ExternalID`s + `MediaHistory (Planned)`, and refreshes UI.
- `POST /api/media/wishlist` — Resolves metadata, checks duplicates, inserts canonical `Media` + `ExternalID`s + `MediaHistory (Planned, context: 'Wishlist')`, and refreshes UI.
- `GET /api/media/item?id=...` — Fetches existing library entry summary and `MediaState`.
- `POST /api/media/open` — Focuses Veyview desktop window and opens the matching `MediaDetailView`.

---

## 3. Veyview Desktop UI Integration
- **`src/App.tsx`**: Starts `extensionBridgeService` on mount and wires `onOpenMedia` callback to `handleSelectMedia`.
- **`src/views/SettingsView.tsx`**: Adds a **Browser Extension** section in the Integrations tab displaying the local endpoint (`http://127.0.0.1:<port>`), masked auth token, copy button, and regenerate token action.

---

## 4. Chrome Extension (`chrome-extension/`)
- **Manifest V3** standalone directory with TypeScript, Vite/Rolldown build, popup UI, background service worker, and site-specific + structured metadata content scripts.
- **Supported sites**: IMDb, TMDB, Steam, IGDB, Wikipedia, Google Search, plus manual search fallback on any page.
