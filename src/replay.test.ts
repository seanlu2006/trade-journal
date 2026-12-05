import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregate, cancelOrder, checkOrderPrice, checkStops, closePosition, emptySim, indexAtOrBefore,
  modifyPosition, openMarket, placeOrder, pnl, processBar, rewindPlan, sizeForRisk, unrealized, type Bar,
} from './replay.ts';

const M = 100; // XAUUSD：1 手 = 100 盎司
const bar = (time: number, open: number, high: number, low: number, close: number): Bar => ({ time, open, high, low, close });

test('損益計算：黃金 0.05 手漲 10 美元 = 50', () => {
  assert.equal(pnl('long', 4000, 4010, 0.05, M), 50);
  assert.equal(pnl('short', 4000, 4010, 0.05, M), -50);
});

test('市價多單：碰到停利出場', () => {
  let sim = openMarket(emptySim(), 'long', 0.05, 4000, 60, 3990, 4010);
  let r = processBar(sim, bar(120, 4000, 4005, 3995, 4004), M);
  assert.equal(r.closed.length, 0);
  assert.equal(r.sim.positions[0].best, 4005);
  assert.equal(r.sim.positions[0].worst, 3995);
  r = processBar(r.sim, bar(180, 4004, 4012, 4003, 4011), M);
  assert.equal(r.closed.length, 1);
  assert.deepEqual([r.closed[0].reason, r.closed[0].exit, r.closed[0].pnl], ['tp', 4010, 50]);
  assert.equal(r.sim.positions.length, 0);
});

test('同一分鐘停損停利都碰到 → 算停損', () => {
  const sim = openMarket(emptySim(), 'long', 0.05, 4000, 60, 3990, 4010);
  const r = processBar(sim, bar(120, 4000, 4015, 3985, 4000), M);
  assert.deepEqual([r.closed[0].reason, r.closed[0].exit, r.closed[0].pnl], ['sl', 3990, -50]);
});

test('跳空越過停損 → 用開盤價出場（比停損更差）', () => {
  const sim = openMarket(emptySim(), 'long', 0.05, 4000, 60, 3990, 4010);
  const r = processBar(sim, bar(120, 3980, 3985, 3975, 3982), M);
  assert.deepEqual([r.closed[0].reason, r.closed[0].exit, r.closed[0].pnl], ['sl', 3980, -100]);
});

test('空單：方向相反', () => {
  const sim = openMarket(emptySim(), 'short', 0.05, 4000, 60, 4010, 3980);
  let r = processBar(sim, bar(120, 4000, 4005, 3990, 3992), M);
  assert.equal(r.closed.length, 0);
  r = processBar(r.sim, bar(180, 3992, 3993, 3978, 3979), M);
  assert.deepEqual([r.closed[0].reason, r.closed[0].exit, r.closed[0].pnl], ['tp', 3980, 100]);
});

test('買進限價單：價格跌到才成交，成交價是掛單價', () => {
  const sim = placeOrder(emptySim(), { side: 'long', type: 'limit', price: 3995, qty: 0.05, sl: 3985, tp: 4015, createdTime: 60 });
  let r = processBar(sim, bar(120, 4000, 4003, 3997, 4001), M);
  assert.equal(r.filled.length, 0);
  assert.equal(r.sim.orders.length, 1);
  r = processBar(r.sim, bar(180, 4001, 4002, 3994, 3996), M);
  assert.equal(r.filled.length, 1);
  assert.equal(r.sim.orders.length, 0);
  assert.equal(r.sim.positions[0].entry, 3995);
  assert.equal(r.sim.positions[0].sl0, 3985);
});

test('買進突破單：價格漲過才成交；開盤直接跳過 → 用開盤價', () => {
  const o = { side: 'long' as const, type: 'stop' as const, price: 4010, qty: 0.05, sl: null, tp: null, createdTime: 60 };
  let r = processBar(placeOrder(emptySim(), o), bar(120, 4005, 4012, 4004, 4011), M);
  assert.equal(r.sim.positions[0].entry, 4010);
  r = processBar(placeOrder(emptySim(), o), bar(120, 4015, 4018, 4013, 4016), M);
  assert.equal(r.sim.positions[0].entry, 4015);
});

test('掛單成交的同一分鐘：碰到停損算停損，碰到停利不算', () => {
  const o = { side: 'long' as const, type: 'limit' as const, price: 3995, qty: 0.05, sl: 3990, tp: 4000, createdTime: 60 };
  // 這一分鐘低點 3988：成交後又打到停損
  let r = processBar(placeOrder(emptySim(), o), bar(120, 4002, 4003, 3988, 3992), M);
  assert.deepEqual([r.closed.length, r.closed[0].reason, r.closed[0].pnl, r.sim.positions.length], [1, 'sl', -25, 0]);
  // 這一分鐘高點 4003 高於停利 4000，但不知道是成交前還是成交後 → 不算，部位留著
  r = processBar(placeOrder(emptySim(), o), bar(120, 4002, 4003, 3994, 3999), M);
  assert.deepEqual([r.closed.length, r.sim.positions.length], [0, 1]);
});

