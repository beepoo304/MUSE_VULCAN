// Actions for Zośka's eduVulcan panel.
//
// The panel itself never talks to eduVulcan and never sees any login or
// password. The guardian logs in to eduVulcan in the Muse browser; an
// agent task reads the diary there and stores what it found through
// `saveSnapshot`. On-demand actions (refresh, message body, reply, new
// message, deletion, excuse) spawn that task IMMEDIATELY via
// ctx.agent.spawnTask at click time — the periodic background
// monitoring is only a fallback for rows whose spawn failed. The UI
// reads the stored snapshot through `getSnapshot`. Before the first
// save, `getSnapshot` reports `hasSnapshot: false` and the panel shows
// an honest empty state.
//
// Zośka's pupil key lives only here, on the server: it is never returned
// by any action and never rendered in the UI. `saveSnapshot` requires the
// caller to present it, which binds snapshot writes to Zośka's record in
// eduVulcan (tenant katowice).

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, asc, desc, eq } from "drizzle-orm";
import * as schema from "./schema";

// Server-only pupil identifier for eduVulcan. Do not expose.
const PUPIL_KEY = "{{KLUCZ_UCZNIA}}";

// A refresh task logs into eduVulcan through the browser session and
// fetches the diary incrementally (comparing against the stored
// snapshot). Messages are fetched as list headers only — a refresh
// never opens a message; a body is fetched separately, only when the
// user opens that message in the panel. Even so a refresh can
// legitimately take minutes, so the stale threshold must stay well
// above a normal fetch. (At a short
// threshold every healthy refresh was branded "stuck" mid-flight, and
// the retry click then cancelled the running request and spawned a
// duplicate task doing the same fetch from scratch — the tasks piled
// up on the one browser session and the panel spun forever.) A request
// still pending after this long is treated as genuinely stuck (its
// task died or never really started): getSnapshot flags it as stale,
// and a new requestRefresh click supersedes it with a fresh request —
// a new id means a new dedupe key, so a genuinely new task starts
// instead of the stuck one being single-flighted forever.
const REFRESH_STALE_MS = 10 * 60 * 1000;

const messageSchema = z.object({
  sender: z.string().max(300),
  subject: z.string().max(500),
  // eduVulcan wall-clock date string, stored and shown verbatim.
  date: z.string().max(64),
  read: z.boolean(),
  // Message body text. Filled only when the user opens the message in
  // the panel and the body is fetched on demand (saveMessageBody).
  // Refreshes fetch message list headers only and never carry bodies;
  // the merge in saveSnapshot preserves a body stored earlier.
  body: z.string().max(20000).default(""),
  // True when the message sits in the panel trash: a deletion was queued
  // for it or confirmed done in eduVulcan. Computed in getSnapshot from
  // the deletions table; not stored in the snapshot JSON.
  inTrash: z.boolean().default(false),
});

const lessonSchema = z.object({
  start: z.string().max(16),
  end: z.string().max(16),
  subject: z.string().max(200),
  room: z.string().max(100).default(""),
  teacher: z.string().max(200).default(""),
  // Plan-change fields, filled by the monitoring when eduVulcan marks
  // the lesson as changed (like in the VULCAN_PRO app): changeType is
  // one of "zastepstwo" (substitution), "zmiana_sali" (room change),
  // "przeniesienie" (moved), "odwolana" (cancelled),
  // "zmiana_nauczyciela" (teacher change), "zmiana_przedmiotu" (subject
  // change) or "" when the lesson is unchanged. The original* fields
  // hold the values from before the change (shown struck through next
  // to the new ones) and changeReason the reason given in the diary.
  changeType: z.string().max(60).default(""),
  originalSubject: z.string().max(200).default(""),
  originalTeacher: z.string().max(200).default(""),
  originalRoom: z.string().max(100).default(""),
  originalStart: z.string().max(16).default(""),
  originalEnd: z.string().max(16).default(""),
  changeReason: z.string().max(500).default(""),
});

const planDaySchema = z.object({
  // Day label exactly as shown in eduVulcan, e.g. "Poniedziałek 15.12.2026".
  day: z.string().min(1).max(120),
  // Optional ISO date (YYYY-MM-DD) used only to order the days.
  date: z.string().max(32).default(""),
  lessons: z.array(lessonSchema).max(24),
});

const attendanceEntrySchema = z.object({
  date: z.string().max(64),
  // e.g. "nieobecność", "spóźnienie", "obecność", "usprawiedliwienie".
  type: z.string().max(100),
  detail: z.string().max(500).default(""),
});

const attendanceSchema = z.object({
  stats: z
    .array(z.object({ label: z.string().max(120), value: z.string().max(60) }))
    .max(24)
    .default([]),
  entries: z.array(attendanceEntrySchema).max(500).default([]),
});

const gradeSchema = z.object({
  subject: z.string().max(200),
  grade: z.string().max(20),
  date: z.string().max(64),
  description: z.string().max(1000).default(""),
  // Weight ("waga") and teacher, as in Ela's panel schema: carried when
  // the monitoring supplies them from eduVulcan, "" when not — the UI
  // shows each only when non-empty and never invents a value.
  weight: z.string().max(50).default(""),
  teacher: z.string().max(300).default(""),
});

const taskSchema = z.object({
  date: z.string().max(64),
  subject: z.string().max(200),
  // "zadanie domowe", "sprawdzian", "kartkówka" or "" when unknown.
  kind: z.string().max(60).default(""),
  description: z.string().max(2000).default(""),
});

const snapshotPayloadSchema = z.object({
  messages: z.array(messageSchema).max(500),
  plan: z.array(planDaySchema).max(14),
  attendance: attendanceSchema,
  grades: z.array(gradeSchema).max(1000),
  tasks: z.array(taskSchema).max(500),
});

type SnapshotPayload = z.infer<typeof snapshotPayloadSchema>;

const emptyAttendance: z.infer<typeof attendanceSchema> = { stats: [], entries: [] };

const getSnapshotResponse = z.object({
  hasSnapshot: z.boolean(),
  fetchedAt: z.string().nullable(),
  // True while an on-demand refresh is queued (status oczekuje).
  refreshPending: z.boolean(),
  // True when the pending refresh is older than REFRESH_STALE_MS — its
  // task is presumed stuck, so the panel offers "Ponów" instead of
  // blocking on it.
  refreshStale: z.boolean(),
  // When the latest refresh was requested (ISO), null if never.
  refreshRequestedAt: z.string().nullable(),
  // When the spawned task actually started the latest refresh (ISO),
  // null while it is still queued. Set by markStarted.
  refreshStartedAt: z.string().nullable(),
  // Phase of the latest refresh: "kolejka" = task spawned but not yet
  // started (panel shows "W kolejce"), "pobieranie" = task started and
  // is fetching from eduVulcan (panel shows "Pobieram z eduVulcan…"),
  // "brak" = no pending refresh.
  refreshPhase: z.enum(["brak", "kolejka", "pobieranie"]),
  // Status of the latest refresh request, null if never requested.
  refreshStatus: z.enum(["oczekuje", "wykonane", "blad"]).nullable(),
  messages: z.array(messageSchema),
  plan: z.array(planDaySchema),
  attendance: attendanceSchema,
  grades: z.array(gradeSchema),
  tasks: z.array(taskSchema),
});

type GetSnapshotResponse = z.infer<typeof getSnapshotResponse>;

const saveSnapshotResponse = z.object({
  fetchedAt: z.string(),
  // True when this save established the baseline (nothing to notify about).
  firstSnapshot: z.boolean(),
  newMessages: z.array(messageSchema),
  newGrades: z.array(gradeSchema),
  newAttendance: z.array(attendanceEntrySchema),
  newTasks: z.array(taskSchema),
  planChanged: z.boolean(),
  counts: z.object({
    messages: z.number(),
    grades: z.number(),
    attendance: z.number(),
    tasks: z.number(),
  }),
});

type SaveSnapshotResponse = z.infer<typeof saveSnapshotResponse>;

// --- Outbox: replies and absence excuses ---------------------------------
//
// The panel only queues. Sending happens outside the artifact: the
// background monitoring (guardian's logged-in eduVulcan browser session)
// fetches pending items through the list* actions and reports the outcome
// through the mark* actions, and only after the user confirms the send.
// Nothing here ever talks to eduVulcan or sends anything on its own.

const outboxStatusSchema = z.enum(["oczekuje", "wyslana", "blad"]);

