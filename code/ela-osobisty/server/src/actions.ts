// Actions for Ela's personal school panel.
//
// This panel is strictly read-only for its user: the background monitoring
// (which works on a real, logged-in eduVulcan browser session) fetches Ela's
// data and stores it here through `saveSnapshot`; the client reads the
// stored snapshot through `getSnapshot`. The user-triggered actions are
// fetches only: `requestRefresh` — the same on-demand refresh queue as
// in Zośka's panels — queues a fetch and immediately spawns an agent
// task that reads Ela's diary in eduVulcan and saves a fresh snapshot;
// a refresh downloads the message LIST (headers) only, never bodies.
// A message body is fetched solely through `requestMessageBody`, when
// the user taps the refresh icon in that one message's view. Reading
// only: there are deliberately no actions for replying to messages,
// deleting messages or submitting absence excuses. No login or password
// is ever stored or accepted here.

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, asc, desc, eq } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import * as schema from "./schema";

// Ela's student key in eduVulcan (tenant: katowice). Server-side only: it
// identifies which pupil a snapshot belongs to and is never returned to the
// client or shown in the UI.
const STUDENT_KEY = "{{KLUCZ_UCZNIA}}";

// A refresh task logs into eduVulcan through the browser session and
// fetches the diary incrementally (comparing against the stored
// snapshot; bodies only for messages that lack one) — even so it can
// legitimately take minutes, so the stale threshold must stay well
// above a normal fetch. A request still pending after this long is
// treated as genuinely stuck (its task died or never really started):
// getSnapshot flags it as stale, and a new requestRefresh click
// supersedes it with a fresh request — a new id means a new dedupe
// key, so a genuinely new task starts instead of the stuck one being
// single-flighted forever. Same threshold as in Zośka's panels.
const REFRESH_STALE_MS = 10 * 60 * 1000;

function requireStudentKey(studentKey: string): void {
  if (studentKey !== STUDENT_KEY) {
    throw new Error("Podany klucz nie pasuje do uczennicy tego panelu.");
  }
}

const messageIn = z.object({
  sender: z.string().min(1).max(300),
  subject: z.string().min(1).max(500),
  date: z.string().min(1).max(100),
  read: z.boolean(),
  // Message body when the monitoring already fetched it; null/omitted means
  // the body is not part of this snapshot.
  body: z.string().max(20000).nullable().default(null),
});

