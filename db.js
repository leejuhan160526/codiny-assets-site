const Database = require("better-sqlite3");
const path = require("path");

const db = new Database(path.join(__dirname, "assets.db"));

db.exec(`
  CREATE TABLE IF NOT EXISTS assets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    original_name TEXT NOT NULL,
    stored_filename TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    project_tag TEXT,
    url TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_assets_kind ON assets(kind);
  CREATE INDEX IF NOT EXISTS idx_assets_project ON assets(project_tag);
`);

module.exports = db;