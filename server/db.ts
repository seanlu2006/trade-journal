// 資料庫：開檔、建表。用 Node 內建的 node:sqlite，不需要另外安裝任何東西。
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = process.env.TJ_DATA_DIR ?? join(ROOT, 'data');
export const DB_PATH = join(DATA_DIR, 'journal.db');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);

CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  broker TEXT,
  kind TEXT NOT NULL DEFAULT 'live',        -- live | backtest
  external_id TEXT UNIQUE
);

-- 策略 → 規則群組 → 規則
CREATE TABLE IF NOT EXISTS strategies (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT DEFAULT '',
  archived INTEGER NOT NULL DEFAULT 0,
  external_id TEXT UNIQUE,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS rule_groups (
  id INTEGER PRIMARY KEY,
  strategy_id INTEGER NOT NULL REFERENCES strategies(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS rules (
  id INTEGER PRIMARY KEY,
  group_id INTEGER NOT NULL REFERENCES rule_groups(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  external_id TEXT
);

-- 一筆交易 = 一次完整的進出場。時間一律存 UTC 的 ISO 字串。
CREATE TABLE IF NOT EXISTS trades (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  source TEXT NOT NULL DEFAULT 'manual',    -- tradezella | mt5 | manual
  external_id TEXT,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('long','short')),
  open_time TEXT NOT NULL,
  close_time TEXT,
  quantity REAL NOT NULL,
  entry_price REAL NOT NULL,
  exit_price REAL,
  gross_pnl REAL NOT NULL DEFAULT 0,
  commission REAL NOT NULL DEFAULT 0,
  swap REAL NOT NULL DEFAULT 0,
  net_pnl REAL NOT NULL DEFAULT 0,
  stop_loss REAL,
  take_profit REAL,
  initial_risk REAL,                        -- 這筆單打算賠多少（金額，正數）
  initial_target REAL,                      -- 這筆單打算賺多少（金額，正數）
  multiplier REAL,                          -- 價格每動 1、每 1 單位數量值多少錢（XAUUSD 標準手 = 100）
  mae_price REAL,
  mfe_price REAL,
  rating REAL,
  reviewed INTEGER NOT NULL DEFAULT 0,
  strategy_id INTEGER REFERENCES strategies(id) ON DELETE SET NULL,
  bt_session_id INTEGER,                    -- 這筆是哪一場手動回放做出來的（一般交易是空的）
  UNIQUE (source, external_id)
);
CREATE INDEX IF NOT EXISTS trades_close ON trades(close_time);

-- 成交明細：quantity 有正負號（買進為正、賣出為負）
CREATE TABLE IF NOT EXISTS executions (
  id INTEGER PRIMARY KEY,
  trade_id INTEGER NOT NULL REFERENCES trades(id) ON DELETE CASCADE,
  time TEXT NOT NULL,
  price REAL NOT NULL,
  quantity REAL NOT NULL,
  gross_pnl REAL NOT NULL DEFAULT 0,
  external_id TEXT
);

-- 這筆交易遵守了哪些規則（有列＝有遵守）
CREATE TABLE IF NOT EXISTS trade_rules (
  trade_id INTEGER NOT NULL REFERENCES trades(id) ON DELETE CASCADE,
  rule_id INTEGER NOT NULL REFERENCES rules(id) ON DELETE CASCADE,
  PRIMARY KEY (trade_id, rule_id)
);

CREATE TABLE IF NOT EXISTS tags (
  id INTEGER PRIMARY KEY,
  category TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  UNIQUE (category, name)
);
CREATE TABLE IF NOT EXISTS trade_tags (
  trade_id INTEGER NOT NULL REFERENCES trades(id) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (trade_id, tag_id)
);

-- 筆記。folder: trade（單筆交易）| daily（每日日誌）| general | recap | backtest
CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY,
  folder TEXT NOT NULL DEFAULT 'general',
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  trade_id INTEGER REFERENCES trades(id) ON DELETE CASCADE,
  note_date TEXT,                           -- daily 用：YYYY-MM-DD
  favorite INTEGER NOT NULL DEFAULT 0,
  deleted_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  external_id TEXT
);
CREATE INDEX IF NOT EXISTS notes_trade ON notes(trade_id);

-- 圖表上畫的線與標註：一筆交易存一份（JSON 陣列）
CREATE TABLE IF NOT EXISTS trade_drawings (
  trade_id INTEGER PRIMARY KEY REFERENCES trades(id) ON DELETE CASCADE,
  data TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);

-- 手動回放的場次。cursor = 目前回放到的時間（UTC 秒）；state = 還沒平倉的部位與掛單（JSON）
CREATE TABLE IF NOT EXISTS bt_sessions (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  symbol TEXT NOT NULL,
  strategy_id INTEGER REFERENCES strategies(id) ON DELETE SET NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  start_balance REAL NOT NULL,
  cursor INTEGER,
  state TEXT NOT NULL DEFAULT '{}',
  drawings TEXT NOT NULL DEFAULT '[]',
  seconds_spent INTEGER NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',            -- 回放時寫的場次筆記
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS attachments (
  id INTEGER PRIMARY KEY,
  trade_id INTEGER NOT NULL REFERENCES trades(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  path TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`;

export function openDb(path: string = DB_PATH): DatabaseSync {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  // 舊資料庫升級：CREATE TABLE IF NOT EXISTS 不會幫已存在的表加新欄位，要自己補
  const cols = (db.prepare("PRAGMA table_info(trades)").all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes('bt_session_id')) db.exec('ALTER TABLE trades ADD COLUMN bt_session_id INTEGER');
  db.exec('CREATE INDEX IF NOT EXISTS trades_bt_session ON trades(bt_session_id)');
  const btCols = (db.prepare("PRAGMA table_info(bt_sessions)").all() as { name: string }[]).map((c) => c.name);
  if (!btCols.includes('notes')) db.exec("ALTER TABLE bt_sessions ADD COLUMN notes TEXT NOT NULL DEFAULT ''");
  db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('timezone', 'Asia/Taipei')").run();
  return db;
}

export function getSetting(db: DatabaseSync, key: string, fallback = ''): string {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value ?? fallback;
}

/** 把多個寫入包成一次交易：全部成功才寫入，中途出錯就全部還原。 */
export function tx<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
