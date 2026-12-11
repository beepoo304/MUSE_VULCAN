import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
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

type RawSnapshot = ApiResponse<typeof api, "getSnapshot">;
type RawOutbox = ApiResponse<typeof api, "listOutbox">;
type RawBodyRequests = ApiResponse<typeof api, "listMessageBodyRequests">["requests"];
type RawDeleteRequests = ApiResponse<typeof api, "listMessageDeleteRequests">["requests"];
type RawRefreshRequests = ApiResponse<typeof api, "listRefreshRequests">["requests"];

// View model shared with Zośka's panel: the two panels render identically,
// only the server payloads differ, so Ela's snapshot/outbox rows are mapped
// into these shapes once (see adaptSnapshot / the outbox mapping in App).
type OutboxStatus = "oczekuje" | "w_trakcie" | "wyslana" | "blad";
type Message = {
  sender: string;
  subject: string;
  date: string;
  read: boolean;
  body: string;
  inTrash: boolean;
};
type Lesson = {
  start: string;
  end: string;
  subject: string;
  room: string;
  teacher: string;
  changeType: string;
  originalSubject: string;
  originalTeacher: string;
  originalRoom: string;
  originalStart: string;
  originalEnd: string;
  changeReason: string;
};
type PlanDay = { day: string; date: string; lessons: Lesson[] };
type AttendanceEntry = { date: string; type: string; detail: string };
type Grade = {
  subject: string;
  grade: string;
  date: string;
  description: string;
  weight: string;
  teacher: string;
};
type TaskItem = { date: string; subject: string; kind: string; description: string };
type Snapshot = {
  hasSnapshot: boolean;
  fetchedAt: string | null;
  messages: Message[];
  plan: PlanDay[];
  attendance: { stats: { label: string; value: string }[]; entries: AttendanceEntry[] };
  grades: Grade[];
  // Per-subject averages exactly as eduVulcan displays them, stored by
  // the fetch; the panel shows them verbatim and never computes one.
  subjectAverages: { subject: string; average: string }[];
  tasks: TaskItem[];
};
type ReplyItem = {
  id: number;
  createdAt: string;
  messageSender: string;
  messageSubject: string;
  messageDate: string;
  body: string;
  status: OutboxStatus;
  error: string;
  isNew: boolean;
};
type ExcuseItem = {
  id: number;
  createdAt: string;
  dateFrom: string;
  dateTo: string;
  lessons: string;
  reason: string;
  status: OutboxStatus;
  error: string;
};
type BodyRequestItem = {
  id: number;
  createdAt: string;
  messageSender: string;
  messageSubject: string;
  messageDate: string;
  status: "oczekuje" | "w_trakcie" | "pobrana" | "blad";
  error: string;
};
type DeletionItem = {
  id: number;
  createdAt: string;
  messageSender: string;
  messageSubject: string;
  messageDate: string;
  status: "oczekuje" | "w_trakcie" | "usunieta" | "blad";
  error: string;
};
type RefreshItem = {
  id: number;
  createdAt: string;
  status: "oczekuje" | "w_trakcie" | "wykonane" | "czesciowo" | "blad";
  error: string;
  // Last change of the request row (queued → started → done): the
  // 10-minute hung threshold is measured from here, not from creation.
  updatedAt: string;
  completedAt: string | null;
  // Stage ("kolejka" | "pobieranie" | "zapis" | "koniec"), its
  // timestamps and the durations the server computed from them.
  stage: string;
  startedAt: string | null;
  finishedAt: string | null;
  queueMs: number | null;
  fetchMs: number | null;
  saveMs: number | null;
  totalMs: number | null;
  sections: string;
};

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

// Time only (hh:mm) for the one-line refresh status, e.g. „rozpoczęto 12:53”.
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

const SEEN_TASKS_KEY = "ela:seenTaskKeys";
const TAB_STORAGE_KEY = "ela:activeTab";

// How long a pending refresh row may go unchanged (queued → started →
// done each bump updatedAt) before the panel treats it as hung. Must
// match the server's threshold in requestRefresh (10 minutes — well
// above a normal eduVulcan fetch, so a healthy refresh is never flagged).
const REFRESH_STALE_MS = 10 * 60 * 1000;

function unreadCount(data: Snapshot): number {
  return data.messages.filter((m) => !m.read && !m.inTrash).length;
}

// --- Ela server-payload adapters ------------------------------------------

// Ela's server actions use the Polish status spellings; the shared view
// model (same as Zośka's panel) uses the ASCII ones.
function mapOutboxStatus(status: string): OutboxStatus {
  if (status === "wysłana") return "wyslana";
  if (status === "błąd") return "blad";
  if (status === "w trakcie") return "w_trakcie";
  return "oczekuje";
}

// Ela's server identifies a message by `${date}|${sender}|${subject}`.
function elaRefOf(m: { sender: string; subject: string; date: string }): string {
  return `${m.date}|${m.sender}|${m.subject}`;
}

function invalidatePanel(queryClient: QueryClient) {
  queryClient.invalidateQueries({ queryKey: ["snapshot"] });
  queryClient.invalidateQueries({ queryKey: ["outbox"] });
  queryClient.invalidateQueries({ queryKey: ["bodyRequests"] });
  queryClient.invalidateQueries({ queryKey: ["deleteRequests"] });
  queryClient.invalidateQueries({ queryKey: ["refreshRequests"] });
}

