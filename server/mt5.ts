// MT5 匯入：讀 mt5/ExportDeals.mq5 匯出的 CSV，把「成交（deal）」組回「交易（一次完整進出場）」。
//
// CSV 格式（第一行是 # 開頭的註解，帶伺服器時區；第二行是表頭）：
//   # server_offset_sec=7200
//   ticket,position_id,time,symbol,type,entry,volume,price,sl,tp,commission,swap,profit,contract_size,comment
// - time：券商伺服器時間 "YYYY.MM.DD HH:MM:SS"（匯入時用 server_offset_sec 換成 UTC；+2/+3 的券商依美國夏令逐筆換算，見 serverOffsetAt）
// - type：buy / sell；entry：in（進場）/ out（出場）/ inout / out_by
import type { DatabaseSync } from 'node:sqlite';
import { tx } from './db.ts';

export function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '\\' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

type Deal = {
  ticket: string; position_id: string; time: string; symbol: string; type: string; entry: string;
  volume: number; price: number; sl: number; tp: number; commission: number; swap: number;
  profit: number; contract_size: number;
};

export type Mt5Trade = {
  external_id: string; symbol: string; side: 'long' | 'short'; open_time: string; close_time: string;
  quantity: number; entry_price: number; exit_price: number; gross_pnl: number; commission: number;
  swap: number; net_pnl: number; stop_loss: number | null; take_profit: number | null;
  initial_risk: number | null; initial_target: number | null; multiplier: number;
  executions: { time: string; price: number; quantity: number; gross_pnl: number; external_id: string }[];
};

/** 美國日光節約時間：三月第二個週日 07:00 UTC 開始、十一月第一個週日 06:00 UTC 結束 */
function usDst(utcSec: number): boolean {
  const y = new Date(utcSec * 1000).getUTCFullYear();
  const nthSunday = (month: number, n: number) => {
    const first = new Date(Date.UTC(y, month, 1)).getUTCDay();
    return 1 + ((7 - first) % 7) + (n - 1) * 7;
  };
  const start = Date.UTC(y, 2, nthSunday(2, 2), 7) / 1000;
  const end = Date.UTC(y, 10, nthSunday(10, 1), 6) / 1000;
  return utcSec >= start && utcSec < end;
}

/**
 * 某個時間點的「券商伺服器時間 − UTC」（秒）。
 * 匯出檔只帶「匯出當下」的時差。多數 MT5 券商把伺服器時間設成紐約收盤＝00:00：
 * 美國冬令是 UTC+2、夏令是 UTC+3，跟著美國日光節約切換。所以當下是 +2 或 +3 時，
 * 歷史資料要依當時是不是夏令重算，不然夏天的資料會差一小時。其他時差的券商照原樣用。
 */
export function serverOffsetAt(utcSec: number, reportedOffset: number): number {
  if (reportedOffset !== 7200 && reportedOffset !== 10800) return reportedOffset;
  return usDst(utcSec) ? 10800 : 7200;
}

/** 伺服器時間（當成 UTC 解讀的秒數）→ 真正的 UTC 秒數 */
export function serverSecToUtc(serverSec: number, reportedOffset: number): number {
  return serverSec - serverOffsetAt(serverSec - 7200, reportedOffset);
}

function serverTimeToUtc(s: string, offsetSec: number): string {
  const m = s.trim().match(/^(\d{4})[.\-/](\d{2})[.\-/](\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) throw new Error(`看不懂的時間格式：${s}`);
  const serverSec = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0)) / 1000;
  return new Date(serverSecToUtc(serverSec, offsetSec) * 1000).toISOString();
}

const round = (x: number, d = 2) => Math.round(x * 10 ** d) / 10 ** d;

