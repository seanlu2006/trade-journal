// 統計計算。全部是「輸入交易清單 → 輸出數字」的純函式，方便測試。
// 定義對齊 TradeZella：平手（損益剛好 0）不算進勝率的分母。

export type Row = {
  id: number;
  symbol: string;
  side: 'long' | 'short';
  open_time: string;
  close_time: string | null;
  quantity: number;
  entry_price: number;
  exit_price: number | null;
  gross_pnl: number;
  commission: number;
  swap: number;
  net_pnl: number;
  initial_risk: number | null;
  initial_target: number | null;
  multiplier: number | null;
  strategy_id: number | null;
};

/** 加上顯示與分組用的衍生欄位 */
export type Trade = Row & {
  status: 'win' | 'loss' | 'be';
  date: string;        // 平倉當天（使用者時區）YYYY-MM-DD
  open_date: string;
  open_clock: string;  // HH:MM:SS
  close_clock: string;
  weekday: number;     // 0 = 週日
  hour: number;        // 進場的小時 0-23
  hold_sec: number | null;
  realized_r: number | null;
  planned_r: number | null;
  roi: number | null;  // 淨損益 ÷ 部位成本
};

const fmtCache = new Map<string, Intl.DateTimeFormat>();
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** 把 UTC 時間換成指定時區的日期、時間、星期 */
export function localParts(iso: string, tz: string) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', weekday: 'short',
    });
    fmtCache.set(tz, f);
  }
  const p: Record<string, string> = {};
  for (const part of f.formatToParts(new Date(iso))) p[part.type] = part.value;
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    clock: `${p.hour}:${p.minute}:${p.second}`,
    hour: Number(p.hour),
    weekday: WEEKDAYS.indexOf(p.weekday),
  };
}

/** 每 1 單位價格變動、每 1 手的金額。XAUUSD 1 手 = 100 盎司。其他商品先當 1。 */
export function contractSize(symbol: string): number {
  const s = symbol.toUpperCase();
  if (s.startsWith('XAU')) return 100;
  if (s.startsWith('XAG')) return 5000;
  if (/^[A-Z]{6}$/.test(s)) return 100000; // 外匯貨幣對
  return 1;
}

