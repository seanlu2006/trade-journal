// 各頁共用的小元件
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { fmt, tone, type DayPoint, type Summary } from './api.ts';

export function Page({ crumb, title, right, children }: { crumb?: string; title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <div className="mx-auto max-w-[1500px] px-6 py-5">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          {crumb && <div className="text-xs text-accent">{crumb}</div>}
          <h1 className="text-xl font-semibold">{title}</h1>
        </div>
        {right}
      </div>
      {children}
    </div>
  );
}

export function Card({ title, right, children, className = '' }: { title?: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card ${className}`}>
      {title && (
        <header className="flex items-center justify-between border-b border-line px-4 py-3">
          <h2 className="text-sm font-medium">{title}</h2>
          {right}
        </header>
      )}
      {children}
    </section>
  );
}

export function Tabs<T extends string>({ value, onChange, items }: { value: T; onChange: (v: T) => void; items: readonly (readonly [T, string])[] }) {
  return (
    <div className="inline-flex overflow-hidden rounded-lg border border-line" role="tablist">
      {items.map(([v, label]) => (
        <button key={v} role="tab" aria-selected={v === value} onClick={() => onChange(v)}
          className={`px-3 py-1.5 text-sm ${v === value ? 'bg-accent-soft text-ink' : 'bg-panel text-muted hover:text-ink'}`}>
          {label}
        </button>
      ))}
    </div>
  );
}

export function StatusPill({ status }: { status: 'win' | 'loss' | 'be' }) {
  const cls = status === 'win' ? 'bg-pos-soft text-pos' : status === 'loss' ? 'bg-neg-soft text-neg' : 'bg-panel2 text-muted';
  return <span className={`inline-block w-14 rounded px-2 py-0.5 text-center text-[11px] font-semibold tracking-wide ${cls}`}>{status.toUpperCase()}</span>;
}

export function Chip({ children }: { children: ReactNode }) {
  return <span className="rounded-md border border-line bg-panel2 px-2 py-0.5 text-xs">{children}</span>;
}

/** 半圓儀表：勝／平／負的比例 */
export function Gauge({ w, b, l }: { w: number; b: number; l: number }) {
  const total = w + b + l || 1;
  const R = 34, C = Math.PI * R;
  const seg = (n: number) => (n / total) * C;
  let off = 0;
  const arc = (n: number, color: string) => {
    const el = <path d="M 6 40 A 34 34 0 0 1 74 40" fill="none" stroke={color} strokeWidth="7" strokeDasharray={`${seg(n)} ${C}`} strokeDashoffset={-off} />;
    off += seg(n);
    return el;
  };
  return (
    <div className="flex flex-col items-center">
      <svg width="80" height="44" viewBox="0 0 80 44" aria-hidden>
        <path d="M 6 40 A 34 34 0 0 1 74 40" fill="none" stroke="var(--color-line)" strokeWidth="7" />
        {arc(w, 'var(--color-pos)')}{arc(b, 'var(--color-accent)')}{arc(l, 'var(--color-neg)')}
      </svg>
      <div className="-mt-1 flex gap-1 text-[10px]">
        <span className="rounded bg-pos-soft px-1.5 text-pos">{w}</span>
        <span className="rounded bg-accent-soft px-1.5">{b}</span>
        <span className="rounded bg-neg-soft px-1.5 text-neg">{l}</span>
      </div>
    </div>
  );
}

/** 環形圖：綠色佔比 = 獲利 ÷（獲利＋虧損） */
export function Ring({ pf }: { pf: number | null }) {
  const R = 18, C = 2 * Math.PI * R;
  const share = pf == null ? 1 : pf / (1 + pf);
  return (
    <svg width="48" height="48" viewBox="0 0 48 48" aria-hidden>
      <circle cx="24" cy="24" r={R} fill="none" stroke="var(--color-neg)" strokeWidth="6" />
      <circle cx="24" cy="24" r={R} fill="none" stroke="var(--color-pos)" strokeWidth="6" strokeDasharray={`${share * C} ${C}`} transform="rotate(-90 24 24)" />
    </svg>
  );
}

function Stat({ label, value, hint, extra, valueClass = '' }: { label: string; value: string; hint?: string; extra?: ReactNode; valueClass?: string }) {
  return (
    <div className="card flex items-center justify-between gap-2 px-4 py-3">
      <div>
        <div className="label" title={hint}>{label}</div>
        <div className={`mt-1 text-2xl font-semibold ${valueClass}`}>{value}</div>
      </div>
      {extra}
    </div>
  );
}

/** Dashboard 與 Trades 頂部那排統計卡 */
export function StatCards({ s, compact = false }: { s: Summary; compact?: boolean }) {
  const winShare = s.avg_win / (s.avg_win + Math.abs(s.avg_loss) || 1);
  return (
    <div className={`grid gap-3 ${compact ? 'grid-cols-2 xl:grid-cols-4' : 'grid-cols-2 lg:grid-cols-3 xl:grid-cols-5'}`}>
      <Stat label={`Net P&L · ${s.total_trades} trades`} hint="所有交易扣掉手續費後的總損益" value={fmt.money(s.net_pnl)} valueClass={tone(s.net_pnl)} />
      <Stat label="Trade win %" hint="贏的筆數 ÷（贏＋輸）。平手不算" value={fmt.pct(s.win_rate)} extra={<Gauge w={s.wins} b={s.breakevens} l={s.losses} />} />
      <Stat label="Profit factor" hint="賺的總額 ÷ 賠的總額。大於 1 代表整體賺錢" value={fmt.num(s.profit_factor)} extra={<Ring pf={s.profit_factor} />} />
      {!compact && <Stat label="Day win %" hint="賺錢的天數 ÷（賺錢＋賠錢的天數）" value={fmt.pct(s.day_win_rate)} extra={<Gauge w={s.winning_days} b={s.breakeven_days} l={s.losing_days} />} />}
      <Stat label="Avg win/loss trade" hint="平均一筆賺多少 ÷ 平均一筆賠多少" value={fmt.num(s.avg_win_loss)}
        extra={
          <div className="w-28">
            <div className="flex h-1.5 overflow-hidden rounded-full bg-neg"><div className="bg-pos" style={{ width: `${winShare * 100}%` }} /></div>
            <div className="mt-1 flex justify-between text-[11px]"><span className="text-pos">{fmt.money(s.avg_win, 1)}</span><span className="text-neg">{fmt.money(s.avg_loss, 1)}</span></div>
          </div>
        } />
    </div>
  );
}

/** 月曆：每格顯示當日損益、筆數、勝率；右邊是每週小計 */
export function MonthCalendar({ days, onPick, mini = false }: { days: DayPoint[]; onPick?: (date: string) => void; mini?: boolean }) {
  const last = days.length ? days[days.length - 1].date : new Date().toISOString().slice(0, 10);
  const [ym, setYm] = useState(last.slice(0, 7));
  useEffect(() => setYm(last.slice(0, 7)), [last]);
  const [y, m] = ym.split('-').map(Number);
  const map = new Map(days.map((d) => [d.date, d]));
  const first = new Date(Date.UTC(y, m - 1, 1));
  const count = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells: (string | null)[] = [...Array(first.getUTCDay()).fill(null)];
  for (let d = 1; d <= count; d++) cells.push(`${ym}-${String(d).padStart(2, '0')}`);
  while (cells.length % 7) cells.push(null);
  const weeks: (string | null)[][] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  const shift = (n: number) => { const d = new Date(Date.UTC(y, m - 1 + n, 1)); setYm(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`); };
  const inMonth = days.filter((d) => d.date.startsWith(ym));
  const total = inMonth.reduce((s, d) => s + d.pnl, 0);
  const today = new Date().toLocaleDateString('en-CA');

  return (
    <div className={mini ? 'p-3' : 'p-4'}>
      <div className="mb-3 flex items-center gap-3">
        <button className="btn px-2" onClick={() => shift(-1)} aria-label="Previous month">‹</button>
        <div className={`${mini ? 'text-sm' : 'text-base'} min-w-28 text-center font-semibold`}>{fmt.month(m - 1)} {y}</div>
        <button className="btn px-2" onClick={() => shift(1)} aria-label="Next month">›</button>
        {!mini && <span className="ml-auto text-sm text-muted">Monthly stats: <b className={tone(total)}>{fmt.money(total)}</b> · {inMonth.length} days</span>}
      </div>
      <div className={`grid gap-1 ${mini ? 'grid-cols-7' : 'grid-cols-[repeat(7,minmax(0,1fr))_120px]'}`}>
        {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => <div key={d} className="pb-1 text-center text-[11px] text-muted">{mini ? d.slice(0, 2) : d}</div>)}
        {!mini && <div />}
        {weeks.map((week, wi) => {
          const wk = week.map((d) => (d ? map.get(d) : undefined)).filter(Boolean) as DayPoint[];
          const wkPnl = wk.reduce((s, d) => s + d.pnl, 0);
          return [
            ...week.map((date, di) => {
              const d = date ? map.get(date) : undefined;
              const bg = !d ? 'bg-panel2/60' : d.pnl > 0 ? 'bg-pos-soft border-pos/60' : d.pnl < 0 ? 'bg-neg-soft border-neg/60' : 'bg-panel2';
              if (mini) {
                return (
                  <button key={`${wi}-${di}`} disabled={!d} onClick={() => date && onPick?.(date)}
                    className={`h-7 rounded text-xs disabled:opacity-100 ${date === today ? 'font-bold text-accent' : ''} ${d ? (d.pnl > 0 ? 'border-b-2 border-pos' : d.pnl < 0 ? 'border-b-2 border-neg' : 'border-b-2 border-muted') : 'text-muted'}`}>
                    {date ? Number(date.slice(8)) : ''}
                  </button>
                );
              }
              return (
                <button key={`${wi}-${di}`} disabled={!d} onClick={() => date && onPick?.(date)}
                  className={`flex h-[86px] flex-col rounded-md border border-transparent p-1.5 text-right disabled:opacity-100 ${bg} ${d ? 'hover:brightness-125' : ''}`}>
                  <span className={`text-xs ${date === today ? 'ml-auto rounded-full bg-accent px-1.5 text-white' : 'text-muted'}`}>{date ? Number(date.slice(8)) : ''}</span>
                  {d && (
                    <>
                      <span className="mt-1 text-sm font-semibold">{fmt.money(d.pnl, 0)}</span>
                      <span className="text-[11px] text-ink/80">{d.trades} trade{d.trades > 1 ? 's' : ''}</span>
                      <span className="text-[11px] text-ink/60">{fmt.pct(d.wins / (d.wins + d.losses || 1), 0)}</span>
                    </>
                  )}
                </button>
              );
            }),
            !mini && (
              <div key={`w${wi}`} className="flex h-[86px] flex-col justify-center rounded-md border border-line px-3">
                <span className="text-xs text-muted">Week {wi + 1}</span>
                <span className={`text-base font-semibold ${tone(wkPnl)}`}>{fmt.money(wkPnl, 0)}</span>
                <span className="text-[11px] text-muted">{wk.length} days</span>
              </div>
            ),
          ];
        })}
      </div>
    </div>
  );
}