/** 純解析：CSV 文字 → 已平倉的交易清單（還沒平倉的部位會被略過） */
export function parseMt5Csv(text: string): { trades: Mt5Trade[]; open_positions: number; skipped_rows: number } {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
  let offsetSec = 0;
  const data: string[] = [];
  for (const l of lines) {
    if (l.startsWith('#')) {
      const m = l.match(/server_offset_sec\s*=\s*(-?\d+)/);
      if (m) offsetSec = Number(m[1]);
    } else data.push(l);
  }
  if (!data.length) throw new Error('檔案是空的');
  const header = parseCsvLine(data[0]).map((h) => h.trim().toLowerCase());
  const need = ['position_id', 'time', 'symbol', 'type', 'entry', 'volume', 'price', 'profit'];
  for (const n of need) if (!header.includes(n)) throw new Error(`CSV 缺少欄位：${n}（請用 mt5/ExportDeals.mq5 匯出）`);
  const col = (cells: string[], name: string) => cells[header.indexOf(name)] ?? '';
  const num = (v: string) => (v === '' ? 0 : Number(v));

  const byPos = new Map<string, Deal[]>();
  let skipped = 0;
  for (const line of data.slice(1)) {
    const c = parseCsvLine(line);
    const type = col(c, 'type').toLowerCase();
    if (type !== 'buy' && type !== 'sell') { skipped++; continue; } // 入金、出金等非交易紀錄
    const d: Deal = {
      ticket: col(c, 'ticket'), position_id: col(c, 'position_id'), time: col(c, 'time'),
      symbol: col(c, 'symbol'), type, entry: col(c, 'entry').toLowerCase(),
      volume: num(col(c, 'volume')), price: num(col(c, 'price')), sl: num(col(c, 'sl')), tp: num(col(c, 'tp')),
      commission: num(col(c, 'commission')), swap: num(col(c, 'swap')), profit: num(col(c, 'profit')),
      contract_size: num(col(c, 'contract_size')) || 1,
    };
    if (!byPos.has(d.position_id)) byPos.set(d.position_id, []);
    byPos.get(d.position_id)!.push(d);
  }

  const trades: Mt5Trade[] = [];
  let open = 0;
  for (const [pid, deals] of byPos) {
    deals.sort((a, b) => a.time.localeCompare(b.time));
    const ins = deals.filter((d) => d.entry === 'in');
    const outs = deals.filter((d) => d.entry !== 'in');
    const inVol = ins.reduce((s, d) => s + d.volume, 0);
    const outVol = outs.reduce((s, d) => s + d.volume, 0);
    if (!ins.length || !outs.length || Math.abs(inVol - outVol) > 1e-8) { open++; continue; }
    const first = ins[0];
    const side = first.type === 'buy' ? 'long' : 'short';
    const entry = ins.reduce((s, d) => s + d.price * d.volume, 0) / inVol;
    const exit = outs.reduce((s, d) => s + d.price * d.volume, 0) / outVol;
    const gross = deals.reduce((s, d) => s + d.profit, 0);
    const commission = deals.reduce((s, d) => s + d.commission, 0);
    const swap = deals.reduce((s, d) => s + d.swap, 0);
    const mult = first.contract_size;
    const sl = first.sl || null;
    const tp = first.tp || null;
    trades.push({
      external_id: pid, symbol: first.symbol, side,
      open_time: serverTimeToUtc(first.time, offsetSec),
      close_time: serverTimeToUtc(outs[outs.length - 1].time, offsetSec),
      quantity: round(inVol, 4), entry_price: entry, exit_price: exit,
      gross_pnl: round(gross), commission: round(commission), swap: round(swap),
      net_pnl: round(gross + commission + swap),
      stop_loss: sl, take_profit: tp,
      initial_risk: sl ? round(Math.abs(entry - sl) * inVol * mult) : null,
      initial_target: tp ? round(Math.abs(tp - entry) * inVol * mult) : null,
      multiplier: mult,
      executions: deals.map((d) => ({
        time: serverTimeToUtc(d.time, offsetSec), price: d.price,
        quantity: d.type === 'buy' ? d.volume : -d.volume, gross_pnl: d.profit, external_id: d.ticket,
      })),
    });
  }
  trades.sort((a, b) => a.close_time.localeCompare(b.close_time));
  return { trades, open_positions: open, skipped_rows: skipped };
}

/**
 * 寫進資料庫。三種情況：
 * 1. 這個部位以前從 MT5 匯過 → 略過（不重複）
 * 2. 對得上一筆從 TradeZella 搬來的交易（同商品、同方向、進場時間差 3 分鐘內）
 *    → 用 MT5 的精確數字更新那一筆，保留它的策略、規則勾選、筆記
 * 3. 都不是 → 新增
 */
export function importMt5Csv(db: DatabaseSync, text: string, accountId: number) {
  const parsed = parseMt5Csv(text);
  let inserted = 0, matched = 0, duplicates = 0;
  tx(db, () => {
    const exists = db.prepare("SELECT id FROM trades WHERE source = 'mt5' AND external_id = ?");
    const candidates = db.prepare(`SELECT id, open_time FROM trades
      WHERE account_id = ? AND source <> 'mt5' AND side = ? AND replace(symbol, '.', '') LIKE ? || '%'`);
    const insExec = db.prepare('INSERT INTO executions (trade_id, time, price, quantity, gross_pnl, external_id) VALUES (?, ?, ?, ?, ?, ?)');
    for (const t of parsed.trades) {
      if (exists.get(t.external_id)) { duplicates++; continue; }
      const root = t.symbol.replace(/[^A-Za-z0-9]/g, '').slice(0, 6);
      const cands = candidates.all(accountId, t.side, root) as { id: number; open_time: string }[];
      const hit = cands.find((c) => Math.abs(Date.parse(c.open_time) - Date.parse(t.open_time)) <= 180_000);
      const vals = [t.symbol, t.side, t.open_time, t.close_time, t.quantity, t.entry_price, t.exit_price,
        t.gross_pnl, t.commission, t.swap, t.net_pnl, t.stop_loss, t.take_profit, t.multiplier];
      let id: number;
      if (hit) {
        id = hit.id;
        db.prepare(`UPDATE trades SET source = 'mt5', external_id = ?, symbol = ?, side = ?, open_time = ?, close_time = ?,
          quantity = ?, entry_price = ?, exit_price = ?, gross_pnl = ?, commission = ?, swap = ?, net_pnl = ?,
          stop_loss = COALESCE(?, stop_loss), take_profit = COALESCE(?, take_profit), multiplier = ?,
          initial_risk = COALESCE(initial_risk, ?), initial_target = COALESCE(initial_target, ?) WHERE id = ?`)
          .run(t.external_id, ...vals, t.initial_risk, t.initial_target, id);
        db.prepare('DELETE FROM executions WHERE trade_id = ?').run(id);
        matched++;
      } else {
        const r = db.prepare(`INSERT INTO trades (account_id, source, external_id, symbol, side, open_time, close_time,
          quantity, entry_price, exit_price, gross_pnl, commission, swap, net_pnl, stop_loss, take_profit, multiplier,
          initial_risk, initial_target) VALUES (?, 'mt5', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(accountId, t.external_id, ...vals, t.initial_risk, t.initial_target);
        id = Number(r.lastInsertRowid);
        inserted++;
      }
      for (const e of t.executions) insExec.run(id, e.time, e.price, e.quantity, e.gross_pnl, e.external_id);
    }
  });
  return {
    found: parsed.trades.length, inserted, matched, duplicates,
    open_positions: parsed.open_positions, skipped_rows: parsed.skipped_rows,
  };
}
