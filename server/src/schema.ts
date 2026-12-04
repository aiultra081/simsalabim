// Drizzle schema for Aplikasi Litmas.
//
// Three tables:
// - formats: guru's own Litmas format database. Each format stores its
//   structure (bab/sections, each with ordered points) as JSON. The app
//   ships with NO formats; guru creates them in the format builder.
// - drafts: one Litmas being written. Field values live in a JSON map
//   keyed by point key, following the structure of its format.
// - settings: small key/value store for app preferences guru sets in the
//   app itself (currently the background: mode, color, image blob key).

import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const formats = sqliteTable("formats", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  // JSON: [{ key, title, note, points: [{ key, label, kind, hint }] }]
  structure: text("structure").notNull().default("[]"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  // JSON for structured values (e.g. the background preference).
  value: text("value").notNull().default(""),
});

export const drafts = sqliteTable("drafts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  formatId: integer("format_id")
    .notNull()
    .references(() => formats.id),
  clientName: text("client_name").notNull().default(""),
  status: text("status", { enum: ["isian", "siap", "selesai"] })
    .notNull()
    .default("isian"),
  driveUrl: text("drive_url"),
  // The Drive folder the paraphrased result file lives in, recorded
  // together with driveUrl when processing finishes, so the finished
  // draft can offer a "Buka Folder Drive" button next to the file link.
  driveFolderUrl: text("drive_folder_url"),
  // When guru pressed "Kirim" (isian -> siap). Null while still being typed.
  submittedAt: integer("submitted_at", { mode: "timestamp_ms" }),
  // When guru pressed "Proses sekarang" on a submitted draft: the moment
  // immediate processing was last requested. Cleared by a fresh Kirim and
  // when processing finishes (status -> selesai) or is withdrawn.
  processRequestedAt: integer("process_requested_at", { mode: "timestamp_ms" }),
  // JSON: { [pointKey]: string }
  values: text("values").notNull().default("{}"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