/** 打字停 0.6 秒後自動存檔的文字框 */
export function AutoText({ value, onSave, placeholder, rows = 8, className = '' }: { value: string; onSave: (v: string) => Promise<unknown>; placeholder?: string; rows?: number; className?: string }) {
  const [text, setText] = useState(value);
  const [state, setState] = useState<'idle' | 'dirty' | 'saving' | 'saved' | 'error'>('idle');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<string | null>(null); // 打了但還沒存的字
  const saveRef = useRef(onSave);
  saveRef.current = onSave;
  // 外面換了內容（例如換成另一份筆記）：倒數中、還沒存的舊字作廢，不要存到新的地方
  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    pending.current = null;
    setText(value);
    setState('idle');
  }, [value]);
  // 元件被移除（換頁、切分頁）時，還沒存的字立刻存，不要丟掉
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
    if (pending.current !== null) saveRef.current(pending.current).catch(() => undefined);
  }, []);
  const change = (v: string) => {
    setText(v);
    setState('dirty');
    pending.current = v;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      pending.current = null;
      setState('saving');
      saveRef.current(v).then(() => setState('saved')).catch(() => setState('error'));
    }, 600);
  };
  const label = { idle: '', dirty: '…', saving: 'Saving…', saved: 'Autosaved', error: '存檔失敗' }[state];
  return (
    <div className={`relative ${className}`}>
      <textarea value={text} rows={rows} placeholder={placeholder} onChange={(e) => change(e.target.value)}
        className="h-full w-full resize-y rounded-lg border border-line bg-panel2 p-3 leading-relaxed placeholder:text-muted/70" />
      <span className={`pointer-events-none absolute bottom-2 right-3 text-[11px] ${state === 'error' ? 'text-neg' : 'text-muted'}`}>{label}</span>
    </div>
  );
}

export function Stars({ value, onChange }: { value: number | null; onChange: (v: number | null) => void }) {
  return (
    <div className="flex items-center gap-0.5" role="radiogroup" aria-label="Trade rating">
      {[1, 2, 3, 4, 5].map((n) => {
        const fill = value == null ? 0 : value >= n ? 1 : value >= n - 0.5 ? 0.5 : 0;
        return (
          <span key={n} className="relative inline-block h-5 w-5 text-lg leading-5 text-line">
            ★
            <span className="absolute inset-0 overflow-hidden text-amber-400" style={{ width: `${fill * 100}%` }}>★</span>
            <button className="absolute inset-y-0 left-0 w-1/2" aria-label={`${n - 0.5} stars`} onClick={() => onChange(value === n - 0.5 ? null : n - 0.5)} />
            <button className="absolute inset-y-0 right-0 w-1/2" aria-label={`${n} stars`} onClick={() => onChange(value === n ? null : n)} />
          </span>
        );
      })}
    </div>
  );
}

export const Empty = ({ children }: { children: ReactNode }) => <div className="p-10 text-center text-sm text-muted">{children}</div>;
export const Loading = () => <div className="p-10 text-center text-sm text-muted">Loading…</div>;