const lessonIn = z.object({
  day: z.string().min(1).max(100),
  subject: z.string().min(1).max(200),
  timeFrom: z.string().min(1).max(20),
  timeTo: z.string().min(1).max(20),
  room: z.string().max(100).default(""),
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

const gradeIn = z.object({
  subject: z.string().min(1).max(200),
  grade: z.string().min(1).max(20),
  date: z.string().min(1).max(100),
  description: z.string().max(500).default(""),
  // Grade weight and teacher, when the monitoring's detailed fetch has them.
  weight: z.number().int().min(0).max(100).nullable().default(null),
  teacher: z.string().max(300).default(""),
});

const averageIn = z.object({
  subject: z.string().min(1).max(200),
  // Average text exactly as the diary displays it (e.g. "4,06").
  average: z.string().min(1).max(50),
});

const homeworkIn = z.object({
  date: z.string().min(1).max(100),
  subject: z.string().min(1).max(200),
  kind: z.string().max(100).default(""),
  description: z.string().max(1000).default(""),
});

const snapshotShape = {
  updatedAt: z.string().nullable(),
  // On-demand refresh state (same fields as Zośka's panels, computed
  // from the latest refresh_requests row): pending while its status is
  // "oczekuje"; stale when pending longer than REFRESH_STALE_MS (task
  // presumed stuck — the panel then offers "Ponów"); phase "kolejka" =
  // task spawned but not yet started, "pobieranie" = task started via
  // markStarted and is fetching, "brak" = no pending refresh.
  refreshPending: z.boolean(),
  refreshStale: z.boolean(),
  refreshRequestedAt: z.string().nullable(),
  refreshStartedAt: z.string().nullable(),
  refreshPhase: z.enum(["brak", "kolejka", "pobieranie"]),
  refreshStatus: z.enum(["oczekuje", "wykonane", "blad"]).nullable(),
  // Latest body-fetch request per message (keyed by sender/subject/date
  // fields), so the message view can show whether its body is queued,
  // being fetched, failed or hung (stale) — bodies themselves come only
  // through the messages list above.
  bodyRequests: z.array(
    z.object({
      sender: z.string(),
      subject: z.string(),
      date: z.string(),
      status: z.enum(["oczekuje", "pobrana", "blad"]),
      requestedAt: z.string(),
      startedAt: z.string().nullable(),
      stale: z.boolean(),
    }),
  ),
  messages: z.array(
    z.object({
      sender: z.string(),
      subject: z.string(),
      date: z.string(),
      read: z.boolean(),
      body: z.string().nullable(),
    }),
  ),
  timetable: z.array(
    z.object({
      day: z.string(),
      subject: z.string(),
      timeFrom: z.string(),
      timeTo: z.string(),
      room: z.string(),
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
      weight: z.number().nullable(),
      teacher: z.string(),
    }),
  ),
  homework: z.array(
    z.object({
      date: z.string(),
      subject: z.string(),
      kind: z.string(),
      description: z.string(),
    }),
  ),
  averages: z.array(z.object({ subject: z.string(), average: z.string() })),
};

const getSnapshotResponse = z.object(snapshotShape);

const queuedResponse = z.object({ id: z.number(), status: z.literal("oczekuje") });
type QueuedResponse = z.infer<typeof queuedResponse>;

const okResponse = z.object({ ok: z.literal(true) });
type OkResponse = z.infer<typeof okResponse>;

const refreshRequestItemSchema = z.object({
  id: z.number(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  status: z.enum(["oczekuje", "wykonane", "blad"]),
  error: z.string(),
  completedAt: z.string().nullable(),
});

type RefreshRequestItem = z.infer<typeof refreshRequestItemSchema>;

const bodyQueuedResponse = z.object({ id: z.number(), alreadyFetched: z.boolean() });
type BodyQueuedResponse = z.infer<typeof bodyQueuedResponse>;

const savedBodyResponse = z.object({ ok: z.literal(true), found: z.boolean() });
type SavedBodyResponse = z.infer<typeof savedBodyResponse>;

const bodyRequestItemSchema = z.object({
  id: z.number(),
  sender: z.string(),
  subject: z.string(),
  date: z.string(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  status: z.enum(["oczekuje", "pobrana", "blad"]),
  error: z.string(),
  completedAt: z.string().nullable(),
});

type BodyRequestItem = z.infer<typeof bodyRequestItemSchema>;

const getBodyIndexResponse = z.object({
  updatedAt: z.string().nullable(),
  // Keys "date|sender|subject" of messages whose body is already stored.
  messageBodyKeys: z.array(z.string()),
  counts: z.object({
    messages: z.number(),
    lessons: z.number(),
    attendanceEntries: z.number(),
    grades: z.number(),
    homework: z.number(),
  }),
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
    homework: z.number(),
  }),
  previousCounts: z.object({
    messages: z.number(),
    lessons: z.number(),
    attendanceEntries: z.number(),
    grades: z.number(),
    homework: z.number(),
  }),
});

// --- Immediate on-demand execution via ctx.agent.spawnTask ---------------
//
// Clicking "Odśwież" must start the eduVulcan fetch AT THAT MOMENT — not
// wait for the next background-monitoring run. `requestRefresh` therefore
// spawns an agent task immediately after writing its queue row. The
// spawned task is the user's own agent: it uses the guardian's logged-in
// eduVulcan session in the Muse browser (tenant katowice, Ela), reads
// the diary there and writes the result back through this space's
// actions (slug "ela-osobisty"), reading Ela's student key from the
// STUDENT_KEY constant in this file — the key itself is never put in
// the task message, never returned to the client and never rendered.
//
// spawnTask is single-flighted by dedupeKey, so a repeated click while
// the same job is already running returns the existing task instead of
// starting duplicate work. If spawning fails, the queue row stays with
// status "oczekuje" and the periodic background monitoring remains the
// fallback — the queue action itself still succeeds.
//
// Priority: ctx.agent.spawnTask has no priority option, so priority is
// expressed in the task text (an explicit PRIORYTET header ordering the
// agent to handle it immediately, ahead of routine monitoring, on the
// single shared browser), exactly as in Zośka's panels. The panel
// distinguishes queued vs started via startedAt (markStarted), so the
// user can see whether the priority task has actually begun.

const PRIORITY_HEADER =
  "PRIORYTET — ŻĄDANIE NA ŻĄDANIE UŻYTKOWNIKA: obsłuż natychmiast, w pierwszej kolejności, przed rutynowym monitoringiem. " +
  "Nie czekaj na monitoring ani na jego kolejkę — przeglądarka jest jedna, a to żądanie ma pierwszeństwo przed cyklicznym monitoringiem. " +
  "Jeśli trwa rutynowe pobieranie monitoringu, przerwij je / odłóż i najpierw wykonaj to zadanie. ";

const COMMON_TASK_RULES =
  PRIORITY_HEADER +
  "Zasady: pracuj na przestrzeni o slugu \"ela-osobisty\" (akcje wywołuj przez narzędzie artifact dla tego slugu). " +
  "Klucz uczennicy (studentKey) odczytaj ze stałej STUDENT_KEY w pliku server/src/actions.ts przestrzeni ela-osobisty — nie wypisuj go w czacie ani w podsumowaniu. " +
  "Korzystaj wyłącznie z zalogowanej sesji opiekuna w eduVulcan w przeglądarce Muse (tenant katowice, uczennica Ela); nie proś o login ani hasło i nigdzie ich nie zapisuj — jeśli sesja wygasła, zaloguj się danymi z bezpiecznego sejfu tak jak robi to monitoring. " +
  "Panel jest TYLKO DO ODCZYTU: niczego w eduVulcan nie wysyłaj, nie kasuj ani nie usprawiedliwiaj — tylko pobieraj dane. " +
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
    `PRIORYTET: Natychmiastowe odświeżenie danych Eli z eduVulcan na żądanie użytkownika (żądanie odświeżenia id=${requestId} w panelu ela-osobisty). ` +
    COMMON_TASK_RULES +
    " TWARDY LIMIT CZASU: całe pobranie ma się zamknąć w 30 sekundach. Pracuj w JEDNYM zadaniu przeglądarki, bez kolejnych tur, bez czekania i bez dopytywania — pobierz, zapisz raz i zakończ. Dotyczy WYŁĄCZNIE Eli — nie sprawdzaj żadnych innych dzieci. " +
    ` Kroki: 0) NA SAMYM STARCIE, jako pierwszą czynność, wywołaj markStarted (ze studentKey, kind="refresh", id=${requestId}) — panel zmieni wtedy status z „W kolejce" na pobieranie. Nie pomijaj tego kroku. ` +
    "1) Wywołaj listRefreshRequests (ze studentKey), aby potwierdzić oczekujące żądanie, oraz getSnapshot panelu ela-osobisty — zapisana migawka to punkt odniesienia i źródło niezmienionych sekcji do zapisu w kroku 4. " +
    "2) SZYBKA ŚCIEŻKA — API ZAMIAST KLIKANIA: danych NIE zbieraj klikając po widokach interfejsu jeden po drugim. W zalogowanej sesji eduVulcan wykonaj wywołania API przez fetch z kontekstu strony, z nagłówkami anty-CSRF, których używa sama strona (token anty-CSRF strony, X-Requested-With): lista wiadomości (wiadomosci: Odebrane / Skrzynki — same nagłówki: nadawca, temat, data, czy przeczytana), uczen: Context, PlanZajec, Frekwencja, SprawdzianyZadaniaDomowe, Oceny. Wszystkie niezależne wywołania wykonaj RÓWNOLEGLE w jednym skrypcie strony (jedno Promise.all), nie sekwencyjnie. Żadnej wiadomości NIE otwieraj i treści wiadomości NIE pobieraj — treść pobiera się wyłącznie osobno, na żądanie z widoku wiadomości (requestMessageBody). " +
    "3) POMIJAJ ŚWIEŻE SEKCJE: sekcje, które w migawce z kroku 1 są świeże (zapisane mniej niż 30 minut temu) — plan lekcji, oceny i zadania/sprawdziany — POMIŃ w całości i przepisz je z migawki. Pobierz zawsze tylko: nagłówki wiadomości oraz frekwencję na dziś. Porównaj pobrane listy z migawką i do zapisu weź komplet: nowe/zmienione pozycje z API + reszta z migawki. ŚREDNIE przedmiotów pobierz GOTOWE z eduVulcan (wartość „Średnia” przy przedmiocie w danych Oceny) i podaj je w polu averages akcji saveSnapshot — NIE licz ich samodzielnie z ocen ani wag; gdy sekcję ocen pomijasz jako świeżą, przepisz averages z migawki. " +
    "4) Zapisz KOMPLETNĄ migawkę JEDNYM wywołaniem saveSnapshot (ze studentKey; pola body NIE podawaj przy żadnej wiadomości — zapisane wcześniej treści zostaną zachowane automatycznie) — zapis sam oznacza oczekujące żądania odświeżenia jako wykonane. Na tym zakończ zadanie. " +
    "5) Jeśli pobranie się nie powiedzie, wywołaj markRefreshRequest dla tego żądania ze statusem blad i krótkim opisem błędu."
  );
}

