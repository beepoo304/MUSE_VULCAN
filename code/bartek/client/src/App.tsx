import { useMemo, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import {
  ArrowLeft,
  Clock3,
  DoorOpen,
  LogIn,
  Mail,
  MailOpen,
  RefreshCw,
  Reply,
  Send,
  Trash2,
} from "lucide-react";
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";

const FIELDS = actionFields<typeof Actions>();

type Snapshot = ApiResponse<typeof api, "getSnapshot">;
type AttendanceEntry = Snapshot["attendance"][number];
type Message = Snapshot["messages"][number];
type OutboxData = ApiResponse<typeof api, "listOutbox">;
type ReplyDraft = OutboxData["replies"][number];
type OutboxStatus = ReplyDraft["status"];
type TrashData = ApiResponse<typeof api, "listTrash">;
type TrashItem = TrashData["messages"][number];

type Tab = "obecnosc" | "wiadomosci" | "skrzynka";
type InboxView = "odebrane" | "kosz";

const DAY_FMT = new Intl.DateTimeFormat("pl-PL", { weekday: "long", day: "numeric", month: "long" });
const DAY_SHORT_FMT = new Intl.DateTimeFormat("pl-PL", { weekday: "short", day: "numeric", month: "short" });
const MSG_FMT = new Intl.DateTimeFormat("pl-PL", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
// List rows: full date with the year plus the time, so a message's age is
// obvious at a glance (fresh vs. old).
const MSG_DATE_FMT = new Intl.DateTimeFormat("pl-PL", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

// Format a stored message date; if the delivered string is not a parseable
// date, show it as delivered rather than „Invalid Date”.
function formatMsgDate(date: string): string {
  const d = new Date(date);
  return Number.isNaN(d.getTime()) ? date : MSG_DATE_FMT.format(d);
}
const MSG_FULL_FMT = new Intl.DateTimeFormat("pl-PL", {
  weekday: "long",
  day: "numeric",
  month: "long",
  hour: "2-digit",
  minute: "2-digit",
});
const FETCHED_FMT = new Intl.DateTimeFormat("pl-PL", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Europe/Warsaw",
});
// With seconds, so a just-finished refresh is visibly newer than the
// previous fetch even when both land inside the same minute.
const FETCHED_FULL_FMT = new Intl.DateTimeFormat("pl-PL", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  timeZone: "Europe/Warsaw",
});

function parseDay(date: string): Date {
  return new Date(`${date}T00:00:00`);
}

function todayKey(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function capitalize(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

function messageRef(m: Message): string {
  return `${m.sender}|${m.subject}|${m.date}`;
}

export function App() {
  const [tab, setTab] = useState<Tab>("obecnosc");
  const [inboxView, setInboxView] = useState<InboxView>("odebrane");
  const [openRef, setOpenRef] = useState<string | null>(null);
  const snapshot = useQuery({
    queryKey: ["snapshot"],
    queryFn: () => api.getSnapshot({}),
    // Keep the previous snapshot on screen during every background
    // refetch (the 5 s polling below): the view never blanks, unmounts
    // or loses the open tab/scroll position while new data loads — it
    // just swaps content in place when the save lands.
    placeholderData: keepPreviousData,
    // While an immediate refresh task is running (it brings the
    // headers-only list and the entry/exit register) or a message body
    // fetch is still outstanding, poll every few seconds so fresh
    // content appears on its own — the view updates itself as soon as
    // the task saves the snapshot.
    refetchInterval: (query) => {
      const d = query.state.data;
      if (!d) return false;
      // Poll for the whole life of a pending refresh — however long the
      // fetch legitimately takes — so one click fetches and the view
      // finishes updating on its own, with no retry click needed. (The
      // panel used to stop polling once a refresh was flagged stale,
      // which left the spinner hanging even after the data had landed.)
      if (d.refreshPending) return 5000;
      // A refresh the code closed as „częściowo” at the 90 s fetch limit
      // can still be completed by its task's late full save — keep
      // polling briefly so that save lands in the view on its own.
      if (
        d.refreshStatus === "częściowo" &&
        d.refreshFinishedAt &&
        Date.now() - new Date(d.refreshFinishedAt).getTime() < 120_000
      ) {
        return 5000;
      }
      return d.messages.some(
        (m) => !m.body && (m.bodyStatus === "oczekuje" || m.bodyStatus === "w trakcie"),
      )
        ? 5000
        : false;
    },
  });
  const outbox = useQuery({
    queryKey: ["outbox"],
    queryFn: () => api.listOutbox({}),
    placeholderData: keepPreviousData,
    // While a reply is on its way (its send task started the moment
    // „Wyślij” was clicked), poll every few seconds so its status flips
    // to „Wysłana” on its own once the task reports it sent.
    refetchInterval: (query) =>
      query.state.data?.replies.some((r) => r.status === "oczekuje" || r.status === "w trakcie")
        ? 5000
        : false,
  });
  const trash = useQuery({
    queryKey: ["trash"],
    queryFn: () => api.listTrash({}),
    placeholderData: keepPreviousData,
    // While a deletion is on its way to eduVulcan (its task started the
    // moment the message was deleted), poll every few seconds so the
    // trash status flips to „Usunięta w eduVulcan” on its own.
    refetchInterval: (query) =>
      query.state.data?.messages.some((m) => m.status === "oczekuje" || m.status === "w trakcie")
        ? 5000
        : false,
  });
  const data = snapshot.data;
  const trashMessages = trash.data?.messages ?? [];
  const replies = outbox.data?.replies ?? [];
  const pendingReplies = replies.filter(
    (r) => r.status === "oczekuje" || r.status === "w trakcie",
  ).length;

  const messages = useMemo(() => {
    if (!data) return [];
    return [...data.messages].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  }, [data]);

  const openMessage = openRef ? messages.find((m) => messageRef(m) === openRef) : undefined;
  const today = data?.attendance.find((a) => a.date === todayKey());

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto w-full max-w-xl px-5 pb-10">
        <header className="pt-6 pb-2">
          <h1 className="font-[family-name:var(--font-display)] text-3xl font-bold tracking-tight">Bartek</h1>
          <p className="mt-1 text-sm text-[var(--dim)]">
            Przedszkole
            {data?.hasSnapshot && data.fetchedAt
              ? ` · ostatnia aktualizacja: ${FETCHED_FMT.format(new Date(data.fetchedAt))}`
              : ""}
          </p>
        </header>

        {snapshot.isPending && !data && <p className="py-10 text-center text-sm text-[var(--dim)]">Ładowanie…</p>}

        {snapshot.isError && (
          <div className="mt-6 rounded-[var(--radius)] bg-[var(--surface)] p-5">
            <p className="text-base font-medium">Nie udało się wczytać danych.</p>
            <p className="mt-1 text-sm text-[var(--dim)]">Spróbuj ponownie za chwilę.</p>
            <button
              type="button"
              onClick={() => snapshot.refetch()}
              className="mt-4 rounded-full bg-[var(--accent)] px-5 py-2 text-sm font-semibold text-[var(--on-accent)]"
            >
              Odśwież
            </button>
          </div>
        )}

        {data && !data.hasSnapshot && (
          <div className="mt-6 rounded-[var(--radius)] bg-[var(--surface)] p-6 text-center">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-[var(--surface-soft)]">
              <LogIn className="h-7 w-7 text-[var(--accent)]" aria-hidden />
            </div>
            <p className="mt-4 font-[family-name:var(--font-display)] text-lg font-semibold">
              Wymagane zalogowanie do eduVulcan
            </p>
            <p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-[var(--dim)]">
              Ten panel pokazuje dane z dziennika eduVulcan. Nie ma jeszcze żadnych pobranych danych — pojawią się
              tutaj po pierwszym sprawdzeniu, gdy opiekun będzie zalogowany do eduVulcan.
            </p>
          </div>
        )}

        {data?.hasSnapshot && (
          <>
            <TodayCard entry={today} />

            <div
              role="tablist"
              aria-label="Sekcje panelu"
              className="mt-6 grid grid-cols-3 gap-1 rounded-full bg-[var(--surface-soft)] p-1"
            >
              <button
                type="button"
                role="tab"
                aria-selected={tab === "obecnosc"}
                onClick={() => setTab("obecnosc")}
                className={`rounded-full px-3 py-2 text-sm font-semibold transition-colors ${
                  tab === "obecnosc"
                    ? "bg-[var(--surface)] text-[var(--text)] shadow-sm"
                    : "text-[var(--dim)]"
                }`}
              >
                Wejście / Wyjście
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "wiadomosci"}
                onClick={() => setTab("wiadomosci")}
                className={`relative rounded-full px-3 py-2 text-sm font-semibold transition-colors ${
                  tab === "wiadomosci"
                    ? "bg-[var(--surface)] text-[var(--text)] shadow-sm"
                    : "text-[var(--dim)]"
                }`}
              >
                Wiadomości
                {data.unreadCount > 0 && (
                  <span className="ml-2 inline-flex min-w-5 items-center justify-center rounded-full bg-[var(--warn)] px-1.5 py-0.5 text-xs font-bold text-white">
                    {data.unreadCount}
                  </span>
                )}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "skrzynka"}
                onClick={() => setTab("skrzynka")}
                className={`relative rounded-full px-3 py-2 text-sm font-semibold transition-colors ${
                  tab === "skrzynka"
                    ? "bg-[var(--surface)] text-[var(--text)] shadow-sm"
                    : "text-[var(--dim)]"
                }`}
              >
                Nadawcza
                {pendingReplies > 0 && (
                  <span
                    aria-label={`${pendingReplies} oczekujących w skrzynce nadawczej`}
                    className="ml-2 inline-flex min-w-5 items-center justify-center rounded-full bg-[var(--warn)] px-1.5 py-0.5 text-xs font-bold text-white"
                  >
                    {pendingReplies}
                  </span>
                )}
              </button>
            </div>

            {tab === "obecnosc" && <AttendanceList entries={data.attendance} />}
            {tab === "wiadomosci" &&
              (openMessage ? (
                <MessageDetail
                  message={openMessage}
                  replies={replies.filter((r) => r.messageRef === openRef)}
                  onBack={() => setOpenRef(null)}
                />
              ) : (
                <>
                  <div
                    role="tablist"
                    aria-label="Skrzynka odbiorcza i kosz"
                    className="mt-4 grid grid-cols-2 gap-1 rounded-full bg-[var(--surface-soft)] p-1"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={inboxView === "odebrane"}
                      onClick={() => setInboxView("odebrane")}
                      className={`rounded-full px-3 py-1.5 text-sm font-semibold transition-colors ${
                        inboxView === "odebrane"
                          ? "bg-[var(--surface)] text-[var(--text)] shadow-sm"
                          : "text-[var(--dim)]"
                      }`}
                    >
                      Odebrane
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={inboxView === "kosz"}
                      onClick={() => setInboxView("kosz")}
                      className={`rounded-full px-3 py-1.5 text-sm font-semibold transition-colors ${
                        inboxView === "kosz"
                          ? "bg-[var(--surface)] text-[var(--text)] shadow-sm"
                          : "text-[var(--dim)]"
                      }`}
                    >
                      Kosz
                      {trashMessages.length > 0 && (
                        <span className="ml-2 inline-flex min-w-5 items-center justify-center rounded-full bg-[var(--surface-soft)] px-1.5 py-0.5 text-xs font-bold text-[var(--dim)]">
                          {trashMessages.length}
                        </span>
                      )}
                    </button>
                  </div>
                  {inboxView === "odebrane" ? (
                    <>
                      <InboxRefresh
                        pending={data.refreshPending}
                        phase={data.refreshPhase}
                        stale={data.refreshStale}
                        fetchedAt={data.fetchedAt}
                        refreshStatus={data.refreshStatus}
                        timings={data.refreshTimings}
                      />
                      <MessageList messages={messages} onOpen={(m) => setOpenRef(messageRef(m))} />
                    </>
                  ) : (
                    <TrashList messages={trashMessages} isPending={trash.isPending} />
                  )}
                </>
              ))}
            {tab === "skrzynka" && <Outbox replies={replies} isPending={outbox.isPending} />}
          </>
        )}
      </main>
    </div>
  );
}

