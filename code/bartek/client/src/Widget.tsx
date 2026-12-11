// The widget: a glanceable view of Bartek's panel, scaled down to the
// widget's frame (small type, wide margins, text wraps instead of being
// cut, no scrolling).
//
// It says one thing: is Bartek at preschool today, and when did he come
// in / go out. The layout is composed by hand from the kit's primitives
// (not the stock layouts) because the stock Status layout truncates the
// long Polish status („W przedszkolu”) and the combined entry/exit line
// at small and medium sizes. Here every line is short enough for the box
// it lands in: at small sizes the status steps down a type size and the
// entry and exit times get a line each; the recent-days list (with
// times) is only added at the large size, where it fits whole.
//
// On the phone the host renders the widget bigger than the audit's
// boxes and crops a little at the edges, so the whole view is scaled
// down defensively: theme.css steps the widget's type scale down and
// grows the frame margin, text-size-adjust stops the webview inflating
// the type, and the card below is capped in width and centered, with
// its own border and padding — every line sits well inside the frame,
// with a margin of safety from the widget's edges, so nothing is cut.
//
// Data comes from the same `getSnapshot` the panel uses — the last
// eduVulcan snapshot saved by the background monitoring.
//
// Refresh on touch: showing the widget queues an on-demand refresh
// (`requestRefresh`, idempotent while one is pending), which instantly
// spawns an agent task that fetches fresh data from eduVulcan and saves
// it via saveSnapshot; while that refresh is pending the snapshot query
// polls every few seconds, and the host's own refresh / the declared
// refreshMinutes re-render the widget with the new data.

import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { widgetId } from "./spaceTarget";
import { Rows, useWidgetSize, WidgetFrame } from "./widget-kit";
import type { ListItem } from "./widget-kit";
import { api, type ApiResponse } from "./api";

type Snapshot = ApiResponse<typeof api, "getSnapshot">;
type AttendanceEntry = Snapshot["attendance"][number];

