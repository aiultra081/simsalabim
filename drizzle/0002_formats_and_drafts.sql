DROP TABLE entries;
--> statement-breakpoint
CREATE TABLE formats (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  structure TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE drafts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  format_id INTEGER NOT NULL REFERENCES formats(id),
  client_name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'isian',
  drive_url TEXT,
  "values" TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
