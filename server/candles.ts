// K 線資料：MT5 每天匯出的 1 分鐘 K 線（主要來源），加上以前從 Dukascopy 下載的快取，都存在 data/candles.db。
// Dukascopy 從 2026-10 起擋程式下載，缺的日子還是會試著抓，抓不到就顯示已有的部分。
// 再依要求合成 5 分、15 分、1 小時、4 小時。快取可以隨時刪掉，會重新下載。
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR } from './db.ts';
import { serverSecToUtc } from './mt5.ts';

export type Candle = { time: number; open: number; high: number; low: number; close: number }; // time = UTC 秒
export const TIMEFRAMES = [1, 5, 15, 60, 240] as const; // 分鐘
const DAY = 86400_000;

/** 我們的商品名稱 → Dukascopy 的代號。對不上就回 null（沒有圖）。 */
export function instrumentFor(symbol: string): string | null {
  const s = symbol.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (s.startsWith('XAUUSD')) return 'xauusd';
  if (s.startsWith('XAGUSD')) return 'xagusd';
  if (['NAS100', 'NASDAQ', 'USTEC', 'US100', 'NDX'].some((p) => s.startsWith(p))) return 'usatechidxusd';
  if (['US500', 'SPX500', 'SP500'].some((p) => s.startsWith(p))) return 'usa500idxusd';
  if (['US30', 'DJ30', 'DOW'].some((p) => s.startsWith(p))) return 'usa30idxusd';
  if (/^[A-Z]{6}$/.test(s)) return s.toLowerCase(); // 外匯貨幣對
  return null;
}

/** 把 1 分鐘 K 線合成較大的週期（依 UTC 整點對齊） */
export function aggregate(m1: Candle[], minutes: number): Candle[] {
  if (minutes <= 1) return m1;
  const size = minutes * 60;
  const out: Candle[] = [];
  let cur: Candle | null = null;
  for (const c of m1) {
    const bucket = Math.floor(c.time / size) * size;
    if (!cur || cur.time !== bucket) {
      cur = { time: bucket, open: c.open, high: c.high, low: c.low, close: c.close };
      out.push(cur);
    } else {
      cur.high = Math.max(cur.high, c.high);
      cur.low = Math.min(cur.low, c.low);
      cur.close = c.close;
    }
  }
  return out;
}

/** 依週期決定要抓進場前、出場後各多少根 K 線 */
export function windowFor(openMs: number, closeMs: number, minutes: number, nowMs = Date.now()) {
  const before = { 1: 240, 5: 200, 15: 160, 60: 120, 240: 90 }[minutes] ?? 150;
  const step = minutes * 60_000;
  // 週末沒有報價：往前多抓一些，免得跨週末時前面只剩幾根
  const pad = minutes >= 60 ? 3 * DAY : minutes >= 15 ? 2.5 * DAY : 0;
  return { from: openMs - before * step - pad, to: Math.min(closeMs + 80 * step, nowMs) };
}

const dayKey = (ms: number) => new Date(ms).toISOString().slice(0, 10);

