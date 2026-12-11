// Drizzle schema for Ela's personal (read-only) school panel.
//
// The panel stores one cached snapshot of Ela's eduVulcan data (messages,
// timetable, attendance, grades, homework and tests). The background
// monitoring writes it through the `saveSnapshot` action; the client only
// reads. There is deliberately no outbox: this panel cannot reply to
// messages or submit absence excuses. No login, password or student key is
// stored here — the key lives only in server code.

import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// Single-row table (id = 1) holding when the current snapshot was saved.
export const snapshotMeta = sqliteTable("snapshot_meta", {
  id: integer("id").primaryKey(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

// Queue of on-demand refresh requests — the same table as in Zośka's
// panels. The panel's "Odśwież" button queues a request here and
// immediately spawns an agent task that fetches Ela's data from
// eduVulcan and saves it through `saveSnapshot` (which marks pending
// requests "wykonane"). status: "oczekuje" (= w kolejce, task spawned
// but not started) | "w_trakcie" (agent reported start via markStarted /
// reportRefreshStage) | "wykonane" | "czesciowe" (partial save after the
// ~90 s limit — only some sections were replaced) | "blad". Stage
// timings are stored per request: queueMs (createdAt→startedAt), fetchMs
// (startedAt→fetchCompletedAt), saveMs (saveStartedAt→completedAt) and
// totalMs (createdAt→completedAt). This is a read-side fetch queue only:
// it never sends anything to eduVulcan.
export const refreshRequests = sqliteTable("refresh_requests", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  startedAt: integer("started_at", { mode: "timestamp_ms" }),
  fetchCompletedAt: integer("fetch_completed_at", { mode: "timestamp_ms" }),
  saveStartedAt: integer("save_started_at", { mode: "timestamp_ms" }),
  status: text("status", {
    enum: ["oczekuje", "w_trakcie", "wykonane", "czesciowe", "blad"],
  })
    .notNull()
    .default("oczekuje"),
  error: text("error").notNull().default(""),
  completedAt: integer("completed_at", { mode: "timestamp_ms" }),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }),
  queueMs: integer("queue_ms"),
  fetchMs: integer("fetch_ms"),
  saveMs: integer("save_ms"),
  totalMs: integer("total_ms"),
  // Comma-separated sections replaced by a partial save ("" otherwise).
  partialSections: text("partial_sections").notNull().default(""),
});

// Queue of single-message body fetches. A refresh NEVER fetches bodies
// (it downloads the message list/headers only); a body is fetched only
// when the user taps the refresh icon in that message's own view, which
// queues a row here and spawns the fetch task. Opening the message in
// eduVulcan marks it read there — that is exactly what the user's tap
// asks for. status: "oczekuje" (queued or running — startedAt tells
// the two apart; markStarted flips it to "w_trakcie") | "pobrana" | "blad".
// Bodies already stored are never
// re-fetched and survive every snapshot save.
export const messageBodyRequests = sqliteTable("message_body_requests", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Same reference shape as the snapshot body index: `${date}|${sender}|${subject}`.
  messageRef: text("message_ref").notNull(),
  sender: text("sender").notNull(),
  subject: text("subject").notNull(),
  dateText: text("date_text").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  startedAt: integer("started_at", { mode: "timestamp_ms" }),
  status: text("status", { enum: ["oczekuje", "w_trakcie", "pobrana", "blad"] })
    .notNull()
    .default("oczekuje"),
  error: text("error").notNull().default(""),
  completedAt: integer("completed_at", { mode: "timestamp_ms" }),
});

export const messages = sqliteTable("messages", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  sender: text("sender").notNull(),
  subject: text("subject").notNull(),
  // Date as delivered by the source (ISO string or display text), shown as-is
  // or formatted client-side when it parses as ISO.
  dateText: text("date_text").notNull(),
  isRead: integer("is_read").notNull().default(0),
  // Message body text when the monitoring included it in the snapshot;
  // NULL means the body is not part of the snapshot.
  body: text("body"),
  position: integer("position").notNull().default(0),
});

export const timetableLessons = sqliteTable("timetable_lessons", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Day the lesson belongs to (ISO date or a day label from the source).
  day: text("day").notNull(),
  position: integer("position").notNull().default(0),
  subject: text("subject").notNull(),
  timeFrom: text("time_from").notNull(),
  timeTo: text("time_to").notNull(),
  room: text("room").notNull().default(""),
});

export const attendanceEntries = sqliteTable("attendance_entries", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  dateText: text("date_text").notNull(),
  // e.g. "Nieobecność", "Spóźnienie", "Obecność" — free text from the source.
  kind: text("kind").notNull(),
  description: text("description").notNull().default(""),
  position: integer("position").notNull().default(0),
});

export const attendanceStats = sqliteTable("attendance_stats", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  label: text("label").notNull(),
  value: text("value").notNull(),
  position: integer("position").notNull().default(0),
});

export const grades = sqliteTable("grades", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  subject: text("subject").notNull(),
  grade: text("grade").notNull(),
  dateText: text("date_text").notNull(),
  // What the grade is for (description/category from the source).
  description: text("description").notNull().default(""),
  // Grade weight from the source; NULL when the snapshot does not carry it.
  weight: integer("weight"),
  // Teacher who gave the grade; "" when the snapshot does not carry it.
  teacher: text("teacher").notNull().default(""),
  position: integer("position").notNull().default(0),
});

// Per-subject averages exactly as eduVulcan's diary shows them. The panel
// never computes an average itself; when the monitoring does not deliver
// one for a subject, the panel shows no average for it.
export const subjectAverages = sqliteTable("subject_averages", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  subject: text("subject").notNull(),
  // Average text as displayed in the diary (e.g. "4,06").
  average: text("average").notNull(),
  position: integer("position").notNull().default(0),
});

// Homework and tests/quizzes (terminarz): upcoming dated school events.
export const homework = sqliteTable("homework", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  dateText: text("date_text").notNull(),
  subject: text("subject").notNull(),
  // e.g. "Zadanie domowe", "Sprawdzian", "Kartkówka" — free text from the source.
  kind: text("kind").notNull().default(""),
  description: text("description").notNull().default(""),
  position: integer("position").notNull().default(0),
});
