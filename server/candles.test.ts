import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// 測試用獨立的暫存資料夾，不碰真正的 data/
process.env.TJ_DATA_DIR = mkdtempSync(join(tmpdir(), 'tj-candles-'));
let mod: typeof import('./candles.ts');
before(async () => { mod = await import('./candles.ts'); });

const bar = (iso: string, o: number, h: number, l: number, c: number) => ({ time: Date.parse(iso) / 1000, open: o, high: h, low: l, close: c });

test('商品名稱對應到資料來源代號', () => {
  assert.equal(mod.instrumentFor('XAUUSD'), 'xauusd');
  assert.equal(mod.instrumentFor('XAUUSD.r'), 'xauusd');
  assert.equal(mod.instrumentFor('NAS100'), 'usatechidxusd');
  assert.equal(mod.instrumentFor('NASDAQ'), 'usatechidxusd');
  assert.equal(mod.instrumentFor('EURUSD'), 'eurusd');
  assert.equal(mod.instrumentFor('MNQ'), null);
});

test('1 分鐘合成 5 分鐘：開盤取第一根、收盤取最後一根、高低取極值', () => {
  const m1 = [
    bar('2026-11-11T12:00:00Z', 10, 12, 9, 11),
    bar('2026-11-11T12:01:00Z', 11, 15, 10, 14),
    bar('2026-11-11T12:04:00Z', 14, 14, 7, 8),
    bar('2026-11-11T12:05:00Z', 8, 9, 8, 9),
  ];
  const m5 = mod.aggregate(m1, 5);
  assert.equal(m5.length, 2);
  assert.deepEqual(m5[0], bar('2026-11-11T12:00:00Z', 10, 15, 7, 8));
  assert.deepEqual(m5[1], bar('2026-11-11T12:05:00Z', 8, 9, 8, 9));
  assert.equal(mod.aggregate(m1, 1), m1);
});

test('抓取範圍：進場前留足夠的 K 線，出場後不超過現在', () => {
  const open = Date.parse('2026-11-10T14:22:00Z');
  const close = Date.parse('2026-11-10T15:05:00Z');
  const now = Date.parse('2026-11-10T15:30:00Z');
  const w = mod.windowFor(open, close, 5, now);
  assert.equal(w.from, open - 200 * 5 * 60_000);
  assert.equal(w.to, now);
});

test('快取：缺的日子才下載，抓過的完整日子不再下載', async () => {
  const calls: [string, string][] = [];
  const fake = async (_i: string, from: Date, to: Date) => {
    calls.push([from.toISOString(), to.toISOString()]);
    return [{ timestamp: Date.parse('2026-11-10T12:00:00Z'), open: 1, high: 2, low: 0.5, close: 1.5 }];
  };
  const now = Date.parse('2026-11-16T00:00:00Z');
  const from = Date.parse('2026-11-10T06:00:00Z');
  const to = Date.parse('2026-11-11T06:00:00Z');
  const first = await mod.ensure('test', from, to, fake, now);
  assert.equal(first.downloaded, 1);
  assert.deepEqual(calls[0], ['2026-11-10T00:00:00.000Z', '2026-11-12T00:00:00.000Z']);
  const second = await mod.ensure('test', from, to, fake, now);
  assert.equal(second.downloaded, 0);
  assert.equal(calls.length, 1);
  assert.deepEqual(mod.read('test', from, to), [{ time: Date.parse('2026-11-10T12:00:00Z') / 1000, open: 1, high: 2, low: 0.5, close: 1.5 }]);
});

test('今天的資料不算抓完整，下次會再補抓', async () => {
  let n = 0;
  const fake = async () => { n++; return []; };
  const now = Date.parse('2026-11-16T10:00:00Z');
  const from = Date.parse('2026-11-16T08:00:00Z');
  await mod.ensure('today', from, now, fake, now);
  await mod.ensure('today', from, now, fake, now);
  assert.equal(n, 2);
});

test('伺服器時差：+2/+3 的券商依美國日光節約換算，其他時差照原樣', async () => {
  const { serverOffsetAt, serverSecToUtc } = await import('./mt5.ts');
  const s = (iso: string) => Date.parse(iso) / 1000;
  assert.equal(serverOffsetAt(s('2026-07-15T12:00:00Z'), 7200), 10800);   // 夏令
  assert.equal(serverOffsetAt(s('2026-11-26T12:00:00Z'), 7200), 7200);    // 冬令
  assert.equal(serverOffsetAt(s('2026-03-08T06:59:00Z'), 10800), 7200);   // 2026 年 3/8 07:00 UTC 才切換
  assert.equal(serverOffsetAt(s('2026-03-08T07:00:00Z'), 10800), 10800);
  assert.equal(serverOffsetAt(s('2026-11-01T05:59:00Z'), 7200), 10800);   // 11/1 06:00 UTC 切回冬令
  assert.equal(serverOffsetAt(s('2026-11-01T06:00:00Z'), 7200), 7200);
  assert.equal(serverOffsetAt(s('2026-07-15T12:00:00Z'), 0), 0);          // 不是 +2/+3 就不套規則
  // 伺服器顯示 7/15 15:00（夏令 +3）＝ UTC 12:00
  assert.equal(serverSecToUtc(s('2026-07-15T15:00:00Z'), 7200), s('2026-07-15T12:00:00Z'));
});

