// Actions for Bartek's preschool panel.
//
// The panel renders only the last snapshot saved here. Data comes from
// eduVulcan. This artifact never stores a login or password, and the
// pupil key below never leaves the server — it is not part of any request
// the client makes or any response.
//
// On-demand operations are immediate: `requestRefresh`,
// `requestMessageBody`, `createReplyDraft` (the panel's „Wyślij”) and
// `deleteMessage` each queue their row AND instantly start a background
// agent task via `ctx.agent.spawnTask`. That task logs into eduVulcan
// (login from the Secure Vault, existing cloud-browser session, tenant
// katowice — the same route the periodic monitoring uses), does the
// work right away and writes the result back through the save/mark
// actions below (`saveSnapshot`, `saveMessageBody`, `markReplyStatus`,
// `markMessageDeletionStatus`). The panel polls while a request is
// pending, so fresh data and flipped statuses appear on their own once
// saved. The 5-minute periodic monitoring remains only as a fallback
// that drains any queue a spawned task could not finish.
// A refresh fetches HEADERS ONLY: the message list (sender, subject,
// date, read flag) plus the entry/exit register — it never opens a
// message and never fetches a body. Message bodies load on demand ONLY
// when the user clicks the refresh icon in the message view: that click
// queues a per-message body fetch (`requestMessageBody` /
// `saveMessageBody`) for that one message only, which also marks it
// read. Merely opening a message fetches nothing.
// Deletion requests double as tombstones so a deleted message never
// reappears on later snapshot saves.
//
// Refresh queue, in code (not just in task text): one pending refresh
// at a time (single-flight — `requestRefresh` returns the fresh pending
// request and re-starts its task under the same dedupe key instead of
// creating duplicates); explicit states with timestamps (oczekuje →
// w trakcie → wykonane / częściowo / błąd, with created/started/
// fetch-done/finished stamps); stage timings (queue, fetch, save,
// total) computed in code from those stamps and exposed in
// `getSnapshot`; and a hard 90 s fetch limit the code enforces itself —
// past it the request closes as „częściowo” and the sections the task
// already merged via `savePartialSnapshot` are what the panel shows.
// The task reports stages through `markRefreshStage` and keeps itself
// alive with `refreshHeartbeat`, whose answer tells it when to save
// partial results and stop.

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import * as schema from "./schema";

// Server-only identification of Bartek in eduVulcan (tenant: katowice).
// Used solely to verify that a snapshot being saved belongs to this child.
const STUDENT_KEY = "{{KLUCZ_UCZNIA}}";
const TENANT = "katowice";

// A refresh task logs into eduVulcan through the browser session and
// fetches the register plus the message list — that legitimately takes
// several minutes, so the stale threshold must stay well above a normal
// fetch. (At the previous 2 minutes every healthy refresh was branded
// "stuck" mid-flight, and the retry click then cancelled the running
// request and spawned a duplicate task doing the same fetch from
// scratch — the tasks piled up on the one browser session and the panel
// spun forever.) A request still pending after this long is treated as
// genuinely stuck (its task died or never really started): the panel
// flags it as hung, and a new `requestRefresh` click supersedes it with
// a fresh request — a new id means a new dedupe key, so a genuinely new
// task starts instead of the stuck one being single-flighted forever.
const REFRESH_STALE_MS = 10 * 60 * 1000;

// Hard fetch limit for one refresh, enforced BY CODE (not just by the
// task text): once a running refresh's fetch stage (startedAt → now)
// passes 90 s, the code closes the request as „częściowo” (partial) —
// whatever sections the task already merged in via `savePartialSnapshot`
// stay saved, and the panel shows the partial status with the measured
// stage times. The heartbeat/stage actions report `shouldSavePartial`
// so a live task can save its partial results and stop on the limit
// instead of being cut off mid-flight.
const REFRESH_FETCH_LIMIT_MS = 90 * 1000;

function messageKey(sender: string, subject: string, date: string): string {
  return `${sender}|${subject}|${date}`;
}

type RefreshRow = typeof schema.refreshRequests.$inferSelect;

// Stage durations of one refresh, computed in code from its stored
// timestamps: queue (created → started), fetch (started → fetched),
// save (fetched → finished), total (created → finished/now). A stage
// that has not happened yet is null; a stage still running is measured
// up to `nowMs`.
function refreshTimings(row: RefreshRow, nowMs: number) {
  const created = row.createdAt.getTime();
  const started = row.startedAt?.getTime();
  const fetched = row.fetchDoneAt?.getTime();
  const finished = row.finishedAt?.getTime();
  return {
    queueMs:
      started !== undefined
        ? started - created
        : finished !== undefined
          ? finished - created
          : null,
    fetchMs:
      started !== undefined ? (fetched ?? finished ?? nowMs) - started : null,
    saveMs:
      fetched !== undefined && finished !== undefined ? finished - fetched : null,
    totalMs: (finished ?? nowMs) - created,
  };
}

// Code-side enforcement of the 90 s fetch limit: a refresh still in its
// fetch stage past the limit is closed as „częściowo” right here, so the
// partial outcome does not depend on the task remembering to report it.
// Returns the (possibly updated) row.
async function finalizeOverdueRefresh(ctx: Ctx, row: RefreshRow): Promise<RefreshRow> {
  if (
    row.status === "w trakcie" &&
    row.startedAt &&
    Date.now() - row.startedAt.getTime() > REFRESH_FETCH_LIMIT_MS
  ) {
    const now = new Date();
    const db = ctx.db<typeof schema>();
    await db
      .update(schema.refreshRequests)
      .set({ status: "częściowo", finishedAt: now, updatedAt: now })
      .where(eq(schema.refreshRequests.id, row.id));
    return { ...row, status: "częściowo", finishedAt: now, updatedAt: now };
  }
  return row;
}

// --- Immediate on-demand tasks (ctx.agent.spawnTask) ---------------------
// Shared eduVulcan route for every spawned task, mirroring the periodic
// monitoring definition: tenant katowice, login saved in the Secure
// Vault, existing logged-in cloud-browser session (re-login from the
// vault if the session expired — never ask Paweł for the password in
// chat and never store it). Endpoints: uczen.eduvulcan.pl/katowice/api/
// Context, EwidencjaObecnosci; wiadomosci.eduvulcan.pl/katowice/api/
// Skrzynki, Odebrane, WiadomoscSzczegoly — with the page session's
// anti-CSRF headers, exactly as the monitoring does.
const EDU_ROUTE =
  "Droga do eduVulcan (jak monitoring): tenant katowice; użyj istniejącej zalogowanej sesji przeglądarki chmurowej, a gdy wygasła — zaloguj się ponownie loginem eduVulcan z bezpiecznego sejfu (Secure Vault), bez proszenia Pawła o hasło i bez zapisywania hasła. Endpointy: uczen.eduvulcan.pl/katowice/api/Context oraz EwidencjaObecnosci (ewidencja wejść/wyjść Bartka), wiadomosci.eduvulcan.pl/katowice/api/Skrzynki, Odebrane oraz WiadomoscSzczegoly (wiadomości). Nagłówki anty-CSRF jak w sesji strony. Dziecko: Bartek (przedszkole, grupa 6l Zajączki) — wybierz kontekst Bartka, nie Eli ani Zośki.";

// Priority of on-demand work over the routine monitoring. NOTE:
// `ctx.agent.spawnTask` has NO priority option — its options are only
// `expectsAction`, `dedupeKey` and `allowParallel` (checked against the
// SDK types) — so the priority is stated explicitly at the top of every
// on-demand task text instead: the agent handling the task is told to
// serve it immediately, ahead of the periodic monitoring, because there
// is only one browser and an on-demand request must not queue behind
// routine monitoring work.
const PRIORITY_LINE =
  "PRIORYTET: to jest żądanie użytkownika NA ŻĄDANIE — ma pierwszeństwo przed rutynowym monitoringiem. Obsłuż je NATYCHMIAST, nie czekaj na monitoring i nie odkładaj go za zadania monitoringu. Przeglądarka jest jedna, więc to żądanie idzie przed kolejkę monitoringu.";

