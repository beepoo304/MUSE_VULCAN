import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import {
CalendarDays,
Check,
ChevronDown,
ChevronLeft,
ChevronRight,
ClipboardList,
Clock,
FilePlus2,
KeyRound,
Loader2,
Mail,
Minus,
Pencil,
RefreshCw,
Reply,
Search,
Send,
Smile,
Star,
Trash2,
TriangleAlert,
UserCheck,
X,
} from "lucide-react";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";

const FIELDS = actionFields<typeof Actions>();

type Snapshot = ApiResponse<typeof api, "getSnapshot">;
type Message = Snapshot["messages"][number];
type PlanDay = Snapshot["plan"][number];
type AttendanceEntry = Snapshot["attendance"]["entries"][number];
type Grade = Snapshot["grades"][number];
type TaskItem = Snapshot["tasks"][number];
type Outbox = ApiResponse<typeof api, "getOutbox">;
type ReplyItem = Outbox["replies"][number];
type ExcuseItem = Outbox["excuses"][number];
type BodyRequestItem = Outbox["bodyRequests"][number];
type DeletionItem = Outbox["deletions"][number];
type RefreshItem = Outbox["refreshRequests"][number];
type OutboxStatus = ReplyItem["status"];

type TabId = "wiadomosci" | "plan" | "frekwencja" | "oceny" | "zadania";

const TABS: { id: TabId; label: string; icon: typeof Mail }[] = [
  { id: "frekwencja", label: "Frekwencja", icon: UserCheck },
  { id: "wiadomosci", label: "Wiadomości", icon: Mail },
  { id: "plan", label: "Plan lekcji", icon: CalendarDays },
  { id: "oceny", label: "Oceny", icon: Star },
  { id: "zadania", label: "Zadania i sprawdziany", icon: ClipboardList },
];

const CARD = "rounded-[var(--radius)] bg-[var(--surface)]";
const CHIP = "rounded-full bg-[var(--surface-soft)]";

// --- date helpers ---------------------------------------------------------

const PL_MONTHS: Record<string, number> = {
  stycznia: 0, sty: 0,
  lutego: 1, lut: 1,
  marca: 2, mar: 2,
  kwietnia: 3, kwi: 3,
  maja: 4, maj: 4,
  czerwca: 5, cze: 5,
  lipca: 6, lip: 6,
  sierpnia: 7, sie: 7,
  września: 8, wrz: 8,
  października: 9, października2: 9, paź: 9, paz: 9,
  listopada: 10, lis: 10,
  grudnia: 11, gru: 11,
};

// Parse an eduVulcan date string ("11.12.2026", "2026-12-11", or
// "Piątek, 11 grudnia 2026") into a local Date at midnight; null when the
// shape is unknown.
function parseDatePrefix(value: string): Date | null {
  const iso = /(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (iso) return new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
  const pl = /(\d{1,2})\.(\d{1,2})\.(\d{4})/.exec(value);
  if (pl) return new Date(Number(pl[3]), Number(pl[2]) - 1, Number(pl[1]));
  const named = /(\d{1,2})\s+([a-ząćęłńóśźż]+)\s+(\d{4})/i.exec(value.toLowerCase());
  if (named) {
    const month = PL_MONTHS[named[2] ?? ""];
    if (month !== undefined) return new Date(Number(named[3]), month, Number(named[1]));
  }
  return null;
}

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function addDays(d: Date, n: number): Date {
  const out = new Date(d);
  out.setDate(out.getDate() + n);
  return out;
}

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function mondayOfWeek(d: Date): Date {
  const day = startOfDay(d);
  const dow = (day.getDay() + 6) % 7; // Monday = 0
  return addDays(day, -dow);
}

function diffDays(a: Date, b: Date): number {
  return Math.round((startOfDay(a).getTime() - startOfDay(b).getTime()) / 86400000);
}

function formatStan(iso: string): string {
  const formatted = new Intl.DateTimeFormat("pl-PL", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Warsaw",
  }).format(new Date(iso));
  return formatted.replace(",", "");
}

// Time only ("HH:mm") — used by the one-line refresh status, where the
// full date would make the line wrap and shift the layout.
function formatTime(iso: string): string {
  return new Intl.DateTimeFormat("pl-PL", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Warsaw",
  }).format(new Date(iso));
}

function formatFetchedAt(iso: string): string {
  return new Intl.DateTimeFormat("pl-PL", {
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Warsaw",
  }).format(new Date(iso));
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0]?.[0] ?? "?";
  const second = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? "") : "";
  return (first + second).toUpperCase();
}

function messageKeyOf(sender: string, subject: string, date: string): string {
  return `${sender}|${subject}|${date}`;
}

function taskKeyOf(t: TaskItem): string {
  return `${t.date}|${t.subject}|${t.kind}|${t.description}`;
}

const SEEN_TASKS_KEY = "zoska:seenTaskKeys";
const ACTIVE_TAB_KEY = "zoska:activeTab";

function unreadCount(data: Snapshot): number {
  return data.messages.filter((m) => !m.read && !m.inTrash).length;
}

// --- app shell ------------------------------------------------------------

