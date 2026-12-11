// Actions for Zośka's personal eduVulcan panel (read-only).
//
// This panel never talks to eduVulcan and never sees any login or
// password. The guardian logs in to eduVulcan in the Muse browser; the
// background monitoring reads the diary there and stores what it found
// through `saveSnapshot` — the same payload contract as the parent's
// Zośka panel, so one monitoring write can feed both. The UI reads the
// stored snapshot through `getSnapshot`. Before the first save,
// `getSnapshot` reports `hasSnapshot: false` and the panel shows an
// honest empty state.
//
// Zośka's pupil key lives only here, on the server: it is never returned
// by any action and never rendered in the UI. `saveSnapshot` requires
// the caller to present it, which binds snapshot writes to Zośka's
// record in eduVulcan (tenant katowice).
//
// Read-only by design: there are no reply, excuse or deletion actions
// here at all. Message bodies are shown only when a snapshot already
// carries them — and a refresh NEVER fetches bodies: it saves only the
// message list (headers). A body is fetched solely on demand, when the
// user taps the refresh icon in the single-message view
// (`requestMessageBody` queues a row in `body_requests` and spawns the
// fetching task; `saveMessageBody` stores the result). Bodies already
// stored survive every refresh through the server-side merge in
// `saveSnapshot`. The other on-demand action is a data
// refresh, with the same contract as the parent Zośka panel: tapping
// „Odśwież” queues a row in `refresh_requests` and IMMEDIATELY spawns an
// agent task (ctx.agent.spawnTask) that fetches a fresh snapshot from
// eduVulcan at that moment; `getSnapshot` reports the refresh state
// (pending / phase kolejka vs pobieranie / stale) so the panel can show
// the live status under the tabs, exactly like Zośka's panel.
//
// Refresh is incremental: `saveSnapshot` merges the incoming snapshot
// with the stored one before saving. A message that already has a body
// in the stored snapshot keeps that body even when the new snapshot
// carries the same message without one — so the monitoring only ever
// has to open messages that are new or whose body is still missing,
// never ones it already fetched. The response reports how many bodies
// were carried over (`bodiesReused`), which is how the caller can tell
// the merge happened.
//
// Averages are NOT computed here or in the UI: eduVulcan shows its own
// per-subject average, and the monitoring copies that value verbatim
// into the snapshot's `averages` list. The panel displays it as-is and
// shows no average for a subject eduVulcan did not provide one for.

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import * as schema from "./schema";

// Server-only pupil identifier for eduVulcan. Do not expose.
const PUPIL_KEY = "{{KLUCZ_UCZNIA}}";

// A refresh task logs into eduVulcan through the browser session and
// fetches the diary incrementally — even so it can legitimately take
// minutes, so the stale threshold stays well above a normal fetch (same
// value and reasoning as the parent Zośka panel). A request still
// pending after this long is treated as genuinely stuck: getSnapshot
// flags it as stale, the panel offers „Ponów”, and a new requestRefresh
// click supersedes it with a fresh request (new id = new dedupe key).
const REFRESH_STALE_MS = 10 * 60 * 1000;
// Hard budget for one on-demand fetch: after ~90 s the task must stop
// fetching and save what it has via savePartialSnapshot (status
// "czesciowe") instead of running on. A started request older than
// this plus grace is treated as stuck and can be superseded.
const REFRESH_BUDGET_MS = 90 * 1000;
const REFRESH_STARTED_STALE_MS = REFRESH_BUDGET_MS + 60 * 1000;
const ACTIVE_REFRESH_STATUSES = ["oczekuje", "w_trakcie"] as const;
type RefreshStatus = "oczekuje" | "w_trakcie" | "wykonane" | "czesciowe" | "blad";
const isActiveRefresh = (status: string): boolean =>
  status === "oczekuje" || status === "w_trakcie";
function refreshIsStale(
  r: { status: string; createdAt: Date; startedAt: Date | null },
  nowMs: number,
): boolean {
  if (!isActiveRefresh(r.status)) return false;
  if (r.startedAt) return nowMs - r.startedAt.getTime() > REFRESH_STARTED_STALE_MS;
  return nowMs - r.createdAt.getTime() > REFRESH_STALE_MS;
}
// Stage timings measured server-side from the queue row timestamps.
function stageTimings(
  r: { createdAt: Date; startedAt: Date | null },
  saveStartedAt: Date,
  completedAt: Date,
): { queueMs: number | null; fetchMs: number | null; saveMs: number; totalMs: number } {
  return {
    queueMs: r.startedAt ? Math.max(0, r.startedAt.getTime() - r.createdAt.getTime()) : null,
    fetchMs: r.startedAt ? Math.max(0, saveStartedAt.getTime() - r.startedAt.getTime()) : null,
    saveMs: Math.max(0, completedAt.getTime() - saveStartedAt.getTime()),
    totalMs: Math.max(0, completedAt.getTime() - r.createdAt.getTime()),
  };
}

const messageSchema = z.object({
  sender: z.string().max(300),
  subject: z.string().max(500),
  // eduVulcan wall-clock date string, stored and shown verbatim.
  date: z.string().max(64),
  read: z.boolean(),
  // Message body text, present only when the monitoring's snapshot
  // already includes it. Empty means "not in the snapshot".
  body: z.string().max(20000).default(""),
});

