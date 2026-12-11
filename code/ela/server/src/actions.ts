// Actions for Ela's school panel.
//
// The panel is a read-only cache: Ela's eduVulcan data is fetched in a real,
// logged-in eduVulcan browser session and stored here through
// `saveSnapshot`. On-demand actions (refresh, message body, reply, delete,
// excuse) queue their work AND immediately start an agent task via
// ctx.agent.spawnTask that does it right away; the periodic background
// monitoring remains the fallback for anything a task could not finish.
// The client reads the stored snapshot through `getSnapshot`. No login or
// password is ever stored or accepted here.

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import * as schema from "./schema";

// Ela's student key in eduVulcan (tenant: katowice). Server-side only: it
// identifies which pupil a snapshot belongs to and is never returned to the
// client or shown in the UI.
const STUDENT_KEY = "{{KLUCZ_UCZNIA}}";

// A refresh task logs into eduVulcan and fetches the full panel data —
// that legitimately takes several minutes, so the stale threshold must
// stay well above a normal fetch. (At 2 minutes every healthy refresh
// was branded "stuck" mid-flight, and the retry click then cancelled the
// running request and spawned a duplicate task doing the same fetch from
// scratch — the tasks piled up and the panel spun forever.) The clock is
// the request's last change (updatedAt): queued → started → done each
// bump it, so a request whose row has not changed for this long is
// treated as genuinely stuck (its task died or never really started):
// the panel flags it as hung, and a new `requestRefresh` click
// supersedes it with a fresh request — a new id means a new dedupe key,
// so a genuinely new task starts instead of the stuck one being
// single-flighted forever.
const REFRESH_STALE_MS = 10 * 60 * 1000;

// Queue statuses shared by every on-demand queue (refresh, message body,
// reply/new message, delete, excuse): "oczekuje" = queued, the worker
// task has not started yet (panel: „W kolejce”); "w trakcie" = the
// worker task has started and is working in eduVulcan right now (panel:
// „Pobieram…”) — set by the task itself via
// markRequestStarted as its very first step; then a per-queue done
// status ("wykonana"/"pobrana"/"wysłana"/"usunięta") or "błąd".
const QUEUED = "oczekuje";
const STARTED = "w trakcie";

const messageIn = z.object({
  sender: z.string().min(1).max(300),
  subject: z.string().min(1).max(500),
  date: z.string().min(1).max(100),
  read: z.boolean(),
  // Message body when the monitoring already fetched it; null/omitted means
  // the body has not been fetched from eduVulcan yet.
  body: z.string().max(20000).nullable().default(null),
});

const lessonIn = z.object({
  day: z.string().min(1).max(100),
  subject: z.string().min(1).max(200),
  timeFrom: z.string().min(1).max(20),
  timeTo: z.string().min(1).max(20),
  room: z.string().max(100).default(""),
  teacher: z.string().max(300).default(""),
  // Change info from the diary: changeType "" means a regular lesson;
  // otherwise e.g. "zastępstwo", "zmiana sali", "przeniesienie",
  // "odwołana", "zmiana nauczyciela", "zmiana przedmiotu". orig* are the
  // values before the change; changeReason is the diary's reason, if any.
  changeType: z.string().max(100).default(""),
  origSubject: z.string().max(200).default(""),
  origTeacher: z.string().max(300).default(""),
  origRoom: z.string().max(100).default(""),
  changeReason: z.string().max(500).default(""),
});

const attendanceEntryIn = z.object({
  date: z.string().min(1).max(100),
  kind: z.string().min(1).max(100),
  description: z.string().max(500).default(""),
});

const attendanceStatIn = z.object({
  label: z.string().min(1).max(200),
  value: z.string().min(1).max(100),
});

// A grade counts as "new" only when its date falls in the current calendar
// week (Monday–Sunday) — the rule both girls' panels display by. Dates
// arrive as text; only a leading ISO date (YYYY-MM-DD) can be judged.
function isCurrentWeekDate(dateText: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateText);
  if (!m) return false;
  const parsed = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(parsed.getTime())) return false;
  const now = new Date();
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  monday.setDate(monday.getDate() - ((now.getDay() + 6) % 7));
  const nextMonday = new Date(monday);
  nextMonday.setDate(nextMonday.getDate() + 7);
  return parsed >= monday && parsed < nextMonday;
}

const gradeIn = z.object({
  subject: z.string().min(1).max(200),
  grade: z.string().min(1).max(20),
  date: z.string().min(1).max(100),
  description: z.string().max(500).default(""),
  weight: z.string().max(50).default(""),
  teacher: z.string().max(300).default(""),
});

const subjectAverageIn = z.object({
  subject: z.string().min(1).max(200),
  // The average exactly as eduVulcan displays it for the subject (e.g.
  // "45,50"). Copied verbatim from eduVulcan's Oceny view — never a value
  // computed from the grades.
  average: z.string().min(1).max(50),
});

const homeworkIn = z.object({
  date: z.string().min(1).max(100),
  subject: z.string().min(1).max(200),
  kind: z.string().max(100).default(""),
  description: z.string().max(1000).default(""),
});

const messageOut = z.object({
  sender: z.string(),
  subject: z.string(),
  date: z.string(),
  read: z.boolean(),
  body: z.string().nullable(),
});

const snapshotShape = {
  updatedAt: z.string().nullable(),
  // Inbox only: messages whose deletion was confirmed in eduVulcan are
  // returned separately in `trash`.
  messages: z.array(messageOut),
  trash: z.array(messageOut),
  timetable: z.array(
    z.object({
      day: z.string(),
      subject: z.string(),
      timeFrom: z.string(),
      timeTo: z.string(),
      room: z.string(),
      teacher: z.string(),
      changeType: z.string(),
      origSubject: z.string(),
      origTeacher: z.string(),
      origRoom: z.string(),
      changeReason: z.string(),
    }),
  ),
  attendance: z.object({
    entries: z.array(
      z.object({
        date: z.string(),
        kind: z.string(),
        description: z.string(),
      }),
    ),
    stats: z.array(z.object({ label: z.string(), value: z.string() })),
  }),
  grades: z.array(
    z.object({
      subject: z.string(),
      grade: z.string(),
      date: z.string(),
      description: z.string(),
      weight: z.string(),
      teacher: z.string(),
      isNew: z.boolean(),
    }),
  ),
  // Per-subject averages exactly as eduVulcan displays them; the panel
  // shows these verbatim and computes nothing itself.
  subjectAverages: z.array(z.object({ subject: z.string(), average: z.string() })),
  homework: z.array(
    z.object({
      date: z.string(),
      subject: z.string(),
      kind: z.string(),
      description: z.string(),
    }),
  ),
};

const getSnapshotResponse = z.object(snapshotShape);

const savePartialSnapshotResponse = z.object({
  ok: z.literal(true),
  updatedAt: z.string(),
  // Names of the sections this partial save stored; every other section
  // kept its previously saved rows untouched.
  savedSections: z.array(z.string()),
});

const saveSnapshotResponse = z.object({
  ok: z.literal(true),
  updatedAt: z.string(),
  previousUpdatedAt: z.string().nullable(),
  counts: z.object({
    messages: z.number(),
    lessons: z.number(),
    attendanceEntries: z.number(),
    grades: z.number(),
    subjectAverages: z.number(),
    homework: z.number(),
  }),
  previousCounts: z.object({
    messages: z.number(),
    lessons: z.number(),
    attendanceEntries: z.number(),
    grades: z.number(),
    subjectAverages: z.number(),
    homework: z.number(),
  }),
});

// Outbox (replies + excuses). Items are only queued in the panel; the
// background monitoring sends them through the logged-in eduVulcan session
// after the user's confirmation and reports the outcome back here.
const outboxStatus = z.enum(["oczekuje", "w trakcie", "wysłana", "błąd"]);

const replyDraftOut = z.object({
  id: z.number(),
  messageRef: z.string(),
  sender: z.string(),
  subject: z.string(),
  body: z.string(),
  status: outboxStatus,
  createdAt: z.string(),
  updatedAt: z.string(),
});

const excuseOut = z.object({
  id: z.number(),
  date: z.string(),
  lessons: z.string(),
  reason: z.string(),
  status: outboxStatus,
  createdAt: z.string(),
  updatedAt: z.string(),
});

const listOutboxResponse = z.object({
  replies: z.array(replyDraftOut),
  excuses: z.array(excuseOut),
});

const listPendingRepliesResponse = z.object({ replies: z.array(replyDraftOut) });
const listPendingExcusesResponse = z.object({ excuses: z.array(excuseOut) });

const createdResponse = z.object({ ok: z.literal(true), id: z.number() });
const okResponse = z.object({ ok: z.literal(true) });

// Message-body fetch queue. A body is fetched from eduVulcan only after the
// user clicks the message (opening it there marks it read), so the click
// queues a request and the monitoring fulfils it in the logged-in session.
const bodyRequestStatus = z.enum(["oczekuje", "w trakcie", "pobrana", "błąd"]);

const bodyRequestOut = z.object({
  id: z.number(),
  messageRef: z.string(),
  sender: z.string(),
  subject: z.string(),
  date: z.string(),
  status: bodyRequestStatus,
  createdAt: z.string(),
  updatedAt: z.string(),
});

const listBodyRequestsResponse = z.object({ requests: z.array(bodyRequestOut) });

const requestMessageBodyResponse = z.object({
  ok: z.literal(true),
  id: z.number(),
  alreadyRequested: z.boolean(),
  alreadyFetched: z.boolean(),
});

// On-demand refresh queue. The panel's "Odśwież" button queues a request;
// the monitoring fetches a fresh snapshot from eduVulcan and saves it via
// saveSnapshot, which marks pending requests as done.
const refreshRequestStatus = z.enum(["oczekuje", "w trakcie", "wykonana", "częściowo", "błąd"]);

const refreshRequestOut = z.object({
  id: z.number(),
  status: refreshRequestStatus,
  // Current stage: "kolejka" | "pobieranie" | "zapis" | "koniec".
  stage: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  startedAt: z.string().nullable(),
  fetchDoneAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  heartbeatAt: z.string().nullable(),
  // Stage durations in ms, computed in code from the stage timestamps
  // (never reported by the worker): kolejka / pobieranie / zapis /
  // łącznie. Null while the stage has not finished yet.
  queueMs: z.number().nullable(),
  fetchMs: z.number().nullable(),
  saveMs: z.number().nullable(),
  totalMs: z.number().nullable(),
  // Sections stored by the (partial) save, comma-separated.
  sections: z.string(),
});

