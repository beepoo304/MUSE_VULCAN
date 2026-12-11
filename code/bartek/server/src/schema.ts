import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// One row per saved snapshot of Bartek's eduVulcan data. The background
// monitoring replaces the whole snapshot atomically on each save.
export const snapshots = sqliteTable("snapshots", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  fetchedAt: integer("fetched_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// One row per day: presence plus entry (przyprowadzenie) and exit
// (odebranie) times exactly as eduVulcan reports them. Times are "HH:MM"
// strings; null when eduVulcan does not provide them.
export const attendanceEntries = sqliteTable("attendance_entries", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  snapshotId: integer("snapshot_id").notNull(),
  date: text("date").notNull(), // YYYY-MM-DD
  status: text("status").notNull(), // e.g. "obecny", "nieobecny"
  entryTime: text("entry_time"),
  exitTime: text("exit_time"),
  note: text("note"),
});

// Message rows from eduVulcan. A refresh saves HEADERS ONLY (sender,
// subject, date, read), so `body` stays null until the user opens the
// message in the panel — only then is that one message's body fetched
// on demand and stored here.
export const messages = sqliteTable("messages", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  snapshotId: integer("snapshot_id").notNull(),
  sender: text("sender").notNull(),
  subject: text("subject").notNull(),
  date: text("date").notNull(), // ISO datetime as delivered
  read: integer("read", { mode: "boolean" }).notNull().default(false),
  body: text("body"), // message content, once fetched on demand
});

// Queue of on-demand message-body fetches. Clicking a message without a body
// records a request here; the background monitoring (logged into eduVulcan)
// picks pending requests up, opens the message there — which marks it read
// in the register — and saves the content back through `saveMessageBody`.
// status: "oczekuje" (w kolejce) | "w trakcie" (zadanie ruszyło) | "pobrane" | "błąd".
export const messageBodyRequests = sqliteTable("message_body_requests", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Stable reference to the snapshot message: `${sender}|${subject}|${date}`.
  messageRef: text("message_ref").notNull(),
  sender: text("sender").notNull(),
  subject: text("subject").notNull(),
  date: text("date").notNull(),
  status: text("status").notNull().default("oczekuje"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

// Queue of message deletions. Deleting a message in the panel removes it
// from the current snapshot right away and records a request here; the
// background monitoring (logged into eduVulcan) picks pending requests up,
// deletes the message in the register too and reports the outcome. The
// request rows also act as tombstones: `saveSnapshot` filters out any
// message with a pending or completed deletion so a deleted message never
// reappears in the panel on the next list save.
// status: "oczekuje" (w kolejce) | "w trakcie" (zadanie ruszyło) | "wykonane" | "błąd".
export const messageDeleteRequests = sqliteTable("message_delete_requests", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Stable reference to the snapshot message: `${sender}|${subject}|${date}`.
  messageRef: text("message_ref").notNull(),
  sender: text("sender").notNull(),
  subject: text("subject").notNull(),
  date: text("date").notNull(),
  // Copy of the message at deletion time, so the panel's Kosz (trash) can
  // still show the message and preview its body if it had been fetched.
  body: text("body"),
  read: integer("read", { mode: "boolean" }),
  status: text("status").notNull().default("oczekuje"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

// Queue of on-demand full refresh requests. Clicking „Odśwież” in the panel
// records a request here; the background monitoring (logged into eduVulcan)
// picks pending requests up, fetches fresh attendance + messages and saves
// a new snapshot via `saveSnapshot`, then marks the request done.
// status: "oczekuje" (w kolejce) | "w trakcie" (zadanie ruszyło) |
// "wykonane" | "częściowo" (limit pobierania przekroczony — zapisano to, co
// zdążono pobrać) | "błąd".
// Stage timestamps drive the timing measurements the code computes:
// queue = createdAt → startedAt, fetch = startedAt → fetchDoneAt,
// save = fetchDoneAt → finishedAt, total = createdAt → finishedAt.
export const refreshRequests = sqliteTable("refresh_requests", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  status: text("status").notNull().default("oczekuje"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  // When the spawned task actually started working (markRefreshStage
  // "start" / markRequestStarted). Null while still queued.
  startedAt: integer("started_at", { mode: "timestamp_ms" }),
  // When fetching from eduVulcan finished and saving began
  // (markRefreshStage "pobrano"). Null until then.
  fetchDoneAt: integer("fetch_done_at", { mode: "timestamp_ms" }),
  // When the request reached a terminal status (wykonane/częściowo/błąd).
  finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
  // Last heartbeat from the running task (refreshHeartbeat); the code
  // uses the fetch-stage age against the 90 s fetch limit.
  lastHeartbeatAt: integer("last_heartbeat_at", { mode: "timestamp_ms" }),
});

// Outbox of message replies sent from the panel. Clicking „Wyślij” queues
// the reply here; the background monitoring sends it through the logged-in
// eduVulcan session right away (no extra confirmation) and then marks it
// sent/failed, so the panel shows whether it appeared as sent.
// status: "oczekuje" (w kolejce) | "w trakcie" (zadanie ruszyło) | "wysłana" | "błąd".
export const replyDrafts = sqliteTable("reply_drafts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Stable reference to the snapshot message being answered:
  // `${sender}|${subject}|${date}` as delivered by the source.
  messageRef: text("message_ref").notNull(),
  sender: text("sender").notNull(),
  subject: text("subject").notNull(),
  body: text("body").notNull(),
  status: text("status").notNull().default("oczekuje"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});
