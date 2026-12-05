// 畫圖工具的資料結構與純計算（不碰畫面，方便測試）
//
// 每個錨點記的是「時間＋價格」，不是螢幕座標。這樣切換週期、縮放、平移之後，
// 畫的東西還是釘在同一個時間與價位上。

export type Pt = { t: number; p: number }; // t = UTC 秒，p = 價格
export type Kind = 'hline' | 'hray' | 'trend' | 'rect' | 'fib' | 'long' | 'short' | 'text';
export type Dash = 'solid' | 'dashed' | 'dotted';
export type Drawing = {
  id: string; kind: Kind; pts: Pt[]; color: string;
  text?: string;   // 文字標註的內容
  stop?: number;   // 多單／空單部位工具的停損價（pts[0] = 進場，pts[1] = 目標價與右邊界）
  // ---- 樣式（都可以不填，不填就用 styleOf 的預設值；舊資料沒有這些欄位也能讀） ----
  width?: number;      // 線寬 1–4 像素
  dash?: Dash;         // 線型
  opacity?: number;    // 線的不透明度 0–1
  fill?: number;       // 填色不透明度 0–1（方框、斐波那契、部位工具）
  fontSize?: number;   // 文字大小
  labels?: boolean;    // 顯示價格標籤；部位工具則是「一直顯示數據」（不然只有滑過或選取時才顯示）
  locked?: boolean;    // 鎖定：不能拖動
  // ---- 部位工具（像 TradingView 的 Long／Short Position） ----
  account?: number;              // 帳戶大小
  risk?: number;                 // 每筆風險
  riskMode?: 'pct' | 'money';    // 風險是帳戶的百分比，還是固定金額
  tpColor?: string;              // 目標區顏色
  slColor?: string;              // 停損區顏色
};

/** 每種圖形要點幾下才畫完 */
export const POINTS_NEEDED: Record<Kind, number> = { hline: 1, hray: 1, text: 1, long: 1, short: 1, trend: 2, rect: 2, fib: 2 };
export const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
export const COLORS = ['#e8e8ec', '#7a63f0', '#3b9eff', '#2ebd85', '#f5a524', '#f0566a'];
/** 顏色選單：仿 TradingView 的調色盤（灰階一排＋各色深淺） */
export const PALETTE = [
  '#ffffff', '#d1d4dc', '#b2b5be', '#9598a1', '#787b86', '#5d606b', '#434651', '#2a2e39', '#131722', '#000000',
  '#f23645', '#ff9800', '#ffeb3b', '#4caf50', '#089981', '#00bcd4', '#2962ff', '#673ab7', '#9c27b0', '#e91e63',
  '#faa1a4', '#ffcc80', '#fff59d', '#a5d6a7', '#70ccbd', '#80deea', '#90bff9', '#b39ddb', '#ce93d8', '#f48fb1',
  '#b22833', '#e65100', '#f57f17', '#1b5e20', '#056656', '#006064', '#0c3299', '#311b92', '#4a148c', '#880e4f',
];
export const TP_COLOR = '#089981';
export const SL_COLOR = '#f23645';
const HEX = /^#[0-9a-fA-F]{6}$/;

/** 把可以不填的樣式欄位補上預設值 */
export function styleOf(d: Drawing) {
  return {
    width: d.width ?? (d.kind === 'trend' ? 2 : 1),
    dash: d.dash ?? 'solid' as Dash,
    opacity: d.opacity ?? 1,
    fill: d.fill ?? (d.kind === 'long' || d.kind === 'short' ? 0.2 : d.kind === 'fib' ? 0.06 : 0.15),
    fontSize: d.fontSize ?? 14,
    labels: d.labels ?? (d.kind !== 'long' && d.kind !== 'short'),
    locked: d.locked ?? false,
    account: d.account ?? 10000,
    risk: d.risk ?? 1,
    riskMode: d.riskMode ?? 'pct' as const,
    tpColor: d.tpColor ?? TP_COLOR,
    slColor: d.slColor ?? SL_COLOR,
  };
}

/** SVG 的 stroke-dasharray：虛線、點線的間距跟著線寬放大 */
export function dashArray(dash: Dash, width: number): string | undefined {
  if (dash === 'dashed') return `${width * 4} ${width * 3}`;
  if (dash === 'dotted') return `${width} ${width * 2}`;
  return undefined;
}