// Every on-demand task marks its request „w trakcie” as its very first
// step (via `markRequestStarted`), so the panel can tell „W kolejce”
// (queued, task not started yet) apart from „Pobieram z eduVulcan…”
// (task running). Statuses stay: „oczekuje” = queued, „w trakcie” =
// running, then the terminal status of the operation.
function startedStep(kind: string, id: number): string {
  return `0. NA SAMYM STARCIE, zanim zrobisz cokolwiek innego: wywołaj akcję markRequestStarted artefaktu „bartek” z { kind: "${kind}", id: ${id} } — to oznacza żądanie jako „w trakcie”, żeby panel pokazał „Pobieram z eduVulcan…” zamiast „W kolejce”.`;
}

async function spawnRefreshTask(ctx: Ctx, requestId: number): Promise<void> {
  try {
    await ctx.agent.spawnTask(
      [
        `Natychmiastowe odświeżenie panelu Bartka (artefakt „bartek”, żądanie odświeżenia #${requestId}) — użytkownik właśnie kliknął „Odśwież”, wykonaj to TERAZ, nie czekaj na monitoring co 5 min.`,
        PRIORITY_LINE,
        EDU_ROUTE,
        "LIMIT CZASU: pobieranie ma twardy limit 90 sekund, egzekwowany przez kod panelu. Po 90 s od startu kod sam zamknie żądanie jako „częściowo”, więc zapisuj wyniki CZĘŚCIOWO, sekcja po sekcji, od razu po pobraniu każdej z nich (akcja savePartialSnapshot) — nie czekaj z zapisem na komplet danych.",
        "Zrób dokładnie:",
        `0. NA SAMYM STARCIE, zanim zrobisz cokolwiek innego: wywołaj akcję markRefreshStage artefaktu „bartek” z { id: ${requestId}, stage: "start" } — to oznacza żądanie jako „w trakcie” i startuje pomiar czasu pobierania; panel pokaże „Pobieram z eduVulcan…” zamiast „W kolejce”.`,
        `1. Pobierz z eduVulcan ewidencję wejść/wyjść Bartka (EwidencjaObecnosci) — daty, status, godziny przyprowadzenia i odebrania — i OD RAZU zapisz ją częściowo: wywołaj akcję savePartialSnapshot artefaktu „bartek” z { refreshId: ${requestId}, attendance: [...] } (bez pola messages — brakująca sekcja zostanie zachowana z poprzedniej migawki, nic nie zostanie skasowane).`,
        "2. Pobierz listę wiadomości Bartka (Odebrane) — TYLKO NAGŁÓWKI: nadawca, temat, data i status przeczytania każdej wiadomości. NIE otwieraj ŻADNEJ wiadomości i NIE wywołuj WiadomoscSzczegoly dla żadnej z nich: odświeżenie pobiera same nagłówki, a treści pobierają się dopiero, gdy użytkownik kliknie ikonkę odśwież w widoku danej wiadomości (osobne żądanie treści). Otwarcie wiadomości jest wolne i oznacza ją w eduVulcan jako przeczytaną, więc przy odświeżaniu nie wolno otwierać ani nowych, ani starych wiadomości.",
        `3. W trakcie pobierania, co ok. 20 s, wywołuj akcję refreshHeartbeat artefaktu „bartek” z { id: ${requestId} }. Gdy odpowiedź zwróci shouldSavePartial: true (minął limit 90 s), NATYCHMIAST zapisz to, co masz, przez savePartialSnapshot z { refreshId: ${requestId}, final: true, ...pobrane sekcje } i zakończ zadanie — kod oznaczy żądanie jako „częściowo”.`,
        `4. Gdy pobierzesz komplet: wywołaj akcję markRefreshStage artefaktu „bartek” z { id: ${requestId}, stage: "pobrano" } (koniec pomiaru pobierania, start pomiaru zapisu), a potem zapisz wszystko jedną migawką: wywołaj akcję saveSnapshot artefaktu „bartek” z polami attendance (ewidencja) oraz messages (każda wiadomość TYLKO z sender, subject, date, read — bez pola body; treści zapisane wcześniej zostaną zachowane automatycznie). Zapis migawki sam oznacza żądanie odświeżenia jako wykonane i domyka pomiary czasu.`,
        `5. Jeśli pobranie się nie uda (np. nie da się zalogować), wywołaj akcję markRefreshStatus artefaktu „bartek” z { id: ${requestId}, status: "błąd" }.`,
        "Nie wysyłaj Pawłowi żadnych wiadomości na czacie o samym odświeżeniu — panel sam pokaże nowe dane po zapisie migawki.",
      ].join("\n"),
      { expectsAction: "saveSnapshot", dedupeKey: `bartek-refresh-${requestId}` },
    );
  } catch {
    // Spawn failed: the queued request stays pending and the periodic
    // (5 min) monitoring drains it as a fallback.
  }
}

async function spawnBodyTask(
  ctx: Ctx,
  req: { id: number; sender: string; subject: string; date: string },
): Promise<void> {
  try {
    await ctx.agent.spawnTask(
      [
        `Natychmiastowe pobranie treści jednej wiadomości Bartka (artefakt „bartek”, żądanie treści #${req.id}) — użytkownik właśnie kliknął ikonkę odśwież w widoku tej wiadomości, pobierz treść TERAZ, nie czekaj na monitoring co 5 min.`,
        PRIORITY_LINE,
        EDU_ROUTE,
        `Wiadomość: nadawca „${req.sender}”, temat „${req.subject}”, data „${req.date}”.`,
        "Zrób dokładnie:",
        startedStep("tresc", req.id),
        "1. Znajdź tę wiadomość na liście Odebrane w eduVulcan (po nadawcy, temacie i dacie) i otwórz jej szczegóły (WiadomoscSzczegoly), aby pobrać pełną treść. Otwarcie w eduVulcan oznacza ją jako przeczytaną — to zamierzone, bo użytkownik świadomie kliknął ikonkę odśwież w widoku tej wiadomości.",
        "2. Zapisz treść: wywołaj akcję saveMessageBody artefaktu „bartek” z { sender, subject, date } dokładnie jak wyżej oraz body z pobraną treścią.",
        "3. Jeśli wiadomości nie da się odnaleźć albo pobrać, wywołaj saveMessageBody z tymi samymi sender/subject/date, ale bez pola body — to oznacza żądanie jako błąd i panel pokaże ponowienie.",
        "Nie wysyłaj Pawłowi żadnych wiadomości na czacie o tym pobraniu — treść pojawi się sama w otwartym widoku wiadomości po zapisie.",
      ].join("\n"),
      { expectsAction: "saveMessageBody", dedupeKey: `bartek-body-${req.id}` },
    );
  } catch {
    // Fallback: periodic monitoring drains the pending body request.
  }
}

async function spawnReplyTask(
  ctx: Ctx,
  reply: { id: number; sender: string; subject: string; body: string; messageRef: string },
): Promise<void> {
  try {
    await ctx.agent.spawnTask(
      [
        `Natychmiastowa wysyłka odpowiedzi z panelu Bartka (artefakt „bartek”, odpowiedź #${reply.id}) — użytkownik właśnie kliknął „Wyślij”, wyślij TERAZ, nie czekaj na monitoring co 5 min. Kliknięcie „Wyślij” jest całym potwierdzeniem — nie pytaj o dodatkowe potwierdzenie.`,
        PRIORITY_LINE,
        EDU_ROUTE,
        `Odpowiedź do: „${reply.sender}”, temat: „${reply.subject}” (odniesienie do wiadomości: ${reply.messageRef}). Treść odpowiedzi:\n---\n${reply.body}\n---`,
        "Zrób dokładnie:",
        startedStep("odpowiedz", reply.id),
        "1. W eduVulcan otwórz wiadomość, której dotyczy odpowiedź (po nadawcy i temacie), i wyślij odpowiedź o dokładnie powyższej treści przez interfejs wiadomości eduVulcan.",
        "2. Zweryfikuj, że odpowiedź pojawiła się w eduVulcan jako wysłana (folder wysłanych / wątek wiadomości).",
        `3. Oznacz wynik: wywołaj akcję markReplyStatus artefaktu „bartek” z { id: ${reply.id}, status: "wysłana" } po zweryfikowanej wysyłce, albo { id: ${reply.id}, status: "błąd" }, jeśli wysyłka się nie udała.`,
        "Nie wysyłaj Pawłowi osobnej wiadomości na czacie o wysyłce — status „Wysłana” pojawi się sam w panelu (skrzynka Nadawcza i widok wiadomości).",
      ].join("\n"),
      { expectsAction: "markReplyStatus", dedupeKey: `bartek-reply-${reply.id}` },
    );
  } catch {
    // Fallback: periodic monitoring sends pending replies.
  }
}