export function App() {
  // The active tab persists in sessionStorage: a refresh runs for
  // minutes with constant polling, and if the view ever remounts or
  // the frame reloads mid-refresh, the user lands back on the tab they
  // were on — never bounced to the default Frekwencja tab.
  const [tab, setTabState] = useState<TabId>(() => {
    try {
      const saved = window.sessionStorage.getItem(ACTIVE_TAB_KEY);
      return TABS.some((t) => t.id === saved) ? (saved as TabId) : "frekwencja";
    } catch {
      return "frekwencja";
    }
  });
  const setTab = (next: TabId) => {
    setTabState(next);
    try {
      window.sessionStorage.setItem(ACTIVE_TAB_KEY, next);
    } catch {
      // Storage unavailable — the tab simply lives in state.
    }
  };
  const queryClient = useQueryClient();
  const snapshot = useQuery({
    queryKey: ["snapshot"],
    queryFn: () => api.getSnapshot({}),
    // Keep the previous snapshot on screen while a refetch is in
    // flight: during a refresh the panel polls every few seconds, and
    // without this the content flashed out to the loading/blank state
    // on every cycle (the visible "mruganie").
    placeholderData: keepPreviousData,
    // Poll for the whole life of a pending refresh — however long the
    // fetch legitimately takes — so one click fetches and the view
    // finishes updating on its own, with no retry click needed. (The
    // panel used to stop being able to tell whether data had landed;
    // now it keeps polling until the refresh resolves, even past the
    // 10-minute stale threshold.)
    refetchInterval: (query) => (query.state.data?.refreshPending ? 5000 : false),
  });
  const outbox = useQuery({
    queryKey: ["outbox"],
    queryFn: () => api.getOutbox({}),
    placeholderData: keepPreviousData,
  });
  const data = snapshot.data;
  const replies = outbox.data?.replies ?? [];
  const excuses = outbox.data?.excuses ?? [];
  const bodyRequests = outbox.data?.bodyRequests ?? [];
  const refreshRequests = outbox.data?.refreshRequests ?? [];
  const deletions = outbox.data?.deletions ?? [];
  // Refresh state comes from getSnapshot (single source of truth, same
  // as Bartek's panel): pending / stale (older than 10 min) / when it
  // was requested. The outbox list is only a fallback while an older
  // snapshot shape is cached.
  const pendingRefreshFromOutbox = refreshRequests.find((r) => r.status === "oczekuje") ?? null;
  const latestRefreshFromOutbox = refreshRequests[0] ?? null;
  const refreshPending = data ? data.refreshPending : !!pendingRefreshFromOutbox;
  const refreshStale = data ? data.refreshStale : false;
  const refreshRequestedAt = data ? data.refreshRequestedAt : (pendingRefreshFromOutbox?.createdAt ?? null);
  const refreshStartedAt = data ? data.refreshStartedAt : (pendingRefreshFromOutbox?.startedAt ?? null);
  const refreshFetchStartedAt = data
    ? data.refreshFetchStartedAt
    : (pendingRefreshFromOutbox?.fetchStartedAt ?? null);
  const refreshSaveStartedAt = data
    ? data.refreshSaveStartedAt
    : (pendingRefreshFromOutbox?.saveStartedAt ?? null);
  const refreshStatus = data ? data.refreshStatus : (latestRefreshFromOutbox?.status ?? null);
  const refreshTimings = data ? data.refreshTimings : (latestRefreshFromOutbox?.timings ?? null);
  const refreshPhase: "brak" | "kolejka" | "pobieranie" | "zapis" = data
    ? data.refreshPhase
    : !pendingRefreshFromOutbox
      ? "brak"
      : pendingRefreshFromOutbox.saveStartedAt
        ? "zapis"
        : pendingRefreshFromOutbox.startedAt
          ? "pobieranie"
          : "kolejka";

  // Badge on the Zadania tab: tasks that appeared in the diary since
  // the user last opened that tab. Seen keys persist in localStorage;
  // on the very first run everything already listed counts as seen, so
  // the badge only lights up for genuinely new items.
  const [seenTaskKeys, setSeenTaskKeys] = useState<string[] | null>(() => {
    try {
      const raw = window.localStorage.getItem(SEEN_TASKS_KEY);
      const parsed: unknown = raw ? JSON.parse(raw) : null;
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : null;
    } catch {
      return null;
    }
  });
  const seenTaskSet = useMemo(() => new Set(seenTaskKeys ?? []), [seenTaskKeys]);
  const newTasksCount =
    data?.hasSnapshot && seenTaskKeys !== null
      ? data.tasks.filter((t) => !seenTaskSet.has(taskKeyOf(t))).length
      : 0;

  const persistSeenTasks = (keys: string[]) => {
    setSeenTaskKeys(keys);
    try {
      window.localStorage.setItem(SEEN_TASKS_KEY, JSON.stringify(keys));
    } catch {
      // Storage unavailable — the badge simply recomputes on next visit.
    }
  };

  useEffect(() => {
    if (seenTaskKeys === null && data?.hasSnapshot) {
      persistSeenTasks(data.tasks.map(taskKeyOf));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seenTaskKeys, data?.hasSnapshot]);

  // Opening the Zadania tab marks everything currently listed as seen.
  useEffect(() => {
    if (tab !== "zadania" || !data || seenTaskKeys === null) return;
    const merged = new Set(seenTaskKeys);
    let changed = false;
    for (const t of data.tasks) {
      const k = taskKeyOf(t);
      if (!merged.has(k)) {
        merged.add(k);
        changed = true;
      }
    }
    if (changed) persistSeenTasks([...merged]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, data, seenTaskKeys]);

  const requestRefresh = useMutation({
    mutationFn: async () => await api.requestRefresh({}),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["outbox"] });
      queryClient.invalidateQueries({ queryKey: ["snapshot"] });
    },
  });

  // While ANY on-demand work is pending (refresh, message body, reply,
  // new message, deletion, excuse), the matching server action has
  // already spawned an agent task that does the eduVulcan work right
  // away and writes the result back (saveSnapshot / saveMessageBody /
  // mark*). Poll every 4 s so the fresh data and the flipped statuses
  // appear on their own, with no manual reload; the save actions also
  // invalidate the queries server-side as a second channel. The refresh
  // itself is polled for its whole life (see refetchInterval above),
  // including past the stale threshold, so a late save still lands.
  const hasPendingWork =
    refreshPending ||
    replies.some((r) => r.status === "oczekuje") ||
    excuses.some((e) => e.status === "oczekuje") ||
    bodyRequests.some((r) => r.status === "oczekuje") ||
    deletions.some((d) => d.status === "oczekuje");
  useEffect(() => {
    if (!hasPendingWork) return;
    const timer = setInterval(() => {
      snapshot.refetch();
      outbox.refetch();
    }, 4000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasPendingWork]);

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto w-full max-w-2xl px-4 pb-10">
        <header className="pb-4 pt-6">
          <h1 className="text-3xl font-semibold tracking-tight">Zośka</h1>
          <p className="mt-1 text-sm text-[var(--dim)]">
            Dziennik eduVulcan
            {data?.hasSnapshot && data.fetchedAt
              ? ` · ostatnia aktualizacja: ${formatStan(data.fetchedAt)}`
              : ""}
          </p>
        </header>

        {snapshot.isPending ? (
          <p className="flex items-center justify-center gap-2.5 py-10 text-center text-[var(--dim)]">
            <Loader2 size={18} className="animate-spin text-[var(--accent)]" aria-hidden />
            Wczytuję panel Zośki…
          </p>
        ) : snapshot.isError ? (
          <div className={`${CARD} p-6 text-center`}>
            <p className="font-medium">Nie udało się wczytać danych.</p>
            <p className="mt-1 text-sm text-[var(--dim)]">Sprawdź połączenie i spróbuj ponownie.</p>
            <button
              type="button"
              onClick={() => snapshot.refetch()}
              className="mt-4 rounded-full bg-[var(--accent)] px-5 text-sm font-semibold text-[var(--on-accent)]"
            >
              Spróbuj ponownie
            </button>
          </div>
        ) : data && !data.hasSnapshot ? (
          <EmptyState />
        ) : data ? (
          <>
            <nav aria-label="Zakładki dziennika" className="flex flex-wrap gap-2 pb-4">
              {TABS.map(({ id, label, icon: Icon }) => {
                const active = tab === id;
                const badge =
                  id === "wiadomosci" ? unreadCount(data) : id === "zadania" ? newTasksCount : 0;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={active}
                    aria-label={badge > 0 ? (id === "zadania" ? `${label}, ${badge} nowych` : `${label}, ${badge}`) : label}
                    onClick={() => setTab(id)}
                    className={
                      active
                        ? "flex items-center gap-2 rounded-full bg-[var(--accent)] px-4 text-sm font-semibold text-[var(--on-accent)]"
                        : `flex items-center gap-2 rounded-full ${CHIP} px-4 text-sm font-medium`
                    }
                  >
                    <Icon size={16} aria-hidden />
                    {label}
                    {badge > 0 ? (
                      <span
                        className={
                          active
                            ? "rounded-full bg-[var(--on-accent)] px-1.5 text-xs font-bold text-[var(--accent)]"
                            : "rounded-full bg-[var(--warn)] px-1.5 text-xs font-bold text-[#0b1424]"
                        }
                      >
                        {badge}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </nav>

            {tab === "wiadomosci" ? (
              <MessagesSection
                messages={data.messages}
                replies={replies}
                bodyRequests={bodyRequests}
                deletions={deletions}
                header={
                  <StanRow
                    fetchedAt={data.fetchedAt}
                    pending={refreshPending}
                    stale={refreshStale}
                    requestedAt={refreshRequestedAt}
                    startedAt={refreshStartedAt}
                    fetchStartedAt={refreshFetchStartedAt}
                    saveStartedAt={refreshSaveStartedAt}
                    status={refreshStatus}
                    timings={refreshTimings}
                    phase={refreshPhase}
                    sending={requestRefresh.isPending}
                    failed={requestRefresh.isError}
                    onRefresh={() => requestRefresh.mutate()}
                  />
                }
              />
            ) : null}
            {tab === "plan" ? <PlanSection plan={data.plan} grades={data.grades} tasks={data.tasks} /> : null}
            {tab === "frekwencja" ? (
              <AttendanceSection stats={data.attendance.stats} entries={data.attendance.entries} excuses={excuses} plan={data.plan} />
            ) : null}
            {tab === "oceny" ? <GradesSection grades={data.grades} fetchedAt={data.fetchedAt} /> : null}
            {tab === "zadania" ? <TasksSection tasks={data.tasks} /> : null}
          </>
        ) : null}
      </main>
    </div>
  );
}

// Refresh bar of the Wiadomości tab (the refresh control lives only
// there — the user refreshes from the messages view, or not at all):
// on the left, WHEN the displayed data was downloaded
// ("Pobrano: dd.MM.yyyy HH:mm" = the snapshot's fetchedAt) on a single
// line that never wraps; on the right a text button "↻ Odśwież"
// (icon + label, always the same size, color and position). Like
// Bartek's panel, the button is blocked only by its own click in
// flight — never by a pending refresh. While one is running it stays
// clickable (a click restarts it single-flight, without duplication);
// once the refresh is stale (hung, older than 10 min) or the click
// itself failed, the same button in the same place reads "↻ Ponów" —
// the server then drops the stuck request and starts a fresh one with
// a new dedupe key.
//
// The live status under the row is one short status — an icon plus
// "Pobieram… rozpoczęto HH:mm · trwa N s" (the elapsed fetch time
// comes from the stage timestamps the task reports via
// markRefreshStage/heartbeat; the fetch stage has a hard 90 s limit,
// after which the task saves partially), "W kolejce · zgłoszono
// HH:mm" or "Zapisuję… rozpoczęto HH:mm" — with no explanatory extra
// text. After an error or a hang it reads "⚠ Nie udało się
// odświeżyć"; after a partial save (fetch limit hit, some sections
// not updated) it reads "⚠ Pobrano częściowo" — merged with that
// refresh's stage times, in the terse ela-osobisty format (total
// first as a bare "125s", then "kol. / pob. / zap."), so the total
// appears only once. When the fetch finishes fully, the pending
// request resolves, the status disappears and "Pobrano" (like the
// header's "ostatnia aktualizacja") shows the new snapshot time; in
// its place the stage durations of that refresh appear, computed in
// code from the stage timestamps the task reported (kolejka /
// pobieranie / zapis / łącznie, in seconds). Status and timing text
// WRAPS at segment boundaries instead of running on one nowrap line:
// the full timings string is wider than a phone screen and its tail
// used to be clipped off the right edge, unreadable.
function secondsOf(ms: number): string {
  return `${Math.max(0, Math.round(ms / 1000))} s`;
}

function stageSecs(ms: number): string {
  return `${Math.max(0, Math.round(ms / 1000))}s`;
}

function StanRow({
  fetchedAt,
  pending,
  stale,
  requestedAt,
  startedAt,
  fetchStartedAt,
  saveStartedAt,
  status,
  timings,
  phase,
  sending,
  failed,
  onRefresh,
}: {
  fetchedAt: string | null;
  pending: boolean;
  stale: boolean;
  requestedAt: string | null;
  startedAt: string | null;
  fetchStartedAt: string | null;
  saveStartedAt: string | null;
  status: "oczekuje" | "wykonane" | "czesciowe" | "blad" | null;
  timings: { queueMs: number | null; fetchMs: number | null; saveMs: number | null; totalMs: number | null } | null;
  phase: "brak" | "kolejka" | "pobieranie" | "zapis";
  sending: boolean;
  failed: boolean;
  onRefresh: () => void;
}) {
  const fetching = pending && !stale;
  const queued = fetching && phase === "kolejka";
  const downloading = fetching && phase === "pobieranie";
  const saving = fetching && phase === "zapis";
  const partial = !pending && status === "czesciowe";
  const failedState = !pending && status === "blad";
  const retry = stale || failed || partial || failedState;
  const errored = !fetching && (stale || failed || failedState);
  const fetchStamp = fetchStartedAt ?? startedAt;
  const fetchElapsedS = fetchStamp
    ? Math.max(0, Math.round((Date.now() - new Date(fetchStamp).getTime()) / 1000))
    : null;
  // Terse stage summary in the ela-osobisty format — total first as
  // a bare "125s", then the measured stages abbreviated
  // ("kol. / pob. / zap."). Merged into the partial status below, so
  // the total shows once; the status text wraps when it needs to.
  const stageSummary = timings
    ? [
        timings.totalMs !== null ? stageSecs(timings.totalMs) : null,
        timings.queueMs !== null ? `kol. ${stageSecs(timings.queueMs)}` : null,
        timings.fetchMs !== null ? `pob. ${stageSecs(timings.fetchMs)}` : null,
        timings.saveMs !== null ? `zap. ${stageSecs(timings.saveMs)}` : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : "";
  // Stage durations of the last finished refresh, shown until the
  // next refresh starts (the live status lines above take the slot
  // while one is running). Shown for the wykonane and blad terminal
  // states — a partial refresh folds its stage times into the
  // "Pobrano częściowo" line instead. Rendered as segments that WRAP
  // at the "·" boundaries (see the JSX below): the full
  // "kolejka … · pobieranie … · zapis … · łącznie …" text is wider
  // than a phone screen, and as a single nowrap line its tail
  // ("łącznie …") was clipped off the right edge.
  const doneTimingParts =
    !pending &&
    (status === "wykonane" || status === "blad") &&
    timings &&
    timings.totalMs !== null
      ? [
          timings.queueMs !== null ? `kolejka ${secondsOf(timings.queueMs)}` : null,
          timings.fetchMs !== null ? `pobieranie ${secondsOf(timings.fetchMs)}` : null,
          timings.saveMs !== null ? `zapis ${secondsOf(timings.saveMs)}` : null,
          `łącznie ${secondsOf(timings.totalMs)}`,
        ].filter((p): p is string => p !== null)
      : null;
  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <p className="whitespace-nowrap text-sm text-[var(--dim)]">
          {fetchedAt ? `Pobrano: ${formatStan(fetchedAt)}` : "Brak danych"}
        </p>
        <button
          type="button"
          aria-label={retry ? "Ponów odświeżanie wiadomości" : "Odśwież wiadomości"}
          onClick={onRefresh}
          disabled={sending}
          className="flex shrink-0 items-center gap-1.5 whitespace-nowrap text-sm font-semibold text-[var(--accent)] disabled:opacity-70"
        >
          <RefreshCw size={15} className={sending || downloading || saving ? "animate-spin" : undefined} aria-hidden />
          {retry ? "Ponów" : "Odśwież"}
        </button>
      </div>
      {/* Fixed-height status slot: exactly two lines of the status
          text (text-xs leading-relaxed), reserved in EVERY state —
          live status, finished timings, or nothing at all. The status
          variants used to render conditionally with their own heights
          (0, 1 or 2 lines), so each phase change during the polling
          cycle shoved the whole message list up or down — the visible
          "mruganie". With the slot height constant, only the text
          inside it ever changes. */}
      <div className="mt-1.5 min-h-10">
        {queued ? (
          <p role="status" className="flex items-start gap-1.5 text-left text-xs leading-relaxed text-[var(--dim)]">
            <Clock size={13} className="mt-0.5 shrink-0 text-[var(--amber)]" aria-hidden />
            <span>W kolejce{requestedAt ? ` · zgłoszono ${formatTime(requestedAt)}` : ""}</span>
          </p>
        ) : null}
        {downloading ? (
          <p role="status" className="flex items-start gap-1.5 text-left text-xs leading-relaxed text-[var(--dim)]">
            <Loader2 size={13} className="mt-0.5 shrink-0 animate-spin text-[var(--accent)]" aria-hidden />
            <span>
              Pobieram…{fetchStamp ? ` rozpoczęto ${formatTime(fetchStamp)}` : ""}
              {fetchElapsedS !== null ? ` · trwa ${fetchElapsedS} s` : ""}
            </span>
          </p>
        ) : null}
        {saving ? (
          <p role="status" className="flex items-start gap-1.5 text-left text-xs leading-relaxed text-[var(--dim)]">
            <Loader2 size={13} className="mt-0.5 shrink-0 animate-spin text-[var(--accent)]" aria-hidden />
            <span>Zapisuję…{saveStartedAt ? ` rozpoczęto ${formatTime(saveStartedAt)}` : ""}</span>
          </p>
        ) : null}
        {partial ? (
          <p role="status" className="flex items-start gap-1.5 text-left text-xs font-medium leading-relaxed text-[var(--warn)]">
            <TriangleAlert size={13} className="mt-0.5 shrink-0" aria-hidden />
            <span>
              Pobrano częściowo{stageSummary ? ` · ${stageSummary}` : ""}
            </span>
          </p>
        ) : null}
        {doneTimingParts ? (
          <p className="flex items-start gap-1.5 text-left text-xs leading-relaxed text-[var(--dim)]">
            <Clock size={13} className="mt-0.5 shrink-0" aria-hidden />
            <span className="flex flex-wrap items-baseline gap-x-1.5">
              {doneTimingParts.map((part, i) => (
                <span key={part} className="whitespace-nowrap">
                  {i > 0 ? <span className="mr-1.5" aria-hidden>·</span> : null}
                  {part}
                </span>
              ))}
            </span>
          </p>
        ) : null}
        {errored ? (
          <p role="status" className="flex items-start gap-1.5 text-left text-xs font-medium leading-relaxed text-[var(--warn)]">
            <TriangleAlert size={13} className="mt-0.5 shrink-0" aria-hidden />
            <span>Nie udało się odświeżyć</span>
          </p>
        ) : null}
      </div>
    </div>
  );
}

function EmptyState() {
  return (
    <section className={`${CARD} px-6 py-10 text-center`}>
      <div className={`mx-auto flex h-16 w-16 items-center justify-center rounded-full ${CHIP} text-[var(--accent)]`}>
        <KeyRound size={28} aria-hidden />
      </div>
      <h2 className="mt-4 text-xl font-semibold">Wymagane zalogowanie do eduVulcan</h2>
      <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-[var(--dim)]">
        Ten panel pokazuje dane Zośki pobrane z dziennika eduVulcan: wiadomości, plan lekcji,
        frekwencję, oceny oraz zadania i sprawdziany. Nie pobrano jeszcze żadnych danych — po
        zalogowaniu się opiekuna do eduVulcan w przeglądarce Muse monitoring pobierze pierwszą
        migawkę i wszystko pojawi się tutaj automatycznie.
      </p>
    </section>
  );
}

function SectionEmpty({ text }: { text: string }) {
  return (
    <section className={`${CARD} px-5 py-8 text-center`}>
      <p className="text-sm text-[var(--dim)]">{text}</p>
    </section>
  );
}

function statusLabel(status: OutboxStatus, startedAt?: string | null): string {
  if (status === "wyslana") return "Wysłana";
  if (status === "blad") return "Błąd wysyłki";
  return startedAt ? "Wysyłanie" : "W kolejce";
}

function replyStatusLabel(status: OutboxStatus, startedAt?: string | null): string {
  if (status === "wyslana") return "Wysłana";
  if (status === "blad") return "Błąd";
  return startedAt ? "Wysyłanie" : "W kolejce";
}

function statusColor(status: OutboxStatus): string {
  if (status === "wyslana") return "var(--mint)";
  if (status === "blad") return "var(--warn)";
  return "var(--amber)";
}

function StatusChip({
  status,
  variant,
  startedAt,
}: {
  status: OutboxStatus;
  variant?: "reply";
  startedAt?: string | null;
}) {
  return (
    <span
      className={`inline-block shrink-0 rounded-full ${CHIP} px-2.5 py-1 text-xs font-semibold`}
      style={{ color: statusColor(status) }}
    >
      {variant === "reply" ? replyStatusLabel(status, startedAt) : statusLabel(status, startedAt)}
    </span>
  );
}

// --- Wiadomości -----------------------------------------------------------

type BoxId = "odebrane" | "wyslanie" | "kosz";

function MessagesSection({
  messages,
  replies,
  bodyRequests,
  deletions,
  header,
}: {
  messages: Message[];
  replies: ReplyItem[];
  bodyRequests: BodyRequestItem[];
  deletions: DeletionItem[];
  // Refresh bar ("Pobrano: …" + refresh icon + live status), rendered
  // at the top of the list view only — the detail and compose views
  // stay clean, and no other tab shows a refresh control.
  header: ReactNode;
}) {
  const [box, setBox] = useState<BoxId>("odebrane");
  const [search, setSearch] = useState("");
  const [composing, setComposing] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);

  const inboxMessages = messages.filter((m) => !m.inTrash);
  const trashMessages = messages.filter((m) => m.inTrash);
  const unread = inboxMessages.filter((m) => !m.read).length;

  const query = search.trim().toLowerCase();
  const matches = (m: Message) =>
    !query || m.sender.toLowerCase().includes(query) || m.subject.toLowerCase().includes(query);
  const visibleInbox = inboxMessages.filter(matches);
  const visibleTrash = trashMessages.filter(matches);

  const selected = messages.find((m) => messageKeyOf(m.sender, m.subject, m.date) === selectedKey) ?? null;

  if (selected) {
    return (
      <MessageDetail
        message={selected}
        trashed={selected.inTrash}
        backLabel={selected.inTrash ? "Kosz" : "Odebrane"}
        bodyRequests={bodyRequests.filter(
          (r) => messageKeyOf(r.messageSender, r.messageSubject, r.messageDate) === selectedKey,
        )}
        deletions={deletions.filter(
          (d) => messageKeyOf(d.messageSender, d.messageSubject, d.messageDate) === selectedKey,
        )}
        onBack={() => setSelectedKey(null)}
      />
    );
  }

  if (composing) {
    return (
      <ComposeView
        onCancel={() => setComposing(false)}
        onSent={() => {
          setComposing(false);
          setBox("wyslanie");
        }}
      />
    );
  }

  const chips: { id: BoxId; label: string; badge?: number }[] = [
    { id: "odebrane", label: "Odebrane", badge: unread },
    { id: "wyslanie", label: "Wysłane" },
    { id: "kosz", label: "Kosz", badge: trashMessages.length },
  ];

  return (
    <div className="flex flex-col gap-4">
      {header}
      <div className="flex flex-wrap items-center gap-2">
        {chips.map((chip) => {
          const active = box === chip.id;
          return (
            <button
              key={chip.id}
              type="button"
              aria-pressed={active}
              aria-label={chip.badge ? `${chip.label}, ${chip.badge}` : chip.label}
              onClick={() => setBox(chip.id)}
              className={
                active
                  ? "flex items-center gap-2 rounded-full bg-[var(--accent)] px-4 text-sm font-semibold text-[var(--on-accent)]"
                  : `flex items-center gap-2 rounded-full ${CHIP} px-4 text-sm font-medium`
              }
            >
              {chip.label}
              {chip.badge ? (
                <span
                  className={
                    active
                      ? "rounded-full bg-[var(--on-accent)] px-1.5 text-xs font-bold text-[var(--accent)]"
                      : "rounded-full bg-[var(--warn)] px-1.5 text-xs font-bold text-[#0b1424]"
                  }
                >
                  {chip.badge}
                </span>
              ) : null}
            </button>
          );
        })}
        <span className="flex-1" />
        <button
          type="button"
          onClick={() => setComposing(true)}
          className="flex items-center gap-2 rounded-full bg-[var(--accent)] px-4 text-sm font-semibold text-[var(--on-accent)]"
        >
          <Pencil size={15} aria-hidden />
          Napisz
        </button>
      </div>

      {box !== "wyslanie" ? (
        <label className={`flex items-center gap-2 rounded-full ${CHIP} px-4`}>
          <Search size={16} aria-hidden className="shrink-0 text-[var(--dim)]" />
          <input
            type="search"
            aria-label="Szukaj wiadomości"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Szukaj…"
            className="w-full bg-transparent text-sm outline-none placeholder:text-[var(--dim)]"
          />
        </label>
      ) : null}

      {box === "odebrane" ? (
        visibleInbox.length === 0 ? (
          <SectionEmpty text={query ? "Brak wiadomości pasujących do wyszukiwania." : "Brak wiadomości w skrzynce odbiorczej."} />
        ) : (
          <section aria-label="Skrzynka odbiorcza" className={`${CARD} overflow-hidden`}>
            <ul className="divide-y divide-[var(--border)]">
              {visibleInbox.map((m, i) => (
                <MessageRow key={`${m.date}-${m.subject}-${i}`} message={m} onOpen={() => setSelectedKey(messageKeyOf(m.sender, m.subject, m.date))} />
              ))}
            </ul>
          </section>
        )
      ) : null}

      {box === "kosz" ? (
        visibleTrash.length === 0 ? (
          <SectionEmpty text={query ? "Brak wiadomości pasujących do wyszukiwania." : "Kosz jest pusty."} />
        ) : (
          <section aria-label="Kosz" className={`${CARD} overflow-hidden`}>
            <ul className="divide-y divide-[var(--border)]">
              {visibleTrash.map((m, i) => {
                const deletion = deletions.find(
                  (d) => messageKeyOf(d.messageSender, d.messageSubject, d.messageDate) === messageKeyOf(m.sender, m.subject, m.date),
                );
                return (
                  <MessageRow
                    key={`${m.date}-${m.subject}-${i}`}
                    message={m}
                    onOpen={() => setSelectedKey(messageKeyOf(m.sender, m.subject, m.date))}
                    footer={
                      deletion ? (
                        <span
                          className={`mt-1.5 inline-block rounded-full ${CHIP} px-2.5 py-1 text-xs font-semibold`}
                          style={{ color: deletion.status === "usunieta" ? "var(--mint)" : "var(--amber)" }}
                        >
                          {deletion.status === "usunieta"
                            ? "Usunięta w eduVulcan"
                            : deletion.status === "blad"
                              ? "Błąd usuwania"
                              : deletion.startedAt
                                ? "Usuwanie…"
                                : "W kolejce"}
                        </span>
                      ) : null
                    }
                  />
                );
              })}
            </ul>
          </section>
        )
      ) : null}

      {box === "wyslanie" ? (
        replies.length === 0 ? (
          <SectionEmpty text="Brak wysłanych wiadomości." />
        ) : (
          <section aria-label="Wysłane" className="flex flex-col gap-3">
            {replies.map((r) => (
              <article key={r.id} className={`${CARD} p-4`}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate font-semibold">{r.isNew ? r.messageSubject : `Re: ${r.messageSubject}`}</p>
                    <p className="text-sm text-[var(--dim)]">do: {r.messageSender}</p>
                  </div>
                  <StatusChip status={r.status} variant="reply" startedAt={r.startedAt} />
                </div>
                <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed">{r.body}</p>
                {r.status === "blad" && r.error ? <p className="mt-1.5 text-sm text-[var(--warn)]">{r.error}</p> : null}
                <p className="mt-1.5 text-xs text-[var(--dim)]">Dodano: {formatFetchedAt(r.createdAt)}</p>
              </article>
            ))}
          </section>
        )
      ) : null}
    </div>
  );
}

function MessageRow({
  message,
  onOpen,
  footer,
}: {
  message: Message;
  onOpen: () => void;
  footer?: ReactNode;
}) {
  const unread = !message.read && !message.inTrash;
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        aria-label={`Otwórz wiadomość: ${message.subject}`}
        className="flex w-full items-start gap-3 px-4 py-3 text-left"
      >
        <span
          aria-hidden
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-bold"
          style={{
            backgroundColor: unread ? "var(--accent)" : "var(--surface-soft)",
            color: unread ? "var(--on-accent)" : "var(--dim)",
          }}
        >
          {initials(message.sender)}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-3">
            <span className={`truncate text-sm ${unread ? "font-semibold" : "font-medium"}`}>{message.sender}</span>
            <span className="shrink-0 text-xs text-[var(--dim)]">{message.date}</span>
          </span>
          <span className={`mt-0.5 block truncate text-sm ${unread ? "font-semibold" : ""}`}>{message.subject}</span>
          {message.body ? (
            <span className="mt-0.5 block truncate text-xs text-[var(--dim)]">{message.body}</span>
          ) : null}
          {unread ? <span className="mt-0.5 block text-xs font-medium text-[var(--accent)]">Nieprzeczytana</span> : null}
          {footer}
        </span>
      </button>
    </li>
  );
}

function ComposeView({ onCancel, onSent }: { onCancel: () => void; onSent: () => void }) {
  const queryClient = useQueryClient();
  const [recipient, setRecipient] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [formError, setFormError] = useState("");

  const send = useMutation({
    mutationFn: async () =>
      await api.queueNewMessage({ recipient: recipient.trim(), subject: subject.trim(), body: body.trim() }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["outbox"] });
      onSent();
    },
    onError: () => setFormError("Nie udało się wysłać wiadomości. Spróbuj ponownie."),
  });

  const inputClass = "mt-1.5 w-full rounded-xl border border-[var(--border)] bg-[var(--surface-soft)] px-3 py-2 text-base";

  return (
    <section aria-label="Nowa wiadomość" className={`${CARD} p-4`}>
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">Nowa wiadomość</h2>
        <button
          type="button"
          onClick={onCancel}
          className={`flex items-center gap-1.5 rounded-full ${CHIP} px-3.5 text-sm font-medium`}
        >
          <X size={15} aria-hidden />
          Anuluj
        </button>
      </div>
      <form
        className="mt-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!recipient.trim()) return setFormError("Podaj odbiorcę.");
          if (!subject.trim()) return setFormError("Podaj temat.");
          if (!body.trim()) return setFormError("Wpisz treść wiadomości.");
          setFormError("");
          send.mutate();
        }}
      >
        <label htmlFor="new-recipient" className="text-sm font-medium">Do</label>
        <input
          id="new-recipient"
          type="text"
          {...FIELDS.queueNewMessage.recipient}
          value={recipient}
          onChange={(e) => setRecipient(e.target.value)}
          placeholder="Imię i nazwisko nauczyciela"
          className={inputClass}
        />
        <label htmlFor="new-subject" className="mt-4 block text-sm font-medium">Temat</label>
        <input
          id="new-subject"
          type="text"
          {...FIELDS.queueNewMessage.subject}
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
          className={inputClass}
        />
        <label htmlFor="new-body" className="mt-4 block text-sm font-medium">Treść</label>
        <textarea
          id="new-body"
          {...FIELDS.queueNewMessage.body}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          rows={5}
          className={inputClass}
        />
        {formError ? (
          <p role="alert" className="mt-3 text-sm font-medium text-[var(--warn)]">{formError}</p>
        ) : null}
        <div className="mt-4 flex justify-end">
          <button
            type="submit"
            disabled={send.isPending}
            className="flex items-center gap-2 rounded-full bg-[var(--accent)] px-5 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-60"
          >
            <Send size={15} aria-hidden />
            {send.isPending ? "Wysyłanie…" : "Wyślij"}
          </button>
        </div>
      </form>
    </section>
  );
}