/**
 * 時間 → K 線序號（可以是小數，也可以超出資料範圍）。
 * 圖表是用「第幾根 K 線」排版的（週末沒有 K 線，所以不能直接用時間算位置）。
 */
export function timeToLogical(times: number[], step: number, t: number): number {
  const n = times.length;
  if (!n) return 0;
  if (t <= times[0]) return (t - times[0]) / step;
  if (t >= times[n - 1]) return n - 1 + (t - times[n - 1]) / step;
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= t) lo = mid; else hi = mid;
  }
  return lo + Math.min((t - times[lo]) / step, 1);
}

/** K 線序號 → 時間。snap = true 時對齊到最近的一根 K 線。 */
export function logicalToTime(times: number[], step: number, logical: number, snap = true): number {
  const n = times.length;
  if (!n) return 0;
  const i = snap ? Math.round(logical) : logical;
  if (i <= 0) return times[0] + i * step;
  if (i >= n - 1) return times[n - 1] + (i - (n - 1)) * step;
  const f = Math.floor(i);
  return times[f] + (i - f) * Math.min(times[f + 1] - times[f], step);
}

/** 磁吸：價格離這根 K 線的開高低收夠近，就吸過去 */
export function snapPrice(candle: { open: number; high: number; low: number; close: number } | undefined, price: number, tolerance: number): number {
  if (!candle) return price;
  let best = price, dist = tolerance;
  for (const v of [candle.open, candle.high, candle.low, candle.close]) {
    const d = Math.abs(v - price);
    if (d <= dist) { best = v; dist = d; }
  }
  return best;
}

/** 部位工具：風險、報酬、盈虧比 */
export function positionStats(entry: number, stop: number, target: number) {
  const risk = Math.abs(entry - stop);
  const reward = Math.abs(target - entry);
  return {
    risk, reward, rr: risk ? reward / risk : 0,
    riskPct: entry ? risk / entry : 0, rewardPct: entry ? reward / entry : 0,
  };
}

export function fibPrices(a: Pt, b: Pt) {
  // 第一個點是 1（起點），第二個點是 0（終點）
  return FIB_LEVELS.map((level) => ({ level, price: b.p + (a.p - b.p) * level }));
}