function bodyTaskMessage(req: { id: number; sender: string; subject: string; date: string }): string {
  return (
    `PRIORYTET: Natychmiastowe pobranie treści jednej wiadomości Eli z eduVulcan na żądanie użytkownika (żądanie treści id=${req.id} w panelu ela-osobisty; użytkownik właśnie kliknął ikonę odświeżania w widoku tej wiadomości). ` +
    COMMON_TASK_RULES +
    ` Kroki: 0) NA SAMYM STARCIE, jako pierwszą czynność, wywołaj markStarted (ze studentKey, kind="body", id=${req.id}) — panel zmieni wtedy status z „W kolejce" na pobieranie. Nie pomijaj tego kroku. ` +
    "1) Wywołaj listMessageBodyRequests (ze studentKey) i znajdź żądanie o tym id — nadawca, temat i data identyfikują wiadomość. " +
    `2) Otwórz tę wiadomość w eduVulcan (nadawca „${req.sender}”, temat „${req.subject}”, data „${req.date}”). Otwarcie oznacza ją w eduVulcan jako przeczytaną — użytkownik tego chce, sam kliknął pobranie treści. Skopiuj jej pełną treść. ` +
    "3) Zapisz treść wywołaniem saveMessageBody (ze studentKey, ten sam nadawca/temat/data, body = pełna treść) — zapis oznacza wiadomość jako przeczytaną także w panelu i rozwiązuje żądanie jako pobrane. " +
    "4) Jeśli wiadomości nie da się otworzyć lub treści nie ma, wywołaj markMessageBodyRequest dla tego żądania ze statusem blad i krótkim opisem błędu."
  );
}

