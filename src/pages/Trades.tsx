import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { api, fmt, tone, useApi, type DayPoint, type Note, type Stats, type Trade } from '../api.ts';
import { FilterBar, useFilters } from '../filters.tsx';
import { AutoText, Card, Chip, Empty, Loading, MonthCalendar, Page, StatCards, StatusPill, Tabs } from '../ui.tsx';
import { Spark } from '../charts.tsx';

const VIEWS = [['day', 'Day'], ['all', 'All']] as const;
const PAGE = 50;

export default function Trades() {
  const f = useFilters();
  const [sp, setSp] = useSearchParams();
  const view = sp.get('view') === 'all' ? 'all' : 'day';
  const day = sp.get('day');
  const { data: trades } = useApi<Trade[]>(`/trades?${f.qs}`);
  const { data: stats } = useApi<Stats>(`/stats?${f.qs}`);
  const [preview, setPreview] = useState<Trade | null>(null);

  return (
    <Page crumb={f.kind === 'live' ? 'Tracking' : 'Backtesting'} title="Trades" right={<FilterBar />}>
      <div className="mb-3"><Tabs value={view} onChange={(v) => setSp(v === 'all' ? { view: 'all' } : {})} items={VIEWS} /></div>
      {!trades || !stats ? <Loading /> : trades.length === 0 ? <Card><Empty>沒有交易。</Empty></Card>
        : view === 'day' ? <DayView trades={trades} days={stats.daily} focus={day} onOpen={setPreview} />
          : <AllView trades={trades} stats={stats} onOpen={setPreview} />}
      {preview && <Preview trade={preview} onClose={() => setPreview(null)} />}
    </Page>
  );
}

// ---------- Day 檢視：一天一張卡 ----------

