// 手動回放的模擬引擎：純計算，不碰畫面。
//
// 回放以 1 分鐘 K 線為最小單位往前走。因為只有每分鐘的開高低收、不知道分鐘內的走法，
// 遇到模稜兩可的情況一律取「對你不利」的結果：
//   - 同一分鐘內停損和停利都碰到 → 算停損先到
//   - 掛單成交的那一分鐘就碰到停損 → 算停損；同一分鐘碰到停利 → 不算，等下一分鐘
//   - 跳空越過停損 → 用開盤價出場（比停損價更差）

export type Side = 'long' | 'short';
export type Bar = { time: number; open: number; high: number; low: number; close: number };

export type Position = {
  id: number; side: Side; qty: number; entry: number; entryTime: number;
  sl: number | null; tp: number | null;
  sl0: number | null; tp0: number | null; // 進場當下的停損／停利（之後移動停損不影響「原始風險」）
  worst: number; best: number;            // 持倉期間最不利／最有利的價格（MAE／MFE）
};
export type Order = {
  id: number; side: Side; type: 'limit' | 'stop'; price: number; qty: number;
  sl: number | null; tp: number | null; createdTime: number;
};
export type Closed = {
  side: Side; qty: number; entry: number; entryTime: number; exit: number; exitTime: number;
  sl0: number | null; tp0: number | null; worst: number; best: number;
  reason: 'sl' | 'tp' | 'manual' | 'end'; pnl: number;
};
export type Sim = { nextId: number; positions: Position[]; orders: Order[] };

export const emptySim = (): Sim => ({ nextId: 1, positions: [], orders: [] });
const dir = (side: Side) => (side === 'long' ? 1 : -1);
const round2 = (x: number) => Math.round(x * 100) / 100;

export function pnl(side: Side, entry: number, exit: number, qty: number, mult: number): number {
  return round2((exit - entry) * dir(side) * qty * mult);
}

function close(p: Position, exit: number, time: number, reason: Closed['reason'], mult: number): Closed {
  return {
    side: p.side, qty: p.qty, entry: p.entry, entryTime: p.entryTime, exit, exitTime: time,
    sl0: p.sl0, tp0: p.tp0, reason, pnl: pnl(p.side, p.entry, exit, p.qty, mult),
    worst: p.side === 'long' ? Math.min(p.worst, exit) : Math.max(p.worst, exit),
    best: p.side === 'long' ? Math.max(p.best, exit) : Math.min(p.best, exit),
  };
}

/** 這根 K 線有沒有打到這個部位的停損或停利；有的話回傳出場價與原因 */
function exitOn(p: Position, bar: Bar, allowTp: boolean): { price: number; reason: 'sl' | 'tp' } | null {
  if (p.side === 'long') {
    if (p.sl != null && bar.low <= p.sl) return { price: Math.min(p.sl, bar.open), reason: 'sl' };
    if (allowTp && p.tp != null && bar.high >= p.tp) return { price: Math.max(p.tp, bar.open), reason: 'tp' };
  } else {
    if (p.sl != null && bar.high >= p.sl) return { price: Math.max(p.sl, bar.open), reason: 'sl' };
    if (allowTp && p.tp != null && bar.low <= p.tp) return { price: Math.min(p.tp, bar.open), reason: 'tp' };
  }
  return null;
}

/** 掛單在這根 K 線會不會成交；會的話回傳成交價 */
function fillPrice(o: Order, bar: Bar): number | null {
  const buy = o.side === 'long';
  if (o.type === 'limit') {
    // 限價單：價格來到「更好」的位置才成交。開盤就已經更好 → 用開盤價
    if (buy) return bar.low <= o.price ? Math.min(o.price, bar.open) : null;
    return bar.high >= o.price ? Math.max(o.price, bar.open) : null;
  }
  // 停損單（突破單）：價格穿過才成交。開盤就跳過去 → 用開盤價（比較差）
  if (buy) return bar.high >= o.price ? Math.max(o.price, bar.open) : null;
  return bar.low <= o.price ? Math.min(o.price, bar.open) : null;
}

const track = (p: Position, bar: Bar): Position => ({
  ...p,
  worst: p.side === 'long' ? Math.min(p.worst, bar.low) : Math.max(p.worst, bar.high),
  best: p.side === 'long' ? Math.max(p.best, bar.high) : Math.min(p.best, bar.low),
});

/** 往前走一根 1 分鐘 K 線 */
export function processBar(sim: Sim, bar: Bar, mult: number): { sim: Sim; closed: Closed[]; filled: Position[] } {
  const closed: Closed[] = [];
  const positions: Position[] = [];
  // 1. 既有部位：先看停損停利
  for (const p of sim.positions) {
    const hit = exitOn(p, bar, true);
    if (hit) closed.push(close(track(p, { ...bar, low: Math.max(bar.low, Math.min(hit.price, bar.open)), high: Math.min(bar.high, Math.max(hit.price, bar.open)) }), hit.price, bar.time, hit.reason, mult));
    else positions.push(track(p, bar));
  }
  // 2. 掛單成交
  const orders: Order[] = [];
  const filled: Position[] = [];
  let nextId = sim.nextId;
  for (const o of sim.orders) {
    const price = fillPrice(o, bar);
    if (price == null) { orders.push(o); continue; }
    const p: Position = { id: nextId++, side: o.side, qty: o.qty, entry: price, entryTime: bar.time, sl: o.sl, tp: o.tp, sl0: o.sl, tp0: o.tp, worst: price, best: price };
    filled.push(p);
    // 3. 剛成交的部位：同一根只檢查停損（保守）
    const hit = exitOn(p, bar, false);
    if (hit) closed.push(close(p, hit.price, bar.time, 'sl', mult));
    else positions.push(p);
  }
  return { sim: { nextId, positions, orders }, closed, filled };
}

