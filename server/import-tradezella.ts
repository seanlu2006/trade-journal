// 一次性搬家：把 data/import/tradezella/ 裡匯出的檔案寫進資料庫。
// 用法：npm run import:tz            （可重複執行，同一筆不會重複）
//      npm run import:tz -- --check  （只檢查數字，不寫入）
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { openDb, tx, DATA_DIR, getSetting } from './db.ts';
import { parseCsvLine } from './mt5.ts';
import { decorate, summarize, ruleStats, localParts, contractSize, type Row } from './stats.ts';

const DIR = join(DATA_DIR, 'import', 'tradezella');

/**
 * 個人資料（帳戶名稱、TradeZella 畫面上的統計數字）不寫在程式裡，放在 data/（不進版控）。
 * data/import/tradezella/expected.json 範例：
 * {
 *   "accounts": { "live": { "name": "MT5 1234", "external_id": "abcd1234" }, "backtest": { "name": "Backtesting", "external_id": "efgh5678" } },
 *   "stats": { "交易筆數": "100", "Net P&L": "0.00", "Trade win %": "50.00% (50/0/50)", ... }
 * }
 * stats 的 key 要跟 report() 印的標籤一樣；沒寫的項目只印我們算出來的數字。
 */
type Expected = {
  accounts?: Partial<Record<'live' | 'backtest', { name: string; external_id: string }>>;
  stats?: Record<string, string>;
};
function loadExpected(): Expected {
  const f = join(DIR, 'expected.json');
  return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as Expected) : {};
}

type Block = { name: string; fields: string[]; rows: Record<string, string>[] };

/** 解析 TOON 格式：`名稱[N]{欄位,...}:` 後面接 N 行縮排的資料 */
export function parseToon(text: string): Block[] {
  const blocks: Block[] = [];
  let cur: Block | null = null;
  for (const line of text.split(/\r?\n/)) {
    const head = line.match(/^(\w+)\[(\d+)\]\{([^}]*)\}:\s*$/);
    if (head) {
      cur = { name: head[1], fields: head[3].split(','), rows: [] };
      blocks.push(cur);
    } else if (cur && /^\s+\S/.test(line)) {
      const cells = parseCsvLine(line.trim());
      const row: Record<string, string> = {};
      cur.fields.forEach((f, i) => { row[f] = cells[i] ?? ''; });
      cur.rows.push(row);
    } else if (line.startsWith('#') || !line.trim()) {
      cur = null;
    }
  }
  return blocks;
}

/** 解析「## 標題」分段的 CSV（strategies.txt 用） */
function parseSections(text: string): Record<string, Record<string, string>[]> {
  const out: Record<string, Record<string, string>[]> = {};
  let name = '';
  let header: string[] | null = null;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('## ')) { name = line.slice(3).trim(); header = null; out[name] = []; }
    else if (!line.trim() || !name || /^[a-z_]+:\s/.test(line)) continue;
    else if (!header) header = parseCsvLine(line);
    else {
      const cells = parseCsvLine(line);
      const row: Record<string, string> = {};
      header.forEach((h, i) => { row[h] = cells[i] ?? ''; });
      out[name].push(row);
    }
  }
  return out;
}

/** 使用者時區的 "YYYY-MM-DD HH:MM" → UTC ISO 字串 */
export function localToUtc(s: string, tz: string): string {
  const guess = Date.parse(`${s.trim().replace(' ', 'T')}:00Z`);
  const p = localParts(new Date(guess).toISOString(), tz);
  const shown = Date.parse(`${p.date}T${p.clock}Z`);
  return new Date(guess - (shown - guess)).toISOString();
}

const SNAPS = [1, 10, 100, 1000, 100000];
function snap(x: number): number | null {
  if (!Number.isFinite(x) || x <= 0) return null;
  return SNAPS.reduce((best, c) => (Math.abs(Math.log(c / x)) < Math.abs(Math.log(best / x)) ? c : best));
}
const firstNumber = (s: string) => {
  const m = s.match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : null;
};
const files = (re: RegExp) => (existsSync(DIR) ? readdirSync(DIR).filter((f) => re.test(f)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })) : []);
const read = (f: string) => readFileSync(join(DIR, f), 'utf-8');