test('手動平倉、移動停損、取消掛單、未實現損益', () => {
  let sim = openMarket(emptySim(), 'long', 0.1, 4000, 60, 3990, null);
  assert.equal(unrealized(sim, 4006, M), 60);
  sim = modifyPosition(sim, 1, { sl: 4000 });          // 移到保本
  assert.equal(sim.positions[0].sl, 4000);
  assert.equal(sim.positions[0].sl0, 3990);            // 原始停損不變，原始風險照舊
  const c = closePosition(sim, 1, 4008, 300, M);
  assert.deepEqual([c.closed?.pnl, c.closed?.reason, c.sim.positions.length], [80, 'manual', 0]);
  sim = placeOrder(emptySim(), { side: 'short', type: 'limit', price: 4020, qty: 0.05, sl: null, tp: null, createdTime: 60 });
  assert.equal(cancelOrder(sim, 1).orders.length, 0);
});

test('依風險算手數：賠 50 元、停損 10 美元 → 0.05 手；無條件捨去', () => {
  assert.equal(sizeForRisk(50, 4000, 3990, M), 0.05);
  assert.equal(Math.round(sizeForRisk(50, 4000, 3993, M) * 100), 7); // 50 / 700 = 0.0714 → 0.07
  assert.equal(sizeForRisk(50, 4000, 4000, M), 0);
});

test('停損停利放錯邊會被擋下', () => {
  assert.equal(checkStops('long', 4000, 3990, 4010), null);
  assert.match(checkStops('long', 4000, 4005, null) ?? '', /停損要低於/);
  assert.match(checkStops('short', 4000, null, 4005) ?? '', /停利要低於/);
  assert.equal(checkOrderPrice('long', 'limit', 3990, 4000), null);
  assert.match(checkOrderPrice('long', 'limit', 4010, 4000) ?? '', /低於現價/);
  assert.equal(checkOrderPrice('long', 'stop', 4010, 4000), null);
  assert.match(checkOrderPrice('short', 'stop', 4010, 4000) ?? '', /低於現價/);
});

test('往回跳到 t：持倉全刪、t 之後掛的單刪、t 之後平倉的交易刪', () => {
  let sim = openMarket(emptySim(), 'long', 0.05, 4000, 500, null, null);           // t=500 進場，還開著
  sim = placeOrder(sim, { side: 'long', type: 'limit', price: 3990, qty: 0.05, sl: null, tp: null, createdTime: 200 });
  sim = placeOrder(sim, { side: 'short', type: 'limit', price: 4020, qty: 0.05, sl: null, tp: null, createdTime: 600 });
  const closed = [{ id: 1, closeSec: 300 }, { id: 2, closeSec: 450 }, { id: 3, closeSec: 700 }];
  const r = rewindPlan(sim, closed, 400);
  assert.equal(r.positions, 1);
  assert.equal(r.orders, 1);                                 // t=600 掛的刪掉，t=200 掛的留著
  assert.deepEqual(r.sim.orders.map((o) => o.createdTime), [200]);
  assert.equal(r.sim.positions.length, 0);
  assert.equal(r.trades, 2);                                 // 450、700 平倉的刪；300 的留著
  assert.equal(r.sim.nextId, sim.nextId);                    // 編號不重複使用
  // 什麼都沒有要刪的情況
  const none = rewindPlan(emptySim(), [{ id: 1, closeSec: 300 }], 300);
  assert.equal(none.positions + none.orders + none.trades, 0);
});

test('找 K 線位置與合成週期', () => {
  const m1 = [bar(0, 1, 2, 0.5, 1.5), bar(60, 1.5, 3, 1, 2), bar(120, 2, 2.5, 1.8, 2.2), bar(300, 2.2, 4, 2, 3)];
  assert.equal(indexAtOrBefore(m1, 119), 1);
  assert.equal(indexAtOrBefore(m1, 120), 2);
  assert.equal(indexAtOrBefore(m1, -1), -1);
  assert.equal(indexAtOrBefore(m1, 9999), 3);
  // 只用前 3 根合成 5 分鐘：一根，還沒走完
  assert.deepEqual(aggregate(m1, 3, 5), [bar(0, 1, 3, 0.5, 2.2)]);
  assert.deepEqual(aggregate(m1, 4, 5), [bar(0, 1, 3, 0.5, 2.2), bar(300, 2.2, 4, 2, 3)]);
});
