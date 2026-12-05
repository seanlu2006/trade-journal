// 手動回放畫面：K 線一根一根往前走，在上面模擬下單
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import { Link, useParams } from 'react-router';
import {
  CandlestickSeries, createChart, createSeriesMarkers,
  type Logical, type SeriesMarker, type Time, type UTCTimestamp,
} from 'lightweight-charts';
import { api, fmt, tone, tzOffsetSec, useApi, zonedInput, zonedLabel, zonedToIso, type Trade } from '../api.ts';
import { useFilters } from '../filters.tsx';
import { Loading } from '../ui.tsx';
import { DrawToolbar, DrawingLayer, useChartView, useDrawingStore, type ChartCtx, type DrawingStore } from './Drawings.tsx';
import { ChartSettingsButton, Modal, useChartStyle } from './ChartSettings.tsx';
import { candleOptions, chartOptions } from '../chartstyle.ts';
import { logicalToTime } from '../drawmath.ts';
import type { SessionSummary } from './Sessions.tsx';
import { FloatingNotes, NotesSlot, useNotesPortal, type NotesTab } from './ReplayNotes.tsx';
import {
  aggregate, cancelOrder, checkOrderPrice, checkStops, closePosition, emptySim, indexAtOrBefore,
  modifyOrder, modifyPosition, openMarket, placeOrder, pnl, processBar, rewindPlan, sizeForRisk, unrealized,
  type Bar, type Closed, type Side, type Sim,
} from '../replay.ts';

type SessionDetail = SessionSummary & { state: { sim?: Sim }; multiplier: number; closed: Trade[]; notes: string };
type CandleResp = { candles: number[][]; error: string | null };
type OrderInput = { side: Side; type: 'market' | 'limit' | 'stop'; qty: number; price: number; sl: number | null; tp: number | null };

const LOOKBACK_DAYS = 10;
const TFS: [number, string][] = [[1, '1m'], [5, '5m'], [15, '15m'], [60, '1h'], [240, '4h']];
const STEPS: [number, string][] = [[1, '1min'], [2, '2min'], [5, '5min'], [10, '10min'], [15, '15min'], [30, '30min'], [60, '1h']];
const SPEEDS = [1, 2, 4, 8, 16];
const UP = '#2ebd85', DOWN = '#f0566a', BLUE = '#3b9eff', GREY = '#a8a8b3';
// 正在打字，或有對話框開著（設定視窗、確認視窗）時，回放快捷鍵不作用
const typing = (e: KeyboardEvent) => !!(e.target as HTMLElement).closest('input, textarea, select, [role=dialog]') || !!document.querySelector('[aria-modal]');

