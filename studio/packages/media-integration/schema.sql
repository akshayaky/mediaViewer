-- ============================================================
-- Procedural Font Studio — Media Library SQLite Schema
-- Independent integration schema for React + TS + Tauri 2
-- ============================================================

CREATE TABLE IF NOT EXISTS font_projects (
  id TEXT PRIMARY KEY,
  family_name TEXT NOT NULL,
  style_name TEXT NOT NULL DEFAULT 'Regular',
  schema_version TEXT NOT NULL DEFAULT '1.0.0',
  project_file_path TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS generated_fonts (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES font_projects(id) ON DELETE CASCADE,
  format TEXT NOT NULL CHECK (format IN ('ttf', 'otf', 'woff', 'woff2', 'svg')),
  file_path TEXT NOT NULL,
  file_hash TEXT,
  glyph_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS font_variants (
  id TEXT PRIMARY KEY,
  font_id TEXT NOT NULL REFERENCES generated_fonts(id) ON DELETE CASCADE,
  variant_name TEXT NOT NULL,
  feature_tag TEXT, -- e.g., 'ss01', 'salt', 'calt'
  weight INTEGER DEFAULT 400
);

CREATE TABLE IF NOT EXISTS media_font_associations (
  id TEXT PRIMARY KEY,
  media_type TEXT NOT NULL CHECK (media_type IN ('movie', 'tv_series', 'game', 'franchise', 'collection')),
  media_id TEXT NOT NULL,
  font_id TEXT REFERENCES generated_fonts(id) ON DELETE SET NULL,
  render_mode TEXT NOT NULL DEFAULT 'font' CHECK (render_mode IN ('logo', 'font')),
  logo_asset_path TEXT,
  scope TEXT NOT NULL DEFAULT 'title_only' CHECK (scope IN ('title_only', 'hero_and_title')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(media_type, media_id)
);

CREATE TABLE IF NOT EXISTS font_fallback_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  default_fallback_stack TEXT NOT NULL DEFAULT 'system-ui, -apple-system, sans-serif',
  cache_max_mb INTEGER NOT NULL DEFAULT 64
);