export const Actions = {
  getSnapshot: defineAction({
    description:
      "Returns Ela's last saved eduVulcan snapshot (messages, timetable, attendance, grades, homework and tests) and when it was saved (updatedAt is null before the first save), plus the on-demand refresh state — the same fields as Zośka's panels: refreshPending, refreshStale (pending longer than the 10-minute threshold — task presumed stuck), refreshRequestedAt/refreshStatus of the latest refresh request, and refreshPhase/refreshStartedAt distinguishing 'kolejka' (task spawned, not yet started) from 'pobieranie' (task started via markStarted and is fetching), plus bodyRequests: the latest on-demand body-fetch state per message (a refresh never fetches bodies; a body arrives only via requestMessageBody from the message view).",
    request: z.object({}),
    response: getSnapshotResponse,
    async handler(ctx): Promise<z.infer<typeof getSnapshotResponse>> {
      const db = ctx.db<typeof schema>();
      const [meta] = await db.select().from(schema.snapshotMeta);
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
      const refreshStartedAt = latestRefresh?.startedAt ? latestRefresh.startedAt.toISOString() : null;
      const refreshPhase: "brak" | "kolejka" | "pobieranie" = !refreshPending
        ? "brak"
        : refreshStartedAt
          ? "pobieranie"
          : "kolejka";
      const refreshStatus = latestRefresh ? latestRefresh.status : null;
      // Latest body-fetch request per message, newest first in the
      // table scan; the client matches by sender/subject/date.
      const bodyRows = await db
        .select()
        .from(schema.messageBodyRequests)
        .orderBy(desc(schema.messageBodyRequests.id))
        .limit(500);
      const seenBodyRefs = new Set<string>();
      const bodyRequests: z.infer<typeof getSnapshotResponse>["bodyRequests"] = [];
      for (const r of bodyRows) {
        if (seenBodyRefs.has(r.messageRef)) continue;
        seenBodyRefs.add(r.messageRef);
        bodyRequests.push({
          sender: r.sender,
          subject: r.subject,
          date: r.dateText,
          status: r.status,
          requestedAt: r.createdAt.toISOString(),
          startedAt: r.startedAt ? r.startedAt.toISOString() : null,
          stale:
            r.status === "oczekuje" &&
            Date.now() - r.createdAt.getTime() > REFRESH_STALE_MS,
        });
        if (bodyRequests.length >= 100) break;
      }
      const [messageRows, lessonRows, attendanceRows, statRows, gradeRows, homeworkRows, averageRows] =
        await Promise.all([
          db
            .select()
            .from(schema.messages)
            .orderBy(asc(schema.messages.position), asc(schema.messages.id)),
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
            .from(schema.homework)
            .orderBy(asc(schema.homework.position), asc(schema.homework.id)),
          db
            .select()
            .from(schema.subjectAverages)
            .orderBy(asc(schema.subjectAverages.position), asc(schema.subjectAverages.id)),
        ]);
      return {
        updatedAt: meta ? meta.updatedAt.toISOString() : null,
        refreshPending,
        refreshStale,
        refreshRequestedAt,
        refreshStartedAt,
        refreshPhase,
        refreshStatus,
        bodyRequests,
        messages: messageRows.map((m) => ({
          sender: m.sender,
          subject: m.subject,
          date: m.dateText,
          read: m.isRead === 1,
          body: m.body,
        })),
        timetable: lessonRows.map((l) => ({
          day: l.day,
          subject: l.subject,
          timeFrom: l.timeFrom,
          timeTo: l.timeTo,
          room: l.room,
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
        })),
        homework: homeworkRows.map((h) => ({
          date: h.dateText,
          subject: h.subject,
          kind: h.kind,
          description: h.description,
        })),
        averages: averageRows.map((a) => ({ subject: a.subject, average: a.average })),
      };
    },
  }),

  getBodyIndex: defineAction({
    description:
      "Returns lightweight refresh hints for the monitoring: the snapshot time, per-section row counts, and the keys (date|sender|subject) of messages whose body is already stored, so a refresh can compare against the snapshot, fetch only new or changed data, and never re-open a message that already has a body.",
    request: z.object({}),
    response: getBodyIndexResponse,
    async handler(ctx): Promise<z.infer<typeof getBodyIndexResponse>> {
      const db = ctx.db<typeof schema>();
      const [meta] = await db.select().from(schema.snapshotMeta);
      const [messageRows, lessonRows, attendanceRows, gradeRows, homeworkRows] =
        await Promise.all([
          db
            .select({
              sender: schema.messages.sender,
              subject: schema.messages.subject,
              dateText: schema.messages.dateText,
              body: schema.messages.body,
            })
            .from(schema.messages),
          db.select({ id: schema.timetableLessons.id }).from(schema.timetableLessons),
          db.select({ id: schema.attendanceEntries.id }).from(schema.attendanceEntries),
          db.select({ id: schema.grades.id }).from(schema.grades),
          db.select({ id: schema.homework.id }).from(schema.homework),
        ]);
      const bodyKeys = messageRows
        .filter((m) => m.body !== null)
        .map((m) => `${m.dateText}|${m.sender}|${m.subject}`);
      return {
        updatedAt: meta ? meta.updatedAt.toISOString() : null,
        messageBodyKeys: bodyKeys,
        counts: {
          messages: messageRows.length,
          lessons: lessonRows.length,
          attendanceEntries: attendanceRows.length,
          grades: gradeRows.length,
          homework: homeworkRows.length,
        },
      };
    },
  }),

  saveSnapshot: defineAction({
    description:
      "Saves a fresh eduVulcan snapshot for Ela, replacing the previous one, and reports the previous save time and row counts so the caller can detect changes. For the background monitoring and the on-demand refresh task; the optional studentKey must match Ela's key when provided. A save also resolves every pending on-demand refresh request as 'wykonane'.",
    request: z.object({
      studentKey: z.string().max(200).optional(),
      messages: z.array(messageIn).max(500),
      timetable: z.array(lessonIn).max(500),
      attendance: z.object({
        entries: z.array(attendanceEntryIn).max(500),
        stats: z.array(attendanceStatIn).max(50),
      }),
      grades: z.array(gradeIn).max(1000),
      homework: z.array(homeworkIn).max(500).default([]),
      // Per-subject averages copied from eduVulcan's diary; the panel never
      // computes averages itself. Optional so older payloads still validate.
      averages: z.array(averageIn).max(100).default([]),
    }),
    response: saveSnapshotResponse,
    async handler(ctx, args): Promise<z.infer<typeof saveSnapshotResponse>> {
      if (args.studentKey !== undefined && args.studentKey !== STUDENT_KEY) {
        throw new Error("Podany klucz nie pasuje do uczennicy tego panelu.");
      }
      const db = ctx.db<typeof schema>();
      const [prevMeta] = await db.select().from(schema.snapshotMeta);
      const [prevMessages, prevLessons, prevAttendance, prevGrades, prevHomework] = await Promise.all([
        db
          .select({
            sender: schema.messages.sender,
            subject: schema.messages.subject,
            dateText: schema.messages.dateText,
            body: schema.messages.body,
          })
          .from(schema.messages),
        db.select({ id: schema.timetableLessons.id }).from(schema.timetableLessons),
        db.select({ id: schema.attendanceEntries.id }).from(schema.attendanceEntries),
        db.select({ id: schema.grades.id }).from(schema.grades),
        db.select({ id: schema.homework.id }).from(schema.homework),
      ]);
      const previousCounts = {
        messages: prevMessages.length,
        lessons: prevLessons.length,
        attendanceEntries: prevAttendance.length,
        grades: prevGrades.length,
        homework: prevHomework.length,
      };

      const now = new Date();
      const statements: BatchItem<"sqlite">[] = [
        db.delete(schema.messages),
        db.delete(schema.timetableLessons),
        db.delete(schema.attendanceEntries),
        db.delete(schema.attendanceStats),
        db.delete(schema.grades),
        db.delete(schema.homework),
        db.delete(schema.subjectAverages),
        db.delete(schema.snapshotMeta),
        db.insert(schema.snapshotMeta).values({ id: 1, updatedAt: now }),
      ];
      if (args.messages.length) {
        // Preserve bodies carried by an earlier snapshot when the new one
        // does not include them, so a refresh never loses a fetched body.
        const prevBodyByRef = new Map<string, string>();
        for (const pm of prevMessages) {
          if (pm.body !== null) {
            prevBodyByRef.set(`${pm.dateText}|${pm.sender}|${pm.subject}`, pm.body);
          }
        }
        statements.push(
          db.insert(schema.messages).values(
            args.messages.map((m, i) => ({
              sender: m.sender,
              subject: m.subject,
              dateText: m.date,
              isRead: m.read ? 1 : 0,
              body: m.body ?? prevBodyByRef.get(`${m.date}|${m.sender}|${m.subject}`) ?? null,
              position: i,
            })),
          ),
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
        statements.push(
          db.insert(schema.grades).values(
            args.grades.map((g, i) => ({
              subject: g.subject,
              grade: g.grade,
              dateText: g.date,
              description: g.description,
              weight: g.weight,
              teacher: g.teacher,
              position: i,
            })),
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
      if (args.averages.length) {
        statements.push(
          db.insert(schema.subjectAverages).values(
            args.averages.map((a, i) => ({ subject: a.subject, average: a.average, position: i })),
          ),
        );
      }
      // A fresh snapshot satisfies any pending on-demand refresh
      // request, whoever saved it (the spawned task or the periodic
      // monitoring) — same rule as in Zośka's panels.
      statements.push(
        db
          .update(schema.refreshRequests)
          .set({ status: "wykonane", error: "", completedAt: now })
          .where(eq(schema.refreshRequests.status, "oczekuje")),
      );
      const [first, ...rest] = statements;
      if (first) await db.batch([first, ...rest]);
      ctx.invalidateQueries();
      return {
        ok: true as const,
        updatedAt: now.toISOString(),
        previousUpdatedAt: prevMeta ? prevMeta.updatedAt.toISOString() : null,
        counts: {
          messages: args.messages.length,
          lessons: args.timetable.length,
          attendanceEntries: args.attendance.entries.length,
          grades: args.grades.length,
          homework: args.homework.length,
        },
        previousCounts,
      };
    },
  }),

  requestRefresh: defineAction({
    description:
      "Starts an on-demand refresh of Ela's eduVulcan data IMMEDIATELY (same contract as Zośka's panels): queues the refresh request and instantly spawns a priority agent task (ctx.agent.spawnTask) that refreshes INCREMENTALLY — it first reads the stored snapshot via getSnapshot, compares each section against eduVulcan, and fetches only what is new or changed: for messages ONLY the list (headers — sender, subject, date, read flag); message bodies are NEVER fetched by a refresh and no message is opened (a body is fetched only on demand from the message view via requestMessageBody; bodies already stored are preserved by saveSnapshot), the per-subject averages copied verbatim from eduVulcan's Oceny view into saveSnapshot's averages (never computed from the grades), plus whatever changed in the timetable, attendance, grades and homework — then saves everything via saveSnapshot, which marks the request done. The request starts as 'oczekuje' without startedAt (the panel shows „W kolejce”) and the task flips startedAt via markStarted the moment it begins (the panel then shows „Pobieram z eduVulcan…”). A fresh pending request (changed within ~10 minutes) is returned as-is and its task is (re)started single-flight by its per-request dedupe key, so extra clicks never create duplicate requests or duplicate tasks. A STALE pending request (no start for ~10 minutes — well above a normal fetch — its task presumed stuck) is unlocked instead: it is marked failed ('blad') and replaced by a brand-new request with a new dedupe key, so a 'Ponów' click always starts a genuinely new task. If the task cannot run, the queued request remains for the periodic background monitoring.",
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
        await spawnEduTask(ctx, refreshTaskMessage(fresh.id), "saveSnapshot", `ela-osobisty-refresh-${fresh.id}`);
        ctx.invalidateQueries();
        return { id: fresh.id, status: "oczekuje" };
      }
      const [row] = await db
        .insert(schema.refreshRequests)
        .values({ createdAt: now, status: "oczekuje", error: "" })
        .returning({ id: schema.refreshRequests.id });
      if (!row) throw new Error("Nie udało się zapisać żądania odświeżenia.");
      await spawnEduTask(ctx, refreshTaskMessage(row.id), "saveSnapshot", `ela-osobisty-refresh-${row.id}`);
      ctx.invalidateQueries();
      return { id: row.id, status: "oczekuje" };
    },
  }),

  markStarted: defineAction({
    description:
      "Marks one on-demand queue item as STARTED (sets startedAt, status stays 'oczekuje'): kind='refresh' for a refresh request, kind='body' for a message-body request. The spawned priority task must call this as its very first step, so the panel can distinguish 'W kolejce' (spawned, not yet started, startedAt null) from the in-progress state ('Pobieram z eduVulcan…' / pobieranie treści). Idempotent: only the first call sets startedAt. Requires Ela's studentKey.",
    request: z.object({
      studentKey: z.string().min(1).max(200),
      kind: z.enum(["refresh", "body"]),
      id: z.number().int().positive(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<OkResponse> {
      requireStudentKey(args.studentKey);
      const db = ctx.db<typeof schema>();
      if (args.kind === "refresh") {
        const [row] = await db
          .select()
          .from(schema.refreshRequests)
          .where(eq(schema.refreshRequests.id, args.id));
        if (row && row.status === "oczekuje" && !row.startedAt) {
          await db
            .update(schema.refreshRequests)
            .set({ startedAt: new Date() })
            .where(eq(schema.refreshRequests.id, args.id));
        }
      } else {
        const [row] = await db
          .select()
          .from(schema.messageBodyRequests)
          .where(eq(schema.messageBodyRequests.id, args.id));
        if (row && row.status === "oczekuje" && !row.startedAt) {
          await db
            .update(schema.messageBodyRequests)
            .set({ startedAt: new Date() })
            .where(eq(schema.messageBodyRequests.id, args.id));
        }
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  listRefreshRequests: defineAction({
    description:
      "Returns Ela's pending on-demand refresh requests (status 'oczekuje'), oldest first. Each request is an INCREMENTAL refresh: the agent task spawned by requestRefresh (or the background monitoring as fallback) must first read the stored snapshot via getSnapshot, compare each eduVulcan section against it, and fetch in detail only what is new or changed — for messages only the list/headers (bodies are never fetched by a refresh; they are fetched only on demand via requestMessageBody), subject averages read ready-made from eduVulcan's Oceny view into saveSnapshot's averages (never computed) — then save the complete merged snapshot in one saveSnapshot call. Requires Ela's studentKey.",
    request: z.object({ studentKey: z.string().min(1).max(200) }),
    response: z.object({ requests: z.array(refreshRequestItemSchema) }),
    async handler(ctx, args): Promise<{ requests: RefreshRequestItem[] }> {
      requireStudentKey(args.studentKey);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.refreshRequests)
        .where(eq(schema.refreshRequests.status, "oczekuje"))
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
          }),
        ),
      };
    },
  }),

  markRefreshRequest: defineAction({
    description:
      "Marks one of Ela's on-demand refresh requests as done ('wykonane') or failed ('blad', with an error note) after the refresh task or the background monitoring fetched and saved a fresh snapshot (a saveSnapshot call already resolves pending requests as 'wykonane', so this is mainly for reporting failures). Requires Ela's studentKey.",
    request: z.object({
      studentKey: z.string().min(1).max(200),
      id: z.number().int().positive(),
      status: z.enum(["wykonane", "blad"]),
      error: z.string().max(1000).default(""),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<OkResponse> {
      requireStudentKey(args.studentKey);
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

  requestMessageBody: defineAction({
    description:
      "Queues a fetch of ONE message's body from eduVulcan and immediately spawns a priority agent task that opens the message in the logged-in eduVulcan session (opening marks it read there — the user's tap on the refresh icon in the message view is exactly that request) and stores the body via saveMessageBody. Called ONLY from the single-message view; a panel refresh never fetches bodies. Dedupes against an already pending request for the same message (returned as-is, its task re-started single-flight) and reports alreadyFetched when the body is already stored — stored bodies are never re-fetched. A stale pending request (older than ~10 minutes, task presumed stuck) is marked 'blad' and replaced by a fresh one, so a 'Ponów' tap always starts a genuinely new task. If the task cannot run, the queued request remains for the periodic background monitoring.",
    request: z.object({
      sender: z.string().trim().min(1).max(300),
      subject: z.string().trim().min(1).max(500),
      date: z.string().trim().min(1).max(100),
    }),
    response: bodyQueuedResponse,
    async handler(ctx, args): Promise<BodyQueuedResponse> {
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
        return { id: 0, alreadyFetched: true };
      }
      const ref = `${args.date}|${args.sender}|${args.subject}`;
      const pendings = await db
        .select()
        .from(schema.messageBodyRequests)
        .where(
          and(
            eq(schema.messageBodyRequests.messageRef, ref),
            eq(schema.messageBodyRequests.status, "oczekuje"),
          ),
        )
        .orderBy(asc(schema.messageBodyRequests.id));
      const now = new Date();
      const fresh = pendings.find(
        (r) => now.getTime() - r.createdAt.getTime() <= REFRESH_STALE_MS,
      );
      for (const r of pendings) {
        if (fresh && r.id === fresh.id) continue;
        await db
          .update(schema.messageBodyRequests)
          .set({
            status: "blad",
            error: "Poprzednie pobieranie treści przekroczyło 10 minut — odblokowane ponownym kliknięciem.",
            completedAt: now,
          })
          .where(eq(schema.messageBodyRequests.id, r.id));
      }
      if (fresh) {
        await spawnEduTask(
          ctx,
          bodyTaskMessage({ id: fresh.id, sender: args.sender, subject: args.subject, date: args.date }),
          "saveMessageBody",
          `ela-osobisty-body-${fresh.id}`,
        );
        ctx.invalidateQueries();
        return { id: fresh.id, alreadyFetched: false };
      }
      const [row] = await db
        .insert(schema.messageBodyRequests)
        .values({
          messageRef: ref,
          sender: args.sender,
          subject: args.subject,
          dateText: args.date,
          createdAt: now,
          status: "oczekuje",
          error: "",
        })
        .returning({ id: schema.messageBodyRequests.id });
      if (!row) throw new Error("Nie udało się zapisać żądania pobrania treści.");
      await spawnEduTask(
        ctx,
        bodyTaskMessage({ id: row.id, sender: args.sender, subject: args.subject, date: args.date }),
        "saveMessageBody",
        `ela-osobisty-body-${row.id}`,
      );
      ctx.invalidateQueries();
      return { id: row.id, alreadyFetched: false };
    },
  }),

  listMessageBodyRequests: defineAction({
    description:
      "Returns Ela's pending message-body fetch requests (status 'oczekuje'), oldest first, for the spawned body task and the background monitoring: open each message in the logged-in eduVulcan session and store its body via saveMessageBody (which resolves the request as 'pobrana'), or report failure via markMessageBodyRequest. Requires Ela's studentKey.",
    request: z.object({ studentKey: z.string().min(1).max(200) }),
    response: z.object({ requests: z.array(bodyRequestItemSchema) }),
    async handler(ctx, args): Promise<{ requests: BodyRequestItem[] }> {
      requireStudentKey(args.studentKey);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.messageBodyRequests)
        .where(eq(schema.messageBodyRequests.status, "oczekuje"))
        .orderBy(asc(schema.messageBodyRequests.id))
        .limit(100);
      return {
        requests: rows.map(
          (r): BodyRequestItem => ({
            id: r.id,
            sender: r.sender,
            subject: r.subject,
            date: r.dateText,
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

  saveMessageBody: defineAction({
    description:
      "Stores the body text of one of Ela's messages fetched from eduVulcan (by the on-demand body task or the background monitoring), marks the message read in the panel (it was opened in eduVulcan, which marks it read there too) and resolves its pending body-fetch requests as 'pobrana'. Reports found=false when the message is no longer in the snapshot. Requires Ela's studentKey.",
    request: z.object({
      studentKey: z.string().min(1).max(200),
      sender: z.string().min(1).max(300),
      subject: z.string().min(1).max(500),
      date: z.string().min(1).max(100),
      body: z.string().max(20000),
    }),
    response: savedBodyResponse,
    async handler(ctx, args): Promise<SavedBodyResponse> {
      requireStudentKey(args.studentKey);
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
      if (!msg) return { ok: true as const, found: false };
      const now = new Date();
      const ref = `${args.date}|${args.sender}|${args.subject}`;
      await db.batch([
        db
          .update(schema.messages)
          .set({ body: args.body, isRead: 1 })
          .where(eq(schema.messages.id, msg.id)),
        db
          .update(schema.messageBodyRequests)
          .set({ status: "pobrana", error: "", completedAt: now })
          .where(
            and(
              eq(schema.messageBodyRequests.messageRef, ref),
              eq(schema.messageBodyRequests.status, "oczekuje"),
            ),
          ),
      ]);
      ctx.invalidateQueries();
      return { ok: true as const, found: true };
    },
  }),

  markMessageBodyRequest: defineAction({
    description:
      "Marks one of Ela's message-body fetch requests as fetched ('pobrana') or failed ('blad', with an error note) after the body task or the background monitoring tried to open the message in eduVulcan (saveMessageBody already resolves pending requests on success, so this is mainly for reporting failures). Requires Ela's studentKey.",
    request: z.object({
      studentKey: z.string().min(1).max(200),
      id: z.number().int().positive(),
      status: z.enum(["pobrana", "blad"]),
      error: z.string().max(1000).default(""),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<OkResponse> {
      requireStudentKey(args.studentKey);
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.messageBodyRequests)
        .set({
          status: args.status,
          error: args.status === "blad" ? args.error : "",
          completedAt: new Date(),
        })
        .where(eq(schema.messageBodyRequests.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;
