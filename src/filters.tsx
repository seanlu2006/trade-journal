// 全站共用的篩選條件（日期區間、商品、方向、結果），以及現在看的是 Journal 還是 Backtesting
import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import { useApi, type Meta } from './api.ts';

type F = { kind: 'live' | 'backtest'; from: string; to: string; symbol: string; side: string; status: string };
type Ctx = F & { set: (p: Partial<F>) => void; qs: string; meta: Meta | null; reloadMeta: () => void };

const FiltersCtx = createContext<Ctx | null>(null);
const EMPTY: F = { kind: 'live', from: '', to: '', symbol: '', side: '', status: '' };

export function FiltersProvider({ children }: { children: ReactNode }) {
  const [f, setF] = useState<F>(EMPTY);
  const { data: meta, reload: reloadMeta } = useApi<Meta>('/meta');
  const value = useMemo<Ctx>(() => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(f)) if (v) p.set(k, v);
    return { ...f, set: (patch) => setF((cur) => ({ ...cur, ...patch })), qs: p.toString(), meta, reloadMeta };
  }, [f, meta, reloadMeta]);
  return <FiltersCtx.Provider value={value}>{children}</FiltersCtx.Provider>;
}

export function useFilters(): Ctx {
  const c = useContext(FiltersCtx);
  if (!c) throw new Error('FiltersProvider missing');
  return c;
}

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export function FilterBar() {
  const f = useFilters();
  const today = new Date();
  const presets: [string, string, string][] = [
    ['All', '', ''],
    ['This month', iso(new Date(today.getFullYear(), today.getMonth(), 1)), iso(today)],
    ['30D', iso(new Date(today.getTime() - 29 * 86400_000)), iso(today)],
    ['YTD', `${today.getFullYear()}-01-01`, iso(today)],
  ];
  const active = [f.from || f.to, f.symbol, f.side, f.status].filter(Boolean).length;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex overflow-hidden rounded-lg border border-line">
        {presets.map(([label, from, to]) => (
          <button key={label} onClick={() => f.set({ from, to })}
            className={`px-2.5 py-1.5 text-xs ${f.from === from && f.to === to ? 'bg-accent-soft text-ink' : 'bg-panel2 text-muted hover:text-ink'}`}>
            {label}
          </button>
        ))}
      </div>
      <input type="date" className="field" value={f.from} onChange={(e) => f.set({ from: e.target.value })} aria-label="From" />
      <span className="text-muted">–</span>
      <input type="date" className="field" value={f.to} onChange={(e) => f.set({ to: e.target.value })} aria-label="To" />
      <select className="field" value={f.symbol} onChange={(e) => f.set({ symbol: e.target.value })} aria-label="Symbol">
        <option value="">All symbols</option>
        {f.meta?.symbols.map((s) => <option key={s}>{s}</option>)}
      </select>
      <select className="field" value={f.side} onChange={(e) => f.set({ side: e.target.value })} aria-label="Side">
        <option value="">Long & short</option>
        <option value="long">Long</option>
        <option value="short">Short</option>
      </select>
      <select className="field" value={f.status} onChange={(e) => f.set({ status: e.target.value })} aria-label="Status">
        <option value="">All results</option>
        <option value="win">Win</option>
        <option value="loss">Loss</option>
        <option value="be">Breakeven</option>
      </select>
      {active > 0 && (
        <button className="text-xs text-muted hover:text-ink" onClick={() => f.set({ from: '', to: '', symbol: '', side: '', status: '' })}>
          Clear ({active})
        </button>
      )}
    </div>
  );
}
