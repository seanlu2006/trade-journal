// 單筆交易的 K 線圖：週期切換、進出場箭頭、價位線，加上畫圖工具
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CandlestickSeries, LineStyle, createChart, createSeriesMarkers,
  type SeriesMarker, type UTCTimestamp,
} from 'lightweight-charts';
import { fmt, useApi, type Trade } from '../api.ts';
import { DrawToolbar, DrawingLayer, useDrawingStore, type Candle, type ChartCtx } from './Drawings.tsx';
import { ChartSettingsButton, useChartStyle } from './ChartSettings.tsx';
import { candleOptions, chartOptions } from '../chartstyle.ts';

type Resp = { candles: Candle[]; source: string | null; timeframe?: number; error: string | null };
type Exec = { time: string; price: number; quantity: number };

const TFS: [number, string][] = [[1, '1m'], [5, '5m'], [15, '15m'], [60, '1h'], [240, '4h']];
const defaultTf = (holdMin: number) => (holdMin < 20 ? 1 : holdMin < 360 ? 5 : holdMin < 1440 ? 15 : 60);

/** 指定時區在那個時間點比 UTC 快幾秒（圖表套件只認 UTC，所以把時間整體平移來顯示當地時間） */
function tzOffsetSec(ms: number, tz: string): number {
  const local = new Date(ms).toLocaleString('sv-SE', { timeZone: tz }).replace(' ', 'T');
  return Math.round((Date.parse(`${local}Z`) - Math.floor(ms / 1000) * 1000) / 1000);
}

