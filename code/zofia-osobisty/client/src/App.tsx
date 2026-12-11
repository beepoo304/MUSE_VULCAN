import { useEffect, useMemo, useState, type ReactNode } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import {
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Clock,
  KeyRound,
  Loader2,
  Mail,
  Minus,
  RefreshCw,
  Smile,
  Star,
  UserCheck,
  X,
} from "lucide-react";
import { api, type ApiResponse } from "./api";

// Układ, kolejność zakładek i wielkości czcionek są ustandaryzowane z
// panelami rodzicielskimi Eli i Zośki oraz panelem „Ela osobisty" (ten
// sam komponentowy wzorzec): Frekwencja pierwsza i domyślna, potem
// Wiadomości, Plan lekcji, Oceny i Zadania i sprawdziany; wiersz
// „Pobrano: …” z przyciskiem „Odśwież” pod zakładkami i status
// odświeżania na żądanie (kolejka / pobieranie / zawieszone) dokładnie
// jak w panelu rodzicielskim Zośki; badże zadań/sprawdzianów/kartkówek na
// planie lekcji, średnia ocen przy przedmiocie na planie i w zakładce
// Oceny, te same ikony i legenda frekwencji oraz ten sam znacznik
// nowych zadań. Liczba nieprzeczytanych wiadomości jest pokazana tylko
// raz — jako badż przy zakładce Wiadomości (bez osobnego czerwonego
// pola, które powielałoby tę samą informację).

type Snapshot = ApiResponse<typeof api, "getSnapshot">;
type Message = Snapshot["messages"][number];
type PlanDay = Snapshot["plan"][number];
type AttendanceEntry = Snapshot["attendance"]["entries"][number];
type Grade = Snapshot["grades"][number];
type TaskItem = Snapshot["tasks"][number];
type Average = Snapshot["averages"][number];
type BodyRequest = Snapshot["bodyRequests"][number];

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

// Sama godzina hh:mm (Europe/Warsaw) — do jednolinijkowych statusów
// odświeżania: „Pobieram… rozpoczęto 13:10”, „W kolejce · zgłoszono 13:10”.
function formatCzas(iso: string): string {
  return new Intl.DateTimeFormat("pl-PL", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Europe/Warsaw",
  }).format(new Date(iso));
}

function parseDatePrefix(value: string): Date | null {
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (iso) {
    const [, y = "1970", m = "1", d = "1"] = iso;
    const dt = new Date(Number(y), Number(m) - 1, Number(d));
    return Number.isNaN(dt.getTime()) ? null : dt;
  }
  const pl = /^(\d{2})\.(\d{2})\.(\d{4})/.exec(value);
  if (pl) {
    const [, d = "1", m = "1", y = "1970"] = pl;
    const dt = new Date(Number(y), Number(m) - 1, Number(d));
    return Number.isNaN(dt.getTime()) ? null : dt;
  }
  // Polish long form e.g. "piątek, 27 listopada 2026" / "27 listopada"
  return null;
}

function unreadCount(data: Snapshot): number {
  return data.messages.filter((m) => !m.read).length;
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

const SEEN_TASKS_STORAGE_KEY = "zofia-osobisty:seen-task-keys:v1";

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

// Bieżąca zakładka jest trzymana w sessionStorage, żeby odświeżanie
// danych (odpytywanie co 5 s, a w razie przeładowania widoku przez
// powłokę także remontowanie aplikacji) NIGDY nie wracało na domyślną
// Frekwencję — panel zostaje na zakładce, na której był użytkownik.
const TAB_STORAGE_KEY = "zofia-osobisty:active-tab:v1";

function loadStoredTab(): TabId {
  try {
    const raw = window.sessionStorage.getItem(TAB_STORAGE_KEY);
    return TABS.some((t) => t.id === raw) ? (raw as TabId) : "frekwencja";
  } catch {
    return "frekwencja";
  }
}

function storeTab(id: TabId): void {
  try {
    window.sessionStorage.setItem(TAB_STORAGE_KEY, id);
  } catch {
    // Brak sessionStorage — zakładka działa wtedy tylko w pamięci.
  }
}

export function App() {
  const [tab, setTabState] = useState<TabId>(loadStoredTab);
  const setTab = (id: TabId) => {
    storeTab(id);
    setTabState(id);
  };
  // Znacznik nowych zadań: klucze pozycji, które panel już pokazał.
  // null = jeszcze nie wczytano z localStorage. Pierwsze wczytanie ustala
  // bazę (wszystkie bieżące pozycje jako widziane), więc znacznik zapala
  // się dopiero, gdy w kolejnej migawce pojawi się coś faktycznie nowego.
  const [seenTaskKeys, setSeenTaskKeys] = useState<string[] | null>(null);
  const queryClient = useQueryClient();
  const snapshot = useQuery({
    queryKey: ["snapshot"],
    queryFn: () => api.getSnapshot({}),
    // Podczas odświeżania w tle panel pokazuje cały czas poprzednie
    // dane — nigdy ekran ładowania ani pusty stan — więc widok nie
    // mruga przy każdym odpytaniu co 5 s.
    placeholderData: keepPreviousData,
    // Poll for the whole life of a pending refresh — however long the
    // fetch legitimately takes — so one click fetches and the view
    // finishes updating on its own, with no retry click needed (same
    // as the parent Zośka panel), even past the stale threshold. The
    // same polling covers a pending single-message body fetch, so the
    // body appears in the message view on its own once it is stored.
    refetchInterval: (query) => {
      const d = query.state.data;
      if (!d) return false;
      return d.refreshPending || d.bodyRequests.some((r) => r.status === "oczekuje")
        ? 5000
        : false;
    },
  });
  const data = snapshot.data;

  // Odświeżanie na żądanie, ten sam kontrakt co w panelu Zośki:
  // kliknięcie „Odśwież” wywołuje requestRefresh, które kolejkuje
  // żądanie i od razu uruchamia pobieranie z eduVulcan; stan wraca w
  // getSnapshot (refreshPending / refreshPhase / refreshStale).
  // Status ma być widoczny OD RAZU po kliknięciu, więc moment
  // kliknięcia trzymamy też lokalnie — zanim serwer zdąży odpowiedzieć,
  // panel pokazuje „W kolejce” z tą godziną jako „Zgłoszono”.
  const [localRequestedAt, setLocalRequestedAt] = useState<string | null>(null);
  const requestRefresh = useMutation({
    mutationFn: async () => await api.requestRefresh({}),
    onMutate: () => {
      setLocalRequestedAt(new Date().toISOString());
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["snapshot"] });
    },
    onError: () => {
      setLocalRequestedAt(null);
    },
  });

  const serverRefreshPending = data?.refreshPending ?? false;
  useEffect(() => {
    if (!localRequestedAt) return;
    // Serwer przejął stan (żądanie jest u niego oczekujące) albo nowa
    // migawka już zapisana — lokalny znacznik nie jest już potrzebny.
    if (serverRefreshPending) {
      setLocalRequestedAt(null);
      return;
    }
    if (data?.fetchedAt && new Date(data.fetchedAt).getTime() >= new Date(localRequestedAt).getTime()) {
      setLocalRequestedAt(null);
    }
  }, [localRequestedAt, serverRefreshPending, data?.fetchedAt]);

  const refreshPending = serverRefreshPending || localRequestedAt !== null;
  const refreshStale = data?.refreshStale ?? false;
  const refreshRequestedAt = data?.refreshRequestedAt ?? localRequestedAt;
  const refreshStartedAt = data?.refreshStartedAt ?? null;
  const refreshPhase: "brak" | "kolejka" | "pobieranie" = serverRefreshPending
    ? (data?.refreshPhase ?? "kolejka")
    : localRequestedAt !== null
      ? "kolejka"
      : "brak";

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
          <h1 className="text-3xl font-semibold tracking-tight">Zośka</h1>
          <p className="mt-1 text-sm text-[var(--dim)]">
            Dziennik eduVulcan
            {data?.hasSnapshot && data.fetchedAt
              ? ` · ostatnia aktualizacja: ${formatStan(data.fetchedAt)}`
              : ""}
          </p>
        </header>

        {/* Kolejność gałęzi jest celowa: gdy dane już są, treść zostaje
            na ekranie ZAWSZE — także gdy odpytanie w tle się nie uda
            albo trwa. Ekran ładowania i karta błędu pokazują się tylko
            przed pierwszym wczytaniem, więc odświeżanie nie mruga
            i nie gubi bieżącej zakładki ani jej stanu. */}
        {data && !data.hasSnapshot ? (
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
              pending={refreshPending}
              stale={refreshStale}
              requestedAt={refreshRequestedAt}
              startedAt={refreshStartedAt}
              phase={refreshPhase}
              refreshStatus={localRequestedAt !== null ? "oczekuje" : (data.refreshStatus ?? null)}
              completedAt={data.refreshCompletedAt ?? null}
              timings={data.refreshTimings ?? null}
              sending={requestRefresh.isPending}
              failed={requestRefresh.isError}
              onRefresh={() => requestRefresh.mutate()}
            />

            {tab === "wiadomosci" ? (
              <MessagesSection messages={data.messages} bodyRequests={data.bodyRequests} />
            ) : null}
            {tab === "plan" ? <PlanSection plan={data.plan} averages={data.averages} tasks={data.tasks} /> : null}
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
        ) : (
          <p className="flex items-center justify-center gap-2.5 py-10 text-center text-[var(--dim)]">
            <Loader2 size={18} className="animate-spin text-[var(--accent)]" aria-hidden />
            Wczytuję panel Zośki…
          </p>
        )}
      </main>
    </div>
  );
}

