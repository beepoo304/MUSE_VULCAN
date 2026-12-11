// Drizzle schema for this space.
//
// The panel stores exactly one thing: the latest eduVulcan snapshot for
// Zośka, written by the background monitoring through the `saveSnapshot`
// action after the guardian logs in to eduVulcan in the Muse browser.
// Each section is kept as a JSON document so a save replaces the whole
// snapshot atomically; there are no per-item tables and no history.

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
});

// Outbox: replies to diary messages, written from the panel. Nothing is
// sent from here — the background monitoring picks up rows with status
// "oczekuje", sends them through the guardian's logged-in eduVulcan
// session after the user's confirmation, and marks them "wyslana" or
// "blad" through the server actions.
export const replies = sqliteTable("replies", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  // When the spawned agent task actually started this item (markStarted).
  // Null while the task is still queued — the panel shows "W kolejce"
  // then, and the in-progress label only once startedAt is set. Status
  // stays "oczekuje" in both phases so dedupe/stale logic is unchanged.
  startedAt: integer("started_at", { mode: "timestamp_ms" }),
  messageSender: text("message_sender").notNull(),
  messageSubject: text("message_subject").notNull(),
  messageDate: text("message_date").notNull().default(""),
  body: text("body").notNull(),
  status: text("status", { enum: ["oczekuje", "wyslana", "blad"] })
    .notNull()
    .default("oczekuje"),
  error: text("error").notNull().default(""),
  sentAt: integer("sent_at", { mode: "timestamp_ms" }),
  // 1 when this row is a brand-new message composed via "Napisz" (then
  // message_sender holds the recipient and message_subject the subject),
  // 0 when it is a reply to an existing message.
  isNew: integer("is_new").notNull().default(0),
});

// Queue of message-body fetch requests. The snapshot stores message list
// metadata only, because opening a message in eduVulcan marks it read.
// When the user clicks a message whose body is not stored yet, the panel
// queues a request here; the background monitoring opens the message in
// the logged-in session, stores the body via `saveMessageBody`, and this
// row becomes "pobrana" (or "blad" when the fetch failed).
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

// Queue of on-demand refresh requests written from the panel when the
// user taps "Odśwież". The background monitoring picks up rows with
// status "oczekuje" via listRefreshRequests, fetches a fresh snapshot
// from eduVulcan, saves it via saveSnapshot, and marks the request
// "wykonane" (or "blad") via markRefreshRequest. When the fetch stage
// exceeds the 90 s limit, the task instead saves what it managed to
// fetch via savePartialSnapshot and the request becomes "czesciowe"
// (the sections it could not fetch are listed in missingSections and
// keep their previous snapshot values).
//
// Stage timing: the queue/fetch/save/total durations are COMPUTED in
// code (getSnapshot / getOutbox) from the stage timestamps below —
// createdAt (queued) -> startedAt (task started) -> fetchStartedAt
// (fetch stage began, via markRefreshStage) -> saveStartedAt (save
// stage began, via markRefreshStage) -> completedAt (done). The task
// keeps lastHeartbeatAt fresh via the heartbeat action while it works,
// so a live task is distinguishable from a dead one.
export const refreshRequests = sqliteTable("refresh_requests", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  startedAt: integer("started_at", { mode: "timestamp_ms" }),
  // When the fetch stage (pobieranie) actually began, reported by the
  // task through markRefreshStage. Null until then.
  fetchStartedAt: integer("fetch_started_at", { mode: "timestamp_ms" }),
  // When the save stage (zapis) began, reported through
  // markRefreshStage just before saveSnapshot / savePartialSnapshot.
  saveStartedAt: integer("save_started_at", { mode: "timestamp_ms" }),
  // Last heartbeat reported by the running task (heartbeat action).
  lastHeartbeatAt: integer("last_heartbeat_at", { mode: "timestamp_ms" }),
  status: text("status", { enum: ["oczekuje", "wykonane", "czesciowe", "blad"] })
    .notNull()
    .default("oczekuje"),
  error: text("error").notNull().default(""),
  // Comma-separated section keys ("messages,plan,attendance,grades,
  // tasks") a partial save did NOT update; "" for a full save.
  missingSections: text("missing_sections").notNull().default(""),
  completedAt: integer("completed_at", { mode: "timestamp_ms" }),
});

// Queue of message deletions written from the panel when the user taps
// "Usuń" on a message. The message moves to the panel's Kosz (trash) as
// soon as a row exists with status "oczekuje" or "usunieta" (computed in
// getSnapshot, not stored in the snapshot JSON); the background
// monitoring moves it to trash in eduVulcan (MoveTrash) and marks the
// row "usunieta". The message itself stays in the snapshot so the Kosz
// can show it with its deletion status and any fetched body.
export const deletions = sqliteTable("deletions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  startedAt: integer("started_at", { mode: "timestamp_ms" }),
  messageSender: text("message_sender").notNull(),
  messageSubject: text("message_subject").notNull(),
  messageDate: text("message_date").notNull().default(""),
  status: text("status", { enum: ["oczekuje", "usunieta", "blad"] })
    .notNull()
    .default("oczekuje"),
  error: text("error").notNull().default(""),
  completedAt: integer("completed_at", { mode: "timestamp_ms" }),
});

// Queue of absence excuses written from the panel, with the same
// lifecycle as replies: "oczekuje" -> sent by the monitoring through
// eduVulcan after confirmation -> "wyslana" / "blad".
export const excuses = sqliteTable("excuses", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  startedAt: integer("started_at", { mode: "timestamp_ms" }),
  // Date (or first day) of the absence, as entered in the form.
  dateFrom: text("date_from").notNull(),
  // Last day for a multi-day absence; "" means a single day.
  dateTo: text("date_to").notNull().default(""),
  // Which lessons the excuse covers, e.g. "wszystkie" or "1–3".
  lessons: text("lessons").notNull().default(""),
  reason: text("reason").notNull(),
  status: text("status", { enum: ["oczekuje", "wyslana", "blad"] })
    .notNull()
    .default("oczekuje"),
  error: text("error").notNull().default(""),
  sentAt: integer("sent_at", { mode: "timestamp_ms" }),
});