function TodayCard({ entry }: { entry: AttendanceEntry | undefined }) {
  return (
    <section aria-label="Dzisiaj" className="mt-4 rounded-[var(--radius)] bg-[var(--accent)] p-5 text-[var(--on-accent)]">
      <p className="text-sm font-medium opacity-80">Dzisiaj · {capitalize(DAY_FMT.format(new Date()))}</p>
      {entry ? (
        <>
          <div className="mt-3 grid grid-cols-2 gap-4">
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide opacity-80">
                <DoorOpen className="h-3.5 w-3.5" aria-hidden /> Wejście
              </p>
              <p className="font-[family-name:var(--font-display)] text-4xl font-bold tabular-nums">
                {entry.entryTime ?? "—"}
              </p>
            </div>
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide opacity-80">
                <Clock3 className="h-3.5 w-3.5" aria-hidden /> Wyjście
              </p>
              <p className="font-[family-name:var(--font-display)] text-4xl font-bold tabular-nums">
                {entry.exitTime ?? "—"}
              </p>
            </div>
          </div>
          <p className="mt-3 inline-block max-w-full rounded-full bg-black/10 px-3 py-1 text-sm font-semibold break-words">
            {capitalize(entry.status)}
          </p>
        </>
      ) : (
        <p className="mt-3 text-base font-medium">Brak wpisu na dziś w ostatnich pobranych danych.</p>
      )}
      {entry?.note && <p className="mt-3 text-sm opacity-85">{entry.note}</p>}
    </section>
  );
}