// Wiersz statusu — wspólny standard wszystkich czterech paneli
// (ela / zoska / ela-osobisty / zofia-osobisty), identyczny układ
// i teksty: po lewej „Pobrano: dd.MM.yyyy HH:mm” w JEDNEJ linii
// (data i godzina nigdy nie łamią się na dwie linie), po prawej
// przycisk tekstowy „↻ Odśwież” (ikona + tekst). Kliknięcie startuje
// pobieranie z eduVulcan na żądanie (requestRefresh) — nie tylko
// przeładowanie zapisanej migawki. Przycisk pokazuje „↻ Ponów”
// TYLKO po błędzie albo zawieszeniu pobierania (starsze niż
// 10 minut); w trakcie normalnego pobierania zostaje „Odśwież”
// ze spinnerem.
//
// Status odświeżania pod wierszem jest krótki, bez akapitów
// wyjaśniających:
//   ⟳ Pobieram… rozpoczęto 13:10
//   ◷ W kolejce · zgłoszono 13:10
//   ⚠ Nie udało się odświeżyć
// Linia z czasami etapów (kolejka / pobieranie / zapis / łącznie)
// NIGDY nie jest ucinana — zawija się na kolejne linie i zawsze
// widać ją w całości.
// Gdy pobieranie się zakończy, saveSnapshot unieważnia zapytanie,
// „Pobrano” i „ostatnia aktualizacja” w nagłówku zmieniają się na
// nowe, a linia statusu znika (refreshPending = false).
type RefreshTimings = {
  queueMs: number | null;
  fetchMs: number | null;
  saveMs: number | null;
  totalMs: number | null;
};
function formatMs(ms: number | null): string {
  return ms === null ? "—" : `${Math.max(0, Math.round(ms / 1000))} s`;
}
// Linia czasów etapów odświeżania, identyczna we wszystkich panelach:
// „✓ Wykonano 13:11 · kolejka 2 s · pobieranie 41 s · zapis 1 s · łącznie 44 s”
// Wyświetlana w całości — zawija się, nie jest przycinana (bez truncate).
function timingsLine(t: RefreshTimings | null): string {
  if (!t) return "";
  return ` · kolejka ${formatMs(t.queueMs)} · pobieranie ${formatMs(t.fetchMs)} · zapis ${formatMs(t.saveMs)} · łącznie ${formatMs(t.totalMs)}`;
}
function StanRow({
  fetchedAt,
  pending,
  stale,
  requestedAt,
  startedAt,
  phase,
  refreshStatus,
  completedAt,
  timings,
  sending,
  failed,
  onRefresh,
}: {
  fetchedAt: string | null;
  pending: boolean;
  stale: boolean;
  requestedAt: string | null;
  startedAt: string | null;
  phase: "brak" | "kolejka" | "pobieranie";
  refreshStatus: "oczekuje" | "w_trakcie" | "wykonane" | "czesciowe" | "blad" | null;
  completedAt: string | null;
  timings: RefreshTimings | null;
  sending: boolean;
  failed: boolean;
  onRefresh: () => void;
}) {
  const fetching = pending && !stale;
  const queued = fetching && phase === "kolejka";
  const downloading = fetching && phase === "pobieranie";
  const retry = stale || failed || (!pending && refreshStatus === "blad");
  const terminal =
    !pending && !retry && (refreshStatus === "wykonane" || refreshStatus === "czesciowe")
      ? refreshStatus
      : null;
  const startedLabel = startedAt ?? requestedAt;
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
      {/* Slot statusu ma STAŁĄ wysokość (dwie linie text-sm), zarezerwowaną
          zawsze — także gdy żaden status nie jest pokazywany. Dzięki temu
          pojawianie się i znikanie linii statusu przy odpytywaniu co 5 s
          (kolejka → pobieranie → wykonano) nie przesuwa treści poniżej
          ani o piksel: widok nie podskakuje i nie mruga. */}
      <div className="mt-1.5 min-h-12">
        {queued ? (
          <p role="status" className="flex items-center gap-2 whitespace-nowrap text-sm text-[var(--dim)]">
            <Clock size={14} className="shrink-0 text-[var(--amber)]" aria-hidden />
            W kolejce{requestedAt ? ` · zgłoszono ${formatCzas(requestedAt)}` : ""}
          </p>
        ) : null}
        {downloading ? (
          <p role="status" className="flex items-center gap-2 whitespace-nowrap text-sm text-[var(--dim)]">
            <Loader2 size={14} className="shrink-0 animate-spin text-[var(--accent)]" aria-hidden />
            Pobieram…{startedLabel ? ` rozpoczęto ${formatCzas(startedLabel)}` : ""}
          </p>
        ) : null}
        {terminal ? (
          <p role="status" className="text-sm leading-relaxed text-[var(--dim)]">
            {terminal === "wykonane" ? "✓ Wykonano" : "◐ Częściowo"}
            {completedAt ? ` ${formatCzas(completedAt)}` : ""}
            {timingsLine(timings)}
          </p>
        ) : null}
        {retry ? (
          <p role="status" className="text-sm font-medium leading-relaxed text-[var(--warn)]">
            ⚠ Błąd{completedAt ? ` ${formatCzas(completedAt)}` : ""}{timingsLine(timings)}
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
      <h2 className="mt-4 text-xl font-semibold">Wymagane zalogowanie do eduVulcan</h2>
      <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-[var(--dim)]">
        Ten panel pokazuje Twoje dane z dziennika eduVulcan: plan, oceny, sprawdziany i zadania,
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
  bodyRequests: BodyRequest[];
}) {
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const queryClient = useQueryClient();
  // Treść wiadomości pobiera się WYŁĄCZNIE na żądanie: dopiero
  // kliknięcie ikonki odświeżania w widoku pojedynczej wiadomości
  // wywołuje requestMessageBody. Samo otwarcie wiadomości niczego nie
  // pobiera, a pełne odświeżenie panelu pobiera tylko listę
  // wiadomości (nagłówki), nigdy treści. Kliknięcie zaznaczamy też
  // lokalnie, żeby status „W kolejce” był widoczny od razu.
  const [localBodyKeys, setLocalBodyKeys] = useState<Record<string, true>>({});
  const fetchBody = useMutation({
    mutationFn: async (m: Message) =>
      await api.requestMessageBody({
        messageSender: m.sender,
        messageSubject: m.subject,
        messageDate: m.date,
      }),
    onMutate: (m) => {
      setLocalBodyKeys((prev) => ({
        ...prev,
        [messageKeyOf(m.sender, m.subject, m.date)]: true,
      }));
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["snapshot"] });
    },
    onError: (_error, m) => {
      setLocalBodyKeys((prev) => {
        const next = { ...prev };
        delete next[messageKeyOf(m.sender, m.subject, m.date)];
        return next;
      });
    },
  });

  // Gdy serwer zwróci własne żądanie dla wiadomości, lokalny znacznik
  // przestaje być potrzebny — stan przejmuje odpowiedź getSnapshot.
  useEffect(() => {
    setLocalBodyKeys((prev) => {
      const keys = Object.keys(prev);
      if (keys.length === 0) return prev;
      const serverKeys = new Set(
        bodyRequests.map((r) => messageKeyOf(r.messageSender, r.messageSubject, r.messageDate)),
      );
      const next = { ...prev };
      let changed = false;
      for (const k of keys) {
        if (serverKeys.has(k)) {
          delete next[k];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [bodyRequests]);

  const selected =
    messages.find((m) => messageKeyOf(m.sender, m.subject, m.date) === selectedKey) ?? null;

  if (selected) {
    const key = messageKeyOf(selected.sender, selected.subject, selected.date);
    const bodyRequest =
      bodyRequests.find(
        (r) => messageKeyOf(r.messageSender, r.messageSubject, r.messageDate) === key,
      ) ?? null;
    return (
      <MessageDetail
        message={selected}
        bodyRequest={bodyRequest}
        localPending={localBodyKeys[key] === true}
        fetchFailed={fetchBody.isError}
        onFetchBody={() => fetchBody.mutate(selected)}
        onBack={() => setSelectedKey(null)}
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
  bodyRequest,
  localPending,
  fetchFailed,
  onFetchBody,
  onBack,
}: {
  message: Message;
  bodyRequest: BodyRequest | null;
  localPending: boolean;
  fetchFailed: boolean;
  onFetchBody: () => void;
  onBack: () => void;
}) {
  const hasBody = message.body.trim().length > 0;
  // Pobieranie treści na żądanie: oczekujące żądanie (z serwera albo
  // dopiero co kliknięte lokalnie) pokazuje status w jednej kolumnie;
  // żądanie zakończone błędem wraca do przycisku z komunikatem.
  const bodyPending = !hasBody && (bodyRequest?.status === "oczekuje" || localPending);
  const bodyStarted = bodyRequest?.startedAt != null;
  const bodyFailed = !hasBody && !bodyPending && (bodyRequest?.status === "blad" || fetchFailed);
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
          ) : bodyPending ? (
            <p role="status" className="flex items-center gap-2 whitespace-nowrap text-sm text-[var(--dim)]">
              {bodyStarted ? (
                <Loader2 size={14} className="shrink-0 animate-spin text-[var(--accent)]" aria-hidden />
              ) : (
                <Clock size={14} className="shrink-0 text-[var(--amber)]" aria-hidden />
              )}
              {bodyStarted ? "Pobieram treść…" : "W kolejce"}
            </p>
          ) : (
            <div className="flex flex-col items-start gap-3">
              <p className="text-sm text-[var(--dim)]">Treść jeszcze niepobrana.</p>
              {bodyFailed ? (
                <p className="text-sm text-[var(--warn)]">⚠ Nie udało się pobrać treści</p>
              ) : null}
              <button
                type="button"
                onClick={onFetchBody}
                aria-label="Pobierz treść wiadomości"
                className="flex items-center gap-2 rounded-full px-4 text-sm font-semibold text-[var(--accent)]"
                style={{ backgroundColor: COLORS.chip }}
              >
                <RefreshCw size={15} aria-hidden />
                Pobierz treść
              </button>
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

function addDays(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function mondayOf(d: Date): Date {
  const base = startOfDay(d);
  const dow = base.getDay();
  const diff = dow === 0 ? -6 : 1 - dow;
  base.setDate(base.getDate() + diff);
  return base;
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
  anchor,
  selectedDay,
  onSelect,
  onPrevWeek,
  onNextWeek,
  dotsForDay,
  changesForDay,
  label,
}: {
  // Poniedziałek pokazywanego tygodnia.
  anchor: Date;
  selectedDay: Date;
  onSelect: (day: Date) => void;
  onPrevWeek: () => void;
  onNextWeek: () => void;
  // Kolorowe kropeczki pod datą: jeden kolor na znacznik tego dnia
  // (w planie: rodzaj zadania/sprawdzianu/kartkówki; we frekwencji:
  // czerwona kropka za nieobecność), jak w panelu Eli osobisty.
  dotsForDay?: (day: Date) => string[];
  // Fioletowy znacznik ⇅ (strzałki pionowe) pod datą w dniach, w których
  // plan ma zastępstwo albo inną zmianę — tylko w planie lekcji.
  changesForDay?: (day: Date) => boolean;
  label: string;
}) {
  const today = new Date();
  const days = weekDates(anchor);
  const monthLabel = MONTH_SHORT[selectedDay.getMonth()] ?? "";
  return (
    <div className="flex items-start gap-1" role="group" aria-label={label}>
      <button
        type="button"
        aria-label="Poprzedni tydzień"
        onClick={onPrevWeek}
        className="mt-2 flex h-9 w-6 shrink-0 items-center justify-center rounded-full text-[var(--dim)]"
      >
        <ChevronLeft size={18} aria-hidden />
      </button>
      <span
        aria-hidden
        className="mt-4 w-7 shrink-0 text-center text-xs font-bold tracking-wide text-[var(--accent)]"
      >
        {monthLabel}
      </span>
      <div className="flex flex-1 items-start justify-between">
        {days.map((day, i) => {
          const isToday = sameDay(day, today);
          const active = sameDay(day, selectedDay);
          const dots = dotsForDay ? dotsForDay(day) : [];
          const hasChange = changesForDay ? changesForDay(day) : false;
          const dayLabel = new Intl.DateTimeFormat("pl-PL", {
            weekday: "long",
            day: "numeric",
            month: "long",
          }).format(day);
          return (
            <button
              key={dateKey(day)}
              type="button"
              aria-pressed={active}
              aria-label={hasChange ? `${dayLabel} — zastępstwo lub zmiana w planie` : dayLabel}
              onClick={() => onSelect(day)}
              className="flex w-9 flex-col items-center gap-1 py-1"
            >
              <span
                className={`text-sm ${active || isToday ? "font-bold text-[var(--accent)]" : "text-[var(--dim)]"}`}
              >
                {WEEK_SHORT[i]}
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
                  <span key={di} className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: color }} />
                ))}
              </span>
              {changesForDay ? (
                <span
                  aria-hidden
                  className="flex h-3 items-center justify-center text-[11px] font-bold leading-none"
                  style={{ color: COLORS.zwolnienie }}
                >
                  {hasChange ? "⇅" : ""}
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
    <div className="flex gap-7 overflow-x-auto border-b border-[var(--border)]" role="group" aria-label={label}>
      {tabs.map((t) => {
        const active = value === t.id;
        return (
          <button
            key={t.id}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(t.id)}
            className={
              active
                ? "-mb-px shrink-0 border-b-2 border-[var(--accent)] pb-2 text-base font-bold text-[var(--accent)]"
                : "shrink-0 pb-2 text-base font-semibold text-[var(--text)]"
            }
          >
            {t.label}
          </button>
        );
      })}
    </div>
  );
}

/* ---------------- Plan ---------------- */

type LessonChange = { kind: "normal" | "change" | "cancelled"; label: string | null };

// Zmiana na lekcji wyprowadzana z tekstu przedmiotu/nauczyciela/sali,
// tak samo jak w panelu Eli osobisty: odwołana, zastępstwo albo inna
// zmiana; bez słów kluczowych nie ma żadnego oznaczenia.
function lessonChange(lesson: PlanDay["lessons"][number]): LessonChange {
  const text = `${lesson.subject} ${lesson.teacher} ${lesson.room}`.toLowerCase();
  if (text.includes("odwołan") || text.includes("odwolan") || text.includes("anulowan")) {
    return { kind: "cancelled", label: "Odwołana" };
  }
  if (text.includes("zastęp") || text.includes("zastep")) {
    return { kind: "change", label: "Zastępstwo" };
  }
  if (text.includes("zmiana") || text.includes("przesuni")) {
    return { kind: "change", label: "Zmiana" };
  }
  return { kind: "normal", label: null };
}

function isChangedLesson(lesson: PlanDay["lessons"][number]): boolean {
  return lessonChange(lesson).kind !== "normal";
}

type PlanSubTab = "plan" | "zastepstwa";

type Lesson = PlanDay["lessons"][number];

function PlanSection({ plan, averages, tasks }: { plan: PlanDay[]; averages: Average[]; tasks: TaskItem[] }) {
  // Średnia przedmiotu NIE jest liczona w panelu — to wartość, którą
  // pokazuje sam eduVulcan, skopiowana przez monitoring do migawki
  // (pole `averages`) i wyświetlana dosłownie, np. „45,50”. Dopasowanie
  // po nazwie przedmiotu bez względu na wielkość liter i białe znaki;
  // przedmiot bez średniej z eduVulcan nie ma badża — panel niczego
  // nie wylicza ani nie dopisuje sam.
  const avgBySubject = useMemo(() => {
    const map = new Map<string, string>();
    for (const a of averages) {
      const text = a.average.trim();
      if (text) map.set(a.subject.trim().toLowerCase(), text);
    }
    return map;
  }, [averages]);

  const byKey = useMemo(() => {
    const map = new Map<string, PlanDay>();
    for (const day of plan) {
      const d = planDayDate(day);
      if (d) map.set(dateKey(d), day);
    }
    return map;
  }, [plan]);

  const baseDate = useMemo(() => {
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

  const [subTab, setSubTab] = useState<PlanSubTab>("plan");
  const [weekOffset, setWeekOffset] = useState(0);
  const [selectedDay, setSelectedDay] = useState<Date | null>(null);

  // Zadania/sprawdziany/kartkówki pogrupowane po dniu i przedmiocie —
  // dopasowanie po dacie (dzień migawki zadania = dzień planu) i
  // przedmiocie (bez względu na wielkość liter i białe znaki), jak
  // średnia ocen. Pozycja bez rozpoznawalnej daty nie dostaje badża —
  // szczegóły są w zakładce „Sprawdziany i zadania”.
  const tasksByDaySubject = useMemo(() => {
    const map = new Map<string, Map<string, TaskItem[]>>();
    for (const t of tasks) {
      const d = parseDatePrefix(t.date);
      if (!d) continue;
      const dayMap = map.get(dateKey(d)) ?? new Map<string, TaskItem[]>();
      const key = t.subject.trim().toLowerCase();
      const arr = dayMap.get(key) ?? [];
      arr.push(t);
      dayMap.set(key, arr);
      map.set(dateKey(d), dayMap);
    }
    return map;
  }, [tasks]);

  // Kropeczki pod datami w kalendarzu planu: dla każdego dnia jedna
  // kropeczka na rodzaj pozycji z tego dnia (sprawdzian i kartkówka tego
  // samego dnia = dwie kropeczki), w kolorach badży z zakładki zadań.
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

  // Wszystkie pozycje zadań pogrupowane po dniu — widok dnia pokazuje je
  // także wtedy, gdy migawka nie ma planu na ten dzień (np. sprawdzian
  // wpisany na przyszły tydzień, zanim pojawi się plan).
  const tasksByDay = useMemo(() => {
    const map = new Map<string, TaskItem[]>();
    for (const t of tasks) {
      const d = parseDatePrefix(t.date);
      if (!d) continue;
      const key = dateKey(d);
      const arr = map.get(key) ?? [];
      arr.push(t);
      map.set(key, arr);
    }
    return map;
  }, [tasks]);

  // Dni, w których plan ma choć jedną zmienioną lekcję — znacznik ⇅ pod
  // datą w pasku tygodnia planu.
  const changedDayKeys = useMemo(() => {
    const set = new Set<string>();
    for (const day of plan) {
      if (!day.lessons.some(isChangedLesson)) continue;
      const d = planDayDate(day);
      if (d) set.add(dateKey(d));
    }
    return set;
  }, [plan]);

  if (plan.length === 0) {
    return <SectionEmpty text="Brak planu lekcji w ostatnio pobranych danych." />;
  }

  const anchor = mondayOf(addDays(baseDate, weekOffset * 7));
  const dates = weekDates(anchor);
  const today = new Date();
  const activeDay =
    selectedDay && dates.some((d) => sameDay(d, selectedDay))
      ? selectedDay
      : (dates.find((d) => sameDay(d, today)) ??
        dates.find((d) => byKey.has(dateKey(d))) ??
        anchor);
  const selectedKey = dateKey(activeDay);
  const selectedPlanDay = byKey.get(selectedKey) ?? null;
  const tasksBySubject = tasksByDaySubject.get(selectedKey) ?? new Map<string, TaskItem[]>();
  const selectedDayTasks = tasksByDay.get(selectedKey) ?? [];
  // Pozycje dnia, których przedmiot nie występuje w planie tego dnia —
  // nie mają lekcji, do której mógłby przyczepić się badż, więc są
  // pokazane osobno pod listą lekcji (albo zamiast niej).
  const unmatchedDayTasks = selectedPlanDay
    ? selectedDayTasks.filter(
        (t) =>
          !selectedPlanDay.lessons.some(
            (l) => l.subject.trim().toLowerCase() === t.subject.trim().toLowerCase(),
          ),
      )
    : selectedDayTasks;
  const isTodaySelected = sameDay(activeDay, today);

  const weekPlanDays = dates
    .map((date) => ({ date, day: byKey.get(dateKey(date)) ?? null }))
    .filter((x): x is { date: Date; day: PlanDay } => x.day !== null);
  const weekChangesCount = weekPlanDays.reduce(
    (n, x) => n + x.day.lessons.filter(isChangedLesson).length,
    0,
  );

  const dotsForDay = (day: Date): string[] =>
    (taskDotsByKey.get(dateKey(day)) ?? []).map((dot) => dot.color);

  const itemsOf = (day: PlanDay, onlyChanged: boolean): { lesson: Lesson; num: number }[] =>
    day.lessons
      .map((lesson, i) => ({ lesson, num: i + 1 }))
      .filter(({ lesson }) => !onlyChanged || isChangedLesson(lesson));

  return (
    <section aria-label="Plan lekcji" className="flex flex-col gap-4">
      <h2 className="text-xl font-bold text-[var(--accent)]">Plan lekcji</h2>
      <SubTabs
        label="Plan i zastępstwa"
        value={subTab}
        onChange={setSubTab}
        tabs={[
          { id: "plan", label: "Plan" },
          { id: "zastepstwa", label: "Zastępstwa" },
        ]}
      />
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
        changesForDay={(d) => changedDayKeys.has(dateKey(d))}
        label="Tydzień planu"
      />
      {subTab === "zastepstwa" ? (
        weekChangesCount === 0 ? (
          <SectionEmpty text="Brak zastępstw i zmian w planie w tym tygodniu." />
        ) : (
          <div className="flex flex-col gap-3">
            <p className="text-sm font-semibold">
              Zmiany w tym tygodniu: <span style={{ color: COLORS.spoznienie }}>{weekChangesCount}</span>
            </p>
            {weekPlanDays.map(({ date, day }) =>
              day.lessons.some(isChangedLesson) ? (
                <div key={dateKey(date)} className="flex flex-col gap-1">
                  <h3 className="text-sm font-semibold capitalize text-[var(--dim)]">
                    {new Intl.DateTimeFormat("pl-PL", {
                      weekday: "long",
                      day: "numeric",
                      month: "long",
                    }).format(date)}
                  </h3>
                  <PlanLessonList
                    items={itemsOf(day, true)}
                    avgBySubject={avgBySubject}
                    tasksBySubject={tasksByDaySubject.get(dateKey(date)) ?? new Map()}
                    isToday={sameDay(date, today)}
                  />
                </div>
              ) : null,
            )}
          </div>
        )
      ) : !selectedPlanDay ? (
        selectedDayTasks.length > 0 ? (
          <DayTasksList tasks={selectedDayTasks} />
        ) : (
          <SectionEmpty text="Brak lekcji tego dnia w pobranych danych." />
        )
      ) : (
        <>
          <PlanLessonList
            items={itemsOf(selectedPlanDay, false)}
            avgBySubject={avgBySubject}
            tasksBySubject={tasksBySubject}
            isToday={isTodaySelected}
          />
          {unmatchedDayTasks.length > 0 ? <DayTasksList tasks={unmatchedDayTasks} /> : null}
        </>
      )}
    </section>
  );
}

// Pozycje zadań/sprawdzianów/kartkówek wybranego dnia w planie — pełne
// karty jak w zakładce zadań (rodzaj w kolorze, przedmiot, opis), bo
// dzień może nie mieć planu lekcji, a sprawdzian ma być mimo to
// widoczny po dotknięciu dnia z kropeczką.
function DayTasksList({ tasks }: { tasks: TaskItem[] }) {
  return (
    <div className="flex flex-col gap-3">
      <h3 className="text-sm font-semibold">Zadania i sprawdziany tego dnia</h3>
      {tasks.map((t, i) => {
        const meta = taskKindLabel(t);
        return (
          <Card key={`${t.date}-${t.subject}-${t.kind}-${i}`} label={t.subject}>
            <div className="px-4 py-3">
              <span className="text-xs font-bold tracking-wide" style={{ color: meta.color }}>
                {meta.label}
              </span>
              <p className="mt-1.5 text-sm font-semibold">{t.subject}</p>
              {t.description ? (
                <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">{t.description}</p>
              ) : null}
            </div>
          </Card>
        );
      })}
    </div>
  );
}

// Wiersze lekcji jak w panelu Eli osobisty i oryginalnej apce
// eduVulcan: niebieski numer „1.”, przedmiot text-sm, godziny i sala
// text-xs pod spodem, badże zadań małymi literami pod przedmiotem,
// oznaczenie zmiany jako chip, a średnia przedmiotu z eduVulcan jako
// kolorowy badż z samą liczbą w prawej kolumnie. Bieżąca lekcja jest
// podświetlona na całej szerokości wiersza.
function PlanLessonList({
  items,
  avgBySubject,
  tasksBySubject,
  isToday,
}: {
  items: { lesson: Lesson; num: number }[];
  avgBySubject: Map<string, string>;
  tasksBySubject: Map<string, TaskItem[]>;
  isToday: boolean;
}) {
  if (items.length === 0) {
    return <p className="py-4 text-sm text-[var(--dim)]">Brak lekcji tego dnia.</p>;
  }
  const nowMin = nowWarsawMinutes();
  return (
    <ul className="-mx-4 divide-y divide-[var(--border)]">
      {items.map(({ lesson, num }) => {
        const change = lessonChange(lesson);
        const startMin = timeToMinutes(lesson.start);
        const endMin = timeToMinutes(lesson.end);
        const isCurrent =
          isToday && startMin !== null && endMin !== null && nowMin >= startMin && nowMin < endMin;
        const avg = avgBySubject.get(lesson.subject.trim().toLowerCase()) ?? null;
        const avgValue = avg !== null ? parseAverageValue(avg) : null;
        const lessonTasks = tasksBySubject.get(lesson.subject.trim().toLowerCase()) ?? [];
        const numberColor = isCurrent
          ? "var(--on-accent)"
          : change.kind === "cancelled"
            ? "var(--warn)"
            : change.kind === "change"
              ? "var(--amber)"
              : "var(--accent)";
        return (
          <li
            key={`${lesson.start}-${lesson.subject}-${num}`}
            className={`flex items-center gap-3 px-4 py-3 ${isCurrent ? "bg-[var(--accent)] text-[var(--on-accent)]" : ""}`}
            aria-current={isCurrent ? "true" : undefined}
          >
            <span aria-hidden className="w-7 shrink-0 text-base font-bold" style={{ color: numberColor }}>
              {num}.
            </span>
            <div className="min-w-0 flex-1">
              <p
                className={`text-sm font-semibold leading-snug ${change.kind === "cancelled" ? "line-through opacity-70" : ""}`}
              >
                {lesson.subject}
              </p>
              {lessonTasks.length > 0 ? (
                <p className="mt-1 flex flex-wrap gap-1.5">
                  {lessonTasks.map((t, ti) => {
                    const meta = TASK_META[taskKindOf(t)];
                    return (
                      <span
                        key={`${t.date}-${t.kind}-${ti}`}
                        aria-label={`${meta.label} z przedmiotu ${lesson.subject} tego dnia`}
                        className="rounded px-1.5 py-0.5 text-[11px] font-bold leading-none"
                        style={{ backgroundColor: meta.color, color: COLORS.darkText }}
                      >
                        {meta.label.toLowerCase()}
                      </span>
                    );
                  })}
                </p>
              ) : null}
              <p
                className="text-xs tabular-nums text-[var(--dim)]"
                style={isCurrent ? { color: "var(--on-accent)", opacity: 0.85 } : undefined}
              >
                {lesson.start}-{lesson.end}
                {lesson.room ? `, sala ${lesson.room}` : ""}
                {lesson.teacher ? ` · ${lesson.teacher}` : ""}
              </p>
            </div>
            {change.label ? (
              <span
                className="shrink-0 rounded-full bg-[var(--surface-soft)] px-2.5 py-1 text-xs font-semibold"
                style={{
                  color: isCurrent ? "var(--on-accent)" : numberColor,
                  backgroundColor: isCurrent ? "rgba(11,20,36,0.18)" : undefined,
                }}
              >
                {change.label}
              </span>
            ) : null}
            {avg !== null ? (
              <span
                aria-label={`Średnia z przedmiotu ${lesson.subject} według eduVulcan: ${avg}`}
                className="flex h-8 w-14 shrink-0 items-center justify-center whitespace-nowrap rounded-lg px-1 text-sm font-bold tabular-nums"
                style={
                  isCurrent
                    ? { backgroundColor: "rgba(11,20,36,0.18)", color: "var(--on-accent)" }
                    : {
                        backgroundColor: avgValue !== null ? avgBadgeColor(avgValue) : COLORS.chip,
                        color: avgValue !== null ? COLORS.darkText : "var(--text)",
                      }
                }
              >
                {avg}
              </span>
            ) : (
              // Stała prawa kolumna: bez średniej zostaje pusty slot tej
              // samej szerokości, więc badże wszystkich lekcji stoją w
              // jednej pionowej linii, a wartość nigdy się nie łamie.
              <span aria-hidden className="w-14 shrink-0" />
            )}
          </li>
        );
      })}
    </ul>
  );
}

/* ---------------- Frekwencja ---------------- */

type AttKind = "obecnosc" | "spoznienie" | "nieobecnosc" | "usprawiedliwiona" | "zwolnienie" | "inne" | "brak";

function attKind(type: string): AttKind {
  const t = type.toLowerCase();
  if (t.includes("niewpis")) return "brak";
  if (t.includes("nieobec")) return "nieobecnosc";
  if (t.includes("uspraw")) return "usprawiedliwiona";
  if (t.includes("zwoln")) return "zwolnienie";
  if (t.includes("spóź") || t.includes("spoz")) return "spoznienie";
  if (t.includes("obec")) return "obecnosc";
  return "inne";
}

const ATT_META: Record<AttKind, { label: string; color: string; letter: string }> = {
  obecnosc: { label: "Obecność", color: "#2E9E4F", letter: "O" },
  spoznienie: { label: "Spóźnienie", color: COLORS.spoznienie, letter: "S" },
  nieobecnosc: { label: "Nieobecność", color: "#D93A3A", letter: "N" },
  usprawiedliwiona: { label: "Usprawiedliwiona", color: COLORS.usprawiedliwiona, letter: "U" },
  zwolnienie: { label: "Zwolnienie", color: COLORS.zwolnienie, letter: "Z" },
  inne: { label: "Inne", color: COLORS.attGray, letter: "·" },
  brak: { label: "Niewpisana", color: COLORS.attGray, letter: "–" },
};

// Ikona statusu jak w panelu Eli osobisty i oryginalnej apce
// eduVulcan: zielona buźka = obecność, czerwony X = nieobecność,
// zegar = spóźnienie, ptaszek = usprawiedliwiona, litera Z =
// zwolnienie, szary minus = niewpisana / jeszcze nieodbyta.
function AttStatusIcon({ kind, size = 32 }: { kind: AttKind; size?: number }) {
  const dim = Math.max(12, Math.round(size * 0.53));
  const style =
    kind === "obecnosc"
      ? { backgroundColor: "#2E9E4F", color: "#FFFFFF" }
      : kind === "nieobecnosc"
        ? { backgroundColor: "#D93A3A", color: "#FFFFFF" }
        : kind === "spoznienie"
          ? { backgroundColor: COLORS.spoznienie, color: COLORS.darkText }
          : kind === "usprawiedliwiona"
            ? { backgroundColor: COLORS.usprawiedliwiona, color: COLORS.darkText }
            : kind === "zwolnienie"
              ? { backgroundColor: COLORS.zwolnienie, color: COLORS.darkText }
              : { backgroundColor: COLORS.chip, color: "var(--dim)" };
  return (
    <span
      aria-label={ATT_META[kind].label}
      className="flex shrink-0 items-center justify-center rounded-full"
      style={{ ...style, width: size, height: size }}
    >
      {kind === "obecnosc" ? (
        <Smile size={dim} aria-hidden />
      ) : kind === "nieobecnosc" ? (
        <X size={dim} aria-hidden />
      ) : kind === "spoznienie" ? (
        <Clock size={dim} aria-hidden />
      ) : kind === "usprawiedliwiona" ? (
        <Check size={dim} aria-hidden />
      ) : kind === "brak" ? (
        <Minus size={dim} aria-hidden />
      ) : (
        <span className="text-sm font-bold" aria-hidden>
          {ATT_META[kind].letter}
        </span>
      )}
    </span>
  );
}

type AttSubTab = "tydzien" | "statystyki" | "przedmioty";

function percentColor(value: string): string | undefined {
  const n = Number.parseFloat(value.replace("%", "").replace(",", "."));
  if (Number.isNaN(n) || !value.includes("%")) return undefined;
  if (n >= 90) return COLORS.obecnosc;
  if (n >= 75) return COLORS.spoznienie;
  return COLORS.nieobecnosc;
}

// Kolejność kategorii w statystykach semestru: najpierw obecności,
// potem usprawiedliwione, nieobecności, spóźnienia i zwolnienia —
// jak w panelu Eli osobisty.
const STAT_CATEGORY_ORDER = ["obecności", "usprawiedliwione", "nieobecności", "spóźnienia", "zwolnienia"];

function statCategoryRank(label: string): number {
  const lower = label.toLowerCase();
  const idx = STAT_CATEGORY_ORDER.findIndex((c) => lower.includes(c));
  return idx === -1 ? STAT_CATEGORY_ORDER.length : idx;
}

// Monitoring zapisuje statystyki semestru jako jedną pozycję łączoną:
// etykieta „Semestr 1: obecności / nieobecności / usprawiedliwione /
// spóźnienia / zwolnienia" i wartość „331 / 11 / 92 / 1 / 2". Rozbijamy
// ją na osobne wpisy — każda liczba z własnym opisem („Semestr 1 —
// obecności": „331") — mapując liczby na kategorie w kolejności ze
// źródła i porządkując kategorie wg STAT_CATEGORY_ORDER. Pozycje,
// których nie da się jednoznacznie rozbić, zostają bez zmian.
function expandStats(
  stats: Snapshot["attendance"]["stats"],
): { label: string; value: string }[] {
  type Expanded = { label: string; value: string; group: number; rank: number; idx: number };
  const out: Expanded[] = [];
  stats.forEach((s, si) => {
    const valueParts = s.value.split("/").map((v) => v.trim());
    const labelParts = s.label.split("/").map((v) => v.trim());
    const allNumeric = valueParts.length > 1 && valueParts.every((v) => /^\d+$/.test(v));
    if (allNumeric && labelParts.length === valueParts.length) {
      let prefix = "";
      const categories = labelParts.map((part, i) => {
        if (i === 0) {
          const colon = part.indexOf(":");
          if (colon >= 0) {
            prefix = part.slice(0, colon).trim();
            return part.slice(colon + 1).trim();
          }
        }
        return part;
      });
      categories.forEach((cat, i) => {
        out.push({
          label: prefix ? `${prefix} — ${cat}` : cat,
          value: valueParts[i] ?? "",
          group: si,
          rank: statCategoryRank(cat),
          idx: i,
        });
      });
    } else {
      out.push({ label: s.label, value: s.value, group: si, rank: statCategoryRank(s.label), idx: 0 });
    }
  });
  out.sort((a, b) => a.group - b.group || a.rank - b.rank || a.idx - b.idx);
  return out.map(({ label, value }) => ({ label, value }));
}

function isPercentStat(s: { label: string; value: string }): boolean {
  const lower = s.label.toLowerCase();
  return s.value.includes("%") && (lower.includes("frekwencja") || lower.includes("obecność"));
}

// Siatka statystyk jak w panelu Eli osobisty: każdy wpis to osobny
// kafelek z liczbą i jej opisem pod spodem; statystyka procentowa
// frekwencji zajmuje całą szerokość i ma większą liczbę.
function StatsGrid({ stats }: { stats: Snapshot["attendance"]["stats"] }) {
  const entries = expandStats(stats);
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
      {entries.map((s) => {
        const percent = isPercentStat(s);
        return (
          <div
            key={s.label}
            className={`rounded-xl px-3.5 py-3 ${percent ? "col-span-2 sm:col-span-3" : ""}`}
            style={{ backgroundColor: COLORS.chip }}
          >
            <p
              className={`${percent ? "text-3xl" : "text-xl"} font-semibold tabular-nums`}
              style={{ color: percentColor(s.value) }}
            >
              {s.value}
            </p>
            <p className="mt-0.5 text-xs text-[var(--dim)]">{s.label}</p>
          </div>
        );
      })}
    </div>
  );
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

function isFutureLesson(day: Date, lesson: PlanDay["lessons"][number]): boolean {
  const today = new Date();
  if (startOfDay(day).getTime() > startOfDay(today).getTime()) return true;
  if (sameDay(day, today)) {
    const startMin = timeToMinutes(lesson.start);
    if (startMin !== null && startMin > nowWarsawMinutes()) return true;
  }
  return false;
}

type DayLessonRow = {
  subject: string;
  start: string;
  end: string;
  num: number;
  kind: AttKind;
  rawType: string;
  future: boolean;
};

// Cały dzień szkolny: każda lekcja z planu na ten dzień ze swoim
// statusem frekwencji, a bez wpisu — szara „brak" (niewpisana /
// jeszcze nieodbyta). Dopasowanie wpisu do lekcji po przedmiocie,
// godzinie albo numerze lekcji w opisie wpisu; gdy liczby wpisów i
// lekcji są równe, działa też dopasowanie pozycyjne.
function matchDayRows(
  day: Date,
  planDay: PlanDay | null,
  dayEntries: AttendanceEntry[],
): DayLessonRow[] {
  const lessons = planDay?.lessons ?? [];
  if (lessons.length > 0) {
    const used = new Set<number>();
    return lessons.map((lesson, i) => {
      let foundIdx = dayEntries.findIndex(
        (e, ei) => !used.has(ei) && entryMatchesLesson(e, lesson, i),
      );
      if (foundIdx < 0 && dayEntries.length === lessons.length && !used.has(i)) {
        foundIdx = i;
      }
      if (foundIdx >= 0) {
        used.add(foundIdx);
        const entry = dayEntries[foundIdx];
        if (entry) {
          return {
            subject: lesson.subject,
            start: lesson.start,
            end: lesson.end,
            num: i + 1,
            kind: attKind(entry.type),
            rawType: entry.type,
            future: false,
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
        future: isFutureLesson(day, lesson),
      };
    });
  }
  // Brak planu na ten dzień — pokaż same wpisy frekwencji, jeśli są.
  return dayEntries.map((e, i) => ({
    subject: e.detail ? e.detail : ATT_META[attKind(e.type)].label,
    start: "",
    end: "",
    num: i + 1,
    kind: attKind(e.type),
    rawType: e.type,
    future: false,
  }));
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

  const baseDate = useMemo(() => {
    const today = new Date();
    let latest: Date | null = null;
    for (const e of entries) {
      const d = parseDatePrefix(e.date);
      if (d && (latest === null || d.getTime() > latest.getTime())) latest = d;
    }
    if (latest) return latest;
    for (const day of plan) {
      const d = planDayDate(day);
      if (d) return d;
    }
    return today;
  }, [plan, entries]);

  const [subTab, setSubTab] = useState<AttSubTab>("tydzien");
  const [weekOffset, setWeekOffset] = useState(0);
  const [selectedDay, setSelectedDay] = useState<Date | null>(null);

  const anchor = mondayOf(addDays(baseDate, weekOffset * 7));
  const dates = useMemo(() => weekDates(anchor), [anchor]);
  const today = new Date();
  const activeDay =
    selectedDay && dates.some((d) => sameDay(d, selectedDay))
      ? selectedDay
      : (dates.find((d) => sameDay(d, today)) ??
        dates.find((d) => entriesByKey.has(dateKey(d))) ??
        dates.find((d) => planByKey.has(dateKey(d))) ??
        anchor);
  const selectedKey = dateKey(activeDay);
  const selectedPlanDay = planByKey.get(selectedKey) ?? null;
  const selectedEntries = entriesByKey.get(selectedKey) ?? [];
  const dayRows = matchDayRows(activeDay, selectedPlanDay, selectedEntries);
  const dayLabel = new Intl.DateTimeFormat("pl-PL", {
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(activeDay);

  const dotsForDay = (day: Date): string[] =>
    (entriesByKey.get(dateKey(day)) ?? []).some((e) => attKind(e.type) === "nieobecnosc")
      ? ["#ff5252"]
      : [];

  // Obecność w tygodniu liczona z wpisów tego tygodnia, jak w panelu
  // Eli osobisty: spóźnienie liczy się jako obecność, niewpisane
  // wpisy nie wchodzą do mianownika.
  const weekPercent = useMemo(() => {
    let present = 0;
    let counted = 0;
    for (const d of dates) {
      for (const e of entriesByKey.get(dateKey(d)) ?? []) {
        const k = attKind(e.type);
        if (k === "brak") continue;
        counted += 1;
        if (k === "obecnosc" || k === "spoznienie") present += 1;
      }
    }
    return counted > 0 ? (present / counted) * 100 : null;
  }, [dates, entriesByKey]);

  const subjectStats = useMemo(() => {
    const map = new Map<string, { present: number; absent: number; total: number }>();
    for (const day of plan) {
      const d = planDayDate(day);
      if (!d) continue;
      const rows = matchDayRows(d, day, entriesByKey.get(dateKey(d)) ?? []);
      for (const r of rows) {
        if (r.kind === "brak") continue;
        const cur = map.get(r.subject) ?? { present: 0, absent: 0, total: 0 };
        cur.total += 1;
        if (r.kind === "obecnosc" || r.kind === "spoznienie") cur.present += 1;
        if (r.kind === "nieobecnosc") cur.absent += 1;
        map.set(r.subject, cur);
      }
    }
    return [...map.entries()]
      .map(([subject, v]) => ({ subject, ...v }))
      .sort((a, b) => a.subject.localeCompare(b.subject, "pl"));
  }, [plan, entriesByKey]);

  const legendKinds: AttKind[] = [
    "obecnosc",
    "nieobecnosc",
    "spoznienie",
    "usprawiedliwiona",
    "zwolnienie",
    "brak",
  ];

  if (stats.length === 0 && entries.length === 0 && plan.length === 0) {
    return <SectionEmpty text="Brak danych o frekwencji w ostatnio pobranych danych." />;
  }

  const weekPercentLabel =
    weekPercent !== null ? weekPercent.toFixed(1).replace(".", ",") : null;

  return (
    <div className="flex flex-col gap-4">
      <h2 className="text-xl font-bold text-[var(--accent)]">Frekwencja</h2>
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
            label="Tydzień frekwencji"
          />

          <div>
            <h3 className="pb-1 text-sm font-semibold capitalize">{dayLabel}</h3>
            {dayRows.length > 0 ? (
              <ul className="-mx-4 divide-y divide-[var(--border)]">
                {dayRows.map((row, i) => {
                  const grey = row.kind === "brak";
                  return (
                    <li
                      key={`${row.num}-${row.subject}-${i}`}
                      className="flex items-center gap-3 px-4 py-2.5"
                    >
                      <AttStatusIcon kind={row.kind} />
                      <div className="min-w-0 flex-1">
                        <p
                          className={`text-sm font-semibold leading-snug ${grey ? "text-[var(--dim)]" : ""}`}
                        >
                          {row.subject}
                        </p>
                        <p className="text-xs tabular-nums text-[var(--dim)]">
                          {row.start && row.end ? `${row.num}. ${row.start}-${row.end}` : `${row.num}.`}
                          {grey
                            ? row.start
                              ? row.future
                                ? " · jeszcze nieodbyta"
                                : " · niewpisana"
                              : ""
                            : row.rawType && row.kind !== "obecnosc"
                              ? ` · ${ATT_META[row.kind].label}`
                              : ""}
                        </p>
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="py-4 text-sm text-[var(--dim)]">Brak lekcji i wpisów frekwencji tego dnia.</p>
            )}
            {weekPercentLabel !== null ? (
              <p className="pt-3 text-sm text-[var(--dim)]">
                Obecność w tygodniu:{" "}
                <span className="font-semibold text-[var(--accent)]">{weekPercentLabel}%</span>
              </p>
            ) : null}
          </div>

          <div>
            <h3 className="pb-2 text-sm font-bold uppercase tracking-widest text-[var(--dim)]">Legenda</h3>
            <ul className="flex flex-col gap-2.5">
              {legendKinds.map((k) => (
                <li key={k} className="flex items-center gap-3">
                  <AttStatusIcon kind={k} size={24} />
                  <span className="text-sm">
                    {k === "brak" ? "Niewpisana / jeszcze nieodbyta" : ATT_META[k].label}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </>
      ) : null}

      {subTab === "statystyki" ? (
        stats.length > 0 || weekPercent !== null ? (
          <div className="flex flex-col gap-3">
            {weekPercentLabel !== null ? (
              <p className="rounded-[var(--radius)] bg-[var(--surface)] px-4 py-3 text-sm">
                Obecność w tygodniu:{" "}
                <span className="font-semibold text-[var(--accent)]">{weekPercentLabel}%</span>
              </p>
            ) : null}
            {stats.length > 0 ? (
              <StatsGrid stats={stats} />
            ) : (
              <SectionEmpty text="Brak statystyk semestru w pobranych danych." />
            )}
          </div>
        ) : (
          <SectionEmpty text="Brak statystyk frekwencji w ostatnio pobranych danych." />
        )
      ) : null}

      {subTab === "przedmioty" ? (
        subjectStats.length === 0 ? (
          <SectionEmpty text="Brak wpisów frekwencji przypisanych do przedmiotów w pobranych danych." />
        ) : (
          <Card label="Frekwencja per przedmiot">
            <ul className="divide-y divide-[var(--border)]">
              {subjectStats.map((s) => (
                <li key={s.subject} className="px-4 py-3">
                  <div className="flex items-baseline justify-between gap-3">
                    <p className="text-sm font-semibold">{s.subject}</p>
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
          </Card>
        )
      ) : null}
    </div>
  );
}

/* ---------------- Oceny ---------------- */

function gradePoints(grade: string): number | null {
  const t = grade.trim().replace(",", ".");
  if (!/^\d+(?:\.\d+)?$/.test(t)) return null;
  const v = Number(t);
  return v >= 0 && v <= 100 ? v : null;
}

// Średnich panel NIE liczy. Wartość liczbowa średniej z eduVulcan jest
// potrzebna wyłącznie do pokolorowania badża na planie lekcji; sama
// średnia jest zawsze wyświetlana dosłownie tak, jak podaje eduVulcan.
function parseAverageValue(text: string): number | null {
  const m = /-?\d+(?:[.,]\d+)?/.exec(text);
  if (!m) return null;
  const v = Number(m[0].replace(",", "."));
  return Number.isFinite(v) ? v : null;
}

// Średnia do nagłówka przedmiotu w zakładce Oceny: dosłowna wartość
// z eduVulcan, a gdy dziennik podaje ją bez części dziesiętnej —
// z dwoma miejscami po przecinku, jak na ekranie ocen eduVulcan
// („45,50”). To tylko formatowanie tekstu z dziennika, nie obliczenie.
function formatAverageLabel(text: string): string {
  const t = text.trim();
  if (/^-?\d+$/.test(t)) return `${t},00`;
  return t;
}

// Kolor badża średniej na planie lekcji wg jej wartości z eduVulcan:
// zielony od 90, niebieski od 75, żółty od 50, czerwony poniżej —
// ta sama skala kolorów co reszta panelu.
function avgBadgeColor(v: number): string {
  if (v >= 90) return COLORS.obecnosc;
  if (v >= 75) return COLORS.accent;
  if (v >= 50) return COLORS.spoznienie;
  return COLORS.nieobecnosc;
}

// Kolor chipa oceny w zakładce Oceny — jak w panelu Eli osobisty chip
// jest kolorowany wg wartości (u Eli skala 1–6, u Zośki punkty 0–100
// tą samą paletą), nowa ocena zawsze zielona, a zapis nienumeryczny
// (np, x, +…) zostaje na neutralnym tle.
function gradeChipStyle(g: Grade, fresh: boolean): { backgroundColor: string; color: string } {
  if (fresh) return { backgroundColor: COLORS.newGreen, color: "#FFFFFF" };
  const p = gradePoints(g.grade);
  if (p === null) return { backgroundColor: COLORS.chip, color: "#F3F7FC" };
  if (p >= 90) return { backgroundColor: COLORS.obecnosc, color: COLORS.darkText };
  if (p >= 75) return { backgroundColor: COLORS.accent, color: "#FFFFFF" };
  if (p >= 50) return { backgroundColor: COLORS.spoznienie, color: COLORS.darkText };
  return { backgroundColor: COLORS.nieobecnosc, color: COLORS.darkText };
}

// Szczegóły oceny: za co (opis/kategoria), waga i nauczyciel — tak samo jak
// w panelu Eli. Nowe migawki niosą wagę i nauczyciela w osobnych polach;
// starsze pakują je w opis („kartkówka, waga 2, Domagała Magdalena,
// śr. 4,06") — wtedy wyciągamy je z opisu, a w opisie zostaje sama
// kategoria. Spakowana „śr." jest pomijana: średnie pokazuje panel
// wyłącznie z pola `averages` migawki, czyli dokładnie te, które
// wyświetla sam eduVulcan.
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

function GradesSection({ grades, averages }: { grades: Grade[]; averages: Average[] }) {
  const [detailed, setDetailed] = useState(false);
  // Średnia przy przedmiocie pochodzi z migawki — to wartość, którą
  // pokazuje sam eduVulcan. Panel jej nie liczy; przedmiot bez średniej
  // z eduVulcan nie pokazuje żadnej.
  const avgBySubject = useMemo(() => {
    const map = new Map<string, string>();
    for (const a of averages) {
      const text = a.average.trim();
      if (text) map.set(a.subject.trim().toLowerCase(), text);
    }
    return map;
  }, [averages]);
  const subjects = useMemo(() => {
    const list: { subject: string; grades: Grade[]; avg: string | null }[] = [];
    for (const g of grades) {
      const found = list.find((s) => s.subject === g.subject);
      if (found) found.grades.push(g);
      else list.push({ subject: g.subject, grades: [g], avg: null });
    }
    for (const s of list) {
      s.avg = avgBySubject.get(s.subject.trim().toLowerCase()) ?? null;
    }
    return list;
  }, [grades, avgBySubject]);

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
      <div className="flex gap-1 rounded-full bg-[var(--surface-soft)] p-1" role="group" aria-label="Widok ocen">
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
        <p className="rounded-[var(--radius)] bg-[var(--surface)] px-4 py-3 text-sm font-semibold">
          Nowe oceny: <span className="text-[var(--accent)]">{newCount}</span>
        </p>
      ) : null}

      {subjects.map(({ subject, grades: sg, avg }) => (
        <Card key={subject} label={subject}>
          <div className="flex items-baseline justify-between gap-3 bg-[var(--surface-soft)] px-4 py-2.5">
            <h3 className="text-sm font-semibold">{subject}</h3>
            {avg !== null ? (
              <span className="shrink-0 text-sm font-semibold text-[var(--accent)]">śr. {formatAverageLabel(avg)}</span>
            ) : null}
          </div>
          {!detailed ? (
            <div className="flex flex-wrap gap-2 p-4">
              {sg.map((g, i) => (
                <span
                  key={`${g.date}-${g.grade}-${i}`}
                  aria-label={`Ocena ${g.grade}${isNew(g) ? ", nowa" : ""}`}
                  className="flex h-9 min-w-9 items-center justify-center rounded-xl px-2 text-sm font-bold"
                  style={gradeChipStyle(g, isNew(g))}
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
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-sm font-bold"
                      style={gradeChipStyle(g, isNew(g))}
                    >
                      {g.grade}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium">{det.about || "Ocena"}</p>
                      <p className="text-xs text-[var(--dim)]">
                        {g.date}
                        {det.weight ? ` · waga ${det.weight}` : ""}
                        {det.teacher ? ` · ${det.teacher}` : ""}
                        {isNew(g) ? (
                          <span className="font-semibold" style={{ color: COLORS.obecnosc }}>
                            {" · nowa"}
                          </span>
                        ) : null}
                      </p>
                    </div>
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

// Etykieta rodzaju pozycji w zakładce zadań: kolorowy tekst jak u Eli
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