async function spawnDeletionTask(
  ctx: Ctx,
  del: { id: number; sender: string; subject: string; date: string },
): Promise<void> {
  try {
    await ctx.agent.spawnTask(
      [
        `Natychmiastowe usunięcie wiadomości Bartka w eduVulcan (artefakt „bartek”, żądanie usunięcia #${del.id}) — użytkownik właśnie usunął tę wiadomość w panelu, usuń ją w eduVulcan TERAZ, nie czekaj na monitoring co 5 min. Wiadomość już zniknęła ze skrzynki w panelu i jest w panelowym Koszu.`,
        PRIORITY_LINE,
        EDU_ROUTE,
        `Wiadomość: nadawca „${del.sender}”, temat „${del.subject}”, data „${del.date}”.`,
        "Zrób dokładnie:",
        startedStep("usuniecie", del.id),
        "1. Znajdź tę wiadomość na liście Odebrane w eduVulcan (po nadawcy, temacie i dacie) i usuń ją tam (MoveTrash — przenieś do kosza eduVulcan), tak jak robi to monitoring.",
        `2. Oznacz wynik: wywołaj akcję markMessageDeletionStatus artefaktu „bartek” z { id: ${del.id}, status: "wykonane" } po usunięciu, albo { id: ${del.id}, status: "błąd" }, jeśli usunięcie się nie udało.`,
        "Nie wysyłaj Pawłowi osobnej wiadomości na czacie o usunięciu — status w panelowym Koszu zmieni się sam po oznaczeniu.",
      ].join("\n"),
      { expectsAction: "markMessageDeletionStatus", dedupeKey: `bartek-delete-${del.id}` },
    );
  } catch {
    // Fallback: periodic monitoring performs pending deletions.
  }
}

const attendanceItem = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD"),
  status: z.string().min(1).max(60),
  entryTime: z.string().max(5).nullable().optional(),
  exitTime: z.string().max(5).nullable().optional(),
  note: z.string().max(300).nullable().optional(),
});

const messageItem = z.object({
  sender: z.string().min(1).max(200),
  subject: z.string().min(1).max(300),
  date: z.string().min(1).max(40),
  read: z.boolean().default(false),
  // Optional: a snapshot save may already carry a fetched body; bodies are
  // normally saved separately through `saveMessageBody`.
  body: z.string().max(50000).nullable().optional(),
});

const bodyStatus = z.enum(["oczekuje", "w trakcie", "pobrane", "błąd"]);
const refreshStatus = z.enum(["oczekuje", "w trakcie", "wykonane", "częściowo", "błąd"]);
// Where an on-demand request is in its life: „kolejka” = queued, its task
// has not started yet; „pobieranie” = the task started and is working.
const refreshPhase = z.enum(["kolejka", "pobieranie"]);

// Stage durations of the latest refresh, computed in code from its
// stored timestamps (see refreshTimings). Null = stage has not run yet.
const refreshTimingsOut = z.object({
  queueMs: z.number().nullable(),
  fetchMs: z.number().nullable(),
  saveMs: z.number().nullable(),
  totalMs: z.number(),
});

// Answer of the stage/heartbeat reports: the request's current status,
// how long its fetch stage has been running, and whether the code's
// 90 s fetch limit says the task must save partial results and stop.
const refreshStageResponse = z.object({
  ok: z.literal(true),
  status: refreshStatus,
  fetchElapsedMs: z.number().nullable(),
  shouldSavePartial: z.boolean(),
  timings: refreshTimingsOut,
});

const snapshotResponse = z.object({
  hasSnapshot: z.boolean(),
  fetchedAt: z.string().nullable(),
  // True while an on-demand refresh is queued or running.
  refreshPending: z.boolean(),
  // „kolejka” while the refresh task has not started yet, „pobieranie”
  // once it is running; null when no refresh is pending.
  refreshPhase: refreshPhase.nullable(),
  // True when the pending refresh is older than REFRESH_STALE_MS — its
  // task is presumed stuck, so the panel offers a retry instead of
  // blocking on it.
  refreshStale: z.boolean(),
  // When the latest refresh was requested (ISO), null if never.
  refreshRequestedAt: z.string().nullable(),
  // Terminal-or-current status of the latest refresh request, including
  // „częściowo” (fetch limit hit, partial data saved) and „błąd”; null
  // when no refresh was ever requested.
  refreshStatus: refreshStatus.nullable(),
  // When the latest refresh finished (ISO), null while it still runs or
  // when no refresh was ever requested.
  refreshFinishedAt: z.string().nullable(),
  // Measured stage durations of the latest refresh (queue/fetch/save/
  // total), computed in code; null when no refresh was ever requested.
  refreshTimings: refreshTimingsOut.nullable(),
  attendance: z.array(
    z.object({
      date: z.string(),
      status: z.string(),
      entryTime: z.string().nullable(),
      exitTime: z.string().nullable(),
      note: z.string().nullable(),
    }),
  ),
  messages: z.array(
    z.object({
      sender: z.string(),
      subject: z.string(),
      date: z.string(),
      read: z.boolean(),
      body: z.string().nullable(),
      // Null when no body fetch was ever requested for this message.
      bodyStatus: bodyStatus.nullable(),
    }),
  ),
  unreadCount: z.number(),
});

const okResponse = z.object({ ok: z.literal(true) });
const createdResponse = z.object({ ok: z.literal(true), id: z.number() });
const requestBodyResponse = z.object({ ok: z.literal(true), status: bodyStatus });
const requestRefreshResponse = z.object({
  ok: z.literal(true),
  status: refreshStatus,
  requestedAt: z.string(),
});

const refreshRequestOut = z.object({
  id: z.number(),
  status: refreshStatus,
  createdAt: z.string(),
});

const listPendingRefreshRequestsResponse = z.object({
  requests: z.array(refreshRequestOut),
});

// Outbox (replies). Items are only queued in the panel; the background
// monitoring sends them through the logged-in eduVulcan session after the
// user's confirmation and reports the outcome back here.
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

const listOutboxResponse = z.object({ replies: z.array(replyDraftOut) });
const listPendingRepliesResponse = z.object({ replies: z.array(replyDraftOut) });

type ReplyRow = typeof schema.replyDrafts.$inferSelect;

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

const bodyRequestOut = z.object({
  id: z.number(),
  messageRef: z.string(),
  sender: z.string(),
  subject: z.string(),
  date: z.string(),
  createdAt: z.string(),
});

const listPendingBodyRequestsResponse = z.object({
  requests: z.array(bodyRequestOut),
});

// Message deletions. Deleting in the panel removes the message from the
// snapshot immediately and queues the deletion for the monitoring, which
// deletes the message in eduVulcan as well.
const deletionStatus = z.enum(["oczekuje", "w trakcie", "wykonane", "błąd"]);

const deletionRequestOut = z.object({
  id: z.number(),
  messageRef: z.string(),
  sender: z.string(),
  subject: z.string(),
  date: z.string(),
  createdAt: z.string(),
});

const listPendingDeletionsResponse = z.object({
  requests: z.array(deletionRequestOut),
});

// Trash (Kosz): deleted messages stay visible in the panel with the
// deletion status in eduVulcan and their body, if it had been fetched.
const trashItemOut = z.object({
  id: z.number(),
  sender: z.string(),
  subject: z.string(),
  date: z.string(),
  read: z.boolean(),
  body: z.string().nullable(),
  status: deletionStatus,
  deletedAt: z.string(),
});

const listTrashResponse = z.object({ messages: z.array(trashItemOut) });

const snapshotSaveRequest = z.object({
  studentKey: z.string().optional(),
  fetchedAt: z.string().datetime().optional(),
  attendance: z.array(attendanceItem).max(200).optional(),
  messages: z.array(messageItem).max(200).optional(),
});

const snapshotSaveResponse = z.object({
  ok: z.literal(true),
  fetchedAt: z.string(),
  attendanceCount: z.number(),
  messageCount: z.number(),
  newMessages: z.array(z.string()),
  newAttendanceDates: z.array(z.string()),
});