const lessonSchema = z.object({
  start: z.string().max(16),
  end: z.string().max(16),
  subject: z.string().max(200),
  room: z.string().max(100).default(""),
  teacher: z.string().max(200).default(""),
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
  // Za co ocena — opis / kategoria z eduVulcan (np. „Sprawdzian”, „Kartkówka”, temat).
  description: z.string().max(1000).default(""),
  // Waga oceny w dzienniku, tekstowo jak w eduVulcan (np. „3”, „1”).
  weight: z.string().max(50).default(""),
  // Nauczyciel, który wystawił ocenę.
  teacher: z.string().max(300).default(""),
});

const taskSchema = z.object({
  date: z.string().max(64),
  subject: z.string().max(200),
  // "zadanie domowe", "sprawdzian", "kartkówka" or "" when unknown.
  kind: z.string().max(60).default(""),
  description: z.string().max(2000).default(""),
});

// Średnia przedmiotu dokładnie tak, jak pokazuje ją sam eduVulcan
// (np. „45,50”) — kopiowana z dziennika przez monitoring, nigdy
// liczona przez panel.
const averageSchema = z.object({
  subject: z.string().max(200),
  average: z.string().max(60),
});

const snapshotPayloadSchema = z.object({
  messages: z.array(messageSchema).max(500),
  plan: z.array(planDaySchema).max(14),
  attendance: attendanceSchema,
  grades: z.array(gradeSchema).max(1000),
  tasks: z.array(taskSchema).max(500),
  // Starsze migawki bez średnich z eduVulcan: pusta lista, panel nie
  // pokazuje wtedy żadnej średniej.
  averages: z.array(averageSchema).max(200).default([]),
});

type SnapshotPayload = z.infer<typeof snapshotPayloadSchema>;

const emptyAttendance: z.infer<typeof attendanceSchema> = { stats: [], entries: [] };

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

const getSnapshotResponse = z.object({
  hasSnapshot: z.boolean(),
  fetchedAt: z.string().nullable(),
  // True while an on-demand refresh is queued (status oczekuje).
  refreshPending: z.boolean(),
  // True when the pending refresh is older than REFRESH_STALE_MS — its
  // task is presumed stuck, so the panel offers „Ponów” instead of
  // blocking on it.
  refreshStale: z.boolean(),
  // When the latest refresh was requested (ISO), null if never.
  refreshRequestedAt: z.string().nullable(),
  // When the spawned task actually started the latest refresh (ISO),
  // null while it is still queued. Set by markStarted.
  refreshStartedAt: z.string().nullable(),
  // Phase of the latest refresh: "kolejka" = task spawned but not yet
  // started (panel shows „W kolejce”), "pobieranie" = task started and
  // is fetching from eduVulcan (panel shows „Pobieram z eduVulcan…”),
  // "brak" = no pending refresh.
  refreshPhase: z.enum(["brak", "kolejka", "pobieranie"]),
  // Status of the latest refresh request, null if never requested.
  refreshStatus: z
    .enum(["oczekuje", "w_trakcie", "wykonane", "czesciowe", "blad"])
    .nullable(),
  // When the latest refresh finished (ISO), null while active/never.
  refreshCompletedAt: z.string().nullable(),
  // Stage timings of the latest refresh in ms (null = not measured yet):
  // kolejka / pobieranie / zapis / łącznie.
  refreshTimings: z.object({
    queueMs: z.number().nullable(),
    fetchMs: z.number().nullable(),
    saveMs: z.number().nullable(),
    totalMs: z.number().nullable(),
  }),
  refreshError: z.string(),
  // Sections saved by a partial save (empty unless czesciowe).
  refreshPartialSections: z.array(z.string()),
  // Single-message body fetch requests (newest first) — the message
  // view matches its own request here to show „W kolejce” /
  // „Pobieram treść…” / błąd for the on-demand body fetch.
  bodyRequests: z.array(bodyRequestItemSchema),
  messages: z.array(messageSchema),
  plan: z.array(planDaySchema),
  attendance: attendanceSchema,
  grades: z.array(gradeSchema),
  tasks: z.array(taskSchema),
  averages: z.array(averageSchema),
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
  // Ile treści wiadomości przejęto z poprzedniej migawki, bo nowa
  // migawka niosła te wiadomości bez treści — monitoring nie musi ich
  // otwierać ponownie.
  bodiesReused: z.number(),
  counts: z.object({
    messages: z.number(),
    grades: z.number(),
    attendance: z.number(),
    tasks: z.number(),
  }),
});

type SaveSnapshotResponse = z.infer<typeof saveSnapshotResponse>;