function adaptSnapshot(raw: RawSnapshot): Snapshot {
  const planMap = new Map<string, PlanDay>();
  for (const l of raw.timetable) {
    const parsed = parseDatePrefix(l.day);
    const key = parsed
      ? `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, "0")}-${String(parsed.getDate()).padStart(2, "0")}`
      : l.day;
    let day = planMap.get(key);
    if (!day) {
      day = { day: l.day, date: key, lessons: [] };
      planMap.set(key, day);
    }
    day.lessons.push({
      start: l.timeFrom,
      end: l.timeTo,
      subject: l.subject,
      room: l.room,
      teacher: l.teacher,
      changeType: l.changeType,
      originalSubject: l.origSubject,
      originalTeacher: l.origTeacher,
      originalRoom: l.origRoom,
      originalStart: "",
      originalEnd: "",
      changeReason: l.changeReason,
    });
  }
  const toMessage = (m: RawSnapshot["messages"][number], inTrash: boolean): Message => ({
    sender: m.sender,
    subject: m.subject,
    date: m.date,
    read: m.read,
    body: m.body ?? "",
    inTrash,
  });
  return {
    hasSnapshot: raw.updatedAt !== null,
    fetchedAt: raw.updatedAt,
    messages: [
      ...raw.messages.map((m) => toMessage(m, false)),
      ...raw.trash.map((m) => toMessage(m, true)),
    ],
    plan: [...planMap.values()],
    attendance: {
      stats: raw.attendance.stats,
      entries: raw.attendance.entries.map((e) => ({ date: e.date, type: e.kind, detail: e.description })),
    },
    grades: raw.grades.map((g) => ({
      subject: g.subject,
      grade: g.grade,
      date: g.date,
      description: g.description,
      weight: g.weight,
      teacher: g.teacher,
    })),
    subjectAverages: raw.subjectAverages.map((a) => ({ subject: a.subject, average: a.average })),
    tasks: raw.homework.map((h) => ({
      date: h.date,
      subject: h.subject,
      kind: h.kind,
      description: h.description,
    })),
  };
}

function adaptReplies(raw: RawOutbox | undefined): ReplyItem[] {
  return (raw?.replies ?? []).map((r) => ({
    id: r.id,
    createdAt: r.createdAt,
    messageSender: r.sender,
    messageSubject: r.subject,
    messageDate: r.messageRef.split("|")[0] ?? "",
    body: r.body,
    status: mapOutboxStatus(r.status),
    error: "",
    // A brand-new message composed via "Napisz" is stored with an empty ref.
    isNew: r.messageRef === "",
  }));
}

function adaptExcuses(raw: RawOutbox | undefined): ExcuseItem[] {
  return (raw?.excuses ?? []).map((e) => ({
    id: e.id,
    createdAt: e.createdAt,
    dateFrom: e.date,
    dateTo: "",
    lessons: e.lessons,
    reason: e.reason,
    status: mapOutboxStatus(e.status),
    error: "",
  }));
}

function adaptBodyRequests(raw: RawBodyRequests | undefined): BodyRequestItem[] {
  return (raw ?? []).map((r) => ({
    id: r.id,
    createdAt: r.createdAt,
    messageSender: r.sender,
    messageSubject: r.subject,
    messageDate: r.date,
    status:
      r.status === "błąd" ? "blad" : r.status === "w trakcie" ? "w_trakcie" : r.status === "pobrana" ? "pobrana" : "oczekuje",
    error: "",
  }));
}

function adaptDeletions(raw: RawDeleteRequests | undefined): DeletionItem[] {
  return (raw ?? []).map((r) => ({
    id: r.id,
    createdAt: r.createdAt,
    messageSender: r.sender,
    messageSubject: r.subject,
    messageDate: r.date,
    status:
      r.status === "usunięta"
        ? "usunieta"
        : r.status === "błąd"
          ? "blad"
          : r.status === "w trakcie"
            ? "w_trakcie"
            : "oczekuje",
    error: "",
  }));
}

function adaptRefreshRequests(raw: RawRefreshRequests | undefined): RefreshItem[] {
  return (raw ?? []).map((r) => ({
    id: r.id,
    createdAt: r.createdAt,
    status:
      r.status === "wykonana"
        ? "wykonane"
        : r.status === "częściowo"
          ? "czesciowo"
          : r.status === "błąd"
            ? "blad"
            : r.status === "w trakcie"
              ? "w_trakcie"
              : "oczekuje",
    error: "",
    updatedAt: r.updatedAt,
    // When the request left the pending state (done or failed) — the
    // panel compares it with the snapshot time to tell whether the last
    // refresh attempt actually delivered data.
    completedAt: r.status === "oczekuje" || r.status === "w trakcie" ? null : r.updatedAt,
    stage: r.stage,
    startedAt: r.startedAt,
    finishedAt: r.finishedAt,
    queueMs: r.queueMs,
    fetchMs: r.fetchMs,
    saveMs: r.saveMs,
    totalMs: r.totalMs,
    sections: r.sections,
  }));
}

// One-line duration for the refresh status: "12 s" / "1 min 5 s".
function formatDurationMs(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  if (totalSec < 60) return `${totalSec} s`;
  return `${Math.floor(totalSec / 60)} min ${totalSec % 60} s`;
}

// --- app shell ------------------------------------------------------------