function MessageDetail({
  message,
  trashed,
  backLabel,
  bodyRequests,
  deletions,
  onBack,
}: {
  message: Message;
  trashed?: boolean;
  backLabel: string;
  bodyRequests: BodyRequestItem[];
  deletions: DeletionItem[];
  onBack: () => void;
}) {
  const queryClient = useQueryClient();
  const [showReply, setShowReply] = useState(false);
  const [draft, setDraft] = useState("");
  const [formError, setFormError] = useState("");
  const [bodyError, setBodyError] = useState("");
  const [justQueued, setJustQueued] = useState(false);
  const [opened, setOpened] = useState(false);
  const markedRef = useRef(false);

  const hasBody = message.body.trim().length > 0;
  // Opening a message marks it as read — in the panel right away, and in
  // eduVulcan once the body is fetched there.
  const isRead = message.read || opened;
  const pendingRequest = bodyRequests.find((r) => r.status === "oczekuje");
  const failedRequest = bodyRequests.find((r) => r.status === "blad");

  const markRead = useMutation({
    mutationFn: async () =>
      await api.markMessageRead({
        messageSender: message.sender,
        messageSubject: message.subject,
        messageDate: message.date,
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["snapshot"] }),
  });
  const markReadMutate = markRead.mutate;

  const requestBody = useMutation({
    mutationFn: async () =>
      await api.requestMessageBody({
        messageSender: message.sender,
        messageSubject: message.subject,
        messageDate: message.date,
      }),
    onSuccess: () => {
      setBodyError("");
      queryClient.invalidateQueries({ queryKey: ["outbox"] });
    },
    onError: () => setBodyError("Nie udało się pobrać treści. Spróbuj ponownie."),
  });
  // Opening a message only marks it read in the panel — the body is NOT
  // fetched automatically. The user decides: the refresh icon in this
  // view queues a body fetch on demand, and only then.
  // Trashed messages are view-only: no read marking, no body fetch.
  useEffect(() => {
    if (trashed) return;
    setOpened(true);
    if (!message.read && !markedRef.current) {
      markedRef.current = true;
      markReadMutate();
    }
  }, [markReadMutate, message.read, trashed]);

  // While a body fetch the user started is pending, poll every few
  // seconds so the text appears on its own in this view once stored.
  useEffect(() => {
    if (hasBody || trashed || !pendingRequest) return;
    const timer = setInterval(() => {
      queryClient.invalidateQueries({ queryKey: ["snapshot"] });
      queryClient.invalidateQueries({ queryKey: ["outbox"] });
    }, 4000);
    return () => clearInterval(timer);
  }, [hasBody, pendingRequest, queryClient, trashed]);

  const queueReply = useMutation({
    mutationFn: async () =>
      await api.queueReply({
        messageSender: message.sender,
        messageSubject: message.subject,
        messageDate: message.date,
        body: draft.trim(),
      }),
    onSuccess: () => {
      setShowReply(false);
      setDraft("");
      setFormError("");
      setJustQueued(true);
      queryClient.invalidateQueries({ queryKey: ["outbox"] });
    },
    onError: () => setFormError("Nie udało się wysłać odpowiedzi. Spróbuj ponownie."),
  });

  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [justDeleted, setJustDeleted] = useState(false);
  const pendingDeletion = deletions.find((d) => d.status === "oczekuje") ?? null;
  const failedDeletion = deletions.find((d) => d.status === "blad") ?? null;

  const queueDeletion = useMutation({
    mutationFn: async () =>
      await api.queueDeletion({
        messageSender: message.sender,
        messageSubject: message.subject,
        messageDate: message.date,
      }),
    onSuccess: () => {
      setConfirmDelete(false);
      setDeleteError("");
      setJustDeleted(true);
      queryClient.invalidateQueries({ queryKey: ["outbox"] });
      queryClient.invalidateQueries({ queryKey: ["snapshot"] });
    },
    onError: () => setDeleteError("Nie udało się zapisać usunięcia. Spróbuj ponownie."),
  });

  // While a deletion is pending, poll so the message moves to the Kosz
  // on its own once the deletion is confirmed.
  useEffect(() => {
    if (!pendingDeletion) return;
    const timer = setInterval(() => {
      queryClient.invalidateQueries({ queryKey: ["snapshot"] });
      queryClient.invalidateQueries({ queryKey: ["outbox"] });
    }, 5000);
    return () => clearInterval(timer);
  }, [pendingDeletion, queryClient]);

  return (
    <div className="flex flex-col gap-4">
      <div>
        <button
          type="button"
          onClick={onBack}
          className={`flex items-center gap-1 rounded-full ${CHIP} pl-2.5 pr-4 text-sm font-medium`}
        >
          <ChevronLeft size={17} aria-hidden />
          {backLabel}
        </button>
      </div>

      <article aria-label={`Wiadomość: ${message.subject}`} className={`${CARD} overflow-hidden`}>
        <div className="p-4">
          <div className="flex items-center gap-3">
            <span
              aria-hidden
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--surface-soft)] text-sm font-bold text-[var(--dim)]"
            >
              {initials(message.sender)}
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{message.sender}</p>
              <p className="text-xs text-[var(--dim)]">{message.date}</p>
            </div>
            {!trashed && !hasBody ? (
              <button
                type="button"
                onClick={() => requestBody.mutate()}
                disabled={requestBody.isPending || !!pendingRequest}
                aria-label="Pobierz treść wiadomości"
                title="Pobierz treść wiadomości"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--surface-soft)] text-[var(--accent)] disabled:opacity-60"
              >
                <RefreshCw
                  size={18}
                  aria-hidden
                  className={requestBody.isPending || pendingRequest?.startedAt ? "animate-spin" : undefined}
                />
              </button>
            ) : null}
            {!trashed && !isRead ? (
              <span className="shrink-0 rounded-full bg-[var(--accent)] px-2.5 py-1 text-xs font-bold text-[var(--on-accent)]">
                Nowa
              </span>
            ) : null}
          </div>
          <h2 className="mt-3 text-xl font-semibold leading-snug">{message.subject}</h2>
        </div>

        <div className="border-t border-[var(--border)] p-4">
          {hasBody ? (
            <p className="whitespace-pre-wrap text-base leading-relaxed">{message.body}</p>
          ) : trashed ? (
            <p className="text-sm text-[var(--dim)]">Treść nie została pobrana.</p>
          ) : pendingRequest && !pendingRequest.startedAt ? (
            <p role="status" className="flex items-center gap-2.5 text-sm text-[var(--dim)]">
              <Clock size={18} className="shrink-0 text-[var(--amber)]" aria-hidden />
              W kolejce — pobieranie treści ruszy automatycznie.
            </p>
          ) : pendingRequest ? (
            <p role="status" className="flex items-center gap-2.5 text-sm text-[var(--dim)]">
              <Loader2 size={18} className="animate-spin text-[var(--accent)]" aria-hidden />
              Pobieram treść…
            </p>
          ) : failedRequest ? (
            <p className="text-sm text-[var(--warn)]">
              Nie udało się pobrać treści tej wiadomości. Kliknij ikonkę odświeżania u góry, aby spróbować ponownie.
            </p>
          ) : (
            <p className="text-sm text-[var(--dim)]">
              Treść nie została pobrana. Kliknij ikonkę odświeżania u góry, aby pobrać ją z eduVulcan.
            </p>
          )}
          {bodyError ? (
            <p role="alert" className="mt-2 text-sm font-medium text-[var(--warn)]">{bodyError}</p>
          ) : null}
        </div>

        {trashed ? (
          <div className="border-t border-[var(--border)] p-4">
            <p className="flex items-center gap-2 text-sm font-medium">
              <Trash2 size={16} aria-hidden className="text-[var(--dim)]" />
              {deletions[0]?.status === "usunieta"
                ? "Usunięta w eduVulcan"
                : deletions[0]?.status === "blad"
                  ? "Nie udało się usunąć w eduVulcan"
                  : deletions[0]?.startedAt
                    ? "Usuwanie…"
                    : "W kolejce"}
            </p>
          </div>
        ) : (
          <>
            <div className="border-t border-[var(--border)] p-4">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  aria-expanded={showReply}
                  onClick={() => {
                    setShowReply(!showReply);
                    setFormError("");
                    setJustQueued(false);
                  }}
                  className="flex items-center gap-2 rounded-full bg-[var(--accent)] px-4 text-sm font-semibold text-[var(--on-accent)]"
                >
                  <Reply size={15} aria-hidden />
                  Odpowiedz
                </button>
                {pendingDeletion || justDeleted ? (
                  <span className={`inline-flex items-center gap-2 rounded-full ${CHIP} px-3.5 text-sm font-semibold text-[var(--amber)]`}>
                    <Trash2 size={15} aria-hidden />
                    {pendingDeletion && !pendingDeletion.startedAt ? "W kolejce" : "Usuwanie…"}
                  </span>
                ) : confirmDelete ? (
                  <>
                    <button
                      type="button"
                      onClick={() => queueDeletion.mutate()}
                      disabled={queueDeletion.isPending}
                      className="flex items-center gap-2 rounded-full bg-[var(--warn)] px-4 text-sm font-semibold text-[#0b1424] disabled:opacity-60"
                    >
                      <Trash2 size={15} aria-hidden />
                      {queueDeletion.isPending ? "Usuwanie…" : "Tak, usuń"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(false)}
                      className={`rounded-full ${CHIP} px-4 text-sm font-medium`}
                    >
                      Anuluj
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    aria-label={`Usuń wiadomość: ${message.subject}`}
                    onClick={() => {
                      setConfirmDelete(true);
                      setDeleteError("");
                      setJustDeleted(false);
                    }}
                    className="flex items-center gap-2 rounded-full border border-[var(--warn)] px-4 text-sm font-semibold text-[var(--warn)]"
                  >
                    <Trash2 size={15} aria-hidden />
                    Usuń
                  </button>
                )}
              </div>
              {pendingDeletion || justDeleted ? (
                <p className="mt-2 text-sm text-[var(--dim)]">Wiadomość zniknie z listy po usunięciu.</p>
              ) : failedDeletion && !confirmDelete ? (
                <p className="mt-2 text-sm text-[var(--warn)]">
                  Nie udało się usunąć tej wiadomości{failedDeletion.error ? `: ${failedDeletion.error}` : "."}
                </p>
              ) : null}
              {deleteError ? (
                <p role="alert" className="mt-2 text-sm font-medium text-[var(--warn)]">{deleteError}</p>
              ) : null}
              {justQueued ? (
                <p className="mt-3 text-sm font-medium text-[var(--accent)]">
                  Wysyłanie odpowiedzi… Status zmieni się na „Wysłana", gdy wiadomość pojawi się jako wysłana w eduVulcan.
                </p>
              ) : null}
              {showReply ? (
                <form
                  className="mt-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!draft.trim()) {
                      setFormError("Wpisz treść odpowiedzi.");
                      return;
                    }
                    setFormError("");
                    queueReply.mutate();
                  }}
                >
                  <label htmlFor="reply-body-detail" className="text-sm font-medium">
                    Twoja odpowiedź do: {message.sender}
                  </label>
                  <textarea
                    id="reply-body-detail"
                    {...FIELDS.queueReply.body}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    rows={4}
                    placeholder="Napisz odpowiedź…"
                    className="mt-2 w-full rounded-xl border border-[var(--border)] bg-[var(--surface-soft)] px-3 py-2 text-base"
                  />
                  {formError ? (
                    <p role="alert" className="mt-2 text-sm font-medium text-[var(--warn)]">{formError}</p>
                  ) : null}
                  <div className="mt-3 flex items-center justify-end gap-3">
                    <button
                      type="button"
                      onClick={() => setShowReply(false)}
                      className={`rounded-full ${CHIP} px-4 text-sm font-medium`}
                    >
                      Anuluj
                    </button>
                    <button
                      type="submit"
                      disabled={queueReply.isPending}
                      className="flex shrink-0 items-center gap-2 rounded-full bg-[var(--accent)] px-5 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-60"
                    >
                      <Send size={15} aria-hidden />
                      {queueReply.isPending ? "Wysyłanie…" : "Wyślij"}
                    </button>
                  </div>
                </form>
              ) : null}
            </div>
          </>
        )}
      </article>
    </div>
  );
}