export function decorate(r: Row, tz: string): Trade {
  const o = localParts(r.open_time, tz);
  const c = r.close_time ? localParts(r.close_time, tz) : o;
  const cost = r.entry_price * r.quantity * (r.multiplier ?? contractSize(r.symbol));
  return {
    ...r,
    status: r.net_pnl > 0 ? 'win' : r.net_pnl < 0 ? 'loss' : 'be',
    date: c.date,
    open_date: o.date,
    open_clock: o.clock,
    close_clock: c.clock,
    weekday: c.weekday,
    hour: o.hour,
    hold_sec: r.close_time ? Math.round((Date.parse(r.close_time) - Date.parse(r.open_time)) / 1000) : null,
    realized_r: r.initial_risk ? r.net_pnl / r.initial_risk : null,
    planned_r: r.initial_risk && r.initial_target ? r.initial_target / r.initial_risk : null,
    roi: cost ? r.net_pnl / cost : null,
  };
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const avg = (xs: number[]) => (xs.length ? sum(xs) / xs.length : 0);

export type DayPoint = {
  date: string; pnl: number; trades: number; wins: number; losses: number;
  volume: number; cumulative: number; drawdown: number;
};

/** 依平倉日把交易加總成每日序列，並算累計損益與回撤 */
export function daily(trades: Trade[]): DayPoint[] {
  const map = new Map<string, DayPoint>();
  for (const t of trades) {
    let d = map.get(t.date);
    if (!d) {
      d = { date: t.date, pnl: 0, trades: 0, wins: 0, losses: 0, volume: 0, cumulative: 0, drawdown: 0 };
      map.set(t.date, d);
    }
    d.pnl += t.net_pnl;
    d.trades += 1;
    d.volume += t.quantity;
    if (t.status === 'win') d.wins += 1;
    if (t.status === 'loss') d.losses += 1;
  }
  const days = [...map.values()].sort((a, b) => a.date.localeCompare(b.date));
  let cum = 0;
  let peak = 0;
  for (const d of days) {
    cum += d.pnl;
    peak = Math.max(peak, cum);
    d.cumulative = cum;
    d.drawdown = cum - peak; // 0 或負數
  }
  return days;
}

function streaks(flags: ('w' | 'l' | 'x')[]) {
  let w = 0, l = 0, maxW = 0, maxL = 0;
  for (const f of flags) {
    if (f === 'w') { w += 1; l = 0; } else if (f === 'l') { l += 1; w = 0; } else { w = 0; l = 0; }
    maxW = Math.max(maxW, w);
    maxL = Math.max(maxL, l);
  }
  return { maxW, maxL };
}

export function summarize(trades: Trade[]) {
  const sorted = [...trades].sort((a, b) => (a.close_time ?? a.open_time).localeCompare(b.close_time ?? b.open_time));
  const wins = sorted.filter((t) => t.status === 'win');
  const losses = sorted.filter((t) => t.status === 'loss');
  const bes = sorted.filter((t) => t.status === 'be');
  const decided = wins.length + losses.length;

  const grossWin = sum(wins.map((t) => t.net_pnl));
  const grossLoss = Math.abs(sum(losses.map((t) => t.net_pnl)));
  const avgWin = avg(wins.map((t) => t.net_pnl));
  const avgLoss = avg(losses.map((t) => t.net_pnl)); // 負數
  const winRate = decided ? wins.length / decided : 0;

  const days = daily(sorted);
  const winDays = days.filter((d) => d.pnl > 0);
  const lossDays = days.filter((d) => d.pnl < 0);
  const beDays = days.filter((d) => d.pnl === 0);
  const decidedDays = winDays.length + lossDays.length;
  const avgWinDay = avg(winDays.map((d) => d.pnl));
  const avgLossDay = avg(lossDays.map((d) => d.pnl));
  const ddDays = days.filter((d) => d.drawdown < 0);

  const tradeStreak = streaks(sorted.map((t) => (t.status === 'win' ? 'w' : t.status === 'loss' ? 'l' : 'x')));
  const dayStreak = streaks(days.map((d) => (d.pnl > 0 ? 'w' : d.pnl < 0 ? 'l' : 'x')));
  const holds = (xs: Trade[]) => avg(xs.filter((t) => t.hold_sec != null).map((t) => t.hold_sec as number));
  const rs = (k: 'realized_r' | 'planned_r') => avg(sorted.filter((t) => t[k] != null).map((t) => t[k] as number));

  return {
    total_trades: sorted.length,
    wins: wins.length,
    losses: losses.length,
    breakevens: bes.length,
    net_pnl: sum(sorted.map((t) => t.net_pnl)),
    gross_pnl: sum(sorted.map((t) => t.gross_pnl)),
    commissions: sum(sorted.map((t) => t.commission)),
    swaps: sum(sorted.map((t) => t.swap)),
    win_rate: winRate,
    profit_factor: grossLoss ? grossWin / grossLoss : null,
    avg_win: avgWin,
    avg_loss: avgLoss,
    avg_win_loss: avgLoss ? avgWin / Math.abs(avgLoss) : null,
    expectancy: winRate * avgWin + (1 - winRate) * avgLoss,
    avg_net_trade: avg(sorted.map((t) => t.net_pnl)),
    largest_win: wins.length ? Math.max(...wins.map((t) => t.net_pnl)) : 0,
    largest_loss: losses.length ? Math.min(...losses.map((t) => t.net_pnl)) : 0,
    max_consecutive_wins: tradeStreak.maxW,
    max_consecutive_losses: tradeStreak.maxL,
    avg_hold_sec: holds(sorted),
    avg_hold_win_sec: holds(wins),
    avg_hold_loss_sec: holds(losses),
    avg_planned_r: rs('planned_r'),
    avg_realized_r: rs('realized_r'),
    trading_days: days.length,
    winning_days: winDays.length,
    losing_days: lossDays.length,
    breakeven_days: beDays.length,
    day_win_rate: decidedDays ? winDays.length / decidedDays : 0,
    avg_daily_pnl: avg(days.map((d) => d.pnl)),
    avg_winning_day: avgWinDay,
    avg_losing_day: avgLossDay,
    avg_daily_win_loss: avgLossDay ? avgWinDay / Math.abs(avgLossDay) : null,
    avg_daily_volume: avg(days.map((d) => d.volume)),
    max_consecutive_winning_days: dayStreak.maxW,
    max_consecutive_losing_days: dayStreak.maxL,
    largest_winning_day: days.length ? Math.max(...days.map((d) => d.pnl)) : 0,
    largest_losing_day: days.length ? Math.min(...days.map((d) => d.pnl)) : 0,
    max_drawdown: days.length ? Math.min(...days.map((d) => d.drawdown)) : 0,
    avg_drawdown: avg(ddDays.map((d) => d.drawdown)),
  };
}

export type Summary = ReturnType<typeof summarize>;

/** 依某個欄位分組後各自統計（星期、小時、商品…） */
export function groupBy<K extends string | number>(trades: Trade[], key: (t: Trade) => K | null) {
  const map = new Map<K, Trade[]>();
  for (const t of trades) {
    const k = key(t);
    if (k == null) continue;
    const list = map.get(k);
    if (list) list.push(t);
    else map.set(k, [t]);
  }
  return [...map.entries()].map(([k, list]) => {
    const s = summarize(list);
    return {
      key: k, trades: s.total_trades, net_pnl: s.net_pnl, win_rate: s.win_rate,
      profit_factor: s.profit_factor, avg_net_trade: s.avg_net_trade, wins: s.wins, losses: s.losses,
    };
  });
}

/** 持倉時間分桶 */
export function durationBucket(sec: number | null): string | null {
  if (sec == null) return null;
  const m = sec / 60;
  if (m < 5) return '< 5m';
  if (m < 15) return '5–15m';
  if (m < 30) return '15–30m';
  if (m < 60) return '30–60m';
  if (m < 120) return '1–2h';
  if (m < 240) return '2–4h';
  return '> 4h';
}
export const DURATION_ORDER = ['< 5m', '5–15m', '15–30m', '30–60m', '1–2h', '2–4h', '> 4h'];

/** 每條規則的統計：遵守率、遵守時的損益、獲利因子、勝率 */
export function ruleStats(strategyTrades: Trade[], followed: Map<number, Set<number>>, ruleIds: number[]) {
  return ruleIds.map((rid) => {
    const list = strategyTrades.filter((t) => followed.get(t.id)?.has(rid));
    const s = summarize(list);
    return {
      rule_id: rid,
      followed: list.length,
      follow_rate: strategyTrades.length ? list.length / strategyTrades.length : 0,
      net_pnl: s.net_pnl,
      profit_factor: s.profit_factor,
      win_rate: s.win_rate,
    };
  });
}
