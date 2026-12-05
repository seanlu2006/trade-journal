// 手動回放的後端：回放場次、給回放用的 K 線、把平倉的回測交易寫進交易表
import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { DatabaseSync } from 'node:sqlite';
import { getSetting, tx } from './db.ts';
import { contractSize, decorate, summarize, type Row } from './stats.ts';
import { ensure, instrumentFor, read } from './candles.ts';
import { cleanDrawing, isDrawing } from '../src/drawmath.ts';

const DAY = 86400;
export const MAX_SESSION_DAYS = 62;
export const LOOKBACK_DAYS = 10; // 場次開始前多給幾天 K 線，才有背景可看

type SessionRow = {
  id: number; name: string; description: string; symbol: string; strategy_id: number | null;
  start_time: string; end_time: string; start_balance: number; cursor: number | null;
  state: string; drawings: string; seconds_spent: number; notes: string; created_at: string; updated_at: string;
};

export function registerBacktest(app: Hono, db: DatabaseSync) {
  const now = () => new Date().toISOString();
  const tz = () => getSetting(db, 'timezone', 'Asia/Taipei');

  const accountId = (): number => {
    const row = db.prepare("SELECT id FROM accounts WHERE kind = 'backtest' ORDER BY id LIMIT 1").get() as { id: number } | undefined;
    if (row) return row.id;
    return Number(db.prepare("INSERT INTO accounts (name, broker, kind) VALUES ('Backtesting', '', 'backtest')").run().lastInsertRowid);
  };
  const sessionTrades = (id: number) => {
    const rows = db.prepare('SELECT * FROM trades WHERE bt_session_id = ? AND close_time IS NOT NULL ORDER BY close_time').all(id) as unknown as Row[];
    const zone = tz();
    return rows.map((r) => decorate(r, zone));
  };
  const view = (s: SessionRow) => {
    const trades = sessionTrades(s.id);
    const sum = summarize(trades);
    const start = Date.parse(s.start_time) / 1000, end = Date.parse(s.end_time) / 1000;
    const strategy = s.strategy_id ? (db.prepare('SELECT name FROM strategies WHERE id = ?').get(s.strategy_id) as { name: string } | undefined) : undefined;
    return {
      id: s.id, name: s.name, description: s.description, symbol: s.symbol, strategy_id: s.strategy_id, strategy_name: strategy?.name ?? null,
      start_time: s.start_time, end_time: s.end_time, start_balance: s.start_balance, cursor: s.cursor,
      seconds_spent: s.seconds_spent, notes: s.notes ?? '', created_at: s.created_at, updated_at: s.updated_at,
      trades: sum.total_trades, realized: sum.net_pnl, balance: s.start_balance + sum.net_pnl, win_rate: sum.win_rate,
      progress: s.cursor == null || end <= start ? 0 : Math.min(1, Math.max(0, (s.cursor - start) / (end - start))),
    };
  };
  const find = (id: number) => db.prepare('SELECT * FROM bt_sessions WHERE id = ?').get(id) as unknown as SessionRow | undefined;

  app.get('/api/bt/sessions', (c) => {
    const rows = db.prepare('SELECT * FROM bt_sessions ORDER BY updated_at DESC').all() as unknown as SessionRow[];
    return c.json(rows.map(view));
  });

  app.post('/api/bt/sessions', async (c) => {
    const b = await c.req.json();
    const name = String(b.name ?? '').trim();
    const symbol = String(b.symbol ?? '').trim().toUpperCase();
    const start = Date.parse(b.start_time), end = Date.parse(b.end_time);
    const balance = Number(b.start_balance);
    if (!name) return c.json({ error: '請輸入場次名稱' }, 400);
    if (!instrumentFor(symbol)) return c.json({ error: `還不支援 ${symbol || '這個商品'} 的回放資料` }, 400);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return c.json({ error: '請填開始與結束時間' }, 400);
    if (end <= start) return c.json({ error: '結束時間要晚於開始時間' }, 400);
    if (start > Date.now()) return c.json({ error: '開始時間不能在未來' }, 400);
    if ((end - start) / 1000 > MAX_SESSION_DAYS * DAY) return c.json({ error: `一場最長 ${MAX_SESSION_DAYS} 天` }, 400);
    if (!(balance > 0)) return c.json({ error: '起始資金要大於 0' }, 400);
    const r = db.prepare(`INSERT INTO bt_sessions (name, description, symbol, strategy_id, start_time, end_time, start_balance, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(name, String(b.description ?? ''), symbol, b.strategy_id || null,
      new Date(start).toISOString(), new Date(Math.min(end, Date.now())).toISOString(), balance, now(), now());
    return c.json({ id: Number(r.lastInsertRowid) });
  });

  app.get('/api/bt/sessions/:id', (c) => {
    const s = find(Number(c.req.param('id')));
    if (!s) return c.json({ error: 'not found' }, 404);
    return c.json({ ...view(s), state: JSON.parse(s.state || '{}'), multiplier: contractSize(s.symbol), closed: sessionTrades(s.id).reverse() });
  });

  app.patch('/api/bt/sessions/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const b = await c.req.json().catch(() => null);
    if (!b || typeof b !== 'object' || Array.isArray(b)) return c.json({ error: '格式不對' }, 400);
    const sets: string[] = [];
    const vals: (string | number | null)[] = [];
    if ('strategy_id' in b && b.strategy_id !== null) {
      if (!Number.isInteger(b.strategy_id) || b.strategy_id <= 0 || !db.prepare('SELECT 1 FROM strategies WHERE id = ?').get(b.strategy_id))
        return c.json({ error: '找不到這個策略' }, 400);
    }
    if ('notes' in b && (typeof b.notes !== 'string' || b.notes.length > 50_000)) return c.json({ error: '筆記格式不對或太長' }, 400);
    for (const k of ['name', 'description', 'cursor', 'seconds_spent', 'strategy_id', 'notes'] as const) if (k in b) { sets.push(`${k} = ?`); vals.push(b[k]); }
    if ('state' in b) { sets.push('state = ?'); vals.push(JSON.stringify(b.state)); }
    if (!sets.length) return c.json({ error: 'nothing to update' }, 400);
    db.prepare(`UPDATE bt_sessions SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`).run(...vals, now(), id);
    return c.json({ ok: true });
  });

  app.delete('/api/bt/sessions/:id', (c) => {
    const id = Number(c.req.param('id'));
    const n = tx(db, () => {
      const r = db.prepare('DELETE FROM trades WHERE bt_session_id = ?').run(id);
      db.prepare('DELETE FROM bt_sessions WHERE id = ?').run(id);
      return Number(r.changes);
    });
    return c.json({ ok: true, trades_deleted: n });
  });

  /** 回放中平倉的一筆交易 → 寫進交易表（之後在 Backtesting 模式的 Trades／Reports 都看得到） */
  app.post('/api/bt/sessions/:id/trades', async (c) => {
    const s = find(Number(c.req.param('id')));
    if (!s) return c.json({ error: 'not found' }, 404);
    const b = await c.req.json();
    const side = b.side === 'short' ? 'short' : 'long';
    const qty = Number(b.qty), entry = Number(b.entry), exit = Number(b.exit);
    const t0 = Number(b.entryTime), t1 = Number(b.exitTime), net = Number(b.pnl);
    if (![qty, entry, exit, t0, t1, net].every(Number.isFinite) || qty <= 0) return c.json({ error: '交易資料不完整' }, 400);
    const mult = contractSize(s.symbol);
    const sl = b.sl0 == null ? null : Number(b.sl0), tp = b.tp0 == null ? null : Number(b.tp0);
    const iso = (sec: number) => new Date(sec * 1000).toISOString();
    const id = tx(db, () => {
      const seq = (db.prepare('SELECT COUNT(*) AS n FROM trades WHERE bt_session_id = ?').get(s.id) as { n: number }).n + 1;
      const r = db.prepare(`INSERT INTO trades (account_id, source, external_id, symbol, side, open_time, close_time, quantity, entry_price,
          exit_price, gross_pnl, net_pnl, stop_loss, take_profit, initial_risk, initial_target, multiplier, mae_price, mfe_price, strategy_id, bt_session_id)
        VALUES (?, 'backtest', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(accountId(), `${s.id}:${seq}:${t1}`, s.symbol, side, iso(t0), iso(t1), qty, entry, exit, net, net, sl, tp,
          sl == null ? null : Math.abs(entry - sl) * qty * mult, tp == null ? null : Math.abs(tp - entry) * qty * mult, mult,
          b.worst ?? null, b.best ?? null, s.strategy_id, s.id);
      const tid = Number(r.lastInsertRowid);
      const ex = db.prepare('INSERT INTO executions (trade_id, time, price, quantity) VALUES (?, ?, ?, ?)');
      const d = side === 'long' ? 1 : -1;
      ex.run(tid, iso(t0), entry, d * qty);
      ex.run(tid, iso(t1), exit, -d * qty);
      return tid;
    });
    return c.json({ id });
  });

  /**
   * 回放往回跳到時間 after（UTC 秒）：刪掉這個場次「在那之後才平倉」的回測交易
   * （包含那之後才開的、那時還沒平倉的）。成交明細會跟著交易一起刪（外鍵 ON DELETE CASCADE）。
   */
  app.delete('/api/bt/sessions/:id/trades', (c) => {
    const s = find(Number(c.req.param('id')));
    if (!s) return c.json({ error: 'not found' }, 404);
    // after 一定要是整數秒，而且在場次時間範圍內（空字串會變成 0，那樣會把整個場次的交易刪光）
    const raw = c.req.query('after') ?? '';
    const after = Number(raw);
    const lo = Date.parse(s.start_time) / 1000 - DAY, hi = Date.parse(s.end_time) / 1000 + DAY;
    if (!/^\d+$/.test(raw) || after < lo || after > hi) return c.json({ error: 'after 要是場次時間內的 UTC 秒數' }, 400);
    const iso = new Date(after * 1000).toISOString();
    const r = db.prepare('DELETE FROM trades WHERE bt_session_id = ? AND close_time > ?').run(s.id, iso);
    return c.json({ ok: true, deleted: Number(r.changes) });
  });

  app.get('/api/bt/sessions/:id/drawings', (c) => {
    const s = find(Number(c.req.param('id')));
    return s ? c.json(JSON.parse(s.drawings || '[]')) : c.json({ error: 'not found' }, 404);
  });
  app.put('/api/bt/sessions/:id/drawings', bodyLimit({ maxSize: 1024 * 1024, onError: (c) => c.json({ error: '畫圖資料太大' }, 413) }), async (c) => {
    const list = await c.req.json();
    if (!Array.isArray(list) || list.length > 500 || !list.every(isDrawing)) return c.json({ error: '畫圖資料格式不對' }, 400);
    db.prepare('UPDATE bt_sessions SET drawings = ? WHERE id = ?').run(JSON.stringify(list.map(cleanDrawing)), Number(c.req.param('id')));
    return c.json({ ok: true, count: list.length });
  });

  /** 回放用的 1 分鐘 K 線。每列是 [時間秒, 開, 高, 低, 收]，比物件省一半以上的傳輸量 */
  app.get('/api/candles', async (c) => {
    const instrument = instrumentFor(c.req.query('symbol') ?? '');
    const from = Number(c.req.query('from')), to = Math.min(Number(c.req.query('to')), Math.floor(Date.now() / 1000));
    if (!instrument) return c.json({ error: '還不支援這個商品的 K 線資料' }, 400);
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return c.json({ error: '時間範圍不對' }, 400);
    if (to - from > (MAX_SESSION_DAYS + LOOKBACK_DAYS + 2) * DAY) return c.json({ error: '時間範圍太長' }, 400);
    let error: string | null = null;
    try {
      await ensure(instrument, from * 1000, to * 1000);
    } catch (e) {
      error = `下載 K 線失敗（${e instanceof Error ? e.message : String(e)}）`;
    }
    const rows = read(instrument, from * 1000, to * 1000);
    return c.json({ instrument, source: 'MT5／Dukascopy', error, candles: rows.map((r) => [r.time, r.open, r.high, r.low, r.close]) });
  });
}
