import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decorate, summarize, daily, localParts, durationBucket, type Row } from './stats.ts';

const TZ = 'Asia/Taipei';
let nextId = 1;
function row(net: number, close: string, extra: Partial<Row> = {}): Row {
  return {
    id: nextId++, symbol: 'XAUUSD', side: 'long',
    open_time: new Date(Date.parse(close) - 3600_000).toISOString(), close_time: close,
    quantity: 0.05, entry_price: 4000, exit_price: 4010,
    gross_pnl: net, commission: 0, swap: 0, net_pnl: net,
    initial_risk: 50, initial_target: 50, multiplier: null, strategy_id: null, ...extra,
  };
}

test('時區換算：UTC 16:30 在台北是隔天 00:30', () => {
  const p = localParts('2026-11-10T16:30:00Z', TZ);
  assert.equal(p.date, '2026-11-11');
  assert.equal(p.clock, '00:30:00');
  assert.equal(p.weekday, 3); // 週三
});

test('平手不算進勝率分母', () => {
  const ts = [row(50, '2026-11-02T10:00:00Z'), row(-50, '2026-11-03T10:00:00Z'), row(0, '2026-11-04T10:00:00Z')].map((r) => decorate(r, TZ));
  const s = summarize(ts);
  assert.equal(s.wins, 1);
  assert.equal(s.losses, 1);
  assert.equal(s.breakevens, 1);
  assert.equal(s.win_rate, 0.5);
  assert.equal(s.day_win_rate, 0.5);
  assert.equal(s.breakeven_days, 1);
});

test('獲利因子、平均盈虧比、期望值', () => {
  const ts = [row(100, '2026-11-02T10:00:00Z'), row(60, '2026-11-02T12:00:00Z'), row(-40, '2026-11-03T10:00:00Z'), row(-40, '2026-11-04T10:00:00Z')].map((r) => decorate(r, TZ));
  const s = summarize(ts);
  assert.equal(s.net_pnl, 80);
  assert.equal(s.profit_factor, 2);          // 160 / 80
  assert.equal(s.avg_win_loss, 2);           // 80 / 40
  assert.equal(s.expectancy, 20);            // 0.5*80 - 0.5*40
  assert.equal(s.trading_days, 3);
  assert.equal(s.winning_days, 1);
  assert.equal(s.losing_days, 2);
  assert.equal(s.max_consecutive_losses, 2);
});

test('回撤：從累計高點往下掉多少', () => {
  const ts = [row(100, '2026-11-02T10:00:00Z'), row(-30, '2026-11-03T10:00:00Z'), row(-50, '2026-11-04T10:00:00Z'), row(200, '2026-11-05T10:00:00Z')].map((r) => decorate(r, TZ));
  const d = daily(ts);
  assert.deepEqual(d.map((x) => x.cumulative), [100, 70, 20, 220]);
  assert.deepEqual(d.map((x) => x.drawdown), [0, -30, -80, 0]);
  assert.equal(summarize(ts).max_drawdown, -80);
});

test('R 倍數與持倉時間', () => {
  const t = decorate(row(-50, '2026-11-02T10:00:00Z'), TZ);
  assert.equal(t.realized_r, -1);
  assert.equal(t.planned_r, 1);
  assert.equal(t.hold_sec, 3600);
  assert.equal(durationBucket(t.hold_sec), '1–2h');
  assert.equal(t.status, 'loss');
});

test('沒有交易時不會壞掉', () => {
  const s = summarize([]);
  assert.equal(s.total_trades, 0);
  assert.equal(s.win_rate, 0);
  assert.equal(s.profit_factor, null);
});
