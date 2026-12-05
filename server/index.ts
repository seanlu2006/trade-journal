// 後端入口：提供 /api/* 給網頁用。資料都在 data/journal.db。
import { Hono } from 'hono';
import { compress } from 'hono/compress';
import { bodyLimit } from 'hono/body-limit';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { openDb, getSetting, tx, ROOT } from './db.ts';
import {
  decorate, summarize, daily, groupBy, durationBucket, ruleStats, DURATION_ORDER,
  type Row, type Trade,
} from './stats.ts';
import { importMt5Csv } from './mt5.ts';
import { candlesForTrade, importCandlesCsv } from './candles.ts';
import { cleanDrawing, isDrawing } from '../src/drawmath.ts';
import { registerBacktest } from './backtest.ts';

const db = openDb();
const app = new Hono();
const now = () => new Date().toISOString();
const tz = () => getSetting(db, 'timezone', 'Asia/Taipei');

// 回應先 gzip 壓縮再送：放上雲端後，對外流量（GCP 免費每月 1GB）大約省掉 3/4
app.use('*', compress());

// ---------- 讀交易 ----------

type Filters = {
  kind: string; from?: string; to?: string; account?: string; symbol?: string;
  side?: string; status?: string; strategy?: string;
};

function filtersFrom(q: Record<string, string>): Filters {
  return {
    kind: q.kind || 'live', from: q.from, to: q.to, account: q.account,
    symbol: q.symbol, side: q.side, status: q.status, strategy: q.strategy,
  };
}

type FullTrade = Trade & {
  account_id: number; account_name: string; source: string; stop_loss: number | null;
  take_profit: number | null; mae_price: number | null; mfe_price: number | null;
  rating: number | null; reviewed: number; strategy_name: string | null;
};

function loadTrades(f: Filters): FullTrade[] {
  const rows = db.prepare(`
    SELECT t.*, a.name AS account_name, s.name AS strategy_name
    FROM trades t
    JOIN accounts a ON a.id = t.account_id
    LEFT JOIN strategies s ON s.id = t.strategy_id
    WHERE a.kind = ? AND t.close_time IS NOT NULL
    ORDER BY t.close_time`).all(f.kind) as unknown as (Row & Record<string, unknown>)[];
  const zone = tz();
  let list = rows.map((r) => decorate(r, zone) as FullTrade);
  if (f.from) list = list.filter((t) => t.date >= f.from!);
  if (f.to) list = list.filter((t) => t.date <= f.to!);
  if (f.account) list = list.filter((t) => String(t.account_id) === f.account);
  if (f.symbol) list = list.filter((t) => t.symbol === f.symbol);
  if (f.side) list = list.filter((t) => t.side === f.side);
  if (f.status) list = list.filter((t) => t.status === f.status);
  if (f.strategy) list = list.filter((t) => (f.strategy === 'none' ? t.strategy_id == null : String(t.strategy_id) === f.strategy));
  return list;
}

function strategyTree(strategyId?: number) {
  const strategies = (strategyId
    ? db.prepare('SELECT * FROM strategies WHERE id = ?').all(strategyId)
    : db.prepare('SELECT * FROM strategies ORDER BY archived, name').all()) as Record<string, unknown>[];
  const groups = db.prepare('SELECT * FROM rule_groups ORDER BY position, id').all() as { id: number; strategy_id: number; name: string }[];
  const rules = db.prepare('SELECT id, group_id, text FROM rules ORDER BY position, id').all() as { id: number; group_id: number; text: string }[];
  return strategies.map((s) => ({
    ...s,
    groups: groups.filter((g) => g.strategy_id === s.id).map((g) => ({ ...g, rules: rules.filter((r) => r.group_id === g.id) })),
  }));
}

function followedMap(): Map<number, Set<number>> {
  const map = new Map<number, Set<number>>();
  for (const r of db.prepare('SELECT trade_id, rule_id FROM trade_rules').all() as { trade_id: number; rule_id: number }[]) {
    if (!map.has(r.trade_id)) map.set(r.trade_id, new Set());
    map.get(r.trade_id)!.add(r.rule_id);
  }
  return map;
}