export function App() {
  // The active tab survives a remount/reload of the panel (sessionStorage):
  // a long refresh must never throw the user back to the default
  // Frekwencja tab — they stay exactly where they were.
  const [tab, setTab] = useState<TabId>(() => {
    try {
      const saved = window.sessionStorage.getItem(TAB_STORAGE_KEY);
      return TABS.some((t) => t.id === saved) ? (saved as TabId) : "frekwencja";
    } catch {
      return "frekwencja";
    }
  });
  useEffect(() => {
    try {
      window.sessionStorage.setItem(TAB_STORAGE_KEY, tab);
    } catch {
      // Storage unavailable — the tab simply lives in component state.
    }
  }, [tab]);
  const queryClient = useQueryClient();
  // placeholderData keeps the previous snapshot on screen while a
  // refetch is in flight, so polling during a refresh never blanks the
  // panel (no flicker, no full-screen loader coming back).
  const snapshot = useQuery({
    queryKey: ["snapshot"],
    queryFn: () => api.getSnapshot({}),
    placeholderData: keepPreviousData,
  });
  const outbox = useQuery({
    queryKey: ["outbox"],
    queryFn: () => api.listOutbox({}),
    placeholderData: keepPreviousData,
  });
  const bodyRequestsQuery = useQuery({
    queryKey: ["bodyRequests"],
    queryFn: () => api.listMessageBodyRequests({}),
    placeholderData: keepPreviousData,
  });
  const deleteRequestsQuery = useQuery({
    queryKey: ["deleteRequests"],
    queryFn: () => api.listMessageDeleteRequests({}),
    placeholderData: keepPreviousData,
  });
  const refreshRequestsQuery = useQuery({
    queryKey: ["refreshRequests"],
    queryFn: () => api.listRefreshRequests({}),
    placeholderData: keepPreviousData,
  });
  const data = useMemo(
    () => (snapshot.data ? adaptSnapshot(snapshot.data) : undefined),
    [snapshot.data],
  );
  // Subject averages exactly as eduVulcan reports them (stored in the
  // snapshot); shared by the plan badges and the Oceny headers.
  const averages = useMemo(
    () => reportedAverages(data?.subjectAverages ?? []),
    [data?.subjectAverages],
  );
  const replies = useMemo(() => adaptReplies(outbox.data), [outbox.data]);
  const excuses = useMemo(() => adaptExcuses(outbox.data), [outbox.data]);
  const bodyRequests = useMemo(
    () => adaptBodyRequests(bodyRequestsQuery.data?.requests),
    [bodyRequestsQuery.data],
  );
  const refreshRequests = useMemo(
    () => adaptRefreshRequests(refreshRequestsQuery.data?.requests),
    [refreshRequestsQuery.data],
  );
  const deletions = useMemo(
    () => adaptDeletions(deleteRequestsQuery.data?.requests),
    [deleteRequestsQuery.data],
  );
  // A pending refresh is either still queued ("oczekuje" — its task has
  // not started yet, the panel says „W kolejce”) or already running
  // ("w_trakcie" — the task marked it started, the panel says
  // „Pobieram…”).
  const pendingRefresh =
    refreshRequests.find((r) => r.status === "oczekuje" || r.status === "w_trakcie") ?? null;
  const refreshQueued = pendingRefresh?.status === "oczekuje";
  const refreshStarted = pendingRefresh?.status === "w_trakcie";
  // A refresh whose row has not changed for 10 minutes is treated as
  // hung (same threshold as the server's requestRefresh): its task is
  // presumed stuck, so the panel stops blocking on it and offers
  // „Ponów” — the server then drops the stuck request and starts a
  // genuinely new one. The clock is the last change (updatedAt):
  // queued → started → done each restart it, so a request that waited
  // in the queue still gets its full 10 minutes once it starts. A
  // younger pending request is never treated as stuck and never
  // duplicated: extra clicks only re-start its task single-flight.
  const refreshStale =
    pendingRefresh !== null &&
    Date.now() - new Date(pendingRefresh.updatedAt).getTime() > REFRESH_STALE_MS;
  // The newest refresh request failed and no snapshot newer than that
  // failure has arrived since — the last refresh attempt really did not
  // deliver data, so the status row says so instead of spinning.
  const latestRefresh = refreshRequests[0] ?? null;
  const latestFailedAt =
    latestRefresh && latestRefresh.status === "blad" ? latestRefresh.completedAt : null;
  const snapshotFetchedAt = data?.fetchedAt ?? null;
  const lastRefreshFailed =
    pendingRefresh === null &&
    latestFailedAt !== null &&
    (snapshotFetchedAt === null || latestFailedAt > snapshotFetchedAt);
  // The newest refresh ended partial (90 s fetch limit): the partial
  // save updated the snapshot, but the status line still says so, with
  // the total time, until a later refresh completes fully.
  const lastRefreshPartial =
    pendingRefresh === null && latestRefresh !== null && latestRefresh.status === "czesciowo"
      ? latestRefresh
      : null;
  // Stage times of the newest fully completed refresh (kolejka /
  // pobieranie / zapis / łącznie), shown under the „Pobrano” line while
  // it still describes that refresh's snapshot.
  const lastRefreshStages =
    latestRefresh !== null &&
    latestRefresh.status === "wykonane" &&
    latestRefresh.queueMs !== null &&
    latestRefresh.fetchMs !== null &&
    latestRefresh.saveMs !== null &&
    latestRefresh.totalMs !== null &&
    latestRefresh.finishedAt !== null &&
    snapshotFetchedAt !== null &&
    Math.abs(new Date(latestRefresh.finishedAt).getTime() - new Date(snapshotFetchedAt).getTime()) < 10000
      ? {
          queueMs: latestRefresh.queueMs,
          fetchMs: latestRefresh.fetchMs,
          saveMs: latestRefresh.saveMs,
          totalMs: latestRefresh.totalMs,
        }
      : null;
  // Any queued work (refresh, body fetch, reply, excuse, deletion) is now
  // executed right away by an agent task started at click time; while any
  // of it is still pending, the panel polls so the result appears on its
  // own as soon as the task saves it.
  const hasPendingWork =
    pendingRefresh !== null ||
    replies.some((r) => r.status === "oczekuje" || r.status === "w_trakcie") ||
    excuses.some((e) => e.status === "oczekuje" || e.status === "w_trakcie") ||
    bodyRequests.some((r) => r.status === "oczekuje" || r.status === "w_trakcie") ||
    deletions.some((d) => d.status === "oczekuje" || d.status === "w_trakcie");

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
      invalidatePanel(queryClient);
    },
  });

  // While any on-demand work is queued, poll so fresh data and final
  // statuses appear on their own once the worker task saves them.
  useEffect(() => {
    if (!hasPendingWork) return;
    const timer = setInterval(() => {
      snapshot.refetch();
      outbox.refetch();
      bodyRequestsQuery.refetch();
      deleteRequestsQuery.refetch();
      refreshRequestsQuery.refetch();
    }, 5000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasPendingWork]);

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto w-full max-w-2xl px-4 pb-10">
        <header className="pb-4 pt-6">
          <h1 className="text-3xl font-semibold tracking-tight">Ela</h1>
          <p className="mt-1 text-sm text-[var(--dim)]">
            Dziennik eduVulcan
            {data?.hasSnapshot && data.fetchedAt
              ? ` · ostatnia aktualizacja: ${formatStan(data.fetchedAt)}`
              : ""}
          </p>
        </header>

        {snapshot.isPending && !data ? (
          <p className="flex items-center justify-center gap-2.5 py-10 text-center text-[var(--dim)]">
            <Loader2 size={18} className="animate-spin text-[var(--accent)]" aria-hidden />
            Wczytuję panel Eli…
          </p>
          // A failed background poll (the 5 s refetch while work is
          // pending) must never swap the whole panel for the error card
          // or the loader: the previous snapshot stays on screen and the
          // next successful poll quietly replaces it. The full-screen
          // error shows only when there is no data to show at all.
        ) : snapshot.isError && !data ? (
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
                refresh={{
                  fetchedAt: data.fetchedAt,
                  pending: pendingRefresh !== null,
                  stale: refreshStale,
                  requestedAt: pendingRefresh?.createdAt ?? null,
                  startedAt:
                    refreshStarted && pendingRefresh
                      ? (pendingRefresh.startedAt ?? pendingRefresh.updatedAt)
                      : null,
                  phase: refreshStarted ? "pobieranie" : refreshQueued ? "kolejka" : "brak",
                  stage: pendingRefresh?.stage ?? "kolejka",
                  fetchMs: pendingRefresh?.fetchMs ?? null,
                  sending: requestRefresh.isPending,
                  failed: requestRefresh.isError || lastRefreshFailed,
                  partial:
                    lastRefreshPartial !== null
                      ? { totalMs: lastRefreshPartial.totalMs, sections: lastRefreshPartial.sections }
                      : null,
                  lastStages: lastRefreshStages,
                  onRefresh: () => requestRefresh.mutate(),
                }}
              />
            ) : null}
            {tab === "plan" ? <PlanSection plan={data.plan} averages={averages} tasks={data.tasks} /> : null}
            {tab === "frekwencja" ? (
              <AttendanceSection stats={data.attendance.stats} entries={data.attendance.entries} excuses={excuses} plan={data.plan} />
            ) : null}
            {tab === "oceny" ? <GradesSection grades={data.grades} averages={averages} fetchedAt={data.fetchedAt} /> : null}
            {tab === "zadania" ? <TasksSection tasks={data.tasks} /> : null}
          </>
        ) : null}
      </main>
    </div>
  );
}

