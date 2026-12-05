// 手動回放的場次列表與建立表單
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { api, fmt, tone, useApi, zonedInput, zonedLabel, zonedToIso } from '../api.ts';
import { useFilters } from '../filters.tsx';
import { Card, Chip, Empty, Loading, Page } from '../ui.tsx';

export type SessionSummary = {
  id: number; name: string; description: string; symbol: string; strategy_id: number | null; strategy_name: string | null;
  start_time: string; end_time: string; start_balance: number; cursor: number | null; seconds_spent: number;
  trades: number; realized: number; balance: number; win_rate: number; progress: number; updated_at: string;
};

const SYMBOLS = ['XAUUSD', 'NAS100', 'EURUSD', 'GBPUSD', 'USDJPY', 'XAGUSD', 'US500', 'US30'];
const BALANCES = [5000, 10000, 25000, 50000, 100000];

/** 預設選最近一個已經結束的平日（週末沒有報價） */
function defaultRange(zone: string) {
  let t = Date.now() - 86400_000;
  for (let i = 0; i < 4; i++) {
    const wd = new Date(t).toLocaleDateString('en-US', { timeZone: zone, weekday: 'short' });
    if (wd !== 'Sat' && wd !== 'Sun') break;
    t -= 86400_000;
  }
  const day = zonedInput(t / 1000, zone).slice(0, 10);
  return { start: `${day}T08:00`, end: `${day}T23:59` };
}