const snapshotSavePartialRequest = snapshotSaveRequest.extend({
  // The refresh this partial save belongs to (its stage timings and
  // status are updated accordingly). Optional for monitoring saves.
  refreshId: z.number().int().positive().optional(),
  // True when the task will fetch no more for this refresh (e.g. the
  // 90 s fetch limit hit): the refresh is then closed as „częściowo”.
  final: z.boolean().default(false),
});

const snapshotSavePartialResponse = snapshotSaveResponse.extend({
  partial: z.literal(true),
});

type SnapshotSaveMode =
  | { kind: "full" }
  | { kind: "partial"; refreshId?: number; final: boolean };

// Shared snapshot writer behind `saveSnapshot` (full) and
// `savePartialSnapshot` (partial). The section merge is identical in
// both: a provided list replaces its section, a section omitted from
// the payload is carried over from the previous snapshot (never wiped),
// already-fetched bodies and panel read marks survive, and messages the
// user deleted in the panel stay deleted. The modes differ only in how
// the refresh request is closed: a full save completes it („wykonane”,
// closing the save-stage timing); a partial save leaves it running —
// unless it is `final`, which closes it as „częściowo”. The code-side
// 90 s fetch limit (finalizeOverdueRefresh) closes it the same way when
// the task never reports back.
async function applySnapshotSave(
  ctx: Ctx,
  args: z.infer<typeof snapshotSaveRequest>,
  mode: SnapshotSaveMode,
): Promise<z.infer<typeof snapshotSaveResponse>> {
  if (args.studentKey !== undefined && args.studentKey !== STUDENT_KEY) {
    throw new Error(`Snapshot does not belong to this pupil (tenant ${TENANT}).`);
  }
  const db = ctx.db<typeof schema>();

  // Load the previous snapshot's sections. A section the caller omits
  // (attendance and messages are fetched in separate passes) is carried
  // over from the previous snapshot, not replaced with empty.
  const [prev] = await db
    .select()
    .from(schema.snapshots)
    .orderBy(desc(schema.snapshots.id))
    .limit(1);
  const prevMsgs = prev
    ? await db.select().from(schema.messages).where(eq(schema.messages.snapshotId, prev.id))
    : [];
  const prevAtt = prev
    ? await db
        .select()
        .from(schema.attendanceEntries)
        .where(eq(schema.attendanceEntries.snapshotId, prev.id))
    : [];

  const attendance = args.attendance ?? prevAtt;
  // A list-view refresh carries no bodies; keep any body already fetched
  // on demand for the same message instead of wiping it. A message the
  // user already opened in the panel stays marked read even if the
  // register list still reports it unread (the body fetch that marks it
  // read in eduVulcan may not have happened yet).
  const prevBodyByKey = new Map(
    prevMsgs
      .filter((m) => m.body)
      .map((m) => [messageKey(m.sender, m.subject, m.date), m.body] as const),
  );
  const prevReadByKey = new Map(
    prevMsgs.map((m) => [messageKey(m.sender, m.subject, m.date), m.read] as const),
  );
  // Messages the user deleted in the panel must never come back: drop
  // any message with a pending or completed deletion request, even if
  // the register list still contains it (the monitoring may not have
  // deleted it in eduVulcan yet).
  const deletionRows = await db.select().from(schema.messageDeleteRequests);
  const deletedRefs = new Set(
    deletionRows
      .filter(
        (r) => r.status === "oczekuje" || r.status === "w trakcie" || r.status === "wykonane",
      )
      .map((r) => r.messageRef),
  );
  const rawMessages = args.messages ?? prevMsgs;
  const messages = rawMessages
    .filter((m) => !deletedRefs.has(messageKey(m.sender, m.subject, m.date)))
    .map((m) => {
      const key = messageKey(m.sender, m.subject, m.date);
      return {
        sender: m.sender,
        subject: m.subject,
        date: m.date,
        read: m.read || (prevReadByKey.get(key) ?? false),
        body: m.body ?? prevBodyByKey.get(key) ?? null,
      };
    });

  // Diff the effective sections against the previous snapshot.
  const prevKeys = new Set(prevMsgs.map((m) => messageKey(m.sender, m.subject, m.date)));
  const newMessages = messages
    .filter((m) => !prevKeys.has(messageKey(m.sender, m.subject, m.date)))
    .map((m) => m.subject);
  const prevDates = new Set(prevAtt.map((a) => a.date));
  const newAttendanceDates = attendance.filter((a) => !prevDates.has(a.date)).map((a) => a.date);

  const fetchedAt = args.fetchedAt ? new Date(args.fetchedAt) : new Date();
  const [inserted] = await db
    .insert(schema.snapshots)
    .values({ fetchedAt })
    .returning();
  if (!inserted) throw new Error("saveSnapshot: insert returned no rows");

  const statements: BatchItem<"sqlite">[] = [];
  if (prev) {
    statements.push(db.delete(schema.attendanceEntries).where(eq(schema.attendanceEntries.snapshotId, prev.id)));
    statements.push(db.delete(schema.messages).where(eq(schema.messages.snapshotId, prev.id)));
    statements.push(db.delete(schema.snapshots).where(eq(schema.snapshots.id, prev.id)));
  }
  if (attendance.length) {
    statements.push(
      db.insert(schema.attendanceEntries).values(
        attendance.map((a) => ({
          snapshotId: inserted.id,
          date: a.date,
          status: a.status,
          entryTime: a.entryTime ?? null,
          exitTime: a.exitTime ?? null,
          note: a.note ?? null,
        })),
      ),
    );
  }
  if (messages.length) {
    statements.push(
      db.insert(schema.messages).values(
        messages.map((m) => ({
          snapshotId: inserted.id,
          sender: m.sender,
          subject: m.subject,
          date: m.date,
          read: m.read,
          body: m.body,
        })),
      ),
    );
  }
  const [first, ...rest] = statements;
  if (first) await db.batch([first, ...rest]);

  const now = new Date();
  if (mode.kind === "full") {
    // A fresh full snapshot satisfies any queued, running or
    // limit-closed („częściowo”) on-demand refresh.
    await db
      .update(schema.refreshRequests)
      .set({ status: "wykonane", finishedAt: now, updatedAt: now })
      .where(inArray(schema.refreshRequests.status, ["oczekuje", "w trakcie", "częściowo"]));
  } else if (mode.final) {
    // Final partial save: the refresh will bring no more data, so close
    // it as „częściowo” with the sections merged above.
    await db
      .update(schema.refreshRequests)
      .set({ status: "częściowo", finishedAt: now, updatedAt: now })
      .where(
        mode.refreshId !== undefined
          ? and(
              eq(schema.refreshRequests.id, mode.refreshId),
              inArray(schema.refreshRequests.status, ["oczekuje", "w trakcie"]),
            )
          : inArray(schema.refreshRequests.status, ["oczekuje", "w trakcie"]),
      );
  } else if (mode.refreshId !== undefined) {
    // Non-final partial save: the refresh keeps running; the save just
    // proves the task is alive.
    await db
      .update(schema.refreshRequests)
      .set({ lastHeartbeatAt: now, updatedAt: now })
      .where(
        and(
          eq(schema.refreshRequests.id, mode.refreshId),
          inArray(schema.refreshRequests.status, ["oczekuje", "w trakcie"]),
        ),
      );
  }

  // Bodies saved with the snapshot also satisfy any still-pending
  // per-message body requests for those messages.
  const bodiedKeys = messages
    .filter((m) => m.body)
    .map((m) => messageKey(m.sender, m.subject, m.date));
  for (const key of bodiedKeys) {
    await db
      .update(schema.messageBodyRequests)
      .set({ status: "pobrane", updatedAt: new Date() })
      .where(
        and(
          eq(schema.messageBodyRequests.messageRef, key),
          inArray(schema.messageBodyRequests.status, ["oczekuje", "w trakcie"]),
        ),
      );
  }

  ctx.invalidateQueries();
  return {
    ok: true as const,
    fetchedAt: fetchedAt.toISOString(),
    attendanceCount: attendance.length,
    messageCount: messages.length,
    newMessages,
    newAttendanceDates,
  };
}