function AttendanceList({ entries }: { entries: AttendanceEntry[] }) {
  if (entries.length === 0) {
    return (
      <p className="py-8 text-center text-sm text-[var(--dim)]">
        Brak wpisów wejścia i wyjścia w pobranych danych.
      </p>
    );
  }
  return (
    <ul className="mt-4 space-y-2">
      {entries.map((e) => (
        <li
          key={e.date}
          className="flex items-center gap-4 rounded-[var(--radius)] bg-[var(--surface)] px-4 py-3"
        >
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold">{capitalize(DAY_SHORT_FMT.format(parseDay(e.date)))}</p>
            <p className="text-xs text-[var(--dim)]">
              {capitalize(e.status)}
              {e.note ? ` · ${e.note}` : ""}
            </p>
          </div>
          <div className="text-right">
            <p className="text-sm font-semibold tabular-nums">
              {e.entryTime ?? "—"} <span className="font-normal text-[var(--dim)]">→</span> {e.exitTime ?? "—"}
            </p>
            <p className="text-xs text-[var(--dim)]">wejście → wyjście</p>
          </div>
        </li>
      ))}
    </ul>
  );
}

type RefreshStatus = Snapshot["refreshStatus"];
type RefreshTimings = NonNullable<Snapshot["refreshTimings"]>;