export function formatSpan(sec: number): string {
  const s = Math.abs(sec);
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d}d ${h % 24}h` : `${d}d`;
}

/** 檢查存檔資料的形狀，擋掉壞資料 */
export function isDrawing(x: unknown): x is Drawing {
  if (!x || typeof x !== 'object') return false;
  const d = x as Record<string, unknown>;
  if (typeof d.id !== 'string' || d.id.length === 0 || d.id.length > 64) return false;
  if (typeof d.color !== 'string' || !/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(d.color)) return false;
  // 用 Object.hasOwn，不然 'constructor'、'toString' 這種原型上的名字也會被當成合法的種類
  if (typeof d.kind !== 'string' || !Object.hasOwn(POINTS_NEEDED, d.kind)) return false;
  if (!Array.isArray(d.pts) || d.pts.length < 1 || d.pts.length > 2) return false;
  if (!d.pts.every((p) => p && Number.isFinite((p as Pt).t) && Number.isFinite((p as Pt).p))) return false;
  if (d.text !== undefined && typeof d.text !== 'string') return false;
  if (d.stop !== undefined && !Number.isFinite(d.stop)) return false;
  const num = (k: string, lo: number, hi: number) => d[k] === undefined || (typeof d[k] === 'number' && (d[k] as number) >= lo && (d[k] as number) <= hi);
  const bool = (k: string) => d[k] === undefined || typeof d[k] === 'boolean';
  const color = (k: string) => d[k] === undefined || (typeof d[k] === 'string' && HEX.test(d[k] as string));
  if (!num('width', 1, 4) || !num('opacity', 0, 1) || !num('fill', 0, 1) || !num('fontSize', 8, 40)) return false;
  if (!num('account', 0, 1e12) || !num('risk', 0, 1e12)) return false;
  if (!bool('labels') || !bool('locked')) return false;
  if (!color('tpColor') || !color('slColor')) return false;
  if (d.dash !== undefined && d.dash !== 'solid' && d.dash !== 'dashed' && d.dash !== 'dotted') return false;
  if (d.riskMode !== undefined && d.riskMode !== 'pct' && d.riskMode !== 'money') return false;
  if (d.text !== undefined && (d.text as string).length > TEXT_MAX) return false;
  return true;
}

export const TEXT_MAX = 2000; // 文字標註最長幾個字（輸入框限制 500，這裡放寬給舊資料）
export const ACCOUNT_MAX = 1e12;
const KNOWN_KEYS = ['id', 'kind', 'pts', 'color', 'text', 'stop', 'width', 'dash', 'opacity', 'fill', 'fontSize', 'labels', 'locked',
  'account', 'risk', 'riskMode', 'tpColor', 'slColor'] as const;

/** 只留認得的欄位（存進資料庫前用；isDrawing 先檢查過才呼叫） */
export function cleanDrawing(d: Drawing): Drawing {
  const out: Record<string, unknown> = {};
  for (const k of KNOWN_KEYS) if (d[k] !== undefined) out[k] = k === 'pts' ? d.pts.map((p) => ({ t: p.t, p: p.p })) : d[k];
  return out as Drawing;
}

/**
 * 部位工具的價位不能跨過進場價（跟 TradingView 一樣）：多單的目標在進場上方、停損在下方，空單相反。
 * changed = 剛剛改的是哪一個；改進場價時，進場價夾在停損和目標之間；改目標或停損時，夾住被改的那個。
 */
export function fixPosition(kind: 'long' | 'short', entry: number, stop: number, target: number, changed: 'entry' | 'stop' | 'target', tick = 0.01) {
  const up = kind === 'long' ? 1 : -1;
  if (changed === 'target') target = up > 0 ? Math.max(target, entry + tick) : Math.min(target, entry - tick);
  else if (changed === 'stop') stop = up > 0 ? Math.min(stop, entry - tick) : Math.max(stop, entry + tick);
  else {
    const lo = Math.min(stop, target) + tick, hi = Math.max(stop, target) - tick;
    if (lo <= hi) entry = Math.min(Math.max(entry, lo), hi);
  }
  return { entry, stop, target };
}

/**
 * 部位工具的數字：風險金額 → 手數（0.01 手為單位）→ 目標／停損各賺賠多少。
 * mult = 一手的合約大小（黃金 100 盎司），價差 × 手數 × mult = 金額。
 */
export function positionMoney(entry: number, stop: number, target: number, o: { account: number; risk: number; riskMode: 'pct' | 'money' }, mult: number) {
  const riskMoney = o.riskMode === 'pct' ? (o.account * o.risk) / 100 : o.risk;
  const dist = Math.abs(entry - stop);
  const qty = dist > 0 && mult > 0 ? Math.floor(riskMoney / (dist * mult) / 0.01 + 1e-9) * 0.01 : 0;
  return {
    qty: Math.round(qty * 100) / 100,
    riskAmount: dist * qty * mult,
    rewardAmount: Math.abs(target - entry) * qty * mult,
  };
}

export type Outcome =
  | { status: 'pending' }                                   // 價格還沒碰到進場價
  | { status: 'open'; enterTime: number; last: number }     // 進場了，還沒碰到目標或停損
  | { status: 'target' | 'stop'; enterTime: number; exitTime: number; exit: number };

/**
 * 部位工具的模擬結果（跟 TradingView 一樣）：從起點時間開始，第一根碰到進場價的 K 線算進場，
 * 之後的 K 線先碰到目標就是停利、先碰到停損就是停損；只看到右邊界為止。
 * 同一根 K 線同時碰到目標和停損時算停損（保守）。
 */
export function positionOutcome(kind: 'long' | 'short', entry: number, stop: number, target: number, t0: number, t1: number,
  candles: { time: number; high: number; low: number; close: number }[]): Outcome {
  let enterTime: number | null = null;
  let last = entry;
  for (const c of candles) {
    if (c.time < t0) continue;
    if (c.time > t1) break;
    if (enterTime == null) {
      if (c.low <= entry && entry <= c.high) enterTime = c.time;
      continue;
    }
    const hitStop = kind === 'long' ? c.low <= stop : c.high >= stop;
    const hitTarget = kind === 'long' ? c.high >= target : c.low <= target;
    if (hitStop) return { status: 'stop', enterTime, exitTime: c.time, exit: stop };
    if (hitTarget) return { status: 'target', enterTime, exitTime: c.time, exit: target };
    last = c.close;
  }
  return enterTime == null ? { status: 'pending' } : { status: 'open', enterTime, last };
}

export const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