const listRefreshRequestsResponse = z.object({ requests: z.array(refreshRequestOut) });

const requestRefreshResponse = z.object({
  ok: z.literal(true),
  id: z.number(),
  alreadyRequested: z.boolean(),
});

// Message-delete queue. The panel's "Usuń" button queues a request; the
// monitoring moves the message to the trash in eduVulcan (MoveTrash) and
// reports back. The message leaves the panel only once the deletion is
// confirmed ("usunięta").
const deleteRequestStatus = z.enum(["oczekuje", "w trakcie", "usunięta", "błąd"]);

const deleteRequestOut = z.object({
  id: z.number(),
  messageRef: z.string(),
  sender: z.string(),
  subject: z.string(),
  date: z.string(),
  status: deleteRequestStatus,
  createdAt: z.string(),
  updatedAt: z.string(),
});

const listDeleteRequestsResponse = z.object({ requests: z.array(deleteRequestOut) });

const requestMessageDeleteResponse = z.object({
  ok: z.literal(true),
  id: z.number(),
  alreadyRequested: z.boolean(),
});

type DeleteRequestRow = typeof schema.messageDeleteRequests.$inferSelect;

function toDeleteRequestOut(r: DeleteRequestRow): z.infer<typeof deleteRequestOut> {
  return {
    id: r.id,
    messageRef: r.messageRef,
    sender: r.sender,
    subject: r.subject,
    date: r.dateText,
    status: deleteRequestStatus.parse(r.status),
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

type RefreshRequestRow = typeof schema.refreshRequests.$inferSelect;

// Stage durations are ALWAYS computed here, in code, from the stored
// stage timestamps — the worker only reports stage transitions
// (markRefreshStage / markRequestStarted) and heartbeats
// (refreshHeartbeat), never durations. Stored *Ms values win when the
// transition already cached them; otherwise derive from timestamps.
function refreshDurations(r: RefreshRequestRow): {
  queueMs: number | null;
  fetchMs: number | null;
  saveMs: number | null;
  totalMs: number | null;
} {
  const diff = (a: Date | null, b: Date | null): number | null =>
    a && b ? Math.max(0, a.getTime() - b.getTime()) : null;
  return {
    queueMs: r.queueMs ?? diff(r.startedAt, r.createdAt),
    fetchMs: r.fetchMs ?? diff(r.fetchDoneAt, r.startedAt ?? r.createdAt),
    saveMs: r.saveMs ?? diff(r.finishedAt, r.fetchDoneAt),
    totalMs: r.totalMs ?? diff(r.finishedAt, r.createdAt),
  };
}

// The update that moves a pending refresh request to a final status,
// with all stage durations computed in code at this moment.
function finishRefreshPatch(
  r: RefreshRequestRow,
  now: Date,
  sections: string,
): {
  status: string;
  stage: string;
  updatedAt: Date;
  finishedAt: Date;
  fetchDoneAt: Date;
  queueMs: number | null;
  fetchMs: number | null;
  saveMs: number | null;
  totalMs: number;
  sections: string;
} {
  const fetchDoneAt = r.fetchDoneAt ?? now;
  const d = refreshDurations({ ...r, fetchDoneAt, finishedAt: now });
  return {
    status: r.status, // caller overrides
    stage: "koniec",
    updatedAt: now,
    finishedAt: now,
    fetchDoneAt,
    queueMs: d.queueMs,
    fetchMs: d.fetchMs ?? (r.startedAt ? Math.max(0, fetchDoneAt.getTime() - r.startedAt.getTime()) : null),
    saveMs: r.fetchDoneAt ? Math.max(0, now.getTime() - r.fetchDoneAt.getTime()) : 0,
    totalMs: Math.max(0, now.getTime() - r.createdAt.getTime()),
    sections,
  };
}

function toRefreshRequestOut(r: RefreshRequestRow): z.infer<typeof refreshRequestOut> {
  const d = refreshDurations(r);
  return {
    id: r.id,
    status: refreshRequestStatus.parse(r.status),
    stage: r.stage,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    startedAt: r.startedAt ? r.startedAt.toISOString() : null,
    fetchDoneAt: r.fetchDoneAt ? r.fetchDoneAt.toISOString() : null,
    finishedAt: r.finishedAt ? r.finishedAt.toISOString() : null,
    heartbeatAt: r.heartbeatAt ? r.heartbeatAt.toISOString() : null,
    queueMs: d.queueMs,
    fetchMs: d.fetchMs,
    saveMs: d.saveMs,
    totalMs: d.totalMs,
    sections: r.sections,
  };
}

type BodyRequestRow = typeof schema.messageBodyRequests.$inferSelect;

function toBodyRequestOut(r: BodyRequestRow): z.infer<typeof bodyRequestOut> {
  return {
    id: r.id,
    messageRef: r.messageRef,
    sender: r.sender,
    subject: r.subject,
    date: r.dateText,
    status: bodyRequestStatus.parse(r.status),
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

type ReplyRow = typeof schema.replyDrafts.$inferSelect;
type ExcuseRow = typeof schema.excuseRequests.$inferSelect;

function toReplyOut(r: ReplyRow): z.infer<typeof replyDraftOut> {
  return {
    id: r.id,
    messageRef: r.messageRef,
    sender: r.sender,
    subject: r.subject,
    body: r.body,
    status: outboxStatus.parse(r.status),
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

function toExcuseOut(e: ExcuseRow): z.infer<typeof excuseOut> {
  return {
    id: e.id,
    date: e.dateText,
    lessons: e.lessons,
    reason: e.reason,
    status: outboxStatus.parse(e.status),
    createdAt: e.createdAt.toISOString(),
    updatedAt: e.updatedAt.toISOString(),
  };
}

// --- Immediate on-demand execution ---------------------------------------
//
// Every queueing action (refresh, message body, reply, new message, delete,
// excuse) also starts an agent task right away via ctx.agent.spawnTask: the
// task works in the user's logged-in eduVulcan session and writes the result
// back through this artifact's actions, so the panel updates moments after
// the click instead of waiting for the periodic background monitoring. The
// queue rows stay as the fallback — if a task cannot be started or fails,
// the monitoring still picks the work up on its next run. Spawning must
// never fail the user's action, so errors are swallowed here.
//
// Priority: ctx.agent.spawnTask has NO priority option (its options are
// only expectsAction / dedupeKey / allowParallel — checked against the
// SDK types), so an on-demand task cannot be made to jump the runtime
// queue ahead of a monitoring browser task by any flag. What the task
// text CAN do is order the agent itself, in so many words, to treat the
// job as top priority and not defer to monitoring work — every worker
// message below starts with that order. The panel meanwhile shows the
// honest state: „W kolejce” while the task has not started, and
// „Pobieram…” once the task marks its request started via
// markRequestStarted (its first step in every worker message below).
async function spawnWorker(
  ctx: Ctx,
  message: string,
  expectsAction: string,
  dedupeKey: string,
): Promise<void> {
  try {
    await ctx.agent.spawnTask(message, { expectsAction, dedupeKey });
  } catch {
    // The queued row remains for the periodic background monitoring.
  }
}

const PRIORITY_ORDER =
  "PRIORYTET: to jest zadanie NA ŻĄDANIE użytkownika, który właśnie kliknął w panelu i czeka na wynik. Obsłuż je NATYCHMIAST, przed monitoringiem — ma pierwszeństwo przed cyklicznym monitoringiem eduVulcan; nie czekaj na monitoring i nie odkładaj tego zadania za żadne zadanie monitoringu.";

const WORKER_RULES =
  "Zaloguj się do eduVulcan kontem rodzica zapisanym w Secure Vault (to samo logowanie, którego używa cykliczny monitoring eduVulcan) i pracuj w dzienniku Eli (klasa 7b). Wynik zapisz wyłącznie przez akcje artefaktu 'ela' podane w zadaniu; nie pisz do użytkownika na czacie.";

// First step of every on-demand worker: flip its queue row from
// "oczekuje" (queued) to "w trakcie" (started), so the panel can tell
// „W kolejce” apart from „Pobieram…” and the 10-minute
// no-change stale clock restarts at the moment work actually began.
function startedStep(kind: string, id: number): string {
  return `0) NA SAMYM POCZĄTKU, zanim cokolwiek pobierzesz, wywołaj akcję markRequestStarted artefaktu 'ela' z kind="${kind}" i id=${id} — to oznacza żądanie jako „w trakcie”, dzięki czemu panel pokaże „Pobieram…”, a nie „W kolejce”.`;
}

function spawnRefreshWorker(ctx: Ctx, requestId: number): Promise<void> {
  return spawnWorker(
    ctx,
    `Odświeżenie na żądanie panelu Eli (artefakt 'ela', żądanie odświeżenia #${requestId}). ${PRIORITY_ORDER} ${WORKER_RULES} ETAPY I POMIARY (czasy etapów liczy kod panelu ze znaczników czasu — Ty tylko zgłaszasz przejścia etapów i heartbeat): podczas pobierania trwającego dłużej niż ~20 sekund wywołuj co ~20 sekund akcję refreshHeartbeat z id=${requestId}; tuż przed zapisem wywołaj akcję markRefreshStage z id=${requestId} i stage="zapis". TWARDY LIMIT POBIERANIA: etap pobierania ma maksymalnie 90 sekund — jeśli po 90 sekundach nie masz wszystkich sekcji, PRZERWIJ pobieranie i zapisz pobrane sekcje akcją savePartialSnapshot (refreshRequestId=${requestId}, TYLKO pobrane sekcje; pominięte zachowają dotychczasowe dane, a żądanie dostanie status „częściowo”); NIE wywołuj wtedy saveSnapshot. KOLEJNOŚĆ POBIERANIA: NAJPIERW frekwencja na dziś (najważniejsza — przy limicie 90 s musi zdążyć się zapisać), potem nagłówki wiadomości, potem reszta. SZYBKA ŚCIEŻKA: NIE klikaj po widokach UI jeden po drugim; dane pobieraj wywołaniami API w zalogowanej sesji eduVulcan — fetch z poziomu otwartej strony dziennika, z nagłówkami anty-CSRF tej strony: wiadomości Odebrane/Skrzynki, uczen Context/PlanZajec/Frekwencja/SprawdzianyZadaniaDomowe/Oceny. Wszystkie niezależne wywołania wykonaj RÓWNOLEGLE w jednym skrypcie strony (jedno Promise.all), nigdy sekwencyjnie jedno po drugim. Odświeżanie jest PRZYROSTOWE i pobiera z wiadomości WYŁĄCZNIE NAGŁÓWKI: porównaj z zapisaną migawką i pobieraj tylko to, co nowe lub zmienione — nie pobieraj od zera danych, które już są w panelu. Zrób dokładnie: ${startedStep("odswiezenie", requestId)} 1) NAJPIERW wywołaj akcję getSnapshot artefaktu 'ela' i zapamiętaj, co już jest zapisane oraz kiedy migawka była zapisana: listę wiadomości (same nagłówki), oceny, średnie przedmiotów, plan lekcji, frekwencję oraz zadania i sprawdziany. 2) Sekcje ŚWIEŻE w migawce (zapisane mniej niż 30 minut temu: plan lekcji, oceny ze średnimi, zadania i sprawdziany) POMIŃ całkowicie — nie wykonuj dla nich żadnych wywołań do eduVulcan, tylko przepisz je do zapisu z migawki. Pobierz więc tylko: frekwencję na dziś (ZAWSZE jako pierwszą) oraz nagłówki wiadomości; sekcje starsze niż 30 minut pobierz wyłącznie w zakresie, który mógł się zmienić od migawki. Wiadomości — pobierz WYŁĄCZNIE listę nagłówków ze skrzynki Odebrane (nadawca, temat, data, czy przeczytana); NIE otwieraj ŻADNEJ wiadomości i NIE pobieraj treści podczas odświeżania (otwieranie jest wolne i oznacza wiadomość jako przeczytaną) — treść pobiera się osobno i dopiero wtedy, gdy użytkownik kliknie ikonę odświeżania w widoku tej wiadomości (osobna kolejka żądań treści); samo otwarcie wiadomości w panelu treści NIE pobiera. 3) ŚREDNIE przedmiotów przepisz DOKŁADNIE tak, jak pokazuje je eduVulcan w widoku Oceny (wartość „Średnia” przy przedmiocie) i podaj je w polu subjectAverages akcji saveSnapshot — NIGDY nie licz średnich samodzielnie z ocen, bo wyliczona średnia nie zgadza się z eduVulcan. 4) Na samym końcu zapisz komplet danych RAZ, jedną akcją saveSnapshot artefaktu 'ela' (sekcje pominięte lub bez zmian — wartościami z migawki): przy wiadomościach NIGDY nie podawaj pola body — zapisane wcześniej treści zostaną zachowane automatycznie. Akcja saveSnapshot sama oznacza oczekujące żądania odświeżenia jako wykonane. Po zapisie NATYCHMIAST ZAKOŃCZ zadanie — nie sprawdzaj innych dzieci, nie pobieraj niczego więcej i nie wykonuj żadnych dodatkowych kroków. 5) Jeśli pobranie się nie powiedzie, wywołaj markRefreshRequestStatus z id=${requestId} i statusem „błąd”.`,
    "saveSnapshot",
    // Per-request dedupe key: a retry after a stuck request gets a new
    // id, hence a new key, so a genuinely new task starts instead of
    // being single-flighted into the stuck one forever.
    `ela-refresh-${requestId}`,
  );
}

function spawnBodyWorker(
  ctx: Ctx,
  req: { id: number; sender: string; subject: string; date: string },
): Promise<void> {
  return spawnWorker(
    ctx,
    `Pobranie treści wiadomości na żądanie (panel Eli, artefakt 'ela', żądanie #${req.id}). ${PRIORITY_ORDER} ${WORKER_RULES} ${startedStep("tresc", req.id)} Wiadomość: nadawca „${req.sender}”, temat „${req.subject}”, data „${req.date}”. Otwórz ją w skrzynce eduVulcan (otwarcie oznacza ją jako przeczytaną — to oczekiwane) i zapisz jej pełną treść akcją saveMessageBody artefaktu 'ela' (sender, subject i date dokładnie jak wyżej). Jeśli się nie powiedzie, wywołaj markBodyRequestStatus z id=${req.id} i statusem „błąd”.`,
    "saveMessageBody",
    `ela-body-${req.id}`,
  );
}

function spawnReplyWorker(ctx: Ctx, replyId: number): Promise<void> {
  return spawnWorker(
    ctx,
    `Wysłanie wiadomości na żądanie (panel Eli, artefakt 'ela', wpis wysyłki #${replyId}). ${PRIORITY_ORDER} ${WORKER_RULES} ${startedStep("odpowiedz", replyId)} Pobierz wpis akcją listPendingReplies artefaktu 'ela' i znajdź id=${replyId}: puste messageRef oznacza nową wiadomość do odbiorcy z pola sender, w przeciwnym razie to odpowiedź na wiadomość o nadawcy i temacie z tego wpisu; treść to pole body. Wyślij ją przez eduVulcan, a potem zweryfikuj w folderze wysłanych, że faktycznie się tam pojawiła. Tylko po tej weryfikacji wywołaj markReplyStatus z id=${replyId} i statusem „wysłana”; jeśli wysyłka lub weryfikacja się nie powiedzie, wywołaj markReplyStatus z id=${replyId} i statusem „błąd”.`,
    "markReplyStatus",
    `ela-reply-${replyId}`,
  );
}

function spawnDeleteWorker(
  ctx: Ctx,
  req: { id: number; sender: string; subject: string; date: string },
): Promise<void> {
  return spawnWorker(
    ctx,
    `Usunięcie wiadomości na żądanie (panel Eli, artefakt 'ela', żądanie #${req.id}). ${PRIORITY_ORDER} ${WORKER_RULES} ${startedStep("usuniecie", req.id)} Wiadomość: nadawca „${req.sender}”, temat „${req.subject}”, data „${req.date}”. Przenieś ją do kosza w eduVulcan (MoveTrash), a po faktycznym przeniesieniu wywołaj markMessageDeleteStatus z id=${req.id} i statusem „usunięta”; jeśli się nie powiedzie, wywołaj markMessageDeleteStatus z id=${req.id} i statusem „błąd”.`,
    "markMessageDeleteStatus",
    `ela-delete-${req.id}`,
  );
}

function spawnExcuseWorker(
  ctx: Ctx,
  req: { id: number; date: string; lessons: string; reason: string },
): Promise<void> {
  return spawnWorker(
    ctx,
    `Usprawiedliwienie na żądanie (panel Eli, artefakt 'ela', wniosek #${req.id}). ${PRIORITY_ORDER} ${WORKER_RULES} ${startedStep("usprawiedliwienie", req.id)} Dane wniosku: data „${req.date}”, lekcje „${req.lessons}”, powód: ${req.reason}. Złóż usprawiedliwienie dokładnie dla tych danych, a po złożeniu wywołaj markExcuseStatus z id=${req.id} i statusem „wysłana”; jeśli się nie powiedzie, wywołaj markExcuseStatus z id=${req.id} i statusem „błąd”.`,
    "markExcuseStatus",
    `ela-excuse-${req.id}`,
  );
}

export const Actions = {
  getSnapshot: defineAction({
    description:
      "Returns Ela's last saved eduVulcan snapshot (messages, timetable, attendance, grades, homework and tests) and when it was saved; updatedAt is null before the first save.",
    request: z.object({}),
    response: getSnapshotResponse,
    async handler(ctx): Promise<z.infer<typeof getSnapshotResponse>> {
      const db = ctx.db<typeof schema>();
      const [meta] = await db.select().from(schema.snapshotMeta);
      const [messageRows, lessonRows, attendanceRows, statRows, gradeRows, averageRows, homeworkRows, deleteRows] = await Promise.all([
        db.select().from(schema.messages).orderBy(asc(schema.messages.position), asc(schema.messages.id)),
        db
          .select()
          .from(schema.timetableLessons)
          .orderBy(asc(schema.timetableLessons.position), asc(schema.timetableLessons.id)),
        db
          .select()
          .from(schema.attendanceEntries)
          .orderBy(asc(schema.attendanceEntries.position), asc(schema.attendanceEntries.id)),
        db
          .select()
          .from(schema.attendanceStats)
          .orderBy(asc(schema.attendanceStats.position), asc(schema.attendanceStats.id)),
        db.select().from(schema.grades).orderBy(asc(schema.grades.position), asc(schema.grades.id)),
        db
          .select()
          .from(schema.subjectAverages)
          .orderBy(asc(schema.subjectAverages.position), asc(schema.subjectAverages.id)),
        db.select().from(schema.homework).orderBy(asc(schema.homework.position), asc(schema.homework.id)),
        db
          .select({ messageRef: schema.messageDeleteRequests.messageRef })
          .from(schema.messageDeleteRequests)
          .where(eq(schema.messageDeleteRequests.status, "usunięta")),
      ]);
      // Messages whose deletion was confirmed in eduVulcan leave the inbox
      // and are returned as the panel trash.
      const deletedRefs = new Set(deleteRows.map((r) => r.messageRef));
      const toMessageOut = (m: (typeof messageRows)[number]): z.infer<typeof messageOut> => ({
        sender: m.sender,
        subject: m.subject,
        date: m.dateText,
        read: m.isRead === 1,
        body: m.body,
      });
      return {
        updatedAt: meta ? meta.updatedAt.toISOString() : null,
        messages: messageRows
          .filter((m) => !deletedRefs.has(`${m.dateText}|${m.sender}|${m.subject}`))
          .map(toMessageOut),
        trash: messageRows
          .filter((m) => deletedRefs.has(`${m.dateText}|${m.sender}|${m.subject}`))
          .map(toMessageOut),
        timetable: lessonRows.map((l) => ({
          day: l.day,
          subject: l.subject,
          timeFrom: l.timeFrom,
          timeTo: l.timeTo,
          room: l.room,
          teacher: l.teacher,
          changeType: l.changeType,
          origSubject: l.origSubject,
          origTeacher: l.origTeacher,
          origRoom: l.origRoom,
          changeReason: l.changeReason,
        })),
        attendance: {
          entries: attendanceRows.map((a) => ({
            date: a.dateText,
            kind: a.kind,
            description: a.description,
          })),
          stats: statRows.map((s) => ({ label: s.label, value: s.value })),
        },
        grades: gradeRows.map((g) => ({
          subject: g.subject,
          grade: g.grade,
          date: g.dateText,
          description: g.description,
          weight: g.weight,
          teacher: g.teacher,
          isNew: g.isNew === 1,
        })),
        subjectAverages: averageRows.map((a) => ({ subject: a.subject, average: a.average })),
        homework: homeworkRows.map((h) => ({
          date: h.dateText,
          subject: h.subject,
          kind: h.kind,
          description: h.description,
        })),
      };
    },
  }),

  saveSnapshot: defineAction({
    description:
      "Saves a fresh eduVulcan snapshot for Ela, replacing the previous one, and reports the previous save time and row counts so the caller can detect changes. For the background monitoring; the optional studentKey must match Ela's key when provided. INCREMENTAL, HEADERS-ONLY REFRESH: before fetching, call getSnapshot and compare — fetch from eduVulcan only what is new or changed since the stored snapshot (a section whose eduVulcan content matches the snapshot does not need re-reading in depth). For messages a refresh saves ONLY the headers (the inbox list: sender, subject, date, read flag) and NEVER opens a message or fetches a body — opening is slow and marks messages read; bodies are fetched only through the separate body-request queue (saveMessageBody) when the user taps the refresh icon in the message view — merely opening a message in the panel never fetches its body. Omit 'body' for every message in a refresh save: bodies stored earlier are preserved from the previous snapshot automatically. AVERAGES: pass each subject's average in 'subjectAverages' EXACTLY as eduVulcan displays it in its Oceny view (the per-subject 'Średnia' value, e.g. \"45,50\") — never compute an average from the grades yourself; the panel shows the stored value verbatim and a locally computed mean does not match eduVulcan. For timetable lessons, include the teacher and, for changed lessons, the change fields (changeType, origSubject/origTeacher/origRoom with the pre-change values, changeReason) so the panel can render substitutions, room/teacher/subject changes, moves and cancellations with badges. For attendance, save one entry per lesson of each day — every lesson of that day's timetable with its status kind (obecność/nieobecność/spóźnienie/usprawiedliwiona/zwolnienie) and a description naming the lesson number and subject — so the panel can render the whole day with a status icon per lesson, like the original eduVulcan app; a lesson with no entry renders grey as 'brak wpisu' (not held yet / not recorded). For grades, include each grade's description (what the grade is for / its category in eduVulcan), its weight and the teacher who gave it, so the panel's detailed grades view shows description, weight, date and teacher for every grade, the same as in Zośka's panel.",
    request: z.object({
      studentKey: z.string().max(200).optional(),
      messages: z.array(messageIn).max(500),
      timetable: z.array(lessonIn).max(500),
      attendance: z.object({
        entries: z.array(attendanceEntryIn).max(500),
        stats: z.array(attendanceStatIn).max(50),
      }),
      grades: z.array(gradeIn).max(1000),
      // Per-subject averages copied verbatim from eduVulcan's Oceny view.
      // Optional only so older monitoring saves keep working; a refresh
      // that omits it clears the stored averages (the panel then shows
      // none rather than a computed one).
      subjectAverages: z.array(subjectAverageIn).max(100).default([]),
      homework: z.array(homeworkIn).max(500).default([]),
    }),
    response: saveSnapshotResponse,
    async handler(ctx, args): Promise<z.infer<typeof saveSnapshotResponse>> {
      if (args.studentKey !== undefined && args.studentKey !== STUDENT_KEY) {
        throw new Error("Podany klucz nie pasuje do uczennicy tego panelu.");
      }
      const db = ctx.db<typeof schema>();
      const [prevMeta] = await db.select().from(schema.snapshotMeta);
      // Messages whose deletion the monitoring already confirmed in
      // eduVulcan live in the panel trash: a fresh inbox snapshot no longer
      // contains them, so they are carried over from the previous snapshot
      // (below) instead of coming back to the inbox.
      const deletedRows = await db
        .select({ messageRef: schema.messageDeleteRequests.messageRef })
        .from(schema.messageDeleteRequests)
        .where(eq(schema.messageDeleteRequests.status, "usunięta"));
      const deletedRefs = new Set(deletedRows.map((r) => r.messageRef));
      const incomingMessages = args.messages.filter(
        (m) => !deletedRefs.has(`${m.date}|${m.sender}|${m.subject}`),
      );
      const [prevMessages, prevLessons, prevAttendance, prevGrades, prevAverages, prevHomework] = await Promise.all([
        db
          .select({
            sender: schema.messages.sender,
            subject: schema.messages.subject,
            dateText: schema.messages.dateText,
            isRead: schema.messages.isRead,
            body: schema.messages.body,
          })
          .from(schema.messages),
        db.select({ id: schema.timetableLessons.id }).from(schema.timetableLessons),
        db.select({ id: schema.attendanceEntries.id }).from(schema.attendanceEntries),
        db.select({ id: schema.grades.id }).from(schema.grades),
        db.select({ id: schema.subjectAverages.id }).from(schema.subjectAverages),
        db.select({ id: schema.homework.id }).from(schema.homework),
      ]);
      const previousCounts = {
        messages: prevMessages.length,
        lessons: prevLessons.length,
        attendanceEntries: prevAttendance.length,
        grades: prevGrades.length,
        subjectAverages: prevAverages.length,
        homework: prevHomework.length,
      };

      const now = new Date();
      const statements: BatchItem<"sqlite">[] = [
        db.delete(schema.messages),
        db.delete(schema.timetableLessons),
        db.delete(schema.attendanceEntries),
        db.delete(schema.attendanceStats),
        db.delete(schema.grades),
        db.delete(schema.subjectAverages),
        db.delete(schema.homework),
        db.delete(schema.snapshotMeta),
        db.insert(schema.snapshotMeta).values({ id: 1, updatedAt: now }),
      ];
      if (incomingMessages.length) {
        // Preserve bodies fetched earlier (via saveMessageBody) when the new
        // snapshot does not carry them, so a refresh never loses a body the
        // user already waited for. Likewise preserve the read flag of a
        // message the user already opened in the panel: opening marks it
        // read, and a snapshot fetched before that must not flip it back.
        const prevBodyByRef = new Map<string, string>();
        const prevReadRefs = new Set<string>();
        for (const pm of prevMessages) {
          const ref = `${pm.dateText}|${pm.sender}|${pm.subject}`;
          if (pm.body !== null) {
            prevBodyByRef.set(ref, pm.body);
          }
          if (pm.isRead === 1) {
            prevReadRefs.add(ref);
          }
        }
        statements.push(
          db.insert(schema.messages).values(
            incomingMessages.map((m, i) => {
              const ref = `${m.date}|${m.sender}|${m.subject}`;
              return {
                sender: m.sender,
                subject: m.subject,
                dateText: m.date,
                isRead: m.read || prevReadRefs.has(ref) ? 1 : 0,
                body: m.body ?? prevBodyByRef.get(ref) ?? null,
                position: i,
              };
            }),
          ),
        );
      }
      // Carry over the panel trash: previously saved messages whose
      // deletion was confirmed are no longer in the inbox snapshot, but
      // they stay in the panel's Kosz with whatever body was fetched.
      const trashedPrev = prevMessages.filter((pm) =>
        deletedRefs.has(`${pm.dateText}|${pm.sender}|${pm.subject}`),
      );
      if (trashedPrev.length) {
        statements.push(
          db.insert(schema.messages).values(
            trashedPrev.map((pm, i) => ({
              sender: pm.sender,
              subject: pm.subject,
              dateText: pm.dateText,
              isRead: pm.isRead,
              body: pm.body,
              position: incomingMessages.length + i,
            })),
          ),
        );
      }
      // A fresh snapshot fulfils every pending on-demand refresh request
      // (queued or already started by its worker task), stamping the
      // finish time and the stage durations computed in code.
      const pendingRefreshRows = await db
        .select()
        .from(schema.refreshRequests)
        .where(inArray(schema.refreshRequests.status, [QUEUED, STARTED]));
      for (const r of pendingRefreshRows) {
        statements.push(
          db
            .update(schema.refreshRequests)
            .set({
              ...finishRefreshPatch(r, now, "frekwencja,wiadomosci,plan,oceny,srednie,zadania"),
              status: "wykonana",
            })
            .where(eq(schema.refreshRequests.id, r.id)),
        );
      }
      if (args.timetable.length) {
        statements.push(
          db.insert(schema.timetableLessons).values(
            args.timetable.map((l, i) => ({
              day: l.day,
              position: i,
              subject: l.subject,
              timeFrom: l.timeFrom,
              timeTo: l.timeTo,
              room: l.room,
              teacher: l.teacher,
              changeType: l.changeType,
              origSubject: l.origSubject,
              origTeacher: l.origTeacher,
              origRoom: l.origRoom,
              changeReason: l.changeReason,
            })),
          ),
        );
      }
      if (args.attendance.entries.length) {
        statements.push(
          db.insert(schema.attendanceEntries).values(
            args.attendance.entries.map((a, i) => ({
              dateText: a.date,
              kind: a.kind,
              description: a.description,
              position: i,
            })),
          ),
        );
      }
      if (args.attendance.stats.length) {
        statements.push(
          db.insert(schema.attendanceStats).values(
            args.attendance.stats.map((s, i) => ({ label: s.label, value: s.value, position: i })),
          ),
        );
      }
      if (args.grades.length) {
        // A grade is "new" only when its date falls in the current calendar
        // week (Monday–Sunday) — never merely because it is new to the
        // snapshot. The panel derives the same rule from the grade date.
        statements.push(
          db.insert(schema.grades).values(
            args.grades.map((g, i) => ({
              subject: g.subject,
              grade: g.grade,
              dateText: g.date,
              description: g.description,
              weight: g.weight,
              teacher: g.teacher,
              isNew: isCurrentWeekDate(g.date) ? 1 : 0,
              position: i,
            })),
          ),
        );
      }
      if (args.subjectAverages.length) {
        statements.push(
          db.insert(schema.subjectAverages).values(
            args.subjectAverages.map((a, i) => ({ subject: a.subject, average: a.average, position: i })),
          ),
        );
      }
      if (args.homework.length) {
        statements.push(
          db.insert(schema.homework).values(
            args.homework.map((h, i) => ({
              dateText: h.date,
              subject: h.subject,
              kind: h.kind,
              description: h.description,
              position: i,
            })),
          ),
        );
      }
      const [first, ...rest] = statements;
      if (first) await db.batch([first, ...rest]);
      ctx.invalidateQueries();
      return {
        ok: true as const,
        updatedAt: now.toISOString(),
        previousUpdatedAt: prevMeta ? prevMeta.updatedAt.toISOString() : null,
        counts: {
          messages: incomingMessages.length,
          lessons: args.timetable.length,
          attendanceEntries: args.attendance.entries.length,
          grades: args.grades.length,
          subjectAverages: args.subjectAverages.length,
          homework: args.homework.length,
        },
        previousCounts,
      };
    },
  }),

  savePartialSnapshot: defineAction({
    description:
      "Saves a PARTIAL eduVulcan snapshot for Ela: only the sections provided are replaced; every section omitted keeps its previously saved rows untouched (nothing is cleared). For the refresh worker when the 90-second fetch limit is hit: save whatever sections were already fetched (attendance first, then message headers, then the rest) instead of losing everything. The targeted refresh request (refreshRequestId, or all pending ones when omitted) is marked 'częściowo' with finishedAt and the stage durations (kolejka/pobieranie/zapis/łącznie) computed in code from the stage timestamps, and its 'sections' field records exactly which sections were stored. Message bodies and read flags already stored are preserved for the messages section exactly as in saveSnapshot, and per-subject averages must still be copied verbatim from eduVulcan (never computed).",
    request: z.object({
      studentKey: z.string().max(200).optional(),
      refreshRequestId: z.number().int().positive().optional(),
      messages: z.array(messageIn).max(500).optional(),
      timetable: z.array(lessonIn).max(500).optional(),
      attendance: z
        .object({
          entries: z.array(attendanceEntryIn).max(500),
          stats: z.array(attendanceStatIn).max(50),
        })
        .optional(),
      grades: z.array(gradeIn).max(1000).optional(),
      subjectAverages: z.array(subjectAverageIn).max(100).optional(),
      homework: z.array(homeworkIn).max(500).optional(),
    }),
    response: savePartialSnapshotResponse,
    async handler(ctx, args): Promise<z.infer<typeof savePartialSnapshotResponse>> {
      if (args.studentKey !== undefined && args.studentKey !== STUDENT_KEY) {
        throw new Error("Podany klucz nie pasuje do uczennicy tego panelu.");
      }
      const db = ctx.db<typeof schema>();
      const now = new Date();
      const savedSections: string[] = [];
      const statements: BatchItem<"sqlite">[] = [
        db.delete(schema.snapshotMeta),
        db.insert(schema.snapshotMeta).values({ id: 1, updatedAt: now }),
      ];
      if (args.messages !== undefined) {
        savedSections.push("wiadomosci");
        const deletedRows = await db
          .select({ messageRef: schema.messageDeleteRequests.messageRef })
          .from(schema.messageDeleteRequests)
          .where(eq(schema.messageDeleteRequests.status, "usunięta"));
        const deletedRefs = new Set(deletedRows.map((r) => r.messageRef));
        const prevMessages = await db
          .select({
            sender: schema.messages.sender,
            subject: schema.messages.subject,
            dateText: schema.messages.dateText,
            isRead: schema.messages.isRead,
            body: schema.messages.body,
          })
          .from(schema.messages);
        const prevBodyByRef = new Map<string, string>();
        const prevReadRefs = new Set<string>();
        for (const pm of prevMessages) {
          const ref = `${pm.dateText}|${pm.sender}|${pm.subject}`;
          if (pm.body !== null) prevBodyByRef.set(ref, pm.body);
          if (pm.isRead === 1) prevReadRefs.add(ref);
        }
        const incoming = args.messages.filter(
          (m) => !deletedRefs.has(`${m.date}|${m.sender}|${m.subject}`),
        );
        const trashedPrev = prevMessages.filter((pm) =>
          deletedRefs.has(`${pm.dateText}|${pm.sender}|${pm.subject}`),
        );
        statements.push(db.delete(schema.messages));
        const rows = [
          ...incoming.map((m, i) => {
            const ref = `${m.date}|${m.sender}|${m.subject}`;
            return {
              sender: m.sender,
              subject: m.subject,
              dateText: m.date,
              isRead: m.read || prevReadRefs.has(ref) ? 1 : 0,
              body: m.body ?? prevBodyByRef.get(ref) ?? null,
              position: i,
            };
          }),
          ...trashedPrev.map((pm, i) => ({
            sender: pm.sender,
            subject: pm.subject,
            dateText: pm.dateText,
            isRead: pm.isRead,
            body: pm.body,
            position: incoming.length + i,
          })),
        ];
        if (rows.length) statements.push(db.insert(schema.messages).values(rows));
      }
      if (args.timetable !== undefined) {
        savedSections.push("plan");
        statements.push(db.delete(schema.timetableLessons));
        if (args.timetable.length) {
          statements.push(
            db.insert(schema.timetableLessons).values(
              args.timetable.map((l, i) => ({
                day: l.day,
                position: i,
                subject: l.subject,
                timeFrom: l.timeFrom,
                timeTo: l.timeTo,
                room: l.room,
                teacher: l.teacher,
                changeType: l.changeType,
                origSubject: l.origSubject,
                origTeacher: l.origTeacher,
                origRoom: l.origRoom,
                changeReason: l.changeReason,
              })),
            ),
          );
        }
      }
      if (args.attendance !== undefined) {
        savedSections.push("frekwencja");
        statements.push(db.delete(schema.attendanceEntries), db.delete(schema.attendanceStats));
        if (args.attendance.entries.length) {
          statements.push(
            db.insert(schema.attendanceEntries).values(
              args.attendance.entries.map((a, i) => ({
                dateText: a.date,
                kind: a.kind,
                description: a.description,
                position: i,
              })),
            ),
          );
        }
        if (args.attendance.stats.length) {
          statements.push(
            db.insert(schema.attendanceStats).values(
              args.attendance.stats.map((s, i) => ({ label: s.label, value: s.value, position: i })),
            ),
          );
        }
      }
      if (args.grades !== undefined) {
        savedSections.push("oceny");
        statements.push(db.delete(schema.grades));
        if (args.grades.length) {
          statements.push(
            db.insert(schema.grades).values(
              args.grades.map((g, i) => ({
                subject: g.subject,
                grade: g.grade,
                dateText: g.date,
                description: g.description,
                weight: g.weight,
                teacher: g.teacher,
                isNew: isCurrentWeekDate(g.date) ? 1 : 0,
                position: i,
              })),
            ),
          );
        }
      }
      if (args.subjectAverages !== undefined) {
        savedSections.push("srednie");
        statements.push(db.delete(schema.subjectAverages));
        if (args.subjectAverages.length) {
          statements.push(
            db.insert(schema.subjectAverages).values(
              args.subjectAverages.map((a, i) => ({ subject: a.subject, average: a.average, position: i })),
            ),
          );
        }
      }
      if (args.homework !== undefined) {
        savedSections.push("zadania");
        statements.push(db.delete(schema.homework));
        if (args.homework.length) {
          statements.push(
            db.insert(schema.homework).values(
              args.homework.map((h, i) => ({
                dateText: h.date,
                subject: h.subject,
                kind: h.kind,
                description: h.description,
                position: i,
              })),
            ),
          );
        }
      }
      // Mark the refresh as partially done, with code-computed timings.
      const pendingRows = await db
        .select()
        .from(schema.refreshRequests)
        .where(inArray(schema.refreshRequests.status, [QUEUED, STARTED]));
      const targets =
        args.refreshRequestId !== undefined
          ? pendingRows.filter((r) => r.id === args.refreshRequestId)
          : pendingRows;
      for (const r of targets) {
        statements.push(
          db
            .update(schema.refreshRequests)
            .set({ ...finishRefreshPatch(r, now, savedSections.join(",")), status: "częściowo" })
            .where(eq(schema.refreshRequests.id, r.id)),
        );
      }
      const [first, ...rest] = statements;
      if (first) await db.batch([first, ...rest]);
      ctx.invalidateQueries();
      return { ok: true as const, updatedAt: now.toISOString(), savedSections };
    },
  }),

  createReplyDraft: defineAction({
    description:
      "Queues a reply to one of Ela's eduVulcan messages for sending, with status 'oczekuje' (shown in the panel as 'W kolejce' until its task starts, then 'Wysyłanie'), and immediately starts a priority agent task that sends it through the logged-in eduVulcan session; the task marks it 'wysłana' only after verifying the reply actually appeared in eduVulcan as sent. If the task cannot run, the queued reply remains for the periodic background monitoring.",
    request: z.object({
      messageRef: z.string().trim().min(1).max(1000),
      sender: z.string().trim().min(1).max(300),
      subject: z.string().trim().min(1).max(500),
      body: z.string().trim().min(1).max(4000),
    }),
    response: createdResponse,
    async handler(ctx, args): Promise<z.infer<typeof createdResponse>> {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      const [row] = await db
        .insert(schema.replyDrafts)
        .values({
          messageRef: args.messageRef,
          sender: args.sender,
          subject: args.subject,
          body: args.body,
          status: "oczekuje",
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: schema.replyDrafts.id });
      if (!row) throw new Error("Nie udało się zapisać odpowiedzi.");
      ctx.invalidateQueries();
      await spawnReplyWorker(ctx, row.id);
      return { ok: true as const, id: row.id };
    },
  }),

  createMessage: defineAction({
    description:
      "Queues a brand-new message (not a reply) for sending, with status 'oczekuje' (shown as 'W kolejce' until its task starts, then 'Wysyłanie'), and immediately starts a priority agent task that sends it through eduVulcan. Stored in the same queue as replies but with an empty messageRef; the task marks it 'wysłana' only after verifying it appeared as sent. If the task cannot run, the queued message remains for the periodic background monitoring.",
    request: z.object({
      recipient: z.string().trim().min(1).max(300),
      subject: z.string().trim().min(1).max(500),
      body: z.string().trim().min(1).max(4000),
    }),
    response: createdResponse,
    async handler(ctx, args): Promise<z.infer<typeof createdResponse>> {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      const [row] = await db
        .insert(schema.replyDrafts)
        .values({
          messageRef: "",
          sender: args.recipient,
          subject: args.subject,
          body: args.body,
          status: "oczekuje",
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: schema.replyDrafts.id });
      if (!row) throw new Error("Nie udało się zapisać wiadomości.");
      ctx.invalidateQueries();
      await spawnReplyWorker(ctx, row.id);
      return { ok: true as const, id: row.id };
    },
  }),

  markGradesSeen: defineAction({
    description:
      "Clears the stored 'new' flag on all of Ela's grades. The panel no longer calls this: 'new' is derived from the grade date (current calendar week, Monday–Sunday) both in the panel and in saveSnapshot. Kept for the background monitoring's bookkeeping.",
    request: z.object({}),
    response: okResponse,
    async handler(ctx): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db.update(schema.grades).set({ isNew: 0 }).where(eq(schema.grades.isNew, 1));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  listOutbox: defineAction({
    description:
      "Returns the panel outbox: all queued message replies and absence-excuse requests with their statuses (oczekuje = w kolejce / w trakcie = wysyłanie ruszyło / wysłana / błąd), newest first.",
    request: z.object({}),
    response: listOutboxResponse,
    async handler(ctx): Promise<z.infer<typeof listOutboxResponse>> {
      const db = ctx.db<typeof schema>();
      const [replyRows, excuseRows] = await Promise.all([
        db
          .select()
          .from(schema.replyDrafts)
          .orderBy(desc(schema.replyDrafts.createdAt), desc(schema.replyDrafts.id)),
        db
          .select()
          .from(schema.excuseRequests)
          .orderBy(desc(schema.excuseRequests.createdAt), desc(schema.excuseRequests.id)),
      ]);
      return { replies: replyRows.map(toReplyOut), excuses: excuseRows.map(toExcuseOut) };
    },
  }),

  listPendingReplies: defineAction({
    description:
      "Returns queued outgoing messages still waiting to be sent (status 'oczekuje' = queued or 'w trakcie' = its on-demand task already started), oldest first: replies (messageRef set) and brand-new messages (messageRef empty, composed via 'Napisz'). For the background monitoring, which sends them through the logged-in eduVulcan session.",
    request: z.object({}),
    response: listPendingRepliesResponse,
    async handler(ctx): Promise<z.infer<typeof listPendingRepliesResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.replyDrafts)
        .where(inArray(schema.replyDrafts.status, [QUEUED, STARTED]))
        .orderBy(asc(schema.replyDrafts.createdAt), asc(schema.replyDrafts.id));
      return { replies: rows.map(toReplyOut) };
    },
  }),

  markReplyStatus: defineAction({
    description:
      "Marks a queued reply as sent ('wysłana') or failed ('błąd'). For the background monitoring: use 'wysłana' only after verifying the reply actually appeared in eduVulcan as sent (e.g. in the sent-messages folder), not merely after submitting it.",
    request: z.object({
      id: z.number().int().positive(),
      status: z.enum(["wysłana", "błąd"]),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.replyDrafts).where(eq(schema.replyDrafts.id, args.id));
      if (!row) throw new Error("Nie znaleziono odpowiedzi o podanym identyfikatorze.");
      await db
        .update(schema.replyDrafts)
        .set({ status: args.status, updatedAt: new Date() })
        .where(eq(schema.replyDrafts.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  deleteReplyDraft: defineAction({
    description:
      "Deletes a queued reply from the outbox, but only while it is still waiting ('oczekuje') or failed ('błąd'); a sent reply stays as history.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.replyDrafts).where(eq(schema.replyDrafts.id, args.id));
      if (!row) throw new Error("Nie znaleziono odpowiedzi o podanym identyfikatorze.");
      if (row.status === "wysłana") throw new Error("Wysłanej odpowiedzi nie można usunąć.");
      await db.delete(schema.replyDrafts).where(eq(schema.replyDrafts.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  createExcuseRequest: defineAction({
    description:
      "Queues an absence-excuse request for Ela in the panel outbox with status 'oczekuje' and immediately starts a priority agent task that submits it through the logged-in eduVulcan session (queuing it in the panel is the user's confirmation). If the task cannot run, the queued request remains for the periodic background monitoring.",
    request: z.object({
      date: z.string().trim().min(1).max(100),
      lessons: z.string().trim().max(200).default(""),
      reason: z.string().trim().min(1).max(1000),
    }),
    response: createdResponse,
    async handler(ctx, args): Promise<z.infer<typeof createdResponse>> {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      const [row] = await db
        .insert(schema.excuseRequests)
        .values({
          dateText: args.date,
          lessons: args.lessons,
          reason: args.reason,
          status: "oczekuje",
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: schema.excuseRequests.id });
      if (!row) throw new Error("Nie udało się zapisać usprawiedliwienia.");
      ctx.invalidateQueries();
      await spawnExcuseWorker(ctx, {
        id: row.id,
        date: args.date,
        lessons: args.lessons,
        reason: args.reason,
      });
      return { ok: true as const, id: row.id };
    },
  }),

  listPendingExcuses: defineAction({
    description:
      "Returns absence-excuse requests still waiting in the outbox (status 'oczekuje' = queued or 'w trakcie' = its on-demand task already started), oldest first. For the background monitoring, which submits them through the logged-in eduVulcan session after the user's confirmation.",
    request: z.object({}),
    response: listPendingExcusesResponse,
    async handler(ctx): Promise<z.infer<typeof listPendingExcusesResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.excuseRequests)
        .where(inArray(schema.excuseRequests.status, [QUEUED, STARTED]))
        .orderBy(asc(schema.excuseRequests.createdAt), asc(schema.excuseRequests.id));
      return { excuses: rows.map(toExcuseOut) };
    },
  }),

  markExcuseStatus: defineAction({
    description:
      "Marks a queued absence-excuse request as sent ('wysłana') or failed ('błąd') after the monitoring attempted submission through eduVulcan. For the background monitoring.",
    request: z.object({
      id: z.number().int().positive(),
      status: z.enum(["wysłana", "błąd"]),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .select()
        .from(schema.excuseRequests)
        .where(eq(schema.excuseRequests.id, args.id));
      if (!row) throw new Error("Nie znaleziono usprawiedliwienia o podanym identyfikatorze.");
      await db
        .update(schema.excuseRequests)
        .set({ status: args.status, updatedAt: new Date() })
        .where(eq(schema.excuseRequests.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  deleteExcuseRequest: defineAction({
    description:
      "Deletes a queued absence-excuse request from the outbox, but only while it is still waiting ('oczekuje') or failed ('błąd'); a sent request stays as history.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .select()
        .from(schema.excuseRequests)
        .where(eq(schema.excuseRequests.id, args.id));
      if (!row) throw new Error("Nie znaleziono usprawiedliwienia o podanym identyfikatorze.");
      if (row.status === "wysłana") throw new Error("Wysłanego usprawiedliwienia nie można usunąć.");
      await db.delete(schema.excuseRequests).where(eq(schema.excuseRequests.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  requestMessageBody: defineAction({
    description:
      "Queues a fetch of one message's body text from eduVulcan and immediately starts a priority agent task that opens the message in the logged-in eduVulcan session (which marks it read there) and stores the body via saveMessageBody. Called only when the user taps the refresh icon in the message view — merely opening the message in the panel does not fetch its body. Dedupes against an already pending (queued or started) request and reports when the body is already fetched; if the task cannot run, the queued request remains for the periodic background monitoring.",
    request: z.object({
      messageRef: z.string().trim().min(1).max(1000),
      sender: z.string().trim().min(1).max(300),
      subject: z.string().trim().min(1).max(500),
      date: z.string().trim().min(1).max(100),
    }),
    response: requestMessageBodyResponse,
    async handler(ctx, args): Promise<z.infer<typeof requestMessageBodyResponse>> {
      const db = ctx.db<typeof schema>();
      const [msg] = await db
        .select()
        .from(schema.messages)
        .where(
          and(
            eq(schema.messages.dateText, args.date),
            eq(schema.messages.sender, args.sender),
            eq(schema.messages.subject, args.subject),
          ),
        );
      if (msg && msg.body !== null) {
        return { ok: true as const, id: 0, alreadyRequested: false, alreadyFetched: true };
      }
      const [existing] = await db
        .select()
        .from(schema.messageBodyRequests)
        .where(
          and(
            eq(schema.messageBodyRequests.messageRef, args.messageRef),
            inArray(schema.messageBodyRequests.status, [QUEUED, STARTED]),
          ),
        );
      if (existing) {
        await spawnBodyWorker(ctx, {
          id: existing.id,
          sender: args.sender,
          subject: args.subject,
          date: args.date,
        });
        return { ok: true as const, id: existing.id, alreadyRequested: true, alreadyFetched: false };
      }
      const now = new Date();
      const [row] = await db
        .insert(schema.messageBodyRequests)
        .values({
          messageRef: args.messageRef,
          sender: args.sender,
          subject: args.subject,
          dateText: args.date,
          status: "oczekuje",
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: schema.messageBodyRequests.id });
      if (!row) throw new Error("Nie udało się zapisać żądania pobrania treści.");
      ctx.invalidateQueries();
      await spawnBodyWorker(ctx, {
        id: row.id,
        sender: args.sender,
        subject: args.subject,
        date: args.date,
      });
      return { ok: true as const, id: row.id, alreadyRequested: false, alreadyFetched: false };
    },
  }),

  listMessageBodyRequests: defineAction({
    description:
      "Returns all message-body fetch requests with their statuses (oczekuje = w kolejce / w trakcie = pobieranie ruszyło / pobrana / błąd), newest first, so the panel can show which message bodies are queued or still being fetched.",
    request: z.object({}),
    response: listBodyRequestsResponse,
    async handler(ctx): Promise<z.infer<typeof listBodyRequestsResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.messageBodyRequests)
        .orderBy(desc(schema.messageBodyRequests.createdAt), desc(schema.messageBodyRequests.id));
      return { requests: rows.map(toBodyRequestOut) };
    },
  }),

  listPendingBodyRequests: defineAction({
    description:
      "Returns message-body fetch requests still waiting (status 'oczekuje' = queued or 'w trakcie' = its on-demand task already started), oldest first. For the background monitoring, which opens each message in the logged-in eduVulcan session and stores its body via saveMessageBody.",
    request: z.object({}),
    response: listBodyRequestsResponse,
    async handler(ctx): Promise<z.infer<typeof listBodyRequestsResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.messageBodyRequests)
        .where(inArray(schema.messageBodyRequests.status, [QUEUED, STARTED]))
        .orderBy(asc(schema.messageBodyRequests.createdAt), asc(schema.messageBodyRequests.id));
      return { requests: rows.map(toBodyRequestOut) };
    },
  }),

  saveMessageBody: defineAction({
    description:
      "Stores the body text of one message fetched from eduVulcan and marks its pending body-fetch requests as 'pobrana'. For the background monitoring.",
    request: z.object({
      sender: z.string().min(1).max(300),
      subject: z.string().min(1).max(500),
      date: z.string().min(1).max(100),
      body: z.string().max(20000),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const [msg] = await db
        .select()
        .from(schema.messages)
        .where(
          and(
            eq(schema.messages.dateText, args.date),
            eq(schema.messages.sender, args.sender),
            eq(schema.messages.subject, args.subject),
          ),
        );
      if (!msg) throw new Error("Nie znaleziono wiadomości o podanych danych.");
      const now = new Date();
      const ref = `${args.date}|${args.sender}|${args.subject}`;
      await db.batch([
        // The body was fetched by opening the message in eduVulcan, which
        // marks it read there — mirror that in the panel.
        db
          .update(schema.messages)
          .set({ body: args.body, isRead: 1 })
          .where(eq(schema.messages.id, msg.id)),
        db
          .update(schema.messageBodyRequests)
          .set({ status: "pobrana", updatedAt: now })
          .where(
            and(
              eq(schema.messageBodyRequests.messageRef, ref),
              inArray(schema.messageBodyRequests.status, [QUEUED, STARTED]),
            ),
          ),
      ]);
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  markMessageRead: defineAction({
    description:
      "Marks one of Ela's messages as read in the panel. Called when the user opens the message: opening it in eduVulcan (to fetch its body) marks it read there too, so the panel mirrors that state immediately.",
    request: z.object({
      messageRef: z.string().trim().min(1).max(1000),
      sender: z.string().trim().min(1).max(300),
      subject: z.string().trim().min(1).max(500),
      date: z.string().trim().min(1).max(100),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const [msg] = await db
        .select()
        .from(schema.messages)
        .where(
          and(
            eq(schema.messages.dateText, args.date),
            eq(schema.messages.sender, args.sender),
            eq(schema.messages.subject, args.subject),
          ),
        );
      if (!msg) throw new Error("Nie znaleziono wiadomości o podanych danych.");
      if (msg.isRead !== 1) {
        await db
          .update(schema.messages)
          .set({ isRead: 1 })
          .where(eq(schema.messages.id, msg.id));
        ctx.invalidateQueries();
      }
      return { ok: true as const };
    },
  }),

  requestMessageDelete: defineAction({
    description:
      "Queues a deletion of one of Ela's messages and immediately starts a priority agent task that moves the message to the trash in eduVulcan (MoveTrash) and reports back via markMessageDeleteStatus. The message stays in the panel until the deletion is confirmed. Dedupes against an already pending (queued or started) request; if the task cannot run, the queued request remains for the periodic background monitoring.",
    request: z.object({
      messageRef: z.string().trim().min(1).max(1000),
      sender: z.string().trim().min(1).max(300),
      subject: z.string().trim().min(1).max(500),
      date: z.string().trim().min(1).max(100),
    }),
    response: requestMessageDeleteResponse,
    async handler(ctx, args): Promise<z.infer<typeof requestMessageDeleteResponse>> {
      const db = ctx.db<typeof schema>();
      const [existing] = await db
        .select()
        .from(schema.messageDeleteRequests)
        .where(
          and(
            eq(schema.messageDeleteRequests.messageRef, args.messageRef),
            inArray(schema.messageDeleteRequests.status, [QUEUED, STARTED]),
          ),
        );
      if (existing) {
        await spawnDeleteWorker(ctx, {
          id: existing.id,
          sender: args.sender,
          subject: args.subject,
          date: args.date,
        });
        return { ok: true as const, id: existing.id, alreadyRequested: true };
      }
      const now = new Date();
      const [row] = await db
        .insert(schema.messageDeleteRequests)
        .values({
          messageRef: args.messageRef,
          sender: args.sender,
          subject: args.subject,
          dateText: args.date,
          status: "oczekuje",
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: schema.messageDeleteRequests.id });
      if (!row) throw new Error("Nie udało się zapisać żądania usunięcia wiadomości.");
      ctx.invalidateQueries();
      await spawnDeleteWorker(ctx, {
        id: row.id,
        sender: args.sender,
        subject: args.subject,
        date: args.date,
      });
      return { ok: true as const, id: row.id, alreadyRequested: false };
    },
  }),

  listMessageDeleteRequests: defineAction({
    description:
      "Returns all message-delete requests with their statuses (oczekuje = w kolejce / w trakcie = usuwanie ruszyło / usunięta / błąd), newest first, so the panel can show which messages are queued for deletion or being deleted.",
    request: z.object({}),
    response: listDeleteRequestsResponse,
    async handler(ctx): Promise<z.infer<typeof listDeleteRequestsResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.messageDeleteRequests)
        .orderBy(desc(schema.messageDeleteRequests.createdAt), desc(schema.messageDeleteRequests.id));
      return { requests: rows.map(toDeleteRequestOut) };
    },
  }),

  listPendingMessageDeletes: defineAction({
    description:
      "Returns message-delete requests still waiting (status 'oczekuje' = queued or 'w trakcie' = its on-demand task already started), oldest first. For the background monitoring, which moves each message to the trash in eduVulcan (MoveTrash) and reports the outcome via markMessageDeleteStatus.",
    request: z.object({}),
    response: listDeleteRequestsResponse,
    async handler(ctx): Promise<z.infer<typeof listDeleteRequestsResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.messageDeleteRequests)
        .where(inArray(schema.messageDeleteRequests.status, [QUEUED, STARTED]))
        .orderBy(asc(schema.messageDeleteRequests.createdAt), asc(schema.messageDeleteRequests.id));
      return { requests: rows.map(toDeleteRequestOut) };
    },
  }),

  markMessageDeleteStatus: defineAction({
    description:
      "Reports the outcome of a message deletion. For the background monitoring: call with 'usunięta' only after the message was actually moved to the trash in eduVulcan (MoveTrash) — the message then leaves the panel inbox and shows up in the panel trash (Kosz). 'błąd' leaves the message in the inbox.",
    request: z.object({
      id: z.number().int().positive(),
      status: z.enum(["usunięta", "błąd"]),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .select()
        .from(schema.messageDeleteRequests)
        .where(eq(schema.messageDeleteRequests.id, args.id));
      if (!row) throw new Error("Nie znaleziono żądania usunięcia o podanym identyfikatorze.");
      await db
        .update(schema.messageDeleteRequests)
        .set({ status: args.status, updatedAt: new Date() })
        .where(eq(schema.messageDeleteRequests.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  requestRefresh: defineAction({
    description:
      "Starts an on-demand refresh of Ela's panel data IMMEDIATELY: queues the refresh request and instantly spawns a priority agent task (its text orders it to run at once, ahead of the periodic monitoring, with a hard target of under 30 seconds: ONE browser task, no UI clicking — data comes from API fetches in the logged-in eduVulcan session, all independent calls in parallel in a single page script) that refreshes INCREMENTALLY and HEADERS-ONLY for messages — it first reads the stored snapshot via getSnapshot, compares each section against eduVulcan, and fetches only what is new or changed: sections still fresh in the snapshot (under 30 minutes: timetable, grades, homework/tests) are skipped entirely, so a refresh normally fetches only the message headers/list (sender, subject, date, read flag) and today's attendance — it NEVER opens a message and NEVER fetches a body during a refresh (a body is fetched separately, only when the user opens that message in the panel), the per-subject averages copied verbatim from eduVulcan's Oceny view into saveSnapshot's subjectAverages (never computed from the grades) — then saves everything ONCE at the end via saveSnapshot (without any message 'body' field; stored bodies are preserved), which marks the request done. The request starts as 'oczekuje' (queued — the panel shows „W kolejce”) and the task flips it to 'w trakcie' via markRequestStarted the moment it begins (the panel then shows „Pobieram…”). A fresh pending request (queued or started, changed within ~10 minutes) is returned as-is and its task is (re)started single-flight by its per-request dedupe key, so extra clicks never create duplicate requests or duplicate tasks. A STALE pending request (no change for ~10 minutes — well above a normal fetch — its task presumed stuck) is unlocked instead: it is marked failed ('błąd') and replaced by a brand-new request with a new dedupe key, so a retry click always starts a genuinely new task. A pending request younger than that is NEVER superseded. If the task cannot run, the queued request remains for the periodic background monitoring.",
    request: z.object({}),
    response: requestRefreshResponse,
    async handler(ctx): Promise<z.infer<typeof requestRefreshResponse>> {
      const db = ctx.db<typeof schema>();
      const pendings = await db
        .select()
        .from(schema.refreshRequests)
        .where(inArray(schema.refreshRequests.status, [QUEUED, STARTED]))
        .orderBy(asc(schema.refreshRequests.createdAt), asc(schema.refreshRequests.id));
      const now = new Date();
      // Freshness is measured from the last change (updatedAt), not from
      // creation: a request whose task started late still gets its full
      // 10 minutes of work before anyone calls it stuck.
      const fresh = pendings.find(
        (r) => now.getTime() - r.updatedAt.getTime() <= REFRESH_STALE_MS,
      );
      // Unlock stuck requests: any pending request that is not the fresh
      // one is marked failed so it stops blocking the panel, and the
      // retry below proceeds with a new request.
      for (const r of pendings) {
        if (fresh && r.id === fresh.id) continue;
        await db
          .update(schema.refreshRequests)
          .set({ ...finishRefreshPatch(r, now, r.sections), status: "błąd" })
          .where(eq(schema.refreshRequests.id, r.id));
      }
      if (fresh) {
        // Still (re)start the immediate task: the per-request dedupe key
        // makes this single-flight, so a request queued earlier without
        // a running task (e.g. spawn failed) gets its task now — and no
        // duplicate task is ever created for the same request.
        await spawnRefreshWorker(ctx, fresh.id);
        ctx.invalidateQueries();
        return { ok: true as const, id: fresh.id, alreadyRequested: true };
      }
      const [row] = await db
        .insert(schema.refreshRequests)
        .values({ status: "oczekuje", createdAt: now, updatedAt: now })
        .returning({ id: schema.refreshRequests.id });
      if (!row) throw new Error("Nie udało się zapisać żądania odświeżenia.");
      ctx.invalidateQueries();
      await spawnRefreshWorker(ctx, row.id);
      return { ok: true as const, id: row.id, alreadyRequested: false };
    },
  }),

  listRefreshRequests: defineAction({
    description:
      "Returns on-demand refresh requests with their statuses (oczekuje = w kolejce / w trakcie = pobieranie ruszyło / wykonana / częściowo = po limicie 90 s zapisano tylko część sekcji / błąd), stage, stage timestamps (createdAt/startedAt/fetchDoneAt/finishedAt/heartbeatAt) and stage durations in ms computed in code (queueMs = kolejka, fetchMs = pobieranie, saveMs = zapis, totalMs = łącznie), newest first, so the panel's one-line status can show the stage and how long each stage took.",
    request: z.object({}),
    response: listRefreshRequestsResponse,
    async handler(ctx): Promise<z.infer<typeof listRefreshRequestsResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.refreshRequests)
        .orderBy(desc(schema.refreshRequests.createdAt), desc(schema.refreshRequests.id));
      return { requests: rows.map(toRefreshRequestOut) };
    },
  }),

  listPendingRefreshRequests: defineAction({
    description:
      "Returns on-demand refresh requests still waiting (status 'oczekuje' = queued or 'w trakcie' = its on-demand task already started), oldest first. For the background monitoring: a refresh is INCREMENTAL and HEADERS-ONLY for messages — first read the stored snapshot via getSnapshot, compare each section with eduVulcan and fetch only what is new or changed: for messages ONLY the headers/list (sender, subject, date, read flag) — NEVER open a message and NEVER fetch a body during a refresh (bodies are fetched separately, only when the user taps the refresh icon in the message view), per-subject averages copied verbatim from eduVulcan's Oceny view into subjectAverages (never computed from the grades), and only the changed parts of the timetable, attendance, grades and homework; save everything via saveSnapshot WITHOUT any message 'body' field (stored bodies are preserved automatically) and unchanged sections carried over from the snapshot. Report stage transitions with markRefreshStage and refreshHeartbeat during long fetches; the fetch stage has a hard 90-second limit — when it is hit, stop fetching and call savePartialSnapshot with only the sections already fetched (attendance FIRST, then message headers), which merges them without clearing the rest and marks the request 'częściowo'.",
    request: z.object({}),
    response: listRefreshRequestsResponse,
    async handler(ctx): Promise<z.infer<typeof listRefreshRequestsResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.refreshRequests)
        .where(inArray(schema.refreshRequests.status, [QUEUED, STARTED]))
        .orderBy(asc(schema.refreshRequests.createdAt), asc(schema.refreshRequests.id));
      return { requests: rows.map(toRefreshRequestOut) };
    },
  }),

  markRefreshRequestStatus: defineAction({
    description:
      "Marks an on-demand refresh request as done ('wykonana'), partial ('częściowo') or failed ('błąd'), stamping finishedAt and the stage durations computed in code. For the background monitoring; a successful saveSnapshot already marks pending requests done and savePartialSnapshot marks them 'częściowo', so this is mainly for reporting a failed fetch.",
    request: z.object({
      id: z.number().int().positive(),
      status: z.enum(["wykonana", "częściowo", "błąd"]),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .select()
        .from(schema.refreshRequests)
        .where(eq(schema.refreshRequests.id, args.id));
      if (!row) throw new Error("Nie znaleziono żądania odświeżenia o podanym identyfikatorze.");
      const now = new Date();
      await db
        .update(schema.refreshRequests)
        .set({ ...finishRefreshPatch(row, now, row.sections), status: args.status })
        .where(eq(schema.refreshRequests.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  markRefreshStage: defineAction({
    description:
      "Reports a stage transition of an on-demand refresh request; durations are computed in code from the stored timestamps, never by the caller. stage 'pobieranie': fetching from eduVulcan begins — flips the request to 'w trakcie', stamps startedAt and computes the queue time (kolejka). stage 'zapis': fetching finished, saving begins — stamps fetchDoneAt and computes the fetch time (pobieranie). For the refresh worker: call 'pobieranie' as the first step (or use markRequestStarted), and 'zapis' right before saveSnapshot/savePartialSnapshot. A no-op on a finished request.",
    request: z.object({
      id: z.number().int().positive(),
      stage: z.enum(["pobieranie", "zapis"]),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .select()
        .from(schema.refreshRequests)
        .where(eq(schema.refreshRequests.id, args.id));
      if (!row) throw new Error("Nie znaleziono żądania odświeżenia o podanym identyfikatorze.");
      if (row.status !== QUEUED && row.status !== STARTED) return { ok: true as const };
      const now = new Date();
      if (args.stage === "pobieranie") {
        const startedAt = row.startedAt ?? now;
        await db
          .update(schema.refreshRequests)
          .set({
            status: STARTED,
            stage: "pobieranie",
            startedAt,
            queueMs: row.queueMs ?? Math.max(0, startedAt.getTime() - row.createdAt.getTime()),
            heartbeatAt: now,
            updatedAt: now,
          })
          .where(eq(schema.refreshRequests.id, args.id));
      } else {
        const fetchDoneAt = row.fetchDoneAt ?? now;
        const base = row.startedAt ?? row.createdAt;
        await db
          .update(schema.refreshRequests)
          .set({
            status: STARTED,
            stage: "zapis",
            startedAt: row.startedAt ?? now,
            fetchDoneAt,
            fetchMs: row.fetchMs ?? Math.max(0, fetchDoneAt.getTime() - base.getTime()),
            heartbeatAt: now,
            updatedAt: now,
          })
          .where(eq(schema.refreshRequests.id, args.id));
      }
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  refreshHeartbeat: defineAction({
    description:
      "Heartbeat of a running on-demand refresh: stamps heartbeatAt/updatedAt so the panel and the stale check can tell a live worker from a hung one. For the refresh worker: call every ~20 seconds during a long fetch. A no-op on a finished request.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .select()
        .from(schema.refreshRequests)
        .where(eq(schema.refreshRequests.id, args.id));
      if (!row) throw new Error("Nie znaleziono żądania odświeżenia o podanym identyfikatorze.");
      if (row.status === QUEUED || row.status === STARTED) {
        const now = new Date();
        await db
          .update(schema.refreshRequests)
          .set({ heartbeatAt: now, updatedAt: now })
          .where(eq(schema.refreshRequests.id, args.id));
        ctx.invalidateQueries();
      }
      return { ok: true as const };
    },
  }),

  markBodyRequestStatus: defineAction({
    description:
      "Marks a message-body fetch request as failed ('błąd') when the monitoring could not fetch the body from eduVulcan. For the background monitoring.",
    request: z.object({
      id: z.number().int().positive(),
      status: z.enum(["błąd"]),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .select()
        .from(schema.messageBodyRequests)
        .where(eq(schema.messageBodyRequests.id, args.id));
      if (!row) throw new Error("Nie znaleziono żądania pobrania treści o podanym identyfikatorze.");
      await db
        .update(schema.messageBodyRequests)
        .set({ status: args.status, updatedAt: new Date() })
        .where(eq(schema.messageBodyRequests.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  markRequestStarted: defineAction({
    description:
      "Marks an on-demand queue entry as started: flips its status from 'oczekuje' (queued) to 'w trakcie' and bumps its updatedAt, so the panel shows „Pobieram…” instead of „W kolejce” and the 10-minute no-change stale clock restarts. kind selects the queue: 'odswiezenie' (refresh requests), 'tresc' (message-body fetches), 'odpowiedz' (replies and new messages), 'usuniecie' (message deletions), 'usprawiedliwienie' (absence excuses). For the on-demand worker tasks and the background monitoring: call this as the FIRST step when work on the entry actually begins. A no-op when the entry already finished or failed.",
    request: z.object({
      kind: z.enum(["odswiezenie", "tresc", "odpowiedz", "usuniecie", "usprawiedliwienie"]),
      id: z.number().int().positive(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      // Flip only a still-pending row; a finished/failed row keeps its
      // final status. Calling this on an already-started row just bumps
      // updatedAt (a heartbeat that restarts the stale clock).
      const flip = async (
        table:
          | typeof schema.refreshRequests
          | typeof schema.messageBodyRequests
          | typeof schema.replyDrafts
          | typeof schema.messageDeleteRequests
          | typeof schema.excuseRequests,
        notFound: string,
      ): Promise<void> => {
        const [row] = await db.select().from(table).where(eq(table.id, args.id));
        if (!row) throw new Error(notFound);
        if (row.status === QUEUED || row.status === STARTED) {
          await db
            .update(table)
            .set({ status: STARTED, updatedAt: now })
            .where(eq(table.id, args.id));
          ctx.invalidateQueries();
        }
      };
      switch (args.kind) {
        case "odswiezenie": {
          await flip(schema.refreshRequests, "Nie znaleziono żądania odświeżenia o podanym identyfikatorze.");
          // Stamp the stage timing for the refresh queue: startedAt is
          // set once, queue time (kolejka) is computed in code here.
          const [r] = await db
            .select()
            .from(schema.refreshRequests)
            .where(eq(schema.refreshRequests.id, args.id));
          if (r && r.status === STARTED && r.startedAt === null) {
            await db
              .update(schema.refreshRequests)
              .set({
                startedAt: now,
                stage: "pobieranie",
                queueMs: Math.max(0, now.getTime() - r.createdAt.getTime()),
                heartbeatAt: now,
                updatedAt: now,
              })
              .where(eq(schema.refreshRequests.id, args.id));
            ctx.invalidateQueries();
          }
          break;
        }
        case "tresc":
          await flip(schema.messageBodyRequests, "Nie znaleziono żądania pobrania treści o podanym identyfikatorze.");
          break;
        case "odpowiedz":
          await flip(schema.replyDrafts, "Nie znaleziono odpowiedzi o podanym identyfikatorze.");
          break;
        case "usuniecie":
          await flip(schema.messageDeleteRequests, "Nie znaleziono żądania usunięcia o podanym identyfikatorze.");
          break;
        case "usprawiedliwienie":
          await flip(schema.excuseRequests, "Nie znaleziono usprawiedliwienia o podanym identyfikatorze.");
          break;
      }
      return { ok: true as const };
    },
  }),
} satisfies ActionsModule;