test('匯入 MT5 K 線：換成 UTC、只蓋掉實際拿到的那段、整天涵蓋的日子標成完整', async () => {
  const s = (iso: string) => Date.parse(iso) / 1000;
  const old = async (iso: string) => mod.ensure('xauusd', Date.parse(iso), Date.parse(iso) + 60_000,
    async () => [{ timestamp: Date.parse(iso), open: 1, high: 1, low: 1, close: 1 }], Date.parse(iso) + 120_000);
  await old('2026-11-18T10:00:00Z');   // 範圍內的舊來源：要被蓋掉
  await old('2026-11-16T10:00:00Z');   // 範圍外：要留著
  const from = s('2026-11-17T08:00:00Z'), to = s('2026-11-20T05:00:00Z');   // 伺服器時間（冬令 +2）
  const line = (sym: string, serverIso: string, c: number) => `${sym},${s(serverIso)},${c},${c},${c},${c}`;
  const csv = (body: string[], end = true) => [`# server_offset_sec=7200 from=${from} to=${to}`, 'symbol,time,open,high,low,close', ...body, ...(end ? ['# end'] : [])].join('\r\n');
  const r = mod.importCandlesCsv(csv([
    line('XAUUSD', '2026-11-17T09:00:00Z', 4100), line('XAUUSD', '2026-11-18T12:00:00Z', 4100.8), line('XAUUSD', '2026-11-20T04:00:00Z', 4102),
    line('NAS100.r', '2026-11-17T09:00:00Z', 21000), line('NAS100.r', '2026-11-20T04:00:00Z', 21005),
    line('MNQ', '2026-11-18T12:00:00Z', 1),
  ]));
  assert.deepEqual(r.candles, { xauusd: 3, usatechidxusd: 2 });
  assert.equal(r.skipped_rows, 1);
  // 實際範圍 UTC 11/17 07:00 ～ 11/20 02:01：11/18、11/19 完整，兩個商品各 2 天
  assert.equal(r.days_marked, 4);
  const day18 = mod.read('xauusd', Date.parse('2026-11-18T00:00:00Z'), Date.parse('2026-11-19T00:00:00Z'));
  assert.deepEqual(day18.map((b) => [b.time, b.close]), [[s('2026-11-18T10:00:00Z'), 4100.8]]);   // 伺服器 12:00 − 2 小時，舊的 1 被蓋掉
  assert.equal(mod.read('xauusd', Date.parse('2026-11-16T00:00:00Z'), Date.parse('2026-11-17T00:00:00Z')).length, 1);

  // 券商歷史只下載到最近一段：前面缺的那截，舊資料不能刪、也不能標完整
  await old('2026-11-11T10:00:00Z');
  const from2 = s('2026-11-10T00:00:00Z');
  const r2 = mod.importCandlesCsv(csv([line('XAUUSD', '2026-11-12T09:00:00Z', 4000), line('XAUUSD', '2026-11-12T09:01:00Z', 4001)]).replace(`from=${from}`, `from=${from2}`));
  assert.equal(r2.days_marked, 0);
  assert.equal(mod.read('xauusd', Date.parse('2026-11-11T00:00:00Z'), Date.parse('2026-11-12T00:00:00Z')).length, 1);

  // 沒有結尾標記（匯出到一半被中斷）：整份不收
  assert.throws(() => mod.importCandlesCsv(csv([line('XAUUSD', '2026-11-18T12:00:00Z', 9)], false)), /不完整/);
  assert.throws(() => mod.importCandlesCsv('symbol,time,open,high,low,close\n'), /server_offset_sec/);
});

test('Dukascopy 補抓時，不會蓋掉中間已經完整的日子', async () => {
  const d0 = Date.parse('2026-12-01T00:00:00Z'), DAY = 86400_000;
  await mod.ensure('eurusd', d0 + DAY, d0 + DAY + 60_000, async () => [{ timestamp: d0 + DAY, open: 2, high: 2, low: 2, close: 2 }], d0 + 5 * DAY);
  // 缺 12/1 和 12/3，中間 12/2 已完整；下載回來的資料三天都有
  await mod.ensure('eurusd', d0, d0 + 3 * DAY - 1, async () => [0, 1, 2].map((k) => ({ timestamp: d0 + k * DAY, open: 9, high: 9, low: 9, close: 9 })), d0 + 5 * DAY);
  const closes = mod.read('eurusd', d0, d0 + 3 * DAY).map((b) => b.close);
  assert.deepEqual(closes, [9, 2, 9]);
});
