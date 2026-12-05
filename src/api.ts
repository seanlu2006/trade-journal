// 跟後端講話的小工具、資料型別、數字格式化
import { useCallback, useEffect, useState } from 'react';

export type Trade = {
  id: number; symbol: string; side: 'long' | 'short'; status: 'win' | 'loss' | 'be';
  open_time: string; close_time: string; date: string; open_date: string; open_clock: string; close_clock: string;
  weekday: number; hour: number; hold_sec: number | null;
  quantity: number; entry_price: number; exit_price: number;
  gross_pnl: number; commission: number; swap: number; net_pnl: number;
  stop_loss: number | null; take_profit: number | null; initial_risk: number | null; initial_target: number | null;
  mae_price: number | null; mfe_price: number | null; multiplier: number | null;
  realized_r: number | null; planned_r: number | null; roi: number | null;
  rating: number | null; reviewed: number; strategy_id: number | null; strategy_name: string | null;
  account_id: number; account_name: string; source: string;
  rules_followed?: number; rules_total?: number; has_note?: boolean;
};

export type Summary = {
  total_trades: number; wins: number; losses: number; breakevens: number; net_pnl: number; gross_pnl: number;
  commissions: number; swaps: number; win_rate: number; profit_factor: number | null; avg_win: number; avg_loss: number;
  avg_win_loss: number | null; expectancy: number; avg_net_trade: number; largest_win: number; largest_loss: number;
  max_consecutive_wins: number; max_consecutive_losses: number; avg_hold_sec: number; avg_hold_win_sec: number;
  avg_hold_loss_sec: number; avg_planned_r: number; avg_realized_r: number; trading_days: number; winning_days: number;
  losing_days: number; breakeven_days: number; day_win_rate: number; avg_daily_pnl: number; avg_winning_day: number;
  avg_losing_day: number; avg_daily_win_loss: number | null; avg_daily_volume: number;
  max_consecutive_winning_days: number; max_consecutive_losing_days: number; largest_winning_day: number;
  largest_losing_day: number; max_drawdown: number; avg_drawdown: number;
};

export type DayPoint = { date: string; pnl: number; trades: number; wins: number; losses: number; volume: number; cumulative: number; drawdown: number };
export type Group<K = string | number> = { key: K; trades: number; net_pnl: number; win_rate: number; profit_factor: number | null; avg_net_trade: number; wins: number; losses: number };
export type Stats = { summary: Summary; daily: DayPoint[]; by_weekday: Group<number>[]; by_hour: Group<number>[]; by_duration: Group<string>[]; by_symbol: Group<string>[]; by_month: Group<string>[] };

export type Rule = { id: number; group_id: number; text: string };
export type RuleGroup = { id: number; strategy_id: number; name: string; rules: Rule[] };
export type Strategy = { id: number; name: string; description: string; archived: number; groups: RuleGroup[]; summary?: Summary };
export type Account = { id: number; name: string; broker: string; kind: string };
export type Meta = { accounts: Account[]; symbols: string[]; strategies: Strategy[]; timezone: string };
export type Note = {
  id: number; folder: string; title: string; body: string; snippet?: string; trade_id: number | null; note_date: string | null;
  favorite: number; deleted_at: string | null; created_at: string; updated_at: string;
  symbol?: string | null; side?: string | null; net_pnl?: number | null; close_time?: string | null;
};

export async function api<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const opts: RequestInit = { ...init };
  if (init?.json !== undefined) {
    opts.body = JSON.stringify(init.json);
    opts.headers = { 'Content-Type': 'application/json', ...init.headers };
  }
  const res = await fetch(`/api${path}`, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `HTTP ${res.status}`);
  return data as T;
}

/** 讀資料的 hook：path 變了就重抓；reload() 手動重抓 */
export function useApi<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!path) return;
    let alive = true;
    api<T>(path).then((d) => { if (alive) { setData(d); setError(null); } }).catch((e: Error) => { if (alive) setError(e.message); });
    return () => { alive = false; };
  }, [path, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data, error, reload };
}

const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const fmt = {
  money(x: number | null | undefined, digits = 2): string {
    if (x == null || Number.isNaN(x)) return '—';
    const r = Math.abs(x) < 0.005 ? 0 : x;
    const s = Math.abs(r).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: digits });
    return `${r < 0 ? '-' : ''}$${s}`;
  },
  price(x: number | null | undefined): string {
    return x == null ? '—' : x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 3 });
  },
  pct(x: number | null | undefined, digits = 2): string {
    return x == null ? '—' : `${(x * 100).toFixed(digits)}%`;
  },
  num(x: number | null | undefined, digits = 2): string {
    return x == null || Number.isNaN(x) ? '—' : x.toFixed(digits);
  },
  r(x: number | null | undefined): string {
    return x == null ? '—' : `${x.toFixed(2)}R`;
  },
  dur(sec: number | null | undefined): string {
    if (sec == null) return '—';
    const m = Math.round(sec / 60);
    if (m < 60) return `${m}m`;
    const h = Math.floor(m / 60);
    return h < 24 ? `${h}h ${m % 60}m` : `${Math.floor(h / 24)}d ${h % 24}h`;
  },
  /** 2026-11-11 → 11/11/2026 */
  date(d: string | null | undefined): string {
    if (!d) return '—';
    const [y, m, day] = d.split('-');
    return `${m}/${day}/${y}`;
  },
  /** 2026-11-11 → Wed, Nov 11, 2026 */
  longDate(d: string): string {
    const [y, m, day] = d.split('-').map(Number);
    return `${WD[new Date(Date.UTC(y, m - 1, day)).getUTCDay()]}, ${MON[m - 1]} ${String(day).padStart(2, '0')}, ${y}`;
  },
  shortDate(d: string): string {
    const [, m, day] = d.split('-').map(Number);
    return `${MON[m - 1]} ${day}`;
  },
  weekday: (i: number) => WD[i],
  month: (i: number) => MON[i],
};

export const tone = (x: number | null | undefined) => (x == null || Math.abs(x) < 0.005 ? '' : x > 0 ? 'text-pos' : 'text-neg');

/** 指定時區在那個時間點比 UTC 快幾秒 */
export function tzOffsetSec(ms: number, tz: string): number {
  const local = new Date(ms).toLocaleString('sv-SE', { timeZone: tz }).replace(' ', 'T');
  return Math.round((Date.parse(`${local}Z`) - Math.floor(ms / 1000) * 1000) / 1000);
}
/** 表單填的當地時間 "2026-11-11T20:00" → UTC 的 ISO 字串 */
export function zonedToIso(local: string, tz: string): string {
  const guess = Date.parse(`${local.length === 16 ? `${local}:00` : local}Z`);
  return new Date(guess - tzOffsetSec(guess, tz) * 1000).toISOString();
}
/** UTC 秒 → 當地時間 "Wed, Nov 11, 2026 20:04" */
export function zonedLabel(sec: number, tz: string, withDate = true): string {
  const d = new Date(sec * 1000);
  const time = d.toLocaleTimeString('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit' });
  if (!withDate) return time;
  return `${d.toLocaleDateString('en-US', { timeZone: tz, weekday: 'short', month: 'short', day: '2-digit', year: 'numeric' })} ${time}`;
}
/** UTC 秒 → 給 <input type="datetime-local"> 用的當地時間字串 */
export function zonedInput(sec: number, tz: string): string {
  return new Date(sec * 1000).toLocaleString('sv-SE', { timeZone: tz }).replace(' ', 'T').slice(0, 16);
}