const refreshRequestItemSchema = z.object({
  id: z.number(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  status: z.enum(["oczekuje", "w_trakcie", "wykonane", "czesciowe", "blad"]),
  error: z.string(),
  completedAt: z.string().nullable(),
  queueMs: z.number().nullable(),
  fetchMs: z.number().nullable(),
  saveMs: z.number().nullable(),
  totalMs: z.number().nullable(),
  partialSections: z.array(z.string()),
});

type RefreshRequestItem = z.infer<typeof refreshRequestItemSchema>;

const savedBodyResponse = z.object({ ok: z.literal(true), found: z.boolean() });
type SavedBodyResponse = z.infer<typeof savedBodyResponse>;

const queuedResponse = z.object({
  id: z.number(),
  status: z.enum(["oczekuje", "w_trakcie"]),
});
type QueuedResponse = z.infer<typeof queuedResponse>;

const okResponse = z.object({ ok: z.literal(true) });
type OkResponse = z.infer<typeof okResponse>;

function requirePupilKey(pupilKey: string): void {
  if (pupilKey !== PUPIL_KEY) {
    throw new Error("Nieprawidłowy klucz ucznia.");
  }
}

// --- Immediate on-demand refresh via ctx.agent.spawnTask ----------------
//
// Clicking „Odśwież” must start the eduVulcan work AT THAT MOMENT — not
// wait for the next background-monitoring run — so requestRefresh
// spawns an agent task immediately after writing its queue row, exactly
// like the parent Zośka panel. The spawned task is the user's own
// agent: it uses the guardian's logged-in eduVulcan session in the Muse
// browser (tenant katowice, Zośka), fetches incrementally, and writes
// the result back through this space's saveSnapshot (slug
// "zofia-osobisty"), reading Zośka's pupil key from the PUPIL_KEY
// constant in this file — the key itself is never put in the task
// message, never returned to the client and never rendered in the UI.
//
// spawnTask is single-flighted by dedupeKey, so a repeated click while
// the same job is already running returns the existing task instead of
// starting duplicate work. If spawning fails, the queue row stays with
// status "oczekuje" and the periodic background monitoring remains the
// fallback — the queue action itself still succeeds. spawnTask has no
// priority option, so priority is expressed in the task message itself:
// an explicit PRIORYTET header telling the agent to pre-empt routine
// monitoring on the single shared browser.

const PRIORITY_HEADER =
  "PRIORYTET — ŻĄDANIE NA ŻĄDANIE UŻYTKOWNIKA: obsłuż natychmiast, w pierwszej kolejności, przed rutynowym monitoringiem. " +
  "Nie czekaj na monitoring ani na jego kolejkę — przeglądarka jest jedna, a to żądanie ma pierwszeństwo przed cyklicznym monitoringiem. " +
  "Jeśli trwa rutynowe pobieranie monitoringu, przerwij je / odłóż i najpierw wykonaj to zadanie. ";

const COMMON_TASK_RULES =
  PRIORITY_HEADER +
  "Zasady: pracuj na przestrzeni o slugu \"zofia-osobisty\" (akcje wywołuj przez narzędzie artifact dla tego slugu). " +
  "Klucz ucznia (pupilKey) odczytaj ze stałej PUPIL_KEY w pliku server/src/actions.ts przestrzeni zofia-osobisty — nie wypisuj go w czacie ani w podsumowaniu. " +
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
    `PRIORYTET: Natychmiastowe odświeżenie danych Zośki z eduVulcan na żądanie użytkownika (żądanie odświeżenia id=${requestId} w panelu zofia-osobisty). ` +
    COMMON_TASK_RULES +
    ` Kroki: 0) NA SAMYM STARCIE, jako pierwszą czynność, wywołaj markStarted (z pupilKey, kind="refresh", id=${requestId}) — panel zmieni wtedy status z „W kolejce" na „Pobieram…". Nie pomijaj tego kroku. ` +
    "1) TWARDY LIMIT CZASU ~90 SEKUND od markStarted: jedno zadanie przeglądarki, bez kolejnych tur i bez zwłoki. Jeśli po ~75-90 s nie masz kompletu, PRZERWIJ pobieranie i zapisz to, co masz, przez savePartialSnapshot (z pupilKey, requestId="+requestId+", sections = TYLKO faktycznie pobrane sekcje) — zapis częściowy scala się z migawką i NIE kasuje brakujących sekcji; status zmieni się na częściowe. Nigdy nie zapisuj pustych sekcji jako zastępstwa brakujących. " +
    "2) SZYBKA ŚCIEŻKA — API, NIE KLIKANIE: danych NIE zbieraj klikając po widokach UI jeden po drugim. W zalogowanej sesji eduVulcan wykonaj wywołania API fetch z poziomu strony (z jej nagłówkami anty-CSRF, tak jak robi to sama aplikacja eduVulcan): wiadomości — Odebrane/Skrzynki; uczeń — Context, PlanZajec, Frekwencja, SprawdzianyZadaniaDomowe, Oceny. Wszystkie niezależne wywołania wykonaj RÓWNOLEGLE w JEDNYM skrypcie strony (Promise.all), nie sekwencyjnie. " +
    "3) ZAKRES — TYLKO TO, CO POTRZEBNE: najpierw wywołaj getSnapshot panelu zofia-osobisty. Sekcje świeże w migawce (zapisane mniej niż 30 minut temu: plan lekcji, oceny wraz ze średnimi, zadania i sprawdziany) POMIŃ w całości — przepisz je do zapisywanej migawki bez zmian. Pobierz zawsze tylko: nagłówki wiadomości oraz frekwencję na dziś (wpisy z bieżącego dnia; statystyki tylko, gdy zmieniły się względem migawki). Starszą lub brakującą migawkę uzupełnij pełnym pobraniem brakujących sekcji tą samą szybką ścieżką. " +
    "4) WIADOMOŚCI — TYLKO LISTA, BEZ TREŚCI: wiadomości pobieraj wyłącznie jako listę/nagłówki (nadawca, temat, data, czy przeczytana). NIE otwieraj ŻADNEJ wiadomości i NIE pobieraj treści (body) podczas odświeżania — treść pobiera wyłącznie osobne żądanie z widoku pojedynczej wiadomości (requestMessageBody / saveMessageBody), dopiero po kliknięciu ikonki przez użytkownika. " +
    "5) ŚREDNIE przedmiotów pobierz GOTOWE z eduVulcan (odpowiedź Oceny / kolumna „Średnia”) i zapisz je w polu averages migawki dokładnie tak, jak pokazuje je eduVulcan (np. „45,50”) — NIE licz ich samodzielnie z punktów ani wag. Dotyczy tylko sytuacji, gdy sekcja ocen jest faktycznie pobierana (nie jest świeża w migawce). " +
    "6) ZAPIS RAZ, NA KOŃCU: komplet zapisz JEDNYM wywołaniem saveSnapshot (z pupilKey i requestId="+requestId+"; pole body PUSTE przy wszystkich wiadomościach — treści zachowa scalenie serwera) i NATYCHMIAST ZAKOŃCZ. Niekomplet w limicie ~90 s zapisz przez savePartialSnapshot (krok 1), nie przez saveSnapshot z pustymi sekcjami. Oceny/punkty 0-100 i średnie kopiuj dokładnie z eduVulcan, nigdy nie licz samodzielnie. Panel jest tylko do odczytu: żadnych odpowiedzi, usprawiedliwień ani kasowania. " +
    "7) Sprawdzaj WYŁĄCZNIE Zośkę — nie sprawdzaj innych dzieci (Ela, Bartek) ani ich paneli. " +
    "8) Jeśli pobranie się nie powiedzie, wywołaj markRefreshRequest dla tego żądania ze statusem blad i krótkim opisem błędu."
  );
}

