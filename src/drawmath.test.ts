import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanDrawing, dashArray, fibPrices, fixPosition, formatSpan, isDrawing, logicalToTime, positionMoney, positionOutcome, positionStats, snapPrice, styleOf, timeToLogical, type Drawing } from './drawmath.ts';

// 5 分鐘 K 線，中間有一段週末空檔（第 2、3 根之間）
const STEP = 300;
const T = [1000, 1300, 1600, 90_000, 90_300];

test('時間 → K 線序號：剛好在 K 線上、K 線之間、資料範圍外', () => {
  assert.equal(timeToLogical(T, STEP, 1300), 1);
  assert.equal(timeToLogical(T, STEP, 1450), 1.5);
  assert.equal(timeToLogical(T, STEP, 700), -1);          // 比第一根早一根
  assert.equal(timeToLogical(T, STEP, 90_900), 6);        // 比最後一根晚兩根
});

test('週末空檔：空檔中的時間不會跑到下一根之後', () => {
  assert.equal(timeToLogical(T, STEP, 1750), 2.5);
  assert.equal(timeToLogical(T, STEP, 50_000), 3);        // 空檔裡的時間貼在下一根的位置
});

test('K 線序號 → 時間：對齊到最近一根，超出範圍用週期往外推', () => {
  assert.equal(logicalToTime(T, STEP, 1.4), 1300);
  assert.equal(logicalToTime(T, STEP, 1.6), 1600);
  assert.equal(logicalToTime(T, STEP, -2), 400);
  assert.equal(logicalToTime(T, STEP, 6), 90_900);
});

test('時間與序號來回換算一致', () => {
  for (const t of [...T, 400, 91_200]) assert.equal(logicalToTime(T, STEP, timeToLogical(T, STEP, t)), t);
});

test('換週期：5 分鐘 K 線上的錨點，在 1 分鐘圖上落在同一個時間', () => {
  const m1 = Array.from({ length: 20 }, (_, i) => 1000 + i * 60);
  assert.equal(timeToLogical(m1, 60, 1300), 5);
  // 在 15 分鐘圖上則落在所屬那根的三分之一處
  assert.equal(timeToLogical([900, 1800], 900, 1200), 1 / 3);
});

test('磁吸：夠近才吸，吸最近的那個價', () => {
  const c = { open: 100, high: 105, low: 98, close: 103 };
  assert.equal(snapPrice(c, 104.6, 0.5), 105);
  assert.equal(snapPrice(c, 101.5, 0.5), 101.5);  // 都不夠近，不吸
  assert.equal(snapPrice(c, 102.8, 3), 103);      // 開 100 與收 103 都在範圍內，取較近的
  assert.equal(snapPrice(undefined, 50, 1), 50);
});

test('部位工具的盈虧比', () => {
  const s = positionStats(4000, 3990, 4020);
  assert.equal(s.risk, 10);
  assert.equal(s.reward, 20);
  assert.equal(s.rr, 2);
  assert.equal(positionStats(4000, 4000, 4020).rr, 0); // 沒有風險距離時不除以零
});

test('斐波那契：起點是 1、終點是 0', () => {
  const f = fibPrices({ t: 0, p: 100 }, { t: 1, p: 200 });
  assert.equal(f[0].price, 200);
  assert.equal(f[f.length - 1].price, 100);
  assert.equal(f.find((x) => x.level === 0.5)?.price, 150);
});

test('時間長度的顯示', () => {
  assert.equal(formatSpan(1500), '25m');
  assert.equal(formatSpan(5820), '1h 37m');
  assert.equal(formatSpan(-7200), '2h');
  assert.equal(formatSpan(90_000), '1d 1h');
});

test('存檔資料檢查：壞掉的資料會被擋下', () => {
  assert.equal(isDrawing({ id: 'a', kind: 'hline', pts: [{ t: 1, p: 2 }], color: '#fff' }), true);
  assert.equal(isDrawing({ id: 'a', kind: 'nope', pts: [{ t: 1, p: 2 }], color: '#fff' }), false);
  assert.equal(isDrawing({ id: 'a', kind: 'trend', pts: [{ t: 1, p: 'x' }], color: '#fff' }), false);
  assert.equal(isDrawing({ id: 'a', kind: 'trend', pts: [], color: '#fff' }), false);
  assert.equal(isDrawing(null), false);
});

test('樣式預設值：舊資料沒有樣式欄位也能用', () => {
  const s = styleOf({ id: 'a', kind: 'trend', pts: [{ t: 1, p: 1 }, { t: 2, p: 2 }], color: '#ffffff' });
  assert.equal(s.width, 2);
  assert.equal(s.dash, 'solid');
  assert.equal(s.locked, false);
  assert.equal(styleOf({ id: 'b', kind: 'long', pts: [{ t: 1, p: 1 }], color: '#ffffff' }).labels, false);
  assert.equal(dashArray('solid', 2), undefined);
  assert.equal(dashArray('dashed', 2), '8 6');
});