// Status row at the top of the Wiadomości view — refreshing is a
// messages-first, purely manual action: nothing is fetched until the
// user taps „Odśwież” here. On the left, WHEN the displayed data was
// downloaded ("Pobrano: dd.MM.yyyy HH:mm" = the snapshot's fetchedAt);
// on the right the text button „↻ Odśwież”. Under it, the last completed
// refresh's stage times (kolejka / pobieranie / zapis / łącznie) wrap
// segment by segment — never cut off at the screen edge. The
// button is blocked only by its own click in flight, never by a pending
// refresh; it reads „Odśwież” normally and becomes „Ponów” only after a
// failed or stale (hung, older than 10 min) refresh — the server then
// drops the stuck request and starts a fresh one. Under the row there
// is at most ONE short status line, never an explanatory paragraph:
// „⟳ Pobieram… · rozpoczęto hh:mm” while downloading, „◷ W kolejce ·
// zgłoszono hh:mm” while queued, „⚠ Nie udało się odświeżyć” after a
// failure or a hang. The status appears the moment the click is sent
// (before the queued request row even lands) and stays until the
// refresh resolves; when the new snapshot is saved, „Pobrano” changes
// to the new date and the status disappears. A refresh downloads only
// the message headers (the list) plus the other sections — never
// message bodies; a body is fetched only when the user taps the
// refresh icon in that message's view.
type RefreshControls = {
  fetchedAt: string | null;
  pending: boolean;
  stale: boolean;
  requestedAt: string | null;
  startedAt: string | null;
  phase: "brak" | "kolejka" | "pobieranie";
  // Stage reported by the worker and timed in code on the server:
  // "kolejka" | "pobieranie" | "zapis"; fetchMs is the finished fetch
  // stage's measured duration.
  stage: string;
  fetchMs: number | null;
  sending: boolean;
  failed: boolean;
  // Newest refresh ended partial (fetch limit): total time + sections.
  partial: { totalMs: number | null; sections: string } | null;
  // Stage times of the newest completed refresh, for the timing line
  // under „Pobrano” (kolejka / pobieranie / zapis / łącznie).
  lastStages: { queueMs: number; fetchMs: number; saveMs: number; totalMs: number } | null;
  onRefresh: () => void;
};

