import { useEffect, useMemo, useState, type ReactNode } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import {
  ArrowUpDown,
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Clock,
  FileCheck2,
  HeartPulse,
  KeyRound,
  Loader2,
  Mail,
  RefreshCw,
  Smile,
  Star,
  TriangleAlert,
  UserCheck,
  X,
} from "lucide-react";
import { api, type ApiResponse } from "./api";

// Układ, kolejność zakładek, wielkości czcionek, badże i statystyki są
// identyczne z panelem „Zofia osobisty" (ten sam kod widoku): Frekwencja
// pierwsza i domyślna, potem Wiadomości, Plan lekcji, Oceny i Zadania
// i sprawdziany; nagłówek „Dziennik eduVulcan · ostatnia aktualizacja:
// …”, a pod zakładkami wiersz „Pobrano: …” z przyciskiem „Odśwież” —
// ten sam status odświeżania na żądanie co w pozostałych panelach:
// pod wierszem „Pobrano” co najwyżej jedna krótka linia statusu
// („W kolejce · zgłoszono HH:MM” / „Pobieram… rozpoczęto HH:MM” /
// „Nie udało się odświeżyć”), a przycisk zmienia się w „Ponów” tylko
// po zawieszeniu lub błędzie. Badże
// zadań/sprawdzianów/kartkówek na planie lekcji, średnia ocen przy
// przedmiocie na planie i w zakładce Oceny, te same ikony i legenda
// frekwencji oraz ten sam znacznik nowych zadań. Liczba
// nieprzeczytanych wiadomości jest pokazana tylko raz — jako badż przy
// zakładce Wiadomości (bez osobnego czerwonego pola pod nagłówkiem,
// które powielałoby tę samą informację). Różnica względem panelu Zośki
// jest tylko w danych: migawka Eli po stronie serwera ma płaski
// kształt, więc adaptSnapshot mapuje ją do wspólnych kształtów widoku,
// a oceny Eli są w skali 1–6 (nie punkty).

type RawSnapshot = ApiResponse<typeof api, "getSnapshot">;

type Message = { sender: string; subject: string; date: string; read: boolean; body: string };
type Lesson = { start: string; end: string; subject: string; room: string; teacher: string };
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
// Stan pobrania treści jednej wiadomości (najnowsze żądanie dla niej):
// treść NIE jest pobierana przy odświeżaniu panelu — wyłącznie po
// kliknięciu ikony odświeżania w widoku tej wiadomości.
type BodyRequestState = {
  sender: string;
  subject: string;
  date: string;
  status: "oczekuje" | "w_trakcie" | "pobrana" | "blad";
  requestedAt: string;
  startedAt: string | null;
  stale: boolean;
};

type Snapshot = {
  hasSnapshot: boolean;
  fetchedAt: string | null;
  bodyRequests: BodyRequestState[];
  // Stan odświeżania na żądanie z serwera (jak w panelach Zośki):
  // pending, dopóki żądanie czeka (kolejka) albo się pobiera; stale po
  // 10 minutach bez startu/zakończenia (zadanie uznane za zawieszone).
  refreshPending: boolean;
  refreshStale: boolean;
  refreshRequestedAt: string | null;
  refreshStartedAt: string | null;
  refreshPhase: "brak" | "kolejka" | "pobieranie";
  // oczekuje = w kolejce, w_trakcie = pobieranie, wykonane /
  // czesciowe (zapis częściowy po limicie ~90 s) / blad.
  refreshStatus: "oczekuje" | "w_trakcie" | "wykonane" | "czesciowe" | "blad" | null;
  refreshCompletedAt: string | null;
  refreshTimings: {
    queueMs: number | null;
    fetchMs: number | null;
    saveMs: number | null;
    totalMs: number | null;
  };
  refreshPartialSections: string;
  messages: Message[];
  plan: PlanDay[];
  attendance: { stats: { label: string; value: string }[]; entries: AttendanceEntry[] };
  grades: Grade[];
  // Średnie przedmiotów wprost z dziennika eduVulcan (tekst jak w
  // dzienniku, np. „4,06"); panel ich nie liczy.
  averages: { subject: string; average: string }[];
  tasks: TaskItem[];
};

type TabId = "plan" | "oceny" | "zadania" | "wiadomosci" | "frekwencja";

// Kolejność modułów jak w panelach rodzicielskich i u Eli osobisty:
// Frekwencja pierwsza i domyślna (decyzja użytkownika), potem
// Wiadomości, Plan lekcji, Oceny, Zadania i sprawdziany.
const TABS: { id: TabId; label: string; icon: typeof Mail }[] = [
  { id: "frekwencja", label: "Frekwencja", icon: UserCheck },
  { id: "wiadomosci", label: "Wiadomości", icon: Mail },
  { id: "plan", label: "Plan lekcji", icon: CalendarDays },
  { id: "oceny", label: "Oceny", icon: Star },
  { id: "zadania", label: "Zadania i sprawdziany", icon: ClipboardList },
];

const COLORS = {
  chip: "#1B304B",
  accent: "#63B8FF",
  eduBlue: "#2E8CFF",
  attGreen: "#1FA84A",
  attRed: "#E53935",
  attGray: "#5A6B84",
  newGreen: "#2E9E4F",
  obecnosc: "#7BD88F",
  spoznienie: "#FFD166",
  nieobecnosc: "#FF8A80",
  usprawiedliwiona: "#9FC5FF",
  zwolnienie: "#C9A7FF",
  sprawdzian: "#FF8A80",
  kartkowka: "#FFD166",
  zadanie: "#80CBC4",
  // Fiolet znacznika zastępstw/zmian w kalendarzu planu (⇅ pod datą) —
  // ten sam odcień co kategoria „zwolnienie" we frekwencji.
  zastepstwo: "#C9A7FF",
  darkText: "#0B1424",
};

