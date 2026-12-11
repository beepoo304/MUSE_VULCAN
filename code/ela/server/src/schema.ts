// Drizzle schema for Ela's school panel.
//
// The panel stores one cached snapshot of Ela's eduVulcan data (messages,
// timetable, attendance, grades, homework and tests). The background monitoring writes it through
// the `saveSnapshot` action; the client only reads. No login, password or
// student key is stored here — the key lives only in server code.

import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// Single-row table (id = 1) holding when the current snapshot was saved.
export const snapshotMeta = sqliteTable("snapshot_meta", {
  id: integer("id").primaryKey(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export const messages = sqliteTable("messages", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  sender: text("sender").notNull(),
  subject: text("subject").notNull(),
  // Date as delivered by the source (ISO string or display text), shown as-is
  // or formatted client-side when it parses as ISO.
  dateText: text("date_text").notNull(),
  isRead: integer("is_read").notNull().default(0),
  // Message body text. NULL means "not fetched yet": bodies are fetched from
  // eduVulcan only when the user taps the refresh icon in the message view
  // (fetching opens the message there and marks it as read), via the
  // message_body_requests queue below. Merely opening a message in the
  // panel never fetches its body.
  body: text("body"),
  position: integer("position").notNull().default(0),
});

// Queue of on-demand refresh requests. The "Odśwież" button in the inbox
// queues a request here; the background monitoring picks it up and fetches
// fresh data at once — for messages ONLY the headers (the list: sender,
// subject, date, read flag), never bodies; a body is fetched separately
// only when the user opens the message — saving it through `saveSnapshot`
// (which marks pending requests done). Failure can be reported via
// `markRefreshRequestStatus`.
// status: "oczekuje" (w kolejce) | "w trakcie" (zadanie ruszyło, przez
// markRequestStarted) | "wykonana" | "częściowo" (po limicie pobierania
// zapisano tylko część sekcji, przez savePartialSnapshot) | "błąd".
// Stage timing is measured IN CODE from the stage timestamps below —
// the worker only reports stage transitions (markRefreshStage) and
// heartbeats (refreshHeartbeat); durations are computed server-side:
// kolejka = startedAt - createdAt, pobieranie = fetchDoneAt - startedAt,
// zapis = finishedAt - fetchDoneAt, łącznie = finishedAt - createdAt.
// The *Ms columns cache those computed values at each transition.
export const refreshRequests = sqliteTable("refresh_requests", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  status: text("status").notNull().default("oczekuje"),
  // Current stage: "kolejka" | "pobieranie" | "zapis" | "koniec".
  stage: text("stage").notNull().default("kolejka"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  // When the worker actually started (status flipped to "w trakcie").
  startedAt: integer("started_at", { mode: "timestamp_ms" }),
  // When fetching from eduVulcan finished and saving began.
  fetchDoneAt: integer("fetch_done_at", { mode: "timestamp_ms" }),
  // When the request reached a final status (wykonana/częściowo/błąd).
  finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
  // Last heartbeat from the running worker; the stale clock reads this
  // (via updatedAt, which the heartbeat also bumps).
  heartbeatAt: integer("heartbeat_at", { mode: "timestamp_ms" }),
  // Stage durations in milliseconds, computed in code at each transition.
  queueMs: integer("queue_ms"),
  fetchMs: integer("fetch_ms"),
  saveMs: integer("save_ms"),
  totalMs: integer("total_ms"),
  // Comma-separated names of the sections a (partial) save stored,
  // e.g. "frekwencja,wiadomosci" — for a partial save this is exactly
  // what made it into the panel before the fetch limit hit.
  sections: text("sections").notNull().default(""),
});

// Queue of message-body fetch requests. Tapping the refresh icon in the
// message view of a message whose body is not in the snapshot yet queues a
// request here; the background monitoring opens the message in the logged-in
// eduVulcan session, stores the body through `saveMessageBody` and marks the
// request done.
// status: "oczekuje" (w kolejce) | "w trakcie" (zadanie ruszyło, przez
// markRequestStarted) | "pobrana" | "błąd".
export const messageBodyRequests = sqliteTable("message_body_requests", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Same reference as reply drafts: `${date}|${sender}|${subject}`.
  messageRef: text("message_ref").notNull(),
  sender: text("sender").notNull(),
  subject: text("subject").notNull(),
  dateText: text("date_text").notNull(),
  status: text("status").notNull().default("oczekuje"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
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
  teacher: text("teacher").notNull().default(""),
  // Lesson change info, as reported by eduVulcan: changeType is "" for a
  // regular lesson, otherwise e.g. "zastępstwo", "zmiana sali",
  // "przeniesienie", "odwołana", "zmiana nauczyciela", "zmiana przedmiotu".
  // orig* hold the values before the change (shown struck through in the
  // panel, with the current value after an arrow); changeReason is the
  // reason given in the diary, when any.
  changeType: text("change_type").notNull().default(""),
  origSubject: text("orig_subject").notNull().default(""),
  origTeacher: text("orig_teacher").notNull().default(""),
  origRoom: text("orig_room").notNull().default(""),
  changeReason: text("change_reason").notNull().default(""),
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
  // What the grade is for (opis/kategoria from eduVulcan).
  description: text("description").notNull().default(""),
  // Grade weight as delivered by eduVulcan (e.g. "3"); "" when unknown.
  weight: text("weight").notNull().default(""),
  // Teacher who gave the grade, as delivered by eduVulcan; "" when unknown.
  teacher: text("teacher").notNull().default(""),
  // 1 when the grade's date falls in the current calendar week
  // (Monday–Sunday) at snapshot time. The panels derive "new" from the
  // grade date with the same rule, so the "Nowe oceny: N" banner and the
  // green grade chips only ever cover this week's grades.
  isNew: integer("is_new").notNull().default(0),
  position: integer("position").notNull().default(0),
});

// Per-subject grade averages EXACTLY as eduVulcan displays them in its
// Oceny view (the "Średnia" value per subject). The panel shows these
// verbatim and never computes an average itself — a locally computed
// mean (weighted or not) does not match what eduVulcan shows.
export const subjectAverages = sqliteTable("subject_averages", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  subject: text("subject").notNull(),
  // Average text as displayed by eduVulcan, e.g. "45,50".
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

// Queue of message-delete requests. The "Usuń" button in the panel queues a
// request here; the background monitoring moves the message to the trash in
// eduVulcan (MoveTrash) and reports the outcome through
// `markMessageDeleteStatus`. When the deletion is confirmed ("usunięta")
// the message leaves the inbox and shows up in the panel's trash (Kosz),
// which getSnapshot returns separately.
// status: "oczekuje" (w kolejce) | "w trakcie" (zadanie ruszyło, przez
// markRequestStarted) | "usunięta" | "błąd".
export const messageDeleteRequests = sqliteTable("message_delete_requests", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Same reference as reply drafts: `${date}|${sender}|${subject}`.
  messageRef: text("message_ref").notNull(),
  sender: text("sender").notNull(),
  subject: text("subject").notNull(),
  dateText: text("date_text").notNull(),
  status: text("status").notNull().default("oczekuje"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

// Outbox of message replies drafted in the panel. A reply is queued here and
// the background monitoring sends it through the logged-in eduVulcan
// session; it is marked "wysłana" only after the monitoring verifies the
// reply actually appeared in eduVulcan as sent.
// status: "oczekuje" (w kolejce) | "w trakcie" (zadanie ruszyło, przez
// markRequestStarted) | "wysłana" | "błąd".
export const replyDrafts = sqliteTable("reply_drafts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Stable reference to the snapshot message being answered:
  // `${date}|${sender}|${subject}` as delivered by the source.
  messageRef: text("message_ref").notNull(),
  sender: text("sender").notNull(),
  subject: text("subject").notNull(),
  body: text("body").notNull(),
  status: text("status").notNull().default("oczekuje"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

// Queue of absence-excuse requests drafted in the panel. Like replies, an
// excuse is only queued here; the monitoring submits it through eduVulcan
// after the user's confirmation and marks the outcome.
// status: "oczekuje" (w kolejce) | "w trakcie" (zadanie ruszyło, przez
// markRequestStarted) | "wysłana" | "błąd".
export const excuseRequests = sqliteTable("excuse_requests", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Date (or date range) the excuse covers, as entered by the parent.
  dateText: text("date_text").notNull(),
  // Which lessons it covers (e.g. "wszystkie" or "1–3"); free text.
  lessons: text("lessons").notNull().default(""),
  reason: text("reason").notNull(),
  status: text("status").notNull().default("oczekuje"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});