// --- Plan lekcji ----------------------------------------------------------

type LessonChange = {
  kind: "normal" | "change" | "cancelled";
  label: string | null;
};

const CHANGE_LABELS: Record<string, string> = {
  zastepstwo: "Zastępstwo",
  zmiana_sali: "Zmiana sali",
  przeniesienie: "Przeniesienie",
  odwolana: "Odwołana",
  zmiana_nauczyciela: "Zmiana nauczyciela",
  zmiana_przedmiotu: "Zmiana przedmiotu",
  inna: "Zmiana",
};

// Change info comes from the snapshot's change fields; the text
// heuristic only covers older snapshots saved without them.
function lessonChange(lesson: PlanDay["lessons"][number]): LessonChange {
  const type = (lesson.changeType ?? "").trim().toLowerCase();
  if (type) {
    if (type.includes("odwołan") || type === "odwolana") return { kind: "cancelled", label: "Odwołana" };
    return { kind: "change", label: CHANGE_LABELS[type] ?? "Zmiana" };
  }
  const text = `${lesson.subject} ${lesson.teacher}`.toLowerCase();
  if (text.includes("odwołan")) return { kind: "cancelled", label: "Odwołana" };
  if (text.includes("zastępstwo")) return { kind: "change", label: "Zastępstwo" };
  if (text.includes("zmiana")) return { kind: "change", label: "Zmiana" };
  return { kind: "normal", label: null };
}

function isChangedLesson(lesson: PlanDay["lessons"][number]): boolean {
  return lessonChange(lesson).kind !== "normal";
}

// --- shared eduVulcan-style chrome (Plan / Frekwencja) ---------------------

const PL_MONTH_ABBR = ["STY", "LUT", "MAR", "KWI", "MAJ", "CZE", "LIP", "SIE", "WRZ", "PAŹ", "LIS", "GRU"];
const WEEKDAY_SHORT = ["pon", "wt", "śr", "czw", "pt", "sob", "nie"];