export default function Replay() {
  const { id } = useParams();
  const { meta } = useFilters();
  const zone = meta?.timezone ?? 'Asia/Taipei';
  const { data: session, error, reload } = useApi<SessionDetail>(`/bt/sessions/${id}`);
  const [bars, setBars] = useState<Bar[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const sid = session?.id;

  useEffect(() => {
    if (!session) return;
    let alive = true;
    setBars(null);
    const from = Math.floor(Date.parse(session.start_time) / 1000 - LOOKBACK_DAYS * 86400);
    const to = Math.ceil(Date.parse(session.end_time) / 1000);
    api<CandleResp>(`/candles?symbol=${encodeURIComponent(session.symbol)}&from=${from}&to=${to}`)
      .then((r) => {
        if (!alive) return;
        setBars(r.candles.map(([time, open, high, low, close]) => ({ time, open, high, low, close })));
        setLoadError(r.error);
      })
      .catch((e: Error) => { if (alive) { setBars([]); setLoadError(e.message); } });
    return () => { alive = false; };
  }, [sid]); // eslint-disable-line react-hooks/exhaustive-deps

  const wrap = (body: React.ReactNode) => (
    <div className="grid h-full place-items-center text-center text-sm text-muted">
      <div>{body}<div className="mt-3"><Link className="text-accent" to="/sessions">← 回場次列表</Link></div></div>
    </div>
  );
  // 只有一開始就讀不到才顯示錯誤；回放中重新讀取失敗，保留畫面（記憶體裡的回放狀態不能丟）
  if (error && !session) return wrap(<>找不到這個場次（{error}）</>);
  if (!session || !bars) return wrap(<><Loading />下載 K 線中… 第一次開這段時間需要幾秒到幾十秒。</>);
  if (bars.length === 0) return wrap(<>這段時間沒有 K 線資料{loadError ? `：${loadError}` : '（可能整段都是週末或假日）'}。</>);
  return <Screen key={session.id} session={session} bars={bars} zone={zone} reload={reload} loadError={loadError} />;
}

function Screen({ session, bars, zone, reload, loadError }: { session: SessionDetail; bars: Bar[]; zone: string; reload: () => void; loadError: string | null }) {
  const mult = session.multiplier;
  const startSec = Date.parse(session.start_time) / 1000;
  const endSec = Date.parse(session.end_time) / 1000;
  const endIdx = Math.max(indexAtOrBefore(bars, endSec), 0);
  const [idx, setIdx] = useState(() => Math.min(Math.max(indexAtOrBefore(bars, session.cursor ?? startSec), 0), endIdx));
  const [sim, setSim] = useState<Sim>(() => session.state?.sim ?? emptySim());
  const live = useRef({ idx, sim });
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(2);
  const [stepMin, setStepMin] = useState(1);
  const [tf, setTf] = useState(5);
  const [panel, setPanel] = useState<'order' | 'details' | NotesTab>('order');
  // 筆記／策略拉出來變浮動視窗時，右側面板只留下單與資訊
  const [popped, setPopped] = useState<NotesTab | null>(null);
  const [asideW, setAsideW] = useState(() => {
    try { const n = Number(localStorage.getItem('tj.replayAsideW')); if (n >= 260 && n <= 720) return n; } catch { /* 讀不到用預設 */ }
    return 288;
  });
  useEffect(() => { try { localStorage.setItem('tj.replayAsideW', String(asideW)); } catch { /* 存不了沒關係 */ } }, [asideW]);
  // 拖右側面板的左邊線改寬度（寫筆記時可以拉寬一點）
  const resizeAside = (e: RPointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const sx = e.clientX, w0 = asideW;
    const move = (ev: PointerEvent) => setAsideW(Math.min(720, Math.max(260, w0 + sx - ev.clientX)));
    document.body.style.userSelect = 'none'; // 拖的時候不要選到文字
    const up = () => {
      document.body.style.userSelect = '';
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up); // 觸控被瀏覽器接走時也要收尾
  };
  const popOut = (t: NotesTab) => { setPopped(t); setPanel('order'); };
  const dock = () => { if (popped) setPanel(popped); setPopped(null); };
  const notes = useNotesPortal(popped ?? (panel === 'strategy' ? 'strategy' : 'notes'), session, reload);
  const [tab, setTab] = useState<'positions' | 'orders' | 'closed'>('positions');
  const [toast, setToast] = useState<{ text: string; cls: string } | null>(null);
  const [jump, setJump] = useState('');
  const [picking, setPicking] = useState(false);   // 「選 K 棒」模式：點圖上哪根就跳到哪
  const [confirm, setConfirm] = useState<{ target: number; plan: ReturnType<typeof rewindPlan> } | null>(null);
  const confirmOpen = useRef(false);
  confirmOpen.current = confirm != null;
  const store = useDrawingStore(`/bt/sessions/${session.id}/drawings`);
  const offset = useMemo(() => tzOffsetSec(startSec * 1000, zone), [startSec, zone]);

  const bar = bars[idx];
  const price = bar.close;
  const done = idx >= endIdx;
  const closedList = useMemo(() => session.closed.map((t) => ({ id: t.id, closeSec: Date.parse(t.close_time) / 1000 })), [session.closed]);
  const closedRef = useRef(closedList);
  closedRef.current = closedList;
  // 剛平倉、還在寫進伺服器（或寫完但畫面還沒重新讀）的交易。往回跳時要一起算，不然會漏刪
  const pendingClosed = useRef<{ openSec: number; closeSec: number }[]>([]);
  const inflight = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    const server = new Set(session.closed.map((t) => `${Date.parse(t.open_time) / 1000}|${Date.parse(t.close_time) / 1000}`));
    pendingClosed.current = pendingClosed.current.filter((p) => !server.has(`${p.openSec}|${p.closeSec}`));
  }, [session.closed]);
  const serverClosed = useRef(session.closed);
  serverClosed.current = session.closed;
  const allClosed = () => {
    // 伺服器已經有的就不要重複算（reload 剛回來、上面的 effect 還沒跑的那一下）
    const server = new Set(serverClosed.current.map((t) => `${Date.parse(t.open_time) / 1000}|${Date.parse(t.close_time) / 1000}`));
    const extra = pendingClosed.current.filter((p) => !server.has(`${p.openSec}|${p.closeSec}`));
    return [...closedRef.current, ...extra.map((p, i) => ({ id: -1 - i, closeSec: p.closeSec }))];
  };
  // 往回跳的刪除進行中：擋住播放、前進後退、快捷鍵
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const startIdx = Math.min(Math.max(indexAtOrBefore(bars, startSec), 0), endIdx); // 不能退到場次開始之前
  const realized = session.closed.reduce((s, t) => s + t.net_pnl, 0);
  const floating = unrealized(sim, price, mult);

  const say = (text: string, cls = 'bg-panel2 border-line') => setToast({ text, cls });
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  // ----- 存檔：回放位置與未平倉部位。停 0.8 秒沒動才送，離開頁面時補送一次 -----
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const opened = useRef(Date.now());
  const spentBase = useRef(session.seconds_spent); // 進來時已花的秒數；之後 reload 回來的值已含這段時間，不能再用
  const save = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    if (!dirty.current) return Promise.resolve();
    dirty.current = false;
    const s = live.current;
    const spent = spentBase.current + Math.round((Date.now() - opened.current) / 1000);
    return api(`/bt/sessions/${session.id}`, { method: 'PATCH', json: { cursor: bars[s.idx].time, state: { sim: s.sim }, seconds_spent: spent } })
      .then(() => undefined, () => { dirty.current = true; });
  }, [session.id, bars]);
  useEffect(() => () => { void save(); }, [save]);

  /** 所有狀態變更都走這裡：更新畫面、排存檔、把平倉的交易寫進交易表 */
  const apply = (nextIdx: number, nextSim: Sim, closedNow: Closed[] = []) => {
    live.current = { idx: nextIdx, sim: nextSim };
    setIdx(nextIdx);
    setSim(nextSim);
    dirty.current = true;
    if (!closedNow.length) {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => { void save(); }, 800);
      return;
    }
    setPlaying(false);
    const total = closedNow.reduce((s, c) => s + c.pnl, 0);
    const why = { sl: '停損出場', tp: '停利出場', manual: '手動平倉', end: '場次結束平倉' }[closedNow[0].reason];
    say(`${why} ${fmt.money(total)}`, total >= 0 ? 'bg-pos-soft border-pos text-pos' : 'bg-neg-soft border-neg text-neg');
    const mine = closedNow.map((c) => ({ openSec: c.entryTime, closeSec: c.exitTime }));
    pendingClosed.current.push(...mine);
    // 每筆各自送；失敗的才從 pending 拿掉（成功的那筆已在資料庫，往回跳時還是要算到）
    const job = Promise.allSettled(closedNow.map((c) => api(`/bt/sessions/${session.id}/trades`, { method: 'POST', json: c })))
      .then((rs) => {
        const bad = rs.findIndex((r) => r.status === 'rejected');
        if (bad >= 0) {
          pendingClosed.current = pendingClosed.current.filter((p) => !mine.some((m, k) => m === p && rs[k].status === 'rejected'));
          const why = (rs[bad] as PromiseRejectedResult).reason;
          say(`回測交易存檔失敗：${why instanceof Error ? why.message : String(why)}`, 'bg-neg-soft border-neg text-neg');
        }
        return save();
      })
      .finally(() => { reload(); setTab('closed'); });
    inflight.current = Promise.all([inflight.current, job]);
  };

  // ----- 播放控制 -----
  const advanceTo = (target: number) => {
    if (busyRef.current) return;
    let { idx: i, sim: s } = live.current;
    const from = i;
    const out: Closed[] = [];
    let fills = 0;
    const stop = Math.min(target, endIdx);
    while (i < stop) {
      i++;
      const r = processBar(s, bars[i], mult);
      s = r.sim;
      out.push(...r.closed);
      fills += r.filled.length;
      if (r.closed.length) break; // 有部位出場就停在那一根，讓你看清楚發生什麼
    }
    if (i === from) return;
    apply(i, s, out);
    if (fills && !out.length) { setPlaying(false); setTab('positions'); say('掛單成交'); }
    if (i >= endIdx) setPlaying(false);
  };
  const forward = () => {
    const i = live.current.idx;
    if (i >= endIdx) { setPlaying(false); return; }
    advanceTo(Math.max(i + 1, indexAtOrBefore(bars, bars[i].time + stepMin * 60)));
  };
  /**
   * 往回跳到第 target 根：T 之前沒做完的（持倉、T 之後的掛單、T 之後平倉的交易）全部刪掉。
   * 有東西要刪就先跳確認提醒；沒有就直接退。
   */
  const rewindTo = (target: number) => {
    if (busyRef.current) return;
    const { idx: i, sim: s } = live.current;
    const t = Math.max(target, startIdx);
    if (t >= i) return;
    const plan = rewindPlan(s, allClosed(), bars[t].time);
    setPlaying(false);
    if (plan.positions + plan.orders + plan.trades === 0) { apply(t, plan.sim); return; }
    setConfirm({ target: t, plan });
  };
  const doRewind = async () => {
    if (!confirm) return;
    const { target, plan } = confirm;
    const t = bars[target].time;
    setConfirm(null);
    busyRef.current = true; setBusy(true); setPlaying(false);
    try {
      // 先等還在寫進伺服器的平倉交易寫完，不然 DELETE 之後它才寫進去，就會留下一筆「未來的交易」
      // 最多等 10 秒，連線卡住時不要把整個回放鎖死
      await Promise.race([inflight.current.catch(() => undefined), new Promise((r) => setTimeout(r, 10_000))]);
      if (plan.trades > 0) {
        // 場次開始前本來就不會有回測交易；第一根 K 線可能落在開始前好幾天（週末），伺服器會拒收太早的時間
        await api(`/bt/sessions/${session.id}/trades?after=${Math.max(t, Math.floor(startSec))}`, { method: 'DELETE' });
        pendingClosed.current = pendingClosed.current.filter((p) => p.closeSec <= t);
      }
      apply(target, plan.sim);
      await save();
      if (plan.trades > 0) reload();
      if (dirty.current) say('已退回，但回放位置還沒存到伺服器，稍後會再試', 'bg-neg-soft border-neg text-neg');
      else say(`已退回 ${zonedLabel(t, zone)}，刪掉 ${plan.positions + plan.orders + plan.trades} 筆`);
    } catch (e) {
      reload(); // DELETE 可能其實成功了（只是回應沒收到），重新讀一次，畫面才不會留著已刪的交易
      say(`退回失敗：${e instanceof Error ? e.message : String(e)}`, 'bg-neg-soft border-neg text-neg');
    } finally {
      busyRef.current = false; setBusy(false);
    }
  };
  const back = () => {
    const i = live.current.idx;
    if (i <= startIdx) { say('已經在場次開頭了'); return; }
    rewindTo(Math.min(indexAtOrBefore(bars, bars[i].time - stepMin * 60), i - 1));
  };
  const jumpTo = (sec: number) => {
    const i = live.current.idx;
    const want = Math.min(Math.max(indexAtOrBefore(bars, sec), startIdx), endIdx);
    if (want > i) advanceTo(want);
    else if (want < i) rewindTo(want);
  };
  const fwdRef = useRef(forward);
  fwdRef.current = forward;
  const backRef = useRef(back);
  backRef.current = back;

  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => fwdRef.current(), 1000 / speed);
    return () => clearInterval(t);
  }, [playing, speed]);

  // 快捷鍵：空白鍵播放／暫停、← → 退一步／進一步、Shift+1／2 切右側面板
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (typing(e) || e.metaKey || e.ctrlKey || confirmOpen.current || busyRef.current) return;
      if (e.key === 'Escape') setPicking(false);
      else if (e.code === 'Space') { e.preventDefault(); setPlaying((p) => !p && live.current.idx < endIdx); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); setPlaying(false); fwdRef.current(); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); setPlaying(false); backRef.current(); }
      else if (e.shiftKey && e.code === 'Digit1') setPanel('order');
      else if (e.shiftKey && e.code === 'Digit2') setPanel('details');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [endIdx]);

  // ----- 下單與改單 -----
  // 往回跳進行中不准動單：不然新的平倉可能在刪除之後才寫進去，或被退回後的狀態蓋掉
  const submit = (o: OrderInput): string | null => {
    if (busyRef.current) return '正在往回跳，等一下再下單';
    const { idx: i, sim: s } = live.current;
    const b = bars[i];
    if (!(o.qty > 0)) return '請輸入數量（或檢查停損距離，依風險算出來的手數是 0）';
    if (o.type === 'market') {
      const err = checkStops(o.side, b.close, o.sl, o.tp);
      if (err) return err;
      apply(i, openMarket(s, o.side, o.qty, b.close, b.time, o.sl, o.tp));
      setTab('positions');
      return null;
    }
    if (!(o.price > 0)) return '請輸入掛單價格';
    const err = checkOrderPrice(o.side, o.type, o.price, b.close) ?? checkStops(o.side, o.price, o.sl, o.tp);
    if (err) return err;
    apply(i, placeOrder(s, { side: o.side, type: o.type, price: o.price, qty: o.qty, sl: o.sl, tp: o.tp, createdTime: b.time }));
    setTab('orders');
    return null;
  };
  const closePos = (pid: number) => {
    if (busyRef.current) return;
    const { idx: i, sim: s } = live.current;
    const r = closePosition(s, pid, bars[i].close, bars[i].time, mult);
    if (r.closed) apply(i, r.sim, [r.closed]);
  };
  const closeAll = () => {
    if (busyRef.current) return;
    const i = live.current.idx;
    let s = live.current.sim;
    const out: Closed[] = [];
    for (const p of s.positions) {
      const r = closePosition(s, p.id, bars[i].close, bars[i].time, mult, i >= endIdx ? 'end' : 'manual');
      s = r.sim;
      if (r.closed) out.push(r.closed);
    }
    if (out.length) apply(i, s, out);
  };
  const setStops = (pid: number, patch: { sl?: number | null; tp?: number | null }) => {
    if (busyRef.current) return;
    const { idx: i, sim: s } = live.current;
    const p = s.positions.find((x) => x.id === pid);
    if (!p) return;
    const err = checkStops(p.side, bars[i].close, patch.sl === undefined ? p.sl : patch.sl, patch.tp === undefined ? p.tp : patch.tp);
    if (err) { say(err.replace('進場價', '現價'), 'bg-neg-soft border-neg text-neg'); return; }
    apply(i, modifyPosition(s, pid, patch));
  };
  const setOrderPrice = (oid: number, p: number) => {
    if (busyRef.current) return;
    const { idx: i, sim: s } = live.current;
    const o = s.orders.find((x) => x.id === oid);
    if (!o) return;
    const err = checkOrderPrice(o.side, o.type, p, bars[i].close);
    if (err) { say(err, 'bg-neg-soft border-neg text-neg'); return; }
    apply(i, modifyOrder(s, oid, { price: p }));
  };
  const cancel = (oid: number) => { if (!busyRef.current) apply(live.current.idx, cancelOrder(live.current.sim, oid)); };

  const iconBtn = 'grid h-8 w-8 place-items-center rounded-md border border-line bg-panel2 text-accent hover:border-muted disabled:text-muted';
  return (
    <div className="flex h-full flex-col bg-bg">
      {/* 頂列 */}
      <header className="flex shrink-0 flex-wrap items-center gap-3 border-b border-line bg-panel px-3 py-2">
        <Link to="/sessions" className="btn px-2" aria-label="Back to sessions list" onClick={() => { void save(); }}>←</Link>
        <span className="font-semibold">{session.name}</span>
        <span className="rounded-md border border-line bg-panel2 px-2 py-0.5 text-xs">{session.symbol}</span>
        {session.strategy_name && <span className="rounded-md border border-line bg-panel2 px-2 py-0.5 text-xs">{session.strategy_name}</span>}
        <span className="ml-2 text-sm font-medium" data-testid="replay-time">{zonedLabel(bar.time, zone)}</span>
        <span className="h-1.5 w-40 overflow-hidden rounded-full bg-line" title="場次進度">
          <span className="block h-full bg-accent" style={{ width: `${Math.min(100, Math.max(0, ((bar.time - startSec) / (endSec - startSec || 1)) * 100))}%` }} />
        </span>
        {done && <span className="rounded bg-accent-soft px-2 py-0.5 text-xs">場次結束{sim.positions.length > 0 && ` · 還有 ${sim.positions.length} 筆持倉沒平`}</span>}
        {done && sim.positions.length > 0 && <button className="btn py-0.5 text-xs" onClick={closeAll}>以最後價格全部平倉</button>}
        <form className="ml-auto flex items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); if (jump) { jumpTo(Date.parse(zonedToIso(jump, zone)) / 1000); setJump(''); } }}>
          <input type="datetime-local" className="field py-1 text-xs" aria-label="Go to date and time" value={jump || zonedInput(bar.time, zone)} onChange={(e) => setJump(e.target.value)}
            min={zonedInput(startSec, zone)} max={zonedInput(endSec, zone)} />
          <button className="btn py-1 text-xs" type="submit">Go to</button>
        </form>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* 左：圖表＋控制列＋底部表格 */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex shrink-0 items-center gap-2 border-b border-line bg-panel px-3 py-1.5">
            <div className="flex overflow-hidden rounded-lg border border-line" role="tablist" aria-label="Timeframe">
              {TFS.map(([m, label]) => (
                <button key={m} role="tab" aria-selected={tf === m} onClick={() => setTf(m)} className={`px-2.5 py-1 text-xs ${tf === m ? 'bg-accent-soft text-ink' : 'bg-panel text-muted hover:text-ink'}`}>{label}</button>
              ))}
            </div>
            <span className="text-xs text-muted">MT5／Dukascopy · {zone}</span>
            <span className="ml-auto text-xs text-muted">
              O <b className="text-ink">{fmt.price(bar.open)}</b> H <b className="text-ink">{fmt.price(bar.high)}</b> L <b className="text-ink">{fmt.price(bar.low)}</b> C <b className="text-ink">{fmt.price(bar.close)}</b>
            </span>
            {loadError && <span className="text-xs text-neg" title={loadError}>部分 K 線沒抓到</span>}
            <ChartSettingsButton />
          </div>

          <div className="flex min-h-0 flex-1">
            <DrawToolbar store={store} />
            <ReplayChart bars={bars} idx={idx} tf={tf} offset={offset} store={store} sim={sim} closed={session.closed} price={price} mult={mult}
              onStops={setStops} onOrderPrice={setOrderPrice} onClose={closePos} onCancel={cancel}
              zone={zone} account={session.start_balance + realized}
              picking={picking} onPick={(sec) => { setPicking(false); jumpTo(sec); }} />
          </div>

          {/* 播放控制列 */}
          <div className="flex shrink-0 flex-wrap items-center justify-center gap-3 border-y border-line bg-panel px-3 py-2">
            <label className="flex items-center gap-1.5 text-xs text-muted">
              Speed
              <select className="field py-1" value={speed} onChange={(e) => setSpeed(Number(e.target.value))} aria-label="Playback speed">
                {SPEEDS.map((s) => <option key={s} value={s}>{s}x</option>)}
              </select>
            </label>
            <button className={`${iconBtn} ${picking ? '!border-accent !bg-accent !text-white' : ''}`} onClick={() => { setPlaying(false); setPicking(!picking); }} aria-pressed={picking} aria-label="Select bar"
              title="選 K 棒：點圖上任一根 K 線跳到那個時間，點最右邊空白處往後跳（Esc 取消）">
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden><path d="M8 1.5v13M5 4.5h6M5 11.5h6" /><path d="M3.5 7l-2 1 2 1M12.5 7l2 1-2 1" /></svg>
            </button>
            <button className={iconBtn} onClick={() => { setPlaying(false); back(); }} disabled={idx <= startIdx || busy} aria-label="Back" title="退一步（←）">⏮</button>
            <button className={`${iconBtn} w-10`} onClick={() => setPlaying(!playing && !done)} disabled={done || busy} aria-label={playing ? 'Pause' : 'Play'} title="播放／暫停（空白鍵）">{playing ? '⏸' : '▶'}</button>
            <button className={iconBtn} onClick={() => { setPlaying(false); forward(); }} disabled={done || busy} aria-label="Forward" title="進一步（→）">⏭</button>
            <label className="flex items-center gap-1.5 text-xs text-muted">
              Step
              <select className="field py-1" value={stepMin} onChange={(e) => setStepMin(Number(e.target.value))} aria-label="Step size">
                {STEPS.map(([m, label]) => <option key={m} value={m}>{label}</option>)}
              </select>
            </label>
            <span className="text-xs text-muted">Balance <b className="text-ink">{fmt.money(session.start_balance + realized)}</b></span>
            <span className="text-xs text-muted">Realized <b className={tone(realized) || 'text-ink'}>{fmt.money(realized)}</b></span>
            <span className="text-xs text-muted">Unrealized <b className={tone(floating) || 'text-ink'} data-testid="unrealized">{fmt.money(floating)}</b></span>
          </div>

          {/* 底部：持倉／掛單／已平倉 */}
          <div className="h-52 shrink-0 overflow-hidden bg-panel">
            <div className="flex border-b border-line text-sm" role="tablist">
              {([['positions', `Open Positions (${sim.positions.length})`], ['orders', `Orders (${sim.orders.length})`], ['closed', `Closed Positions (${session.closed.length})`]] as const).map(([k, label]) => (
                <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`px-4 py-2 ${tab === k ? 'border-b-2 border-accent text-ink' : 'text-muted hover:text-ink'}`}>{label}</button>
              ))}
              {sim.positions.length > 1 && <button className="btn my-1 ml-auto mr-3 py-0.5 text-xs" onClick={closeAll}>Close all</button>}
            </div>
            <div className="h-[calc(100%-37px)] overflow-auto">
              {tab === 'positions' && (sim.positions.length === 0 ? <div className="p-6 text-center text-sm text-muted">沒有持倉。用右邊的面板下單。</div> : (
                <table className="w-full text-sm">
                  <thead><tr>{['#', 'Side', 'Qty', 'Entry', 'Open time', 'Stop loss', 'Profit target', 'Unrealized', ''].map((h) => <th key={h} className="th py-1.5">{h}</th>)}</tr></thead>
                  <tbody>
                    {sim.positions.map((p) => {
                      const u = pnl(p.side, p.entry, price, p.qty, mult);
                      return (
                        <tr key={p.id} className="border-t border-line">
                          <td className="td py-1.5">{p.id}</td>
                          <td className={`td py-1.5 font-medium ${p.side === 'long' ? 'text-pos' : 'text-neg'}`}>{p.side === 'long' ? 'Buy' : 'Sell'}</td>
                          <td className="td py-1.5">{p.qty}</td>
                          <td className="td py-1.5">{fmt.price(p.entry)}</td>
                          <td className="td py-1.5 text-muted">{zonedLabel(p.entryTime, zone)}</td>
                          <td className="td py-1.5"><PriceInput label={`Stop loss for position ${p.id}`} value={p.sl} onCommit={(v) => setStops(p.id, { sl: v })} /></td>
                          <td className="td py-1.5"><PriceInput label={`Profit target for position ${p.id}`} value={p.tp} onCommit={(v) => setStops(p.id, { tp: v })} /></td>
                          <td className={`td py-1.5 font-medium ${tone(u)}`}>{fmt.money(u)}</td>
                          <td className="td py-1.5"><button className="btn py-0.5 text-xs" onClick={() => closePos(p.id)}>Close</button></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              ))}
              {tab === 'orders' && (sim.orders.length === 0 ? <div className="p-6 text-center text-sm text-muted">沒有掛單。</div> : (
                <table className="w-full text-sm">
                  <thead><tr>{['#', 'Side', 'Type', 'Qty', 'Price', 'Stop loss', 'Profit target', 'Placed', ''].map((h) => <th key={h} className="th py-1.5">{h}</th>)}</tr></thead>
                  <tbody>
                    {sim.orders.map((o) => (
                      <tr key={o.id} className="border-t border-line">
                        <td className="td py-1.5">{o.id}</td>
                        <td className={`td py-1.5 font-medium ${o.side === 'long' ? 'text-pos' : 'text-neg'}`}>{o.side === 'long' ? 'Buy' : 'Sell'}</td>
                        <td className="td py-1.5 capitalize">{o.type}</td>
                        <td className="td py-1.5">{o.qty}</td>
                        <td className="td py-1.5"><PriceInput label={`Price for order ${o.id}`} value={o.price} onCommit={(v) => { if (v != null) setOrderPrice(o.id, v); }} /></td>
                        <td className="td py-1.5">{o.sl == null ? '—' : fmt.price(o.sl)}</td>
                        <td className="td py-1.5">{o.tp == null ? '—' : fmt.price(o.tp)}</td>
                        <td className="td py-1.5 text-muted">{zonedLabel(o.createdTime, zone)}</td>
                        <td className="td py-1.5"><button className="btn py-0.5 text-xs" onClick={() => cancel(o.id)}>Cancel</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ))}
              {tab === 'closed' && (session.closed.length === 0 ? <div className="p-6 text-center text-sm text-muted">還沒有平倉的交易。</div> : (
                <table className="w-full text-sm">
                  <thead><tr>{['Side', 'Qty', 'Entry', 'Exit', 'Open time', 'Close time', 'Net P&L', 'R-Multiple', ''].map((h) => <th key={h} className="th py-1.5">{h}</th>)}</tr></thead>
                  <tbody>
                    {session.closed.map((t) => (
                      <tr key={t.id} className="border-t border-line">
                        <td className={`td py-1.5 font-medium ${t.side === 'long' ? 'text-pos' : 'text-neg'}`}>{t.side === 'long' ? 'Buy' : 'Sell'}</td>
                        <td className="td py-1.5">{t.quantity}</td>
                        <td className="td py-1.5">{fmt.price(t.entry_price)}</td>
                        <td className="td py-1.5">{fmt.price(t.exit_price)}</td>
                        <td className="td py-1.5 text-muted">{zonedLabel(Date.parse(t.open_time) / 1000, zone)}</td>
                        <td className="td py-1.5 text-muted">{zonedLabel(Date.parse(t.close_time) / 1000, zone)}</td>
                        <td className={`td py-1.5 font-medium ${tone(t.net_pnl)}`}>{fmt.money(t.net_pnl)}</td>
                        <td className="td py-1.5">{fmt.r(t.realized_r)}</td>
                        <td className="td py-1.5"><a className="text-xs text-accent" href={`/trades/${t.id}`} target="_blank" rel="noreferrer" title="開新分頁：勾規則、寫筆記">Journal ↗</a></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ))}
            </div>
          </div>
        </div>

        {/* 右：下單／場次資訊 */}
        <aside className="relative flex shrink-0 flex-col border-l border-line bg-panel" style={{ width: asideW }}>
          <div className="absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize touch-none hover:bg-accent/30" onPointerDown={resizeAside} title="拖曳調整寬度" aria-hidden />
          <div className="flex items-stretch border-b border-line text-sm" role="tablist">
            {([['order', '下單'], ['details', '資訊'], ['notes', '筆記'], ['strategy', '策略']] as const).filter(([k]) => !popped || (k !== 'notes' && k !== 'strategy')).map(([k, label]) => (
              <button key={k} role="tab" aria-selected={panel === k} onClick={() => setPanel(k)} className={`flex-1 py-2 ${panel === k ? 'border-b-2 border-accent text-ink' : 'text-muted hover:text-ink'}`}>{label}</button>
            ))}
            {(panel === 'notes' || panel === 'strategy') && (
              <button className="px-2 text-muted hover:text-ink" title="拉出來變浮動視窗" aria-label="Pop out notes" onClick={() => popOut(panel)}>⧉</button>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            {panel === 'notes' || panel === 'strategy' ? <NotesSlot node={notes.node} />
              : panel === 'order' ? <OrderPanel symbol={session.symbol} price={price} mult={mult} onSubmit={submit} disabled={busy} /> : (
              <dl className="space-y-0 text-sm">
                {([
                  ['Session', session.name], ['Symbol', session.symbol], ['Strategy', session.strategy_name ?? '—'],
                  ['Initial balance', fmt.money(session.start_balance, 0)], ['Current balance', fmt.money(session.start_balance + realized)],
                  ['Realized P&L', fmt.money(realized)], ['Unrealized P&L', fmt.money(floating)], ['Equity', fmt.money(session.start_balance + realized + floating)],
                  ['Closed trades', String(session.closed.length)], ['Win rate', session.closed.length ? fmt.pct(session.win_rate, 0) : '—'],
                  ['Starts', zonedLabel(startSec, zone)], ['Ends', zonedLabel(endSec, zone)],
                ] as const).map(([k, v]) => <div key={k} className="flex justify-between gap-3 border-b border-line py-2"><dt className="text-muted">{k}</dt><dd className="text-right">{v}</dd></div>)}
                {session.description && <p className="pt-3 text-xs leading-relaxed text-muted">{session.description}</p>}
                <p className="pt-3 text-xs leading-relaxed text-muted">成交用的是 1 分鐘 K 線（MT5 券商報價；較舊的時段是 Dukascopy），沒有點差和滑價。同一分鐘內停損停利都碰到時算停損。</p>
              </dl>
            )}
          </div>
        </aside>
      </div>

      {popped && (
        <FloatingNotes title={popped === 'notes' ? '場次筆記' : '策略'} onDock={dock} tabs={
          <div className="flex text-sm" role="tablist">
            {([['notes', '筆記'], ['strategy', '策略']] as const).map(([k, label]) => (
              <button key={k} role="tab" aria-selected={popped === k} onClick={() => setPopped(k)} className={`px-3 py-1.5 ${popped === k ? 'border-b-2 border-accent text-ink' : 'text-muted hover:text-ink'}`}>{label}</button>
            ))}
          </div>
        }>
          <NotesSlot node={notes.node} />
        </FloatingNotes>
      )}

      {notes.portal}

      {confirm && (
        <Modal title="往回跳？" onClose={() => setConfirm(null)} width={400} footer={<>
          <button className="btn" onClick={() => setConfirm(null)}>取消</button>
          <button className="btn-primary !bg-neg" onClick={() => { void doRewind(); }} autoFocus>刪除並往回跳</button>
        </>}>
          <div className="space-y-2 px-4 py-3 text-sm">
            <p>跳回 <b>{zonedLabel(bars[confirm.target].time, zone)}</b>，那時還沒做完的單會刪掉：</p>
            <ul className="list-disc space-y-0.5 pl-5 text-muted">
              {confirm.plan.positions > 0 && <li>持倉 {confirm.plan.positions} 筆</li>}
              {confirm.plan.orders > 0 && <li>那之後掛的單 {confirm.plan.orders} 筆</li>}
              {confirm.plan.trades > 0 && <li>那之後平倉的回測交易 {confirm.plan.trades} 筆（會從交易紀錄刪掉，那幾筆寫的筆記也會一起刪）</li>}
            </ul>
            <p className="text-xs text-muted">刪掉的沒辦法復原。</p>
          </div>
        </Modal>
      )}

      {toast && <div className={`pointer-events-none fixed left-1/2 top-14 z-40 -translate-x-1/2 rounded-lg border px-3 py-1.5 text-sm shadow-lg ${toast.cls}`} role="status">{toast.text}</div>}
    </div>
  );
}

/** 表格裡可以直接改的價格欄：按 Enter 或移開游標才送出；清空 = 拿掉 */
function PriceInput({ value, onCommit, label }: { value: number | null; onCommit: (v: number | null) => void; label: string }) {
  return (
    <input key={String(value)} type="number" step="any" defaultValue={value ?? ''} aria-label={label} placeholder="—"
      className="w-24 rounded border border-line bg-panel2 px-1.5 py-0.5 text-right"
      onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
      onBlur={(e) => { const v = e.target.value === '' ? null : Number(e.target.value); if (v !== value) { onCommit(v); e.target.value = value == null ? '' : String(value); } }} />
  );
}

// ---------- 下單面板 ----------

function OrderPanel({ symbol, price, mult, onSubmit, disabled }: { symbol: string; price: number; mult: number; onSubmit: (o: OrderInput) => string | null; disabled: boolean }) {
  const [side, setSide] = useState<Side>('long');
  const [type, setType] = useState<OrderInput['type']>('market');
  const [qty, setQty] = useState('0.05');
  const [useRisk, setUseRisk] = useState(false);
  const [risk, setRisk] = useState('50');
  const [px, setPx] = useState('');
  const [slMode, setSlMode] = useState<'price' | 'points'>('points');
  const [tpMode, setTpMode] = useState<'price' | 'points'>('points');
  const [sl, setSl] = useState('10');
  const [tp, setTp] = useState('10');
  const [error, setError] = useState('');

  const d = side === 'long' ? 1 : -1;
  const ref = type === 'market' ? price : Number(px);
  const level = (mode: 'price' | 'points', v: string, sign: number) => (v.trim() === '' || !Number.isFinite(Number(v)) ? null : mode === 'price' ? Number(v) : Math.round((ref + sign * Number(v)) * 1000) / 1000);
  const slP = level(slMode, sl, -d);
  const tpP = level(tpMode, tp, d);
  const qtyN = useRisk ? (slP != null && ref > 0 ? Math.round(sizeForRisk(Number(risk), ref, slP, mult) * 100) / 100 : 0) : Number(qty);
  const riskAmt = slP != null && ref > 0 ? Math.abs(ref - slP) * qtyN * mult : null;
  const rewardAmt = tpP != null && ref > 0 ? Math.abs(tpP - ref) * qtyN * mult : null;
  const go = () => setError(onSubmit({ side, type, qty: qtyN, price: ref, sl: slP, tp: tpP }) ?? '');
  const seg = (on: boolean) => `flex-1 py-1.5 text-sm ${on ? 'border-b-2 border-accent text-ink' : 'text-muted hover:text-ink'}`;
  const modeSel = (v: 'price' | 'points', set: (m: 'price' | 'points') => void, label: string) => (
    <select className="field w-24 py-1 text-xs" value={v} onChange={(e) => set(e.target.value as 'price' | 'points')} aria-label={label}>
      <option value="points">Points</option>
      <option value="price">Price</option>
    </select>
  );
  const lab = 'mb-1 block text-xs text-muted';

  return (
    <div className="space-y-3">
      <div className="flex overflow-hidden rounded-lg border border-line">
        <button className={`flex-1 py-2 text-sm font-semibold ${side === 'long' ? 'bg-pos text-white' : 'bg-panel2 text-muted'}`} aria-pressed={side === 'long'} onClick={() => setSide('long')}>BUY</button>
        <button className={`flex-1 py-2 text-sm font-semibold ${side === 'short' ? 'bg-neg text-white' : 'bg-panel2 text-muted'}`} aria-pressed={side === 'short'} onClick={() => setSide('short')}>SELL</button>
      </div>
      <div className="flex border-b border-line" role="tablist" aria-label="Order type">
        {(['market', 'limit', 'stop'] as const).map((t) => <button key={t} role="tab" aria-selected={type === t} className={`${seg(type === t)} capitalize`} onClick={() => { setType(t); if (t !== 'market' && !px) setPx(String(price)); }}>{t}</button>)}
      </div>

      {type === 'market' ? (
        <div><span className={lab}>Market price</span><div className="field bg-panel text-muted" data-testid="market-price">{fmt.price(price)}</div></div>
      ) : (
        <div>
          <label className={lab} htmlFor="op-px">{type === 'limit' ? 'Limit price' : 'Stop price'}　<span className="opacity-70">現價 {fmt.price(price)}</span></label>
          <input id="op-px" type="number" step="any" className="field w-full" value={px} onChange={(e) => setPx(e.target.value)} />
        </div>
      )}

      <label className="flex cursor-pointer items-center gap-2 text-sm">
        <input type="checkbox" aria-label="Calculate position size" className="h-4 w-4 accent-[var(--color-accent)]" checked={useRisk} onChange={(e) => setUseRisk(e.target.checked)} />
        Calculate position size
      </label>
      {useRisk ? (
        <div>
          <label className={lab} htmlFor="op-risk">Risk ($)　<span className="opacity-70">→ 依停損距離算出 {qtyN || 0} 手</span></label>
          <input id="op-risk" type="number" step="any" min="0" className="field w-full" value={risk} onChange={(e) => setRisk(e.target.value)} />
        </div>
      ) : (
        <div>
          <label className={lab} htmlFor="op-qty">Position size (lots)</label>
          <input id="op-qty" type="number" step="0.01" min="0" className="field w-full" value={qty} onChange={(e) => setQty(e.target.value)} />
        </div>
      )}

      <div>
        <label className={lab} htmlFor="op-tp">Profit target　{tpP != null && <span className="text-pos">{fmt.price(tpP)}</span>}</label>
        <div className="flex gap-2">{modeSel(tpMode, setTpMode, 'Profit target type')}<input id="op-tp" aria-label="Profit target value" type="number" step="any" className="field min-w-0 flex-1" value={tp} onChange={(e) => setTp(e.target.value)} placeholder="不設" /></div>
      </div>
      <div>
        <label className={lab} htmlFor="op-sl">Stop loss　{slP != null && <span className="text-neg">{fmt.price(slP)}</span>}</label>
        <div className="flex gap-2">{modeSel(slMode, setSlMode, 'Stop loss type')}<input id="op-sl" aria-label="Stop loss value" type="number" step="any" className="field min-w-0 flex-1" value={sl} onChange={(e) => setSl(e.target.value)} placeholder="不設" /></div>
      </div>

      <dl className="rounded-lg border border-line p-2.5 text-sm">
        <div className="flex justify-between"><dt className="text-pos">Reward</dt><dd>{rewardAmt == null ? '—' : fmt.money(rewardAmt)}</dd></div>
        <div className="flex justify-between"><dt className="text-neg">Risk</dt><dd>{riskAmt == null ? '—' : fmt.money(riskAmt)}</dd></div>
        <div className="flex justify-between text-muted"><dt>R:R</dt><dd>{riskAmt && rewardAmt != null ? fmt.num(rewardAmt / riskAmt) : '—'}</dd></div>
      </dl>

      {error && <div className="rounded-lg border border-neg/50 bg-neg-soft px-2.5 py-2 text-xs text-neg" role="alert">{error}</div>}
      <button className={`w-full rounded-lg py-2.5 text-sm font-semibold text-white disabled:opacity-50 ${side === 'long' ? 'bg-pos' : 'bg-neg'}`} disabled={disabled} onClick={go}>
        {side === 'long' ? 'Buy' : 'Sell'} {qtyN || 0} {symbol}{type !== 'market' ? ` (${type})` : ''}
      </button>
    </div>
  );
}

// ---------- 圖表 ----------

type ChartProps = {
  bars: Bar[]; idx: number; tf: number; offset: number; store: DrawingStore; sim: Sim; closed: Trade[]; price: number; mult: number;
  zone: string; account: number; picking: boolean; onPick: (sec: number) => void;
  onStops: (id: number, patch: { sl?: number | null; tp?: number | null }) => void;
  onOrderPrice: (id: number, price: number) => void; onClose: (id: number) => void; onCancel: (id: number) => void;
};

function ReplayChart({ bars, idx, tf, offset, store, sim, closed, price, mult, zone, account, picking, onPick, onStops, onOrderPrice, onClose, onCancel }: ChartProps) {
  const box = useRef<HTMLDivElement>(null);
  const style = useChartStyle();
  const styleRef = useRef(style);
  styleRef.current = style;
  const [ctx, setCtx] = useState<ChartCtx | null>(null);
  const [candles, setCandles] = useState<Bar[]>([]);
  const agg = useRef<Bar[]>([]);
  const synced = useRef({ idx: -1, tf: 0 });
  const markers = useRef<{ setMarkers: (m: SeriesMarker<Time>[]) => void } | null>(null);

  // 圖表只建一次；之後每走一步只更新最後一根 K 線
  useEffect(() => {
    if (!box.current) return;
    const st = styleRef.current;
    const chart = createChart(box.current, {
      ...chartOptions(st),
      autoSize: true,
      timeScale: { borderColor: st.scaleBorder, timeVisible: true, secondsVisible: false, rightOffset: 8 },
      crosshair: { ...chartOptions(st).crosshair, mode: 0 },
    });
    const series = chart.addSeries(CandlestickSeries, candleOptions(st));
    markers.current = createSeriesMarkers(series, []);
    synced.current = { idx: -1, tf: 0 };
    const alive = { current: true };
    setCtx({ chart, series, candles: [], alive });
    return () => { alive.current = false; markers.current = null; setCtx(null); chart.remove(); };
  }, []);

  useEffect(() => {
    if (!ctx || !ctx.alive.current) return;
    const { chart, series } = ctx;
    const size = tf * 60;
    const lwc = (c: Bar) => ({ time: (c.time + offset) as UTCTimestamp, open: c.open, high: c.high, low: c.low, close: c.close });
    const s = synced.current;
    if (s.tf === tf && s.idx >= 0 && idx > s.idx && idx - s.idx <= 400) {
      const a = agg.current;
      for (let i = s.idx + 1; i <= idx; i++) {
        const c = bars[i];
        const bucket = Math.floor(c.time / size) * size;
        let last = a[a.length - 1];
        if (!last || last.time !== bucket) { last = { time: bucket, open: c.open, high: c.high, low: c.low, close: c.close }; a.push(last); }
        else { last.high = Math.max(last.high, c.high); last.low = Math.min(last.low, c.low); last.close = c.close; }
        series.update(lwc(last));
      }
    } else {
      // 換週期、往回退、跳很遠：整張重算
      agg.current = aggregate(bars, idx + 1, tf);
      series.setData(agg.current.map(lwc));
      if (s.tf !== tf) {
        const n = agg.current.length;
        chart.timeScale().setVisibleLogicalRange({ from: (n - 140) as Logical, to: (n + 12) as Logical });
      }
    }
    synced.current = { idx, tf };
    setCandles(agg.current.slice());
  }, [ctx, bars, idx, tf, offset]);

  // 圖表設定改了：直接套到現有的圖上
  useEffect(() => {
    if (!ctx || !ctx.alive.current) return;
    ctx.chart.applyOptions(chartOptions(style));
    ctx.series.applyOptions(candleOptions(style));
  }, [ctx, style]);

  // 進出場箭頭
  useEffect(() => {
    if (!ctx || !markers.current) return;
    const size = tf * 60;
    const list: SeriesMarker<Time>[] = [];
    const add = (sec: number, buy: boolean, text: string) => list.push({
      time: (Math.floor(sec / size) * size + offset) as UTCTimestamp, position: buy ? 'belowBar' : 'aboveBar',
      shape: buy ? 'arrowUp' : 'arrowDown', color: buy ? style.upBody : style.downBody, text,
    });
    for (const t of closed) {
      add(Date.parse(t.open_time) / 1000, t.side === 'long', '');
      add(Date.parse(t.close_time) / 1000, t.side !== 'long', fmt.money(t.net_pnl));
    }
    for (const p of sim.positions) add(p.entryTime, p.side === 'long', String(p.qty));
    list.sort((a, b) => (a.time as number) - (b.time as number));
    markers.current.setMarkers(list);
  }, [ctx, tf, offset, closed, sim.positions, style]);

  return (
    <div className="relative min-w-0 flex-1">
      <div ref={box} className="absolute inset-0" />
      {ctx && box.current && (
        <>
          <TradeLines ctx={ctx} host={box.current} sim={sim} price={price} mult={mult} onStops={onStops} onOrderPrice={onOrderPrice} onClose={onClose} onCancel={onCancel} />
          <DrawingLayer ctx={ctx} step={tf * 60} store={store} host={box.current} candles={candles} zone={zone} mult={mult} account={account} />
          {picking && <BarPicker ctx={ctx} host={box.current} candles={candles} step={tf * 60} zone={zone} onPick={onPick} />}
        </>
      )}
    </div>
  );
}

// ---------- 圖上的部位線與掛單線（可以拖標籤改價） ----------

function TradeLines({ ctx, host, sim, price, mult, onStops, onOrderPrice, onClose, onCancel }: Omit<ChartProps, 'bars' | 'idx' | 'tf' | 'offset' | 'store' | 'closed' | 'zone' | 'account' | 'picking' | 'onPick'> & { ctx: ChartCtx; host: HTMLElement }) {
  useChartView(ctx, host);
  const root = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ key: string; price: number } | null>(null);
  if (!ctx.alive.current) return null;
  const ts = ctx.chart.timeScale();
  const W = ts.width();
  const H = Math.max(host.clientHeight - ts.height(), 0);

  const startDrag = (e: RPointerEvent, key: string, commit: (p: number) => void) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const top = root.current!.getBoundingClientRect().top;
    let last: number | null = null;
    const onMove = (ev: PointerEvent) => {
      const p = ctx.alive.current ? ctx.series.coordinateToPrice(ev.clientY - top) : null;
      if (p == null) return;
      last = Math.round(p * 100) / 100;
      setDrag({ key, price: last });
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setDrag(null);
      if (last != null) commit(last);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const line = (key: string, at: number, label: (p: number) => string, color: string, dashed: boolean, onX: (() => void) | null, xLabel: string, commit: ((p: number) => void) | null) => {
    const shown = drag?.key === key ? drag.price : at;
    const y = ctx.series.priceToCoordinate(shown);
    if (y == null || y < -12 || y > H + 12) return null;
    return (
      <div key={key} className="absolute left-0" style={{ top: y, width: W }}>
        <div className="absolute inset-x-0 border-t" style={{ borderColor: color, borderTopStyle: dashed ? 'dashed' : 'solid', opacity: 0.9 }} />
        <div className="pointer-events-auto absolute left-2 flex -translate-y-1/2 items-center overflow-hidden rounded border bg-panel text-[11px] leading-none"
          style={{ borderColor: color, color, cursor: commit ? 'ns-resize' : 'default' }} data-line={key}
          onPointerDown={commit ? (e) => startDrag(e, key, commit) : undefined} title={commit ? '上下拖曳改價' : undefined}>
          <span className="px-1.5 py-1">{label(shown)}</span>
          {onX && <button className="border-l px-1.5 py-1 hover:bg-panel2" style={{ borderColor: color }} aria-label={xLabel} title={xLabel} onPointerDown={(e) => e.stopPropagation()} onClick={onX}>✕</button>}
        </div>
      </div>
    );
  };

  return (
    <div ref={root} className="pointer-events-none absolute left-0 top-0 z-10 overflow-hidden" style={{ width: W, height: H }} data-testid="trade-lines">
      {sim.positions.flatMap((p) => {
        const at = (x: number) => fmt.money(pnl(p.side, p.entry, x, p.qty, mult));
        return [
          line(`p${p.id}`, p.entry, () => `${p.side === 'long' ? 'LONG' : 'SHORT'} ${p.qty} @ ${fmt.price(p.entry)} · ${at(price)}`, GREY, false, () => onClose(p.id), `Close position ${p.id}`, null),
          p.sl != null && line(`p${p.id}sl`, p.sl, (x) => `SL ${fmt.price(x)} · ${at(x)}`, DOWN, true, () => onStops(p.id, { sl: null }), `Remove stop loss of position ${p.id}`, (x) => onStops(p.id, { sl: x })),
          p.tp != null && line(`p${p.id}tp`, p.tp, (x) => `TP ${fmt.price(x)} · ${at(x)}`, UP, true, () => onStops(p.id, { tp: null }), `Remove profit target of position ${p.id}`, (x) => onStops(p.id, { tp: x })),
        ];
      })}
      {sim.orders.map((o) => line(`o${o.id}`, o.price, (x) => `${o.side === 'long' ? 'BUY' : 'SELL'} ${o.type.toUpperCase()} ${o.qty} @ ${fmt.price(x)}`, BLUE, true, () => onCancel(o.id), `Cancel order ${o.id}`, (x) => onOrderPrice(o.id, x)))}
    </div>
  );
}

// ---------- 選 K 棒跳轉（像 TradingView 回放的 Select bar） ----------

/** 蓋在圖上的一層：游標變成一條垂直線，點哪根 K 線就跳到那根收完的時間；點最右邊空白處就往後跳 */
function BarPicker({ ctx, host, candles, step, zone, onPick }: { ctx: ChartCtx; host: HTMLElement; candles: Bar[]; step: number; zone: string; onPick: (sec: number) => void }) {
  useChartView(ctx, host);
  const [x, setX] = useState<number | null>(null);
  const times = useMemo(() => candles.map((c) => c.time), [candles]);
  if (!ctx.alive.current) return null;
  const ts = ctx.chart.timeScale();
  const W = ts.width();
  const H = Math.max(host.clientHeight - ts.height(), 0);
  // 滑鼠位置 → 那根 K 線的開始時間（超出現有 K 線就用週期往外推）
  const timeAt = (px: number) => logicalToTime(times, step, Math.round(ts.coordinateToLogical(px) ?? 0), true);
  // 跳到「那根 K 線走完」的時間，所以要加上一根的長度再退 1 分鐘
  const target = (px: number) => timeAt(px) + step - 60;
  const snapX = (px: number) => ts.logicalToCoordinate(Math.round(ts.coordinateToLogical(px) ?? 0) as Logical) ?? px;
  return (
    <div className="absolute left-0 top-0 z-20" style={{ width: W, height: H, cursor: 'col-resize' }} data-testid="bar-picker"
      onPointerMove={(e) => setX(e.clientX - e.currentTarget.getBoundingClientRect().left)} onPointerLeave={() => setX(null)}
      onPointerDown={(e) => { if (e.button === 0) { e.preventDefault(); onPick(target(e.clientX - e.currentTarget.getBoundingClientRect().left)); } }}>
      <div className="absolute left-1/2 top-2 -translate-x-1/2 rounded-md bg-accent px-2.5 py-1 text-xs text-white">點一根 K 線跳到那裡（往前往後都可以）　<span className="opacity-70">Esc 取消</span></div>
      {x != null && (
        <>
          <div className="pointer-events-none absolute top-0 h-full border-l-2 border-accent" style={{ left: snapX(x) }} />
          <div className="pointer-events-none absolute bottom-1 -translate-x-1/2 whitespace-nowrap rounded bg-accent px-1.5 py-0.5 text-[11px] text-white" style={{ left: snapX(x) }}>
            {zonedLabel(target(x), zone)}
          </div>
        </>
      )}
    </div>
  );
}