const replyItemSchema = z.object({
  id: z.number(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  messageSender: z.string(),
  messageSubject: z.string(),
  messageDate: z.string(),
  body: z.string(),
  status: outboxStatusSchema,
  error: z.string(),
  // True for a brand-new message composed via "Napisz" (messageSender is
  // then the recipient); false for a reply to an existing message.
  isNew: z.boolean(),
});

type ReplyItem = z.infer<typeof replyItemSchema>;

const excuseItemSchema = z.object({
  id: z.number(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  dateFrom: z.string(),
  dateTo: z.string(),
  lessons: z.string(),
  reason: z.string(),
  status: outboxStatusSchema,
  error: z.string(),
});

type ExcuseItem = z.infer<typeof excuseItemSchema>;

const bodyRequestItemSchema = z.object({
  id: z.number(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  messageSender: z.string(),
  messageSubject: z.string(),
  messageDate: z.string(),
  status: z.enum(["oczekuje", "pobrana", "blad"]),
  error: z.string(),
});

type BodyRequestItem = z.infer<typeof bodyRequestItemSchema>;

const refreshRequestItemSchema = z.object({
  id: z.number(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  status: z.enum(["oczekuje", "wykonane", "blad"]),
  error: z.string(),
  completedAt: z.string().nullable(),
});

type RefreshRequestItem = z.infer<typeof refreshRequestItemSchema>;

const deletionItemSchema = z.object({
  id: z.number(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  messageSender: z.string(),
  messageSubject: z.string(),
  messageDate: z.string(),
  status: z.enum(["oczekuje", "usunieta", "blad"]),
  error: z.string(),
});

type DeletionItem = z.infer<typeof deletionItemSchema>;

const outboxResponse = z.object({
  replies: z.array(replyItemSchema),
  excuses: z.array(excuseItemSchema),
  bodyRequests: z.array(bodyRequestItemSchema),
  refreshRequests: z.array(refreshRequestItemSchema),
  deletions: z.array(deletionItemSchema),
});

type OutboxResponse = z.infer<typeof outboxResponse>;

const queuedResponse = z.object({ id: z.number(), status: z.literal("oczekuje") });
type QueuedResponse = z.infer<typeof queuedResponse>;

const okResponse = z.object({ ok: z.literal(true) });
type OkResponse = z.infer<typeof okResponse>;

const savedBodyResponse = z.object({ ok: z.literal(true), found: z.boolean() });
type SavedBodyResponse = z.infer<typeof savedBodyResponse>;

const markRequest = z.object({
  pupilKey: z.string().min(1).max(200),
  id: z.number().int().positive(),
  status: z.enum(["wyslana", "blad"]),
  error: z.string().max(1000).default(""),
});

function requirePupilKey(pupilKey: string): void {
  if (pupilKey !== PUPIL_KEY) {
    throw new Error("Nieprawidłowy klucz ucznia.");
  }
}

// --- Immediate on-demand execution via ctx.agent.spawnTask ---------------
//
// The user demanded: clicking "Odśwież" (and likewise opening a message,
// sending a reply/new message, deleting a message or submitting an
// excuse) must start the eduVulcan work AT THAT MOMENT — not wait for
// the next background-monitoring run. Every queue action below therefore
// spawns an agent task immediately after writing its queue row. The
// spawned task is the user's own agent: it uses the guardian's logged-in
// eduVulcan session in the Muse browser (tenant katowice, Zośka),
// does the work in eduVulcan, and writes the result back through this
// space's actions (slug "zoska"), reading Zośka's pupil key from the
// PUPIL_KEY constant in this file (server/src/actions.ts of the zoska
// space) — the key itself is never put in the task message, never
// returned to the client and never rendered in the UI.
//
// spawnTask is single-flighted by dedupeKey, so a repeated click while
// the same job is already running returns the existing task instead of
// starting duplicate work. If spawning fails, the queue row stays with
// status "oczekuje" and the periodic background monitoring remains the
// fallback — the queue action itself still succeeds.
//
// Priority check (2026-12-11): ctx.agent.spawnTask has NO priority
// option. Verified in @hatch/space-sdk AgentSendOptions /
// AgentTaskOptions — the only options are expectsAction, dedupeKey and
// allowParallel. There is therefore no API flag to raise these tasks
// above routine monitoring. Priority is expressed the only way the API
// allows: every on-demand task message starts with an explicit
// "PRIORYTET" header instructing the agent to handle it immediately,
// before / without waiting for routine monitoring, and to pre-empt
// queued monitoring work on the single shared browser. The panel also
// distinguishes queued vs started via startedAt (markStarted), so the
// user can see whether the priority task has actually begun.

const PRIORITY_HEADER =
  "PRIORYTET — ŻĄDANIE NA ŻĄDANIE UŻYTKOWNIKA: obsłuż natychmiast, w pierwszej kolejności, przed rutynowym monitoringiem. " +
  "Nie czekaj na monitoring ani na jego kolejkę — przeglądarka jest jedna, a to żądanie ma pierwszeństwo przed cyklicznym monitoringiem. " +
  "Jeśli trwa rutynowe pobieranie monitoringu, przerwij je / odłóż i najpierw wykonaj to zadanie. ";

const COMMON_TASK_RULES =
  PRIORITY_HEADER +
  "Zasady: pracuj na przestrzeni o slugu \"zoska\" (akcje wywołuj przez narzędzie artifact dla tego slugu). " +
  "Klucz ucznia (pupilKey) odczytaj ze stałej PUPIL_KEY w pliku server/src/actions.ts przestrzeni zoska — nie wypisuj go w czacie ani w podsumowaniu. " +
  "Korzystaj wyłącznie z zalogowanej sesji opiekuna w eduVulcan w przeglądarce Muse (tenant katowice, uczennica Zośka); nie proś o login ani hasło i nigdzie ich nie zapisuj — jeśli sesja wygasła, zaloguj się danymi z bezpiecznego sejfu tak jak robi to monitoring. " +
  "Wykonaj zadanie OD RAZU, w tej chwili — nie czekaj na cykliczny monitoring. " +
  "Po zakończeniu nie wysyłaj osobnej wiadomości do użytkownika, chyba że wystąpił błąd, którego nie da się naprawić.";

async function spawnEduTask(
  ctx: Ctx,
  message: string,
  expectsAction: string,
  dedupeKey: string,
): Promise<void> {
  try {
    await ctx.agent.spawnTask(message, { expectsAction, dedupeKey });
  } catch {
    // The queue row remains pending; the periodic monitoring will pick
    // it up as a fallback. Never fail the user's click over spawning.
  }
}

function refreshTaskMessage(requestId: number): string {
  return (
    `PRIORYTET: Natychmiastowe odświeżenie danych Zośki z eduVulcan na żądanie użytkownika (żądanie odświeżenia id=${requestId} w panelu zoska). ` +
    COMMON_TASK_RULES +
    " SZYBKA ŚCIEŻKA — TWARDY LIMIT CZASU: całe pobranie ma zająć poniżej 30 sekund. Pracuj jako JEDNO zadanie przeglądarki, w jednej turze, bez kolejnych rund i bez czekania: nie klikaj po widokach UI eduVulcan jeden po drugim. Dane pobieraj WYŁĄCZNIE wywołaniami API wykonywanymi z poziomu zalogowanej sesji (fetch z kontekstu otwartej strony eduVulcan, z nagłówkami anty-CSRF, których używa sama strona): wiadomości — listy Odebrane i Skrzynki; uczen — Context, PlanZajec, Frekwencja, SprawdzianyZadaniaDomowe, Oceny. Wszystkie niezależne wywołania wykonaj RÓWNOLEGLE w JEDNYM skrypcie strony (Promise.all), nie sekwencyjnie. Dotyczy wyłącznie Zośki — nie sprawdzaj innych dzieci. " +
    ` Kroki: 0) NA SAMYM STARCIE, jako pierwszą czynność, wywołaj markStarted (z pupilKey, kind="refresh", id=${requestId}) — panel zmieni wtedy status z „W kolejce" na „Pobieram…". Nie pomijaj tego kroku. ` +
    "1) Wywołaj listRefreshRequests (z pupilKey), aby potwierdzić oczekujące żądanie, oraz getSnapshot panelu zoska — zapisana migawka jest punktem odniesienia i źródłem sekcji, których nie pobierasz ponownie. " +
    "2) POMIŃ ŚWIEŻE SEKCJE: jeśli migawka ma mniej niż 30 minut, NIE pobieraj planu lekcji, ocen ani zadań i sprawdzianów — przepisz je bez zmian z migawki. Pobierz ZAWSZE tylko: nagłówki wiadomości (listy Odebrane i Skrzynki) oraz frekwencję z dziś. Gdy migawka jest starsza niż 30 minut, dobierz dodatkowo PlanZajec (wraz z polami zmian: changeType, original*, changeReason), Oceny oraz SprawdzianyZadaniaDomowe — nadal wyłącznie wywołaniami API, równolegle, w tym samym jednym skrypcie. " +
    "3) WIADOMOŚCI TYLKO JAKO NAGŁÓWKI: z list wiadomości weź wyłącznie nadawcę, temat, datę i flagę przeczytana/nieprzeczytana. NIE otwieraj ŻADNEJ wiadomości i NIE pobieraj treści (body) — treści pobiera osobne żądanie, dopiero gdy użytkownik otworzy wiadomość w panelu. ŚREDNIE przedmiotów weź GOTOWE z odpowiedzi API Oceny (wartość średniej zwracana przez eduVulcan) — NIE licz ich samodzielnie z punktów ani wag; średnią każdego przedmiotu dopisz do opisu (description) jego ocen w formacie „śr. X,XX” (np. „śr. 45,50”); gdy opis ma już inną treść, dopisz średnią na końcu po średniku. " +
    "4) Zapisz KOMPLETNĄ migawkę (sekcje pobrane teraz połączone z pominiętymi sekcjami z migawki — saveSnapshot zastępuje całość, więc nie wolno pominąć żadnej sekcji) JEDNYM wywołaniem saveSnapshot (z pupilKey; pole body zostaw puste przy WSZYSTKICH wiadomościach — odświeżanie nie pobiera treści, a zapisana wcześniej treść zostanie zachowana przez zapis) — zapis sam oznacza oczekujące żądania odświeżenia jako wykonane. Po zapisie ZAKOŃCZ zadanie — żadnych dalszych sprawdzeń. " +
    "5) Jeśli pobranie się nie powiedzie, wywołaj markRefreshRequest dla tego żądania ze statusem blad i krótkim opisem błędu."
  );
}

function bodyTaskMessage(requestId: number): string {
  return (
    `PRIORYTET: Natychmiastowe pobranie treści jednej wiadomości Zośki z eduVulcan na żądanie użytkownika (żądanie treści id=${requestId} w panelu zoska; użytkownik właśnie otworzył tę wiadomość w panelu). ` +
    COMMON_TASK_RULES +
    ` Kroki: 0) NA SAMYM STARCIE wywołaj markStarted (z pupilKey, kind="body", id=${requestId}) — panel zmieni status z „W kolejce" na pobieranie. ` +
    "1) Wywołaj listBodyRequests (z pupilKey) i znajdź żądanie o tym id — nadawca, temat i data identyfikują wiadomość. " +
    "2) Otwórz tę wiadomość w eduVulcan (otwarcie oznacza ją tam jako przeczytaną — użytkownik tego chce) i skopiuj jej pełną treść. " +
    "3) Zapisz treść wywołaniem saveMessageBody (z pupilKey, ten sam nadawca/temat/data, body = treść) — zapis oznacza wiadomość jako przeczytaną i rozwiązuje żądanie jako pobrana. " +
    "4) Jeśli wiadomości nie da się otworzyć lub treści nie ma, wywołaj markBodyRequest dla tego żądania ze statusem blad i krótkim opisem błędu."
  );
}

function replyTaskMessage(replyId: number): string {
  return (
    `PRIORYTET: Natychmiastowa wysyłka wiadomości wychodzącej Zośki przez eduVulcan na żądanie użytkownika (pozycja nadawcza id=${replyId} w panelu zoska; użytkownik właśnie kliknął Wyślij). ` +
    COMMON_TASK_RULES +
    ` Kroki: 0) NA SAMYM STARCIE wywołaj markStarted (z pupilKey, kind="reply", id=${replyId}) — panel zmieni status z „W kolejce" na wysyłanie. ` +
    "1) Wywołaj listPendingReplies (z pupilKey) i znajdź pozycję o tym id. Gdy isNew=true wyślij ją jako NOWĄ wiadomość (messageSender to odbiorca, messageSubject to temat); gdy isNew=false wyślij ją jako odpowiedź na wskazaną wiadomość. " +
    "2) Wyślij wiadomość w eduVulcan. " +
    "3) Zweryfikuj, że wiadomość FAKTYCZNIE pojawiła się w eduVulcan jako wysłana (folder Wysłane na Web) — dopiero wtedy wywołaj markReply ze statusem wyslana. Sama wysyłka formularza bez tej weryfikacji nie wystarcza. " +
    "4) Jeśli wysyłka lub weryfikacja się nie powiedzie, wywołaj markReply ze statusem blad i krótkim opisem błędu."
  );
}

function deletionTaskMessage(deletionId: number): string {
  return (
    `PRIORYTET: Natychmiastowe usunięcie jednej wiadomości Zośki w eduVulcan na żądanie użytkownika (usunięcie id=${deletionId} w panelu zoska; użytkownik właśnie kliknął Usuń, wiadomość jest już w Koszu panelu). ` +
    COMMON_TASK_RULES +
    ` Kroki: 0) NA SAMYM STARCIE wywołaj markStarted (z pupilKey, kind="deletion", id=${deletionId}) — panel zmieni status z „W kolejce" na usuwanie. ` +
    "1) Wywołaj listPendingDeletions (z pupilKey) i znajdź usunięcie o tym id — nadawca, temat i data identyfikują wiadomość. " +
    "2) Przenieś tę wiadomość do kosza w eduVulcan (MoveTrash). " +
    "3) Potwierdź wywołaniem markDeletion ze statusem usunieta. Jeśli się nie powiedzie, wywołaj markDeletion ze statusem blad i krótkim opisem błędu (wiadomość wróci wtedy do skrzynki w panelu)."
  );
}

function excuseTaskMessage(excuseId: number): string {
  return (
    `PRIORYTET: Natychmiastowe złożenie usprawiedliwienia nieobecności Zośki w eduVulcan na żądanie użytkownika (usprawiedliwienie id=${excuseId} w panelu zoska; użytkownik właśnie kliknął Wyślij w formularzu usprawiedliwienia — kliknięcie jest potwierdzeniem, nie czekaj na dodatkowe). ` +
    COMMON_TASK_RULES +
    ` Kroki: 0) NA SAMYM STARCIE wywołaj markStarted (z pupilKey, kind="excuse", id=${excuseId}) — panel zmieni status z „W kolejce" na wysyłanie. ` +
    "1) Wywołaj listPendingExcuses (z pupilKey) i znajdź pozycję o tym id (daty, lekcje, powód). " +
    "2) Złóż to usprawiedliwienie w eduVulcan dokładnie dla tych dat i lekcji, z podanym powodem. " +
    "3) Po skutecznym złożeniu wywołaj markExcuse ze statusem wyslana. Jeśli się nie powiedzie, wywołaj markExcuse ze statusem blad i krótkim opisem błędu."
  );
}

// Parse a "DD.MM.YYYY" or "YYYY-MM-DD" prefix (optionally followed by a
// time) into epoch ms; null when the string is not in a known shape.
function parseDatePrefix(value: string): number | null {
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (iso) {
    const [, y = "1970", m = "1", d = "1"] = iso;
    return new Date(Number(y), Number(m) - 1, Number(d)).getTime();
  }
  const pl = /^(\d{2})\.(\d{2})\.(\d{4})/.exec(value);
  if (pl) {
    const [, d = "1", m = "1", y = "1970"] = pl;
    return new Date(Number(y), Number(m) - 1, Number(d)).getTime();
  }
  return null;
}

// Sort newest-first by parsed date, but only when every item parses —
// otherwise the source order (eduVulcan lists newest first) is kept as is.
function sortNewestFirst<T extends { date: string }>(items: T[]): T[] {
  if (items.length < 2) return items;
  const times = items.map((item) => parseDatePrefix(item.date));
  if (times.some((t) => t === null)) return items;
  return items
    .map((item, i) => ({ item, time: times[i] ?? 0 }))
    .sort((a, b) => b.time - a.time)
    .map(({ item }) => item);
}

// Tasks read best soonest-first (a terminarz), same all-or-nothing rule.
function sortSoonestFirst<T extends { date: string }>(items: T[]): T[] {
  if (items.length < 2) return items;
  const times = items.map((item) => parseDatePrefix(item.date));
  if (times.some((t) => t === null)) return items;
  return items
    .map((item, i) => ({ item, time: times[i] ?? 0 }))
    .sort((a, b) => a.time - b.time)
    .map(({ item }) => item);
}

function orderPlan(days: z.infer<typeof planDaySchema>[]): z.infer<typeof planDaySchema>[] {
  const withSortedLessons = days.map((day) => ({
    ...day,
    lessons: [...day.lessons].sort((a, b) => a.start.localeCompare(b.start)),
  }));
  const allDated = withSortedLessons.every((day) => day.date !== "" && parseDatePrefix(day.date) !== null);
  if (!allDated) return withSortedLessons;
  return [...withSortedLessons].sort((a, b) => a.date.localeCompare(b.date));
}

function present(
  payload: SnapshotPayload,
): Omit<
  GetSnapshotResponse,
  | "hasSnapshot"
  | "fetchedAt"
  | "refreshPending"
  | "refreshStale"
  | "refreshRequestedAt"
  | "refreshStartedAt"
  | "refreshPhase"
  | "refreshStatus"
> {
  return {
    messages: payload.messages,
    plan: orderPlan(payload.plan),
    attendance: {
      stats: payload.attendance.stats,
      entries: sortNewestFirst(payload.attendance.entries),
    },
    grades: payload.grades,
    tasks: sortSoonestFirst(payload.tasks),
  };
}

const messageKey = (m: z.infer<typeof messageSchema>) => `${m.sender}|${m.subject}|${m.date}`;
const gradeKey = (g: z.infer<typeof gradeSchema>) => `${g.subject}|${g.grade}|${g.date}|${g.description}`;
const attendanceKey = (e: z.infer<typeof attendanceEntrySchema>) => `${e.date}|${e.type}|${e.detail}`;
const taskKey = (t: z.infer<typeof taskSchema>) => `${t.date}|${t.subject}|${t.kind}|${t.description}`;

function newItems<T>(previous: T[], next: T[], key: (item: T) => string): T[] {
  const seen = new Set(previous.map(key));
  return next.filter((item) => !seen.has(key(item)));
}

export const Actions = {
  getSnapshot: defineAction({
    description:
      "Returns Zośka's last stored eduVulcan snapshot (messages, timetable, attendance, grades, homework and tests) with the time it was fetched (fetchedAt = when the displayed data was downloaded), plus the on-demand refresh state: refreshPending, refreshStale (pending longer than the 10-minute threshold — task presumed stuck), refreshRequestedAt/refreshStatus of the latest refresh request, and refreshPhase/refreshStartedAt distinguishing 'kolejka' (task spawned, not yet started) from 'pobieranie' (task started via markStarted and is fetching), or hasSnapshot=false before the first fetch.",
    request: z.object({}),
    response: getSnapshotResponse,
    async handler(ctx): Promise<GetSnapshotResponse> {
      const db = ctx.db<typeof schema>();
      const [latestRefresh] = await db
        .select()
        .from(schema.refreshRequests)
        .orderBy(desc(schema.refreshRequests.id))
        .limit(1);
      const refreshPending = latestRefresh?.status === "oczekuje";
      const refreshStale =
        refreshPending &&
        latestRefresh !== undefined &&
        Date.now() - latestRefresh.createdAt.getTime() > REFRESH_STALE_MS;
      const refreshRequestedAt = latestRefresh ? latestRefresh.createdAt.toISOString() : null;
      const refreshStartedAt =
        latestRefresh?.startedAt ? latestRefresh.startedAt.toISOString() : null;
      const refreshPhase: GetSnapshotResponse["refreshPhase"] = !refreshPending
        ? "brak"
        : refreshStartedAt
          ? "pobieranie"
          : "kolejka";
      const refreshStatus = latestRefresh ? latestRefresh.status : null;
      const [row] = await db.select().from(schema.snapshot).where(eq(schema.snapshot.id, 1));
      if (!row) {
        return {
          hasSnapshot: false,
          fetchedAt: null,
          refreshPending,
          refreshStale,
          refreshRequestedAt,
          refreshStartedAt,
          refreshPhase,
          refreshStatus,
          messages: [],
          plan: [],
          attendance: emptyAttendance,
          grades: [],
          tasks: [],
        };
      }
      const payload = snapshotPayloadSchema.parse({
        messages: JSON.parse(row.messagesJson),
        plan: JSON.parse(row.planJson),
        attendance: JSON.parse(row.attendanceJson),
        grades: JSON.parse(row.gradesJson),
        tasks: JSON.parse(row.tasksJson),
      });
      // Trash membership comes from the deletions queue: a message with
      // a pending or confirmed deletion shows in the panel Kosz, not in
      // the inbox. A failed deletion leaves it in the inbox.
      const deletionRows = await db
        .select()
        .from(schema.deletions)
        .where(eq(schema.deletions.status, "oczekuje"))
        .limit(500);
      const doneDeletionRows = await db
        .select()
        .from(schema.deletions)
        .where(eq(schema.deletions.status, "usunieta"))
        .limit(500);
      const trashKeys = new Set(
        [...deletionRows, ...doneDeletionRows].map(
          (d) => `${d.messageSender}|${d.messageSubject}|${d.messageDate}`,
        ),
      );
      const presented = present(payload);
      return {
        hasSnapshot: true,
        fetchedAt: row.fetchedAt.toISOString(),
        refreshPending,
        refreshStale,
        refreshRequestedAt,
        refreshStartedAt,
        refreshPhase,
        refreshStatus,
        ...presented,
        messages: presented.messages.map((m) => ({ ...m, inTrash: trashKeys.has(messageKey(m)) })),
      };
    },
  }),

  saveSnapshot: defineAction({
    description:
      "Stores a fresh eduVulcan snapshot for Zośka (called by the background monitoring after reading the diary in the guardian's logged-in browser session) and returns what is new versus the previous snapshot: new messages, grades, attendance entries and tasks, plus whether the timetable changed. The first save only sets the baseline. Refreshes are incremental and headers-only for messages: the caller compares eduVulcan with the stored snapshot and fetches only new/changed data, and for messages it fetches list headers only (sender, subject, date, read flag) — a refresh never opens a message and never carries a body; bodies arrive only via saveMessageBody when the user opens a message in the panel. Bodies and read flags stored earlier are preserved by the merge for messages whose body is left empty; subject averages must be the values eduVulcan itself reports (stored as 'śr. X,XX' in the grade rows' descriptions), never computed by the caller. Any pending single-message body requests for messages whose body is now stored are resolved as 'pobrana', and pending refresh requests are resolved as 'wykonane'. Requires Zośka's pupil key.",
    request: z.object({
      pupilKey: z.string().min(1).max(200),
      snapshot: snapshotPayloadSchema,
    }),
    response: saveSnapshotResponse,
    async handler(ctx, args): Promise<SaveSnapshotResponse> {
      if (args.pupilKey !== PUPIL_KEY) {
        throw new Error("Nieprawidłowy klucz ucznia — migawka nie została zapisana.");
      }
      const db = ctx.db<typeof schema>();
      const [prev] = await db.select().from(schema.snapshot).where(eq(schema.snapshot.id, 1));
      const next = args.snapshot;
      const now = new Date();

      let diff: Omit<SaveSnapshotResponse, "fetchedAt" | "counts">;
      if (!prev) {
        diff = {
          firstSnapshot: true,
          newMessages: [],
          newGrades: [],
          newAttendance: [],
          newTasks: [],
          planChanged: false,
        };
      } else {
        const before = snapshotPayloadSchema.parse({
          messages: JSON.parse(prev.messagesJson),
          plan: JSON.parse(prev.planJson),
          attendance: JSON.parse(prev.attendanceJson),
          grades: JSON.parse(prev.gradesJson),
          tasks: JSON.parse(prev.tasksJson),
        });
        diff = {
          firstSnapshot: false,
          newMessages: newItems(before.messages, next.messages, messageKey),
          newGrades: newItems(before.grades, next.grades, gradeKey),
          newAttendance: newItems(before.attendance.entries, next.attendance.entries, attendanceKey),
          newTasks: newItems(before.tasks, next.tasks, taskKey),
          planChanged: JSON.stringify(before.plan) !== JSON.stringify(next.plan),
        };
      }

      // Preserve bodies fetched on demand and the panel-side read flag:
      // a fresh list fetch from eduVulcan carries neither bodies nor the
      // read state of messages the user already opened in the panel.
      let mergedMessages = next.messages;
      if (prev) {
        const beforeMsgs = snapshotPayloadSchema.parse({
          messages: JSON.parse(prev.messagesJson),
          plan: JSON.parse(prev.planJson),
          attendance: JSON.parse(prev.attendanceJson),
          grades: JSON.parse(prev.gradesJson),
          tasks: JSON.parse(prev.tasksJson),
        }).messages;
        const byKey = new Map(beforeMsgs.map((m) => [messageKey(m), m]));
        mergedMessages = next.messages.map((m) => {
          const old = byKey.get(messageKey(m));
          if (!old) return m;
          return {
            ...m,
            body: m.body ? m.body : old.body,
            read: m.read || old.read,
          };
        });
      }

      // Messages in the panel trash (deletion pending or confirmed in
      // eduVulcan) stay in the snapshot even when a fresh eduVulcan list
      // fetch no longer contains them — the Kosz view shows them with
      // their deletion status and any fetched body.
      const pendingDeletions = await db
        .select()
        .from(schema.deletions)
        .where(eq(schema.deletions.status, "oczekuje"))
        .limit(500);
      const doneDeletions = await db
        .select()
        .from(schema.deletions)
        .where(eq(schema.deletions.status, "usunieta"))
        .limit(500);
      const trashKeys = new Set(
        [...pendingDeletions, ...doneDeletions].map(
          (d) => `${d.messageSender}|${d.messageSubject}|${d.messageDate}`,
        ),
      );
      if (trashKeys.size > 0 && prev) {
        const beforeMsgs = snapshotPayloadSchema.parse({
          messages: JSON.parse(prev.messagesJson),
          plan: JSON.parse(prev.planJson),
          attendance: JSON.parse(prev.attendanceJson),
          grades: JSON.parse(prev.gradesJson),
          tasks: JSON.parse(prev.tasksJson),
        }).messages;
        const presentKeys = new Set(mergedMessages.map(messageKey));
        for (const old of beforeMsgs) {
          if (trashKeys.has(messageKey(old)) && !presentKeys.has(messageKey(old))) {
            mergedMessages = [...mergedMessages, old];
          }
        }
      }

      const values = {
        id: 1,
        fetchedAt: now,
        messagesJson: JSON.stringify(mergedMessages),
        planJson: JSON.stringify(next.plan),
        attendanceJson: JSON.stringify(next.attendance),
        gradesJson: JSON.stringify(next.grades),
        tasksJson: JSON.stringify(next.tasks),
      };
      if (prev) {
        await db.update(schema.snapshot).set(values).where(eq(schema.snapshot.id, 1));
      } else {
        await db.insert(schema.snapshot).values(values);
      }
      // A fresh snapshot satisfies any pending on-demand refresh.
      await db
        .update(schema.refreshRequests)
        .set({ status: "wykonane", error: "", completedAt: now })
        .where(eq(schema.refreshRequests.status, "oczekuje"));
      // Bodies delivered with the snapshot (a full refresh fetches them
      // all at once) resolve matching single-message body requests.
      for (const m of mergedMessages) {
        if (!m.body) continue;
        await db
          .update(schema.bodyRequests)
          .set({ status: "pobrana", error: "" })
          .where(
            and(
              eq(schema.bodyRequests.messageSender, m.sender),
              eq(schema.bodyRequests.messageSubject, m.subject),
              eq(schema.bodyRequests.messageDate, m.date),
              eq(schema.bodyRequests.status, "oczekuje"),
            ),
          );
      }
      ctx.invalidateQueries();
      return {
        fetchedAt: now.toISOString(),
        ...diff,
        counts: {
          messages: next.messages.length,
          grades: next.grades.length,
          attendance: next.attendance.entries.length,
          tasks: next.tasks.length,
        },
      };
    },
  }),

  queueReply: defineAction({
    description:
      "Queues a reply to one of Zośka's eduVulcan messages with status 'oczekuje' (shown in the panel as 'Wysyłanie') and IMMEDIATELY spawns an agent task (ctx.agent.spawnTask) that sends it through eduVulcan at that moment and marks it 'wyslana' only after verifying the reply actually appears in eduVulcan as sent. The panel polls while the reply is pending, so the status flips on its own once the task reports back.",
    request: z.object({
      messageSender: z.string().trim().min(1).max(300),
      messageSubject: z.string().trim().min(1).max(500),
      messageDate: z.string().max(64).default(""),
      body: z.string().trim().min(1).max(4000),
    }),
    response: queuedResponse,
    async handler(ctx, args): Promise<QueuedResponse> {
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .insert(schema.replies)
        .values({
          createdAt: new Date(),
          messageSender: args.messageSender,
          messageSubject: args.messageSubject,
          messageDate: args.messageDate,
          body: args.body,
          status: "oczekuje",
          error: "",
          isNew: 0,
        })
        .returning({ id: schema.replies.id });
      if (!row) throw new Error("Nie udało się zapisać odpowiedzi.");
      await spawnEduTask(ctx, replyTaskMessage(row.id), "markReply", `zoska-reply-${row.id}`);
      ctx.invalidateQueries();
      return { id: row.id, status: "oczekuje" };
    },
  }),

  queueNewMessage: defineAction({
    description:
      "Queues a brand-new eduVulcan message composed in the panel via 'Napisz' (recipient, subject, body) with status 'oczekuje' (shown as 'Wysyłanie') and IMMEDIATELY spawns an agent task (ctx.agent.spawnTask) that sends it as a new message through eduVulcan at that moment and marks it 'wyslana' only after verifying it appears there as sent. Stored in the replies queue with isNew=true.",
    request: z.object({
      recipient: z.string().trim().min(1).max(300),
      subject: z.string().trim().min(1).max(500),
      body: z.string().trim().min(1).max(4000),
    }),
    response: queuedResponse,
    async handler(ctx, args): Promise<QueuedResponse> {
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .insert(schema.replies)
        .values({
          createdAt: new Date(),
          messageSender: args.recipient,
          messageSubject: args.subject,
          messageDate: "",
          body: args.body,
          status: "oczekuje",
          error: "",
          isNew: 1,
        })
        .returning({ id: schema.replies.id });
      if (!row) throw new Error("Nie udało się zapisać wiadomości.");
      await spawnEduTask(ctx, replyTaskMessage(row.id), "markReply", `zoska-reply-${row.id}`);
      ctx.invalidateQueries();
      return { id: row.id, status: "oczekuje" };
    },
  }),

  queueExcuse: defineAction({
    description:
      "Queues an absence excuse for Zośka (date or date range, lessons covered, reason) with status 'oczekuje' and IMMEDIATELY spawns an agent task (ctx.agent.spawnTask) that submits it in eduVulcan at that moment — clicking Wyślij in the form is the user's confirmation, there is no second step — and marks it 'wyslana' or 'blad' via markExcuse. The panel polls while it is pending, so the status updates on its own.",
    request: z.object({
      dateFrom: z.string().trim().min(1).max(64),
      dateTo: z.string().trim().max(64).default(""),
      lessons: z.string().trim().max(200).default(""),
      reason: z.string().trim().min(1).max(2000),
    }),
    response: queuedResponse,
    async handler(ctx, args): Promise<QueuedResponse> {
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .insert(schema.excuses)
        .values({
          createdAt: new Date(),
          dateFrom: args.dateFrom,
          dateTo: args.dateTo,
          lessons: args.lessons,
          reason: args.reason,
          status: "oczekuje",
          error: "",
        })
        .returning({ id: schema.excuses.id });
      if (!row) throw new Error("Nie udało się zapisać usprawiedliwienia.");
      await spawnEduTask(ctx, excuseTaskMessage(row.id), "markExcuse", `zoska-excuse-${row.id}`);
      ctx.invalidateQueries();
      return { id: row.id, status: "oczekuje" };
    },
  }),

  getOutbox: defineAction({
    description:
      "Returns Zośka's outbox: message replies with their send statuses (oczekuje = being sent, wysłana = verified as sent in eduVulcan, błąd), absence excuses (oczekuje/wysłana/błąd), message-body fetch requests (oczekuje/pobrana/błąd), on-demand refresh requests (oczekuje/wykonane/błąd) and message deletions (oczekuje/usunieta/błąd), newest first.",
    request: z.object({}),
    response: outboxResponse,
    async handler(ctx): Promise<OutboxResponse> {
      const db = ctx.db<typeof schema>();
      const replyRows = await db
        .select()
        .from(schema.replies)
        .orderBy(desc(schema.replies.id))
        .limit(100);
      const excuseRows = await db
        .select()
        .from(schema.excuses)
        .orderBy(desc(schema.excuses.id))
        .limit(100);
      const bodyRequestRows = await db
        .select()
        .from(schema.bodyRequests)
        .orderBy(desc(schema.bodyRequests.id))
        .limit(100);
      const refreshRows = await db
        .select()
        .from(schema.refreshRequests)
        .orderBy(desc(schema.refreshRequests.id))
        .limit(100);
      const deletionRows = await db
        .select()
        .from(schema.deletions)
        .orderBy(desc(schema.deletions.id))
        .limit(100);
      return {
        replies: replyRows.map(
          (r): ReplyItem => ({
            id: r.id,
            createdAt: r.createdAt.toISOString(),
            startedAt: r.startedAt ? r.startedAt.toISOString() : null,
            messageSender: r.messageSender,
            messageSubject: r.messageSubject,
            messageDate: r.messageDate,
            body: r.body,
            status: r.status,
            error: r.error,
            isNew: r.isNew === 1,
          }),
        ),
        excuses: excuseRows.map(
          (e): ExcuseItem => ({
            id: e.id,
            createdAt: e.createdAt.toISOString(),
            startedAt: e.startedAt ? e.startedAt.toISOString() : null,
            dateFrom: e.dateFrom,
            dateTo: e.dateTo,
            lessons: e.lessons,
            reason: e.reason,
            status: e.status,
            error: e.error,
          }),
        ),
        bodyRequests: bodyRequestRows.map(
          (r): BodyRequestItem => ({
            id: r.id,
            createdAt: r.createdAt.toISOString(),
            startedAt: r.startedAt ? r.startedAt.toISOString() : null,
            messageSender: r.messageSender,
            messageSubject: r.messageSubject,
            messageDate: r.messageDate,
            status: r.status,
            error: r.error,
          }),
        ),
        refreshRequests: refreshRows.map(
          (r): RefreshRequestItem => ({
            id: r.id,
            createdAt: r.createdAt.toISOString(),
            startedAt: r.startedAt ? r.startedAt.toISOString() : null,
            status: r.status,
            error: r.error,
            completedAt: r.completedAt ? r.completedAt.toISOString() : null,
          }),
        ),
        deletions: deletionRows.map(
          (d): DeletionItem => ({
            id: d.id,
            createdAt: d.createdAt.toISOString(),
            startedAt: d.startedAt ? d.startedAt.toISOString() : null,
            messageSender: d.messageSender,
            messageSubject: d.messageSubject,
            messageDate: d.messageDate,
            status: d.status,
            error: d.error,
          }),
        ),
      };
    },
  }),

  requestMessageBody: defineAction({
    description:
      "Queues a fetch of one message's body text for Zośka (called automatically when the user opens a message), immediately marks the message as read in the panel snapshot (opening it in eduVulcan also marks it read there), and IMMEDIATELY spawns an agent task (ctx.agent.spawnTask) that opens the message in eduVulcan at that moment and stores the body via saveMessageBody. Returns the existing pending request instead of duplicating it (spawning is deduplicated, so the click still ensures a task is running).",
    request: z.object({
      messageSender: z.string().trim().min(1).max(300),
      messageSubject: z.string().trim().min(1).max(500),
      messageDate: z.string().max(64).default(""),
    }),
    response: queuedResponse,
    async handler(ctx, args): Promise<QueuedResponse> {
      const db = ctx.db<typeof schema>();
      // Opening = read: mark the message read in the stored snapshot
      // right away, so the panel badge/dot disappears without waiting
      // for the body fetch to complete.
      const [snap] = await db.select().from(schema.snapshot).where(eq(schema.snapshot.id, 1));
      if (snap) {
        try {
          const payload = snapshotPayloadSchema.parse({
            messages: JSON.parse(snap.messagesJson),
            plan: JSON.parse(snap.planJson),
            attendance: JSON.parse(snap.attendanceJson),
            grades: JSON.parse(snap.gradesJson),
            tasks: JSON.parse(snap.tasksJson),
          });
          const key = `${args.messageSender}|${args.messageSubject}|${args.messageDate}`;
          let changed = false;
          const updated = payload.messages.map((m) => {
            if (messageKey(m) === key && !m.read) {
              changed = true;
              return { ...m, read: true };
            }
            return m;
          });
          if (changed) {
            await db
              .update(schema.snapshot)
              .set({ messagesJson: JSON.stringify(updated) })
              .where(eq(schema.snapshot.id, 1));
          }
        } catch {
          // Snapshot parse failure should not block queueing the fetch.
        }
      }
      const [existing] = await db
        .select()
        .from(schema.bodyRequests)
        .where(
          and(
            eq(schema.bodyRequests.messageSender, args.messageSender),
            eq(schema.bodyRequests.messageSubject, args.messageSubject),
            eq(schema.bodyRequests.messageDate, args.messageDate),
            eq(schema.bodyRequests.status, "oczekuje"),
          ),
        )
        .limit(1);
      if (existing) {
        await spawnEduTask(ctx, bodyTaskMessage(existing.id), "saveMessageBody", `zoska-body-${existing.id}`);
        ctx.invalidateQueries();
        return { id: existing.id, status: "oczekuje" };
      }
      const [row] = await db
        .insert(schema.bodyRequests)
        .values({
          createdAt: new Date(),
          messageSender: args.messageSender,
          messageSubject: args.messageSubject,
          messageDate: args.messageDate,
          status: "oczekuje",
          error: "",
        })
        .returning({ id: schema.bodyRequests.id });
      if (!row) throw new Error("Nie udało się zapisać żądania pobrania treści.");
      await spawnEduTask(ctx, bodyTaskMessage(row.id), "saveMessageBody", `zoska-body-${row.id}`);
      ctx.invalidateQueries();
      return { id: row.id, status: "oczekuje" };
    },
  }),

  markMessageRead: defineAction({
    description:
      "Marks one of Zośka's messages as read in the panel snapshot (called when the user opens the message, even if its body is already stored). Opening a message in eduVulcan marks it read there, so the panel mirrors that immediately.",
    request: z.object({
      messageSender: z.string().trim().min(1).max(300),
      messageSubject: z.string().trim().min(1).max(500),
      messageDate: z.string().max(64).default(""),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<OkResponse> {
      const db = ctx.db<typeof schema>();
      const [snap] = await db.select().from(schema.snapshot).where(eq(schema.snapshot.id, 1));
      if (snap) {
        const payload = snapshotPayloadSchema.parse({
          messages: JSON.parse(snap.messagesJson),
          plan: JSON.parse(snap.planJson),
          attendance: JSON.parse(snap.attendanceJson),
          grades: JSON.parse(snap.gradesJson),
          tasks: JSON.parse(snap.tasksJson),
        });
        const key = `${args.messageSender}|${args.messageSubject}|${args.messageDate}`;
        let changed = false;
        const updated = payload.messages.map((m) => {
          if (messageKey(m) === key && !m.read) {
            changed = true;
            return { ...m, read: true };
          }
          return m;
        });
        if (changed) {
          await db
            .update(schema.snapshot)
            .set({ messagesJson: JSON.stringify(updated) })
            .where(eq(schema.snapshot.id, 1));
        }
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  requestRefresh: defineAction({
    description:
      "Starts an on-demand refresh of Zośka's eduVulcan data IMMEDIATELY: queues the refresh request and instantly spawns an agent task (ctx.agent.spawnTask) with a FAST PATH and a hard target of under 30 seconds: one browser task, no UI clicking — the data is fetched via API calls inside the logged-in session (fetch with the page's anti-CSRF headers: wiadomości Odebrane/Skrzynki, uczen Context/PlanZajec/Frekwencja/SprawdzianyZadaniaDomowe/Oceny), all independent calls in parallel in a single page script. Messages are fetched as list headers only (sender, subject, date, read flag): no message is opened and no body is fetched during a refresh, because bodies are fetched separately, only when the user opens a message in the panel; sections still fresh in the snapshot (younger than 30 minutes: plan, grades, tasks) are skipped and only message headers plus today's attendance are always fetched; subject averages are taken ready-made from eduVulcan (never computed from points) — then the complete merged snapshot is saved once via saveSnapshot. No duplication: a FRESH pending request (younger than the 10-minute stale threshold) is returned as-is and its task is (re)started single-flight by dedupe key — extra clicks never create a second request or a duplicate task. A STALE pending request (older than ~10 minutes — well above a normal fetch — its task presumed stuck) is unlocked instead: it is marked failed ('blad') and replaced by a brand-new request with a new dedupe key, so a 'Ponów' click always starts a genuinely new task. The panel polls for the whole life of a pending refresh and saveSnapshot invalidates its queries, so the view refreshes itself once the snapshot is saved.",
    request: z.object({}),
    response: queuedResponse,
    async handler(ctx): Promise<QueuedResponse> {
      const db = ctx.db<typeof schema>();
      const pendings = await db
        .select()
        .from(schema.refreshRequests)
        .where(eq(schema.refreshRequests.status, "oczekuje"))
        .orderBy(asc(schema.refreshRequests.id));
      const now = new Date();
      const fresh = pendings.find(
        (r) => now.getTime() - r.createdAt.getTime() <= REFRESH_STALE_MS,
      );
      // Unlock stuck requests: any pending request that is not the
      // fresh one is marked failed so it stops blocking the panel, and
      // the retry below proceeds with a new request.
      for (const r of pendings) {
        if (fresh && r.id === fresh.id) continue;
        await db
          .update(schema.refreshRequests)
          .set({
            status: "blad",
            error: "Poprzednie pobieranie przekroczyło 10 minut — odblokowane ponownym kliknięciem.",
            completedAt: now,
          })
          .where(eq(schema.refreshRequests.id, r.id));
      }
      if (fresh) {
        // Still (re)start the immediate task: dedupe makes this
        // single-flight, so a request queued earlier without a running
        // task (e.g. spawn failed) gets its task now — without ever
        // duplicating the request or the fetch.
        await spawnEduTask(ctx, refreshTaskMessage(fresh.id), "saveSnapshot", `zoska-refresh-${fresh.id}`);
        ctx.invalidateQueries();
        return { id: fresh.id, status: "oczekuje" };
      }
      const [row] = await db
        .insert(schema.refreshRequests)
        .values({ createdAt: now, status: "oczekuje", error: "" })
        .returning({ id: schema.refreshRequests.id });
      if (!row) throw new Error("Nie udało się zapisać żądania odświeżenia.");
      await spawnEduTask(ctx, refreshTaskMessage(row.id), "saveSnapshot", `zoska-refresh-${row.id}`);
      ctx.invalidateQueries();
      return { id: row.id, status: "oczekuje" };
    },
  }),

  markStarted: defineAction({
    description:
      "Marks one on-demand queue item as STARTED (sets startedAt, status stays 'oczekuje'): kind='refresh'|'body'|'reply'|'deletion'|'excuse'. The spawned priority task must call this as its very first step, so the panel can distinguish 'W kolejce' (spawned, not yet started, startedAt null) from the in-progress state ('Pobieram z eduVulcan…' / wysyłanie / usuwanie). Idempotent: only the first call sets startedAt. Requires Zośka's pupil key.",
    request: z.object({
      pupilKey: z.string().min(1).max(200),
      kind: z.enum(["refresh", "body", "reply", "deletion", "excuse"]),
      id: z.number().int().positive(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<OkResponse> {
      requirePupilKey(args.pupilKey);
      const db = ctx.db<typeof schema>();
      const now = new Date();
      if (args.kind === "refresh") {
        const [row] = await db
          .select()
          .from(schema.refreshRequests)
          .where(eq(schema.refreshRequests.id, args.id));
        if (row && row.status === "oczekuje" && !row.startedAt) {
          await db
            .update(schema.refreshRequests)
            .set({ startedAt: now })
            .where(eq(schema.refreshRequests.id, args.id));
        }
      } else if (args.kind === "body") {
        const [row] = await db
          .select()
          .from(schema.bodyRequests)
          .where(eq(schema.bodyRequests.id, args.id));
        if (row && row.status === "oczekuje" && !row.startedAt) {
          await db
            .update(schema.bodyRequests)
            .set({ startedAt: now })
            .where(eq(schema.bodyRequests.id, args.id));
        }
      } else if (args.kind === "reply") {
        const [row] = await db.select().from(schema.replies).where(eq(schema.replies.id, args.id));
        if (row && row.status === "oczekuje" && !row.startedAt) {
          await db
            .update(schema.replies)
            .set({ startedAt: now })
            .where(eq(schema.replies.id, args.id));
        }
      } else if (args.kind === "deletion") {
        const [row] = await db
          .select()
          .from(schema.deletions)
          .where(eq(schema.deletions.id, args.id));
        if (row && row.status === "oczekuje" && !row.startedAt) {
          await db
            .update(schema.deletions)
            .set({ startedAt: now })
            .where(eq(schema.deletions.id, args.id));
        }
      } else {
        const [row] = await db.select().from(schema.excuses).where(eq(schema.excuses.id, args.id));
        if (row && row.status === "oczekuje" && !row.startedAt) {
          await db
            .update(schema.excuses)
            .set({ startedAt: now })
            .where(eq(schema.excuses.id, args.id));
        }
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  listRefreshRequests: defineAction({
    description:
      "Returns Zośka's pending on-demand refresh requests (status 'oczekuje'), oldest first. Each request is a FAST, headers-only refresh (hard target: under 30 seconds): the agent task spawned by requestRefresh (or the background monitoring as fallback) reads the stored snapshot via getSnapshot, then fetches the data via API calls inside the logged-in eduVulcan session (fetch with the page's anti-CSRF headers: wiadomości Odebrane/Skrzynki, uczen Context/PlanZajec/Frekwencja/SprawdzianyZadaniaDomowe/Oceny), all independent calls in parallel in one page script — never by clicking through UI views. For messages it fetches list headers only (sender, subject, date, read flag) and must NOT open any message or fetch any body (bodies are fetched separately, only when the user opens a message in the panel); sections still fresh in the snapshot (younger than 30 minutes: plan, grades, tasks) are skipped — only message headers plus today's attendance are always fetched; subject averages read ready-made from eduVulcan's Oceny API (never computed) — then save the complete merged snapshot in one saveSnapshot call. Requires Zośka's pupil key.",
    request: z.object({ pupilKey: z.string().min(1).max(200) }),
    response: z.object({ requests: z.array(refreshRequestItemSchema) }),
    async handler(ctx, args): Promise<{ requests: RefreshRequestItem[] }> {
      requirePupilKey(args.pupilKey);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.refreshRequests)
        .where(eq(schema.refreshRequests.status, "oczekuje"))
        .orderBy(schema.refreshRequests.id)
        .limit(100);
      return {
        requests: rows.map(
          (r): RefreshRequestItem => ({
            id: r.id,
            createdAt: r.createdAt.toISOString(),
            startedAt: r.startedAt ? r.startedAt.toISOString() : null,
            status: r.status,
            error: r.error,
            completedAt: r.completedAt ? r.completedAt.toISOString() : null,
          }),
        ),
      };
    },
  }),

  markRefreshRequest: defineAction({
    description:
      "Marks one of Zośka's on-demand refresh requests as done ('wykonane') or failed ('blad', with an error note) after the background monitoring fetched and saved a fresh snapshot. Requires Zośka's pupil key.",
    request: z.object({
      pupilKey: z.string().min(1).max(200),
      id: z.number().int().positive(),
      status: z.enum(["wykonane", "blad"]),
      error: z.string().max(1000).default(""),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<OkResponse> {
      requirePupilKey(args.pupilKey);
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.refreshRequests)
        .set({
          status: args.status,
          error: args.status === "blad" ? args.error : "",
          completedAt: new Date(),
        })
        .where(eq(schema.refreshRequests.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  queueDeletion: defineAction({
    description:
      "Queues a deletion of one of Zośka's eduVulcan messages (called when the user taps 'Usuń' on the message). The message moves to the panel's Kosz (trash) right away and leaves the inbox, and an agent task is IMMEDIATELY spawned (ctx.agent.spawnTask) that moves it to trash in eduVulcan (MoveTrash) at that moment and confirms via markDeletion, which updates its deletion status shown in the Kosz. Returns the existing pending deletion instead of duplicating it (spawning is deduplicated, so the click still ensures a task is running).",
    request: z.object({
      messageSender: z.string().trim().min(1).max(300),
      messageSubject: z.string().trim().min(1).max(500),
      messageDate: z.string().max(64).default(""),
    }),
    response: queuedResponse,
    async handler(ctx, args): Promise<QueuedResponse> {
      const db = ctx.db<typeof schema>();
      const [existing] = await db
        .select()
        .from(schema.deletions)
        .where(
          and(
            eq(schema.deletions.messageSender, args.messageSender),
            eq(schema.deletions.messageSubject, args.messageSubject),
            eq(schema.deletions.messageDate, args.messageDate),
            eq(schema.deletions.status, "oczekuje"),
          ),
        )
        .limit(1);
      if (existing) {
        await spawnEduTask(ctx, deletionTaskMessage(existing.id), "markDeletion", `zoska-deletion-${existing.id}`);
        ctx.invalidateQueries();
        return { id: existing.id, status: "oczekuje" };
      }
      const [row] = await db
        .insert(schema.deletions)
        .values({
          createdAt: new Date(),
          messageSender: args.messageSender,
          messageSubject: args.messageSubject,
          messageDate: args.messageDate,
          status: "oczekuje",
          error: "",
        })
        .returning({ id: schema.deletions.id });
      if (!row) throw new Error("Nie udało się zapisać żądania usunięcia.");
      await spawnEduTask(ctx, deletionTaskMessage(row.id), "markDeletion", `zoska-deletion-${row.id}`);
      ctx.invalidateQueries();
      return { id: row.id, status: "oczekuje" };
    },
  }),

  listPendingDeletions: defineAction({
    description:
      "Returns Zośka's pending message deletions (status 'oczekuje'), oldest first, for the agent task spawned by queueDeletion (or the background monitoring as fallback) to move those messages to trash in eduVulcan (MoveTrash) and confirm with markDeletion. Requires Zośka's pupil key.",
    request: z.object({ pupilKey: z.string().min(1).max(200) }),
    response: z.object({ deletions: z.array(deletionItemSchema) }),
    async handler(ctx, args): Promise<{ deletions: DeletionItem[] }> {
      requirePupilKey(args.pupilKey);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.deletions)
        .where(eq(schema.deletions.status, "oczekuje"))
        .orderBy(schema.deletions.id)
        .limit(100);
      return {
        deletions: rows.map(
          (d): DeletionItem => ({
            id: d.id,
            createdAt: d.createdAt.toISOString(),
            startedAt: d.startedAt ? d.startedAt.toISOString() : null,
            messageSender: d.messageSender,
            messageSubject: d.messageSubject,
            messageDate: d.messageDate,
            status: d.status,
            error: d.error,
          }),
        ),
      };
    },
  }),

  markDeletion: defineAction({
    description:
      "Marks one of Zośka's message deletions as done ('usunieta') or failed ('blad', with an error note) after the background monitoring attempted the MoveTrash in eduVulcan. The message itself stays in the snapshot: with a pending or confirmed deletion it is shown in the panel's Kosz (trash) instead of the inbox, with its deletion status and any fetched body. Requires Zośka's pupil key.",
    request: z.object({
      pupilKey: z.string().min(1).max(200),
      id: z.number().int().positive(),
      status: z.enum(["usunieta", "blad"]),
      error: z.string().max(1000).default(""),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<OkResponse> {
      requirePupilKey(args.pupilKey);
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.deletions)
        .set({
          status: args.status,
          error: args.status === "blad" ? args.error : "",
          completedAt: new Date(),
        })
        .where(eq(schema.deletions.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  listBodyRequests: defineAction({
    description:
      "Returns Zośka's pending message-body fetch requests (status 'oczekuje'), oldest first, for the agent task spawned by requestMessageBody (or the background monitoring as fallback) to open in eduVulcan and answer with saveMessageBody. Requires Zośka's pupil key.",
    request: z.object({ pupilKey: z.string().min(1).max(200) }),
    response: z.object({ requests: z.array(bodyRequestItemSchema) }),
    async handler(ctx, args): Promise<{ requests: BodyRequestItem[] }> {
      requirePupilKey(args.pupilKey);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.bodyRequests)
        .where(eq(schema.bodyRequests.status, "oczekuje"))
        .orderBy(schema.bodyRequests.id)
        .limit(100);
      return {
        requests: rows.map(
          (r): BodyRequestItem => ({
            id: r.id,
            createdAt: r.createdAt.toISOString(),
            startedAt: r.startedAt ? r.startedAt.toISOString() : null,
            messageSender: r.messageSender,
            messageSubject: r.messageSubject,
            messageDate: r.messageDate,
            status: r.status,
            error: r.error,
          }),
        ),
      };
    },
  }),

  saveMessageBody: defineAction({
    description:
      "Stores the fetched body text of one of Zośka's messages into the snapshot (matching by sender+subject+date), marks the message read, and resolves its pending body requests as 'pobrana'. Called by the background monitoring after opening the message in eduVulcan. Requires Zośka's pupil key.",
    request: z.object({
      pupilKey: z.string().min(1).max(200),
      messageSender: z.string().min(1).max(300),
      messageSubject: z.string().min(1).max(500),
      messageDate: z.string().max(64).default(""),
      body: z.string().max(20000),
    }),
    response: savedBodyResponse,
    async handler(ctx, args): Promise<SavedBodyResponse> {
      requirePupilKey(args.pupilKey);
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.snapshot).where(eq(schema.snapshot.id, 1));
      if (!row) throw new Error("Brak zapisanej migawki — nie ma gdzie zapisać treści.");
      const payload = snapshotPayloadSchema.parse({
        messages: JSON.parse(row.messagesJson),
        plan: JSON.parse(row.planJson),
        attendance: JSON.parse(row.attendanceJson),
        grades: JSON.parse(row.gradesJson),
        tasks: JSON.parse(row.tasksJson),
      });
      const key = `${args.messageSender}|${args.messageSubject}|${args.messageDate}`;
      let found = false;
      const messages = payload.messages.map((m) => {
        if (messageKey(m) === key) {
          found = true;
          return { ...m, body: args.body, read: true };
        }
        return m;
      });
      if (found) {
        await db
          .update(schema.snapshot)
          .set({ messagesJson: JSON.stringify(messages) })
          .where(eq(schema.snapshot.id, 1));
        await db
          .update(schema.bodyRequests)
          .set({ status: "pobrana", error: "" })
          .where(
            and(
              eq(schema.bodyRequests.messageSender, args.messageSender),
              eq(schema.bodyRequests.messageSubject, args.messageSubject),
              eq(schema.bodyRequests.messageDate, args.messageDate),
              eq(schema.bodyRequests.status, "oczekuje"),
            ),
          );
      }
      ctx.invalidateQueries();
      return { ok: true, found };
    },
  }),

  markBodyRequest: defineAction({
    description:
      "Marks one of Zośka's message-body fetch requests as fetched ('pobrana') or failed ('blad', with an error note) when the background monitoring could not store the body through saveMessageBody. Requires Zośka's pupil key.",
    request: z.object({
      pupilKey: z.string().min(1).max(200),
      id: z.number().int().positive(),
      status: z.enum(["pobrana", "blad"]),
      error: z.string().max(1000).default(""),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<OkResponse> {
      requirePupilKey(args.pupilKey);
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.bodyRequests)
        .set({
          status: args.status,
          error: args.status === "blad" ? args.error : "",
        })
        .where(eq(schema.bodyRequests.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  listPendingReplies: defineAction({
    description:
      "Returns Zośka's outgoing messages waiting to be sent (status 'oczekuje'), oldest first, for the agent task spawned by queueReply/queueNewMessage (or the background monitoring as fallback) to send through eduVulcan immediately. Items with isNew=true are brand-new messages composed via 'Napisz' (messageSender is the recipient, messageSubject the subject — send as a new message, not a reply); isNew=false items are replies to the named message. Requires Zośka's pupil key.",
    request: z.object({ pupilKey: z.string().min(1).max(200) }),
    response: z.object({ replies: z.array(replyItemSchema) }),
    async handler(ctx, args): Promise<{ replies: ReplyItem[] }> {
      requirePupilKey(args.pupilKey);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.replies)
        .where(eq(schema.replies.status, "oczekuje"))
        .orderBy(schema.replies.id)
        .limit(100);
      return {
        replies: rows.map(
          (r): ReplyItem => ({
            id: r.id,
            createdAt: r.createdAt.toISOString(),
            startedAt: r.startedAt ? r.startedAt.toISOString() : null,
            messageSender: r.messageSender,
            messageSubject: r.messageSubject,
            messageDate: r.messageDate,
            body: r.body,
            status: r.status,
            error: r.error,
            isNew: r.isNew === 1,
          }),
        ),
      };
    },
  }),

  markReply: defineAction({
    description:
      "Marks one of Zośka's outgoing messages (reply or new message) as sent ('wyslana') or failed ('blad', with an error note). 'wyslana' may only be reported after the background monitoring verified in eduVulcan that the message actually appears there as sent (e.g. in the sent folder on the web) — not merely after submitting the send form. Requires Zośka's pupil key.",
    request: markRequest,
    response: okResponse,
    async handler(ctx, args): Promise<OkResponse> {
      requirePupilKey(args.pupilKey);
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.replies)
        .set({
          status: args.status,
          error: args.status === "blad" ? args.error : "",
          sentAt: args.status === "wyslana" ? new Date() : null,
        })
        .where(eq(schema.replies.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  listPendingExcuses: defineAction({
    description:
      "Returns Zośka's absence excuses still waiting to be submitted (status 'oczekuje'), oldest first, for the agent task spawned by queueExcuse (or the background monitoring as fallback) to submit in eduVulcan immediately — the user's click on Wyślij in the form is the confirmation. Requires Zośka's pupil key.",
    request: z.object({ pupilKey: z.string().min(1).max(200) }),
    response: z.object({ excuses: z.array(excuseItemSchema) }),
    async handler(ctx, args): Promise<{ excuses: ExcuseItem[] }> {
      requirePupilKey(args.pupilKey);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.excuses)
        .where(eq(schema.excuses.status, "oczekuje"))
        .orderBy(schema.excuses.id)
        .limit(100);
      return {
        excuses: rows.map(
          (e): ExcuseItem => ({
            id: e.id,
            createdAt: e.createdAt.toISOString(),
            startedAt: e.startedAt ? e.startedAt.toISOString() : null,
            dateFrom: e.dateFrom,
            dateTo: e.dateTo,
            lessons: e.lessons,
            reason: e.reason,
            status: e.status,
            error: e.error,
          }),
        ),
      };
    },
  }),

  markExcuse: defineAction({
    description:
      "Marks one of Zośka's queued absence excuses as submitted ('wyslana') or failed ('blad', with an error note) after the background monitoring attempted the submission in eduVulcan. Requires Zośka's pupil key.",
    request: markRequest,
    response: okResponse,
    async handler(ctx, args): Promise<OkResponse> {
      requirePupilKey(args.pupilKey);
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.excuses)
        .set({
          status: args.status,
          error: args.status === "blad" ? args.error : "",
          sentAt: args.status === "wyslana" ? new Date() : null,
        })
        .where(eq(schema.excuses.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;