function bodyTaskMessage(requestId: number): string {
  return (
    `PRIORYTET: Natychmiastowe pobranie treści jednej wiadomości Zośki z eduVulcan na żądanie użytkownika (żądanie treści id=${requestId} w panelu zofia-osobisty; użytkownik właśnie kliknął ikonkę odświeżania w widoku tej wiadomości). ` +
    COMMON_TASK_RULES +
    ` Kroki: 0) NA SAMYM STARCIE wywołaj markStarted (z pupilKey, kind="body", id=${requestId}) — panel zmieni status z „W kolejce" na pobieranie treści. ` +
    "1) Wywołaj listBodyRequests (z pupilKey) i znajdź żądanie o tym id — nadawca, temat i data identyfikują wiadomość. " +
    "2) Otwórz TYLKO tę jedną wiadomość w eduVulcan (otwarcie oznacza ją tam jako przeczytaną — użytkownik tego chce) i skopiuj jej pełną treść. Nie pobieraj treści żadnych innych wiadomości. " +
    "3) Zapisz treść wywołaniem saveMessageBody (z pupilKey, ten sam nadawca/temat/data, body = treść) — zapis oznacza wiadomość jako przeczytaną w migawce i rozwiązuje żądanie jako pobrana. " +
    "4) Jeśli wiadomości nie da się otworzyć lub treści nie ma, wywołaj markBodyRequest dla tego żądania ze statusem blad i krótkim opisem błędu."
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
  | "refreshCompletedAt"
  | "refreshTimings"
  | "refreshError"
  | "refreshPartialSections"
  | "bodyRequests"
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
    averages: payload.averages,
  };
}

const messageKey = (m: z.infer<typeof messageSchema>) => `${m.sender}|${m.subject}|${m.date}`;
const gradeKey = (g: z.infer<typeof gradeSchema>) =>
  `${g.subject}|${g.grade}|${g.date}|${g.description}|${g.weight}|${g.teacher}`;
const attendanceKey = (e: z.infer<typeof attendanceEntrySchema>) => `${e.date}|${e.type}|${e.detail}`;
const taskKey = (t: z.infer<typeof taskSchema>) => `${t.date}|${t.subject}|${t.kind}|${t.description}`;

function newItems<T>(previous: T[], next: T[], key: (item: T) => string): T[] {
  const seen = new Set(previous.map(key));
  return next.filter((item) => !seen.has(key(item)));
}

type MessageItem = z.infer<typeof messageSchema>;

// Scalanie przyrostowe wiadomości: wiadomość, która w poprzedniej
// migawce ma już treść, zachowuje ją, gdy nowa migawka niesie tę samą
// wiadomość (ten sam nadawca, temat i data) bez treści. Dzięki temu
// odświeżenie pobiera z eduVulcan tylko nowe albo zmienione dane i
// nigdy nie otwiera ponownie wiadomości, których treść już jest.
function mergeMessageBodies(
  previous: MessageItem[],
  next: MessageItem[],
): { messages: MessageItem[]; bodiesReused: number } {
  const bodies = new Map<string, string>();
  for (const m of previous) {
    if (m.body.trim() !== "") bodies.set(messageKey(m), m.body);
  }
  let bodiesReused = 0;
  const messages = next.map((m) => {
    if (m.body.trim() !== "") return m;
    const kept = bodies.get(messageKey(m));
    if (kept === undefined) return m;
    bodiesReused += 1;
    return { ...m, body: kept };
  });
  return { messages, bodiesReused };
}

