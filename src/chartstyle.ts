// 圖表配色與外觀設定（純資料與換算，不碰畫面，方便測試）
//
// 預設值仿 TradingView 深色主題。設定存在伺服器的 settings 表（key = chart_style），
// 手機和電腦看到的是同一套。
import type { ColorType } from 'lightweight-charts';

export type ChartStyle = {
  upBody: string; downBody: string;       // K 棒實體：漲／跌
  upBorder: string; downBorder: string;   // K 棒邊框
  upWick: string; downWick: string;       // K 棒影線
  background: string;                     // 背景
  vertGrid: string; horzGrid: string;     // 直／橫格線顏色
  vertGridOn: boolean; horzGridOn: boolean;
  crosshair: string;                      // 十字線
  scaleText: string;                      // 價格軸、時間軸的文字
  scaleBorder: string;                    // 座標軸的邊線
  fontSize: number;                       // 座標軸文字大小
};

export const TV_DARK: ChartStyle = {
  upBody: '#089981', downBody: '#f23645',
  upBorder: '#089981', downBorder: '#f23645',
  upWick: '#089981', downWick: '#f23645',
  background: '#131722',
  vertGrid: '#1e222d', horzGrid: '#1e222d',
  vertGridOn: true, horzGridOn: true,
  crosshair: '#758696',
  scaleText: '#b2b5be',
  scaleBorder: '#2a2e39',
  fontSize: 12,
};

const HEX = /^#[0-9a-fA-F]{6}$/;

/** 從伺服器讀回來的東西不一定完整（舊版、手動改壞）：每一欄檢查，壞的就用預設值 */
export function normalizeStyle(x: unknown): ChartStyle {
  const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
  const out = { ...TV_DARK };
  for (const k of Object.keys(TV_DARK) as (keyof ChartStyle)[]) {
    const v = o[k];
    const def = TV_DARK[k];
    if (typeof def === 'string' && typeof v === 'string' && HEX.test(v)) (out as Record<string, unknown>)[k] = v.toLowerCase();
    else if (typeof def === 'boolean' && typeof v === 'boolean') (out as Record<string, unknown>)[k] = v;
    else if (typeof def === 'number' && typeof v === 'number' && Number.isFinite(v)) (out as Record<string, unknown>)[k] = Math.min(16, Math.max(9, Math.round(v)));
  }
  return out;
}

/** 圖表本身的選項（給 chart.applyOptions） */
export function chartOptions(s: ChartStyle) {
  const line = { color: s.crosshair, labelBackgroundColor: '#363a45', style: 2 /* LineStyle.Dashed */, width: 1 as const };
  return {
    layout: { background: { type: 'solid' as ColorType.Solid, color: s.background }, textColor: s.scaleText, fontSize: s.fontSize },
    grid: { vertLines: { color: s.vertGrid, visible: s.vertGridOn }, horzLines: { color: s.horzGrid, visible: s.horzGridOn } },
    crosshair: { vertLine: line, horzLine: line },
    rightPriceScale: { borderColor: s.scaleBorder },
    timeScale: { borderColor: s.scaleBorder },
  };
}

/** K 棒的選項（給 series.applyOptions） */
export function candleOptions(s: ChartStyle) {
  return {
    upColor: s.upBody, downColor: s.downBody,
    borderUpColor: s.upBorder, borderDownColor: s.downBorder,
    wickUpColor: s.upWick, wickDownColor: s.downWick,
  };
}