function upsertAccount(db: DatabaseSync, name: string, kind: string, ext: string): number {
  db.prepare('INSERT OR IGNORE INTO accounts (name, broker, kind, external_id) VALUES (?, ?, ?, ?)').run(name, kind === 'live' ? 'mt5' : '', kind, ext);
  return (db.prepare('SELECT id FROM accounts WHERE external_id = ?').get(ext) as { id: number }).id;
}

function importStrategies(db: DatabaseSync) {
  if (!existsSync(join(DIR, 'strategies.txt'))) return;
  const sec = parseSections(read('strategies.txt'));
  for (const p of sec.Playbooks ?? []) {
    db.prepare(`INSERT INTO strategies (name, description, external_id, created_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(external_id) DO UPDATE SET name = excluded.name, description = excluded.description`)
      .run(p.title, p.description, p.public_uid, p.created_at);
  }
  const sid = (uid: string) => (db.prepare('SELECT id FROM strategies WHERE external_id = ?').get(uid) as { id: number }).id;
  const groupIds = new Map<string, number>();
  let gpos = 0, rpos = 0;
  for (const r of sec.Rules ?? []) {
    const strategyId = sid(r.playbook_public_uid);
    const gname = r.group_title.trim();
    const gkey = `${strategyId}:${r.group_id}`;
    if (!groupIds.has(gkey)) {
      const found = db.prepare('SELECT id FROM rule_groups WHERE strategy_id = ? AND name = ?').get(strategyId, gname) as { id: number } | undefined;
      groupIds.set(gkey, found?.id ?? Number(db.prepare('INSERT INTO rule_groups (strategy_id, name, position) VALUES (?, ?, ?)').run(strategyId, gname, gpos++).lastInsertRowid));
    }
    if (!db.prepare('SELECT id FROM rules WHERE external_id = ?').get(r.rule_id)) {
      db.prepare('INSERT INTO rules (group_id, text, position, external_id) VALUES (?, ?, ?, ?)').run(groupIds.get(gkey)!, r.rule_title, rpos++, r.rule_id);
    }
  }
}

function importTrades(db: DatabaseSync, pattern: RegExp, accountId: number, tz: string) {
  const strategyByName = (name: string): number | null => {
    if (!name) return null;
    const first = name.split(/[;|]/)[0].trim();
    const row = db.prepare('SELECT id FROM strategies WHERE name = ?').get(first) as { id: number } | undefined;
    if (row) return row.id;
    return Number(db.prepare('INSERT INTO strategies (name, created_at) VALUES (?, ?)').run(first, new Date().toISOString()).lastInsertRowid);
  };
  let n = 0;
  for (const f of files(pattern)) {
    const blocks = parseToon(read(f));
    const trades = blocks.find((b) => b.name === 'trades');
    const txs = blocks.find((b) => b.name === 'transactions');
    for (const r of trades?.rows ?? []) {
      const entry = Number(r.entry_price), exit = Number(r.exit_price), qty = Number(r.quantity);
      const net = Number(r.net_profits), roi = Number(r.net_roi), commission = Math.abs(Number(r.commission) || 0);
      const move = Math.abs(exit - entry);
      // 先用報酬率回推每單位價值；報酬率太小不準時改用價差回推
      const mult = Math.abs(roi) >= 0.05 && net ? snap(Math.abs(net / (roi / 100)) / (entry * qty))
        : move > 0 && net ? snap(Math.abs(net) / (move * qty)) : null;
      const m = mult ?? contractSize(r.symbol);
      const sl = r.stop_losses ? firstNumber(r.stop_losses) : null;
      const tp = r.profit_targets ? firstNumber(r.profit_targets) : null;
      const rr = Number(r.realized_rr);
      const risk = r.realized_rr && rr && net ? Math.abs(net / rr) : sl ? Math.abs(entry - sl) * qty * m : null;
      const target = tp ? Math.abs(tp - entry) * qty * m : null;
      db.prepare(`INSERT INTO trades (account_id, source, external_id, symbol, side, open_time, close_time, quantity,
          entry_price, exit_price, gross_pnl, commission, swap, net_pnl, stop_loss, take_profit, initial_risk,
          initial_target, multiplier, rating, strategy_id)
        VALUES (?, 'tradezella', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(source, external_id) DO UPDATE SET symbol = excluded.symbol, side = excluded.side,
          open_time = excluded.open_time, close_time = excluded.close_time, quantity = excluded.quantity,
          entry_price = excluded.entry_price, exit_price = excluded.exit_price, gross_pnl = excluded.gross_pnl,
          commission = excluded.commission, net_pnl = excluded.net_pnl`)
        .run(accountId, r.public_uid, r.symbol, r.side === 'short' ? 'short' : 'long',
          localToUtc(r.entry_time, tz), r.exit_time ? localToUtc(r.exit_time, tz) : null, qty, entry, exit,
          net + commission, -commission, net, sl, tp, risk, target, mult,
          r.rating ? Number(r.rating) : null, strategyByName(r.playbooks));
      n++;
    }
    const idOf = db.prepare("SELECT id FROM trades WHERE source = 'tradezella' AND external_id = ?");
    const seen = new Set<number>();
    for (const x of txs?.rows ?? []) {
      const t = idOf.get(x.trade) as { id: number } | undefined;
      if (!t) continue;
      if (!seen.has(t.id)) { db.prepare('DELETE FROM executions WHERE trade_id = ?').run(t.id); seen.add(t.id); }
      db.prepare('INSERT INTO executions (trade_id, time, price, quantity) VALUES (?, ?, ?, ?)')
        .run(t.id, localToUtc(x.time, tz), Number(x.price), Number(x.quantity));
    }
  }
  return n;
}