// One measured stage duration, compact: "3 s", "1 min 5 s", "0,4 s".
function fmtDur(ms: number): string {
  const totalSec = ms / 1000;
  if (totalSec < 10) return `${totalSec.toFixed(1).replace(".", ",")} s`;
  const s = Math.round(totalSec);
  if (s < 60) return `${s} s`;
  return `${Math.floor(s / 60)} min ${s % 60} s`;
}

// The refresh status as ONE line: last fetch time, the outcome of the
// latest refresh and its measured stage times (kolejka / pobieranie /
// zapis / łącznie), all computed server-side from the request's stage
// timestamps. While a refresh runs, the same line shows its phase and
// how long it has been going.
function refreshStatusLine({
  pending,
  phase,
  stale,
  fetchedAt,
  refreshStatus,
  timings,
}: {
  pending: boolean;
  phase: "kolejka" | "pobieranie" | null;
  stale: boolean;
  fetchedAt: string | null;
  refreshStatus: RefreshStatus;
  timings: RefreshTimings | null;
}): string {
  if (pending && timings) {
    if (stale) return "Poprzednie pobieranie się zawiesiło — kliknij „Ponów”.";
    return phase === "kolejka"
      ? `W kolejce · trwa ${fmtDur(timings.totalMs)}`
      : `Pobieram z eduVulcan… · trwa ${fmtDur(timings.totalMs)}`;
  }
  const parts: string[] = [];
  if (fetchedAt) {
    parts.push(`Ostatnie pobranie: ${FETCHED_FULL_FMT.format(new Date(fetchedAt))}`);
  } else {
    parts.push("Nie pobrano jeszcze żadnych danych");
  }
  if (refreshStatus === "wykonane") parts.push("odświeżono");
  else if (refreshStatus === "częściowo") parts.push("zakończono częściowo (limit 90 s)");
  else if (refreshStatus === "błąd") parts.push("ostatnie odświeżenie: błąd");
  if (timings) {
    const stages: string[] = [];
    if (timings.queueMs !== null) stages.push(`kolejka ${fmtDur(timings.queueMs)}`);
    if (timings.fetchMs !== null) stages.push(`pobieranie ${fmtDur(timings.fetchMs)}`);
    if (timings.saveMs !== null) stages.push(`zapis ${fmtDur(timings.saveMs)}`);
    parts.push(`łącznie ${fmtDur(timings.totalMs)}${stages.length ? ` (${stages.join(" · ")})` : ""}`);
  }
  return parts.join(" · ");
}