// ---------- 基本資料 ----------

app.get('/api/meta', (c) => {
  const accounts = db.prepare('SELECT * FROM accounts ORDER BY kind DESC, id').all();
  const symbols = (db.prepare('SELECT DISTINCT symbol FROM trades ORDER BY symbol').all() as { symbol: string }[]).map((r) => r.symbol);
  return c.json({ accounts, symbols, strategies: strategyTree(), timezone: tz() });
});

// 圖表外觀設定（K 棒顏色、背景、格線…）：存成 JSON，手機和電腦共用。內容由前端的 normalizeStyle 檢查
app.get('/api/settings/chart', (c) => {
  const raw = getSetting(db, 'chart_style', '');
  try { return c.json(raw ? JSON.parse(raw) : null); } catch { return c.json(null); }
});
app.put('/api/settings/chart', bodyLimit({ maxSize: 8 * 1024, onError: (c) => c.json({ error: '設定太大' }, 413) }), async (c) => {
  const text = await c.req.text();
  if (text.length > 5000) return c.json({ error: '設定太大' }, 400);
  let v: unknown;
  try { v = JSON.parse(text); } catch { return c.json({ error: '設定格式不對' }, 400); }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return c.json({ error: '設定格式不對' }, 400);
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run('chart_style', JSON.stringify(v));
  return c.json({ ok: true });
});

app.get('/api/trades', (c) => {
  const list = loadTrades(filtersFrom(c.req.query()));
  const followed = followedMap();
  const ruleCount = new Map<number, number>();
  for (const s of strategyTree() as unknown as { id: number; groups: { rules: unknown[] }[] }[]) {
    ruleCount.set(s.id, s.groups.reduce((n, g) => n + g.rules.length, 0));
  }
  const noted = new Set((db.prepare("SELECT trade_id FROM notes WHERE trade_id IS NOT NULL AND deleted_at IS NULL AND body <> ''").all() as { trade_id: number }[]).map((r) => r.trade_id));
  return c.json(list.reverse().map((t) => ({
    ...t,
    rules_followed: followed.get(t.id)?.size ?? 0,
    rules_total: t.strategy_id ? ruleCount.get(t.strategy_id) ?? 0 : 0,
    has_note: noted.has(t.id),
  })));
});

app.get('/api/trades/:id', (c) => {
  const id = Number(c.req.param('id'));
  const base = db.prepare('SELECT a.kind FROM trades t JOIN accounts a ON a.id = t.account_id WHERE t.id = ?').get(id) as { kind: string } | undefined;
  if (!base) return c.json({ error: 'not found' }, 404);
  const all = loadTrades({ kind: base.kind });
  const i = all.findIndex((t) => t.id === id);
  const trade = all[i];
  if (!trade) return c.json({ error: 'not found' }, 404);
  const executions = db.prepare('SELECT * FROM executions WHERE trade_id = ? ORDER BY time, id').all(id);
  const rules = (db.prepare('SELECT rule_id FROM trade_rules WHERE trade_id = ?').all(id) as { rule_id: number }[]).map((r) => r.rule_id);
  const note = db.prepare("SELECT * FROM notes WHERE trade_id = ? AND deleted_at IS NULL ORDER BY id LIMIT 1").get(id) ?? null;
  const dailyNote = db.prepare("SELECT * FROM notes WHERE folder = 'daily' AND note_date = ? AND deleted_at IS NULL LIMIT 1").get(trade.date) ?? null;
  const attachments = db.prepare('SELECT * FROM attachments WHERE trade_id = ? ORDER BY id').all(id);
  return c.json({
    trade, executions, rules, note, daily_note: dailyNote, attachments,
    prev_id: all[i - 1]?.id ?? null, next_id: all[i + 1]?.id ?? null,
  });
});

/** 這筆交易前後的 K 線（tf = 幾分鐘一根） */
app.get('/api/trades/:id/candles', async (c) => {
  const row = db.prepare('SELECT symbol, open_time, close_time FROM trades WHERE id = ?').get(Number(c.req.param('id'))) as
    { symbol: string; open_time: string; close_time: string | null } | undefined;
  if (!row) return c.json({ error: 'not found' }, 404);
  return c.json(await candlesForTrade(row.symbol, row.open_time, row.close_time, Number(c.req.query('tf') ?? 5)));
});

