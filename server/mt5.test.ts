import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from './db.ts';
import { parseMt5Csv, importMt5Csv, parseCsvLine } from './mt5.ts';

// 模擬的 MT5 匯出檔：伺服器時區 UTC+2
const CSV = `# server_offset_sec=7200
ticket,position_id,time,symbol,type,entry,volume,price,sl,tp,commission,swap,profit,contract_size,comment
1,0,2026.11.01 00:00:00,,balance,,0,0,0,0,0,0,25000,0,deposit
101,9001,2026.11.10 16:22:07,XAUUSD,buy,in,0.05,4050.00,4040.00,4060.00,0,0,0,100,
102,9001,2026.11.10 17:05:30,XAUUSD,sell,out,0.05,4040.00,0,0,0,0,-50,100,sl
201,9002,2026.11.12 10:00:00,XAUUSD,sell,in,0.04,4100.00,4110.00,4080.00,-0.20,0,0,100,
202,9002,2026.11.12 10:30:00,XAUUSD,buy,out,0.02,4090.00,0,0,-0.10,0,20,100,
203,9002,2026.11.12 11:00:00,XAUUSD,buy,out,0.02,4080.00,0,0,-0.10,-0.05,40,100,tp
301,9003,2026.11.13 09:00:00,XAUUSD,buy,in,0.05,4000.00,3990.00,4010.00,0,0,0,100,
`;

test('CSV 一行的拆解：引號內的逗號不切', () => {
  assert.deepEqual(parseCsvLine('a,"b,c",d'), ['a', 'b,c', 'd']);
  assert.deepEqual(parseCsvLine('"x ""y"" z",,1'), ['x "y" z', '', '1']);
});

test('成交組回交易：一進一出', () => {
  const { trades, open_positions, skipped_rows } = parseMt5Csv(CSV);
  assert.equal(trades.length, 2);
  assert.equal(open_positions, 1);   // 9003 還沒平倉
  assert.equal(skipped_rows, 1);     // 入金那一列
  const t = trades[0];
  assert.equal(t.external_id, '9001');
  assert.equal(t.side, 'long');
  assert.equal(t.open_time, '2026-11-10T14:22:07.000Z'); // 伺服器 16:22 − 2 小時
  assert.equal(t.net_pnl, -50);
  assert.equal(t.initial_risk, 50);    // |4050 − 4040| × 0.05 × 100
  assert.equal(t.initial_target, 50);
  assert.equal(t.executions.length, 2);
});

test('分批出場：加權平均出場價、手續費與隔夜費都算進淨損益', () => {
  const t = parseMt5Csv(CSV).trades[1];
  assert.equal(t.side, 'short');
  assert.equal(t.quantity, 0.04);
  assert.equal(t.exit_price, 4085);
  assert.equal(t.gross_pnl, 60);
  assert.equal(t.commission, -0.4);
  assert.equal(t.swap, -0.05);
  assert.equal(t.net_pnl, 59.55);
  assert.equal(t.executions.length, 3);
});

test('匯入資料庫：重複匯入不會多出交易；對得上 TradeZella 的那筆會被更新而不是新增', () => {
  const db = openDb(':memory:');
  db.prepare("INSERT INTO accounts (id, name, broker) VALUES (1, 'MT5 test', 'mt5')").run();
  db.prepare("INSERT INTO strategies (id, name) VALUES (1, 'SNR')").run();
  // 一筆從 TradeZella 搬來、只有分鐘精度的交易，帶著策略
  db.prepare(`INSERT INTO trades (id, account_id, source, external_id, symbol, side, open_time, close_time, quantity,
    entry_price, exit_price, net_pnl, gross_pnl, strategy_id) VALUES
    (1, 1, 'tradezella', 'tz000001', 'XAUUSD', 'long', '2026-11-10T14:22:00.000Z', '2026-11-10T15:05:00.000Z', 0.05, 4050.00, 4040.00, -50, -50, 1)`).run();

  const first = importMt5Csv(db, CSV, 1);
  assert.deepEqual({ inserted: first.inserted, matched: first.matched, duplicates: first.duplicates }, { inserted: 1, matched: 1, duplicates: 0 });
  const row = db.prepare('SELECT * FROM trades WHERE id = 1').get() as Record<string, unknown>;
  assert.equal(row.source, 'mt5');
  assert.equal(row.open_time, '2026-11-10T14:22:07.000Z'); // 換成秒級精度
  assert.equal(row.strategy_id, 1);                         // 策略還在
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM trades').get() as { n: number }).n, 2);

  const second = importMt5Csv(db, CSV, 1);
  assert.deepEqual({ inserted: second.inserted, matched: second.matched, duplicates: second.duplicates }, { inserted: 0, matched: 0, duplicates: 2 });
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM trades').get() as { n: number }).n, 2);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM executions').get() as { n: number }).n, 5);
});

test('格式不對會給看得懂的錯誤', () => {
  assert.throws(() => parseMt5Csv('a,b,c\n1,2,3'), /缺少欄位/);
  assert.throws(() => parseMt5Csv(''), /空的/);
});

test('夏天的成交依夏令換算（伺服器 +3）', () => {
  const csv = CSV.replace(/2026\.11\.10/g, '2026.07.15');
  const t = parseMt5Csv(csv).trades[0];
  assert.equal(t.open_time, '2026-07-15T13:22:07.000Z'); // 伺服器 16:22 − 3 小時
});