export default function Sessions() {
  const nav = useNavigate();
  const { meta } = useFilters();
  const zone = meta?.timezone ?? 'Asia/Taipei';
  const { data, reload } = useApi<SessionSummary[]>('/bt/sessions');
  const [creating, setCreating] = useState(false);
  const last = data?.find((s) => s.progress < 1) ?? data?.[0];

  const remove = async (s: SessionSummary) => {
    if (!window.confirm(`刪除場次「${s.name}」${s.trades ? `和它的 ${s.trades} 筆回測交易` : ''}？這個動作無法復原。`)) return;
    await api(`/bt/sessions/${s.id}`, { method: 'DELETE' });
    reload();
  };

  return (
    <Page crumb="Backtesting" title="Sessions" right={<button className="btn-primary" onClick={() => setCreating(true)}>＋ Create session</button>}>
      {creating && <CreateForm zone={zone} onClose={() => setCreating(false)} onCreated={(id) => nav(`/sessions/${id}`)} />}
      {!data ? <Loading /> : (
        <div className="space-y-3">
          {last && (
            <button className="card flex w-full items-center gap-3 px-4 py-3 text-left hover:border-muted" onClick={() => nav(`/sessions/${last.id}`)}>
              <span className="grid h-7 w-7 place-items-center rounded-full bg-accent text-xs text-white">▶</span>
              <span className="font-medium">Continue “{last.name}”</span>
              <span className="h-1.5 w-48 overflow-hidden rounded-full bg-line"><span className="block h-full bg-accent" style={{ width: `${last.progress * 100}%` }} /></span>
              <span className="text-sm text-muted">{fmt.pct(last.progress, 0)}</span>
            </button>
          )}
          <Card>
            {data.length === 0 ? (
              <Empty>還沒有回放場次。按右上「Create session」選一段時間開始練習。</Empty>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr>{['', 'Name', 'Symbol', 'Strategy', 'Period', 'Start balance', 'Current balance', 'Real. P&L', 'Win %', 'Progress', ''].map((h, i) => <th key={i} className="th">{h}</th>)}</tr></thead>
                  <tbody>
                    {data.map((s) => (
                      <tr key={s.id} className="cursor-pointer border-t border-line hover:bg-panel2" onClick={() => nav(`/sessions/${s.id}`)}>
                        <td className="td"><span className="grid h-6 w-6 place-items-center rounded-full bg-accent text-[10px] text-white" aria-label="Play session">▶</span></td>
                        <td className="td"><div className="font-medium">{s.name}</div><div className="text-xs text-muted">{s.trades} trade{s.trades === 1 ? '' : 's'}</div></td>
                        <td className="td"><Chip>{s.symbol}</Chip></td>
                        <td className="td">{s.strategy_name ? <Chip>{s.strategy_name}</Chip> : '—'}</td>
                        <td className="td text-xs text-muted">{zonedLabel(Date.parse(s.start_time) / 1000, zone)}<br />→ {zonedLabel(Date.parse(s.end_time) / 1000, zone)}</td>
                        <td className="td">{fmt.money(s.start_balance, 0)}</td>
                        <td className="td">{fmt.money(s.balance)}</td>
                        <td className={`td font-medium ${tone(s.realized)}`}>{fmt.money(s.realized)}</td>
                        <td className="td">{s.trades ? fmt.pct(s.win_rate, 0) : '—'}</td>
                        <td className="td">{fmt.pct(s.progress, 0)}</td>
                        <td className="td"><button className="text-muted hover:text-neg" aria-label={`Delete session ${s.name}`} onClick={(e) => { e.stopPropagation(); remove(s); }}>✕</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
          <p className="text-xs text-muted">回放中平倉的交易會存成「回測交易」。把左上切到 Backtesting，就能在 Dashboard、Trades、Reports 看它們的統計。</p>
        </div>
      )}
    </Page>
  );
}

function CreateForm({ zone, onClose, onCreated }: { zone: string; onClose: () => void; onCreated: (id: number) => void }) {
  const { meta } = useFilters();
  const init = defaultRange(zone);
  const [f, setF] = useState({ name: '', description: '', symbol: 'XAUUSD', strategy_id: '', start: init.start, end: init.end, balance: '25000' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<typeof f>) => setF((cur) => ({ ...cur, ...patch }));
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      const r = await api<{ id: number }>('/bt/sessions', {
        method: 'POST',
        json: {
          name: f.name, description: f.description, symbol: f.symbol, strategy_id: f.strategy_id ? Number(f.strategy_id) : null,
          start_time: zonedToIso(f.start, zone), end_time: zonedToIso(f.end, zone), start_balance: Number(f.balance),
        },
      });
      onCreated(r.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };
  const label = 'mb-1 block text-xs text-muted';
  return (
    <div className="fixed inset-0 z-30 grid place-items-center bg-black/60 p-4" onClick={onClose}>
      <form className="card w-full max-w-lg space-y-3 p-5" onClick={(e) => e.stopPropagation()} onSubmit={submit} aria-label="New manual backtest">
        <h2 className="text-lg font-semibold">New manual backtest</h2>
        <div>
          <label className={label} htmlFor="bt-name">Session name *</label>
          <input id="bt-name" className="field w-full" value={f.name} onChange={(e) => set({ name: e.target.value })} autoFocus required />
        </div>
        <div>
          <label className={label} htmlFor="bt-desc">Description</label>
          <input id="bt-desc" className="field w-full" value={f.description} onChange={(e) => set({ description: e.target.value })} />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={label} htmlFor="bt-symbol">Symbol *</label>
            <input id="bt-symbol" className="field w-full" list="bt-symbols" value={f.symbol} onChange={(e) => set({ symbol: e.target.value.toUpperCase() })} required />
            <datalist id="bt-symbols">{SYMBOLS.map((s) => <option key={s} value={s} />)}</datalist>
          </div>
          <div>
            <label className={label} htmlFor="bt-strategy">Strategy</label>
            <select id="bt-strategy" className="field w-full" value={f.strategy_id} onChange={(e) => set({ strategy_id: e.target.value })}>
              <option value="">No strategy</option>
              {meta?.strategies.filter((s) => !s.archived).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={label} htmlFor="bt-start">Start date * <span className="opacity-70">({zone})</span></label>
            <input id="bt-start" type="datetime-local" className="field w-full" value={f.start} onChange={(e) => set({ start: e.target.value })} required />
          </div>
          <div>
            <label className={label} htmlFor="bt-end">End date *</label>
            <input id="bt-end" type="datetime-local" className="field w-full" value={f.end} onChange={(e) => set({ end: e.target.value })} required />
          </div>
        </div>
        <div>
          <label className={label} htmlFor="bt-balance">Start balance *</label>
          <div className="flex flex-wrap items-center gap-2">
            <input id="bt-balance" type="number" min="1" step="any" className="field w-32" value={f.balance} onChange={(e) => set({ balance: e.target.value })} required />
            {BALANCES.map((b) => (
              <button type="button" key={b} onClick={() => set({ balance: String(b) })}
                className={`rounded-md border px-2 py-1 text-xs ${Number(f.balance) === b ? 'border-accent text-ink' : 'border-line text-muted hover:text-ink'}`}>{b / 1000}K</button>
            ))}
          </div>
        </div>
        <p className="text-xs leading-relaxed text-muted">最小步長是 1 分鐘，一場最長 62 天。第一次開某段時間要下載 K 線（一個月大約幾秒），之後就不用再等。</p>
        {error && <div className="rounded-lg border border-neg/50 bg-neg-soft px-3 py-2 text-sm text-neg">{error}</div>}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary" disabled={busy}>{busy ? 'Creating…' : 'Create session'}</button>
        </div>
      </form>
    </div>
  );
}