/** 圖表上畫的東西：整份讀、整份存 */
app.get('/api/trades/:id/drawings', (c) => {
  const row = db.prepare('SELECT data FROM trade_drawings WHERE trade_id = ?').get(Number(c.req.param('id'))) as { data: string } | undefined;
  return c.json(row ? JSON.parse(row.data) : []);
});
app.put('/api/trades/:id/drawings', bodyLimit({ maxSize: 1024 * 1024, onError: (c) => c.json({ error: '畫圖資料太大' }, 413) }), async (c) => {
  const id = Number(c.req.param('id'));
  const list = await c.req.json();
  if (!Array.isArray(list) || list.length > 500 || !list.every(isDrawing)) return c.json({ error: '畫圖資料格式不對' }, 400);
  if (!db.prepare('SELECT 1 FROM trades WHERE id = ?').get(id)) return c.json({ error: 'not found' }, 404);
  db.prepare(`INSERT INTO trade_drawings (trade_id, data, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(trade_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`).run(id, JSON.stringify(list.map(cleanDrawing)), now());
  return c.json({ ok: true, count: list.length });
});

app.patch('/api/trades/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const body = await c.req.json();
  const allowed = ['rating', 'reviewed', 'strategy_id', 'stop_loss', 'take_profit', 'initial_risk', 'initial_target'];
  const keys = Object.keys(body).filter((k) => allowed.includes(k));
  if (!keys.length) return c.json({ error: 'nothing to update' }, 400);
  tx(db, () => {
    db.prepare(`UPDATE trades SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => body[k]), id);
    // 換策略時，舊策略的規則勾選就不適用了
    if (keys.includes('strategy_id')) {
      db.prepare(`DELETE FROM trade_rules WHERE trade_id = ? AND rule_id NOT IN (
        SELECT r.id FROM rules r JOIN rule_groups g ON g.id = r.group_id WHERE g.strategy_id IS ?)`).run(id, body.strategy_id);
    }
  });
  return c.json({ ok: true });
});

app.put('/api/trades/:id/rules', async (c) => {
  const id = Number(c.req.param('id'));
  const { rule_ids } = (await c.req.json()) as { rule_ids: number[] };
  tx(db, () => {
    db.prepare('DELETE FROM trade_rules WHERE trade_id = ?').run(id);
    const ins = db.prepare('INSERT OR IGNORE INTO trade_rules (trade_id, rule_id) VALUES (?, ?)');
    for (const rid of rule_ids) ins.run(id, rid);
  });
  return c.json({ ok: true });
});

app.delete('/api/trades/:id', (c) => {
  db.prepare('DELETE FROM trades WHERE id = ?').run(Number(c.req.param('id')));
  return c.json({ ok: true });
});

// ---------- 統計 ----------

app.get('/api/stats', (c) => {
  const list = loadTrades(filtersFrom(c.req.query()));
  const byWeekday = groupBy(list, (t) => t.weekday).sort((a, b) => a.key - b.key);
  const byHour = groupBy(list, (t) => t.hour).sort((a, b) => a.key - b.key);
  const byDuration = groupBy(list, (t) => durationBucket(t.hold_sec))
    .sort((a, b) => DURATION_ORDER.indexOf(a.key) - DURATION_ORDER.indexOf(b.key));
  const bySymbol = groupBy(list, (t) => t.symbol).sort((a, b) => b.net_pnl - a.net_pnl);
  const byMonth = groupBy(list, (t) => t.date.slice(0, 7)).sort((a, b) => a.key.localeCompare(b.key));
  return c.json({
    summary: summarize(list), daily: daily(list),
    by_weekday: byWeekday, by_hour: byHour, by_duration: byDuration, by_symbol: bySymbol, by_month: byMonth,
  });
});

// ---------- 策略 ----------

app.get('/api/strategies', (c) => {
  const list = loadTrades({ kind: c.req.query('kind') || 'live' });
  return c.json(strategyTree().map((s) => {
    const mine = list.filter((t) => t.strategy_id === (s as unknown as { id: number }).id);
    return { ...s, summary: summarize(mine) };
  }));
});

app.get('/api/strategies/:id', (c) => {
  const id = Number(c.req.param('id'));
  const [strategy] = strategyTree(id) as unknown as { id: number; groups: { rules: { id: number }[] }[] }[];
  if (!strategy) return c.json({ error: 'not found' }, 404);
  const mine = loadTrades({ ...filtersFrom(c.req.query()), strategy: String(id) });
  const ruleIds = strategy.groups.flatMap((g) => g.rules.map((r) => r.id));
  const notes = db.prepare("SELECT body FROM notes WHERE folder = 'strategy' AND external_id = ? AND deleted_at IS NULL").get(`strategy:${id}`) as { body: string } | undefined;
  return c.json({
    strategy, summary: summarize(mine), daily: daily(mine),
    rule_stats: ruleStats(mine, followedMap(), ruleIds),
    trades: [...mine].reverse(), notes: notes?.body ?? '',
  });
});

app.post('/api/strategies', async (c) => {
  const { name } = await c.req.json();
  const r = db.prepare('INSERT INTO strategies (name, created_at) VALUES (?, ?)').run(String(name || 'New strategy'), now());
  return c.json({ id: Number(r.lastInsertRowid) });
});
app.patch('/api/strategies/:id', async (c) => {
  const body = await c.req.json();
  const keys = Object.keys(body).filter((k) => ['name', 'description', 'archived'].includes(k));
  if (keys.length) db.prepare(`UPDATE strategies SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => body[k]), Number(c.req.param('id')));
  return c.json({ ok: true });
});
app.delete('/api/strategies/:id', (c) => {
  db.prepare('DELETE FROM strategies WHERE id = ?').run(Number(c.req.param('id')));
  return c.json({ ok: true });
});
app.put('/api/strategies/:id/notes', async (c) => {
  const id = Number(c.req.param('id'));
  const { body } = await c.req.json();
  const ext = `strategy:${id}`;
  const cur = db.prepare("SELECT id FROM notes WHERE folder = 'strategy' AND external_id = ?").get(ext) as { id: number } | undefined;
  if (cur) db.prepare('UPDATE notes SET body = ?, updated_at = ? WHERE id = ?').run(body, now(), cur.id);
  else db.prepare("INSERT INTO notes (folder, body, external_id, created_at, updated_at) VALUES ('strategy', ?, ?, ?, ?)").run(body, ext, now(), now());
  return c.json({ ok: true });
});