export const Actions = {
  getSnapshot: defineAction({
    description:
      "Returns Zośka's last stored eduVulcan snapshot (messages, timetable, attendance, grades, homework and tests) with the time it was fetched (fetchedAt = when the displayed data was downloaded), plus the on-demand refresh state — refreshPending, refreshStale (pending longer than the 10-minute threshold, task presumed stuck), refreshRequestedAt/refreshStatus of the latest refresh request and refreshPhase/refreshStartedAt distinguishing 'kolejka' (task spawned, not yet started) from 'pobieranie' (task started via markStarted and is fetching) — or hasSnapshot=false before the first fetch.",
    request: z.object({}),
    response: getSnapshotResponse,
    async handler(ctx): Promise<GetSnapshotResponse> {
      const db = ctx.db<typeof schema>();
      const [latestRefresh] = await db
        .select()
        .from(schema.refreshRequests)
        .orderBy(desc(schema.refreshRequests.id))
        .limit(1);
      const refreshPending =
        latestRefresh !== undefined && isActiveRefresh(latestRefresh.status);
      const refreshStale =
        latestRefresh !== undefined && refreshIsStale(latestRefresh, Date.now());
      const refreshRequestedAt = latestRefresh ? latestRefresh.createdAt.toISOString() : null;
      const refreshStartedAt =
        latestRefresh?.startedAt ? latestRefresh.startedAt.toISOString() : null;
      const refreshPhase: GetSnapshotResponse["refreshPhase"] = !refreshPending
        ? "brak"
        : refreshStartedAt
          ? "pobieranie"
          : "kolejka";
      const refreshStatus: RefreshStatus | null = latestRefresh
        ? latestRefresh.status
        : null;
      const refreshCompletedAt = latestRefresh?.completedAt
        ? latestRefresh.completedAt.toISOString()
        : null;
      const refreshTimings = {
        queueMs: latestRefresh?.queueMs ?? null,
        fetchMs: latestRefresh?.fetchMs ?? null,
        saveMs: latestRefresh?.saveMs ?? null,
        totalMs: latestRefresh?.totalMs ?? null,
      };
      const refreshError = latestRefresh?.error ?? "";
      const refreshPartialSections = latestRefresh?.partialSections
        ? latestRefresh.partialSections.split(",").filter(Boolean)
        : [];
      const bodyRequestRows = await db
        .select()
        .from(schema.bodyRequests)
        .orderBy(desc(schema.bodyRequests.id))
        .limit(100);
      const bodyRequests: BodyRequestItem[] = bodyRequestRows.map((r) => ({
        id: r.id,
        createdAt: r.createdAt.toISOString(),
        startedAt: r.startedAt ? r.startedAt.toISOString() : null,
        messageSender: r.messageSender,
        messageSubject: r.messageSubject,
        messageDate: r.messageDate,
        status: r.status,
        error: r.error,
      }));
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
          refreshCompletedAt,
          refreshTimings,
          refreshError,
          refreshPartialSections,
          bodyRequests,
          messages: [],
          plan: [],
          attendance: emptyAttendance,
          grades: [],
          tasks: [],
          averages: [],
        };
      }
      const payload = snapshotPayloadSchema.parse({
        messages: JSON.parse(row.messagesJson),
        plan: JSON.parse(row.planJson),
        attendance: JSON.parse(row.attendanceJson),
        grades: JSON.parse(row.gradesJson),
        tasks: JSON.parse(row.tasksJson),
        averages: JSON.parse(row.averagesJson),
      });
      return {
        hasSnapshot: true,
        fetchedAt: row.fetchedAt.toISOString(),
        refreshPending,
        refreshStale,
        refreshRequestedAt,
        refreshStartedAt,
        refreshPhase,
        refreshStatus,
        refreshCompletedAt,
        refreshTimings,
        refreshError,
        refreshPartialSections,
        bodyRequests,
        ...present(payload),
      };
    },
  }),

  saveSnapshot: defineAction({
    description:
      "Stores a fresh eduVulcan snapshot for Zośka (called by the background monitoring after reading the diary in the guardian's logged-in browser session) and returns what is new versus the previous snapshot: new messages, grades, attendance entries and tasks, plus whether the timetable changed. The first save only sets the baseline. Requires Zośka's pupil key. Refresh is incremental: before saving, message bodies are merged from the previous snapshot — a message that already has a body keeps it when the new snapshot carries the same message without one, so the monitoring only ever opens messages that are new or still missing a body; the response's bodiesReused says how many bodies were carried over. For grades, include each grade's description (za co / kategoria), weight (waga) and teacher (nauczyciel) alongside subject, grade and date, so the detailed grades view shows the same details as Ela's panel. Per-subject averages go in `averages` exactly as eduVulcan itself displays them (e.g. \"45,50\") — the panel shows them verbatim and never computes an average itself. A save also resolves any pending on-demand refresh requests as 'wykonane'.",
    request: z.object({
      pupilKey: z.string().min(1).max(200),
      snapshot: snapshotPayloadSchema,
      // Queue row this save answers (for stage timings); optional for
      // background monitoring saves.
      requestId: z.number().int().positive().optional(),
    }),
    response: saveSnapshotResponse,
    async handler(ctx, args): Promise<SaveSnapshotResponse> {
      if (args.pupilKey !== PUPIL_KEY) {
        throw new Error("Nieprawidłowy klucz ucznia — migawka nie została zapisana.");
      }
      const saveStartedAt = new Date();
      const db = ctx.db<typeof schema>();
      const [prev] = await db.select().from(schema.snapshot).where(eq(schema.snapshot.id, 1));
      const now = saveStartedAt;

      let diff: Omit<SaveSnapshotResponse, "fetchedAt" | "counts">;
      let next = args.snapshot;
      if (!prev) {
        diff = {
          firstSnapshot: true,
          newMessages: [],
          newGrades: [],
          newAttendance: [],
          newTasks: [],
          planChanged: false,
          bodiesReused: 0,
        };
      } else {
        const before = snapshotPayloadSchema.parse({
          messages: JSON.parse(prev.messagesJson),
          plan: JSON.parse(prev.planJson),
          attendance: JSON.parse(prev.attendanceJson),
          grades: JSON.parse(prev.gradesJson),
          tasks: JSON.parse(prev.tasksJson),
          averages: JSON.parse(prev.averagesJson),
        });
        // Porównanie z poprzednią migawką i scalenie: treści wiadomości,
        // które już są, przechodzą do nowej migawki bez ponownego
        // otwierania tych wiadomości w eduVulcan.
        const merged = mergeMessageBodies(before.messages, next.messages);
        next = { ...next, messages: merged.messages };
        diff = {
          firstSnapshot: false,
          newMessages: newItems(before.messages, next.messages, messageKey),
          newGrades: newItems(before.grades, next.grades, gradeKey),
          newAttendance: newItems(before.attendance.entries, next.attendance.entries, attendanceKey),
          newTasks: newItems(before.tasks, next.tasks, taskKey),
          planChanged: JSON.stringify(before.plan) !== JSON.stringify(next.plan),
          bodiesReused: merged.bodiesReused,
        };
      }

      const values = {
        id: 1,
        fetchedAt: now,
        messagesJson: JSON.stringify(next.messages),
        planJson: JSON.stringify(next.plan),
        attendanceJson: JSON.stringify(next.attendance),
        gradesJson: JSON.stringify(next.grades),
        tasksJson: JSON.stringify(next.tasks),
        averagesJson: JSON.stringify(next.averages),
      };
      if (prev) {
        await db.update(schema.snapshot).set(values).where(eq(schema.snapshot.id, 1));
      } else {
        await db.insert(schema.snapshot).values(values);
      }
      // A fresh snapshot satisfies any active on-demand refresh, with
      // server-measured stage timings stored on each queue row.
      const activeRows = await db
        .select()
        .from(schema.refreshRequests)
        .where(inArray(schema.refreshRequests.status, [...ACTIVE_REFRESH_STATUSES]));
      const completedAt = new Date();
      for (const r of activeRows) {
        await db
          .update(schema.refreshRequests)
          .set({
            status: "wykonane",
            error: "",
            completedAt,
            ...stageTimings(r, saveStartedAt, completedAt),
          })
          .where(eq(schema.refreshRequests.id, r.id));
      }
      // Bodies already stored in the merged snapshot (fetched earlier
      // on demand and preserved by the merge) resolve any matching
      // pending single-message body requests.
      for (const m of next.messages) {
        if (m.body.trim() === "") continue;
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

  savePartialSnapshot: defineAction({
    description:
      "Merges ONLY the provided sections into Zośka's stored snapshot and marks the refresh request 'czesciowe' with server-measured stage timings (kolejka/pobieranie/zapis/łącznie). Omitted sections are kept exactly as stored — a partial save NEVER clears data. Used when the ~90-second fetch budget runs out: save what was fetched (message headers only, never bodies; grades/points 0-100 and averages verbatim from eduVulcan) instead of failing. Requires Zośka's pupil key.",
    request: z.object({
      pupilKey: z.string().min(1).max(200),
      requestId: z.number().int().positive().optional(),
      sections: z.object({
        messages: z.array(messageSchema).max(500).optional(),
        plan: z.array(planDaySchema).max(14).optional(),
        attendance: attendanceSchema.optional(),
        grades: z.array(gradeSchema).max(1000).optional(),
        tasks: z.array(taskSchema).max(500).optional(),
        averages: z.array(averageSchema).max(200).optional(),
      }),
      error: z.string().max(1000).default(""),
    }),
    response: z.object({
      ok: z.literal(true),
      status: z.literal("czesciowe"),
      savedSections: z.array(z.string()),
      fetchedAt: z.string(),
    }),
    async handler(ctx, args) {
      requirePupilKey(args.pupilKey);
      const saveStartedAt = new Date();
      const db = ctx.db<typeof schema>();
      const [prev] = await db.select().from(schema.snapshot).where(eq(schema.snapshot.id, 1));
      const before: SnapshotPayload = prev
        ? snapshotPayloadSchema.parse({
            messages: JSON.parse(prev.messagesJson),
            plan: JSON.parse(prev.planJson),
            attendance: JSON.parse(prev.attendanceJson),
            grades: JSON.parse(prev.gradesJson),
            tasks: JSON.parse(prev.tasksJson),
            averages: JSON.parse(prev.averagesJson),
          })
        : { messages: [], plan: [], attendance: emptyAttendance, grades: [], tasks: [], averages: [] };
      const savedSections = Object.entries(args.sections)
        .filter(([, v]) => v !== undefined)
        .map(([k]) => k);
      // Merge, never clear: omitted sections keep the stored value;
      // message bodies already stored survive a headers-only section.
      const next: SnapshotPayload = {
        messages: args.sections.messages
          ? mergeMessageBodies(before.messages, args.sections.messages).messages
          : before.messages,
        plan: args.sections.plan ?? before.plan,
        attendance: args.sections.attendance ?? before.attendance,
        grades: args.sections.grades ?? before.grades,
        tasks: args.sections.tasks ?? before.tasks,
        averages: args.sections.averages ?? before.averages,
      };
      const values = {
        id: 1,
        fetchedAt: saveStartedAt,
        messagesJson: JSON.stringify(next.messages),
        planJson: JSON.stringify(next.plan),
        attendanceJson: JSON.stringify(next.attendance),
        gradesJson: JSON.stringify(next.grades),
        tasksJson: JSON.stringify(next.tasks),
        averagesJson: JSON.stringify(next.averages),
      };
      if (prev) {
        await db.update(schema.snapshot).set(values).where(eq(schema.snapshot.id, 1));
      } else {
        await db.insert(schema.snapshot).values(values);
      }
      const completedAt = new Date();
      const activeRows = await db
        .select()
        .from(schema.refreshRequests)
        .where(inArray(schema.refreshRequests.status, [...ACTIVE_REFRESH_STATUSES]));
      for (const r of activeRows) {
        if (args.requestId !== undefined && r.id !== args.requestId) continue;
        await db
          .update(schema.refreshRequests)
          .set({
            status: "czesciowe",
            error: args.error,
            completedAt,
            partialSections: savedSections.join(","),
            ...stageTimings(r, saveStartedAt, completedAt),
          })
          .where(eq(schema.refreshRequests.id, r.id));
      }
      ctx.invalidateQueries();
      return {
        ok: true as const,
        status: "czesciowe" as const,
        savedSections,
        fetchedAt: saveStartedAt.toISOString(),
      };
    },
  }),

  requestRefresh: defineAction({
    description:
      "Starts an on-demand refresh of Zośka's eduVulcan data IMMEDIATELY: queues the refresh request and instantly spawns an agent task (ctx.agent.spawnTask) with a HARD ~90-second budget (then savePartialSnapshot) and a fast API path — one browser task, no UI clicking: parallel fetch calls inside the logged-in eduVulcan session (page anti-CSRF headers; wiadomosci Odebrane/Skrzynki, uczen Context/PlanZajec/Frekwencja/SprawdzianyZadaniaDomowe/Oceny). Sections fresh in the snapshot (under 30 minutes: plan, grades, tasks) are skipped entirely; only message headers and today's attendance are always fetched. Messages are fetched as a LIST of headers only (sender, subject, date, read flag); message bodies are NEVER fetched by a refresh, only by the per-message icon request (requestMessageBody); subject averages are taken ready-made from eduVulcan into the snapshot's `averages` (never computed), and bodies already stored are preserved by the server-side merge — then saves the complete merged snapshot ONCE via saveSnapshot and finishes. No duplication: a FRESH pending request (younger than the 10-minute stale threshold) is returned as-is and its task is (re)started single-flight by dedupe key. A STALE pending request (task presumed stuck) is unlocked instead: marked failed ('blad') and replaced by a brand-new request with a new dedupe key, so a 'Ponów' click always starts a genuinely new task. The panel polls for the whole life of a pending refresh and saveSnapshot invalidates its queries, so the view refreshes itself once the snapshot is saved.",
    request: z.object({}),
    response: queuedResponse,
    async handler(ctx): Promise<QueuedResponse> {
      const db = ctx.db<typeof schema>();
      // Single-flight dedupe: at most one active (oczekuje/w_trakcie)
      // row; a repeated click returns it and re-spawns by dedupeKey.
      const pendings = await db
        .select()
        .from(schema.refreshRequests)
        .where(inArray(schema.refreshRequests.status, [...ACTIVE_REFRESH_STATUSES]))
        .orderBy(asc(schema.refreshRequests.id));
      const now = new Date();
      const fresh = pendings.find((r) => !refreshIsStale(r, now.getTime()));
      // Unlock stuck requests: any pending request that is not the
      // fresh one is marked failed so it stops blocking the panel, and
      // the retry below proceeds with a new request.
      for (const r of pendings) {
        if (fresh && r.id === fresh.id) continue;
        await db
          .update(schema.refreshRequests)
          .set({
            status: "blad",
            error: "Poprzednie pobieranie przekroczyło limit czasu — odblokowane ponownym kliknięciem.",
            completedAt: now,
            ...stageTimings(r, now, now),
          })
          .where(eq(schema.refreshRequests.id, r.id));
      }
      if (fresh) {
        // Still (re)start the immediate task: dedupe makes this
        // single-flight, so a request queued earlier without a running
        // task (e.g. spawn failed) gets its task now — without ever
        // duplicating the request or the fetch.
        await spawnEduTask(
          ctx,
          refreshTaskMessage(fresh.id),
          "saveSnapshot",
          `zofia-osobisty-refresh-${fresh.id}`,
        );
        ctx.invalidateQueries();
        return { id: fresh.id, status: fresh.status === "w_trakcie" ? "w_trakcie" : "oczekuje" };
      }
      const [row] = await db
        .insert(schema.refreshRequests)
        .values({ createdAt: now, status: "oczekuje", error: "" })
        .returning({ id: schema.refreshRequests.id });
      if (!row) throw new Error("Nie udało się zapisać żądania odświeżenia.");
      await spawnEduTask(
        ctx,
        refreshTaskMessage(row.id),
        "saveSnapshot",
        `zofia-osobisty-refresh-${row.id}`,
      );
      ctx.invalidateQueries();
      return { id: row.id, status: "oczekuje" };
    },
  }),

  markStarted: defineAction({
    description:
      "Marks one on-demand queue item as STARTED (sets startedAt, status becomes 'w_trakcie', queueMs measured): kind='refresh' for a refresh request, kind='body' for a single-message body fetch request — the only two queues in this read-only panel. The spawned priority task must call this as its very first step, so the panel can distinguish 'W kolejce' (spawned, not yet started, startedAt null) from the in-progress state ('Pobieram z eduVulcan…' / pobieranie treści). Idempotent: only the first call sets startedAt. Requires Zośka's pupil key.",
    request: z.object({
      pupilKey: z.string().min(1).max(200),
      kind: z.enum(["refresh", "body"]),
      id: z.number().int().positive(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<OkResponse> {
      requirePupilKey(args.pupilKey);
      const db = ctx.db<typeof schema>();
      if (args.kind === "refresh") {
        const [row] = await db
          .select()
          .from(schema.refreshRequests)
          .where(eq(schema.refreshRequests.id, args.id));
        if (row && row.status === "oczekuje" && !row.startedAt) {
          const startedAt = new Date();
          await db
            .update(schema.refreshRequests)
            .set({
              startedAt,
              status: "w_trakcie",
              queueMs: Math.max(0, startedAt.getTime() - row.createdAt.getTime()),
            })
            .where(eq(schema.refreshRequests.id, args.id));
        }
      } else {
        const [row] = await db
          .select()
          .from(schema.bodyRequests)
          .where(eq(schema.bodyRequests.id, args.id));
        if (row && row.status === "oczekuje" && !row.startedAt) {
          await db
            .update(schema.bodyRequests)
            .set({ startedAt: new Date() })
            .where(eq(schema.bodyRequests.id, args.id));
        }
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  requestMessageBody: defineAction({
    description:
      "Queues an on-demand fetch of ONE message's body text for Zośka — called ONLY when the user taps the refresh icon in the single-message view; opening the message alone never queues anything, and a full refresh never fetches bodies. Immediately spawns an agent task (ctx.agent.spawnTask) that opens just that message in eduVulcan at that moment and stores the body via saveMessageBody. Returns the existing pending request instead of duplicating it (spawning is deduplicated, so the tap still ensures a task is running).",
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
        await spawnEduTask(ctx, bodyTaskMessage(existing.id), "saveMessageBody", `zofia-osobisty-body-${existing.id}`);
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
      await spawnEduTask(ctx, bodyTaskMessage(row.id), "saveMessageBody", `zofia-osobisty-body-${row.id}`);
      ctx.invalidateQueries();
      return { id: row.id, status: "oczekuje" };
    },
  }),

  listBodyRequests: defineAction({
    description:
      "Returns Zośka's pending single-message body fetch requests (status 'oczekuje'), oldest first, for the agent task spawned by requestMessageBody (or the background monitoring as fallback) to open in eduVulcan and answer with saveMessageBody. Requires Zośka's pupil key.",
    request: z.object({ pupilKey: z.string().min(1).max(200) }),
    response: z.object({ requests: z.array(bodyRequestItemSchema) }),
    async handler(ctx, args): Promise<{ requests: BodyRequestItem[] }> {
      requirePupilKey(args.pupilKey);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.bodyRequests)
        .where(eq(schema.bodyRequests.status, "oczekuje"))
        .orderBy(asc(schema.bodyRequests.id))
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
      "Stores the fetched body text of one of Zośka's messages into the snapshot (matching by sender+subject+date), marks the message read, and resolves its pending body requests as 'pobrana'. Called by the agent task (or background monitoring) after opening the message in eduVulcan — only ever in answer to an explicit requestMessageBody from the message view's refresh icon. Requires Zośka's pupil key.",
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
        averages: JSON.parse(row.averagesJson),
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
      "Marks one of Zośka's single-message body fetch requests as fetched ('pobrana') or failed ('blad', with an error note) when the agent task could not store the body through saveMessageBody. Requires Zośka's pupil key.",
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

  listRefreshRequests: defineAction({
    description:
      "Returns Zośka's pending on-demand refresh requests for this panel (status 'oczekuje'), oldest first. Each request is an INCREMENTAL refresh: the agent task spawned by requestRefresh (or the background monitoring as fallback) must first read the stored snapshot via getSnapshot, compare each eduVulcan section against it, and fetch in detail only what is new or changed — messages ONLY as a list of headers, never opening a message or fetching a body during a refresh (bodies are fetched solely by the per-message requestMessageBody flow), subject averages read ready-made from eduVulcan into the snapshot's `averages` field (never computed), bodies already stored preserved by leaving `body` empty in the save — then save the complete merged snapshot in one saveSnapshot call, which resolves the request. Requires Zośka's pupil key.",
    request: z.object({ pupilKey: z.string().min(1).max(200) }),
    response: z.object({ requests: z.array(refreshRequestItemSchema) }),
    async handler(ctx, args): Promise<{ requests: RefreshRequestItem[] }> {
      requirePupilKey(args.pupilKey);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.refreshRequests)
        .where(inArray(schema.refreshRequests.status, [...ACTIVE_REFRESH_STATUSES]))
        .orderBy(asc(schema.refreshRequests.id))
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
            queueMs: r.queueMs,
            fetchMs: r.fetchMs,
            saveMs: r.saveMs,
            totalMs: r.totalMs,
            partialSections: r.partialSections
              ? r.partialSections.split(",").filter(Boolean)
              : [],
          }),
        ),
      };
    },
  }),

  markRefreshRequest: defineAction({
    description:
      "Marks one of Zośka's on-demand refresh requests in this panel as done ('wykonane') or failed ('blad', with an error note) after the agent task or background monitoring attempted the fetch. (A successful fetch normally resolves requests implicitly through saveSnapshot.) Requires Zośka's pupil key.",
    request: z.object({
      pupilKey: z.string().min(1).max(200),
      id: z.number().int().positive(),
      status: z.enum(["wykonane", "czesciowe", "blad"]),
      error: z.string().max(1000).default(""),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<OkResponse> {
      requirePupilKey(args.pupilKey);
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .select()
        .from(schema.refreshRequests)
        .where(eq(schema.refreshRequests.id, args.id));
      const completedAt = new Date();
      await db
        .update(schema.refreshRequests)
        .set({
          status: args.status,
          error: args.status === "wykonane" ? "" : args.error,
          completedAt,
          ...(row ? stageTimings(row, completedAt, completedAt) : {}),
        })
        .where(eq(schema.refreshRequests.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;