function DayView({ trades, days, focus, onOpen }: { trades: Trade[]; days: DayPoint[]; focus: string | null; onOpen: (t: Trade) => void }) {
  const groups = useMemo(() => {
    const m = new Map<string, Trade[]>();
    for (const t of trades) { if (!m.has(t.date)) m.set(t.date, []); m.get(t.date)!.push(t); }
    return [...m.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  }, [trades]);
  const [limit, setLimit] = useState(15);
  const [open, setOpen] = useState<Set<string>>(new Set(focus ? [focus] : []));
  const jump = (date: string) => {
    const i = groups.findIndex(([d]) => d === date);
    if (i < 0) return;
    if (i >= limit) setLimit(i + 5);
    setOpen((s) => new Set(s).add(date));
    setTimeout(() => document.getElementById(`day-${date}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
  };
  useEffect(() => { if (focus) jump(focus); /* 從月曆點進來時跳到那一天 */ }, [focus]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_260px]">
      <div className="space-y-3">
        {groups.slice(0, limit).map(([date, list]) => (
          <DayCard key={date} date={date} trades={list} expanded={open.has(date)} onOpen={onOpen}
            toggle={() => setOpen((s) => { const n = new Set(s); if (n.has(date)) n.delete(date); else n.add(date); return n; })} />
        ))}
        {groups.length > limit && <button className="btn w-full justify-center" onClick={() => setLimit(limit + 15)}>Load more（還有 {groups.length - limit} 天）</button>}
      </div>
      <div className="xl:sticky xl:top-4 xl:self-start"><Card><MonthCalendar mini days={days} onPick={jump} /></Card></div>
    </div>
  );
}

function DayCard({ date, trades, expanded, toggle, onOpen }: { date: string; trades: Trade[]; expanded: boolean; toggle: () => void; onOpen: (t: Trade) => void }) {
  const [noteOpen, setNoteOpen] = useState(false);
  const { data: note } = useApi<Note | null>(noteOpen ? `/daily/${date}` : null);
  const ordered = [...trades].sort((a, b) => a.close_time.localeCompare(b.close_time));
  const net = trades.reduce((s, t) => s + t.net_pnl, 0);
  const gross = trades.reduce((s, t) => s + t.gross_pnl, 0);
  const wins = trades.filter((t) => t.status === 'win');
  const losses = trades.filter((t) => t.status === 'loss');
  const gw = wins.reduce((s, t) => s + t.net_pnl, 0);
  const gl = Math.abs(losses.reduce((s, t) => s + t.net_pnl, 0));
  let run = 0;
  const cells: [string, string][] = [
    ['Total trades', String(trades.length)],
    ['Gross P&L', fmt.money(gross)],
    ['Winners / Losers', `${wins.length} / ${losses.length}`],
    ['Commissions', fmt.money(Math.abs(trades.reduce((s, t) => s + t.commission, 0)))],
    ['Win rate', fmt.pct(wins.length / (wins.length + losses.length || 1), 0)],
    ['Volume', fmt.num(trades.reduce((s, t) => s + t.quantity, 0))],
    ['Profit factor', gl ? fmt.num(gw / gl) : gw ? '∞' : '0.00'],
  ];
  return (
    <section id={`day-${date}`} className="card scroll-mt-4">
      <header className="flex items-center gap-3 px-4 py-3">
        <button className="btn px-2" onClick={toggle} aria-expanded={expanded} aria-label={expanded ? 'Collapse' : 'Expand'}>{expanded ? '⌄' : '›'}</button>
        <span className="font-medium">{fmt.longDate(date)}</span>
        <span className="text-muted">•</span>
        <span className={`font-medium ${tone(net)}`}>Net P&L {fmt.money(net)}</span>
        <button className="btn ml-auto" onClick={() => setNoteOpen(!noteOpen)}>＋ {noteOpen ? 'Hide note' : 'Add note'}</button>
      </header>
      <div className="flex flex-wrap items-center gap-6 px-4 pb-4">
        <Spark values={ordered.map((t) => (run += t.net_pnl))} />
        <dl className="grid flex-1 grid-cols-2 gap-x-8 gap-y-3 sm:grid-cols-4">
          {cells.map(([k, v]) => <div key={k}><dt className="label">{k}</dt><dd className="mt-0.5">{v}</dd></div>)}
        </dl>
      </div>
      {noteOpen && (
        <div className="border-t border-line p-4">
          <div className="label mb-2">Daily Journal · {fmt.longDate(date)}</div>
          <AutoText rows={6} value={note?.body ?? ''} placeholder="今天的市場、心態、做對與做錯的事…" onSave={(body) => api(`/daily/${date}`, { method: 'PUT', json: { body } })} />
        </div>
      )}
      {expanded && (
        <div className="overflow-x-auto border-t border-line">
          <table className="w-full text-sm">
            <thead><tr>{['Open time', 'Ticker', 'Side', 'Net P&L', 'Net ROI', 'Realized R-Multiple', 'Strategy', 'Rules'].map((h) => <th key={h} className="th">{h}</th>)}</tr></thead>
            <tbody>
              {ordered.map((t) => (
                <tr key={t.id} className="cursor-pointer border-t border-line hover:bg-panel2" onClick={() => onOpen(t)}>
                  <td className="td">{t.open_clock}</td>
                  <td className="td"><Chip>{t.symbol}</Chip></td>
                  <td className="td uppercase">{t.side}</td>
                  <td className={`td ${tone(t.net_pnl)}`}>{fmt.money(t.net_pnl)}</td>
                  <td className={`td ${tone(t.roi)}`}>{fmt.pct(t.roi)}</td>
                  <td className="td">{fmt.r(t.realized_r)}</td>
                  <td className="td">{t.strategy_name ?? '—'}</td>
                  <td className="td text-muted">{t.rules_total ? `${t.rules_followed} / ${t.rules_total}` : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// ---------- All 檢視：總表 ----------

function AllView({ trades, stats, onOpen }: { trades: Trade[]; stats: Stats; onOpen: (t: Trade) => void }) {
  const [page, setPage] = useState(0);
  useEffect(() => setPage(0), [trades]);
  const pages = Math.ceil(trades.length / PAGE);
  const rows = trades.slice(page * PAGE, (page + 1) * PAGE);
  return (
    <div className="space-y-3">
      <StatCards s={stats.summary} compact />
      <Card>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr>{['Open date', 'Symbol', 'Status', 'Close date', 'Entry price', 'Exit price', 'Net P&L', 'Net ROI', 'R-Multiple', 'Strategy', 'Rules', 'Note'].map((h) => <th key={h} className="th">{h}</th>)}</tr></thead>
            <tbody>
              {rows.map((t) => (
                <tr key={t.id} className="cursor-pointer border-t border-line hover:bg-panel2" onClick={() => onOpen(t)}>
                  <td className="td">{fmt.date(t.open_date)}</td>
                  <td className="td font-semibold">{t.symbol}</td>
                  <td className="td"><StatusPill status={t.status} /></td>
                  <td className="td">{fmt.date(t.date)}</td>
                  <td className="td">${fmt.price(t.entry_price)}</td>
                  <td className="td">${fmt.price(t.exit_price)}</td>
                  <td className={`td font-medium ${tone(t.net_pnl)}`}>{fmt.money(t.net_pnl)}</td>
                  <td className={`td ${tone(t.roi)}`}>{fmt.pct(t.roi)}</td>
                  <td className="td">{fmt.r(t.realized_r)}</td>
                  <td className="td">{t.strategy_name ?? '—'}</td>
                  <td className="td text-muted">{t.rules_total ? `${t.rules_followed} / ${t.rules_total}` : '—'}</td>
                  <td className="td text-muted">{t.has_note ? '✎' : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <footer className="flex items-center justify-end gap-3 border-t border-line px-4 py-2.5 text-sm text-muted">
          <span>{page * PAGE + 1} – {Math.min((page + 1) * PAGE, trades.length)} of {trades.length} trades</span>
          <button className="btn px-2" disabled={page === 0} onClick={() => setPage(page - 1)} aria-label="Previous page">‹</button>
          <span>{page + 1} / {pages}</span>
          <button className="btn px-2" disabled={page >= pages - 1} onClick={() => setPage(page + 1)} aria-label="Next page">›</button>
        </footer>
      </Card>
    </div>
  );
}

// ---------- 右側滑出的預覽抽屜 ----------

function Preview({ trade: t, onClose }: { trade: Trade; onClose: () => void }) {
  const nav = useNavigate();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const rows: [string, string, string?][] = [
    ['Side', t.side.toUpperCase(), t.side === 'long' ? 'text-pos' : 'text-neg'],
    ['Account', t.account_name],
    ['Quantity', String(t.quantity)],
    ['Commissions & Fees', fmt.money(Math.abs(t.commission))],
    ['Total Swap', fmt.money(t.swap)],
    ['Net ROI', fmt.pct(t.roi), tone(t.roi)],
    ['Gross P&L', fmt.money(t.gross_pnl), tone(t.gross_pnl)],
    ['Strategy', t.strategy_name ?? '—'],
    ['Rules followed', t.rules_total ? `${t.rules_followed} / ${t.rules_total}` : '—'],
    ['Trade Risk', t.initial_risk ? fmt.money(-t.initial_risk) : '—'],
    ['Planned R-Multiple', fmt.r(t.planned_r)],
    ['Realized R-Multiple', fmt.r(t.realized_r)],
    ['Average Entry', `$${fmt.price(t.entry_price)}`],
    ['Average Exit', `$${fmt.price(t.exit_price)}`],
    ['Entry Time', t.open_clock],
    ['Exit Time', t.close_clock],
  ];
  return (
    <div className="fixed inset-0 z-20 flex justify-end bg-black/55" onClick={onClose}>
      <aside className="flex h-full w-[460px] max-w-full flex-col border-l border-line bg-panel" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Trade Preview">
        <div className="border-b border-line p-4">
          <div className="text-base font-semibold">Trade Preview</div>
          <div className="mt-2 flex items-center gap-2">
            <span className="font-medium">{t.symbol}</span>
            <Chip>{t.side.toUpperCase()}</Chip><Chip>Closed</Chip><StatusPill status={t.status} />
          </div>
          <div className="mt-1 text-xs text-muted">Opened {fmt.date(t.open_date)} · Closed {fmt.date(t.date)} · Held {fmt.dur(t.hold_sec)}</div>
          <div className={`mt-3 rounded-lg border-l-4 bg-panel2 px-3 py-2 ${t.net_pnl >= 0 ? 'border-pos' : 'border-neg'}`}>
            <div className="label">NET P&L</div>
            <div className={`text-2xl font-semibold ${tone(t.net_pnl)}`}>{fmt.money(t.net_pnl)}</div>
          </div>
        </div>
        <dl className="flex-1 overflow-y-auto px-4">
          {rows.map(([k, v, cls]) => (
            <div key={k} className="flex justify-between border-b border-line py-2.5">
              <dt className="text-muted">{k}</dt><dd className={cls}>{v}</dd>
            </div>
          ))}
        </dl>
        <div className="flex justify-between border-t border-line p-4">
          <button className="btn" onClick={onClose}>Close</button>
          <button className="btn-primary" onClick={() => nav(`/trades/${t.id}`)}>Go to trade details</button>
        </div>
      </aside>
    </div>
  );
}