app.post('/api/strategies/:id/groups', async (c) => {
  const sid = Number(c.req.param('id'));
  const { name } = await c.req.json();
  const pos = (db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM rule_groups WHERE strategy_id = ?').get(sid) as { p: number }).p;
  const r = db.prepare('INSERT INTO rule_groups (strategy_id, name, position) VALUES (?, ?, ?)').run(sid, String(name || 'New group'), pos);
  return c.json({ id: Number(r.lastInsertRowid) });
});
app.patch('/api/groups/:id', async (c) => {
  const { name } = await c.req.json();
  db.prepare('UPDATE rule_groups SET name = ? WHERE id = ?').run(String(name), Number(c.req.param('id')));
  return c.json({ ok: true });
});
app.delete('/api/groups/:id', (c) => {
  db.prepare('DELETE FROM rule_groups WHERE id = ?').run(Number(c.req.param('id')));
  return c.json({ ok: true });
});
app.post('/api/groups/:id/rules', async (c) => {
  const gid = Number(c.req.param('id'));
  const { text } = await c.req.json();
  const pos = (db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM rules WHERE group_id = ?').get(gid) as { p: number }).p;
  const r = db.prepare('INSERT INTO rules (group_id, text, position) VALUES (?, ?, ?)').run(gid, String(text || 'New rule'), pos);
  return c.json({ id: Number(r.lastInsertRowid) });
});
app.patch('/api/rules/:id', async (c) => {
  const { text } = await c.req.json();
  db.prepare('UPDATE rules SET text = ? WHERE id = ?').run(String(text), Number(c.req.param('id')));
  return c.json({ ok: true });
});
app.delete('/api/rules/:id', (c) => {
  db.prepare('DELETE FROM rules WHERE id = ?').run(Number(c.req.param('id')));
  return c.json({ ok: true });
});

// ---------- 筆記 ----------

app.get('/api/notes', (c) => {
  const { folder, q, trash } = c.req.query();
  const where = [trash ? 'n.deleted_at IS NOT NULL' : 'n.deleted_at IS NULL', "n.folder <> 'strategy'"];
  const args: string[] = [];
  if (folder === 'favorites') where.push('n.favorite = 1');
  else if (folder && folder !== 'all') { where.push('n.folder = ?'); args.push(folder); }
  if (q) { where.push('(n.title LIKE ? OR n.body LIKE ?)'); args.push(`%${q}%`, `%${q}%`); }
  const rows = db.prepare(`
    SELECT n.id, n.folder, n.title, substr(n.body, 1, 140) AS snippet, n.trade_id, n.note_date, n.favorite,
           n.created_at, n.updated_at, n.deleted_at, t.symbol, t.side, t.net_pnl, t.close_time
    FROM notes n LEFT JOIN trades t ON t.id = n.trade_id
    WHERE ${where.join(' AND ')}
    ORDER BY COALESCE(n.note_date, substr(t.close_time, 1, 10), substr(n.updated_at, 1, 10)) DESC, n.id DESC`).all(...args);
  return c.json(rows);
});

app.get('/api/notes/counts', (c) => {
  const rows = db.prepare("SELECT folder, COUNT(*) AS n FROM notes WHERE deleted_at IS NULL AND folder <> 'strategy' GROUP BY folder").all() as { folder: string; n: number }[];
  const counts: Record<string, number> = { all: 0 };
  for (const r of rows) { counts[r.folder] = r.n; counts.all += r.n; }
  counts.favorites = (db.prepare('SELECT COUNT(*) AS n FROM notes WHERE deleted_at IS NULL AND favorite = 1').get() as { n: number }).n;
  counts.trash = (db.prepare('SELECT COUNT(*) AS n FROM notes WHERE deleted_at IS NOT NULL').get() as { n: number }).n;
  return c.json(counts);
});

app.get('/api/notes/:id', (c) => {
  const row = db.prepare('SELECT * FROM notes WHERE id = ?').get(Number(c.req.param('id')));
  return row ? c.json(row) : c.json({ error: 'not found' }, 404);
});

app.post('/api/notes', async (c) => {
  const b = await c.req.json();
  const r = db.prepare('INSERT INTO notes (folder, title, body, trade_id, note_date, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(b.folder || 'general', b.title || '', b.body || '', b.trade_id ?? null, b.note_date ?? null, now(), now());
  return c.json({ id: Number(r.lastInsertRowid) });
});

app.patch('/api/notes/:id', async (c) => {
  const b = await c.req.json();
  const keys = Object.keys(b).filter((k) => ['title', 'body', 'favorite', 'folder'].includes(k));
  if (keys.length) {
    db.prepare(`UPDATE notes SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
      .run(...keys.map((k) => b[k]), now(), Number(c.req.param('id')));
  }
  return c.json({ ok: true });
});

app.delete('/api/notes/:id', (c) => {
  const id = Number(c.req.param('id'));
  if (c.req.query('hard')) db.prepare('DELETE FROM notes WHERE id = ?').run(id);
  else db.prepare('UPDATE notes SET deleted_at = ? WHERE id = ?').run(now(), id); // 先進垃圾桶
  return c.json({ ok: true });
});
app.post('/api/notes/:id/restore', (c) => {
  db.prepare('UPDATE notes SET deleted_at = NULL WHERE id = ?').run(Number(c.req.param('id')));
  return c.json({ ok: true });
});

/** 單筆交易的筆記：有就更新、沒有就新增 */
app.put('/api/trades/:id/note', async (c) => {
  const id = Number(c.req.param('id'));
  const { body } = await c.req.json();
  const cur = db.prepare('SELECT id FROM notes WHERE trade_id = ? AND deleted_at IS NULL ORDER BY id LIMIT 1').get(id) as { id: number } | undefined;
  if (cur) db.prepare('UPDATE notes SET body = ?, updated_at = ? WHERE id = ?').run(body, now(), cur.id);
  else db.prepare("INSERT INTO notes (folder, body, trade_id, created_at, updated_at) VALUES ('trade', ?, ?, ?, ?)").run(body, id, now(), now());
  return c.json({ ok: true });
});

/** 每日日誌：一天一篇 */
app.get('/api/daily/:date', (c) => {
  const row = db.prepare("SELECT * FROM notes WHERE folder = 'daily' AND note_date = ? AND deleted_at IS NULL LIMIT 1").get(c.req.param('date'));
  return c.json(row ?? null);
});
app.put('/api/daily/:date', async (c) => {
  const date = c.req.param('date');
  const { body } = await c.req.json();
  const cur = db.prepare("SELECT id FROM notes WHERE folder = 'daily' AND note_date = ? AND deleted_at IS NULL LIMIT 1").get(date) as { id: number } | undefined;
  if (cur) db.prepare('UPDATE notes SET body = ?, updated_at = ? WHERE id = ?').run(body, now(), cur.id);
  else db.prepare("INSERT INTO notes (folder, title, body, note_date, created_at, updated_at) VALUES ('daily', ?, ?, ?, ?, ?)").run(date, body, date, now(), now());
  return c.json({ ok: true });
});

// ---------- 匯入 ----------

app.post('/api/import/mt5', async (c) => {
  const text = await c.req.text();
  const accountId = Number(c.req.query('account'));
  if (!accountId) return c.json({ error: '請先選擇要匯入到哪個帳戶' }, 400);
  try {
    return c.json(importMt5Csv(db, text, accountId));
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : String(e) }, 400);
  }
});

/**
 * 自動同步專用（雲端主機上的同步腳本呼叫）：匯進以 name 命名的帳戶，沒有就自動建立。
 * 換模擬帳號時，同步腳本換一個 name，新舊帳號的交易就不會混在同一個帳戶裡。
 */
app.post('/api/import/mt5-auto', async (c) => {
  const name = (c.req.query('name') || 'MT5 demo (auto sync)').slice(0, 80);
  const ext = `mt5-auto:${name}`;
  db.prepare("INSERT OR IGNORE INTO accounts (name, broker, kind, external_id) VALUES (?, 'mt5', 'live', ?)").run(name, ext);
  const { id } = db.prepare('SELECT id FROM accounts WHERE external_id = ?').get(ext) as { id: number };
  try {
    return c.json({ account_id: id, ...importMt5Csv(db, await c.req.text(), id) });
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : String(e) }, 400);
  }
});

/** 自動同步專用：匯入 MT5 匯出的 1 分鐘 K 線（K 線圖和回放用） */
app.post('/api/import/candles', async (c) => {
  try {
    return c.json(importCandlesCsv(await c.req.text()));
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : String(e) }, 400);
  }
});

registerBacktest(app, db);

app.onError((err, c) => {
  console.error(err);
  return c.json({ error: err.message }, 500);
});

// 正式模式（npm run build 之後 npm start）：同一個伺服器順便送出網頁
const dist = join(ROOT, 'dist');
if (process.env.NODE_ENV === 'production' && existsSync(dist)) {
  app.use('/*', serveStatic({ root: './dist' }));
  app.get('*', serveStatic({ path: './dist/index.html' }));
}

// 不讀通用的 PORT 環境變數：開發工具常把它設成網頁的埠號，會跟 Vite 撞在一起
const port = Number(process.env.TJ_API_PORT ?? 4311);
// 只聽本機（127.0.0.1）：同一個 Wi-Fi 上的其他裝置連不進來。日誌裡是個人交易資料，不該對區域網路開放。
serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }, () => console.log(`API ready on http://127.0.0.1:${port}`));