function StanRow({
  fetchedAt,
  pending,
  stale,
  requestedAt,
  startedAt,
  phase,
  stage,
  fetchMs,
  sending,
  failed,
  partial,
  lastStages,
  onRefresh,
}: RefreshControls) {
  const fetching = (pending || sending) && !stale;
  const downloading = fetching && phase === "pobieranie";
  const saving = downloading && stage === "zapis";
  const queued = fetching && !downloading;
  const showFailure = !fetching && (stale || failed);
  const showPartial = !fetching && !showFailure && partial !== null;
  const retry = stale || failed;
  const startedLabel = startedAt ?? requestedAt;
  const elapsedMs =
    downloading && startedAt ? Math.max(0, Date.now() - new Date(startedAt).getTime()) : null;
  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <p className="min-w-0 text-sm text-[var(--dim)]">
          {fetchedAt ? `Pobrano: ${formatStan(fetchedAt)}` : "Brak danych"}
        </p>
        <button
          type="button"
          aria-label={retry ? "Ponów odświeżanie danych" : "Odśwież dane"}
          onClick={onRefresh}
          disabled={sending}
          className="flex shrink-0 items-center gap-1.5 whitespace-nowrap text-sm font-semibold text-[var(--accent)] disabled:opacity-70"
        >
          <RefreshCw size={15} aria-hidden />
          {retry ? "Ponów" : "Odśwież"}
        </button>
      </div>
      {/* Fixed-height status slot: exactly one of the lines below is
          shown at a time (stage times when idle, progress while a
          refresh runs, partial/failure notes after it), and the slot
          keeps the height of two text lines in every state — including
          the empty one — so the list below never jumps up or down when
          the 5 s poll flips the status (no flicker, no scroll shift). */}
      <div className="mt-1.5 min-h-10">
      {!fetching && lastStages !== null ? (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm tabular-nums text-[var(--dim)]">
          <Clock size={14} className="shrink-0 text-[var(--amber)]" aria-hidden />
          <span className="whitespace-nowrap">kolejka {formatDurationMs(lastStages.queueMs)}</span>
          <span aria-hidden>·</span>
          <span className="whitespace-nowrap">pobieranie {formatDurationMs(lastStages.fetchMs)}</span>
          <span aria-hidden>·</span>
          <span className="whitespace-nowrap">zapis {formatDurationMs(lastStages.saveMs)}</span>
          <span aria-hidden>·</span>
          <span className="whitespace-nowrap">łącznie {formatDurationMs(lastStages.totalMs)}</span>
        </p>
      ) : null}
      {queued ? (
        <p role="status" className="flex items-center gap-2 text-sm text-[var(--dim)]">
          <Clock size={14} className="shrink-0 text-[var(--amber)]" aria-hidden />
          <span className="min-w-0">W kolejce{requestedAt ? ` · zgłoszono ${formatTime(requestedAt)}` : ""}</span>
        </p>
      ) : null}
      {downloading && !saving ? (
        <p role="status" className="flex items-center gap-2 text-sm text-[var(--dim)]">
          <Loader2 size={14} className="shrink-0 animate-spin text-[var(--accent)]" aria-hidden />
          <span className="min-w-0">
            Pobieram…{startedLabel ? ` · rozpoczęto ${formatTime(startedLabel)}` : ""}
            {elapsedMs !== null ? ` · trwa ${formatDurationMs(elapsedMs)}` : ""}
          </span>
        </p>
      ) : null}
      {saving ? (
        <p role="status" className="flex items-center gap-2 text-sm text-[var(--dim)]">
          <Loader2 size={14} className="shrink-0 animate-spin text-[var(--accent)]" aria-hidden />
          <span className="min-w-0">Zapisuję…{fetchMs !== null ? ` · pobieranie trwało ${formatDurationMs(fetchMs)}` : ""}</span>
        </p>
      ) : null}
      {showPartial ? (
        <p role="status" className="flex items-center gap-2 text-sm font-medium text-[var(--amber)]">
          <TriangleAlert size={14} className="shrink-0" aria-hidden />
          <span className="min-w-0">Częściowo pobrano{partial?.totalMs != null ? ` · łącznie ${formatDurationMs(partial.totalMs)}` : ""}</span>
        </p>
      ) : null}
      {showFailure ? (
        <p role="status" className="flex items-center gap-2 text-sm font-medium text-[var(--warn)]">
          <TriangleAlert size={14} className="shrink-0" aria-hidden />
          <span className="min-w-0">Nie udało się odświeżyć</span>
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
        Ten panel pokazuje dane Eli pobrane z dziennika eduVulcan: wiadomości, plan lekcji,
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

function statusLabel(status: OutboxStatus): string {
  if (status === "wyslana") return "Wysłana";
  if (status === "blad") return "Błąd wysyłki";
  if (status === "w_trakcie") return "Wysyłanie";
  return "W kolejce";
}

function replyStatusLabel(status: OutboxStatus): string {
  if (status === "wyslana") return "Wysłana";
  if (status === "blad") return "Błąd";
  if (status === "w_trakcie") return "Wysyłanie";
  return "W kolejce";
}

function statusColor(status: OutboxStatus): string {
  if (status === "wyslana") return "var(--mint)";
  if (status === "blad") return "var(--warn)";
  if (status === "w_trakcie") return "var(--accent)";
  return "var(--amber)";
}

function StatusChip({ status, variant }: { status: OutboxStatus; variant?: "reply" }) {
  return (
    <span
      className={`inline-block shrink-0 rounded-full ${CHIP} px-2.5 py-1 text-xs font-semibold`}
      style={{ color: statusColor(status) }}
    >
      {variant === "reply" ? replyStatusLabel(status) : statusLabel(status)}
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
  refresh,
}: {
  messages: Message[];
  replies: ReplyItem[];
  bodyRequests: BodyRequestItem[];
  deletions: DeletionItem[];
  // The „Pobrano / Odśwież” row lives here, in the Wiadomości view:
  // refreshing happens only when the user taps it, and it downloads
  // only the message headers — a body arrives only when the user taps
  // the refresh icon in that message's own view.
  refresh: RefreshControls;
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
      <StanRow {...refresh} />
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
                          {deletion.status === "usunieta" ? "Usunięta w eduVulcan" : deletion.status === "blad" ? "Błąd usuwania" : "Usuwanie…"}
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
                  <StatusChip status={r.status} variant="reply" />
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
      await api.createMessage({ recipient: recipient.trim(), subject: subject.trim(), body: body.trim() }),
    onSuccess: () => {
      invalidatePanel(queryClient);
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
          {...FIELDS.createMessage.recipient}
          value={recipient}
          onChange={(e) => setRecipient(e.target.value)}
          placeholder="Imię i nazwisko nauczyciela"
          className={inputClass}
        />
        <label htmlFor="new-subject" className="mt-4 block text-sm font-medium">Temat</label>
        <input
          id="new-subject"
          type="text"
          {...FIELDS.createMessage.subject}
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
          className={inputClass}
        />
        <label htmlFor="new-body" className="mt-4 block text-sm font-medium">Treść</label>
        <textarea
          id="new-body"
          {...FIELDS.createMessage.body}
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
  // Opening a message marks it as read in the panel right away; in
  // eduVulcan it becomes read only when the user fetches the body with
  // the refresh icon in this view (fetching opens it there).
  const isRead = message.read || opened;
  const pendingRequest = bodyRequests.find(
    (r) => r.status === "oczekuje" || r.status === "w_trakcie",
  );
  const failedRequest = bodyRequests.find((r) => r.status === "blad");

  const markRead = useMutation({
    mutationFn: async () =>
      await api.markMessageRead({
        messageRef: elaRefOf(message),
        sender: message.sender,
        subject: message.subject,
        date: message.date,
      }),
    onSuccess: () => invalidatePanel(queryClient),
  });
  const markReadMutate = markRead.mutate;

  const requestBody = useMutation({
    mutationFn: async () =>
      await api.requestMessageBody({
        messageRef: elaRefOf(message),
        sender: message.sender,
        subject: message.subject,
        date: message.date,
      }),
    onSuccess: () => {
      setBodyError("");
      invalidatePanel(queryClient);
    },
    onError: () => setBodyError("Nie udało się pobrać treści. Spróbuj ponownie."),
  });

  // Opening a message never fetches its body on its own: the body is
  // downloaded only when the user taps the refresh icon in this view
  // (below). Opening a message whose body is already stored still marks
  // it read in the panel. Trashed messages are view-only: no read
  // marking, no body fetch.
  useEffect(() => {
    if (trashed) return;
    setOpened(true);
    if (!message.read && !markedRef.current) {
      markedRef.current = true;
      if (hasBody) markReadMutate();
    }
  }, [hasBody, markReadMutate, message.read, trashed]);

  // While a body fetch the user started with the refresh icon is
  // pending, poll every few seconds so the text appears on its own in
  // this view once it is stored.
  useEffect(() => {
    if (hasBody || trashed || !pendingRequest) return;
    const timer = setInterval(() => {
      invalidatePanel(queryClient);
    }, 4000);
    return () => clearInterval(timer);
  }, [hasBody, pendingRequest, queryClient, trashed]);

  const queueReply = useMutation({
    mutationFn: async () =>
      await api.createReplyDraft({
        messageRef: elaRefOf(message),
        sender: message.sender,
        subject: message.subject,
        body: draft.trim(),
      }),
    onSuccess: () => {
      setShowReply(false);
      setDraft("");
      setFormError("");
      setJustQueued(true);
      invalidatePanel(queryClient);
    },
    onError: () => setFormError("Nie udało się wysłać odpowiedzi. Spróbuj ponownie."),
  });

  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [justDeleted, setJustDeleted] = useState(false);
  const pendingDeletion =
    deletions.find((d) => d.status === "oczekuje" || d.status === "w_trakcie") ?? null;
  const failedDeletion = deletions.find((d) => d.status === "blad") ?? null;

  const queueDeletion = useMutation({
    mutationFn: async () =>
      await api.requestMessageDelete({
        messageRef: elaRefOf(message),
        sender: message.sender,
        subject: message.subject,
        date: message.date,
      }),
    onSuccess: () => {
      setConfirmDelete(false);
      setDeleteError("");
      setJustDeleted(true);
      invalidatePanel(queryClient);
    },
    onError: () => setDeleteError("Nie udało się zapisać usunięcia. Spróbuj ponownie."),
  });

  // While a deletion is pending, poll so the message moves to the Kosz
  // on its own once the deletion is confirmed.
  useEffect(() => {
    if (!pendingDeletion) return;
    const timer = setInterval(() => {
      invalidatePanel(queryClient);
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
          ) : pendingRequest || requestBody.isPending ? (
            <p role="status" className="flex items-center gap-2.5 text-sm text-[var(--dim)]">
              <Loader2 size={18} className="animate-spin text-[var(--accent)]" aria-hidden />
              {pendingRequest?.status === "w_trakcie" ? "Pobieram treść…" : "W kolejce…"}
            </p>
          ) : failedRequest ? (
            <div>
              <p className="text-sm text-[var(--warn)]">Nie udało się pobrać treści tej wiadomości.</p>
              <button
                type="button"
                onClick={() => requestBody.mutate()}
                disabled={requestBody.isPending}
                className={`mt-3 flex items-center gap-2 rounded-full ${CHIP} px-4 text-sm font-medium disabled:opacity-60`}
              >
                <RefreshCw size={15} aria-hidden />
                Spróbuj ponownie
              </button>
            </div>
          ) : (
            <div>
              <p className="text-sm text-[var(--dim)]">Treść nie została jeszcze pobrana.</p>
              <button
                type="button"
                aria-label="Odśwież — pobierz treść tej wiadomości"
                onClick={() => requestBody.mutate()}
                disabled={requestBody.isPending}
                className="mt-3 flex items-center gap-2 rounded-full bg-[var(--accent)] px-4 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-60"
              >
                <RefreshCw size={15} aria-hidden />
                Odśwież
              </button>
            </div>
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
                  : "Usuwanie…"}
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
                    {pendingDeletion?.status === "w_trakcie" || justDeleted ? "Usuwanie…" : "W kolejce…"}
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
                    {...FIELDS.createReplyDraft.body}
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
    if (type.includes("odwołan") || type.includes("odwolan")) return { kind: "cancelled", label: "Odwołana" };
    if (CHANGE_LABELS[type]) return { kind: "change", label: CHANGE_LABELS[type] };
    // Ela's snapshots carry the Polish phrases ("zastępstwo", "zmiana
    // sali", …) instead of the underscore keys above.
    if (type.includes("zast")) return { kind: "change", label: "Zastępstwo" };
    if (type.includes("sal")) return { kind: "change", label: "Zmiana sali" };
    if (type.includes("przen")) return { kind: "change", label: "Przeniesienie" };
    if (type.includes("nauczyciel")) return { kind: "change", label: "Zmiana nauczyciela" };
    if (type.includes("przedmiot")) return { kind: "change", label: "Zmiana przedmiotu" };
    return { kind: "change", label: "Zmiana" };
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
// today in a filled blue circle, optional dots under a day (e.g. one
// per event kind that day, in the colours of the matching badges) and
// an optional violet ⇅ marker under the dots for days with lesson
// substitutions/changes.
function WeekStrip({
  anchor,
  selectedDay,
  onSelect,
  onPrevWeek,
  onNextWeek,
  dotsForDay,
  subForDay,
  dayNote,
}: {
  anchor: Date;
  selectedDay: Date;
  onSelect: (day: Date) => void;
  onPrevWeek: () => void;
  onNextWeek: () => void;
  dotsForDay?: (day: Date) => string[];
  subForDay?: (day: Date) => boolean;
  dayNote?: (day: Date) => string | null;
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
          const hasSub = subForDay ? subForDay(day) : false;
          const note = dayNote ? dayNote(day) : null;
          const label = new Intl.DateTimeFormat("pl-PL", { weekday: "long", day: "numeric", month: "long" }).format(day);
          return (
            <button
              key={day.toISOString()}
              type="button"
              aria-pressed={active}
              aria-label={note ? `${label}, ${note}` : label}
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
                    key={`${color}-${di}`}
                    className="h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: color }}
                  />
                ))}
              </span>
              {subForDay ? (
                <span
                  aria-hidden
                  className="flex h-3 items-center justify-center text-[11px] font-bold leading-none"
                  style={{ color: "var(--violet)" }}
                >
                  {hasSub ? "⇅" : ""}
                </span>
              ) : null}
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

// The subject average shown on the plan and in Oceny: the value
// eduVulcan itself displays for the subject, stored in the snapshot by
// the fetch (subjectAverages). The panel NEVER computes an average from
// the grades — a locally computed mean does not match eduVulcan's, so a
// subject without a stored eduVulcan average simply shows no average.
function reportedAverages(list: { subject: string; average: string }[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const a of list) {
    if (a.average.trim() !== "") out.set(a.subject, a.average);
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

// Tasks/tests pinned to one calendar day, shown in the plan when the
// day is tapped — also (especially) when the timetable for that day
// has not been published yet, so a kartkówka/sprawdzian announced for
// next week is already visible on its day.
function DayTasksList({ tasks }: { tasks: TaskItem[] }) {
  return (
    <div className="flex flex-col gap-3">
      {tasks.map((t, i) => {
        const meta = taskKindMeta(t.kind);
        return (
          <article key={`${t.date}-${t.subject}-${i}`} className={`${CARD} px-4 py-3`}>
            <span className="text-xs font-bold tracking-wide" style={{ color: meta.color }}>
              {meta.label}
            </span>
            <p className="mt-1.5 text-sm font-semibold">{t.subject}</p>
            {t.description ? <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">{t.description}</p> : null}
          </article>
        );
      })}
    </div>
  );
}

function PlanSection({ plan, averages, tasks }: { plan: PlanDay[]; averages: Map<string, string>; tasks: TaskItem[] }) {
  const [view, setView] = useState<"plan" | "zastepstwa">("plan");
  const [weekOffset, setWeekOffset] = useState(0);
  const [selectedDay, setSelectedDay] = useState<Date | null>(null);
  const [fallbackIndex, setFallbackIndex] = useState(0);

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

  // Dots under a day in the week strip: one dot per test kind due that
  // day, in the same colours as the lesson badges (sprawdzian —
  // var(--warn), kartkówka — var(--amber)). Lesson substitutions and
  // other plan changes are marked separately, with the violet ⇅ glyph
  // under the dots (see subForDay), not with a dot.
  const dotsForDay = (day: Date): string[] => {
    const dots: string[] = [];
    const dayTasks = tasksByDate.get(dateKeyOf(day)) ?? [];
    if (dayTasks.some((t) => t.kind.toLowerCase().includes("sprawdzian"))) dots.push(taskBadgeMeta("sprawdzian").color);
    if (dayTasks.some((t) => t.kind.toLowerCase().includes("kartk"))) dots.push(taskBadgeMeta("kartkówka").color);
    return dots;
  };

  const subForDay = (day: Date): boolean => {
    const pd = datedPlan.find((x) => x.date !== null && sameDay(x.date, day))?.day;
    return pd ? pd.lessons.some(isChangedLesson) : false;
  };

  const dayNote = (day: Date): string | null => {
    const dayTasks = tasksByDate.get(dateKeyOf(day)) ?? [];
    const parts: string[] = [];
    if (dayTasks.some((t) => t.kind.toLowerCase().includes("sprawdzian"))) parts.push("sprawdzian");
    if (dayTasks.some((t) => t.kind.toLowerCase().includes("kartk"))) parts.push("kartkówka");
    if (subForDay(day)) parts.push("zastępstwo lub zmiana w planie");
    return parts.length > 0 ? parts.join(", ") : null;
  };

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
        subForDay={subForDay}
        dayNote={dayNote}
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
          <PlanLessonList lessons={activePlanDay.lessons} averages={averages} activeDay={activeDay} tasks={tasksByDate.get(dateKeyOf(activeDay)) ?? []} />
          {(() => {
            // Tests for this day whose subject is not among the day's
            // lessons get no lesson badge — list them under the plan so
            // tapping the day always shows its kartkówka/sprawdzian.
            const unmatched = (tasksByDate.get(dateKeyOf(activeDay)) ?? []).filter(
              (t) =>
                !activePlanDay.lessons.some(
                  (l) => l.subject.trim().toLowerCase() === t.subject.trim().toLowerCase(),
                ),
            );
            return unmatched.length > 0 ? <DayTasksList tasks={unmatched} /> : null;
          })()}
        </>
      ) : (tasksByDate.get(dateKeyOf(activeDay)) ?? []).length > 0 ? (
        // No timetable for this day yet (e.g. a day in next week), but
        // a kartkówka/sprawdzian is already announced for it — show it
        // here, on its day, instead of an empty plan.
        <div className="flex flex-col gap-3">
          <p className="text-sm text-[var(--dim)]">Plan lekcji na ten dzień nie jest jeszcze dostępny.</p>
          <DayTasksList tasks={tasksByDate.get(dateKeyOf(activeDay)) ?? []} />
        </div>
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

// Colour of the subject-average badge on the plan, by value: the
// 1–6 scale uses the same tones as grade chips; percentage averages
// (values above 6) are banded on the 0–100 scale.
function avgTone(avg: string): string {
  const n = Number(avg.replace(",", "."));
  if (!Number.isFinite(n)) return "var(--accent)";
  if (n > 6) {
    if (n >= 75) return "var(--mint)";
    if (n >= 50) return "var(--accent)";
    if (n >= 30) return "var(--amber)";
    return "var(--warn)";
  }
  if (n >= 4.5) return "var(--mint)";
  if (n >= 3.5) return "var(--accent)";
  if (n >= 2.5) return "var(--amber)";
  return "var(--warn)";
}

// Lesson rows like in the original eduVulcan app: blue "1." number,
// subject, "HH:mm-HH:mm, sala X" under it, the subject's grade average
// as a coloured badge pinned to the row's right edge (fixed width, so
// the badges line up in one vertical column), and the lesson happening
// right now highlighted blue full-width.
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
            {avg !== undefined ? (
              <span
                aria-label={`Średnia ${avg}`}
                className="flex h-8 w-14 shrink-0 items-center justify-center self-center whitespace-nowrap rounded px-1 text-center text-sm font-bold leading-none text-[#0b1424]"
                style={{ backgroundColor: avgTone(avg) }}
              >
                {avg}
              </span>
            ) : null}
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

// A stat whose value is a slash-joined run of numbers (e.g. "331 / 11 / 92 /
// 1 / 2") and whose label carries the matching slash-joined category names
// (e.g. "Semestr 1: obecności / nieobecności / …") is a semester breakdown:
// render it as labelled rows instead of one unreadable string of numbers.
type StatBreakdown = { title: string; rows: { label: string; value: string }[] };

function parseBreakdown(s: { label: string; value: string }): StatBreakdown | null {
  const values = s.value.split("/").map((v) => v.trim());
  if (values.length < 2 || values.some((v) => !/^\d+$/.test(v))) return null;
  const colon = s.label.indexOf(":");
  const title = colon >= 0 ? s.label.slice(0, colon).trim() : "";
  const names = (colon >= 0 ? s.label.slice(colon + 1) : s.label)
    .split("/")
    .map((n) => n.trim())
    .filter(Boolean);
  if (names.length !== values.length) return null;
  return {
    title,
    rows: names.map((name, i) => ({
      label: name.charAt(0).toUpperCase() + name.slice(1),
      value: values[i] ?? "",
    })),
  };
}

function breakdownColor(label: string): string {
  const l = label.toLowerCase();
  if (l.startsWith("obecno")) return "var(--mint)";
  if (l.startsWith("nieobecno")) return "var(--warn)";
  if (l.startsWith("usprawiedliw")) return "var(--amber)";
  if (l.startsWith("spóźn") || l.startsWith("spozn")) return "var(--violet)";
  if (l.startsWith("zwoln")) return "var(--teal)";
  return "var(--accent)";
}

function StatsGrid({ stats, bare }: { stats: Snapshot["attendance"]["stats"]; bare?: boolean }) {
  const inner = (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
      {stats.map((s) => {
        const breakdown = parseBreakdown(s);
        if (breakdown) {
          return (
            <div key={s.label} className="col-span-2 overflow-hidden rounded-xl bg-[var(--surface-soft)] sm:col-span-3">
              {breakdown.title ? (
                <p className="px-4 pt-3 text-sm font-semibold text-[var(--dim)]">{breakdown.title}</p>
              ) : null}
              <ul className="divide-y divide-[var(--border)] px-4">
                {breakdown.rows.map((r) => (
                  <li key={r.label} className="flex items-center gap-3 py-2.5">
                    <span
                      aria-hidden
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: breakdownColor(r.label) }}
                    />
                    <span className="min-w-0 flex-1 text-sm">{r.label}</span>
                    <span
                      className="text-xl font-bold tabular-nums"
                      style={{ color: breakdownColor(r.label) }}
                    >
                      {r.value}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          );
        }
        return (
          <div key={s.label} className={`rounded-xl ${CHIP} px-3.5 py-3`}>
            <p className="text-xl font-semibold tabular-nums" style={{ color: percentColor(s.value) }}>
              {s.value}
            </p>
            <p className="mt-0.5 text-xs text-[var(--dim)]">{s.label}</p>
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
      await api.createExcuseRequest({
        // Ela's queue stores one date text: a picked range is kept as
        // "od – do", a single day as the day itself.
        date:
          dateTo.trim() && dateTo.trim() !== dateFrom.trim()
            ? `${dateFrom.trim()} – ${dateTo.trim()}`
            : dateFrom.trim(),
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
      invalidatePanel(queryClient);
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
              {...FIELDS.createExcuseRequest.lessons}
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
              {...FIELDS.createExcuseRequest.reason}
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
              Zapisano usprawiedliwienie — czeka w kolejce na wysyłkę i Twoje potwierdzenie.
            </p>
          ) : null}
          <div className="mt-4 flex items-center justify-between gap-3">
            <p className="text-xs leading-relaxed text-[var(--dim)]">
              Usprawiedliwienie trafi do kolejki. Złożenie go w eduVulcan nastąpi dopiero po Twoim potwierdzeniu.
            </p>
            <button
              type="submit"
              disabled={queueExcuse.isPending}
              className="flex shrink-0 items-center gap-2 rounded-full bg-[var(--accent)] px-4 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-60"
            >
              <Send size={15} aria-hidden />
              {queueExcuse.isPending ? "Zapisuję…" : "Zapisz do kolejki"}
            </button>
          </div>
        </form>
      </section>

      {excuses.length > 0 ? (
        <section aria-label="Usprawiedliwienia w kolejce" className={`${CARD} overflow-hidden`}>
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
                  <StatusChip status={e.status} />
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

// Entries that are not real scale grades: "np" (nieprzygotowanie),
// "0" (zero) and "x" are markers eduVulcan records in the grade column,
// not marks on the 1–6 scale. Used only to colour grade chips — subject
// averages are never computed here; they come from eduVulcan itself.
const NON_COUNTING_GRADES = new Set(["np", "nieprzygotowanie", "0", "zero", "x"]);

function countsTowardAverage(grade: string): boolean {
  const t = grade.trim().toLowerCase().replace(/\.$/, "");
  return t !== "" && !NON_COUNTING_GRADES.has(t);
}

function gradeValue(grade: string): number | null {
  if (!countsTowardAverage(grade)) return null;
  // Anchored: a multi-digit points score like "60" is not a scale grade.
  const m = /^([1-6])\s*([+-])?\s*$/.exec(grade.trim());
  if (!m) return null;
  const base = Number(m[1]);
  if (m[2] === "+") return base + 0.5;
  if (m[2] === "-") return base - 0.25;
  return base;
}

function gradeTone(grade: string): string {
  const n = gradeValue(grade);
  if (n === null) return "var(--dim)";
  if (n >= 4.5) return "var(--mint)";
  if (n >= 3.5) return "var(--accent)";
  if (n >= 2.5) return "var(--amber)";
  return "var(--warn)";
}

function GradesSection({
  grades,
  averages,
  fetchedAt,
}: {
  grades: Grade[];
  averages: Map<string, string>;
  fetchedAt: string | null;
}) {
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
        // The average is eduVulcan's own value for the subject, shown
        // verbatim — never a mean computed here from the grades.
        const avg = averages.get(subject) ?? null;
        return (
          <div key={subject} className={`${CARD} overflow-hidden`}>
            <div className="flex items-baseline justify-between gap-3 bg-[var(--surface-soft)] px-4 py-2.5">
              <h3 className="text-sm font-semibold">{subject}</h3>
              {avg !== null ? (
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
                      style={{ backgroundColor: isNew(g) ? "var(--green)" : gradeTone(g.grade) }}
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
                    style={{ backgroundColor: isNew(g) ? "var(--green)" : gradeTone(g.grade) }}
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
