// Drizzle schema for this space.
//
// Zośka's personal panel stores exactly one thing: the latest eduVulcan
// snapshot, written by the background monitoring through the
// `saveSnapshot` action. Each section is kept as a JSON document so a
// save replaces the whole snapshot atomically; there are no per-item
// tables and no history. This panel is read-only for its owner: there
// are deliberately no outbox, reply or excuse tables.

import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const snapshot = sqliteTable("snapshot", {
  // Singleton row: id is always 1.
  id: integer("id").primaryKey(),
  fetchedAt: integer("fetched_at", { mode: "timestamp_ms" }).notNull(),
  messagesJson: text("messages_json").notNull().default("[]"),
  planJson: text("plan_json").notNull().default("[]"),
  attendanceJson: text("attendance_json").notNull().default("{}"),
  gradesJson: text("grades_json").notNull().default("[]"),
  tasksJson: text("tasks_json").notNull().default("[]"),
  // Per-subject averages exactly as eduVulcan itself displays them
  // (e.g. "45,50"). The panel never computes averages on its own.
  averagesJson: text("averages_json").notNull().default("[]"),
});

// Queue of on-demand refresh requests written from the panel when the
// user taps "Odśwież" — the same contract as the parent Zośka panel.
// The requestRefresh action spawns an agent task immediately; the task
// (or the background monitoring as fallback) fetches a fresh snapshot
// from eduVulcan, saves it via saveSnapshot, and the request becomes
// "wykonane" (or "blad" via markRefreshRequest). startedAt is set by
// markStarted when the task actually begins: null = still queued
// (panel shows "W kolejce"), set = fetching ("Pobieram z eduVulcan…").
// Queue of single-message body fetch requests. A full refresh saves
// only the message LIST (sender, subject, date, read flag) — bodies are
// never fetched by a refresh. A body is fetched only when the user
// taps the refresh icon in the single-message view: requestMessageBody
// queues a row here and spawns the fetching task immediately; the task
// opens just that message in eduVulcan and stores its body via
// saveMessageBody, which resolves the row as "pobrana". Bodies already
// stored in the snapshot are preserved across refreshes by the
// server-side merge in saveSnapshot.
export const bodyRequests = sqliteTable("body_requests", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  startedAt: integer("started_at", { mode: "timestamp_ms" }),
  messageSender: text("message_sender").notNull(),
  messageSubject: text("message_subject").notNull(),
  messageDate: text("message_date").notNull().default(""),
  status: text("status", { enum: ["oczekuje", "pobrana", "blad"] })
    .notNull()
    .default("oczekuje"),
  error: text("error").notNull().default(""),
});

// Refresh queue states (single-flight, one active row at a time):
// "oczekuje" = w kolejce (createdAt set, startedAt null),
// "w_trakcie" = pobieranie (startedAt set by markStarted),
// "wykonane" / "czesciowe" / "blad" = terminal (completedAt set).
// Stage timings in ms, measured server-side and shown in the one-line
// status: queueMs = startedAt-createdAt, fetchMs = save start-startedAt,
// saveMs = measured save duration, totalMs = completedAt-createdAt.
export const refreshRequests = sqliteTable("refresh_requests", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  startedAt: integer("started_at", { mode: "timestamp_ms" }),
  status: text("status", {
    enum: ["oczekuje", "w_trakcie", "wykonane", "czesciowe", "blad"],
  })
    .notNull()
    .default("oczekuje"),
  error: text("error").notNull().default(""),
  completedAt: integer("completed_at", { mode: "timestamp_ms" }),
  queueMs: integer("queue_ms"),
  fetchMs: integer("fetch_ms"),
  saveMs: integer("save_ms"),
  totalMs: integer("total_ms"),
  // Comma-separated section names saved by savePartialSnapshot.
  partialSections: text("partial_sections").notNull().default(""),
});