function formatStan(iso: string): string {
  const parts = new Intl.DateTimeFormat("pl-PL", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Europe/Warsaw",
  }).formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("day")}.${get("month")}.${get("year")} ${get("hour")}:${get("minute")}`;
}

// Sam czas „HH:MM" — do jednolinijkowych statusów odświeżania.
function formatTime(iso: string): string {
  return new Intl.DateTimeFormat("pl-PL", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Europe/Warsaw",
  }).format(new Date(iso));
}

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
  października: 9, paź: 9, paz: 9,
  listopada: 10, lis: 10,
  grudnia: 11, gru: 11,
};

// Parse an eduVulcan date string ("11.12.2026", "2026-12-11", or
// "Piątek, 11 grudnia 2026") into a local Date at midnight; null when
// the shape is unknown.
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

function unreadCount(data: Snapshot): number {
  return data.messages.filter((m) => !m.read).length;
}

// Adaptacja płaskiej migawki Eli do wspólnych kształtów widoku:
// lekcje grupowane w dni, wpisy frekwencji kind→type /
// description→detail, waga oceny liczbowa→tekst, zadania z „homework".
// Sortowanie wpisów (najnowsze pierwsze) i zadań (od najbliższych)
// działa regułą „wszystko albo nic": tylko gdy każda data się parsuje,
// inaczej zostaje kolejność z migawki.
function adaptSnapshot(raw: RawSnapshot): Snapshot {
  const plan: PlanDay[] = [];
  for (const l of raw.timetable) {
    const parsed = parseDatePrefix(l.day);
    const iso = parsed ? dateKey(parsed) : "";
    let day = plan.find((d) => (iso ? d.date === iso : d.day === l.day && d.date === ""));
    if (!day) {
      day = { day: l.day, date: iso, lessons: [] };
      plan.push(day);
    }
    day.lessons.push({
      start: l.timeFrom,
      end: l.timeTo,
      subject: l.subject,
      room: l.room,
      teacher: "",
    });
  }
  for (const d of plan) d.lessons.sort((a, b) => a.start.localeCompare(b.start));
  if (plan.length > 1 && plan.every((d) => d.date !== "")) {
    plan.sort((a, b) => a.date.localeCompare(b.date));
  }

  const entries: AttendanceEntry[] = raw.attendance.entries.map((e) => ({
    date: e.date,
    type: e.kind,
    detail: e.description,
  }));
  if (entries.length >= 2) {
    const times = entries.map((e) => parseDatePrefix(e.date)?.getTime() ?? null);
    if (times.every((t) => t !== null)) {
      const sorted = entries
        .map((e, i) => ({ e, time: times[i] ?? 0 }))
        .sort((a, b) => b.time - a.time)
        .map(({ e }) => e);
      entries.splice(0, entries.length, ...sorted);
    }
  }

  const tasks: TaskItem[] = [...raw.homework];
  if (tasks.length >= 2) {
    const times = tasks.map((t) => parseDatePrefix(t.date)?.getTime() ?? null);
    if (times.every((t) => t !== null)) {
      const sorted = tasks
        .map((t, i) => ({ t, time: times[i] ?? 0 }))
        .sort((a, b) => a.time - b.time)
        .map(({ t }) => t);
      tasks.splice(0, tasks.length, ...sorted);
    }
  }

  return {
    hasSnapshot: raw.updatedAt !== null,
    fetchedAt: raw.updatedAt,
    refreshPending: raw.refreshPending,
    refreshStale: raw.refreshStale,
    refreshRequestedAt: raw.refreshRequestedAt,
    refreshStartedAt: raw.refreshStartedAt,
    refreshPhase: raw.refreshPhase,
    refreshStatus: raw.refreshStatus,
    refreshCompletedAt: raw.refreshCompletedAt,
    refreshTimings: raw.refreshTimings,
    refreshPartialSections: raw.refreshPartialSections,
    bodyRequests: raw.bodyRequests,
    messages: raw.messages.map((m) => ({
      sender: m.sender,
      subject: m.subject,
      date: m.date,
      read: m.read,
      body: m.body ?? "",
    })),
    plan,
    attendance: { stats: raw.attendance.stats, entries },
    grades: raw.grades.map((g) => ({
      subject: g.subject,
      grade: g.grade,
      date: g.date,
      description: g.description,
      weight: g.weight !== null ? String(g.weight) : "",
      teacher: g.teacher,
    })),
    averages: raw.averages.map((a) => ({ subject: a.subject, average: a.average })),
    tasks,
  };
}

// „Nowe” sprawdziany/kartkówki/zadania = pozycje, które pojawiły się w
// migawce, a których panel jeszcze nie pokazywał — niezależnie od daty
// wydarzenia (nowy sprawdzian może być wpisany także na przyszły tydzień).
// Zbiór już widzianych pozycji trzymamy trwale w przeglądarce
// (localStorage), więc znacznik nie wraca po przeładowaniu strony.
// Klucz pozycji ma ten sam kształt co klucz diffu po stronie serwera.
function taskKeyOf(t: TaskItem): string {
  return `${t.date}|${t.subject}|${t.kind}|${t.description}`;
}

const SEEN_TASKS_STORAGE_KEY = "ela-osobisty:seen-task-keys:v1";

function loadSeenTaskKeys(): string[] | null {
  try {
    const raw = window.localStorage.getItem(SEEN_TASKS_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string")
      : null;
  } catch {
    return null;
  }
}

function storeSeenTaskKeys(keys: string[]): void {
  try {
    window.localStorage.setItem(SEEN_TASKS_STORAGE_KEY, JSON.stringify(keys));
  } catch {
    // Brak dostępu do localStorage — znacznik działa wtedy tylko w sesji.
  }
}

// Bieżąca zakładka jest zapisywana przy każdej zmianie (z czasem
// zapisu). Po ewentualnym przeładowaniu widoku w trakcie odświeżania
// panel wraca na tę samą zakładkę zamiast na domyślną Frekwencję —
// ale tylko gdy zapis jest świeży (15 minut), żeby zwykłe otwarcie
// panelu nadal zaczynało od Frekwencji.
const TAB_STORAGE_KEY = "ela-osobisty:active-tab:v1";
const TAB_RESTORE_WINDOW_MS = 15 * 60 * 1000;

function loadStoredTab(): TabId {
  try {
    const raw = window.localStorage.getItem(TAB_STORAGE_KEY);
    if (!raw) return "frekwencja";
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return "frekwencja";
    const { tab, at } = parsed as { tab?: unknown; at?: unknown };
    if (
      typeof tab === "string" &&
      TABS.some((t) => t.id === tab) &&
      typeof at === "number" &&
      Date.now() - at < TAB_RESTORE_WINDOW_MS
    ) {
      return tab as TabId;
    }
  } catch {
    // Brak dostępu do localStorage — zakładka działa tylko w sesji.
  }
  return "frekwencja";
}

function storeActiveTab(tab: TabId): void {
  try {
    window.localStorage.setItem(TAB_STORAGE_KEY, JSON.stringify({ tab, at: Date.now() }));
  } catch {
    // Brak dostępu do localStorage — zakładka działa tylko w sesji.
  }
}

export function App() {
  const [tab, setTab] = useState<TabId>(loadStoredTab);
  // Znacznik nowych zadań: klucze pozycji, które panel już pokazał.
  // null = jeszcze nie wczytano z localStorage. Pierwsze wczytanie ustala
  // bazę (wszystkie bieżące pozycje jako widziane), więc znacznik zapala
  // się dopiero, gdy w kolejnej migawce pojawi się coś faktycznie nowego.
  const [seenTaskKeys, setSeenTaskKeys] = useState<string[] | null>(null);
  const queryClient = useQueryClient();
  useEffect(() => {
    storeActiveTab(tab);
  }, [tab]);
  const snapshot = useQuery({
    queryKey: ["snapshot"],
    queryFn: () => api.getSnapshot({}),
    // Podczas odświeżania w tle widok pokazuje poprzednie dane aż do
    // nadejścia nowych — bez pustego mrugnięcia i bez ekranu ładowania.
    placeholderData: keepPreviousData,
    // Poll for the whole life of a pending refresh — however long the
    // fetch legitimately takes — so one click fetches and the view
    // finishes updating on its own, with no retry click needed (same
    // as Zośka's panels; also past the 10-minute stale threshold, so a
    // late save still lands and clears the status). The same polling
    // covers a pending single-message body fetch.
    refetchInterval: (query) => {
      const d = query.state.data;
      if (!d) return false;
      return d.refreshPending || d.bodyRequests.some((r) => r.status === "oczekuje" || r.status === "w_trakcie")
        ? 5000
        : false;
    },
  });
  const data = useMemo(
    () => (snapshot.data ? adaptSnapshot(snapshot.data) : undefined),
    [snapshot.data],
  );

  // „Odśwież” queues a real on-demand refresh on the server (which
  // spawns the eduVulcan fetch task at once); the status row below is
  // driven by the refresh state in getSnapshot and by this mutation's
  // own pending flag, so the status is visible from the click itself.
  // The failure is rendered inline by the status row („Ponów”), so the
  // mutation needs no global error notice on top of it.
  const requestRefresh = useMutation({
    mutationFn: async () => await api.requestRefresh({}),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["snapshot"] });
    },
    onError: () => {
      // Błąd zgłoszenia pokazuje wiersz statusu (przycisk „Ponów”).
    },
  });
  // Moment kliknięcia „Odśwież”: status „W kolejce” pokazuje go jako
  // „Zgłoszono”, zanim serwer zwróci własne zgłoszone żądanie — status
  // jest więc widoczny od samego kliknięcia, nie dopiero po odpowiedzi.
  const [refreshClickedAt, setRefreshClickedAt] = useState<string | null>(null);

  useEffect(() => {
    if (!data?.hasSnapshot || seenTaskKeys !== null) return;
    const stored = loadSeenTaskKeys();
    if (stored !== null) {
      setSeenTaskKeys(stored);
    } else {
      const baseline = data.tasks.map(taskKeyOf);
      storeSeenTaskKeys(baseline);
      setSeenTaskKeys(baseline);
    }
  }, [data, seenTaskKeys]);

  const seenSet = useMemo(() => new Set(seenTaskKeys ?? []), [seenTaskKeys]);
  const newTasks =
    data?.hasSnapshot && seenTaskKeys !== null
      ? data.tasks.filter((t) => !seenSet.has(taskKeyOf(t))).length
      : 0;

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

        {snapshot.isPending ? (
          <p className="flex items-center justify-center gap-2.5 py-10 text-center text-[var(--dim)]">
            <Loader2 size={18} className="animate-spin text-[var(--accent)]" aria-hidden />
            Wczytuję panel Eli…
          </p>
        ) : snapshot.isError ? (
          <div className="rounded-[var(--radius)] bg-[var(--surface)] p-6 text-center">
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
                  id === "wiadomosci" ? unreadCount(data) : id === "zadania" ? newTasks : 0;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={active}
                    aria-label={
                      badge > 0
                        ? id === "zadania"
                          ? `${label}, ${badge} nowych`
                          : `${label}, ${badge}`
                        : label
                    }
                    onClick={() => {
                      setTab(id);
                      if (id === "zadania") {
                        // Otwarcie zakładki = wszystko obejrzane; zapis
                        // trwały, więc znacznik nie wraca po przeładowaniu.
                        const merged = [
                          ...new Set([...(seenTaskKeys ?? []), ...data.tasks.map(taskKeyOf)]),
                        ];
                        storeSeenTaskKeys(merged);
                        setSeenTaskKeys(merged);
                      }
                    }}
                    className={
                      active
                        ? "flex items-center gap-2 rounded-full bg-[var(--accent)] px-4 text-sm font-semibold text-[var(--on-accent)]"
                        : "flex items-center gap-2 rounded-full px-4 text-sm font-medium text-[var(--text)]"
                    }
                    style={active ? undefined : { backgroundColor: COLORS.chip }}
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

            <StanRow
              fetchedAt={data.fetchedAt}
              pending={data.refreshPending}
              stale={data.refreshStale}
              requestedAt={data.refreshRequestedAt}
              startedAt={data.refreshStartedAt}
              phase={data.refreshPhase}
              sending={requestRefresh.isPending}
              sendingAt={refreshClickedAt}
              failed={requestRefresh.isError || data.refreshStatus === "blad"}
              partial={data.refreshStatus === "czesciowe" && !data.refreshPending}
              done={data.refreshStatus === "wykonane" && !data.refreshPending}
              completedAt={data.refreshCompletedAt}
              timings={data.refreshTimings}
              onRefresh={() => {
                setRefreshClickedAt(new Date().toISOString());
                requestRefresh.mutate();
              }}
            />

            {tab === "wiadomosci" ? (
              <MessagesSection messages={data.messages} bodyRequests={data.bodyRequests} />
            ) : null}
            {tab === "plan" ? <PlanSection plan={data.plan} grades={data.grades} averages={data.averages} tasks={data.tasks} /> : null}
            {tab === "frekwencja" ? (
              <AttendanceSection
                stats={data.attendance.stats}
                entries={data.attendance.entries}
                plan={data.plan}
              />
            ) : null}
            {tab === "oceny" ? <GradesSection grades={data.grades} averages={data.averages} /> : null}
            {tab === "zadania" ? <TasksSection tasks={data.tasks} /> : null}
          </>
        ) : null}
      </main>
    </div>
  );
}

// Status row — the same on-demand refresh contract as the other
// panels, with one fixed layout everywhere: the first line is
// "Pobrano: dd.MM.yyyy HH:mm" (never wrapped) on the left and the text
// button "↻ Odśwież" on the right. Below it, at most ONE short status
// line — "◷ W kolejce · zgłoszono HH:MM", "⟳ Pobieram… rozpoczęto
// HH:MM", after a hang/failure "⚠ Nie udało się odświeżyć" with the
// button switched to "↻ Ponów" in the same place, after a partial
// save "⚠ Zapisano częściowo …", and after a refresh a line with the
// measured stage times in full words — "kolejka 26 s · pobieranie
// 74 s · zapis 28 s · łącznie 128 s" — never truncated: it wraps to a
// second line when it does not fit, at a readable text-sm size. No
// explanatory paragraphs. The status shows
// from the click itself: while the request mutation is still in
// flight, the queued line already renders with the click time as
// "zgłoszono".
function fmtStageSecs(ms: number | null): string | null {
  return ms === null ? null : `${Math.max(0, Math.round(ms / 1000))} s`;
}

function StanRow({
  fetchedAt,
  pending,
  stale,
  requestedAt,
  startedAt,
  phase,
  sending,
  sendingAt,
  failed,
  partial,
  done,
  completedAt,
  timings,
  onRefresh,
}: {
  fetchedAt: string | null;
  pending: boolean;
  stale: boolean;
  requestedAt: string | null;
  startedAt: string | null;
  phase: "brak" | "kolejka" | "pobieranie";
  sending: boolean;
  sendingAt: string | null;
  failed: boolean;
  partial: boolean;
  done: boolean;
  completedAt: string | null;
  timings: {
    queueMs: number | null;
    fetchMs: number | null;
    saveMs: number | null;
    totalMs: number | null;
  };
  onRefresh: () => void;
}) {
  const fetching = pending && !stale;
  const queued = fetching && phase === "kolejka";
  const downloading = fetching && phase === "pobieranie";
  const showQueued = queued || (sending && !downloading && !stale);
  const retry = stale || (failed && !pending);
  const showFailed = retry && !showQueued && !downloading;
  const showPartial = partial && !showQueued && !downloading && !showFailed;
  const showDone =
    done && !sending && !showQueued && !downloading && !showFailed && !showPartial;
  const queuedAt = requestedAt ?? (showQueued ? sendingAt : null);
  const startedAtLabel = startedAt ?? requestedAt;
  // Podsumowanie czasów etapów pełnymi słowami, w kolejności przebiegu
  // odświeżania: kolejka / pobieranie / zapis / łącznie — tylko etapy
  // faktycznie zmierzone. Linia NIE jest ucinana: zawija się na drugą
  // linijkę, gdy się nie mieści, i zawsze pokazuje wszystkie czasy.
  const stageParts = [
    timings.queueMs !== null ? `kolejka ${fmtStageSecs(timings.queueMs)}` : null,
    timings.fetchMs !== null ? `pobieranie ${fmtStageSecs(timings.fetchMs)}` : null,
    timings.saveMs !== null ? `zapis ${fmtStageSecs(timings.saveMs)}` : null,
    timings.totalMs !== null ? `łącznie ${fmtStageSecs(timings.totalMs)}` : null,
  ].filter((p): p is string => p !== null);
  const stageSummary = stageParts.join(" · ");
  return (
    <div className="pb-4">
      <div className="flex items-center justify-between gap-3">
        <p className="whitespace-nowrap text-sm text-[var(--dim)]">
          {fetchedAt ? `Pobrano: ${formatStan(fetchedAt)}` : "Brak danych"}
        </p>
        <button
          type="button"
          aria-label={retry ? "Ponów odświeżanie danych" : "Odśwież dane"}
          onClick={onRefresh}
          disabled={sending}
          className="flex shrink-0 items-center gap-1.5 whitespace-nowrap text-sm font-semibold text-[var(--accent)] disabled:opacity-70"
        >
          {fetching || sending ? (
            <Loader2 size={15} className="animate-spin" aria-hidden />
          ) : (
            <RefreshCw size={15} aria-hidden />
          )}
          {retry ? "Ponów" : "Odśwież"}
        </button>
      </div>
      {/* Stała wysokość slotu statusu: miejsce na dwie linijki jest
          zarezerwowane zawsze — także gdy żaden status się nie pokazuje —
          więc kolejne etapy odświeżania (kolejka → pobieranie → zapisano)
          podmieniają tylko tekst, a treść pod spodem nie skacze przy
          każdym odpytaniu co 5 s (koniec „mrugania"). */}
      <div className="mt-1.5 min-h-10">
        {showQueued ? (
          <p role="status" className="flex items-center gap-2 whitespace-nowrap text-sm text-[var(--dim)]">
            <Clock size={14} className="shrink-0 text-[var(--amber)]" aria-hidden />
            {queuedAt ? `W kolejce · zgłoszono ${formatTime(queuedAt)}` : "W kolejce"}
          </p>
        ) : null}
        {downloading ? (
          <p role="status" className="flex items-center gap-2 whitespace-nowrap text-sm text-[var(--dim)]">
            <Loader2 size={14} className="shrink-0 animate-spin text-[var(--accent)]" aria-hidden />
            {startedAtLabel ? `Pobieram… rozpoczęto ${formatTime(startedAtLabel)}` : "Pobieram…"}
          </p>
        ) : null}
        {showFailed ? (
          <p role="status" className="flex items-center gap-2 whitespace-nowrap text-sm font-medium text-[var(--warn)]">
            <TriangleAlert size={14} className="shrink-0" aria-hidden />
            Nie udało się odświeżyć
          </p>
        ) : null}
        {showPartial ? (
          <p role="status" className="flex items-start gap-1.5 text-sm font-medium leading-snug text-[var(--warn)]">
            <TriangleAlert size={14} className="mt-0.5 shrink-0" aria-hidden />
            <span>
              Zapisano częściowo{completedAt ? ` ${formatTime(completedAt)}` : ""}
              {stageSummary ? ` · ${stageSummary}` : ""}
            </span>
          </p>
        ) : null}
        {showDone && stageSummary ? (
          <p role="status" className="flex items-start gap-1.5 text-sm leading-snug text-[var(--dim)]">
            <Check size={14} className="mt-0.5 shrink-0 text-[var(--mint)]" aria-hidden />
            <span>Odświeżono · {stageSummary}</span>
          </p>
        ) : null}
      </div>
    </div>
  );
}

function EmptyState() {
  return (
    <section className="rounded-[var(--radius)] bg-[var(--surface)] px-6 py-10 text-center">
      <div
        className="mx-auto flex h-16 w-16 items-center justify-center rounded-full text-[var(--accent)]"
        style={{ backgroundColor: COLORS.chip }}
      >
        <KeyRound size={28} aria-hidden />
      </div>
      <h2 className="mt-4 text-lg font-semibold">Wymagane zalogowanie do eduVulcan</h2>
      <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-[var(--dim)]">
        Ten panel pokazuje dane Eli z dziennika eduVulcan: plan, oceny, sprawdziany i zadania,
        wiadomości oraz frekwencję. Nie pobrano jeszcze żadnych danych — po zalogowaniu się opiekuna
        do eduVulcan monitoring pobierze pierwszą migawkę i wszystko pojawi się tutaj automatycznie.
      </p>
    </section>
  );
}

function SectionEmpty({ text }: { text: string }) {
  return (
    <section className="rounded-[var(--radius)] bg-[var(--surface)] px-5 py-8 text-center">
      <p className="text-sm text-[var(--dim)]">{text}</p>
    </section>
  );
}

function Card({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <section
      aria-label={label}
      className="overflow-hidden rounded-[var(--radius)] bg-[var(--surface)]"
    >
      {children}
    </section>
  );
}

/* ---------------- Wiadomości ---------------- */

function initialsOf(sender: string): string {
  const words = sender.trim().split(/\s+/).filter(Boolean);
  const first = words[0]?.[0] ?? "?";
  const last = words.length > 1 ? (words[words.length - 1]?.[0] ?? "") : "";
  return (first + last).toUpperCase();
}

function messageKeyOf(sender: string, subject: string, date: string): string {
  return `${sender}|${subject}|${date}`;
}

function MessagesSection({
  messages,
  bodyRequests,
}: {
  messages: Message[];
  bodyRequests: BodyRequestState[];
}) {
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const queryClient = useQueryClient();
  // Kliknięcie ikony pobrania treści: czas kliknięcia (status „W
  // kolejce” pokazuje go jako „Zgłoszono”, zanim serwer zwróci własne
  // żądanie) oraz klucz wiadomości, której zgłoszenie się nie udało.
  const [bodyClickedAt, setBodyClickedAt] = useState<{ key: string; at: string } | null>(null);
  const [bodyFailedKey, setBodyFailedKey] = useState<string | null>(null);
  const bodyMutation = useMutation({
    mutationFn: async (m: Message) =>
      await api.requestMessageBody({ sender: m.sender, subject: m.subject, date: m.date }),
    onSuccess: () => {
      setBodyFailedKey(null);
      queryClient.invalidateQueries({ queryKey: ["snapshot"] });
    },
    onError: (_error, m) => {
      // Błąd zgłoszenia pokazuje widok wiadomości (stan „nie udało się”).
      setBodyFailedKey(messageKeyOf(m.sender, m.subject, m.date));
    },
  });
  const selected =
    messages.find((m) => messageKeyOf(m.sender, m.subject, m.date) === selectedKey) ?? null;

  if (selected) {
    const key = messageKeyOf(selected.sender, selected.subject, selected.date);
    const bodyState =
      bodyRequests.find(
        (r) => r.sender === selected.sender && r.subject === selected.subject && r.date === selected.date,
      ) ?? null;
    const requesting =
      bodyMutation.isPending && bodyMutation.variables
        ? messageKeyOf(
            bodyMutation.variables.sender,
            bodyMutation.variables.subject,
            bodyMutation.variables.date,
          ) === key
        : false;
    return (
      <MessageDetail
        message={selected}
        onBack={() => setSelectedKey(null)}
        bodyState={bodyState}
        requesting={requesting}
        clickedAt={bodyClickedAt?.key === key ? bodyClickedAt.at : null}
        requestFailed={bodyFailedKey === key}
        onRequestBody={() => {
          setBodyClickedAt({ key, at: new Date().toISOString() });
          setBodyFailedKey(null);
          bodyMutation.mutate(selected);
        }}
      />
    );
  }
  if (messages.length === 0) {
    return <SectionEmpty text="Brak wiadomości w skrzynce odbiorczej." />;
  }
  // Bez nagłówka z licznikiem nieprzeczytanych — ta sama informacja jest
  // już na badżu zakładki Wiadomości i przy każdej wiadomości z osobna.
  return (
    <Card label="Skrzynka odbiorcza">
      <ul className="divide-y divide-[var(--border)]">
        {messages.map((m, i) => {
          const unread = !m.read;
          return (
            <li key={`${m.date}-${m.subject}-${i}`}>
              <button
                type="button"
                onClick={() => setSelectedKey(messageKeyOf(m.sender, m.subject, m.date))}
                aria-label={`Otwórz wiadomość: ${m.subject}`}
                className="flex w-full items-start gap-3 px-4 py-3 text-left"
              >
                <span
                  aria-hidden
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-bold"
                  style={
                    unread
                      ? { backgroundColor: COLORS.accent, color: COLORS.darkText }
                      : { backgroundColor: COLORS.chip, color: "var(--dim)" }
                  }
                >
                  {initialsOf(m.sender)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline justify-between gap-3">
                    <span className={`truncate text-sm ${unread ? "font-semibold" : "font-medium"}`}>
                      {m.sender}
                    </span>
                    <span className="shrink-0 text-xs text-[var(--dim)]">{m.date}</span>
                  </span>
                  <span className={`mt-0.5 block truncate text-sm ${unread ? "font-semibold" : ""}`}>
                    {m.subject}
                  </span>
                  {m.body ? (
                    <span className="mt-0.5 block truncate text-xs text-[var(--dim)]">{m.body}</span>
                  ) : null}
                  {unread ? (
                    <span className="mt-0.5 block text-xs font-medium text-[var(--accent)]">
                      Nieprzeczytana
                    </span>
                  ) : null}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function MessageDetail({
  message,
  onBack,
  bodyState,
  requesting,
  clickedAt,
  requestFailed,
  onRequestBody,
}: {
  message: Message;
  onBack: () => void;
  bodyState: BodyRequestState | null;
  requesting: boolean;
  clickedAt: string | null;
  requestFailed: boolean;
  onRequestBody: () => void;
}) {
  const hasBody = message.body.trim().length > 0;
  // Stany pobrania treści — ten sam jednokolumnowy układ co status
  // odświeżania panelu: krótkie linie, data w osobnej linii. Treść nie
  // jest pobierana sama: dopiero kliknięcie ikony ją zamawia.
  const bodyStartedAt = bodyState?.startedAt ?? null;
  const pendingBody = (bodyState?.status === "oczekuje" || bodyState?.status === "w_trakcie") && bodyState?.stale === false;
  const fetchingBody = pendingBody && bodyStartedAt !== null;
  const showQueuedBody = (pendingBody && !fetchingBody) || (requesting && !fetchingBody);
  const staleBody = (bodyState?.status === "oczekuje" || bodyState?.status === "w_trakcie") && bodyState?.stale === true;
  const failedBody = bodyState?.status === "blad" || requestFailed;
  const bodyRetry = staleBody || failedBody;
  const bodyBusy = showQueuedBody || fetchingBody;
  const bodyQueuedAt = bodyState?.requestedAt ?? clickedAt;
  return (
    <div className="flex flex-col gap-4">
      <div>
        <button
          type="button"
          onClick={onBack}
          className="flex items-center gap-1 rounded-full pl-2.5 pr-4 text-sm font-medium text-[var(--text)]"
          style={{ backgroundColor: COLORS.chip }}
        >
          <ChevronLeft size={17} aria-hidden />
          Odebrane
        </button>
      </div>
      <Card label={`Wiadomość: ${message.subject}`}>
        <div className="p-4">
          <div className="flex items-center gap-3">
            <span
              aria-hidden
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-sm font-bold text-[var(--dim)]"
              style={{ backgroundColor: COLORS.chip }}
            >
              {initialsOf(message.sender)}
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{message.sender}</p>
              <p className="text-xs text-[var(--dim)]">{message.date}</p>
            </div>
            {!message.read ? (
              <span
                className="shrink-0 rounded-full px-2.5 py-1 text-xs font-bold"
                style={{ backgroundColor: COLORS.accent, color: COLORS.darkText }}
              >
                Nowa
              </span>
            ) : null}
          </div>
          <h2 className="mt-3 text-xl font-semibold leading-snug">{message.subject}</h2>
        </div>
        <div className="border-t border-[var(--border)] p-4">
          {hasBody ? (
            <p className="whitespace-pre-wrap text-base leading-relaxed">{message.body}</p>
          ) : (
            <div className="flex items-start gap-3">
              <button
                type="button"
                onClick={onRequestBody}
                disabled={bodyBusy}
                aria-label={
                  bodyRetry
                    ? "Ponów pobranie treści wiadomości"
                    : "Pobierz treść wiadomości z eduVulcan"
                }
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[var(--accent)] disabled:opacity-70"
                style={{ backgroundColor: COLORS.chip }}
              >
                {bodyBusy ? (
                  <Loader2 size={17} className="animate-spin" aria-hidden />
                ) : (
                  <RefreshCw size={17} aria-hidden />
                )}
              </button>
              <div role="status" className="min-w-0 pt-1.5 text-sm text-[var(--dim)]">
                {fetchingBody ? (
                  <p className="whitespace-nowrap">
                    {bodyStartedAt
                      ? `Pobieram treść… rozpoczęto ${formatTime(bodyStartedAt)}`
                      : "Pobieram treść…"}
                  </p>
                ) : showQueuedBody ? (
                  <p className="whitespace-nowrap">
                    {bodyQueuedAt
                      ? `W kolejce · zgłoszono ${formatTime(bodyQueuedAt)}`
                      : "W kolejce"}
                  </p>
                ) : staleBody || failedBody ? (
                  <p className="whitespace-nowrap font-medium text-[var(--warn)]">
                    Nie udało się pobrać treści
                  </p>
                ) : (
                  <p>Treść niepobrana — kliknij ikonę, aby pobrać ją z eduVulcan.</p>
                )}
              </div>
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}

/* ---------------- Wspólne: tydzień jak w eduVulcan ---------------- */

const WEEK_SHORT = ["pon", "wt", "śr", "czw", "pt", "sob", "nie"];
const MONTH_SHORT = ["STY", "LUT", "MAR", "KWI", "MAJ", "CZE", "LIP", "SIE", "WRZ", "PAŹ", "LIS", "GRU"];

function dateKey(d: Date): string {
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function mondayOf(d: Date): Date {
  const base = startOfDay(d);
  const dow = base.getDay();
  const diff = dow === 0 ? -6 : 1 - dow;
  base.setDate(base.getDate() + diff);
  return base;
}

function addDays(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

function weekDates(anchor: Date): Date[] {
  const mon = mondayOf(anchor);
  return Array.from({ length: 7 }, (_, i) => {
    const dt = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + i);
    return dt;
  });
}

function planDayDate(day: PlanDay): Date | null {
  if (day.date) {
    const parsed = parseDatePrefix(day.date);
    if (parsed) return parsed;
  }
  const m = /(\d{1,2})\.(\d{1,2})\.(\d{4})/.exec(day.day);
  if (m) {
    const dt = new Date(Number(m[3] ?? "1970"), Number(m[2] ?? "1") - 1, Number(m[1] ?? "1"));
    return Number.isNaN(dt.getTime()) ? null : dt;
  }
  const iso = /(\d{4})-(\d{2})-(\d{2})/.exec(day.day);
  if (iso) {
    const dt = new Date(Number(iso[1] ?? "1970"), Number(iso[2] ?? "1") - 1, Number(iso[3] ?? "1"));
    return Number.isNaN(dt.getTime()) ? null : dt;
  }
  return null;
}

function nowWarsawMinutes(): number {
  const parts = new Intl.DateTimeFormat("pl-PL", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Europe/Warsaw",
  }).formatToParts(new Date());
  const h = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
  const min = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  return h * 60 + min;
}

function timeToMinutes(t: string): number | null {
  const m = /^(\d{1,2}):(\d{2})/.exec(t.trim());
  if (!m) return null;
  return Number(m[1] ?? "0") * 60 + Number(m[2] ?? "0");
}

function WeekStrip({
  dates,
  selectedKey,
  onSelect,
  absenceKeys,
  taskDotsByKey,
  changeKeys,
  onPrevWeek,
  onNextWeek,
  label,
}: {
  dates: Date[];
  selectedKey: string;
  onSelect: (key: string) => void;
  absenceKeys?: Set<string>;
  // Kolorowe kropeczki pod datą w kalendarzu planu: jeden kolor na rodzaj
  // pozycji z tego dnia (sprawdzian / kartkówka / zadanie), kolory te same
  // co badże na lekcjach. Klucz = dateKey dnia.
  taskDotsByKey?: Map<string, { color: string; label: string }[]>;
  // Dni ze zastępstwem/zmianą w planie: pod kropeczkami zadań fioletowy
  // pionowy znacznik ⇅ (ArrowUpDown), w tym samym polu znaczników co
  // kropeczki, żeby kolumny dni równo się układały. Klucz = dateKey dnia.
  changeKeys?: Set<string>;
  // Nawigacja tygodni (strzałki po bokach paska) — tylko tam, gdzie
  // sekcja ją obsługuje (plan lekcji); bez handlerów strzałek nie ma.
  onPrevWeek?: () => void;
  onNextWeek?: () => void;
  label: string;
}) {
  const todayKey = dateKey(new Date());
  const monthLabel = dates[0] ? (MONTH_SHORT[dates[0].getMonth()] ?? "") : "";
  const hasWeekNav = Boolean(onPrevWeek && onNextWeek);
  return (
    <div aria-label={label}>
      <div className="flex items-end gap-1">
        {hasWeekNav ? (
          <button
            type="button"
            aria-label="Poprzedni tydzień"
            onClick={onPrevWeek}
            className="mb-5 flex w-6 shrink-0 items-center justify-center self-end rounded-full text-[var(--dim)]"
          >
            <ChevronLeft size={18} aria-hidden />
          </button>
        ) : null}
        <span
          className="w-8 shrink-0 text-xs font-bold tracking-wide"
          style={{ color: COLORS.accent, paddingBottom: taskDotsByKey ? 42 : 28 }}
          aria-hidden
        >
          {monthLabel}
        </span>
        <div className="grid flex-1 grid-cols-7">
          {dates.map((d, i) => {
            const key = dateKey(d);
            const isToday = key === todayKey;
            const isSelected = key === selectedKey;
            const hasAbsence = absenceKeys?.has(key) ?? false;
            const taskDots = taskDotsByKey?.get(key) ?? [];
            const hasChange = changeKeys?.has(key) ?? false;
            return (
              <button
                key={key}
                type="button"
                onClick={() => onSelect(key)}
                aria-pressed={isSelected}
                aria-label={`${WEEK_SHORT[i] ?? ""} ${d.getDate()}${isToday ? ", dziś" : ""}${taskDots.length > 0 ? `: ${taskDots.map((dot) => dot.label).join(", ")}` : ""}${hasChange ? ", zastępstwo lub zmiana w planie" : ""}`}
                className="flex min-h-0 flex-col items-center gap-0.5 px-0 py-1"
              >
                <span
                  className="text-sm leading-tight"
                  style={{
                    color: isToday || isSelected ? COLORS.accent : "var(--text)",
                    fontWeight: isToday || isSelected ? 700 : 400,
                  }}
                >
                  {WEEK_SHORT[i]}
                </span>
                <span
                  className="flex h-8 w-8 items-center justify-center rounded-full text-base leading-none"
                  style={
                    isToday
                      ? { backgroundColor: COLORS.eduBlue, color: "#FFFFFF", fontWeight: 700 }
                      : isSelected
                        ? { backgroundColor: COLORS.chip, color: COLORS.accent, fontWeight: 700 }
                        : { color: "var(--text)" }
                  }
                >
                  {d.getDate()}
                </span>
                {taskDotsByKey ? (
                  <span aria-hidden className="flex h-[26px] flex-col items-center gap-[2px]">
                    <span className="flex h-[7px] items-center justify-center gap-[3px]">
                      {taskDots.map((dot, di) => (
                        <span
                          key={`${dot.label}-${di}`}
                          className="h-[7px] w-[7px] rounded-full"
                          style={{ backgroundColor: dot.color }}
                        />
                      ))}
                    </span>
                    <span className="flex h-[15px] items-center justify-center">
                      {hasChange ? (
                        <ArrowUpDown size={13} strokeWidth={2.5} style={{ color: "var(--violet)" }} />
                      ) : null}
                    </span>
                  </span>
                ) : (
                  <span
                    aria-hidden
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: hasAbsence ? "#FF3B30" : "transparent" }}
                  />
                )}
              </button>
            );
          })}
        </div>
        {hasWeekNav ? (
          <button
            type="button"
            aria-label="Następny tydzień"
            onClick={onNextWeek}
            className="mb-5 flex w-6 shrink-0 items-center justify-center self-end rounded-full text-[var(--dim)]"
          >
            <ChevronRight size={18} aria-hidden />
          </button>
        ) : null}
      </div>
    </div>
  );
}

function SubTabs<T extends string>({
  tabs,
  value,
  onChange,
  label,
}: {
  tabs: { id: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div className="flex gap-5 overflow-x-auto" role="group" aria-label={label}>
      {tabs.map((t) => {
        const active = value === t.id;
        return (
          <button
            key={t.id}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(t.id)}
            className="shrink-0 px-1 py-1 text-lg font-semibold"
            style={{ color: active ? COLORS.accent : "var(--text)" }}
          >
            {t.label}
          </button>
        );
      })}
    </div>
  );
}

/* ---------------- Plan ---------------- */

function isChangeLesson(subject: string, teacher: string): boolean {
  const t = `${subject} ${teacher}`.toLowerCase();
  return (
    t.includes("zastęp") || t.includes("zastep") || t.includes("odwoł") || t.includes("odwol") ||
    t.includes("zmiana") || t.includes("przesuni") || t.includes("anulowan")
  );
}

type PlanSubTab = "plan" | "zastepstwa";

function PlanSection({
  plan,
  grades,
  averages,
  tasks,
}: {
  plan: PlanDay[];
  grades: Grade[];
  averages: { subject: string; average: string }[];
  tasks: TaskItem[];
}) {
  // Średnia per przedmiot z migawki — jak w APK użytkownika przy lekcji
  // na planie. To wyłącznie „śr." dziennika z eduVulcan (subjectAverage
  // jej nie liczy — patrz komentarz przy funkcji), ta sama wartość co
  // w zakładce Oceny. Dopasowanie po nazwie przedmiotu bez względu
  // na wielkość liter i białe znaki; brak średniej z dziennika = brak
  // badża (nic nie jest wymyślane).
  const avgBySubject = useMemo(() => {
    const groups = new Map<string, Grade[]>();
    for (const g of grades) {
      const key = g.subject.trim().toLowerCase();
      const arr = groups.get(key) ?? [];
      arr.push(g);
      groups.set(key, arr);
    }
    const map = new Map<string, number>();
    for (const [key, list] of groups) {
      const first = list[0];
      const avg = first ? subjectAverage(first.subject, list, averages) : null;
      if (avg !== null) map.set(key, avg);
    }
    return map;
  }, [grades, averages]);

  const byKey = useMemo(() => {
    const map = new Map<string, PlanDay>();
    for (const day of plan) {
      const d = planDayDate(day);
      if (d) map.set(dateKey(d), day);
    }
    return map;
  }, [plan]);

  const anchor = useMemo(() => {
    const today = new Date();
    if (byKey.has(dateKey(today))) return today;
    const dated = plan.map((d) => planDayDate(d)).filter((d): d is Date => d !== null);
    if (dated.length > 0) {
      const sorted = [...dated].sort((a, b) => a.getTime() - b.getTime());
      const first = sorted[0];
      if (first) return first;
    }
    return today;
  }, [plan, byKey]);

  const [weekOffset, setWeekOffset] = useState(0);
  const dates = useMemo(() => weekDates(addDays(anchor, weekOffset * 7)), [anchor, weekOffset]);
  const [selectedKey, setSelectedKey] = useState<string>(() => dateKey(anchor));
  const [subTab, setSubTab] = useState<PlanSubTab>("plan");

  // Przewijanie tygodni kalendarza planu: po zmianie tygodnia wybór dnia
  // przechodzi na dziś (gdy jest w tym tygodniu), inaczej na pierwszy
  // dzień z planem, a w ostateczności na poniedziałek tygodnia — tak
  // jak w panelu Zofii osobisty.
  const goWeek = (dir: number) => {
    const nextOffset = weekOffset + dir;
    setWeekOffset(nextOffset);
    const nextDates = weekDates(addDays(anchor, nextOffset * 7));
    const todayK = dateKey(new Date());
    const pick =
      nextDates.find((d) => dateKey(d) === todayK) ??
      nextDates.find((d) => byKey.has(dateKey(d))) ??
      nextDates[0];
    if (pick) setSelectedKey(dateKey(pick));
  };

  if (plan.length === 0 && tasks.length === 0) {
    return <SectionEmpty text="Brak planu lekcji w ostatnio pobranych danych." />;
  }

  const selectedDay = byKey.get(selectedKey) ?? null;

  // Zadania/sprawdziany/kartkówki przypadające na wybrany dzień planu —
  // dopasowane po dacie (dzień migawki zadania = dzień planu) i przedmiocie
  // (bez względu na wielkość liter i białe znaki), jak średnia ocen.
  // Pozycja bez rozpoznawalnej daty albo spoza wybranego dnia nie dostaje
  // badża — szczegóły (z czego sprawdzian, jakie zadanie) są w zakładce
  // „Sprawdziany i zadania”.
  const tasksBySubject = useMemo(() => {
    const map = new Map<string, TaskItem[]>();
    for (const t of tasks) {
      const d = parseDatePrefix(t.date);
      if (!d || dateKey(d) !== selectedKey) continue;
      const key = t.subject.trim().toLowerCase();
      const arr = map.get(key) ?? [];
      arr.push(t);
      map.set(key, arr);
    }
    return map;
  }, [tasks, selectedKey]);

  // Kropeczki pod datami w kalendarzu planu: dla każdego dnia tygodnia
  // jedna kropeczka na rodzaj pozycji przypadającej na ten dzień
  // (sprawdzian i kartkówka tego samego dnia = dwie kropeczki), w kolorach
  // badży z zakładki zadań (TASK_META). Pozycja bez rozpoznawalnej daty
  // nie dostaje kropeczki; kilka pozycji tego samego rodzaju jednego dnia
  // to nadal jedna kropeczka tego koloru.
  const taskDotsByKey = useMemo(() => {
    const order = ["sprawdzian", "kartkowka", "zadanie"] as const;
    const kindsByKey = new Map<string, Set<string>>();
    for (const t of tasks) {
      const d = parseDatePrefix(t.date);
      if (!d) continue;
      const key = dateKey(d);
      const set = kindsByKey.get(key) ?? new Set<string>();
      set.add(taskKindOf(t));
      kindsByKey.set(key, set);
    }
    const map = new Map<string, { color: string; label: string }[]>();
    for (const [key, kinds] of kindsByKey) {
      map.set(
        key,
        order
          .filter((k) => kinds.has(k))
          .map((k) => ({ color: TASK_META[k].color, label: TASK_META[k].label })),
      );
    }
    return map;
  }, [tasks]);

  // Wszystkie pozycje (zadania/sprawdziany/kartkówki) przypadające na
  // wybrany dzień — niezależnie od tego, czy dzień ma plan lekcji.
  const tasksForDay = useMemo(() => {
    const list: TaskItem[] = [];
    for (const t of tasks) {
      const d = parseDatePrefix(t.date);
      if (d && dateKey(d) === selectedKey) list.push(t);
    }
    return list;
  }, [tasks, selectedKey]);

  // Pozycje dnia, które nie mają swojej lekcji tego dnia (przedmiot bez
  // lekcji albo dzień w ogóle bez planu): pokazujemy je pod planem jako
  // osobne wiersze, żeby dotknięcie dnia z kropeczką zawsze pokazało
  // sprawdzian/kartkówkę/zadanie, a nie pusty komunikat. Pozycje z lekcją
  // zostają przy niej jako badże (bez dublowania).
  const standaloneTasks = useMemo(() => {
    const lessonSubjects = new Set(
      (selectedDay?.lessons ?? []).map((l) => l.subject.trim().toLowerCase()),
    );
    return tasksForDay.filter((t) => !lessonSubjects.has(t.subject.trim().toLowerCase()));
  }, [tasksForDay, selectedDay]);

  // Dni ze zastępstwem/zmianą (ta sama reguła co badż „Zmiana" przy
  // lekcji i podzakładka Zastępstwa) — do znacznika ⇅ w kalendarzu.
  const changeKeys = useMemo(() => {
    const set = new Set<string>();
    for (const day of plan) {
      if (!day.lessons.some((l) => isChangeLesson(l.subject, l.teacher))) continue;
      const d = planDayDate(day);
      if (d) set.add(dateKey(d));
    }
    return set;
  }, [plan]);

  const allLessons = selectedDay?.lessons ?? [];
  const lessons = subTab === "zastepstwa"
    ? allLessons.filter((l) => isChangeLesson(l.subject, l.teacher))
    : allLessons;
  const changesCount = plan.reduce(
    (acc, d) => acc + d.lessons.filter((l) => isChangeLesson(l.subject, l.teacher)).length,
    0,
  );
  const isTodaySelected = selectedKey === dateKey(new Date());
  const nowMin = nowWarsawMinutes();

  // Pusty komunikat tylko wtedy, gdy naprawdę nie ma nic do pokazania:
  // dzień bez planu, ale z zadaniem/sprawdzianem z kropeczki, pokazuje
  // te pozycje zamiast „Brak planu na ten dzień".
  const nothingToShow =
    (!selectedDay && standaloneTasks.length === 0) ||
    (lessons.length === 0 && (subTab !== "plan" || standaloneTasks.length === 0));
  const emptyText =
    !selectedDay && standaloneTasks.length === 0
      ? "Brak planu na ten dzień."
      : subTab === "zastepstwa"
        ? "Brak zastępstw tego dnia."
        : "Brak lekcji tego dnia.";

  return (
    <section aria-label="Plan lekcji" className="flex flex-col gap-4">
      <h2 className="text-xl font-bold" style={{ color: COLORS.accent }}>
        Plan lekcji
      </h2>
      <SubTabs
        label="Plan i zastępstwa"
        value={subTab}
        onChange={setSubTab}
        tabs={[
          { id: "plan", label: "Plan" },
          { id: "zastepstwa", label: changesCount > 0 ? `Zastępstwa (${changesCount})` : "Zastępstwa" },
        ]}
      />
      <WeekStrip
        dates={dates}
        selectedKey={selectedKey}
        onSelect={setSelectedKey}
        taskDotsByKey={taskDotsByKey}
        changeKeys={changeKeys}
        onPrevWeek={() => goWeek(-1)}
        onNextWeek={() => goWeek(1)}
        label="Tydzień planu"
      />
      <div className="border-t border-[var(--border)]">
        {nothingToShow ? (
          <p className="px-1 py-6 text-sm text-[var(--dim)]">{emptyText}</p>
        ) : (
          <>
          {lessons.length > 0 ? (
          <ul className="divide-y divide-[var(--border)]">
            {lessons.map((lesson, i) => {
              const idx = allLessons.indexOf(lesson);
              const num = idx >= 0 ? idx + 1 : i + 1;
              const changed = isChangeLesson(lesson.subject, lesson.teacher);
              const startMin = timeToMinutes(lesson.start);
              const endMin = timeToMinutes(lesson.end);
              const isCurrent =
                isTodaySelected && startMin !== null && endMin !== null && nowMin >= startMin && nowMin < endMin;
              const timeRoom = `${lesson.start}-${lesson.end}${lesson.room ? `, sala ${lesson.room}` : ""}`;
              const subjectAvg = avgBySubject.get(lesson.subject.trim().toLowerCase()) ?? null;
              return (
                <li
                  key={`${lesson.start}-${lesson.subject}-${i}`}
                  className="flex items-center gap-3 px-3 py-3"
                  style={isCurrent ? { backgroundColor: COLORS.eduBlue } : undefined}
                  aria-current={isCurrent ? "true" : undefined}
                >
                  <span
                    aria-label={`Lekcja ${num}`}
                    className="w-7 shrink-0 text-center text-xl font-semibold"
                    style={{ color: isCurrent ? "#FFFFFF" : COLORS.accent }}
                  >
                    {num}.
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-lg font-semibold leading-snug" style={isCurrent ? { color: "#FFFFFF" } : undefined}>
                        {lesson.subject}
                      </p>
                      {(tasksBySubject.get(lesson.subject.trim().toLowerCase()) ?? []).map((t, ti) => {
                        const meta = TASK_META[taskKindOf(t)];
                        return (
                          <span
                            key={`${t.date}-${t.kind}-${ti}`}
                            aria-label={`${meta.label} z przedmiotu ${lesson.subject} tego dnia`}
                            className="shrink-0 rounded-[6px] px-2 py-0.5 text-[11px] font-bold"
                            style={{ backgroundColor: meta.color, color: COLORS.darkText }}
                          >
                            {meta.label}
                          </span>
                        );
                      })}
                      {changed ? (
                        <span
                          className="rounded-full px-2 py-0.5 text-[11px] font-bold"
                          style={{ backgroundColor: COLORS.spoznienie, color: COLORS.darkText }}
                        >
                          Zmiana
                        </span>
                      ) : null}
                      {isCurrent ? (
                        <span className="rounded-full bg-white/25 px-2 py-0.5 text-[11px] font-bold text-white">
                          Teraz
                        </span>
                      ) : null}
                    </div>
                    <p
                      className="mt-0.5 text-sm tabular-nums"
                      style={{ color: isCurrent ? "#FFFFFF" : "var(--dim)" }}
                    >
                      {timeRoom}
                    </p>
                    {lesson.teacher ? (
                      <p className="text-xs" style={{ color: isCurrent ? "#EAF4FF" : "var(--dim)" }}>
                        {lesson.teacher}
                      </p>
                    ) : null}
                  </div>
                  <span className="flex w-14 shrink-0 justify-end" aria-hidden={subjectAvg === null}>
                    {subjectAvg !== null ? (
                      <span
                        aria-label={`Średnia z przedmiotu ${lesson.subject}: ${formatAvg(subjectAvg)}`}
                        className="inline-flex h-8 w-14 shrink-0 items-center justify-center whitespace-nowrap rounded-[8px] text-sm font-bold tabular-nums"
                        style={
                          isCurrent
                            ? { backgroundColor: "rgba(255,255,255,0.25)", color: "#FFFFFF" }
                            : { backgroundColor: avgBadgeColor(subjectAvg), color: COLORS.darkText }
                        }
                      >
                        {formatAvg(subjectAvg)}
                      </span>
                    ) : null}
                  </span>
                </li>
              );
            })}
          </ul>
          ) : null}
          {subTab === "plan" && standaloneTasks.length > 0 ? (
            <div className="px-3 pb-2 pt-4">
              <h3 className="text-sm font-semibold">Zadania i sprawdziany tego dnia</h3>
              <ul className="mt-2 flex flex-col gap-2">
                {standaloneTasks.map((t, ti) => {
                  const meta = TASK_META[taskKindOf(t)];
                  return (
                    <li
                      key={`${t.date}-${t.subject}-${t.kind}-${ti}`}
                      className="rounded-[10px] px-3 py-2.5"
                      style={{ backgroundColor: COLORS.chip }}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          aria-label={`${meta.label} z przedmiotu ${t.subject} tego dnia`}
                          className="shrink-0 rounded-[6px] px-2 py-0.5 text-[11px] font-bold"
                          style={{ backgroundColor: meta.color, color: COLORS.darkText }}
                        >
                          {meta.label}
                        </span>
                        <p className="text-sm font-semibold">{t.subject}</p>
                      </div>
                      {t.description ? (
                        <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">{t.description}</p>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}
          </>
        )}
      </div>
    </section>
  );
}

/* ---------------- Frekwencja ---------------- */

type AttKind = "obecnosc" | "spoznienie" | "nieobecnosc" | "usprawiedliwiona" | "zwolnienie" | "brak";

function attKind(type: string): AttKind {
  const t = type.toLowerCase();
  if (t.includes("uspraw")) return "usprawiedliwiona";
  if (t.includes("zwoln")) return "zwolnienie";
  if (t.includes("nieobec")) return "nieobecnosc";
  if (t.includes("spóź") || t.includes("spoz")) return "spoznienie";
  if (t.includes("obec")) return "obecnosc";
  return "brak";
}

const ATT_META: Record<AttKind, { label: string; color: string }> = {
  obecnosc: { label: "Obecność", color: COLORS.attGreen },
  spoznienie: { label: "Spóźnienie", color: COLORS.spoznienie },
  nieobecnosc: { label: "Nieobecność", color: COLORS.attRed },
  usprawiedliwiona: { label: "Usprawiedliwiona", color: COLORS.usprawiedliwiona },
  zwolnienie: { label: "Zwolnienie", color: COLORS.zwolnienie },
  brak: { label: "Niewpisana", color: COLORS.attGray },
};

function AttStatusIcon({ kind, size = 30 }: { kind: AttKind; size?: number }) {
  const meta = ATT_META[kind];
  const glyph = Math.round(size * 0.58);
  return (
    <span
      aria-label={meta.label}
      className="flex shrink-0 items-center justify-center rounded-full"
      style={{ width: size, height: size, backgroundColor: meta.color, color: "#FFFFFF" }}
    >
      {kind === "obecnosc" ? (
        <Smile size={glyph} aria-hidden />
      ) : kind === "nieobecnosc" ? (
        <X size={glyph} aria-hidden strokeWidth={3} />
      ) : kind === "spoznienie" ? (
        <Clock size={glyph} aria-hidden />
      ) : kind === "usprawiedliwiona" ? (
        <FileCheck2 size={glyph} aria-hidden />
      ) : kind === "zwolnienie" ? (
        <HeartPulse size={glyph} aria-hidden />
      ) : (
        <Smile size={glyph} aria-hidden style={{ opacity: 0.65 }} />
      )}
    </span>
  );
}

type AttSubTab = "tydzien" | "statystyki" | "przedmioty";

// Statystyki z eduVulcan czasem przychodzą spakowane w jeden wpis:
// wartość „331 / 11 / 92 / 1 / 2" i opis „Semestr 1: obecności /
// nieobecności / usprawiedliwione / spóźnienia / zwolnienia". Taki
// zapis jest nieczytelny, więc rozbijamy go na osobne pozycje —
// każda liczba dostaje własny opis w osobnym wierszu.
type ParsedStat =
  | { kind: "single"; label: string; value: string }
  | { kind: "group"; title: string; items: { label: string; value: string }[] };

// Kolejność kategorii w grupie statystyk semestru: najpierw
// obecności, potem usprawiedliwione, nieobecności, spóźnienia
// i zwolnienia (liczby nadal mapowane na opisy w kolejności źródła).
const STAT_CATEGORY_ORDER = ["obecności", "usprawiedliwione", "nieobecności", "spóźnienia", "zwolnienia"];

function statCategoryRank(label: string): number {
  const lower = label.toLowerCase();
  const idx = STAT_CATEGORY_ORDER.findIndex((c) => lower.includes(c));
  return idx === -1 ? STAT_CATEGORY_ORDER.length : idx;
}

function parseStat(s: { label: string; value: string }): ParsedStat {
  const valueParts = s.value.split("/").map((p) => p.trim()).filter(Boolean);
  if (valueParts.length <= 1) return { kind: "single", label: s.label, value: s.value };
  const colonIdx = s.label.indexOf(":");
  const title = colonIdx >= 0 ? s.label.slice(0, colonIdx).trim() : "";
  const rest = colonIdx >= 0 ? s.label.slice(colonIdx + 1).trim() : s.label;
  const labelParts = rest.split("/").map((p) => p.trim()).filter(Boolean);
  if (labelParts.length !== valueParts.length) {
    return { kind: "single", label: s.label, value: s.value };
  }
  return {
    kind: "group",
    title,
    items: valueParts
      .map((value, i) => ({ label: labelParts[i] ?? "", value }))
      .sort((a, b) => statCategoryRank(a.label) - statCategoryRank(b.label)),
  };
}

function statItemColor(label: string): string | undefined {
  const t = label.toLowerCase();
  if (t.includes("nieobec")) return COLORS.nieobecnosc;
  if (t.includes("uspraw")) return COLORS.usprawiedliwiona;
  if (t.includes("spóź") || t.includes("spoz")) return COLORS.spoznienie;
  if (t.includes("zwoln")) return COLORS.zwolnienie;
  if (t.includes("obec")) return COLORS.obecnosc;
  return undefined;
}

function capitalizeLabel(label: string): string {
  const trimmed = label.trim();
  if (!trimmed) return trimmed;
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

function entryMatchesLesson(
  entry: AttendanceEntry,
  lesson: PlanDay["lessons"][number],
  index: number,
): boolean {
  const detail = entry.detail.toLowerCase();
  if (!detail) return false;
  if (detail.includes(lesson.subject.toLowerCase())) return true;
  if (lesson.start && detail.includes(lesson.start)) return true;
  const numPatterns = [`${index + 1}.`, `lekcja ${index + 1}`, `godz. ${index + 1}`, `godzina ${index + 1}`];
  if (numPatterns.some((pat) => detail.includes(pat))) return true;
  return false;
}

function AttendanceSection({
  stats,
  entries,
  plan,
}: {
  stats: Snapshot["attendance"]["stats"];
  entries: AttendanceEntry[];
  plan: PlanDay[];
}) {
  const planByKey = useMemo(() => {
    const map = new Map<string, PlanDay>();
    for (const day of plan) {
      const d = planDayDate(day);
      if (d) map.set(dateKey(d), day);
    }
    return map;
  }, [plan]);

  const entriesByKey = useMemo(() => {
    const map = new Map<string, AttendanceEntry[]>();
    for (const e of entries) {
      const d = parseDatePrefix(e.date);
      if (!d) continue;
      const key = dateKey(d);
      const arr = map.get(key) ?? [];
      arr.push(e);
      map.set(key, arr);
    }
    return map;
  }, [entries]);

  const absenceKeys = useMemo(() => {
    const set = new Set<string>();
    for (const [key, arr] of entriesByKey) {
      if (arr.some((e) => attKind(e.type) === "nieobecnosc")) set.add(key);
    }
    return set;
  }, [entriesByKey]);

  const anchor = useMemo(() => {
    const today = new Date();
    if (planByKey.has(dateKey(today)) || entriesByKey.has(dateKey(today))) return today;
    const candidates: Date[] = [];
    for (const day of plan) {
      const d = planDayDate(day);
      if (d) candidates.push(d);
    }
    for (const e of entries) {
      const d = parseDatePrefix(e.date);
      if (d) candidates.push(d);
    }
    if (candidates.length > 0) {
      candidates.sort((a, b) => b.getTime() - a.getTime());
      const newest = candidates[0];
      if (newest) return newest;
    }
    return today;
  }, [plan, entries, planByKey, entriesByKey]);

  const dates = useMemo(() => weekDates(anchor), [anchor]);
  const [selectedKey, setSelectedKey] = useState<string>(() => dateKey(anchor));
  const [subTab, setSubTab] = useState<AttSubTab>("tydzien");

  const selectedPlanDay = planByKey.get(selectedKey) ?? null;
  const selectedEntries = entriesByKey.get(selectedKey) ?? [];

  type DayLessonRow = {
    subject: string;
    start: string;
    end: string;
    num: number;
    kind: AttKind;
    rawType: string;
  };

  const dayRows: DayLessonRow[] = useMemo(() => {
    const lessons = selectedPlanDay?.lessons ?? [];
    if (lessons.length > 0) {
      const used = new Set<number>();
      return lessons.map((lesson, i) => {
        let foundIdx = selectedEntries.findIndex(
          (e, ei) => !used.has(ei) && entryMatchesLesson(e, lesson, i),
        );
        if (foundIdx < 0 && selectedEntries.length === lessons.length && !used.has(i)) {
          foundIdx = i;
        }
        if (foundIdx >= 0) {
          used.add(foundIdx);
          const entry = selectedEntries[foundIdx];
          if (entry) {
            return {
              subject: lesson.subject,
              start: lesson.start,
              end: lesson.end,
              num: i + 1,
              kind: attKind(entry.type),
              rawType: entry.type,
            };
          }
        }
        return {
          subject: lesson.subject,
          start: lesson.start,
          end: lesson.end,
          num: i + 1,
          kind: "brak" as AttKind,
          rawType: "",
        };
      });
    }
    // Brak planu na ten dzień — pokaż same wpisy frekwencji, jeśli są.
    return selectedEntries.map((e, i) => ({
      subject: e.detail ? e.detail : ATT_META[attKind(e.type)].label,
      start: "",
      end: "",
      num: i + 1,
      kind: attKind(e.type),
      rawType: e.type,
    }));
  }, [selectedPlanDay, selectedEntries]);

  const weekPercent = useMemo(() => {
    let present = 0;
    let known = 0;
    for (const d of dates) {
      const key = dateKey(d);
      const dayPlan = planByKey.get(key);
      const dayEntries = entriesByKey.get(key) ?? [];
      if (dayPlan && dayPlan.lessons.length > 0) {
        for (let i = 0; i < dayPlan.lessons.length; i++) {
          const lesson = dayPlan.lessons[i];
          if (!lesson) continue;
          const entry = dayEntries.find((e) => entryMatchesLesson(e, lesson, i));
          const matched = entry ?? (dayEntries.length === dayPlan.lessons.length ? dayEntries[i] : undefined);
          if (matched) {
            known += 1;
            if (attKind(matched.type) === "obecnosc") present += 1;
          }
        }
      } else {
        for (const e of dayEntries) {
          known += 1;
          if (attKind(e.type) === "obecnosc") present += 1;
        }
      }
    }
    return known > 0 ? Math.round((present / known) * 100) : null;
  }, [dates, planByKey, entriesByKey]);

  const subjectStats = useMemo(() => {
    const map = new Map<string, { total: number; present: number; absent: number; known: number }>();
    for (const day of plan) {
      const d = planDayDate(day);
      if (!d) continue;
      const key = dateKey(d);
      const dayEntries = entriesByKey.get(key) ?? [];
      day.lessons.forEach((lesson, i) => {
        const cur = map.get(lesson.subject) ?? { total: 0, present: 0, absent: 0, known: 0 };
        cur.total += 1;
        const entry =
          dayEntries.find((e) => entryMatchesLesson(e, lesson, i)) ??
          (dayEntries.length === day.lessons.length ? dayEntries[i] : undefined);
        if (entry) {
          cur.known += 1;
          const k = attKind(entry.type);
          if (k === "obecnosc") cur.present += 1;
          if (k === "nieobecnosc") cur.absent += 1;
        }
        map.set(lesson.subject, cur);
      });
    }
    return [...map.entries()]
      .map(([subject, v]) => ({ subject, ...v }))
      .sort((a, b) => a.subject.localeCompare(b.subject, "pl"));
  }, [plan, entriesByKey]);

  if (stats.length === 0 && entries.length === 0 && plan.length === 0) {
    return <SectionEmpty text="Brak danych o frekwencji w ostatnio pobranych danych." />;
  }

  return (
    <div className="flex flex-col gap-4">
      <h2 className="text-xl font-bold" style={{ color: COLORS.accent }}>
        Frekwencja
      </h2>
      <SubTabs
        label="Widok frekwencji"
        value={subTab}
        onChange={setSubTab}
        tabs={[
          { id: "tydzien", label: "Tydzień" },
          { id: "statystyki", label: "Statystyki" },
          { id: "przedmioty", label: "Przedmioty" },
        ]}
      />

      {subTab === "tydzien" ? (
        <>
          <WeekStrip
            dates={dates}
            selectedKey={selectedKey}
            onSelect={setSelectedKey}
            absenceKeys={absenceKeys}
            label="Tydzień frekwencji"
          />
          <div className="border-t border-[var(--border)]">
            {dayRows.length === 0 ? (
              <p className="px-1 py-6 text-sm text-[var(--dim)]">Brak lekcji tego dnia.</p>
            ) : (
              <ul className="divide-y divide-[var(--border)]">
                {dayRows.map((row, i) => (
                  <li key={`${row.num}-${row.subject}-${i}`} className="flex items-center gap-3 px-2 py-3">
                    <AttStatusIcon kind={row.kind} size={30} />
                    <div className="min-w-0 flex-1">
                      <p
                        className="text-lg font-medium leading-snug"
                        style={row.kind === "brak" ? { color: "var(--dim)" } : undefined}
                      >
                        {row.subject}
                      </p>
                      <p className="mt-0.5 text-sm tabular-nums text-[var(--dim)]">
                        {row.start && row.end ? `${row.num}. ${row.start}-${row.end}` : `${row.num}.`}
                        {row.kind === "brak"
                          ? " · Niewpisana"
                          : row.rawType
                            ? ` · ${ATT_META[row.kind].label}`
                            : ""}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="pt-2">
            <h3 className="text-lg font-semibold tracking-wide">LEGENDA</h3>
            <div className="mt-3 flex flex-col gap-2.5">
              {(Object.keys(ATT_META) as AttKind[]).map((k) => (
                <span key={k} className="flex items-center gap-3 text-sm">
                  <AttStatusIcon kind={k} size={24} />
                  {k === "brak" ? "Niewpisana — lekcja jeszcze nieodbyta / brak wpisu" : ATT_META[k].label}
                </span>
              ))}
            </div>
            <p className="mt-4 text-sm leading-relaxed text-[var(--dim)]">
              Szare lekcje to te jeszcze nieodbyte albo bez wpisu w dzienniku — pojawią się w kolorze, gdy nauczyciel uzupełni frekwencję.
            </p>
          </div>
        </>
      ) : null}

      {subTab === "statystyki" ? (
        <div className="flex flex-col gap-4">
          <Card label="Obecność w tygodniu">
            <div className="px-5 py-4">
              <div className="flex items-baseline justify-between">
                <h3 className="font-semibold">Obecność w tygodniu</h3>
                {weekPercent !== null ? (
                  <span className="text-base font-bold" style={{ color: COLORS.obecnosc }}>
                    {weekPercent}%
                  </span>
                ) : null}
              </div>
              {weekPercent !== null ? (
                <div className="mt-4 h-2 overflow-hidden rounded-full" style={{ backgroundColor: COLORS.chip }}>
                  <div
                    className="h-full rounded-full"
                    style={{ width: `${weekPercent}%`, backgroundColor: COLORS.obecnosc }}
                  />
                </div>
              ) : (
                <p className="mt-3 text-sm text-[var(--dim)]">Brak wpisów frekwencji w tym tygodniu.</p>
              )}
            </div>
          </Card>
          {stats.length > 0 ? (
            <Card label="Statystyki semestru">
              <div className="px-5 py-4">
                <h3 className="font-semibold">Statystyki semestru</h3>
                <div className="mt-4 flex flex-col gap-5">
                  {stats.map((s, si) => {
                    const parsed = parseStat(s);
                    if (parsed.kind === "group") {
                      return (
                        <div key={`${s.label}-${si}`}>
                          {parsed.title ? (
                            <p className="text-sm font-semibold">{parsed.title}</p>
                          ) : null}
                          <ul className="mt-2 divide-y divide-[var(--border)] overflow-hidden rounded-[12px]" style={{ backgroundColor: COLORS.chip }}>
                            {parsed.items.map((item, ii) => {
                              const color = statItemColor(item.label);
                              return (
                                <li
                                  key={`${item.label}-${ii}`}
                                  className="flex items-center justify-between gap-4 px-4 py-3"
                                >
                                  <span className="flex min-w-0 items-center gap-2.5">
                                    {color ? (
                                      <span
                                        aria-hidden
                                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                                        style={{ backgroundColor: color }}
                                      />
                                    ) : null}
                                    <span className="text-sm leading-snug">{capitalizeLabel(item.label)}</span>
                                  </span>
                                  <span className="shrink-0 text-lg font-bold tabular-nums" style={color ? { color } : undefined}>
                                    {item.value}
                                  </span>
                                </li>
                              );
                            })}
                          </ul>
                        </div>
                      );
                    }
                    const pctMatch = /(\d+(?:[.,]\d+)?)\s*%/.exec(parsed.value);
                    const pct = pctMatch ? Number((pctMatch[1] ?? "0").replace(",", ".")) : null;
                    const isPercent = parsed.value.includes("%");
                    const color =
                      pct !== null && isPercent
                        ? pct >= 90
                          ? COLORS.obecnosc
                          : pct >= 75
                            ? COLORS.spoznienie
                            : COLORS.nieobecnosc
                        : statItemColor(parsed.label);
                    return (
                      <div
                        key={`${s.label}-${si}`}
                        className="flex items-center justify-between gap-4 rounded-[12px] px-4 py-3"
                        style={{ backgroundColor: COLORS.chip }}
                      >
                        <span className="flex min-w-0 items-center gap-2.5">
                          {color ? (
                            <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />
                          ) : null}
                          <span className="text-sm leading-snug">{parsed.label}</span>
                        </span>
                        <span className="shrink-0 text-lg font-bold tabular-nums" style={color ? { color } : undefined}>
                          {parsed.value}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </Card>
          ) : (
            <SectionEmpty text="Brak statystyk semestru w pobranych danych." />
          )}
          <div>
            <h3 className="text-lg font-semibold tracking-wide">LEGENDA</h3>
            <div className="mt-3 flex flex-col gap-2.5">
              {(Object.keys(ATT_META) as AttKind[]).map((k) => (
                <span key={k} className="flex items-center gap-3 text-sm">
                  <AttStatusIcon kind={k} size={24} />
                  {k === "brak" ? "Niewpisana — lekcja jeszcze nieodbyta / brak wpisu" : ATT_META[k].label}
                </span>
              ))}
            </div>
          </div>
        </div>
      ) : null}

      {subTab === "przedmioty" ? (
        subjectStats.length === 0 ? (
          <SectionEmpty text="Brak danych per przedmiot — pojawi się, gdy plan i frekwencja będą w migawce." />
        ) : (
          <Card label="Frekwencja per przedmiot">
            <ul className="divide-y divide-[var(--border)]">
              {subjectStats.map((s) => {
                const pct = s.known > 0 ? Math.round((s.present / s.known) * 100) : null;
                return (
                  <li key={s.subject} className="px-4 py-3">
                    <div className="flex items-baseline justify-between gap-3">
                      <p className="font-semibold">{s.subject}</p>
                      {pct !== null ? (
                        <span className="shrink-0 font-bold" style={{ color: COLORS.obecnosc }}>
                          {pct}%
                        </span>
                      ) : (
                        <span className="shrink-0 text-sm text-[var(--dim)]">brak wpisów</span>
                      )}
                    </div>
                    <p className="mt-1 text-sm text-[var(--dim)]">
                      Lekcji w planie: {s.total}
                      {s.known > 0 ? ` · wpisanych: ${s.known} · obecna: ${s.present}` : ""}
                      {s.absent > 0 ? ` · nieobecna: ${s.absent}` : ""}
                    </p>
                    {pct !== null ? (
                      <div className="mt-2 h-2 overflow-hidden rounded-full" style={{ backgroundColor: COLORS.chip }}>
                        <div className="h-full rounded-full" style={{ width: `${pct}%`, backgroundColor: COLORS.obecnosc }} />
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </Card>
        )
      ) : null}
    </div>
  );
}

/* ---------------- Oceny ---------------- */

// Średnia przedmiotu WYŁĄCZNIE z eduVulcan. Panel nigdy nie liczy
// średniej sam z ocen — gdy dziennik jej nie podaje, zwracane jest
// null i badge średniej się nie pokazuje (wcześniejsze własne
// wyliczenie średniej ważonej dawało wyniki niezgodne z dziennikiem).
// Źródła w kolejności: 1) pole `averages` migawki — średnia przedmiotu
// skopiowana z dziennika; 2) starsze migawki: „śr." dziennika spakowana
// w opisie ocen przez monitoring.
function subjectAverage(
  subject: string,
  list: Grade[],
  averages: { subject: string; average: string }[],
): number | null {
  const key = subject.trim().toLowerCase();
  const entry = averages.find((a) => a.subject.trim().toLowerCase() === key);
  if (entry) {
    const v = Number(entry.average.replace(",", ".").trim());
    if (Number.isFinite(v)) return v;
  }
  for (const g of list) {
    const m = /śr\.\s*([0-9]+(?:[.,][0-9]+)?)/.exec(g.description);
    if (m?.[1]) {
      const v = Number(m[1].replace(",", "."));
      if (Number.isFinite(v)) return v;
    }
  }
  return null;
}

// Średnia z dwoma miejscami po przecinku, jak w dzienniku („4,06").
function formatAvg(v: number): string {
  return v.toFixed(2).replace(".", ",");
}

// Kolor badża średniej na planie lekcji w skali 1–6: zielony od 4,5,
// niebieski od 3,5, żółty od 2,5, czerwony poniżej — ta sama skala
// kolorów co reszta panelu.
function avgBadgeColor(v: number): string {
  if (v >= 4.5) return COLORS.obecnosc;
  if (v >= 3.5) return COLORS.accent;
  if (v >= 2.5) return COLORS.spoznienie;
  return COLORS.nieobecnosc;
}

// Szczegóły oceny: za co (opis/kategoria), waga i nauczyciel. Nowe migawki niosą wagę i nauczyciela w osobnych polach;
// starsze pakują je w opis („kartkówka, waga 2, Domagała Magdalena,
// śr. 4,06") — wtedy wyciągamy je z opisu, a w opisie zostaje sama
// kategoria. Spakowana „śr." nie trafia do opisu, bo to średnia
// dziennika — pokazuje ją osobno nagłówek przedmiotu (subjectAverage).
function gradeDetails(g: Grade): { about: string; weight: string; teacher: string } {
  let weight = g.weight ?? "";
  let teacher = g.teacher;
  let about = g.description;
  if (about) {
    const wm = about.match(/,?\s*waga\s+(\d+)/i);
    if (wm) {
      if (!weight) weight = wm[1] ?? "";
      if (!teacher && wm.index !== undefined) {
        const after = about.slice(wm.index + wm[0].length).replace(/^,\s*/, "");
        const tm = after.match(/^([^,]+?)(?:,\s*śr\.|$)/);
        if (tm && tm[1] && !/^śr\./i.test(tm[1])) teacher = tm[1].trim();
      }
    }
    const cut = about.search(/,?\s*(waga\s+\d+|śr\.)/i);
    if (cut >= 0) about = about.slice(0, cut).replace(/,\s*$/, "").trim();
  }
  return { about, weight, teacher };
}

function GradesSection({
  grades,
  averages,
}: {
  grades: Grade[];
  averages: { subject: string; average: string }[];
}) {
  const [detailed, setDetailed] = useState(false);
  const subjects = useMemo(() => {
    const list: { subject: string; grades: Grade[]; avg: number | null }[] = [];
    for (const g of grades) {
      const found = list.find((s) => s.subject === g.subject);
      if (found) found.grades.push(g);
      else list.push({ subject: g.subject, grades: [g], avg: null });
    }
    for (const s of list) {
      s.avg = subjectAverage(s.subject, s.grades, averages);
    }
    return list;
  }, [grades, averages]);

  // „Nowa ocena” = ocena z bieżącego tygodnia (poniedziałek–niedziela),
  // liczona względem dzisiejszej daty — nie względem najnowszej daty w migawce.
  const weekRange = useMemo(() => {
    const monday = mondayOf(new Date());
    const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6);
    return { monday, sunday };
  }, []);

  const isNew = (g: Grade): boolean => {
    const d = parseDatePrefix(g.date);
    if (!d) return false;
    const t = startOfDay(d).getTime();
    return t >= weekRange.monday.getTime() && t <= weekRange.sunday.getTime();
  };

  const newCount = useMemo(() => grades.filter((g) => isNew(g)).length, [grades, weekRange]);

  if (grades.length === 0) {
    return <SectionEmpty text="Brak ocen w ostatnio pobranych danych." />;
  }

  return (
    <section aria-label="Oceny" className="flex flex-col gap-4">
      {newCount > 0 ? (
        <p className="rounded-[var(--radius)] bg-[var(--surface)] px-4 py-3 text-sm font-semibold">
          Nowe oceny: <span className="text-[var(--accent)]">{newCount}</span>
        </p>
      ) : null}
      <div className="flex gap-1 rounded-full bg-[var(--surface)] p-1" role="group" aria-label="Widok ocen">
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

      {subjects.map(({ subject, grades: sg, avg }) => (
        <Card key={subject} label={subject}>
          <div className="flex items-baseline justify-between gap-3 bg-[var(--surface-soft)] px-4 py-2.5">
            <h3 className="text-sm font-semibold">{subject}</h3>
            {avg !== null ? (
              <span className="shrink-0 whitespace-nowrap text-sm font-semibold text-[var(--accent)]">śr. {formatAvg(avg)}</span>
            ) : null}
          </div>
          {!detailed ? (
            <div className="flex flex-wrap gap-2 p-4">
              {sg.map((g, i) => (
                <span
                  key={`${g.date}-${g.grade}-${i}`}
                  aria-label={`Ocena ${g.grade}${isNew(g) ? ", nowa" : ""}`}
                  className="flex h-9 min-w-9 items-center justify-center rounded-[10px] px-2 text-sm font-bold"
                  style={
                    isNew(g)
                      ? { backgroundColor: COLORS.newGreen, color: "#FFFFFF" }
                      : { backgroundColor: COLORS.chip, color: "#F3F7FC" }
                  }
                >
                  {g.grade}
                </span>
              ))}
            </div>
          ) : (
            <ul className="divide-y divide-[var(--border)]">
              {sg.map((g, i) => {
                const det = gradeDetails(g);
                return (
                  <li key={`${g.date}-${g.grade}-${i}`} className="flex items-center gap-3 px-4 py-2.5">
                    <span
                      aria-label={`Ocena ${g.grade}${isNew(g) ? ", nowa" : ""}`}
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] text-sm font-bold"
                      style={
                        isNew(g)
                          ? { backgroundColor: COLORS.newGreen, color: "#FFFFFF" }
                          : { backgroundColor: COLORS.chip, color: "#F3F7FC" }
                      }
                    >
                      {g.grade}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="font-medium">{det.about || "Ocena"}</p>
                      <p className="text-sm text-[var(--dim)]">
                        {g.date}
                        {det.weight ? ` · waga ${det.weight}` : ""}
                        {det.teacher ? ` · ${det.teacher}` : ""}
                      </p>
                    </div>
                    {isNew(g) ? (
                      <span
                        className="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold text-white"
                        style={{ backgroundColor: COLORS.newGreen }}
                      >
                        Nowa
                      </span>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      ))}
    </section>
  );
}

/* ---------------- Sprawdziany i zadania ---------------- */

type TaskFilter = "wszystko" | "sprawdziany" | "kartkowki" | "zadania";

function taskKindOf(t: TaskItem): "sprawdzian" | "kartkowka" | "zadanie" {
  const k = t.kind.toLowerCase();
  if (k.includes("sprawdzian")) return "sprawdzian";
  if (k.includes("kartk")) return "kartkowka";
  return "zadanie";
}

const TASK_META = {
  sprawdzian: { label: "Sprawdzian", color: COLORS.sprawdzian },
  kartkowka: { label: "Kartkówka", color: COLORS.kartkowka },
  zadanie: { label: "Zadanie", color: COLORS.zadanie },
} as const;

function diffDays(a: Date, b: Date): number {
  return Math.round((startOfDay(a).getTime() - startOfDay(b).getTime()) / 86400000);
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

// Etykieta rodzaju pozycji w zakładce zadań: kolorowy tekst
// (SPRAWDZIAN / KARTKÓWKA / ZADANIE albo surowy rodzaj z dziennika).
function taskKindLabel(t: TaskItem): { label: string; color: string } {
  const k = taskKindOf(t);
  if (k === "sprawdzian") return { label: "SPRAWDZIAN", color: COLORS.sprawdzian };
  if (k === "kartkowka") return { label: "KARTKÓWKA", color: COLORS.kartkowka };
  return { label: t.kind ? t.kind.toUpperCase() : "ZADANIE", color: COLORS.zadanie };
}

function TasksSection({ tasks }: { tasks: TaskItem[] }) {
  const [filter, setFilter] = useState<TaskFilter>("wszystko");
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
    const meta = taskKindLabel(t);
    const rel = relativeLabel(parseDatePrefix(t.date));
    return (
      <Card key={`${t.date}-${t.subject}-${i}`} label={t.subject}>
        <div className="px-4 py-3">
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs font-bold tracking-wide" style={{ color: meta.color }}>
              {meta.label}
            </span>
            {rel ? (
              <span
                className="rounded-full px-2.5 py-1 text-xs font-semibold text-[var(--accent)]"
                style={{ backgroundColor: COLORS.chip }}
              >
                {rel}
              </span>
            ) : null}
          </div>
          <p className="mt-1.5 text-sm font-semibold">{t.subject}</p>
          {t.description ? (
            <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">{t.description}</p>
          ) : null}
          <p className="mt-1.5 text-xs tabular-nums text-[var(--dim)]">{t.date}</p>
        </div>
      </Card>
    );
  };

  const filterChips: { id: TaskFilter; label: string }[] = [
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
                : "rounded-full px-4 text-sm font-medium"
            }
            style={filter === chip.id ? undefined : { backgroundColor: COLORS.chip }}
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
            className="flex items-center justify-between rounded-full px-4 text-sm font-semibold"
            style={{ backgroundColor: COLORS.chip }}
          >
            Archiwum ({archive.length})
            <ChevronRight
              size={17}
              aria-hidden
              className={`text-[var(--dim)] transition-transform ${showArchive ? "rotate-90" : ""}`}
            />
          </button>
          {showArchive ? <div className="flex flex-col gap-3">{archive.map(renderTask)}</div> : null}
        </>
      ) : null}
    </section>
  );
}