function timeToMinutes(value: string): number | null {
  const m = /^(\d{1,2}):(\d{2})/.exec(value.trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function dateKeyOf(d: Date): string {
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function planDayDate(day: PlanDay): Date | null {
  return parseDatePrefix(day.date) ?? parseDatePrefix(day.day);
}

// Text sub-tabs like in the original eduVulcan app: active label in the
// accent colour with an underline, the rest in plain text.
function SubTabs<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: { id: T; label: string }[];
  value: T;
  onChange: (id: T) => void;
  label: string;
}) {
  return (
    <div className="flex gap-7 border-b border-[var(--border)]" role="group" aria-label={label}>
      {options.map((opt) => {
        const active = value === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(opt.id)}
            className={
              active
                ? "-mb-px border-b-2 border-[var(--accent)] pb-2 text-base font-bold text-[var(--accent)]"
                : "pb-2 text-base font-semibold text-[var(--text)]"
            }
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

// Week strip Mon–Sun like in the original eduVulcan app: the month
// shortcut (e.g. GRU) on the left, weekday shortcuts over day numbers,
// today in a filled blue circle, optional small dots under a day, and
// an optional violet vertical double arrow (⇅) under the date marking
// a day with a substitution / plan change.
function WeekStrip({
  anchor,
  selectedDay,
  onSelect,
  onPrevWeek,
  onNextWeek,
  dotsForDay,
  substitutionForDay,
}: {
  anchor: Date;
  selectedDay: Date;
  onSelect: (day: Date) => void;
  onPrevWeek: () => void;
  onNextWeek: () => void;
  dotsForDay?: (day: Date) => string[];
  substitutionForDay?: (day: Date) => boolean;
}) {
  const today = new Date();
  const days = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(anchor, i));
  const monthAbbr = PL_MONTH_ABBR[selectedDay.getMonth()] ?? "";
  return (
    <div className="flex items-start gap-1">
      <button
        type="button"
        aria-label="Poprzedni tydzień"
        onClick={onPrevWeek}
        className="mt-2 flex h-9 w-6 shrink-0 items-center justify-center rounded-full text-[var(--dim)]"
      >
        <ChevronLeft size={18} aria-hidden />
      </button>
      <span aria-hidden className="mt-4 w-7 shrink-0 text-center text-xs font-bold tracking-wide text-[var(--accent)]">
        {monthAbbr}
      </span>
      <div className="flex flex-1 items-start justify-between">
        {days.map((day, i) => {
          const isToday = sameDay(day, today);
          const active = sameDay(day, selectedDay);
          const dots = dotsForDay ? dotsForDay(day) : [];
          const hasSubstitution = substitutionForDay ? substitutionForDay(day) : false;
          const baseLabel = new Intl.DateTimeFormat("pl-PL", { weekday: "long", day: "numeric", month: "long" }).format(day);
          const label = hasSubstitution ? `${baseLabel}, zastępstwo lub zmiana w planie` : baseLabel;
          return (
            <button
              key={day.toISOString()}
              type="button"
              aria-pressed={active}
              aria-label={label}
              onClick={() => onSelect(day)}
              className="flex w-9 flex-col items-center gap-1 py-1"
            >
              <span className={`text-sm ${active || isToday ? "font-bold text-[var(--accent)]" : "text-[var(--dim)]"}`}>
                {WEEKDAY_SHORT[i]}
              </span>
              <span
                className={
                  isToday
                    ? "flex h-9 w-9 items-center justify-center rounded-full bg-[var(--accent)] text-base font-bold text-[var(--on-accent)]"
                    : `flex h-9 w-9 items-center justify-center rounded-full text-base tabular-nums ${active ? "font-bold text-[var(--accent)] ring-1 ring-[var(--accent)]" : ""}`
                }
              >
                {day.getDate()}
              </span>
              <span aria-hidden className="flex h-1.5 items-center justify-center gap-1">
                {dots.map((color, di) => (
                  <span
                    key={di}
                    className="h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: color }}
                  />
                ))}
              </span>
              <span
                aria-hidden
                className="flex h-4 items-center justify-center text-sm font-bold leading-none"
                style={{ color: "var(--violet)" }}
              >
                {hasSubstitution ? "⇅" : ""}
              </span>
            </button>
          );
        })}
      </div>
      <button
        type="button"
        aria-label="Następny tydzień"
        onClick={onNextWeek}
        className="mt-2 flex h-9 w-6 shrink-0 items-center justify-center rounded-full text-[var(--dim)]"
      >
        <ChevronRight size={18} aria-hidden />
      </button>
    </div>
  );
}

// The subject average shown on the plan and in the Oceny tab: ONLY
// the average eduVulcan itself reports for the subject, which the
// monitoring stores in the grade rows ("śr. 45,50" in the
// description). The panel never computes an average itself — a
// subject without an eduVulcan-reported average shows none.
function subjectAverages(grades: Grade[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const g of grades) {
    if (out.has(g.subject)) continue;
    const m = /śr\.\s*([0-9]+(?:[.,][0-9]+)?)/.exec(g.description);
    if (m?.[1]) {
      out.set(g.subject, m[1].replace(".", ","));
    }
  }
  return out;
}

// Small badge shown on the plan for a task/test pinned to a lesson:
// lowercase label ("zadanie" / "sprawdzian" / "kartkówka") in the same
// colours the Zadania tab uses for the kind. Details stay in the
// Zadania tab — the plan only flags that something is due.
function taskBadgeMeta(kind: string): { label: string; color: string } {
  const k = kind.toLowerCase();
  if (k.includes("sprawdzian")) return { label: "sprawdzian", color: "var(--warn)" };
  if (k.includes("kartk")) return { label: "kartkówka", color: "var(--amber)" };
  return { label: "zadanie", color: "var(--teal)" };
}

function PlanSection({ plan, grades, tasks }: { plan: PlanDay[]; grades: Grade[]; tasks: TaskItem[] }) {
  const [view, setView] = useState<"plan" | "zastepstwa">("plan");
  const [weekOffset, setWeekOffset] = useState(0);
  const [selectedDay, setSelectedDay] = useState<Date | null>(null);
  const [fallbackIndex, setFallbackIndex] = useState(0);

  const averages = useMemo(() => subjectAverages(grades), [grades]);
  // Tasks pinned to a calendar day, so each lesson row can show the
  // badges of the tasks/tests due that day for its subject.
  const tasksByDate = useMemo(() => {
    const map = new Map<string, TaskItem[]>();
    for (const t of tasks) {
      const d = parseDatePrefix(t.date);
      if (!d) continue;
      const key = dateKeyOf(d);
      const list = map.get(key) ?? [];
      list.push(t);
      map.set(key, list);
    }
    return map;
  }, [tasks]);
  const datedPlan = useMemo(() => plan.map((day) => ({ day, date: planDayDate(day) })), [plan]);
  const hasDates = datedPlan.some((x) => x.date !== null);

  if (plan.length === 0) {
    return <SectionEmpty text="Brak planu lekcji w ostatnio pobranych danych." />;
  }

  const tabs = (
    <SubTabs
      label="Plan lekcji — widok"
      value={view}
      onChange={setView}
      options={[
        { id: "plan" as const, label: "Plan" },
        { id: "zastepstwa" as const, label: "Zastępstwa" },
      ]}
    />
  );

  // Fallback for snapshots whose day labels carry no parseable date:
  // keep the simple day chips, still with averages and change badges.
  if (!hasDates) {
    const day = plan[Math.min(fallbackIndex, plan.length - 1)] ?? plan[0];
    if (!day) return <SectionEmpty text="Brak planu lekcji w ostatnio pobranych danych." />;
    return (
      <section aria-label="Plan lekcji" className="flex flex-col gap-4">
        <h2 className="text-xl font-bold text-[var(--accent)]">Plan lekcji</h2>
        {tabs}
        {view === "zastepstwa" ? (
          <PlanChangesList plan={plan} averages={averages} />
        ) : (
          <>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Dni tygodnia">
              {plan.map((d, i) => (
                <button
                  key={`${d.day}-${i}`}
                  type="button"
                  aria-pressed={i === fallbackIndex}
                  onClick={() => setFallbackIndex(i)}
                  className={
                    i === fallbackIndex
                      ? "rounded-full bg-[var(--accent)] px-4 text-sm font-semibold text-[var(--on-accent)]"
                      : `rounded-full ${CHIP} px-4 text-sm font-medium`
                  }
                >
                  {d.day.split(/\s+/)[0] ?? d.day}
                </button>
              ))}
            </div>
            <PlanLessonList lessons={day.lessons} averages={averages} activeDay={null} />
          </>
        )}
      </section>
    );
  }

  const today = new Date();
  const firstDated = datedPlan.find((x) => x.date !== null)?.date ?? today;
  const baseDate = datedPlan.some((x) => x.date !== null && sameDay(x.date, today)) ? today : firstDated;
  const anchor = mondayOfWeek(addDays(baseDate, weekOffset * 7));
  const weekDays = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(anchor, i));
  const activeDay =
    selectedDay && weekDays.some((d) => sameDay(d, selectedDay))
      ? selectedDay
      : (weekDays.find((d) => sameDay(d, today)) ??
        weekDays.find((d) => datedPlan.some((x) => x.date !== null && sameDay(x.date, d))) ??
        anchor);
  const activePlanDay = datedPlan.find((x) => x.date !== null && sameDay(x.date, activeDay))?.day ?? null;

  const weekPlanDays = datedPlan.filter(
    (x) => x.date !== null && x.date >= anchor && x.date < addDays(anchor, 7),
  );
  const weekChangesCount = weekPlanDays.reduce((n, x) => n + x.day.lessons.filter(isChangedLesson).length, 0);

  // Dots under a day in the plan calendar: one dot per task kind due
  // that day, in the same colours as the task badges on the lessons
  // (sprawdzian red, kartkówka amber, zadanie teal). Plan changes are
  // no longer a dot — they get the violet ⇅ marker under the date.
  const dotsForDay = (day: Date): string[] => {
    const dots: string[] = [];
    const dayTasks = tasksByDate.get(dateKeyOf(day)) ?? [];
    const seenKinds = new Set<string>();
    for (const t of dayTasks) {
      const meta = taskBadgeMeta(t.kind);
      if (seenKinds.has(meta.label)) continue;
      seenKinds.add(meta.label);
      dots.push(meta.color);
    }
    return dots;
  };

  // A day has a substitution / plan change when any of its lessons
  // carries change info (zastępstwo, zmiana sali, odwołana, …).
  const substitutionForDay = (day: Date): boolean => {
    const pd = datedPlan.find((x) => x.date !== null && sameDay(x.date, day))?.day;
    return pd ? pd.lessons.some(isChangedLesson) : false;
  };

  const activeDayTasks = tasksByDate.get(dateKeyOf(activeDay)) ?? [];

  return (
    <section aria-label="Plan lekcji" className="flex flex-col gap-4">
      <h2 className="text-xl font-bold text-[var(--accent)]">Plan lekcji</h2>
      {tabs}
      <WeekStrip
        anchor={anchor}
        selectedDay={activeDay}
        onSelect={(d) => setSelectedDay(d)}
        onPrevWeek={() => {
          setWeekOffset(weekOffset - 1);
          setSelectedDay(null);
        }}
        onNextWeek={() => {
          setWeekOffset(weekOffset + 1);
          setSelectedDay(null);
        }}
        dotsForDay={dotsForDay}
        substitutionForDay={substitutionForDay}
      />
      {view === "zastepstwa" ? (
        weekChangesCount === 0 ? (
          <SectionEmpty text="Brak zastępstw i zmian w planie w tym tygodniu." />
        ) : (
          <div className="flex flex-col gap-3">
            <p className="text-sm font-semibold">
              Zmiany w tym tygodniu: <span className="text-[var(--amber)]">{weekChangesCount}</span>
            </p>
            {weekPlanDays.map(({ day, date }) =>
              day.lessons.filter(isChangedLesson).length > 0 && date ? (
                <div key={dateKeyOf(date)} className="flex flex-col gap-1">
                  <h3 className="text-sm font-semibold capitalize text-[var(--dim)]">
                    {new Intl.DateTimeFormat("pl-PL", { weekday: "long", day: "numeric", month: "long" }).format(date)}
                  </h3>
                  <PlanLessonList lessons={day.lessons.filter(isChangedLesson)} averages={averages} activeDay={null} tasks={tasksByDate.get(dateKeyOf(date)) ?? []} />
                </div>
              ) : null,
            )}
          </div>
        )
      ) : activePlanDay ? (
        <>
          <PlanLessonList lessons={activePlanDay.lessons} averages={averages} activeDay={activeDay} tasks={activeDayTasks} />
          <DayTasksList tasks={activeDayTasks} />
        </>
      ) : activeDayTasks.length > 0 ? (
        <>
          <p className="text-sm text-[var(--dim)]">Brak planu lekcji na ten dzień — zaplanowane zadania i sprawdziany:</p>
          <DayTasksList tasks={activeDayTasks} />
        </>
      ) : (
        <SectionEmpty text="Brak lekcji tego dnia w pobranych danych." />
      )}
    </section>
  );
}

function PlanChangesList({ plan, averages }: { plan: PlanDay[]; averages: Map<string, string> }) {
  const changed = plan.flatMap((d) => d.lessons.filter(isChangedLesson).map((l) => ({ day: d.day, lesson: l })));
  if (changed.length === 0) return <SectionEmpty text="Brak zastępstw i zmian w planie." />;
  return (
    <div className="flex flex-col gap-3">
      {plan.map((d) =>
        d.lessons.some(isChangedLesson) ? (
          <div key={d.day} className="flex flex-col gap-1">
            <h3 className="text-sm font-semibold text-[var(--dim)]">{d.day}</h3>
            <PlanLessonList lessons={d.lessons.filter(isChangedLesson)} averages={averages} activeDay={null} />
          </div>
        ) : null,
      )}
    </div>
  );
}

// Tasks/tests due on the selected plan day, listed under the lessons
// (and on their own when the day has no plan yet): a task announced
// weeks ahead must be visible after tapping its dotted day even when
// eduVulcan has not published that day's lessons. Each card shows the
// kind badge in the Zadania colours, the subject and the description.
function DayTasksList({ tasks }: { tasks: TaskItem[] }) {
  if (tasks.length === 0) return null;
  return (
    <div className="flex flex-col gap-2.5">
      <h3 className="text-sm font-semibold">Zadania i sprawdziany tego dnia</h3>
      <div className="flex flex-col gap-2.5">
        {tasks.map((t, i) => {
          const badge = taskBadgeMeta(t.kind);
          return (
            <article key={`${t.date}-${t.subject}-${t.kind}-${i}`} className={`${CARD} px-4 py-3`}>
              <span
                className="inline-block rounded px-1.5 py-0.5 text-[11px] font-bold uppercase leading-none text-[#0b1424]"
                style={{ backgroundColor: badge.color }}
              >
                {badge.label}
              </span>
              <p className="mt-1.5 text-sm font-semibold">{t.subject}</p>
              {t.description ? (
                <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">{t.description}</p>
              ) : null}
            </article>
          );
        })}
      </div>
    </div>
  );
}

// Colour of the average badge on the plan: point averages (0–100)
// are green from 75, amber from 50, red below; the small-value
// branch covers averages eduVulcan reported on the 1–6 scale in
// older stored data.
function averageTone(avg: string): string {
  const n = Number.parseFloat(avg.replace(",", "."));
  if (Number.isNaN(n)) return "var(--accent)";
  if (n > 6) {
    if (n >= 75) return "var(--mint)";
    if (n >= 50) return "var(--amber)";
    return "var(--warn)";
  }
  if (n >= 4.5) return "var(--mint)";
  if (n >= 3.5) return "var(--accent)";
  if (n >= 2.5) return "var(--amber)";
  return "var(--warn)";
}

// Lesson rows like in the original eduVulcan app: blue "1." number,
// subject, "HH:mm-HH:mm, sala X" under it, the subject's grade average
// as a coloured badge (value only, no "śr." label) in a fixed-width
// slot at the right edge so the badges of all lessons line up in one
// vertical column, and the lesson happening right now highlighted
// blue full-width.
function PlanLessonList({
  lessons,
  averages,
  activeDay,
  tasks,
}: {
  lessons: PlanDay["lessons"];
  averages: Map<string, string>;
  activeDay: Date | null;
  tasks?: TaskItem[];
}) {
  if (lessons.length === 0) {
    return <p className="py-4 text-sm text-[var(--dim)]">Brak lekcji tego dnia.</p>;
  }
  const now = new Date();
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const isToday = activeDay !== null && sameDay(activeDay, now);
  return (
    <ul className="-mx-4 divide-y divide-[var(--border)]">
      {lessons.map((lesson, i) => {
        const change = lessonChange(lesson);
        const startMin = timeToMinutes(lesson.start);
        const endMin = timeToMinutes(lesson.end);
        const isCurrent =
          isToday && startMin !== null && endMin !== null && nowMin >= startMin && nowMin < endMin;
        const avg = averages.get(lesson.subject);
        const lessonTasks = (tasks ?? []).filter(
          (t) => t.subject.trim().toLowerCase() === lesson.subject.trim().toLowerCase(),
        );
        const showOldSubject = !!lesson.originalSubject && lesson.originalSubject !== lesson.subject;
        const showOldTeacher = !!lesson.originalTeacher && lesson.originalTeacher !== lesson.teacher;
        const showOldRoom = !!lesson.originalRoom && lesson.originalRoom !== lesson.room;
        const showOldTime = !!lesson.originalStart && lesson.originalStart !== lesson.start;
        const numberColor = isCurrent
          ? "var(--on-accent)"
          : change.kind === "cancelled"
            ? "var(--warn)"
            : change.kind === "change"
              ? "var(--amber)"
              : "var(--accent)";
        return (
          <li
            key={`${lesson.start}-${lesson.subject}-${i}`}
            className={`flex items-start gap-3 px-4 py-3 ${isCurrent ? "bg-[var(--accent)] text-[var(--on-accent)]" : ""}`}
          >
            <span aria-hidden className="w-7 shrink-0 text-base font-bold" style={{ color: numberColor }}>
              {i + 1}.
            </span>
            <div className="min-w-0 flex-1">
              <p className={`text-sm font-semibold leading-snug ${change.kind === "cancelled" && !showOldSubject ? "line-through opacity-70" : ""}`}>
                {showOldSubject ? (
                  <>
                    <s className="opacity-60">{lesson.originalSubject}</s>
                    <span aria-hidden style={{ color: isCurrent ? "var(--on-accent)" : "var(--amber)" }}>
                      {" → "}
                    </span>
                    {lesson.subject}
                  </>
                ) : (
                  lesson.subject
                )}
              </p>
              {lessonTasks.length > 0 ? (
                <p className="mt-1 flex flex-wrap gap-1.5">
                  {lessonTasks.map((t, ti) => {
                    const badge = taskBadgeMeta(t.kind);
                    return (
                      <span
                        key={`${t.kind}-${ti}`}
                        className="rounded px-1.5 py-0.5 text-[11px] font-bold leading-none text-[#0b1424]"
                        style={{ backgroundColor: badge.color }}
                      >
                        {badge.label}
                      </span>
                    );
                  })}
                </p>
              ) : null}
              <p className={`text-xs tabular-nums ${isCurrent ? "" : "text-[var(--dim)]"}`} style={isCurrent ? { opacity: 0.85 } : undefined}>
                {showOldTime ? (
                  <>
                    <s>
                      {lesson.originalStart}-{lesson.originalEnd || lesson.end}
                    </s>
                    <span aria-hidden> → </span>
                    {lesson.start}-{lesson.end}
                  </>
                ) : (
                  `${lesson.start}-${lesson.end}`
                )}
                {lesson.room || showOldRoom ? (
                  <>
                    {", sala "}
                    {showOldRoom ? (
                      <>
                        <s>{lesson.originalRoom}</s>
                        <span aria-hidden> → </span>
                        {lesson.room}
                      </>
                    ) : (
                      lesson.room
                    )}
                  </>
                ) : null}
                {lesson.teacher || showOldTeacher ? (
                  <>
                    {" · "}
                    {showOldTeacher ? (
                      <>
                        <s>{lesson.originalTeacher}</s>
                        <span aria-hidden> → </span>
                        {lesson.teacher}
                      </>
                    ) : (
                      lesson.teacher
                    )}
                  </>
                ) : null}
              </p>
              {lesson.changeReason ? (
                <p className="mt-0.5 text-sm" style={{ color: isCurrent ? "var(--on-accent)" : "var(--amber)" }}>
                  {lesson.changeReason}
                </p>
              ) : null}
            </div>
            {change.label ? (
              <span
                className={`mt-1 shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold ${isCurrent ? "" : CHIP}`}
                style={{
                  color: isCurrent ? "var(--on-accent)" : numberColor,
                  backgroundColor: isCurrent ? "rgba(11,20,36,0.18)" : undefined,
                }}
              >
                {change.label}
              </span>
            ) : null}
            <span className="mt-0.5 flex w-14 shrink-0 justify-center">
              {avg !== undefined ? (
                <span
                  role="img"
                  aria-label={`Średnia ${avg}`}
                  className="block w-full whitespace-nowrap rounded px-1 py-0.5 text-center text-[11px] font-bold leading-none tabular-nums text-[#0b1424]"
                  style={{ backgroundColor: averageTone(avg) }}
                >
                  <span aria-hidden>{avg}</span>
                </span>
              ) : null}
            </span>
          </li>
        );
      })}
    </ul>
  );
}


// --- Frekwencja -----------------------------------------------------------

type AttStatus = "obecnosc" | "spoznienie" | "nieobecnosc" | "usprawiedliwiona" | "zwolnienie" | "inne" | "brak";

const ATT_META: Record<AttStatus, { label: string; color: string; letter: string }> = {
  obecnosc: { label: "Obecność", color: "var(--mint)", letter: "O" },
  spoznienie: { label: "Spóźnienie", color: "var(--amber)", letter: "S" },
  nieobecnosc: { label: "Nieobecność", color: "var(--warn)", letter: "N" },
  usprawiedliwiona: { label: "Usprawiedliwiona", color: "var(--blue-soft)", letter: "U" },
  zwolnienie: { label: "Zwolnienie", color: "var(--violet)", letter: "Z" },
  inne: { label: "Inne", color: "var(--dim)", letter: "·" },
  brak: { label: "Niewpisana", color: "var(--dim)", letter: "–" },
};

function attStatusOf(type: string): AttStatus {
  const t = type.toLowerCase();
  if (t.includes("niewpis")) return "brak";
  if (t.includes("nieobec")) return "nieobecnosc";
  if (t.includes("uspraw")) return "usprawiedliwiona";
  if (t.includes("zwoln")) return "zwolnienie";
  if (t.includes("spóź") || t.includes("spoz")) return "spoznienie";
  if (t.includes("obec")) return "obecnosc";
  return "inne";
}

// Status icon like in the original eduVulcan app: green smiley for
// presence, red X for absence, grey for a lesson not entered yet /
// still to come, and the remaining statuses in their colours.
function AttStatusIcon({ status, size = 32 }: { status: AttStatus; size?: number }) {
  const dim = Math.max(12, Math.round(size * 0.53));
  const style =
    status === "obecnosc"
      ? { backgroundColor: "var(--green)", color: "#ffffff" }
      : status === "nieobecnosc"
        ? { backgroundColor: "#d93a3a", color: "#ffffff" }
        : status === "spoznienie"
          ? { backgroundColor: "var(--amber)", color: "#0b1424" }
          : status === "usprawiedliwiona"
            ? { backgroundColor: "var(--blue-soft)", color: "#0b1424" }
            : status === "zwolnienie"
              ? { backgroundColor: "var(--violet)", color: "#0b1424" }
              : status === "brak"
                ? { backgroundColor: "var(--surface-soft)", color: "var(--dim)" }
                : { backgroundColor: "var(--surface-soft)", color: "var(--dim)" };
  return (
    <span
      aria-hidden
      className="flex shrink-0 items-center justify-center rounded-full"
      style={{ ...style, width: size, height: size }}
    >
      {status === "obecnosc" ? (
        <Smile size={dim} />
      ) : status === "nieobecnosc" ? (
        <X size={dim} />
      ) : status === "spoznienie" ? (
        <Clock size={dim} />
      ) : status === "usprawiedliwiona" ? (
        <Check size={dim} />
      ) : status === "brak" ? (
        <Minus size={dim} />
      ) : (
        <span className="text-sm font-bold">{ATT_META[status].letter}</span>
      )}
    </span>
  );
}

type ParsedEntry = { entry: AttendanceEntry; date: Date; status: AttStatus };

// Does this attendance entry belong to this lesson? Matched by subject
// name in the detail, by the lesson number written in the detail, or
// by the lesson start time appearing in the detail.
function entryMatchesLesson(x: ParsedEntry, lesson: PlanDay["lessons"][number], idx: number): boolean {
  const detail = x.entry.detail.toLowerCase();
  if (!detail) return false;
  if (lesson.subject && detail.includes(lesson.subject.toLowerCase())) return true;
  const numMatch =
    /(?:lekcja|godzina|godz|nr)\s*[:.]?\s*(\d{1,2})/.exec(detail) ?? /^(\d{1,2})[.)]/.exec(detail.trim());
  if (numMatch && Number(numMatch[1]) === idx + 1) return true;
  if (lesson.start && detail.includes(lesson.start)) return true;
  return false;
}

function isFutureLesson(day: Date, lesson: PlanDay["lessons"][number]): boolean {
  const today = new Date();
  if (startOfDay(day) > startOfDay(today)) return true;
  if (sameDay(day, today)) {
    const startMin = timeToMinutes(lesson.start);
    const nowMin = today.getHours() * 60 + today.getMinutes();
    if (startMin !== null && startMin > nowMin) return true;
  }
  return false;
}

type DayLessonRow = {
  idx: number;
  lesson: PlanDay["lessons"][number];
  status: AttStatus;
  matched: ParsedEntry | null;
};

// The whole school day: every lesson from the plan for that day, with
// its attendance status where one was entered, and grey "brak"
// (niewpisana / jeszcze nieodbyta) where nothing was entered yet.
function buildDayRows(day: Date, planDay: PlanDay | null, dayEntries: ParsedEntry[]): DayLessonRow[] {
  if (!planDay || planDay.lessons.length === 0) return [];
  const unused = [...dayEntries];
  const rows: DayLessonRow[] = planDay.lessons.map((lesson, idx) => {
    const foundIdx = unused.findIndex((x) => entryMatchesLesson(x, lesson, idx));
    const found = foundIdx >= 0 ? (unused.splice(foundIdx, 1)[0] ?? null) : null;
    return { idx, lesson, status: found ? found.status : "brak", matched: found };
  });
  const anyMatched = rows.some((r) => r.matched !== null);
  if (!anyMatched && unused.length === 1) {
    // One entry for the whole day (e.g. a full-day absence with no
    // per-lesson detail): it covers every lesson that already took place.
    const only = unused[0];
    if (only) {
      return rows.map((r) =>
        isFutureLesson(day, r.lesson) ? r : { ...r, status: only.status, matched: only },
      );
    }
  }
  if (!anyMatched && unused.length > 1 && unused.length <= rows.length) {
    // No per-lesson detail at all: assign the day's entries to the
    // day's lessons in order rather than dropping them.
    return rows.map((r, i) => {
      const x = unused[i];
      return x ? { ...r, status: x.status, matched: x } : r;
    });
  }
  return rows;
}

function AttendanceSection({
  stats,
  entries,
  excuses,
  plan,
}: {
  stats: Snapshot["attendance"]["stats"];
  entries: AttendanceEntry[];
  excuses: ExcuseItem[];
  plan: PlanDay[];
}) {
  const parsed = useMemo(
    () =>
      entries
        .map((e) => ({ entry: e, date: parseDatePrefix(e.date), status: attStatusOf(e.type) }))
        .filter((x): x is ParsedEntry => x.date !== null),
    [entries],
  );
  const [view, setView] = useState<"tydzien" | "statystyki" | "przedmioty">("tydzien");
  const [weekOffset, setWeekOffset] = useState(0);
  const [selectedDay, setSelectedDay] = useState<Date | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [selectedAbsences, setSelectedAbsences] = useState<Set<string>>(new Set());

  const planByDate = useMemo(() => {
    const map = new Map<string, PlanDay>();
    for (const d of plan) {
      const date = planDayDate(d);
      if (date) map.set(dateKeyOf(date), d);
    }
    return map;
  }, [plan]);

  const today = new Date();
  const latestEntryDate = parsed.length > 0 ? parsed.reduce((a, b) => (a.date > b.date ? a : b)).date : null;
  const firstPlanDate = useMemo(() => {
    for (const d of plan) {
      const date = planDayDate(d);
      if (date) return date;
    }
    return null;
  }, [plan]);
  const baseDate = latestEntryDate ?? firstPlanDate ?? today;
  const anchor = mondayOfWeek(addDays(baseDate, weekOffset * 7));
  const weekDays = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(anchor, i));
  const activeDay =
    selectedDay && weekDays.some((d) => sameDay(d, selectedDay))
      ? selectedDay
      : (weekDays.find((d) => sameDay(d, today)) ??
        weekDays.find((d) => parsed.some((x) => sameDay(x.date, d))) ??
        weekDays.find((d) => planByDate.has(dateKeyOf(d))) ??
        anchor);

  const dayEntries = parsed.filter((x) => sameDay(x.date, activeDay));
  const activePlanDay = planByDate.get(dateKeyOf(activeDay)) ?? null;
  const dayRows = buildDayRows(activeDay, activePlanDay, dayEntries);

  const weekEntries = parsed.filter((x) => x.date >= anchor && x.date < addDays(anchor, 7));
  const weekCounted = weekEntries.filter((x) => x.status !== "brak");
  const presentCount = weekCounted.filter((x) => x.status === "obecnosc" || x.status === "spoznienie").length;
  const weekPercent = weekCounted.length > 0 ? (presentCount / weekCounted.length) * 100 : null;

  const dayLabel = new Intl.DateTimeFormat("pl-PL", { weekday: "long", day: "numeric", month: "long" }).format(activeDay);

  const dotsForDay = (day: Date): string[] =>
    parsed.some((x) => sameDay(x.date, day) && x.status === "nieobecnosc") ? ["#ff5252"] : [];

  const toggleAbsence = (key: string) => {
    setSelectedAbsences((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const scrollToExcuseForm = () => {
    document.getElementById("usprawiedliwienie-form")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  // Per-subject summary, computed by matching entries to plan lessons.
  const subjectStats = useMemo(() => {
    const bySubject = new Map<string, { present: number; absent: number; total: number }>();
    for (const d of plan) {
      const date = planDayDate(d);
      if (!date) continue;
      const rows = buildDayRows(date, d, parsed.filter((x) => sameDay(x.date, date)));
      for (const r of rows) {
        if (r.status === "brak") continue;
        const cur = bySubject.get(r.lesson.subject) ?? { present: 0, absent: 0, total: 0 };
        cur.total += 1;
        if (r.status === "obecnosc" || r.status === "spoznienie") cur.present += 1;
        if (r.status === "nieobecnosc") cur.absent += 1;
        bySubject.set(r.lesson.subject, cur);
      }
    }
    return [...bySubject.entries()].sort((a, b) => a[0].localeCompare(b[0], "pl"));
  }, [plan, parsed]);

  const legendStatuses: AttStatus[] = ["obecnosc", "nieobecnosc", "spoznienie", "usprawiedliwiona", "zwolnienie", "brak"];

  return (
    <div className="flex flex-col gap-4">
      <h2 className="text-xl font-bold text-[var(--accent)]">Frekwencja</h2>
      <SubTabs
        label="Frekwencja — widok"
        value={view}
        onChange={setView}
        options={[
          { id: "tydzien" as const, label: "Tydzień" },
          { id: "statystyki" as const, label: "Statystyki" },
          { id: "przedmioty" as const, label: "Przedmioty" },
        ]}
      />

      {entries.length > 0 && parsed.length === 0 ? (
        <div className={`${CARD} overflow-hidden`}>
          <ul className="divide-y divide-[var(--border)]">
            {entries.map((e, i) => (
              <li key={`${e.date}-${e.type}-${i}`} className="flex items-center gap-3 px-4 py-2.5">
                <AttStatusIcon status={attStatusOf(e.type)} />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold">{e.type}</p>
                  {e.detail ? <p className="text-xs text-[var(--dim)]">{e.detail}</p> : null}
                  <p className="text-xs text-[var(--dim)]">{e.date}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : view === "statystyki" ? (
        stats.length > 0 || weekPercent !== null ? (
          <div className="flex flex-col gap-3">
            {weekPercent !== null ? (
              <p className={`${CARD} px-4 py-3 text-sm`}>
                Obecność w tygodniu:{" "}
                <span className="font-semibold text-[var(--accent)]">{weekPercent.toFixed(1).replace(".", ",")}%</span>
              </p>
            ) : null}
            {stats.length > 0 ? <StatsGrid stats={stats} /> : <SectionEmpty text="Brak statystyk semestru w pobranych danych." />}
          </div>
        ) : (
          <SectionEmpty text="Brak statystyk frekwencji w ostatnio pobranych danych." />
        )
      ) : view === "przedmioty" ? (
        subjectStats.length === 0 ? (
          <SectionEmpty text="Brak wpisów frekwencji przypisanych do przedmiotów w pobranych danych." />
        ) : (
          <div className={`${CARD} overflow-hidden`}>
            <ul className="divide-y divide-[var(--border)]">
              {subjectStats.map(([subject, s]) => (
                <li key={subject} className="px-4 py-3">
                  <div className="flex items-baseline justify-between gap-3">
                    <p className="text-sm font-semibold">{subject}</p>
                    {s.total > 0 ? (
                      <span className="shrink-0 text-sm font-semibold text-[var(--accent)]">
                        {((s.present / s.total) * 100).toFixed(1).replace(".", ",")}%
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-0.5 text-xs text-[var(--dim)]">
                    Obecności: {s.present} · Nieobecności: {s.absent} · Wpisy: {s.total}
                  </p>
                </li>
              ))}
            </ul>
          </div>
        )
      ) : (
        <>
          <WeekStrip
            anchor={anchor}
            selectedDay={activeDay}
            onSelect={(d) => setSelectedDay(d)}
            onPrevWeek={() => {
              setWeekOffset(weekOffset - 1);
              setSelectedDay(null);
            }}
            onNextWeek={() => {
              setWeekOffset(weekOffset + 1);
              setSelectedDay(null);
            }}
            dotsForDay={dotsForDay}
          />

          <div>
            <button
              type="button"
              aria-expanded={pickerOpen}
              onClick={() => setPickerOpen(!pickerOpen)}
              className="flex w-full items-center justify-between py-1 text-left text-base font-medium"
            >
              Usprawiedliw wybrane pozycje
              <ChevronDown
                size={20}
                aria-hidden
                className={`text-[var(--dim)] transition-transform ${pickerOpen ? "rotate-180" : ""}`}
              />
            </button>
            {pickerOpen ? (
              <p className="pt-1 text-sm leading-relaxed text-[var(--dim)]">
                {selectedAbsences.size > 0
                  ? `Wybrano ${selectedAbsences.size} ${selectedAbsences.size === 1 ? "pozycję" : "pozycje"} do usprawiedliwienia. Użyj przycisku „Usprawiedliw” na dole, aby przejść do formularza.`
                  : "Zaznacz pole przy nieobecnościach na liście dnia poniżej, a potem użyj przycisku „Usprawiedliw” na dole, aby przejść do formularza."}
              </p>
            ) : null}
          </div>

          <div>
            <h3 className="pb-1 text-sm font-semibold capitalize">{dayLabel}</h3>
            {dayRows.length > 0 ? (
              <ul className="-mx-4 divide-y divide-[var(--border)]">
                {dayRows.map((r) => {
                  const grey = r.status === "brak";
                  const absenceKey = `${dateKeyOf(activeDay)}-${r.idx}`;
                  return (
                    <li key={`${r.idx}-${r.lesson.subject}`} className="flex items-center gap-3 px-4 py-2.5">
                      <AttStatusIcon status={r.status} />
                      <div className="min-w-0 flex-1">
                        <p className={`text-sm font-semibold leading-snug ${grey ? "text-[var(--dim)]" : ""}`}>
                          {r.lesson.subject}
                        </p>
                        <p className="text-xs tabular-nums text-[var(--dim)]">
                          {r.idx + 1}. {r.lesson.start}-{r.lesson.end}
                          {grey ? (isFutureLesson(activeDay, r.lesson) ? " · jeszcze nieodbyta" : " · niewpisana") : ""}
                          {!grey && r.matched && r.status !== "obecnosc" ? ` · ${ATT_META[r.status].label}` : ""}
                        </p>
                      </div>
                      {r.status === "nieobecnosc" ? (
                        <input
                          type="checkbox"
                          aria-label={`Zaznacz do usprawiedliwienia: ${r.lesson.subject}, lekcja ${r.idx + 1}`}
                          checked={selectedAbsences.has(absenceKey)}
                          onChange={() => toggleAbsence(absenceKey)}
                          className="h-5 w-5 shrink-0 accent-[#63b8ff]"
                        />
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            ) : dayEntries.length > 0 ? (
              <ul className="-mx-4 divide-y divide-[var(--border)]">
                {dayEntries.map((x, i) => (
                  <li key={`${x.entry.date}-${x.entry.type}-${i}`} className="flex items-center gap-3 px-4 py-2.5">
                    <AttStatusIcon status={x.status} />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold leading-snug">{ATT_META[x.status].label}</p>
                      {x.entry.detail ? <p className="text-xs text-[var(--dim)]">{x.entry.detail}</p> : null}
                    </div>
                    {x.status === "nieobecnosc" ? (
                      <input
                        type="checkbox"
                        aria-label={`Zaznacz do usprawiedliwienia: ${x.entry.detail || x.entry.type}`}
                        checked={selectedAbsences.has(`${dateKeyOf(activeDay)}-e${i}`)}
                        onChange={() => toggleAbsence(`${dateKeyOf(activeDay)}-e${i}`)}
                        className="h-5 w-5 shrink-0 accent-[#63b8ff]"
                      />
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="py-4 text-sm text-[var(--dim)]">Brak lekcji i wpisów frekwencji tego dnia.</p>
            )}
            {weekPercent !== null ? (
              <p className="pt-3 text-sm text-[var(--dim)]">
                Obecność w tygodniu:{" "}
                <span className="font-semibold text-[var(--accent)]">{weekPercent.toFixed(1).replace(".", ",")}%</span>
              </p>
            ) : null}
          </div>

          <div>
            <h3 className="pb-2 text-sm font-bold uppercase tracking-widest text-[var(--dim)]">Legenda</h3>
            <ul className="flex flex-col gap-2.5">
              {legendStatuses.map((s) => (
                <li key={s} className="flex items-center gap-3">
                  <AttStatusIcon status={s} size={24} />
                  <span className="text-sm">
                    {s === "brak" ? "Niewpisana / jeszcze nieodbyta" : ATT_META[s].label}
                  </span>
                </li>
              ))}
            </ul>
          </div>

          <button
            type="button"
            onClick={scrollToExcuseForm}
            className="mx-auto block rounded-full bg-[var(--accent)] px-8 py-1 text-sm font-bold text-[var(--on-accent)]"
          >
            Usprawiedliw
          </button>
        </>
      )}
      <ExcuseSection excuses={excuses} />
    </div>
  );
}


function percentColor(value: string): string | undefined {
  const n = Number.parseFloat(value.replace("%", "").replace(",", "."));
  if (Number.isNaN(n) || !value.includes("%")) return undefined;
  if (n >= 90) return "var(--mint)";
  if (n >= 75) return "var(--amber)";
  return "var(--warn)";
}

// A semester stat can arrive packed as one string: value
// "331 / 11 / 92 / 1 / 2" with label "Semestr 1: obecności /
// nieobecności / usprawiedliwione / spóźnienia / zwolnienia". Rendered
// raw it is unreadable (and the numbers get misread), so split it into
// one row per number, each with its own description. Returns null when
// the stat is a plain single value.
function parseCompoundStat(s: { label: string; value: string }): { title: string; rows: { name: string; value: string }[] } | null {
  const values = s.value.split("/").map((v) => v.trim());
  if (values.length < 2 || values.some((v) => v === "" || !/\d/.test(v))) return null;
  const colon = s.label.indexOf(":");
  const title = colon >= 0 ? s.label.slice(0, colon).trim() : "";
  const namesPart = colon >= 0 ? s.label.slice(colon + 1) : s.label;
  const names = namesPart.split("/").map((n) => n.trim()).filter((n) => n !== "");
  if (names.length !== values.length) return null;
  return {
    title,
    rows: names.map((name, i) => ({ name, value: values[i] ?? "" })),
  };
}

// A stat can also arrive as "name: number" pairs packed into the value
// ("W tym tygodniu" -> "nieusprawiedliwione: 6, zwolnienie: 1"). As one
// line it overflows the card, so split it into rows the same way.
function parsePairsStat(s: { label: string; value: string }): { title: string; rows: { name: string; value: string }[] } | null {
  if (s.value.includes("/")) return null;
  const parts = s.value.split(",").map((p) => p.trim());
  if (parts.length < 2) return null;
  const rows: { name: string; value: string }[] = [];
  for (const p of parts) {
    const colon = p.lastIndexOf(":");
    if (colon <= 0) return null;
    const name = p.slice(0, colon).trim();
    const value = p.slice(colon + 1).trim();
    if (name === "" || value === "" || !/\d/.test(value)) return null;
    rows.push({ name, value });
  }
  return { title: s.label, rows };
}

function StatsGrid({ stats, bare }: { stats: Snapshot["attendance"]["stats"]; bare?: boolean }) {
  const inner = (
    <div className="flex flex-col gap-3">
      {stats.map((s) => {
        const compound = parseCompoundStat(s) ?? parsePairsStat(s);
        if (compound) {
          return (
            <div key={s.label} className={`rounded-xl ${CHIP} px-4 py-3`}>
              {compound.title ? <p className="text-sm font-semibold">{compound.title}</p> : null}
              <ul className={compound.title ? "mt-2 flex flex-col gap-1.5" : "flex flex-col gap-1.5"}>
                {compound.rows.map((r) => {
                  const st = attStatusOf(r.name);
                  return (
                    <li key={r.name} className="flex items-baseline justify-between gap-3">
                      <span className="flex min-w-0 items-baseline gap-2 text-sm text-[var(--dim)]">
                        <span
                          aria-hidden
                          className="inline-block h-2 w-2 shrink-0 translate-y-[-1px] rounded-full"
                          style={{ backgroundColor: ATT_META[st].color }}
                        />
                        <span className="first-letter:uppercase">{r.name}</span>
                      </span>
                      <span className="shrink-0 text-base font-semibold tabular-nums">{r.value}</span>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        }
        return (
          <div key={s.label} className={`rounded-xl ${CHIP} px-4 py-3`}>
            <div className="flex items-baseline justify-between gap-3">
              <p className="text-sm text-[var(--dim)]">{s.label}</p>
              <p className="shrink-0 text-xl font-semibold tabular-nums" style={{ color: percentColor(s.value) }}>
                {s.value}
              </p>
            </div>
          </div>
        );
      })}
    </div>
  );
  return bare ? inner : <div>{inner}</div>;
}

function ExcuseSection({ excuses }: { excuses: ExcuseItem[] }) {
  const queryClient = useQueryClient();
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [lessons, setLessons] = useState("");
  const [reason, setReason] = useState("");
  const [formError, setFormError] = useState("");
  const [justQueued, setJustQueued] = useState(false);

  const queueExcuse = useMutation({
    mutationFn: async () =>
      await api.queueExcuse({
        dateFrom: dateFrom.trim(),
        dateTo: dateTo.trim(),
        lessons: lessons.trim(),
        reason: reason.trim(),
      }),
    onSuccess: () => {
      setDateFrom("");
      setDateTo("");
      setLessons("");
      setReason("");
      setFormError("");
      setJustQueued(true);
      queryClient.invalidateQueries({ queryKey: ["outbox"] });
    },
    onError: () => setFormError("Nie udało się zapisać usprawiedliwienia. Spróbuj ponownie."),
  });

  const inputClass = "mt-1.5 w-full rounded-xl border border-[var(--border)] bg-[var(--surface-soft)] px-3 py-2 text-base";

  return (
    <>
      <section id="usprawiedliwienie-form" aria-label="Nowe usprawiedliwienie" className={`${CARD} overflow-hidden`}>
        <h3 className="flex items-center gap-2 bg-[var(--surface-soft)] px-4 py-3 font-semibold">
          <FilePlus2 size={18} aria-hidden />
          Usprawiedliw nieobecność
        </h3>
        <form
          className="p-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!dateFrom.trim()) return setFormError("Podaj datę nieobecności.");
            if (!reason.trim()) return setFormError("Podaj powód nieobecności.");
            setFormError("");
            setJustQueued(false);
            queueExcuse.mutate();
          }}
        >
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="excuse-date-from" className="text-sm font-medium">Data nieobecności (od)</label>
              <input id="excuse-date-from" type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className={inputClass} />
            </div>
            <div>
              <label htmlFor="excuse-date-to" className="text-sm font-medium">Do (opcjonalnie, przy kilku dniach)</label>
              <input id="excuse-date-to" type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className={inputClass} />
            </div>
          </div>
          <div className="mt-4">
            <label htmlFor="excuse-lessons" className="text-sm font-medium">Lekcje</label>
            <input
              id="excuse-lessons"
              type="text"
              {...FIELDS.queueExcuse.lessons}
              value={lessons}
              onChange={(e) => setLessons(e.target.value)}
              placeholder="np. wszystkie albo 1–3"
              className={inputClass}
            />
          </div>
          <div className="mt-4">
            <label htmlFor="excuse-reason" className="text-sm font-medium">Powód</label>
            <textarea
              id="excuse-reason"
              {...FIELDS.queueExcuse.reason}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
              placeholder="np. choroba, wizyta u lekarza…"
              className={inputClass}
            />
          </div>
          {formError ? (
            <p role="alert" className="mt-3 text-sm font-medium text-[var(--warn)]">{formError}</p>
          ) : null}
          {justQueued ? (
            <p className="mt-3 text-sm font-medium text-[var(--mint)]">
              Wysyłanie usprawiedliwienia… Status zmieni się na „Wysłana”, gdy zostanie złożone w eduVulcan.
            </p>
          ) : null}
          <div className="mt-4 flex items-center justify-between gap-3">
            <p className="text-xs leading-relaxed text-[var(--dim)]">
              Po kliknięciu „Wyślij” usprawiedliwienie jest od razu składane w eduVulcan.
            </p>
            <button
              type="submit"
              disabled={queueExcuse.isPending}
              className="flex shrink-0 items-center gap-2 rounded-full bg-[var(--accent)] px-4 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-60"
            >
              <Send size={15} aria-hidden />
              {queueExcuse.isPending ? "Wysyłanie…" : "Wyślij"}
            </button>
          </div>
        </form>
      </section>

      {excuses.length > 0 ? (
        <section aria-label="Usprawiedliwienia" className={`${CARD} overflow-hidden`}>
          <h3 className="bg-[var(--surface-soft)] px-4 py-3 font-semibold">Usprawiedliwienia</h3>
          <ul className="divide-y divide-[var(--border)]">
            {excuses.map((e) => (
              <li key={e.id} className="px-4 py-3.5">
                <div className="flex items-start justify-between gap-3">
                  <p className="font-medium">
                    {e.dateFrom}
                    {e.dateTo ? ` – ${e.dateTo}` : ""}
                    {e.lessons ? <span className="text-[var(--dim)]"> · lekcje: {e.lessons}</span> : null}
                  </p>
                  <StatusChip status={e.status} startedAt={e.startedAt} />
                </div>
                <p className="mt-1.5 whitespace-pre-wrap text-sm leading-relaxed">{e.reason}</p>
                {e.status === "blad" && e.error ? <p className="mt-1.5 text-sm text-[var(--warn)]">{e.error}</p> : null}
                <p className="mt-1.5 text-xs text-[var(--dim)]">Dodano: {formatFetchedAt(e.createdAt)}</p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}

// --- Oceny ----------------------------------------------------------------

// Zośka's diary has no 1–6 grades: entries are points 0–100. The
// panel only uses the numeric value to colour the point tiles —
// averages are NOT computed here at all; they are read from
// eduVulcan (see subjectAverages). The pure symbols are not scores —
// "np" / "nieprzygotowanie" (unprepared), "nb", "bp", "+", "B", "C",
// "x" and the like: they render as neutral tiles.
function pointsValue(grade: string): number | null {
  const t = grade.trim();
  // "zero" written out is a real score of 0 points, same as "0".
  if (/^zero$/i.test(t)) return 0;
  const m = /^(\d+(?:[.,]\d+)?)\s*(?:%|\/\s*100)?$/.exec(t);
  if (!m?.[1]) return null;
  const n = Number(m[1].replace(",", "."));
  if (!Number.isFinite(n) || n < 0 || n > 100) return null;
  return n;
}

function gradeTone(grade: string): string {
  const n = pointsValue(grade);
  if (n === null) return "var(--surface-soft)";
  if (n >= 75) return "var(--mint)";
  if (n >= 60) return "var(--accent)";
  if (n >= 40) return "var(--amber)";
  return "var(--warn)";
}

function GradesSection({ grades, fetchedAt }: { grades: Grade[]; fetchedAt: string | null }) {
  const [detailed, setDetailed] = useState(false);
  const fetchedDate = fetchedAt ? new Date(fetchedAt) : null;

  // "Nowa ocena" = ocena z bieżącego tygodnia (poniedziałek–niedziela)
  // tygodnia, w którym pobrano migawkę — nie "ostatnie 7 dni".
  const isNew = (g: Grade): boolean => {
    if (!fetchedDate) return false;
    const d = parseDatePrefix(g.date);
    if (!d) return false;
    const monday = mondayOfWeek(fetchedDate);
    const diff = diffDays(d, monday);
    return diff >= 0 && diff <= 6;
  };

  const subjects = useMemo(() => {
    const out: { subject: string; grades: Grade[] }[] = [];
    for (const g of grades) {
      const found = out.find((s) => s.subject === g.subject);
      if (found) found.grades.push(g);
      else out.push({ subject: g.subject, grades: [g] });
    }
    return out;
  }, [grades]);

  // Averages come from eduVulcan only (stored in the grade rows by
  // the monitoring) — the panel never computes them itself.
  const averages = useMemo(() => subjectAverages(grades), [grades]);

  if (grades.length === 0) {
    return <SectionEmpty text="Brak ocen w ostatnio pobranych danych." />;
  }

  const newCount = grades.filter(isNew).length;

  return (
    <section aria-label="Oceny" className="flex flex-col gap-4">
      <div className={`flex rounded-full ${CHIP} p-1`} role="group" aria-label="Widok ocen">
        {[
          { id: false, label: "Widok skrócony" },
          { id: true, label: "Widok szczegółowy" },
        ].map((opt) => (
          <button
            key={opt.label}
            type="button"
            aria-pressed={detailed === opt.id}
            onClick={() => setDetailed(opt.id)}
            className={
              detailed === opt.id
                ? "flex-1 rounded-full bg-[var(--accent)] px-4 text-sm font-semibold text-[var(--on-accent)]"
                : "flex-1 rounded-full px-4 text-sm font-medium"
            }
          >
            {opt.label}
          </button>
        ))}
      </div>

      {newCount > 0 ? (
        <p className={`${CARD} px-4 py-3 text-sm font-semibold`}>
          Nowe oceny: <span className="text-[var(--accent)]">{newCount}</span>
        </p>
      ) : null}

      {subjects.map(({ subject, grades: subjectGrades }) => {
        const avg = averages.get(subject);
        return (
          <div key={subject} className={`${CARD} overflow-hidden`}>
            <div className="flex items-baseline justify-between gap-3 bg-[var(--surface-soft)] px-4 py-2.5">
              <h3 className="text-sm font-semibold">{subject}</h3>
              {avg !== undefined ? (
                <span className="shrink-0 text-sm font-semibold text-[var(--accent)]">
                  śr. {avg}
                </span>
              ) : null}
            </div>
            {detailed ? (
              <ul className="divide-y divide-[var(--border)]">
                {subjectGrades.map((g, i) => (
                  <li key={`${g.date}-${g.grade}-${i}`} className="flex items-center gap-3 px-4 py-2.5">
                    <span
                      aria-label={`Ocena ${g.grade}`}
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-sm font-bold text-white"
                      style={{
                        backgroundColor: isNew(g) ? "var(--green)" : gradeTone(g.grade),
                        color: !isNew(g) && pointsValue(g.grade) === null ? "var(--dim)" : undefined,
                      }}
                    >
                      {g.grade}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium">{g.description || "Ocena"}</p>
                      <p className="text-xs text-[var(--dim)]">
                        {g.date}
                        {g.weight ? ` · waga ${g.weight}` : ""}
                        {g.teacher ? ` · ${g.teacher}` : ""}
                        {isNew(g) ? <span className="font-semibold text-[var(--mint)]"> · nowa</span> : null}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="flex flex-wrap gap-2 p-4">
                {subjectGrades.map((g, i) => (
                  <span
                    key={`${g.date}-${g.grade}-${i}`}
                    aria-label={`Ocena ${g.grade}${g.description ? `, ${g.description}` : ""}, ${g.date}`}
                    className="flex h-9 min-w-9 items-center justify-center rounded-xl px-2 text-sm font-bold text-white"
                    style={{
                      backgroundColor: isNew(g) ? "var(--green)" : gradeTone(g.grade),
                      color: !isNew(g) && pointsValue(g.grade) === null ? "var(--dim)" : undefined,
                    }}
                  >
                    {g.grade}
                  </span>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}

// --- Zadania i sprawdziany --------------------------------------------------

function taskKindMeta(kind: string): { label: string; color: string } {
  const k = kind.toLowerCase();
  if (k.includes("sprawdzian")) return { label: "SPRAWDZIAN", color: "var(--warn)" };
  if (k.includes("kartk")) return { label: "KARTKÓWKA", color: "var(--amber)" };
  return { label: kind ? kind.toUpperCase() : "ZADANIE", color: "var(--teal)" };
}

function relativeLabel(date: Date | null): string | null {
  if (!date) return null;
  const diff = diffDays(date, new Date());
  if (diff === 0) return "Dziś";
  if (diff === 1) return "Jutro";
  if (diff > 1) return `Za ${diff} dni`;
  if (diff === -1) return "Wczoraj";
  return `${-diff} dni temu`;
}

function TasksSection({ tasks }: { tasks: TaskItem[] }) {
  const [filter, setFilter] = useState<"wszystko" | "sprawdziany" | "kartkowki" | "zadania">("wszystko");
  const [showArchive, setShowArchive] = useState(false);

  if (tasks.length === 0) {
    return <SectionEmpty text="Brak zadań domowych i sprawdzianów w ostatnio pobranych danych." />;
  }

  const today = startOfDay(new Date());
  const matchesFilter = (t: TaskItem) => {
    const k = t.kind.toLowerCase();
    if (filter === "sprawdziany") return k.includes("sprawdzian");
    if (filter === "kartkowki") return k.includes("kartk");
    if (filter === "zadania") return !k.includes("sprawdzian") && !k.includes("kartk");
    return true;
  };
  const filtered = tasks.filter(matchesFilter);
  const upcoming = filtered.filter((t) => {
    const d = parseDatePrefix(t.date);
    return !d || startOfDay(d) >= today;
  });
  const archive = filtered.filter((t) => {
    const d = parseDatePrefix(t.date);
    return d !== null && startOfDay(d) < today;
  });

  const renderTask = (t: TaskItem, i: number) => {
    const meta = taskKindMeta(t.kind);
    const rel = relativeLabel(parseDatePrefix(t.date));
    return (
      <article key={`${t.date}-${t.subject}-${i}`} className={`${CARD} px-4 py-3`}>
        <div className="flex items-center justify-between gap-3">
          <span className="text-xs font-bold tracking-wide" style={{ color: meta.color }}>
            {meta.label}
          </span>
          {rel ? (
            <span className={`rounded-full ${CHIP} px-2.5 py-1 text-xs font-semibold text-[var(--accent)]`}>{rel}</span>
          ) : null}
        </div>
        <p className="mt-1.5 text-sm font-semibold">{t.subject}</p>
        {t.description ? <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">{t.description}</p> : null}
        <p className="mt-1.5 text-xs tabular-nums text-[var(--dim)]">{t.date}</p>
      </article>
    );
  };

  const filterChips: { id: typeof filter; label: string }[] = [
    { id: "wszystko", label: "Wszystko" },
    { id: "sprawdziany", label: "Sprawdziany" },
    { id: "kartkowki", label: "Kartkówki" },
    { id: "zadania", label: "Zadania" },
  ];

  return (
    <section aria-label="Zadania i sprawdziany" className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Filtr zadań">
        {filterChips.map((chip) => (
          <button
            key={chip.id}
            type="button"
            aria-pressed={filter === chip.id}
            onClick={() => setFilter(chip.id)}
            className={
              filter === chip.id
                ? "rounded-full bg-[var(--accent)] px-4 text-sm font-semibold text-[var(--on-accent)]"
                : `rounded-full ${CHIP} px-4 text-sm font-medium`
            }
          >
            {chip.label}
          </button>
        ))}
      </div>

      <h3 className="font-semibold">
        Nadchodzące <span className="text-[var(--accent)]">({upcoming.length})</span>
      </h3>
      {upcoming.length === 0 ? (
        <SectionEmpty text="Brak nadchodzących zadań w tej kategorii." />
      ) : (
        <div className="flex flex-col gap-3">{upcoming.map(renderTask)}</div>
      )}

      {archive.length > 0 ? (
        <>
          <button
            type="button"
            aria-expanded={showArchive}
            onClick={() => setShowArchive(!showArchive)}
            className={`flex items-center justify-between rounded-full ${CHIP} px-4 text-sm font-semibold`}
          >
            Archiwum ({archive.length})
            <ChevronRight size={17} aria-hidden className={`text-[var(--dim)] transition-transform ${showArchive ? "rotate-90" : ""}`} />
          </button>
          {showArchive ? <div className="flex flex-col gap-3">{archive.map(renderTask)}</div> : null}
        </>
      ) : null}
    </section>
  );
}