let cache: DatabaseSync | null = null;
function db(): DatabaseSync {
  if (cache) return cache;
  mkdirSync(DATA_DIR, { recursive: true });
  cache = new DatabaseSync(join(DATA_DIR, 'candles.db'));
  cache.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS candles (
      instrument TEXT NOT NULL, t INTEGER NOT NULL, o REAL NOT NULL, h REAL NOT NULL, l REAL NOT NULL, c REAL NOT NULL,
      PRIMARY KEY (instrument, t)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS candle_days (
      instrument TEXT NOT NULL, day TEXT NOT NULL, complete INTEGER NOT NULL, fetched_at TEXT NOT NULL,
      PRIMARY KEY (instrument, day)) WITHOUT ROWID;`);
  return cache;
}

type Bar = { timestamp: number; open: number; high: number; low: number; close: number };
type Fetcher = (instrument: string, from: Date, to: Date) => Promise<Bar[]>;

const dukascopy: Fetcher = async (instrument, from, to) => {
  const mod = (await import('dukascopy-node')) as unknown as Record<string, unknown> & { default?: Record<string, unknown> };
  const get = (mod.getHistoricalRates ?? mod.default?.getHistoricalRates) as (cfg: unknown) => Promise<Bar[]>;
  return get({ instrument, dates: { from, to }, timeframe: 'm1', format: 'json', priceType: 'bid' });
};

/** 確保 [from, to] 這段的 1 分鐘 K 線都在快取裡；缺的日子才下載。 */
export async function ensure(instrument: string, fromMs: number, toMs: number, fetcher: Fetcher = dukascopy, nowMs = Date.now()) {
  const d = db();
  const have = new Set((d.prepare('SELECT day FROM candle_days WHERE instrument = ? AND complete = 1 AND day BETWEEN ? AND ?')
    .all(instrument, dayKey(fromMs), dayKey(toMs)) as { day: string }[]).map((r) => r.day));
  const missing: number[] = [];
  for (let t = Date.parse(`${dayKey(fromMs)}T00:00:00Z`); t <= toMs; t += DAY) if (!have.has(dayKey(t))) missing.push(t);
  if (!missing.length) return { downloaded: 0 };

  const start = missing[0];
  const end = Math.min(missing[missing.length - 1] + DAY, nowMs);
  const bars = await fetcher(instrument, new Date(start), new Date(end));
  d.exec('BEGIN');
  try {
    const ins = d.prepare('INSERT OR REPLACE INTO candles (instrument, t, o, h, l, c) VALUES (?, ?, ?, ?, ?, ?)');
    // 只寫缺的日子：中間已經完整的日子（例如 MT5 匯入的）不能被這次下載蓋掉
    const want = new Set(missing.map(dayKey));
    for (const b of bars) if (want.has(dayKey(b.timestamp))) ins.run(instrument, Math.floor(b.timestamp / 1000), b.open, b.high, b.low, b.close);
    const mark = d.prepare('INSERT OR REPLACE INTO candle_days (instrument, day, complete, fetched_at) VALUES (?, ?, ?, ?)');
    // 一天結束超過一小時才算「抓完整了」；今天的資料下次還會再補抓
    for (let t = start; t < end; t += DAY) if (want.has(dayKey(t))) mark.run(instrument, dayKey(t), t + DAY + 3600_000 < nowMs ? 1 : 0, new Date(nowMs).toISOString());
    d.exec('COMMIT');
  } catch (e) {
    d.exec('ROLLBACK');
    throw e;
  }
  return { downloaded: bars.length };
}

/**
 * 匯入 MT5 匯出的 1 分鐘 K 線（同步 workflow 的 TjExport.mq5 → tj_candles.csv）。
 *   # server_offset_sec=7200 from=<伺服器秒> to=<伺服器秒>
 *   symbol,time,open,high,low,close        time 是伺服器時間的秒數
 *   ...
 *   # end                                  結尾標記：沒有它代表匯出到一半被中斷，整份不收
 * 每個商品只處理「實際拿到的第一根到最後一根」這段（券商歷史沒下載完時，前面會缺一截，那段的舊資料不能刪）：
 * 這段裡的舊資料（例如以前從 Dukascopy 抓的）先刪掉，同一天只留一個來源；
 * 這段裡整天都涵蓋到的日子標成「完整」，之後就不會再去 Dukascopy 補抓。
 */
export function importCandlesCsv(text: string) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
  const head = lines.find((l) => l.startsWith('#')) ?? '';
  const field = (k: string) => { const m = head.match(new RegExp(`${k}=(-?\\d+)`)); return m ? Number(m[1]) : null; };
  const offset = field('server_offset_sec'), fromS = field('from'), toS = field('to');
  if (offset === null || fromS === null || toS === null || toS <= fromS) throw new Error('K 線檔缺少 server_offset_sec／from／to');
  if (lines[lines.length - 1]?.trim() !== '# end') throw new Error('K 線檔不完整（沒有結尾標記），可能匯出到一半被中斷');
  const fromU = serverSecToUtc(fromS, offset), toU = serverSecToUtc(toS, offset);

  const byInst = new Map<string, [number, number, number, number, number][]>();
  let skipped = 0;
  for (const l of lines) {
    if (l.startsWith('#') || l.startsWith('symbol')) continue;
    const [sym, t, o, h, lo, c] = l.split(',');
    const inst = instrumentFor(sym ?? '');
    const row = [Number(t), Number(o), Number(h), Number(lo), Number(c)];
    if (!inst || row.some((v) => !Number.isFinite(v))) { skipped++; continue; }
    if (!byInst.has(inst)) byInst.set(inst, []);
    byInst.get(inst)!.push([serverSecToUtc(row[0], offset), row[1], row[2], row[3], row[4]]);
  }

  const d = db();
  const result: Record<string, number> = {};
  let daysMarked = 0;
  const now = new Date().toISOString();
  d.exec('BEGIN');
  try {
    const del = d.prepare('DELETE FROM candles WHERE instrument = ? AND t BETWEEN ? AND ?');
    const ins = d.prepare('INSERT OR REPLACE INTO candles (instrument, t, o, h, l, c) VALUES (?, ?, ?, ?, ?, ?)');
    const mark = d.prepare('INSERT OR REPLACE INTO candle_days (instrument, day, complete, fetched_at) VALUES (?, ?, 1, ?)');
    for (const [inst, rows] of byInst) {
      let first = Infinity, last = -Infinity;
      for (const r of rows) { first = Math.min(first, r[0]); last = Math.max(last, r[0]); }
      const lo = Math.max(fromU, first), hi = Math.min(toU, last + 60);
      del.run(inst, lo, hi);
      for (const r of rows) ins.run(inst, ...r);
      result[inst] = rows.length;
      // 整天（UTC）都在實際拿到的範圍內，而且已經結束超過一小時，才算完整
      for (let day = Math.ceil(lo / 86400) * 86400; day + 86400 <= hi && day + 86400 + 3600 <= toU; day += 86400) {
        mark.run(inst, dayKey(day * 1000), now);
        daysMarked++;
      }
    }
    d.exec('COMMIT');
  } catch (e) {
    d.exec('ROLLBACK');
    throw e;
  }
  return { candles: result, days_marked: daysMarked, skipped_rows: skipped };
}

export function read(instrument: string, fromMs: number, toMs: number): Candle[] {
  return db().prepare('SELECT t AS time, o AS open, h AS high, l AS low, c AS close FROM candles WHERE instrument = ? AND t BETWEEN ? AND ? ORDER BY t')
    .all(instrument, Math.floor(fromMs / 1000), Math.floor(toMs / 1000)).map((r) => ({ ...r })) as unknown as Candle[];
}

/** 給單筆交易頁用：回傳這筆交易前後的 K 線 */
export async function candlesForTrade(symbol: string, openIso: string, closeIso: string | null, minutes: number) {
  const instrument = instrumentFor(symbol);
  if (!instrument) return { candles: [] as Candle[], source: null, error: `還不支援 ${symbol} 的圖表資料` };
  const tf = (TIMEFRAMES as readonly number[]).includes(minutes) ? minutes : 5;
  const openMs = Date.parse(openIso);
  const { from, to } = windowFor(openMs, closeIso ? Date.parse(closeIso) : openMs, tf);
  let error: string | null = null;
  try {
    await ensure(instrument, from, to);
  } catch (e) {
    error = `下載 K 線失敗（${e instanceof Error ? e.message : String(e)}）。顯示的是已存在本機的部分。`;
  }
  return { candles: aggregate(read(instrument, from, to), tf), source: 'MT5／Dukascopy', instrument, timeframe: tf, error };
}
