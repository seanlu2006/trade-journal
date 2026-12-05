import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TV_DARK, candleOptions, chartOptions, normalizeStyle } from './chartstyle.ts';

test('圖表設定：壞資料用預設值補，好的欄位保留', () => {
  assert.deepEqual(normalizeStyle(null), TV_DARK);
  const s = normalizeStyle({ upBody: '#ABCDEF', downBody: 'red', fontSize: 40, vertGridOn: false, background: 123 });
  assert.equal(s.upBody, '#abcdef');
  assert.equal(s.downBody, TV_DARK.downBody);
  assert.equal(s.fontSize, 16);
  assert.equal(s.vertGridOn, false);
  assert.equal(s.background, TV_DARK.background);
});

test('圖表設定 → 圖表套件的選項', () => {
  const s = { ...TV_DARK, upWick: '#111111', horzGridOn: false };
  assert.equal(candleOptions(s).wickUpColor, '#111111');
  assert.equal(chartOptions(s).grid.horzLines.visible, false);
  assert.equal(chartOptions(s).layout.background.color, TV_DARK.background);
});