export const Actions = {
  getSnapshot: defineAction({
    description:
      "Returns Bartek's last saved eduVulcan snapshot: entry/exit attendance entries and the message list (with message body once fetched on demand, plus the body-fetch status), when it was fetched, and whether an on-demand refresh is currently queued. hasSnapshot is false before the first save.",
    request: z.object({}),
    response: snapshotResponse,
    async handler(ctx): Promise<z.infer<typeof snapshotResponse>> {
      const db = ctx.db<typeof schema>();
      const refreshRows = await db
        .select()
        .from(schema.refreshRequests)
        .orderBy(desc(schema.refreshRequests.id))
        .limit(1);
      // Enforce the 90 s fetch limit in code before reporting anything:
      // an overdue running refresh is closed as „częściowo” here.
      const latestRefresh = refreshRows[0]
        ? await finalizeOverdueRefresh(ctx, refreshRows[0])
        : undefined;
      const refreshPhaseValue: z.infer<typeof refreshPhase> | null =
        latestRefresh?.status === "w trakcie"
          ? "pobieranie"
          : latestRefresh?.status === "oczekuje"
            ? "kolejka"
            : null;
      const refreshPending = refreshPhaseValue !== null;
      const refreshStale =
        refreshPending &&
        latestRefresh !== undefined &&
        Date.now() - latestRefresh.createdAt.getTime() > REFRESH_STALE_MS;
      const refreshRequestedAt = latestRefresh ? latestRefresh.createdAt.toISOString() : null;
      const refreshStatusOut = latestRefresh
        ? refreshStatus.parse(latestRefresh.status)
        : null;
      const refreshFinishedAt = latestRefresh?.finishedAt
        ? latestRefresh.finishedAt.toISOString()
        : null;
      const refreshTimingsValue = latestRefresh
        ? refreshTimings(latestRefresh, Date.now())
        : null;
      const [latest] = await db
        .select()
        .from(schema.snapshots)
        .orderBy(desc(schema.snapshots.id))
        .limit(1);
      if (!latest) {
        return {
          hasSnapshot: false,
          fetchedAt: null,
          refreshPending,
          refreshPhase: refreshPhaseValue,
          refreshStale,
          refreshRequestedAt,
          refreshStatus: refreshStatusOut,
          refreshFinishedAt,
          refreshTimings: refreshTimingsValue,
          attendance: [],
          messages: [],
          unreadCount: 0,
        };
      }
      const attendance = await db
        .select()
        .from(schema.attendanceEntries)
        .where(eq(schema.attendanceEntries.snapshotId, latest.id))
        .orderBy(desc(schema.attendanceEntries.date));
      const msgs = await db
        .select()
        .from(schema.messages)
        .where(eq(schema.messages.snapshotId, latest.id))
        .orderBy(asc(schema.messages.id));
      // Latest body-fetch request per message, so the panel can show
      // whether a body is on its way.
      const requests = await db
        .select()
        .from(schema.messageBodyRequests)
        .orderBy(asc(schema.messageBodyRequests.id));
      const statusByRef = new Map<string, z.infer<typeof bodyStatus>>();
      for (const r of requests) {
        const parsed = bodyStatus.safeParse(r.status);
        if (parsed.success) statusByRef.set(r.messageRef, parsed.data);
      }
      const messages = msgs.map((m) => {
        const ref = messageKey(m.sender, m.subject, m.date);
        return {
          sender: m.sender,
          subject: m.subject,
          date: m.date,
          read: m.read,
          body: m.body,
          bodyStatus: m.body ? ("pobrane" as const) : (statusByRef.get(ref) ?? null),
        };
      });
      return {
        hasSnapshot: true,
        fetchedAt: latest.fetchedAt.toISOString(),
        refreshPending,
        refreshPhase: refreshPhaseValue,
        refreshStale,
        refreshRequestedAt,
        refreshStatus: refreshStatusOut,
        refreshFinishedAt,
        refreshTimings: refreshTimingsValue,
        attendance: attendance.map((a) => ({
          date: a.date,
          status: a.status,
          entryTime: a.entryTime,
          exitTime: a.exitTime,
          note: a.note,
        })),
        messages,
        unreadCount: messages.filter((m) => !m.read).length,
      };
    },
  }),

  saveSnapshot: defineAction({
    description:
      "Saves a fresh, complete eduVulcan snapshot for Bartek and reports what is new compared with the previous snapshot so monitoring can detect changes. Attendance and messages are fetched separately: whichever list is provided replaces that section, and a section that is omitted is carried over unchanged from the previous snapshot instead of being wiped. Already-fetched message bodies and panel read marks are preserved across saves. Saving a full snapshot also completes any pending on-demand refresh requests (status 'wykonane', save-stage timing closed). Message items normally carry no body — a refresh fetches headers only and bodies load on demand via saveMessageBody — but a body carried in the payload is stored as-is, and saving a body also completes any pending per-message body request for that message.",
    request: snapshotSaveRequest,
    response: snapshotSaveResponse,
    async handler(ctx, args): Promise<z.infer<typeof snapshotSaveResponse>> {
      return applySnapshotSave(ctx, args, { kind: "full" });
    },
  }),

  savePartialSnapshot: defineAction({
    description:
      "Saves a PARTIAL eduVulcan snapshot for Bartek mid-refresh: whichever section list is provided replaces that section, and a section that is omitted is carried over unchanged from the previous snapshot — a partial save never wipes the other section. Used by the refresh task to persist each section as soon as it is fetched, so when the code-enforced 90 s fetch limit closes the refresh as 'częściowo', everything fetched so far is already in the panel. With final: true the refresh (refreshId, or all pending ones) is closed as 'częściowo'; without it the refresh stays running. Bodies and panel read marks are preserved exactly like in saveSnapshot.",
    request: snapshotSavePartialRequest,
    response: snapshotSavePartialResponse,
    async handler(ctx, args): Promise<z.infer<typeof snapshotSavePartialResponse>> {
      const result = await applySnapshotSave(ctx, args, {
        kind: "partial",
        refreshId: args.refreshId,
        final: args.final,
      });
      return { ...result, partial: true as const };
    },
  }),
  requestRefresh: defineAction({
    description:
      "Starts an on-demand refresh of Bartek's panel data IMMEDIATELY: queues the refresh request and instantly spawns a background agent task (ctx.agent.spawnTask) that fetches from eduVulcan the entry/exit register plus the message list — HEADERS ONLY (sender, subject, date, read flag); a refresh never opens a message and never fetches bodies, which load on demand via requestMessageBody only when the user clicks the refresh icon in a message's view — and saves it via saveSnapshot — no waiting for the periodic monitoring. A fresh pending request is returned as-is and its task is (re)started single-flight by dedupe key. A STALE pending request (older than ~10 minutes — well above a normal fetch — its task presumed stuck) is unlocked instead: it is marked failed ('błąd') and replaced by a brand-new request with a new dedupe key, so a retry click always starts a genuinely new task. A pending request younger than that is NEVER superseded: extra clicks just re-start its task single-flight, so one click fetches and finishes on its own without duplicate tasks piling up. If spawning fails, the queued request remains for the periodic monitoring fallback (listPendingRefreshRequests).",
    request: z.object({}),
    response: requestRefreshResponse,
    async handler(ctx): Promise<z.infer<typeof requestRefreshResponse>> {
      const db = ctx.db<typeof schema>();
      const pendings = await db
        .select()
        .from(schema.refreshRequests)
        .where(inArray(schema.refreshRequests.status, ["oczekuje", "w trakcie"]))
        .orderBy(asc(schema.refreshRequests.id));
      const now = new Date();
      const fresh = pendings.find(
        (r) => now.getTime() - r.createdAt.getTime() <= REFRESH_STALE_MS,
      );
      // Unlock stuck requests: any pending request that is not the fresh
      // one is marked failed so it stops blocking the panel, and the
      // retry below proceeds with a new request.
      for (const r of pendings) {
        if (fresh && r.id === fresh.id) continue;
        await db
          .update(schema.refreshRequests)
          .set({ status: "błąd", finishedAt: now, updatedAt: now })
          .where(eq(schema.refreshRequests.id, r.id));
      }
      if (fresh) {
        // Still (re)start the immediate task: dedupe makes this
        // single-flight, so a request queued earlier without a running
        // task (e.g. spawn failed) gets its task now.
        await spawnRefreshTask(ctx, fresh.id);
        ctx.invalidateQueries();
        return {
          ok: true as const,
          status: refreshStatus.parse(fresh.status),
          requestedAt: fresh.createdAt.toISOString(),
        };
      }
      const [row] = await db
        .insert(schema.refreshRequests)
        .values({ status: "oczekuje", createdAt: now, updatedAt: now })
        .returning();
      if (!row) throw new Error("Nie udało się zapisać żądania odświeżenia.");
      await spawnRefreshTask(ctx, row.id);
      ctx.invalidateQueries();
      return { ok: true as const, status: "oczekuje" as const, requestedAt: now.toISOString() };
    },
  }),

  listPendingRefreshRequests: defineAction({
    description:
      "Returns on-demand refresh requests still waiting (status 'oczekuje') or already being fetched by their on-demand task (status 'w trakcie'), oldest first. For the background monitoring fallback, which fetches fresh data from eduVulcan — the entry/exit register and the message list, HEADERS ONLY (never message bodies; those load on demand when a message is opened) — and saves it via saveSnapshot (saving completes the requests; markRefreshStatus can also report failure).",
    request: z.object({}),
    response: listPendingRefreshRequestsResponse,
    async handler(ctx): Promise<z.infer<typeof listPendingRefreshRequestsResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.refreshRequests)
        .where(inArray(schema.refreshRequests.status, ["oczekuje", "w trakcie"]))
        .orderBy(asc(schema.refreshRequests.createdAt), asc(schema.refreshRequests.id));
      return {
        requests: rows.map((r) => ({
          id: r.id,
          status: refreshStatus.parse(r.status),
          createdAt: r.createdAt.toISOString(),
        })),
      };
    },
  }),

  markRefreshStatus: defineAction({
    description:
      "Marks an on-demand refresh request as completed ('wykonane'), partial ('częściowo' — the fetch hit the 90 s limit and only the sections already saved via savePartialSnapshot count) or failed ('błąd') after the monitoring attempted to fetch fresh data from eduVulcan, closing its stage timings with a finish timestamp. For the background monitoring; a successful saveSnapshot already completes pending requests.",
    request: z.object({
      id: z.number().int().positive(),
      status: z.enum(["wykonane", "częściowo", "błąd"]),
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
        .set({ status: args.status, finishedAt: now, updatedAt: now })
        .where(eq(schema.refreshRequests.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  markRefreshStage: defineAction({
    description:
      "Reports a stage transition of an on-demand refresh request, stamping the stage timestamps the code measures timings from. stage 'start': the task began — a queued ('oczekuje') request flips to 'w trakcie' and its fetch timer starts (the panel switches from „W kolejce” to „Pobieram z eduVulcan…”). stage 'pobrano': fetching from eduVulcan finished, saving begins — the fetch timer stops and the save timer starts. Returns the request's status, the fetch stage's elapsed time and shouldSavePartial: when the code's 90 s fetch limit has passed, the request is closed as 'częściowo' by the code itself and the task must save what it has via savePartialSnapshot (final: true) and stop. Called by the spawned refresh task; the older markRequestStarted(kind 'odswiezenie') remains as an equivalent of stage 'start'.",
    request: z.object({
      id: z.number().int().positive(),
      stage: z.enum(["start", "pobrano"]),
    }),
    response: refreshStageResponse,
    async handler(ctx, args): Promise<z.infer<typeof refreshStageResponse>> {
      const db = ctx.db<typeof schema>();
      const [found] = await db
        .select()
        .from(schema.refreshRequests)
        .where(eq(schema.refreshRequests.id, args.id));
      if (!found) throw new Error("Nie znaleziono żądania odświeżenia o podanym identyfikatorze.");
      const now = new Date();
      let row = found;
      if (args.stage === "start") {
        if (row.status === "oczekuje") {
          await db
            .update(schema.refreshRequests)
            .set({ status: "w trakcie", startedAt: now, lastHeartbeatAt: now, updatedAt: now })
            .where(eq(schema.refreshRequests.id, args.id));
          row = { ...row, status: "w trakcie", startedAt: now, lastHeartbeatAt: now, updatedAt: now };
        } else if (row.status === "w trakcie") {
          await db
            .update(schema.refreshRequests)
            .set({ lastHeartbeatAt: now, updatedAt: now })
            .where(eq(schema.refreshRequests.id, args.id));
          row = { ...row, lastHeartbeatAt: now, updatedAt: now };
        }
      } else if (row.status === "w trakcie" && !row.fetchDoneAt) {
        await db
          .update(schema.refreshRequests)
          .set({ fetchDoneAt: now, lastHeartbeatAt: now, updatedAt: now })
          .where(eq(schema.refreshRequests.id, args.id));
        row = { ...row, fetchDoneAt: now, lastHeartbeatAt: now, updatedAt: now };
      }
      // The 90 s fetch limit is enforced by code, here too: past it the
      // request closes as „częściowo” and the task is told to save its
      // partial results and stop.
      row = await finalizeOverdueRefresh(ctx, row);
      const fetchElapsedMs = row.startedAt
        ? (row.fetchDoneAt ?? row.finishedAt ?? now).getTime() - row.startedAt.getTime()
        : null;
      ctx.invalidateQueries();
      return {
        ok: true as const,
        status: refreshStatus.parse(row.status),
        fetchElapsedMs,
        shouldSavePartial: row.status === "częściowo",
        timings: refreshTimings(row, now.getTime()),
      };
    },
  }),

  refreshHeartbeat: defineAction({
    description:
      "Heartbeat of a running on-demand refresh: the refresh task calls it every ~20 s while fetching from eduVulcan. It stamps the request's last-heartbeat time and returns the fetch stage's elapsed time plus shouldSavePartial — once the code's 90 s fetch limit passes, the code closes the request as 'częściowo' itself and answers shouldSavePartial: true, meaning the task must immediately save whatever sections it already fetched via savePartialSnapshot (final: true) and stop fetching.",
    request: z.object({ id: z.number().int().positive() }),
    response: refreshStageResponse,
    async handler(ctx, args): Promise<z.infer<typeof refreshStageResponse>> {
      const db = ctx.db<typeof schema>();
      const [found] = await db
        .select()
        .from(schema.refreshRequests)
        .where(eq(schema.refreshRequests.id, args.id));
      if (!found) throw new Error("Nie znaleziono żądania odświeżenia o podanym identyfikatorze.");
      const now = new Date();
      let row = found;
      if (row.status === "oczekuje" || row.status === "w trakcie") {
        await db
          .update(schema.refreshRequests)
          .set({ lastHeartbeatAt: now, updatedAt: now })
          .where(eq(schema.refreshRequests.id, args.id));
        row = { ...row, lastHeartbeatAt: now, updatedAt: now };
      }
      row = await finalizeOverdueRefresh(ctx, row);
      const fetchElapsedMs = row.startedAt
        ? (row.fetchDoneAt ?? row.finishedAt ?? now).getTime() - row.startedAt.getTime()
        : null;
      ctx.invalidateQueries();
      return {
        ok: true as const,
        status: refreshStatus.parse(row.status),
        fetchElapsedMs,
        shouldSavePartial: row.status === "częściowo",
        timings: refreshTimings(row, now.getTime()),
      };
    },
  }),

  markRequestStarted: defineAction({
    description:
      "Marks an on-demand request as started ('w trakcie'): kind 'odswiezenie' = a refresh request, 'tresc' = a message-body request, 'odpowiedz' = an outbox reply, 'usuniecie' = a message deletion. Called by the spawned on-demand task as its very first step, so the panel can show „W kolejce” while a request still waits and „Pobieram z eduVulcan…” once its task is running. Only a still-queued ('oczekuje') request flips; anything else is a no-op that still returns ok.",
    request: z.object({
      kind: z.enum(["odswiezenie", "tresc", "odpowiedz", "usuniecie"]),
      id: z.number().int().positive(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      if (args.kind === "odswiezenie") {
        // Same as markRefreshStage "start": flipping to „w trakcie”
        // also starts the fetch-stage timer the code measures.
        await db
          .update(schema.refreshRequests)
          .set({ status: "w trakcie", startedAt: now, lastHeartbeatAt: now, updatedAt: now })
          .where(
            and(eq(schema.refreshRequests.id, args.id), eq(schema.refreshRequests.status, "oczekuje")),
          );
      } else if (args.kind === "tresc") {
        await db
          .update(schema.messageBodyRequests)
          .set({ status: "w trakcie", updatedAt: now })
          .where(
            and(
              eq(schema.messageBodyRequests.id, args.id),
              eq(schema.messageBodyRequests.status, "oczekuje"),
            ),
          );
      } else if (args.kind === "odpowiedz") {
        await db
          .update(schema.replyDrafts)
          .set({ status: "w trakcie", updatedAt: now })
          .where(and(eq(schema.replyDrafts.id, args.id), eq(schema.replyDrafts.status, "oczekuje")));
      } else {
        await db
          .update(schema.messageDeleteRequests)
          .set({ status: "w trakcie", updatedAt: now })
          .where(
            and(
              eq(schema.messageDeleteRequests.id, args.id),
              eq(schema.messageDeleteRequests.status, "oczekuje"),
            ),
          );
      }
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  markMessageRead: defineAction({
    description:
      "Marks one message in Bartek's current snapshot as read in the panel. Called when the user opens the message: opening it in eduVulcan (the queued body fetch) marks it read in the register too, so the panel reflects that immediately.",
    request: z.object({
      sender: z.string().trim().min(1).max(200),
      subject: z.string().trim().min(1).max(300),
      date: z.string().trim().min(1).max(40),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const ref = messageKey(args.sender, args.subject, args.date);
      const [latest] = await db
        .select()
        .from(schema.snapshots)
        .orderBy(desc(schema.snapshots.id))
        .limit(1);
      if (!latest) throw new Error("Brak zapisanej migawki danych.");
      const msgs = await db
        .select()
        .from(schema.messages)
        .where(eq(schema.messages.snapshotId, latest.id));
      const msg = msgs.find((m) => messageKey(m.sender, m.subject, m.date) === ref);
      if (!msg) throw new Error("Nie znaleziono tej wiadomości w bieżącej migawce.");
      if (!msg.read) {
        await db
          .update(schema.messages)
          .set({ read: true })
          .where(eq(schema.messages.id, msg.id));
        ctx.invalidateQueries();
      }
      return { ok: true as const };
    },
  }),

  requestMessageBody: defineAction({
    description:
      "Queues an on-demand fetch of one message's body from Bartek's snapshot, marks the message read in the panel and IMMEDIATELY spawns a background agent task that opens the message in eduVulcan (marking it read there too) and saves the body via saveMessageBody — no waiting for the periodic monitoring. Called ONLY when the user clicks the refresh icon (or the „Pobierz treść” / „Ponów pobieranie” button) in the message view — opening a message alone never calls it. Idempotent: an already-pending request is returned as-is (its task is single-flight by dedupe key), and a message whose body is stored reports 'pobrane'.",
    request: z.object({
      sender: z.string().trim().min(1).max(200),
      subject: z.string().trim().min(1).max(300),
      date: z.string().trim().min(1).max(40),
    }),
    response: requestBodyResponse,
    async handler(ctx, args): Promise<z.infer<typeof requestBodyResponse>> {
      const db = ctx.db<typeof schema>();
      const ref = messageKey(args.sender, args.subject, args.date);
      const [latest] = await db
        .select()
        .from(schema.snapshots)
        .orderBy(desc(schema.snapshots.id))
        .limit(1);
      if (!latest) throw new Error("Brak zapisanej migawki danych.");
      const msgs = await db
        .select()
        .from(schema.messages)
        .where(eq(schema.messages.snapshotId, latest.id));
      const msg = msgs.find((m) => messageKey(m.sender, m.subject, m.date) === ref);
      if (!msg) throw new Error("Nie znaleziono tej wiadomości w bieżącej migawce.");
      // Opening the message in the panel marks it read right away: the
      // queued fetch opens it in eduVulcan, which marks it read there too.
      if (!msg.read) {
        await db
          .update(schema.messages)
          .set({ read: true })
          .where(eq(schema.messages.id, msg.id));
      }
      if (msg.body) {
        ctx.invalidateQueries();
        return { ok: true as const, status: "pobrane" as const };
      }

      const existing = await db
        .select()
        .from(schema.messageBodyRequests)
        .where(eq(schema.messageBodyRequests.messageRef, ref))
        .orderBy(desc(schema.messageBodyRequests.id));
      const now = new Date();
      const pending = existing.find((r) => r.status === "oczekuje" || r.status === "w trakcie");
      if (pending) {
        await spawnBodyTask(ctx, {
          id: pending.id,
          sender: args.sender,
          subject: args.subject,
          date: args.date,
        });
        ctx.invalidateQueries();
        return { ok: true as const, status: bodyStatus.parse(pending.status) };
      }
      const failed = existing.find((r) => r.status === "błąd");
      if (failed) {
        // A fresh click after a failed fetch re-queues the request.
        await db
          .update(schema.messageBodyRequests)
          .set({ status: "oczekuje", updatedAt: now })
          .where(eq(schema.messageBodyRequests.id, failed.id));
        await spawnBodyTask(ctx, {
          id: failed.id,
          sender: args.sender,
          subject: args.subject,
          date: args.date,
        });
      } else {
        const [inserted] = await db
          .insert(schema.messageBodyRequests)
          .values({
            messageRef: ref,
            sender: args.sender,
            subject: args.subject,
            date: args.date,
            status: "oczekuje",
            createdAt: now,
            updatedAt: now,
          })
          .returning({ id: schema.messageBodyRequests.id });
        if (inserted) {
          await spawnBodyTask(ctx, {
            id: inserted.id,
            sender: args.sender,
            subject: args.subject,
            date: args.date,
          });
        }
      }
      ctx.invalidateQueries();
      return { ok: true as const, status: "oczekuje" as const };
    },
  }),

  listPendingBodyRequests: defineAction({
    description:
      "Returns message-body fetch requests still waiting (status 'oczekuje') or already being fetched by their on-demand task (status 'w trakcie'), oldest first. For the background monitoring fallback, which opens each message in its logged-in eduVulcan session and saves the body via saveMessageBody.",
    request: z.object({}),
    response: listPendingBodyRequestsResponse,
    async handler(ctx): Promise<z.infer<typeof listPendingBodyRequestsResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.messageBodyRequests)
        .where(inArray(schema.messageBodyRequests.status, ["oczekuje", "w trakcie"]))
        .orderBy(asc(schema.messageBodyRequests.createdAt), asc(schema.messageBodyRequests.id));
      return {
        requests: rows.map((r) => ({
          id: r.id,
          messageRef: r.messageRef,
          sender: r.sender,
          subject: r.subject,
          date: r.date,
          createdAt: r.createdAt.toISOString(),
        })),
      };
    },
  }),

  saveMessageBody: defineAction({
    description:
      "Saves the body of one message in Bartek's current snapshot after the monitoring fetched it from eduVulcan, and marks the matching body-fetch request as done ('pobrane'); called without a body it marks the request as failed ('błąd'). For the background monitoring.",
    request: z.object({
      sender: z.string().trim().min(1).max(200),
      subject: z.string().trim().min(1).max(300),
      date: z.string().trim().min(1).max(40),
      body: z.string().max(50000).optional(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const ref = messageKey(args.sender, args.subject, args.date);
      const now = new Date();
      if (args.body === undefined) {
        await db
          .update(schema.messageBodyRequests)
          .set({ status: "błąd", updatedAt: now })
          .where(eq(schema.messageBodyRequests.messageRef, ref));
        ctx.invalidateQueries();
        return { ok: true as const };
      }
      const [latest] = await db
        .select()
        .from(schema.snapshots)
        .orderBy(desc(schema.snapshots.id))
        .limit(1);
      if (!latest) throw new Error("Brak zapisanej migawki danych.");
      const msgs = await db
        .select()
        .from(schema.messages)
        .where(eq(schema.messages.snapshotId, latest.id));
      const msg = msgs.find((m) => messageKey(m.sender, m.subject, m.date) === ref);
      if (!msg) throw new Error("Nie znaleziono tej wiadomości w bieżącej migawce.");
      // The monitoring opened the message in eduVulcan to fetch the body,
      // which marks it read in the register — reflect that in the panel.
      await db
        .update(schema.messages)
        .set({ body: args.body, read: true })
        .where(eq(schema.messages.id, msg.id));
      await db
        .update(schema.messageBodyRequests)
        .set({ status: "pobrane", updatedAt: now })
        .where(eq(schema.messageBodyRequests.messageRef, ref));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  deleteMessage: defineAction({
    description:
      "Deletes one message from Bartek's inbox: removes it from the current snapshot right away, queues the deletion (status 'oczekuje') and IMMEDIATELY spawns a background agent task that deletes the message in eduVulcan (MoveTrash) and reports via markMessageDeletionStatus — no waiting for the periodic monitoring. The deletion request keeps a copy of the message (including its body, if fetched) for the panel's Kosz (listTrash) and acts as a tombstone, so the message never reappears in the inbox on later snapshot saves. Also drops any still-pending body-fetch request for the message.",
    request: z.object({
      sender: z.string().trim().min(1).max(200),
      subject: z.string().trim().min(1).max(300),
      date: z.string().trim().min(1).max(40),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const ref = messageKey(args.sender, args.subject, args.date);
      const [latest] = await db
        .select()
        .from(schema.snapshots)
        .orderBy(desc(schema.snapshots.id))
        .limit(1);
      if (!latest) throw new Error("Brak zapisanej migawki danych.");
      const msgs = await db
        .select()
        .from(schema.messages)
        .where(eq(schema.messages.snapshotId, latest.id));
      const msg = msgs.find((m) => messageKey(m.sender, m.subject, m.date) === ref);
      if (!msg) throw new Error("Nie znaleziono tej wiadomości w bieżącej migawce.");
      const now = new Date();
      const statements: BatchItem<"sqlite">[] = [
        db.delete(schema.messages).where(eq(schema.messages.id, msg.id)),
        db
          .delete(schema.messageBodyRequests)
          .where(eq(schema.messageBodyRequests.messageRef, ref)),
      ];
      // Idempotent: an already pending or completed deletion is kept as-is;
      // a failed one is re-queued so the monitoring retries the deletion.
      const existing = await db
        .select()
        .from(schema.messageDeleteRequests)
        .where(eq(schema.messageDeleteRequests.messageRef, ref))
        .orderBy(desc(schema.messageDeleteRequests.id));
      const active = existing.find(
        (r) => r.status === "oczekuje" || r.status === "w trakcie" || r.status === "wykonane",
      );
      if (!active) {
        const failed = existing.find((r) => r.status === "błąd");
        if (failed) {
          statements.push(
            db
              .update(schema.messageDeleteRequests)
              .set({ status: "oczekuje", body: msg.body, read: msg.read, updatedAt: now })
              .where(eq(schema.messageDeleteRequests.id, failed.id)),
          );
        } else {
          statements.push(
            db.insert(schema.messageDeleteRequests).values({
              messageRef: ref,
              sender: args.sender,
              subject: args.subject,
              date: args.date,
              body: msg.body,
              read: msg.read,
              status: "oczekuje",
              createdAt: now,
              updatedAt: now,
            }),
          );
        }
      }
      const [first, ...rest] = statements;
      if (first) await db.batch([first, ...rest]);
      // Start the eduVulcan deletion right away (single-flight by
      // dedupe key). A completed deletion needs no task.
      const afterRows = await db
        .select()
        .from(schema.messageDeleteRequests)
        .where(eq(schema.messageDeleteRequests.messageRef, ref))
        .orderBy(desc(schema.messageDeleteRequests.id));
      const pendingDeletion = afterRows.find(
        (r) => r.status === "oczekuje" || r.status === "w trakcie",
      );
      if (pendingDeletion) {
        await spawnDeletionTask(ctx, {
          id: pendingDeletion.id,
          sender: args.sender,
          subject: args.subject,
          date: args.date,
        });
      }
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  listPendingMessageDeletions: defineAction({
    description:
      "Returns message deletions still waiting (status 'oczekuje') or already being deleted by their on-demand task (status 'w trakcie'), oldest first. For the background monitoring fallback, which deletes each message in its logged-in eduVulcan session and reports the outcome via markMessageDeletionStatus.",
    request: z.object({}),
    response: listPendingDeletionsResponse,
    async handler(ctx): Promise<z.infer<typeof listPendingDeletionsResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.messageDeleteRequests)
        .where(inArray(schema.messageDeleteRequests.status, ["oczekuje", "w trakcie"]))
        .orderBy(asc(schema.messageDeleteRequests.createdAt), asc(schema.messageDeleteRequests.id));
      return {
        requests: rows.map((r) => ({
          id: r.id,
          messageRef: r.messageRef,
          sender: r.sender,
          subject: r.subject,
          date: r.date,
          createdAt: r.createdAt.toISOString(),
        })),
      };
    },
  }),

  markMessageDeletionStatus: defineAction({
    description:
      "Marks a queued message deletion as completed ('wykonane') or failed ('błąd') after the monitoring attempted to delete the message in eduVulcan. For the background monitoring.",
    request: z.object({
      id: z.number().int().positive(),
      status: z.enum(["wykonane", "błąd"]),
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

  listTrash: defineAction({
    description:
      "Returns Bartek's panel trash (Kosz): all deleted messages, newest deletion first, each with sender, subject, date, the eduVulcan deletion status (oczekuje/wykonane/błąd) and the message body if it had been fetched before deletion, so it can still be previewed. Deleted messages never appear in getSnapshot's inbox.",
    request: z.object({}),
    response: listTrashResponse,
    async handler(ctx): Promise<z.infer<typeof listTrashResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.messageDeleteRequests)
        .orderBy(desc(schema.messageDeleteRequests.createdAt), desc(schema.messageDeleteRequests.id));
      return {
        messages: rows.map((r) => ({
          id: r.id,
          sender: r.sender,
          subject: r.subject,
          date: r.date,
          read: r.read ?? false,
          body: r.body,
          status: deletionStatus.parse(r.status),
          deletedAt: r.createdAt.toISOString(),
        })),
      };
    },
  }),

  createReplyDraft: defineAction({
    description:
      "Queues a reply to one of Bartek's eduVulcan messages for sending (status 'oczekuje') and IMMEDIATELY spawns a background agent task that sends it through eduVulcan right away, verifies it appeared as sent and reports 'wysłana' or 'błąd' via markReplyStatus — no waiting for the periodic monitoring. This is the panel's plain „Wyślij” button: clicking it is the whole confirmation, no extra step.",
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
      await spawnReplyTask(ctx, {
        id: row.id,
        sender: args.sender,
        subject: args.subject,
        body: args.body,
        messageRef: args.messageRef,
      });
      ctx.invalidateQueries();
      return { ok: true as const, id: row.id };
    },
  }),

  listOutbox: defineAction({
    description:
      "Returns Bartek's panel outbox: all queued message replies with their statuses (oczekuje/wysłana/błąd), newest first.",
    request: z.object({}),
    response: listOutboxResponse,
    async handler(ctx): Promise<z.infer<typeof listOutboxResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.replyDrafts)
        .orderBy(desc(schema.replyDrafts.createdAt), desc(schema.replyDrafts.id));
      return { replies: rows.map(toReplyOut) };
    },
  }),

  listPendingReplies: defineAction({
    description:
      "Returns message replies still waiting to be sent (status 'oczekuje') or already being sent by their on-demand task (status 'w trakcie'), oldest first. For the background monitoring fallback, which sends them through the logged-in eduVulcan session right away — clicking „Wyślij” in the panel is the whole confirmation — and reports the outcome via markReplyStatus.",
    request: z.object({}),
    response: listPendingRepliesResponse,
    async handler(ctx): Promise<z.infer<typeof listPendingRepliesResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.replyDrafts)
        .where(inArray(schema.replyDrafts.status, ["oczekuje", "w trakcie"]))
        .orderBy(asc(schema.replyDrafts.createdAt), asc(schema.replyDrafts.id));
      return { replies: rows.map(toReplyOut) };
    },
  }),

  markReplyStatus: defineAction({
    description:
      "Marks a queued reply as sent ('wysłana') or failed ('błąd') after the monitoring attempted delivery through eduVulcan. For the background monitoring.",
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
} satisfies ActionsModule;