function importAdherence(db: DatabaseSync) {
  const tradeId = db.prepare("SELECT id FROM trades WHERE source = 'tradezella' AND external_id = ?");
  const ruleId = db.prepare('SELECT id FROM rules WHERE external_id = ?');
  const ins = db.prepare('INSERT OR IGNORE INTO trade_rules (trade_id, rule_id) VALUES (?, ?)');
  const covered = new Set<string>();
  let links = 0, unknown = 0;
  const link = (uid: string, rid: string) => {
    const t = tradeId.get(uid.replace(/"/g, '')) as { id: number } | undefined;
    const r = ruleId.get(rid.trim()) as { id: number } | undefined;
    if (!t || !r) { unknown++; return; }
    links += Number(ins.run(t.id, r.id).changes);
  };
  // 完整格式（第 1、2 頁）：adherence[N]{trade,rule_id,followed}
  for (const f of files(/^trade-rules-p\d+\.txt$/)) {
    const blocks = parseToon(read(f));
    for (const t of blocks.find((b) => b.name === 'trades')?.rows ?? []) covered.add(t.public_uid);
    for (const a of blocks.find((b) => b.name === 'adherence')?.rows ?? []) if (a.followed === '1') link(a.trade, a.rule_id);
  }
  // 精簡格式（第 3 頁起）：uid|策略|遵守的規則 id,…
  for (const f of files(/^rules-compact-p\d+\.txt$/)) {
    for (const line of read(f).split(/\r?\n/)) {
      if (!line.trim() || line.startsWith('#')) continue;
      const [uid, , ids = ''] = line.split('|');
      covered.add(uid.trim());
      for (const rid of ids.split(',').filter((x) => x.trim())) link(uid.trim(), rid);
    }
  }
  return { links, unknown, covered: covered.size };
}

function importNotes(db: DatabaseSync) {
  const dir = join(DIR, 'notes');
  if (!existsSync(dir)) return 0;
  const folderOf = (file: string) => (file.startsWith('trade') ? 'trade' : file.startsWith('daily') ? 'daily'
    : file.startsWith('recap') ? 'recap' : file.startsWith('backtest') ? 'backtest' : 'general');
  const tradeId = db.prepare("SELECT id FROM trades WHERE source = 'tradezella' AND external_id = ?");
  const tz = getSetting(db, 'timezone', 'Asia/Taipei');
  // 匯出的交易筆記沒帶交易編號，只能用標題「XAUUSD : Sep 14, 2026」的商品＋日期去配；
  // 那天該商品剛好只有一筆交易才連結，多筆就不猜，留在 Notebook 裡。
  const liveTrades = (db.prepare(`SELECT t.id, t.symbol, t.open_time FROM trades t JOIN accounts a ON a.id = t.account_id
    WHERE a.kind = 'live'`).all() as { id: number; symbol: string; open_time: string }[])
    .map((t) => ({ ...t, date: localParts(t.open_time, tz).date }));
  const byTitle = (title: string): number | null => {
    const m = title.match(/^(\S+)\s*:\s*(.+)$/);
    const ms = m ? Date.parse(`${m[2]} UTC`) : NaN;
    if (!m || Number.isNaN(ms)) return null;
    const date = new Date(ms).toISOString().slice(0, 10);
    const hits = liveTrades.filter((t) => t.symbol === m[1] && t.date === date);
    return hits.length === 1 ? hits[0].id : null;
  };
  if (process.argv.includes('--reset-notes')) db.prepare("DELETE FROM notes WHERE external_id LIKE 'tz:%'").run();
  let n = 0;
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.jsonl')).sort()) {
    for (const line of readFileSync(join(dir, f), 'utf-8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      const o = JSON.parse(line) as Record<string, unknown>;
      const str = (...keys: string[]) => {
        for (const k of keys) if (o[k] != null && o[k] !== '') return String(o[k]);
        return '';
      };
      const ext = str('id', 'note_id', 'public_uid');
      if (!ext) continue;
      const folder = folderOf(f);
      const uid = str('trade_public_uid', 'trade_uid', 'trade_id', 'trade');
      const title = str('title');
      // 匯出的內文第一行是標題本身，去掉避免重複
      let body = str('plain_text', 'body', 'content');
      if (title && body.startsWith(title)) body = body.slice(title.length);
      body = body.replace(/^\s*\n/, '').replace(/[\s​]+$/, '');
      if (!body && folder !== 'daily') continue; // 空白筆記不搬
      const linked = uid ? (tradeId.get(uid) as { id: number } | undefined)?.id : folder === 'trade' ? byTitle(title) : null;
      const trade = linked ? { id: linked } : undefined;
      const date = str('note_date', 'date', 'day').slice(0, 10);
      const created = str('created_at') || new Date().toISOString();
      const cur = db.prepare('SELECT id FROM notes WHERE external_id = ?').get(`tz:${ext}`) as { id: number } | undefined;
      const vals = [folder, title, body, trade?.id ?? null, folder === 'daily' ? date || null : null];
      if (cur) db.prepare('UPDATE notes SET folder = ?, title = ?, body = ?, trade_id = ?, note_date = ? WHERE id = ?').run(...vals, cur.id);
      else db.prepare('INSERT INTO notes (folder, title, body, trade_id, note_date, created_at, updated_at, external_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(...vals, created, str('updated_at') || created, `tz:${ext}`);
      n++;
    }
  }
  return n;
}

/** 匯入後把統計數字印出來，跟 TradeZella 畫面上的數字對照 */
function report(db: DatabaseSync, tz: string) {
  const rows = db.prepare(`SELECT t.* FROM trades t JOIN accounts a ON a.id = t.account_id
    WHERE a.kind = 'live' AND t.close_time IS NOT NULL`).all() as unknown as Row[];
  const trades = rows.map((r) => decorate(r, tz));
  const s = summarize(trades);
  const expected = loadExpected().stats ?? {};
  const pct = (x: number) => `${(x * 100).toFixed(2)}%`;
  const line = (label: string, mine: string) => {
    const theirs = expected[label];
    if (theirs === undefined) { console.log(`  · ${label.padEnd(18)} 我們 ${mine}`); return; }
    console.log(`  ${mine === theirs ? '✔' : '✖'} ${label.padEnd(18)} 我們 ${mine.padEnd(22)} TradeZella ${theirs}`);
  };
  console.log('\n對照 TradeZella（主帳戶，全部日期）：');
  line('交易筆數', String(s.total_trades));
  line('Net P&L', s.net_pnl.toFixed(2));
  line('Trade win %', `${pct(s.win_rate)} (${s.wins}/${s.breakevens}/${s.losses})`);
  line('Profit factor', (s.profit_factor ?? 0).toFixed(2));
  line('Day win %', `${pct(s.day_win_rate)} (${s.winning_days}/${s.breakeven_days}/${s.losing_days})`);
  line('Avg win/loss', `${(s.avg_win_loss ?? 0).toFixed(2)} (${s.avg_win.toFixed(1)}/${s.avg_loss.toFixed(1)})`);
  line('Expectancy', s.expectancy.toFixed(2));
  line('Max drawdown', s.max_drawdown.toFixed(2));

  // 規則統計：逐條對照匯出的 rule-stats 檔
  for (const f of files(/^rule-stats-.*\.txt$/)) {
    const text = read(f);
    const name = text.match(/^## Rule Stats: (.+)$/m)?.[1]?.trim();
    const strat = db.prepare('SELECT id FROM strategies WHERE name = ?').get(name ?? '') as { id: number } | undefined;
    if (!strat) continue;
    const mine = trades.filter((t) => t.strategy_id === strat.id);
    const followed = new Map<number, Set<number>>();
    for (const r of db.prepare('SELECT trade_id, rule_id FROM trade_rules').all() as { trade_id: number; rule_id: number }[]) {
      if (!followed.has(r.trade_id)) followed.set(r.trade_id, new Set());
      followed.get(r.trade_id)!.add(r.rule_id);
    }
    const rules = db.prepare(`SELECT r.id, r.text, g.name AS grp FROM rules r JOIN rule_groups g ON g.id = r.group_id
      WHERE g.strategy_id = ?`).all(strat.id) as { id: number; text: string; grp: string }[];
    const stats = ruleStats(mine, followed, rules.map((r) => r.id));
    const lines = text.split(/\r?\n/).filter((l) => l && !l.startsWith('##') && !l.startsWith('stats_source'));
    const header = parseCsvLine(lines[0]);
    let ok = 0, bad = 0;
    for (const l of lines.slice(1)) {
      const c = parseCsvLine(l);
      const get = (k: string) => c[header.indexOf(k)];
      const rule = rules.find((r) => r.text === get('rule_title') && r.grp === get('group_title').trim());
      const st = stats.find((x) => x.rule_id === rule?.id);
      if (!st) { bad++; console.log(`    ✖ 找不到規則 ${get('group_title')}/${get('rule_title')}`); continue; }
      const same = Math.abs(st.follow_rate * 100 - Number(get('follow_rate'))) < 0.01 && Math.abs(st.net_pnl - Number(get('net_pl'))) < 0.01;
      if (same) ok++;
      else { bad++; console.log(`    ✖ ${get('group_title').trim()}/${get('rule_title')}: 我們 ${(st.follow_rate * 100).toFixed(2)}% $${st.net_pnl.toFixed(2)}，TradeZella ${get('follow_rate')}% $${get('net_pl')}`); }
    }
    console.log(`  ${bad ? '✖' : '✔'} 規則統計「${name}」（${mine.length} 筆交易）：${ok} 條一致、${bad} 條不一致`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const db = openDb();
  const tz = getSetting(db, 'timezone', 'Asia/Taipei');
  if (!process.argv.includes('--check')) {
    if (!existsSync(DIR)) { console.error(`找不到 ${DIR}`); process.exit(1); }
    if (db.prepare("SELECT 1 FROM trades WHERE source = 'mt5' LIMIT 1").get() && !process.argv.includes('--force')) {
      console.error('資料庫裡已經有 MT5 匯入的交易，再跑一次搬家可能產生重複。確定要跑請加 --force。');
      process.exit(1);
    }
    tx(db, () => {
      const acc = loadExpected().accounts ?? {};
      const live = upsertAccount(db, acc.live?.name ?? 'MT5', 'live', acc.live?.external_id ?? 'live');
      const bt = upsertAccount(db, acc.backtest?.name ?? 'Backtesting', 'backtest', acc.backtest?.external_id ?? 'backtest');
      importStrategies(db);
      const n1 = importTrades(db, /^trades-p\d+\.txt$/, live, tz);
      const n2 = importTrades(db, /^backtest-trades-p\d+\.txt$/, bt, tz);
      const adh = importAdherence(db);
      const notes = importNotes(db);
      console.log(`交易：主帳戶 ${n1} 筆、回測 ${n2} 筆`);
      console.log(`規則勾選：${adh.links} 筆新增，涵蓋 ${adh.covered} 筆交易，對不上的 ${adh.unknown} 筆`);
      console.log(`筆記：${notes} 篇`);
    });
  }
  report(db, tz);
}