export default function TradeChart({ trade: t, executions, zone }: { trade: Trade; executions: Exec[]; zone: string }) {
  const holdMin = (t.hold_sec ?? 0) / 60;
  const [tf, setTf] = useState(defaultTf(holdMin));
  useEffect(() => setTf(defaultTf(holdMin)), [t.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const { data, error } = useApi<Resp>(`/trades/${t.id}/candles?tf=${tf}`);
  const box = useRef<HTMLDivElement>(null);
  const [ctx, setCtx] = useState<ChartCtx | null>(null);
  const store = useDrawingStore(`/trades/${t.id}/drawings`);
  const offset = useMemo(() => tzOffsetSec(Date.parse(t.open_time), zone), [t.open_time, zone]);
  const ready = data && data.timeframe === tf ? data : null;
  const style = useChartStyle();
  const styleRef = useRef(style);
  styleRef.current = style;
  // 圖表設定改了：直接套到現有的圖上，不用重建
  useEffect(() => {
    if (!ctx || !ctx.alive.current) return;
    ctx.chart.applyOptions(chartOptions(style));
    ctx.series.applyOptions(candleOptions(style));
  }, [ctx, style]);

  useEffect(() => {
    if (!box.current || !ready || ready.candles.length === 0) return;
    const st = styleRef.current;
    const chart = createChart(box.current, {
      ...chartOptions(st),
      autoSize: true,
      timeScale: { borderColor: st.scaleBorder, timeVisible: true, secondsVisible: false, rightOffset: 4 },
      crosshair: { ...chartOptions(st).crosshair, mode: 0 },
    });
    const series = chart.addSeries(CandlestickSeries, { ...candleOptions(st), priceLineVisible: false });
    const shift = (sec: number) => (sec + offset) as UTCTimestamp;
    series.setData(ready.candles.map((c) => ({ ...c, time: shift(c.time) })));

    // 成交點：買進畫向上箭頭（K 線下方），賣出畫向下箭頭（K 線上方）
    const size = tf * 60;
    const times = new Set(ready.candles.map((c) => c.time));
    const markers: SeriesMarker<UTCTimestamp>[] = [];
    for (const e of [...executions].sort((a, b) => a.time.localeCompare(b.time))) {
      const bucket = Math.floor(Date.parse(e.time) / 1000 / size) * size;
      if (!times.has(bucket)) continue; // 那根 K 線不在資料裡（例如週末）就不畫
      const buy = e.quantity > 0;
      markers.push({
        time: shift(bucket), position: buy ? 'belowBar' : 'aboveBar', shape: buy ? 'arrowUp' : 'arrowDown',
        color: buy ? '#2ebd85' : '#f0566a', text: `${buy ? 'Buy' : 'Sell'} ${Math.abs(e.quantity)} @ ${fmt.price(e.price)}`,
      });
    }
    createSeriesMarkers(series, markers);

    const line = (price: number | null, title: string, color: string, style: LineStyle) => {
      if (price != null) series.createPriceLine({ price, title, color, lineWidth: 1, lineStyle: style, axisLabelVisible: true });
    };
    line(t.entry_price, 'Entry', '#a8a8b3', LineStyle.Solid);
    line(t.exit_price, 'Exit', t.net_pnl >= 0 ? '#2ebd85' : '#f0566a', LineStyle.Dotted);
    line(t.stop_loss, 'SL', '#f0566a', LineStyle.Dashed);
    line(t.take_profit, 'TP', '#2ebd85', LineStyle.Dashed);

    // 預設把畫面對準這筆交易：進場前約 70 根、出場後約 30 根
    const open = Date.parse(t.open_time) / 1000;
    const close = Date.parse(t.close_time) / 1000;
    const first = ready.candles[0].time, last = ready.candles[ready.candles.length - 1].time;
    chart.timeScale().setVisibleRange({ from: shift(Math.max(first, open - 70 * size)), to: shift(Math.min(last, close + 30 * size)) });

    // 把圖表交給畫圖層；alive 用來告訴它「這張圖已經被換掉了，別再用」
    const alive = { current: true };
    setCtx({ chart, series, candles: ready.candles, alive });
    return () => {
      alive.current = false;
      setCtx(null);
      chart.remove();
    };
  }, [ready, executions, offset, tf, t]);

  const message = error ?? (ready && ready.candles.length === 0 ? ready.error ?? '這段時間沒有 K 線資料。' : null);
  const saveLabel = { idle: '', saving: 'Saving…', saved: 'Autosaved', error: '畫圖存檔失敗' }[store.status];
  return (
    <div className="card flex h-[520px] shrink-0 flex-col overflow-hidden">
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <div className="flex overflow-hidden rounded-lg border border-line" role="tablist" aria-label="Timeframe">
          {TFS.map(([m, label]) => (
            <button key={m} role="tab" aria-selected={tf === m} onClick={() => setTf(m)}
              className={`px-2.5 py-1 text-xs ${tf === m ? 'bg-accent-soft text-ink' : 'bg-panel text-muted hover:text-ink'}`}>
              {label}
            </button>
          ))}
        </div>
        <span className="text-sm font-medium">{t.symbol}</span>
        <span className="text-xs text-muted">· {ready?.source ?? '…'} · {zone}</span>
        {ready?.error && ready.candles.length > 0 && <span className="truncate text-xs text-neg" title={ready.error}>部分資料沒抓到</span>}
        <span className={`ml-auto text-xs ${store.status === 'error' ? 'text-neg' : 'text-muted'}`}>
          {store.drawings.length > 0 && `${store.drawings.length} drawing${store.drawings.length > 1 ? 's' : ''}`}{saveLabel && ` · ${saveLabel}`}
        </span>
        <ChartSettingsButton />
      </div>
      <div className="flex min-h-0 flex-1">
        <DrawToolbar store={store} />
        <div className="relative min-w-0 flex-1">
          <div ref={box} className="absolute inset-0" />
          {ctx && box.current && <DrawingLayer ctx={ctx} step={tf * 60} store={store} host={box.current} zone={zone} mult={t.multiplier ?? 1} />}
          {(!ready || message) && (
            <div className="absolute inset-0 z-20 grid place-items-center bg-panel text-sm text-muted">{message ?? 'Loading chart…'}</div>
          )}
        </div>
      </div>
    </div>
  );
}