export function openMarket(sim: Sim, side: Side, qty: number, price: number, time: number, sl: number | null, tp: number | null): Sim {
  const p: Position = { id: sim.nextId, side, qty, entry: price, entryTime: time, sl, tp, sl0: sl, tp0: tp, worst: price, best: price };
  return { ...sim, nextId: sim.nextId + 1, positions: [...sim.positions, p] };
}

export function placeOrder(sim: Sim, o: Omit<Order, 'id'>): Sim {
  return { ...sim, nextId: sim.nextId + 1, orders: [...sim.orders, { ...o, id: sim.nextId }] };
}

export function cancelOrder(sim: Sim, id: number): Sim {
  return { ...sim, orders: sim.orders.filter((o) => o.id !== id) };
}

export function closePosition(sim: Sim, id: number, price: number, time: number, mult: number, reason: Closed['reason'] = 'manual'): { sim: Sim; closed: Closed | null } {
  const p = sim.positions.find((x) => x.id === id);
  if (!p) return { sim, closed: null };
  return { sim: { ...sim, positions: sim.positions.filter((x) => x.id !== id) }, closed: close(p, price, time, reason, mult) };
}

export function modifyPosition(sim: Sim, id: number, patch: { sl?: number | null; tp?: number | null }): Sim {
  return { ...sim, positions: sim.positions.map((p) => (p.id === id ? { ...p, ...patch } : p)) };
}
export function modifyOrder(sim: Sim, id: number, patch: Partial<Pick<Order, 'price' | 'sl' | 'tp' | 'qty'>>): Sim {
  return { ...sim, orders: sim.orders.map((o) => (o.id === id ? { ...o, ...patch } : o)) };
}

export function unrealized(sim: Sim, price: number, mult: number): number {
  return round2(sim.positions.reduce((s, p) => s + (price - p.entry) * dir(p.side) * p.qty * mult, 0));
}

/** 依「願意賠多少錢」和停損距離算手數，無條件捨去到 0.01 */
export function sizeForRisk(risk: number, entry: number, sl: number, mult: number, step = 0.01): number {
  const dist = Math.abs(entry - sl);
  if (!dist || risk <= 0) return 0;
  return Math.floor(risk / (dist * mult) / step + 1e-9) * step;
}

/** 檢查停損停利有沒有放錯邊。ref = 進場價（市價單用現價，掛單用掛單價）。沒問題回傳 null。 */
export function checkStops(side: Side, ref: number, sl: number | null, tp: number | null): string | null {
  const d = dir(side);
  if (sl != null && (sl - ref) * d >= 0) return side === 'long' ? '多單的停損要低於進場價' : '空單的停損要高於進場價';
  if (tp != null && (tp - ref) * d <= 0) return side === 'long' ? '多單的停利要高於進場價' : '空單的停利要低於進場價';
  return null;
}

/** 檢查掛單價有沒有放錯邊（否則下一分鐘就會立刻成交） */
export function checkOrderPrice(side: Side, type: 'limit' | 'stop', price: number, current: number): string | null {
  const above = price > current;
  const wantAbove = (side === 'long') === (type === 'stop'); // 買進突破單、賣出限價單 → 要高於現價
  if (price === current || above !== wantAbove) {
    const name = `${side === 'long' ? '買進' : '賣出'}${type === 'limit' ? '限價單' : '突破單（Stop）'}`;
    return `${name}的價格要${wantAbove ? '高於' : '低於'}現價`;
  }
  return null;
}

/**
 * 回放往回跳到時間 t（新的游標那根 K 線的時間）：在 t 之前「沒做完」的全部刪掉。
 * - 持倉：現在還開著的部位，在 t 時一定也還沒平倉（或 t 之後才開）→ 全刪
 * - 掛單：t 之後才掛的 → 刪；t 之前就掛著、到現在都沒成交的 → 留著
 * - 已平倉的交易：t 之後才平倉的 → 刪（包含 t 之後才開的）
 * 回傳刪完的模擬狀態，以及各刪幾筆（給確認提醒用）。
 */
export function rewindPlan(sim: Sim, closed: { id: number; closeSec: number }[], t: number) {
  const orders = sim.orders.filter((o) => o.createdTime <= t);
  const trades = closed.filter((c) => c.closeSec > t);
  return {
    sim: { ...sim, positions: [], orders },
    positions: sim.positions.length,
    orders: sim.orders.length - orders.length,
    trades: trades.length,
  };
}

/** 二分搜尋：最後一根時間 <= t 的 K 線序號（沒有則 -1） */
export function indexAtOrBefore(bars: Bar[], t: number): number {
  let lo = 0, hi = bars.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].time <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

/** 把 1 分鐘 K 線合成較大的週期（最後一根可能還沒走完） */
export function aggregate(m1: Bar[], count: number, minutes: number): Bar[] {
  const size = minutes * 60;
  const out: Bar[] = [];
  let cur: Bar | null = null;
  for (let i = 0; i < count; i++) {
    const c = m1[i];
    const bucket = Math.floor(c.time / size) * size;
    if (!cur || cur.time !== bucket) { cur = { time: bucket, open: c.open, high: c.high, low: c.low, close: c.close }; out.push(cur); }
    else { if (c.high > cur.high) cur.high = c.high; if (c.low < cur.low) cur.low = c.low; cur.close = c.close; }
  }
  return out;
}