function InboxRefresh({
  pending,
  phase,
  stale,
  fetchedAt,
  refreshStatus,
  timings,
}: {
  pending: boolean;
  phase: "kolejka" | "pobieranie" | null;
  stale: boolean;
  fetchedAt: string | null;
  refreshStatus: RefreshStatus;
  timings: RefreshTimings | null;
}) {
  const queryClient = useQueryClient();
  const [error, setError] = useState("");
  const requestRefresh = useMutation({
    mutationFn: async () => await api.requestRefresh({}),
    onSuccess: () => {
      setError("");
      queryClient.invalidateQueries({ queryKey: ["snapshot"] });
    },
    onError: (err) => {
      setError(
        err instanceof Error ? err.message : "Nie udało się zamówić odświeżenia. Spróbuj ponownie.",
      );
    },
  });
  // The button is blocked only by its own click in flight — never by a
  // pending refresh. While one is running it stays clickable (a click
  // restarts it single-flight), and once the refresh is stale (hung) it
  // becomes an explicit „Ponów”: the server then drops the stuck request
  // and starts a fresh one.
  const fetching = pending && !stale;
  const sending = requestRefresh.isPending;
  const line = refreshStatusLine({ pending, phase, stale, fetchedAt, refreshStatus, timings });
  return (
    <div className="mt-4">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => requestRefresh.mutate()}
          disabled={sending}
          className="inline-flex items-center gap-2 rounded-full bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-60"
        >
          <RefreshCw className={`h-4 w-4 ${fetching || sending ? "animate-spin" : ""}`} aria-hidden />
          {pending ? "Ponów" : "Odśwież"}
        </button>
        {/* Fixed two-line height: the status text changes as a refresh
            progresses (queue → fetching → done, with growing durations),
            and a line that grows/shrinks would shove the whole list up
            and down — the visible „blink” during polling. The reserved
            height keeps everything below perfectly still. */}
        <p
          className={`flex min-h-10 min-w-0 flex-1 items-center text-sm ${stale || refreshStatus === "błąd" ? "font-medium text-[var(--warn)]" : "text-[var(--dim)]"}`}
          role="status"
        >
          {line}
        </p>
      </div>
      {error && <p className="mt-2 text-sm text-[var(--coral)]">{error}</p>}
    </div>
  );
}
function MessageList({ messages, onOpen }: { messages: Message[]; onOpen: (m: Message) => void }) {
  if (messages.length === 0) {
    return <p className="py-8 text-center text-sm text-[var(--dim)]">Brak wiadomości w pobranych danych.</p>;
  }
  return (
    <ul className="mt-4 space-y-2">
      {messages.map((m) => (
        <li key={messageRef(m)}>
          <button
            type="button"
            onClick={() => onOpen(m)}
            aria-label={`Otwórz wiadomość: ${m.subject}`}
            className="w-full rounded-[var(--radius)] bg-[var(--surface)] px-4 py-3 text-left"
          >
            <div className="flex items-start gap-3">
              <span
                className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${
                  m.read ? "bg-[var(--surface-soft)] text-[var(--dim)]" : "bg-[var(--warn)]/15 text-[var(--warn)]"
                }`}
              >
                {m.read ? <MailOpen className="h-4.5 w-4.5" aria-hidden /> : <Mail className="h-4.5 w-4.5" aria-hidden />}
              </span>
              <div className="min-w-0 flex-1">
                <p className={`truncate text-sm ${m.read ? "font-medium" : "font-bold"}`}>{m.subject}</p>
                <p className="mt-0.5 truncate text-xs text-[var(--dim)]">{m.sender}</p>
                <div className="mt-0.5 flex items-center gap-2 text-xs text-[var(--dim)]">
                  <span className="shrink-0 font-medium tabular-nums">{formatMsgDate(m.date)}</span>
                  {!m.read && <span className="shrink-0 font-semibold text-[var(--warn)]">nieprzeczytana</span>}
                </div>
              </div>
            </div>
          </button>
        </li>
      ))}
    </ul>
  );
}

function DeletionStatusChip({ status }: { status: TrashItem["status"] }) {
  const color =
    status === "wykonane" ? "var(--good)" : status === "błąd" ? "var(--coral)" : "var(--warn)";
  const label =
    status === "wykonane"
      ? "Usunięta w eduVulcan"
      : status === "błąd"
        ? "Nie udało się usunąć w eduVulcan"
        : status === "w trakcie"
          ? "Usuwanie w eduVulcan…"
          : "W kolejce do usunięcia";
  return (
    <span
      className="inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-semibold"
      style={{ color, backgroundColor: "var(--bg)" }}
    >
      {label}
    </span>
  );
}

function TrashList({ messages, isPending }: { messages: TrashItem[]; isPending: boolean }) {
  const [openId, setOpenId] = useState<number | null>(null);
  // Loading text only on the very first load — during the background
  // polling the previous list stays on screen (keepPreviousData).
  if (isPending && messages.length === 0) {
    return <p className="py-8 text-center text-sm text-[var(--dim)]">Wczytuję kosz…</p>;
  }
  if (messages.length === 0) {
    return (
      <p className="py-8 text-center text-sm text-[var(--dim)]">
        Kosz jest pusty. Usunięte wiadomości trafią tutaj.
      </p>
    );
  }
  return (
    <ul className="mt-4 space-y-2">
      {messages.map((m) => {
        const open = openId === m.id;
        return (
          <li key={m.id} className="rounded-[var(--radius)] bg-[var(--surface)] px-4 py-3">
            <button
              type="button"
              onClick={() => setOpenId(open ? null : m.id)}
              aria-expanded={open}
              aria-label={`${open ? "Zamknij" : "Pokaż"} usuniętą wiadomość: ${m.subject}`}
              className="w-full text-left"
            >
              <div className="flex items-start gap-3">
                <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--surface-soft)] text-[var(--dim)]">
                  <Trash2 className="h-4.5 w-4.5" aria-hidden />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{m.subject}</p>
                  <p className="mt-0.5 truncate text-xs text-[var(--dim)]">{m.sender}</p>
                  <p className="mt-0.5 text-xs font-medium tabular-nums text-[var(--dim)]">
                    {formatMsgDate(m.date)}
                  </p>
                </div>
              </div>
            </button>
            <div className="mt-2">
              <DeletionStatusChip status={m.status} />
            </div>
            {open && (
              <div className="mt-3 border-t border-[var(--border)] pt-3">
                {m.body ? (
                  <div className="text-sm leading-relaxed whitespace-pre-wrap break-words">{m.body}</div>
                ) : (
                  <p className="text-sm text-[var(--dim)]">
                    Treść nie została pobrana, zanim wiadomość usunięto.
                  </p>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function StatusChip({ status }: { status: OutboxStatus }) {
  const color =
    status === "wysłana" ? "var(--good)" : status === "błąd" ? "var(--coral)" : "var(--warn)";
  const label =
    status === "oczekuje"
      ? "W kolejce"
      : status === "w trakcie"
        ? "Wysyłanie…"
        : status === "wysłana"
          ? "Wysłana"
          : "Błąd wysyłki";
  return (
    <span
      className="inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-semibold"
      style={{ color, backgroundColor: "var(--bg)" }}
    >
      {label}
    </span>
  );
}

function MessageDetail({
  message,
  replies,
  onBack,
}: {
  message: Message;
  replies: ReplyDraft[];
  onBack: () => void;
}) {
  const queryClient = useQueryClient();
  const [replyOpen, setReplyOpen] = useState(false);
  const [replyBody, setReplyBody] = useState("");
  const [replyError, setReplyError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [bodyError, setBodyError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  const deleteMessage = useMutation({
    mutationFn: async () =>
      await api.deleteMessage({
        sender: message.sender,
        subject: message.subject,
        date: message.date,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["snapshot"] });
      queryClient.invalidateQueries({ queryKey: ["trash"] });
      onBack();
    },
    onError: (error) => {
      setDeleteError(
        error instanceof Error ? error.message : "Nie udało się usunąć wiadomości. Spróbuj ponownie.",
      );
    },
  });

  const requestBody = useMutation({
    mutationFn: async () =>
      await api.requestMessageBody({
        sender: message.sender,
        subject: message.subject,
        date: message.date,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["snapshot"] });
      setBodyError("");
    },
    onError: (error) => {
      setBodyError(
        error instanceof Error ? error.message : "Nie udało się pobrać treści. Spróbuj ponownie.",
      );
    },
  });

  // Treść NIE pobiera się automatycznie przy otwarciu wiadomości.
  // Odświeżenie listy pobiera same nagłówki, a treść tej jednej
  // wiadomości pobiera dopiero kliknięcie ikonki odśwież w tym widoku
  // (requestMessageBody — oznacza też wiadomość jako przeczytaną).
  // Jeśli użytkownik nie kliknie, nic się nie pobiera.
  const bodyPending =
    requestBody.isPending ||
    message.bodyStatus === "oczekuje" ||
    message.bodyStatus === "w trakcie";

  const createReply = useMutation({
    mutationFn: async (body: string) =>
      await api.createReplyDraft({
        messageRef: messageRef(message),
        sender: message.sender,
        subject: message.subject,
        body,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["outbox"] });
      setReplyOpen(false);
      setReplyBody("");
      setReplyError("");
      setSaveError("");
    },
    onError: (error) => {
      setSaveError(
        error instanceof Error ? error.message : "Nie udało się wysłać odpowiedzi. Spróbuj ponownie.",
      );
    },
  });

  return (
    <section aria-label="Treść wiadomości" className="mt-4">
      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface)] px-4 py-2 text-sm font-semibold ring-1 ring-[var(--border)]"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden /> Wróć do listy
        </button>
        <button
          type="button"
          onClick={() => requestBody.mutate()}
          disabled={bodyPending || !!message.body}
          aria-label={
            message.body
              ? "Treść wiadomości jest już pobrana"
              : "Odśwież — pobierz treść tej wiadomości z eduVulcan"
          }
          title={
            message.body
              ? "Treść już pobrana"
              : "Pobierz treść tej wiadomości"
          }
          className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--surface)] text-[var(--accent)] ring-1 ring-[var(--border)] disabled:opacity-50"
        >
          <RefreshCw
            className={`h-5 w-5 ${bodyPending ? "animate-spin" : ""}`}
            aria-hidden
          />
        </button>
      </div>

      <article className="mt-3 rounded-[var(--radius)] bg-[var(--surface)] p-5">
        <h2 className="font-[family-name:var(--font-display)] text-xl font-bold break-words">{message.subject}</h2>
        <p className="mt-2 text-sm text-[var(--dim)]">
          Od: <span className="font-medium text-[var(--text)]">{message.sender}</span>
        </p>
        <p className="text-sm text-[var(--dim)]">{capitalize(MSG_FULL_FMT.format(new Date(message.date)))}</p>

        <div className="mt-4 border-t border-[var(--border)] pt-4">
          {message.body ? (
            <div className="text-sm leading-relaxed whitespace-pre-wrap break-words">{message.body}</div>
          ) : message.bodyStatus === "błąd" && !requestBody.isPending ? (
            <div>
              <p className="text-sm leading-relaxed text-[var(--dim)]">
                Nie udało się pobrać treści tej wiadomości.
              </p>
              {bodyError && <p className="mt-2 text-sm text-[var(--coral)]">{bodyError}</p>}
              <button
                type="button"
                onClick={() => requestBody.mutate()}
                disabled={requestBody.isPending}
                className="mt-3 inline-flex items-center gap-2 rounded-full bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-60"
              >
                <RefreshCw className="h-4 w-4" aria-hidden />
                Ponów pobieranie
              </button>
            </div>
          ) : message.bodyStatus === "oczekuje" ? (
            <div className="flex items-center gap-2.5 py-2" role="status">
              <Clock3 className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden />
              <p className="text-sm text-[var(--dim)]">
                W kolejce — pobieranie treści jeszcze nie ruszyło. Gdy zadanie ruszy, treść pojawi się
                tutaj sama.
              </p>
            </div>
          ) : message.bodyStatus === "w trakcie" || requestBody.isPending ? (
            <div className="flex items-center gap-2.5 py-2" role="status">
              <RefreshCw className="h-4 w-4 shrink-0 animate-spin text-[var(--accent)]" aria-hidden />
              <p className="text-sm text-[var(--dim)]">Pobieram treść z eduVulcan… pojawi się tutaj sama po zapisie.</p>
            </div>
          ) : (
            <div className="py-2">
              <p className="text-sm leading-relaxed text-[var(--dim)]">
                Treść tej wiadomości nie jest jeszcze pobrana — lista pokazuje tylko nagłówki.
              </p>
              <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
                Kliknij ikonkę odśwież u góry tego widoku, aby pobrać treść na żądanie. Jeśli nie
                chcesz, nie pobieraj — nic nie pobierze się samo.
              </p>
              {bodyError && <p className="mt-2 text-sm text-[var(--coral)]">{bodyError}</p>}
              <button
                type="button"
                onClick={() => requestBody.mutate()}
                disabled={requestBody.isPending}
                className="mt-3 inline-flex items-center gap-2 rounded-full bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-60"
              >
                <RefreshCw className="h-4 w-4" aria-hidden />
                Pobierz treść
              </button>
            </div>
          )}
        </div>

        {replies.length > 0 && (
          <ul className="mt-4 flex flex-col gap-3 border-t border-[var(--border)] pt-4">
            {replies.map((d) => (
              <li key={d.id}>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-sm font-medium">Twoja odpowiedź</span>
                  <StatusChip status={d.status} />
                </div>
                <p className="mt-1 text-sm whitespace-pre-wrap text-[var(--dim)]">{d.body}</p>
              </li>
            ))}
          </ul>
        )}

        <div className="mt-4 border-t border-[var(--border)] pt-4">
          {replyOpen ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!replyBody.trim()) {
                  setReplyError("Wpisz treść odpowiedzi.");
                  return;
                }
                setReplyError("");
                setSaveError("");
                createReply.mutate(replyBody.trim());
              }}
            >
              <label htmlFor="reply-body" className="text-sm font-medium">
                Odpowiedź do: {message.sender}
              </label>
              <textarea
                id="reply-body"
                {...FIELDS.createReplyDraft.body}
                value={replyBody}
                onChange={(e) => setReplyBody(e.target.value)}
                rows={4}
                placeholder="Treść odpowiedzi…"
                className="mt-2 w-full rounded-[var(--radius)] bg-[var(--bg)] p-3 text-sm text-[var(--text)] ring-1 ring-[var(--border)]"
              />
              {replyError && <p className="mt-1 text-sm text-[var(--coral)]">{replyError}</p>}
              {saveError && <p className="mt-1 text-sm text-[var(--coral)]">{saveError}</p>}
              <p className="mt-2 text-sm text-[var(--dim)]">
                Odpowiedź zostanie wysłana przez eduVulcan. Gdy pojawi się tam jako wysłana, status poniżej
                zmieni się na „Wysłana”.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="submit"
                  disabled={createReply.isPending}
                  className="inline-flex items-center gap-2 rounded-full bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-60"
                >
                  <Send className="h-4 w-4" aria-hidden />
                  {createReply.isPending ? "Wysyłanie…" : "Wyślij"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setReplyOpen(false);
                    setReplyBody("");
                    setReplyError("");
                    setSaveError("");
                  }}
                  className="rounded-full bg-[var(--bg)] px-4 py-2 text-sm font-medium ring-1 ring-[var(--border)]"
                >
                  Anuluj
                </button>
              </div>
            </form>
          ) : (
            <button
              type="button"
              onClick={() => {
                setReplyOpen(true);
                setReplyBody("");
                setReplyError("");
                setSaveError("");
              }}
              className="inline-flex items-center gap-2 rounded-full bg-[var(--bg)] px-4 py-2 text-sm font-semibold ring-1 ring-[var(--border)]"
            >
              <Reply className="h-4 w-4" aria-hidden /> Odpowiedz
            </button>
          )}
        </div>

        <div className="mt-4 border-t border-[var(--border)] pt-4">
          {confirmDelete ? (
            <div>
              <p className="text-sm font-medium">Usunąć tę wiadomość?</p>
              <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
                Wiadomość zniknie ze skrzynki odbiorczej i trafi do kosza w panelu, a także zostanie
                usunięta z eduVulcan.
              </p>
              {deleteError && <p className="mt-2 text-sm text-[var(--coral)]">{deleteError}</p>}
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => deleteMessage.mutate()}
                  disabled={deleteMessage.isPending}
                  className="inline-flex items-center gap-2 rounded-full bg-[var(--coral)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
                >
                  <Trash2 className="h-4 w-4" aria-hidden />
                  {deleteMessage.isPending ? "Usuwanie…" : "Tak, usuń"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setConfirmDelete(false);
                    setDeleteError("");
                  }}
                  className="rounded-full bg-[var(--bg)] px-4 py-2 text-sm font-medium ring-1 ring-[var(--border)]"
                >
                  Anuluj
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                setConfirmDelete(true);
                setDeleteError("");
              }}
              className="inline-flex items-center gap-2 rounded-full bg-[var(--bg)] px-4 py-2 text-sm font-semibold text-[var(--coral)] ring-1 ring-[var(--border)]"
            >
              <Trash2 className="h-4 w-4" aria-hidden /> Usuń wiadomość
            </button>
          )}
        </div>
      </article>
    </section>
  );
}

function Outbox({ replies, isPending }: { replies: ReplyDraft[]; isPending: boolean }) {
  const queryClient = useQueryClient();
  const [deleteError, setDeleteError] = useState("");

  const deleteReply = useMutation({
    mutationFn: async (id: number) => await api.deleteReplyDraft({ id }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["outbox"] });
      setDeleteError("");
    },
    onError: (error) => {
      setDeleteError(
        error instanceof Error ? error.message : "Nie udało się usunąć wpisu. Spróbuj ponownie.",
      );
    },
  });

  // Loading text only on the very first load — during the background
  // polling the previous list stays on screen (keepPreviousData).
  if (isPending && replies.length === 0) {
    return <p className="py-8 text-center text-sm text-[var(--dim)]">Wczytuję skrzynkę…</p>;
  }
  if (replies.length === 0) {
    return (
      <p className="py-8 text-center text-sm text-[var(--dim)]">
        Nie ma jeszcze wysłanych odpowiedzi. Odpowiedzi wysłane przyciskiem „Wyślij” z poziomu wiadomości
        pojawią się tutaj ze swoim statusem.
      </p>
    );
  }
  return (
    <div className="mt-4">
      <p className="text-sm text-[var(--dim)]">
        Status „Wysłana” oznacza, że odpowiedź pojawiła się w eduVulcan jako wysłana. Wcześniej widać
        „W kolejce”, potem „Wysyłanie…”, a przy problemie „Błąd wysyłki”.
      </p>
      {deleteError && <p className="mt-2 text-sm text-[var(--coral)]">{deleteError}</p>}
      <ul className="mt-3 space-y-2">
        {replies.map((r) => (
          <li key={r.id} className="rounded-[var(--radius)] bg-[var(--surface)] px-4 py-3">
            <div className="flex items-center justify-between gap-3">
              <span className="min-w-0 truncate text-sm font-semibold">{r.subject}</span>
              <StatusChip status={r.status} />
            </div>
            <p className="mt-0.5 text-xs text-[var(--dim)]">
              Do: {r.sender} · dodano {MSG_FMT.format(new Date(r.createdAt))}
            </p>
            <p className="mt-2 text-sm whitespace-pre-wrap">{r.body}</p>
            {r.status !== "wysłana" && (
              <button
                type="button"
                onClick={() => deleteReply.mutate(r.id)}
                disabled={deleteReply.isPending}
                className="mt-3 rounded-full bg-[var(--bg)] px-4 py-2 text-sm font-medium ring-1 ring-[var(--border)] disabled:opacity-60"
              >
                Usuń z kolejki
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