test('畫圖資料檢查：新樣式欄位要在範圍內', () => {
  const base = { id: 'a', kind: 'hline', pts: [{ t: 1, p: 1 }], color: '#ffffff' };
  assert.ok(isDrawing({ ...base, width: 3, dash: 'dotted', opacity: 0.5, fill: 0.2, locked: true, labels: false }));
  assert.ok(isDrawing({ ...base, kind: 'long', stop: 0.5, account: 10000, risk: 1, riskMode: 'pct', tpColor: '#089981', slColor: '#f23645' }));
  assert.ok(!isDrawing({ ...base, width: 9 }));
  assert.ok(!isDrawing({ ...base, dash: 'wavy' }));
  assert.ok(!isDrawing({ ...base, opacity: 2 }));
  assert.ok(!isDrawing({ ...base, locked: 'yes' }));
  assert.ok(!isDrawing({ ...base, riskMode: 'lots' }));
  assert.ok(!isDrawing({ ...base, tpColor: 'red' }));
});

test('部位工具金額：風險 1% × 1 萬 = 100，停損 10 點、黃金 1 手 100 盎司 → 0.1 手', () => {
  const m = positionMoney(4000, 3990, 4020, { account: 10000, risk: 1, riskMode: 'pct' }, 100);
  assert.equal(m.qty, 0.1);
  assert.equal(Math.round(m.riskAmount), 100);
  assert.equal(Math.round(m.rewardAmount), 200);
  assert.equal(positionMoney(4000, 3990, 4020, { account: 10000, risk: 55, riskMode: 'money' }, 100).qty, 0.05);
  assert.equal(positionMoney(4000, 4000, 4020, { account: 10000, risk: 1, riskMode: 'pct' }, 100).qty, 0);
});

test('部位工具結果：先碰進場價才算進場，之後先碰哪個就是哪個', () => {
  const c = (time: number, high: number, low: number, close = (high + low) / 2) => ({ time, high, low, close });
  // 多單：進場 100、停損 95、目標 110
  assert.deepEqual(positionOutcome('long', 100, 95, 110, 0, 999, [c(0, 105, 101)]), { status: 'pending' });
  assert.deepEqual(positionOutcome('long', 100, 95, 110, 0, 999, [c(0, 101, 99, 100.5), c(60, 104, 100, 103)]),
    { status: 'open', enterTime: 0, last: 103 });
  assert.deepEqual(positionOutcome('long', 100, 95, 110, 0, 999, [c(0, 101, 99), c(60, 111, 100)]),
    { status: 'target', enterTime: 0, exitTime: 60, exit: 110 });
  // 同一根同時碰到目標和停損 → 算停損
  assert.equal(positionOutcome('long', 100, 95, 110, 0, 999, [c(0, 101, 99), c(60, 111, 94)]).status, 'stop');
  // 空單：進場 100、停損 105、目標 90
  assert.equal(positionOutcome('short', 100, 105, 90, 0, 999, [c(0, 101, 99), c(60, 100, 89)]).status, 'target');
  // 右邊界之後的 K 線不算
  assert.equal(positionOutcome('long', 100, 95, 110, 0, 30, [c(0, 101, 99), c(60, 111, 100)]).status, 'open');
  // 起點之前的 K 線不算
  assert.deepEqual(positionOutcome('long', 100, 95, 110, 60, 999, [c(0, 101, 99)]), { status: 'pending' });
});

test('畫圖資料檢查：擋掉原型上的名字、非 HEX 顏色、太長的 id', () => {
  const base = { id: 'a', kind: 'hline', pts: [{ t: 1, p: 1 }], color: '#ffffff' };
  assert.ok(!isDrawing({ ...base, kind: 'constructor' }));
  assert.ok(!isDrawing({ ...base, kind: 'toString' }));
  assert.ok(!isDrawing({ ...base, color: 'url(http://x)' }));
  assert.ok(!isDrawing({ ...base, id: 'x'.repeat(65) }));
  // 不認識的欄位會被清掉
  const c = cleanDrawing({ ...base, junk: 'x'.repeat(10), pts: [{ t: 1, p: 1, extra: 2 }] } as unknown as Drawing);
  assert.deepEqual(c, base);
});

test('部位工具價位不能跨過進場價', () => {
  // 多單：目標拖到進場下方 → 夾回進場上方一跳
  assert.equal(fixPosition('long', 100, 95, 90, 'target').target, 100.01);
  assert.equal(fixPosition('long', 100, 105, 110, 'stop').stop, 99.99);
  // 空單反過來
  assert.equal(fixPosition('short', 100, 95, 90, 'stop').stop, 100.01);
  assert.equal(fixPosition('short', 100, 105, 110, 'target').target, 99.99);
  // 進場價夾在停損和目標之間
  assert.equal(fixPosition('long', 120, 95, 110, 'entry').entry, 109.99);
  assert.equal(fixPosition('long', 100, 95, 110, 'entry').entry, 100);
});