const DAY_SHORT_FMT = new Intl.DateTimeFormat("pl-PL", { weekday: "short", day: "numeric", month: "short" });
const TIME_FMT = new Intl.DateTimeFormat("pl-PL", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Europe/Warsaw",
});
const TIME_ONLY_FMT = new Intl.DateTimeFormat("pl-PL", {
  hour: "2-digit",
  minute: "2-digit",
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

function unreadLabel(count: number): string {
  return count === 1 ? "1 nieprzeczytana" : `${count} nieprzeczytane`;
}

function isCompactSize(size: string): boolean {
  return size === "small" || size === "watch" || size === "watch_round";
}

/** The status word at a small type size that fits the box with room to
 *  spare: long statuses step down a size, and the class never truncates —
 *  at worst the word wraps. The biggest role used anywhere in the widget
 *  is widget-stat; nothing uses widget-value. */
function stateClass(state: string, compact: boolean): string {
  if (compact) return state.length > 10 ? "widget-title" : "widget-prompt";
  return state.length > 10 ? "widget-prompt" : "widget-stat";
}

/** The framed card the whole widget lives in: white surface, a border,
 *  rounded corners and its own padding, capped in width and centered, so
 *  the content never touches the widget's edges — even where the host
 *  crops a little at the sides, only empty margin is lost — and the
 *  frame is visible as one whole. */
function Panel({ compact, children }: { compact: boolean; children: ReactNode }) {
  return (
    <div
      className="widget-column widget-fill"
      style={{
        background: "var(--surface)",
        border: "1px solid var(--border)",
        borderRadius: 20,
        padding: compact ? 12 : 16,
        overflow: "hidden",
        width: "100%",
        maxWidth: 320,
        marginInline: "auto",
        boxSizing: "border-box",
      }}
    >
      {children}
    </div>
  );
}

function Content({ data, isError }: { data: Snapshot | undefined; isError: boolean }) {
  const size = useWidgetSize();
  const compact = isCompactSize(size);
  const large = size === "large";

  if (!data) {
    return (
      <Panel compact={compact}>
        <div className="widget-column widget-fill" style={{ justifyContent: "center", gap: 4 }}>
          <span className="widget-title">Bartek</span>
          <span className="widget-note widget-dim">{isError ? "Nie udało się wczytać danych" : "Ładowanie…"}</span>
        </div>
      </Panel>
    );
  }

  if (!data.hasSnapshot) {
    return (
      <Panel compact={compact}>
        <div className="widget-column widget-fill" style={{ gap: 6 }}>
          <span className="widget-title">Bartek · dziś</span>
          <span className={`${stateClass("Brak danych", compact)} widget-clamp-2`}>Brak danych</span>
          <span className="widget-note widget-dim widget-clamp-3">
            Panel czeka na pierwsze pobranie danych z eduVulcan.
          </span>
        </div>
      </Panel>
    );
  }

  const today: AttendanceEntry | undefined = data.attendance.find((a) => a.date === todayKey());
  const state = today ? capitalize(today.status) : "Brak wpisu";
  const updatedFull = data.fetchedAt ? `Aktualizacja: ${TIME_FMT.format(new Date(data.fetchedAt))}` : null;
  const updatedShort = data.fetchedAt ? `Aktualizacja ${TIME_ONLY_FMT.format(new Date(data.fetchedAt))}` : null;

  const rows: ListItem[] = data.attendance.slice(0, 4).map((a) => ({
    id: a.date,
    title: capitalize(DAY_SHORT_FMT.format(parseDay(a.date))),
    detail: `${a.entryTime ?? "—"} → ${a.exitTime ?? "—"}`,
  }));

  // The unread count is a plain wrapping line of its own, never a
  // no-wrap chip beside the title: a chip is the widest single element
  // in the widget and the first thing the host's edge crop eats.
  const unread =
    data.unreadCount > 0 ? (
      <span className="widget-note widget-dim">{unreadLabel(data.unreadCount)}</span>
    ) : null;

  let under: ReactNode;
  if (today && compact) {
    under = (
      <>
        <span className="widget-note">Wejście {today.entryTime ?? "—"}</span>
        <span className="widget-note">Wyjście {today.exitTime ?? "—"}</span>
        {unread}
      </>
    );
  } else if (today) {
    under = (
      <>
        <span className="widget-subtitle widget-dim">
          Wejście {today.entryTime ?? "—"} · Wyjście {today.exitTime ?? "—"}
        </span>
        {updatedFull ? <span className="widget-note widget-dim">{updatedFull}</span> : null}
        {unread}
      </>
    );
  } else if (compact) {
    under = (
      <>
        <span className="widget-note widget-dim widget-clamp-2">Brak wpisu na dziś w pobranych danych.</span>
        {updatedShort ? <span className="widget-note widget-dim">{updatedShort}</span> : null}
        {unread}
      </>
    );
  } else {
    under = (
      <>
        <span className="widget-note widget-dim widget-clamp-2">Brak wpisu na dziś w pobranych danych.</span>
        {updatedFull ? <span className="widget-note widget-dim">{updatedFull}</span> : null}
        {unread}
      </>
    );
  }

  return (
    <Panel compact={compact}>
      <div className="widget-column widget-fill" style={{ gap: 6 }}>
        <div className="widget-column" style={{ gap: 3 }}>
          <span className="widget-title">Bartek · dziś</span>
          {/* No line-clamp on the status: the clamp's hidden overflow
              clips descenders (the „p” in „przedszkolu”). The word wraps
              naturally instead — the column has room to grow. */}
          <span className={stateClass(state, compact)} style={{ paddingBottom: 2 }}>{state}</span>
          {under}
        </div>
        {large && rows.length > 0 ? <Rows items={rows} /> : null}
      </div>
    </Panel>
  );
}

export function Widget() {
  const queryClient = useQueryClient();
  const snapshot = useQuery({
    queryKey: ["snapshot"],
    queryFn: () => api.getSnapshot({}),
    // Keep the previous snapshot on screen during background refetches
    // so the widget never blanks while polling.
    placeholderData: keepPreviousData,
    // While a refresh is queued, poll so fresh entry/exit times appear on
    // their own; otherwise check for a newer snapshot once a minute.
    refetchInterval: (query) => (query.state.data?.refreshPending ? 5000 : 60000),
  });

  // Being shown (opened / tapped in the app, or re-rendered by the host)
  // starts an immediate eduVulcan refresh task, once per mount. The
  // request is idempotent server-side while one is already pending.
  const requestRefresh = useMutation({
    mutationFn: async () => await api.requestRefresh({}),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["snapshot"] });
    },
  });
  const queueRefresh = requestRefresh.mutate;
  const queuedRef = useRef(false);
  useEffect(() => {
    if (!queuedRef.current) {
      queuedRef.current = true;
      queueRefresh();
    }
  }, [queueRefresh]);

  return (
    <WidgetFrame surface>
      <div data-widget={widgetId ?? "default"} style={{ display: "contents" }}>
        <Content data={snapshot.data} isError={snapshot.isError} />
      </div>
    </WidgetFrame>
  );
}
