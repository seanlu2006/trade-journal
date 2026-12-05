// 圖表上的畫圖工具（仿 TradingView）：分類工具列、畫圖層（疊在 K 線圖上面的 SVG）、
// 選取後的浮動設定列、完整設定視窗、存檔與復原
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent, type ReactNode } from 'react';
import type { IChartApi, ISeriesApi, Logical } from 'lightweight-charts';
import { api, fmt, zonedInput, zonedToIso } from '../api.ts';
import {
  ACCOUNT_MAX, PALETTE, POINTS_NEEDED, dashArray, fibPrices, fixPosition, formatSpan, logicalToTime, newId, positionMoney, positionOutcome, positionStats,
  snapPrice, styleOf, timeToLogical, type Dash, type Drawing, type Kind, type Pt,
} from '../drawmath.ts';
import { ColorField, Modal, Row, useChartStyle } from './ChartSettings.tsx';

export type Candle = { time: number; open: number; high: number; low: number; close: number };
export type ChartCtx = { chart: IChartApi; series: ISeriesApi<'Candlestick'>; candles: Candle[]; alive: { current: boolean } };
export type Tool = 'cursor' | 'measure' | Kind;

// 新畫的圖形預設顏色（跟 TradingView 一樣：線條藍色、方框紫色）
const DEFAULT_COLOR: Record<Kind, string> = {
  trend: '#2962ff', hline: '#2962ff', hray: '#2962ff', rect: '#9c27b0', fib: '#787b86', text: '#2962ff', long: '#787b86', short: '#787b86',
};
// 只有「樣式」欄位會被記成預設值，位置與文字內容不會
const STYLE_KEYS = ['color', 'width', 'dash', 'opacity', 'fill', 'fontSize', 'labels', 'account', 'risk', 'riskMode', 'tpColor', 'slColor'] as const;
const pickStyle = (d: Partial<Drawing>) => Object.fromEntries(STYLE_KEYS.filter((k) => d[k] !== undefined).map((k) => [k, d[k]])) as Partial<Drawing>;

// 瀏覽器裡記住的小偏好（每台裝置各自記；讀寫失敗就當沒有）
function readLocal<T>(key: string, fallback: T): T {
  try { const v = localStorage.getItem(key); return v ? (JSON.parse(v) as T) : fallback; } catch { return fallback; }
}
function writeLocal(key: string, v: unknown) {
  try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* 無痕模式等情況存不了，沒關係 */ }
}

// ---------- 狀態：畫了什麼、選了哪個工具、復原／重做、自動存檔 ----------

/** path = 存取這張圖的畫圖資料的 API 路徑，例如 /trades/114/drawings */
export function useDrawingStore(path: string) {
  const [drawings, setDrawings] = useState<Drawing[]>([]);
  const [tool, setToolState] = useState<Tool>('cursor');
  const [selected, setSelected] = useState<string | null>(null);
  const [hidden, setHidden] = useState(false);
  const [magnet, setMagnet] = useState(true);
  const [editing, setEditing] = useState<string | null>(null); // 開著設定視窗的圖形
  const [defaults, setDefaultsState] = useState<Partial<Record<Kind, Partial<Drawing>>>>(() => readLocal('tj.drawDefaults', {}));
  const [lastInGroup, setLastInGroup] = useState<Record<string, Tool>>(() => readLocal('tj.drawGroups', {}));
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [, bump] = useState(0);
  const past = useRef<Drawing[][]>([]);
  const future = useRef<Drawing[][]>([]);
  const cur = useRef<Drawing[]>([]);
  cur.current = drawings;
  const pending = useRef<{ path: string; list: Drawing[] } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    const p = pending.current;
    if (!p) return;
    pending.current = null;
    api(p.path, { method: 'PUT', json: p.list }).then(() => setStatus('saved')).catch(() => setStatus('error'));
  }, []);

  // 換到另一筆交易：先把還沒存的送出去，再讀新的
  useEffect(() => {
    let alive = true;
    past.current = []; future.current = [];
    setDrawings([]); setSelected(null); setEditing(null); setToolState('cursor'); setStatus('idle');
    api<Drawing[]>(path).then((d) => { if (alive) setDrawings(d); }).catch(() => { if (alive) setStatus('error'); });
    return () => { alive = false; flush(); };
  }, [path, flush]);

  const persist = (list: Drawing[]) => {
    pending.current = { path, list };
    setStatus('saving');
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(flush, 400);
  };
  /** 確定的變更：記進復原紀錄並存檔。from = 變更前的樣子（拖曳、設定視窗用） */
  const commit = (next: Drawing[], from: Drawing[] = cur.current) => {
    past.current.push(from);
    if (past.current.length > 100) past.current.shift();
    future.current = [];
    setDrawings(next);
    persist(next);
    bump((n) => n + 1);
  };
  /** 拖曳途中、設定視窗預覽的即時畫面：不記復原、不存檔 */
  const preview = (next: Drawing[]) => setDrawings(next);
  /** 改一個圖形的部分欄位 */
  const update = (id: string, patch: Partial<Drawing>) => commit(cur.current.map((d) => (d.id === id ? { ...d, ...patch } : d)));
  const remove = (id: string) => { commit(cur.current.filter((d) => d.id !== id)); setSelected(null); };
  const undo = () => {
    const prev = past.current.pop();
    if (!prev) return;
    future.current.push(cur.current);
    setDrawings(prev); setSelected(null); persist(prev); bump((n) => n + 1);
  };
  const redo = () => {
    const next = future.current.pop();
    if (!next) return;
    past.current.push(cur.current);
    setDrawings(next); setSelected(null); persist(next); bump((n) => n + 1);
  };
  /** 這種圖形之後新畫的，都用這套樣式（像 TradingView：改過的顏色、線寬會被記住） */
  const rememberStyle = (kind: Kind, patch: Partial<Drawing>) => {
    setDefaultsState((cur) => {
      const next = { ...cur, [kind]: { ...cur[kind], ...pickStyle(patch) } };
      writeLocal('tj.drawDefaults', next);
      return next;
    });
  };
  const setTool = (t: Tool) => {
    setToolState(t);
    const g = groupOf(t);
    if (g && g.tools.length > 1) {
      setLastInGroup((cur) => { const next = { ...cur, [g.id]: t }; writeLocal('tj.drawGroups', next); return next; });
    }
  };

  return {
    drawings, tool, setTool, selected, setSelected, hidden, setHidden, magnet, setMagnet, status, editing, setEditing,
    defaults, rememberStyle, lastInGroup,
    commit, preview, update, remove, undo, redo, canUndo: past.current.length > 0, canRedo: future.current.length > 0,
  };
}
export type DrawingStore = ReturnType<typeof useDrawingStore>;

// ---------- 工具列（像 TradingView 一樣分組，每組記住上次用的工具） ----------

const ICONS: Record<string, ReactNode> = {
  cursor: <path d="M3.5 2l9 5.2-4 1.1L6.6 13z" />,
  trend: <><path d="M3.5 12.5l9-9" /><circle cx="3" cy="13" r="1.4" /><circle cx="13" cy="3" r="1.4" /></>,
  hline: <><path d="M1 8h14" /><circle cx="8" cy="8" r="1.5" fill="currentColor" /></>,
  hray: <><circle cx="3" cy="8" r="1.5" /><path d="M4.5 8H15" /></>,
  rect: <rect x="2.5" y="4" width="11" height="8" rx="0.5" />,
  fib: <path d="M2 3h12M2 6.5h12M2 10h12M2 13h12" />,
  long: <><path d="M2.5 2.5h11v5h-11z" fill="currentColor" fillOpacity="0.25" /><path d="M2.5 7.5h11M2.5 7.5v6h11v-6" /></>,
  short: <><path d="M2.5 8.5h11v5h-11z" fill="currentColor" fillOpacity="0.25" /><path d="M2.5 8.5h11M2.5 8.5v-6h11v6" /></>,
  text: <path d="M3 3.5h10M8 3.5V13" />,
  measure: <path d="M2 11l9-9 3 3-9 9zM5.5 7.5L7 9M8 5l1.5 1.5" />,
  magnet: <path d="M4 2v6a4 4 0 008 0V2M4 5h0M2.5 2h3M10.5 2h3" />,
  eye: <><path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z" /><circle cx="8" cy="8" r="2" /></>,
  eyeOff: <><path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z" /><path d="M2.5 2.5l11 11" /></>,
  undo: <path d="M5 3.5L2 6.5l3 3M2 6.5h7a3.5 3.5 0 010 7H7" />,
  redo: <path d="M11 3.5l3 3-3 3M14 6.5H7a3.5 3.5 0 000 7h2" />,
  trash: <path d="M3 4.5h10M6 4.5V2.5h4v2M4.5 4.5l.5 9h6l.5-9" />,
  gear: <><circle cx="8" cy="8" r="2.2" /><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4" /></>,
  lock: <><rect x="3.5" y="7" width="9" height="6.5" rx="1" /><path d="M5.5 7V5a2.5 2.5 0 015 0v2" /></>,
  unlock: <><rect x="3.5" y="7" width="9" height="6.5" rx="1" /><path d="M5.5 7V5a2.5 2.5 0 014.8-1" /></>,
};
export const Icon = ({ name }: { name: string }) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{ICONS[name]}</svg>
);

const NAMES: Record<Tool, string> = {
  cursor: '游標', trend: '趨勢線', hline: '水平線', hray: '水平射線', rect: '矩形', fib: '斐波那契回撤',
  long: '多單部位', short: '空單部位', text: '文字', measure: '量尺',
};
// 快捷鍵（跟 TradingView 一樣用 Alt／Option）
const HOTKEYS: Partial<Record<Tool, [string, string]>> = {
  trend: ['KeyT', '⌥T'], hline: ['KeyH', '⌥H'], hray: ['KeyJ', '⌥J'], fib: ['KeyF', '⌥F'], rect: ['KeyR', '⌥R'],
};
type Group = { id: string; name: string; tools: Tool[] };
const GROUPS: Group[] = [
  { id: 'cursor', name: '游標', tools: ['cursor'] },
  { id: 'lines', name: '線條', tools: ['trend', 'hline', 'hray'] },
  { id: 'fib', name: '斐波那契', tools: ['fib'] },
  { id: 'shapes', name: '形狀', tools: ['rect'] },
  { id: 'forecast', name: '預測與量測', tools: ['long', 'short'] },
  { id: 'text', name: '文字', tools: ['text'] },
  { id: 'measure', name: '量尺', tools: ['measure'] },
];
function groupOf(t: Tool) { return GROUPS.find((g) => g.tools.includes(t)); }

const tip = (t: Tool) => `${NAMES[t]}${HOTKEYS[t] ? `（${HOTKEYS[t]![1]}）` : ''}`;

export function DrawToolbar({ store }: { store: DrawingStore }) {
  const [menu, setMenu] = useState<{ group: Group; top: number; left: number } | null>(null);
  useEffect(() => {
    if (!menu) return;
    const close = (e: PointerEvent) => { if (!(e.target as HTMLElement).closest('[data-flyout]')) setMenu(null); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(null); };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', esc);
    return () => { window.removeEventListener('pointerdown', close); window.removeEventListener('keydown', esc); };
  }, [menu]);

  const btn = (key: string, icon: string, title: string, onClick: () => void, active = false, disabled = false) => (
    <button key={key} title={title} aria-label={title} aria-pressed={active} disabled={disabled} onClick={onClick}
      className={`grid h-8 w-8 place-items-center rounded-md disabled:opacity-40 ${active ? 'bg-accent text-white' : 'text-muted hover:bg-panel2 hover:text-ink'}`}>
      <Icon name={icon} />
    </button>
  );
  const open = (g: Group, el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    setMenu(menu?.group.id === g.id ? null : { group: g, top: r.top, left: r.right + 6 });
  };

  return (
    <div className="flex w-11 shrink-0 flex-col items-center gap-0.5 overflow-y-auto border-r border-line py-1.5" role="toolbar" aria-label="Drawing tools">
      {GROUPS.map((g) => {
        const shown = g.tools.includes(store.lastInGroup[g.id]) ? store.lastInGroup[g.id] : g.tools[0];
        const active = g.tools.includes(store.tool);
        const current = active ? store.tool : shown;
        return (
          <div key={g.id} className="group relative flex w-full justify-center">
            {btn(g.id, current, tip(current), () => store.setTool(store.tool === current ? 'cursor' : current), active)}
            {g.tools.length > 1 && (
              <button data-flyout aria-label={`${g.name}：更多工具`} title={`${g.name}：更多工具`} aria-expanded={menu?.group.id === g.id}
                onClick={(e) => open(g, e.currentTarget.parentElement!)}
                className="absolute right-0 top-0 grid h-8 w-2.5 place-items-center rounded-r text-muted opacity-60 hover:bg-panel2 hover:text-ink group-hover:opacity-100">
                <svg width="5" height="8" viewBox="0 0 5 8" fill="currentColor" aria-hidden><path d="M0 0l5 4-5 4z" /></svg>
              </button>
            )}
          </div>
        );
      })}
      <div className="my-1 h-px w-6 bg-line" />
      {btn('magnet', 'magnet', '磁吸：錨點自動貼到 K 線的開高低收', () => store.setMagnet(!store.magnet), store.magnet)}
      {btn('hide', store.hidden ? 'eyeOff' : 'eye', store.hidden ? '顯示畫的東西' : '暫時隱藏畫的東西', () => store.setHidden(!store.hidden), store.hidden)}
      {btn('undo', 'undo', '復原（⌘Z）', store.undo, false, !store.canUndo)}
      {btn('redo', 'redo', '重做（⇧⌘Z）', store.redo, false, !store.canRedo)}
      {btn('clear', 'trash', '全部清除', () => {
        if (store.drawings.length && window.confirm(`清除這張圖上的 ${store.drawings.length} 個標註？（可以用復原救回來）`)) { store.commit([]); store.setSelected(null); }
      }, false, store.drawings.length === 0)}

      {menu && (
        <div data-flyout role="menu" aria-label={menu.group.name} className="fixed z-50 min-w-44 rounded-lg border border-line bg-panel2 py-1 shadow-2xl" style={{ top: menu.top, left: menu.left }}>
          <div className="px-3 pb-1 pt-0.5 text-[11px] uppercase tracking-wide text-muted">{menu.group.name}</div>
          {menu.group.tools.map((t) => (
            <button key={t} role="menuitem" onClick={() => { store.setTool(t); setMenu(null); }}
              className={`flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-sm hover:bg-panel ${store.tool === t ? 'text-accent' : 'text-ink'}`}>
              <Icon name={t} />
              <span className="flex-1">{NAMES[t]}</span>
              {HOTKEYS[t] && <span className="text-xs text-muted">{HOTKEYS[t]![1]}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------- 畫圖層 ----------

/** 圖表被平移、縮放、改大小時沒有統一的事件，所以每一幀比對一次「畫面指紋」，變了就讓元件重畫 */
export function useChartView(ctx: ChartCtx, host: HTMLElement) {
  const [, setView] = useState(0);
  const { chart, series } = ctx;
  useEffect(() => {
    let raf = 0;
    let last = '';
    const tick = () => {
      if (ctx.alive.current) {
        try {
          const ts = chart.timeScale();
          const sig = [ts.logicalToCoordinate(0 as Logical), ts.logicalToCoordinate(50 as Logical), series.coordinateToPrice(0), series.coordinateToPrice(200), ts.width(), host.clientHeight - ts.height()].join('|');
          if (sig !== last) { last = sig; setView((v) => v + 1); }
        } catch { /* 圖表正在重建，下一幀再試 */ }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [chart, series, host, ctx]);
}

// p0／p1 = 兩個錨點；部位工具另外有 tp（目標價）、stop（停損價）、right（右邊界）
type DragMode = 'move' | 'p0' | 'p1' | 'tp' | 'stop' | 'right';
type Drag = { id: string; mode: DragMode; sx: number; sy: number; orig: Drawing; before: Drawing[]; moved: boolean; last: Drawing[] | null };

type LayerProps = {
  ctx: ChartCtx; step: number; store: DrawingStore; host: HTMLElement; candles?: Candle[];
  zone?: string;     // 設定視窗裡的時間用哪個時區顯示
  mult?: number;     // 一手的合約大小（部位工具算金額用）
  account?: number;  // 部位工具預設的帳戶大小
};

export function DrawingLayer({ ctx, step, store, host, candles: liveCandles, zone = 'UTC', mult = 1, account = 10000 }: LayerProps) {
  const { chart, series } = ctx;
  const candles = liveCandles ?? ctx.candles;
  const svgRef = useRef<SVGSVGElement>(null);
  const [mouse, setMouse] = useState<{ x: number; y: number } | null>(null);
  const [draft, setDraft] = useState<Pt[]>([]);
  const [measure, setMeasure] = useState<{ a: Pt; b: Pt | null } | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const times = useMemo(() => candles.map((c) => c.time), [candles]);
  const drag = useRef<Drag | null>(null);
  const { tool } = store;
  const BG = useChartStyle().background;

  useChartView(ctx, host);

  // 換工具時清掉畫到一半的東西
  useEffect(() => {
    setDraft([]);
    if (tool !== 'cursor' && tool !== 'measure') setMeasure(null);
  }, [tool]);

  // 點圖表空白處：取消選取、收掉量尺
  const setSelected = store.setSelected;
  useEffect(() => {
    const onClick = () => { setSelected(null); setMeasure((m) => (m?.b ? null : m)); };
    chart.subscribeClick(onClick);
    return () => { if (ctx.alive.current) chart.unsubscribeClick(onClick); };
  }, [chart, ctx, setSelected]);

  // 座標換算（每次重畫都用圖表當下的狀態算）
  const ts = ctx.alive.current ? chart.timeScale() : null;
  const W = ts ? ts.width() : 0;
  const H = ts ? Math.max(host.clientHeight - ts.height(), 0) : 0;
  const X = (t: number) => ts?.logicalToCoordinate(timeToLogical(times, step, t) as Logical) ?? -1e5;
  const Y = (p: number) => (ctx.alive.current ? series.priceToCoordinate(p) : null) ?? -1e5;
  const P = (y: number) => (ctx.alive.current ? series.coordinateToPrice(y) : null) ?? 0;
  const L = (x: number) => ts?.coordinateToLogical(x) ?? 0;
  const toPt = (x: number, y: number, magnet: boolean): Pt => {
    const logical = L(x);
    let p = P(y);
    if (magnet) p = snapPrice(candles[Math.round(logical)], p, Math.abs(P(y) - P(y + 10)));
    return { t: logicalToTime(times, step, logical, true), p };
  };
  const local = (e: { clientX: number; clientY: number }) => {
    const r = svgRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  // 拖曳的事件掛在 window 上，會晚於這次渲染才觸發，所以把最新的函式放進 ref 給它用
  const live = useRef({ X, Y, P, toPt, store, local, step });
  live.current = { X, Y, P, toPt, store, local, step };

  // 鍵盤：Esc 取消、Delete 刪除、⌘Z 復原、⇧⌘Z 重做、⌥＋字母選工具
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, select, [role=dialog]') || document.querySelector('[aria-modal]')) return;
      const s = live.current.store;
      if (s.editing) return;
      if (e.key === 'Escape') {
        if (s.tool !== 'cursor') s.setTool('cursor'); else s.setSelected(null);
        setDraft([]); setMeasure(null);
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && s.selected) {
        e.preventDefault();
        s.remove(s.selected);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) s.redo(); else s.undo();
      } else if (e.altKey && !e.metaKey && !e.ctrlKey) {
        const hit = (Object.entries(HOTKEYS) as [Tool, [string, string]][]).find(([, [code]]) => code === e.code);
        if (hit) { e.preventDefault(); s.setTool(hit[0]); }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (!ts || W <= 0 || H <= 0) return null;

  // ----- 放置新圖形 -----
  const place = (m: { x: number; y: number }) => {
    const pt = toPt(m.x, m.y, store.magnet);
    if (tool === 'measure') {
      if (!measure || measure.b) setMeasure({ a: pt, b: null });
      else { setMeasure({ a: measure.a, b: pt }); store.setTool('cursor'); }
      return;
    }
    if (tool === 'cursor') return;
    const kind: Kind = tool;
    const pts = [...draft, pt];
    if (pts.length < POINTS_NEEDED[kind]) { setDraft(pts); return; }
    const d: Drawing = { color: DEFAULT_COLOR[kind], ...store.defaults[kind], id: newId(), kind, pts };
    if (kind === 'text') {
      const text = window.prompt('文字內容（最多 500 字）')?.trim().slice(0, 500);
      if (!text) { store.setTool('cursor'); return; }
      d.text = text;
    }
    if (kind === 'long' || kind === 'short') {
      // 預設：停損距離約 45 像素、目標是停損的兩倍、寬 24 根 K 線；之後拖把手調整
      const dir = kind === 'long' ? 1 : -1;
      const dist = Math.abs(P(m.y) - P(m.y + 45));
      d.pts = [pt, { t: logicalToTime(times, step, L(m.x) + 24, true), p: pt.p + dir * 2 * dist }];
      d.stop = pt.p - dir * dist;
      if (d.account === undefined) d.account = Math.round(account);
    }
    store.commit([...store.drawings, d]);
    store.setSelected(d.id);
    store.setTool('cursor');
    setDraft([]);
  };

  // ----- 拖曳既有圖形 -----
  const startDrag = (e: RPointerEvent, d: Drawing, mode: DragMode) => {
    if (tool !== 'cursor' || e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    store.setSelected(d.id);
    if (d.locked) return; // 鎖定的只能選，不能拖
    const m = local(e);
    drag.current = { id: d.id, mode, sx: m.x, sy: m.y, orig: d, before: store.drawings, moved: false, last: null };
    const onMove = (ev: PointerEvent) => {
      const g = drag.current;
      if (!g) return;
      const c = live.current;
      const { x, y } = c.local(ev);
      const dx = x - g.sx, dy = y - g.sy;
      if (!g.moved && Math.hypot(dx, dy) < 3) return; // 小抖動不算拖曳
      g.moved = true;
      const o = g.orig;
      let next: Drawing;
      if (g.mode === 'move') {
        const shift = (pt: Pt): Pt => {
          const q = c.toPt(c.X(pt.t) + dx, c.Y(pt.p) + dy, false);
          return o.kind === 'hline' ? { t: pt.t, p: q.p } : q;
        };
        next = { ...o, pts: o.pts.map(shift), ...(o.stop != null ? { stop: c.P(c.Y(o.stop) + dy) } : {}) };
      } else if (g.mode === 'stop' && isPosition(o)) {
        const f = fixPosition(o.kind as 'long' | 'short', o.pts[0].p, c.toPt(x, y, c.store.magnet).p, o.pts[1].p, 'stop');
        next = { ...o, stop: f.stop };
      } else if (g.mode === 'tp' && isPosition(o)) {
        const f = fixPosition(o.kind as 'long' | 'short', o.pts[0].p, o.stop ?? o.pts[0].p, c.toPt(x, y, c.store.magnet).p, 'target');
        next = { ...o, pts: [o.pts[0], { t: o.pts[1].t, p: f.target }] };
      } else if (g.mode === 'right') {
        const t = Math.max(c.toPt(x, y, false).t, o.pts[0].t + c.step);
        next = { ...o, pts: [o.pts[0], { t, p: o.pts[1].p }] };
      } else if ((o.kind === 'long' || o.kind === 'short') && g.mode === 'p0') {
        // 部位工具的進場把手：改進場價與起點時間，目標與停損不動（進場價不能跨過它們）
        const q = c.toPt(x, y, c.store.magnet);
        const f = fixPosition(o.kind, q.p, o.stop ?? q.p, o.pts[1].p, 'entry');
        next = { ...o, pts: [{ t: Math.min(q.t, o.pts[1].t - c.step), p: f.entry }, o.pts[1]] };
      } else {
        const pts = o.pts.slice();
        pts[g.mode === 'p0' ? 0 : 1] = c.toPt(x, y, c.store.magnet);
        next = { ...o, pts };
      }
      g.last = g.before.map((it) => (it.id === g.id ? next : it));
      c.store.preview(g.last);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      const g = drag.current;
      drag.current = null;
      // 用拖曳時最後算出來的結果存檔（不要讀 store：最後一次預覽可能還沒畫上去）
      if (g?.moved && g.last) live.current.store.commit(g.last, g.before);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // ----- 畫各種圖形 -----
  const outline = { paintOrder: 'stroke', stroke: BG, strokeWidth: 3 } as const;
  const tag = (y: number, text: string, color: string, key?: string) => {
    const w = text.length * 6.6 + 12;
    return (
      <g key={key} pointerEvents="none">
        <rect x={W - w - 2} y={y - 9} width={w} height={18} rx={3} fill={color} />
        <text x={W - w / 2 - 2} y={y + 4} textAnchor="middle" fontSize="11" fill="#fff">{text}</text>
      </g>
    );
  };
  /** 實心底、白字的標籤（部位工具用）；lines 可以多行 */
  const box = (cx: number, y: number, lines: string[], fill: string, anchor: 'above' | 'below' | 'center', key: string) => {
    const w = Math.max(...lines.map((l) => l.length)) * 6.4 + 14;
    const h = lines.length * 15 + 6;
    const top = anchor === 'above' ? y - h - 4 : anchor === 'below' ? y + 4 : y - h / 2;
    return (
      <g key={key} pointerEvents="none">
        <rect x={cx - w / 2} y={top} width={w} height={h} rx={3} fill={fill} />
        {lines.map((l, i) => <text key={i} x={cx} y={top + 15 + i * 15} textAnchor="middle" fontSize="11" fill="#fff">{l}</text>)}
      </g>
    );
  };

  const shape = (d: Drawing, ghost = false) => {
    const st = styleOf(d);
    const sel = !ghost && store.selected === d.id;
    const showHandles = sel && !st.locked;
    const sw = st.width + (sel ? 0.5 : 0);
    const line = { stroke: d.color, strokeWidth: sw, strokeOpacity: st.opacity, strokeDasharray: dashArray(st.dash, st.width) };
    const events = (mode: DragMode = 'move') => (ghost ? {} : {
      onPointerDown: (e: RPointerEvent) => startDrag(e, d, mode),
      onDoubleClick: () => store.setEditing(d.id),
      onPointerEnter: () => setHover(d.id), onPointerLeave: () => setHover((h) => (h === d.id ? null : h)),
    });
    const cursor = st.locked ? 'pointer' : 'move';
    const hit = (x1: number, y1: number, x2: number, y2: number) => !ghost && (
      <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="transparent" strokeWidth={12} style={{ pointerEvents: 'stroke', cursor }} {...events()} />
    );
    const handle = (x: number, y: number, mode: DragMode, color = d.color, square = false) => showHandles && (
      square
        ? <rect key={mode} x={x - 4.5} y={y - 4.5} width={9} height={9} fill={BG} stroke={color} strokeWidth={1.5} style={{ pointerEvents: 'all', cursor: mode === 'right' ? 'ew-resize' : mode === 'p0' ? 'grab' : 'ns-resize' }} onPointerDown={(e) => startDrag(e, d, mode)} />
        : <circle key={mode} cx={x} cy={y} r={5} fill={BG} stroke={color} strokeWidth={2} style={{ pointerEvents: 'all', cursor: 'grab' }} onPointerDown={(e) => startDrag(e, d, mode)} />
    );
    const [a, b = a] = d.pts;
    const ax = X(a.t), ay = Y(a.p), bx = X(b.t), by = Y(b.p);
    const op = ghost ? 0.7 : 1;

    switch (d.kind) {
      case 'hline':
        return (
          <g key={d.id} opacity={op}>
            <line x1={0} y1={ay} x2={W} y2={ay} {...line} />
            {hit(0, ay, W, ay)}
            {st.labels && tag(ay, fmt.price(a.p), d.color)}
            {handle(W / 2, ay, 'p0')}
          </g>
        );
      case 'hray':
        return (
          <g key={d.id} opacity={op}>
            <line x1={ax} y1={ay} x2={W} y2={ay} {...line} />
            {hit(ax, ay, W, ay)}
            {st.labels && tag(ay, fmt.price(a.p), d.color)}
            {handle(ax, ay, 'p0')}
          </g>
        );
      case 'trend':
        return (
          <g key={d.id} opacity={op}>
            <line x1={ax} y1={ay} x2={bx} y2={by} {...line} />
            {hit(ax, ay, bx, by)}
            {handle(ax, ay, 'p0')}{handle(bx, by, 'p1')}
          </g>
        );
      case 'rect': {
        const x = Math.min(ax, bx), y = Math.min(ay, by), w = Math.abs(bx - ax), h = Math.abs(by - ay);
        return (
          <g key={d.id} opacity={op}>
            <rect x={x} y={y} width={w} height={h} fill={d.color} fillOpacity={st.fill} {...line}
              style={ghost ? undefined : { pointerEvents: 'all', cursor }} {...events()} />
            {handle(ax, ay, 'p0')}{handle(bx, by, 'p1')}
          </g>
        );
      }
      case 'fib': {
        const x1 = Math.min(ax, bx), x2 = Math.max(ax, bx);
        const levels = fibPrices(a, b);
        return (
          <g key={d.id} opacity={op}>
            <rect x={x1} y={Math.min(ay, by)} width={Math.max(x2 - x1, 1)} height={Math.abs(by - ay)} fill={d.color} fillOpacity={st.fill}
              style={ghost ? undefined : { pointerEvents: 'all', cursor }} {...events()} />
            <line x1={ax} y1={ay} x2={bx} y2={by} stroke={d.color} strokeWidth={1} strokeDasharray="4 4" opacity={0.6} pointerEvents="none" />
            {levels.map(({ level, price }) => {
              const y = Y(price);
              return (
                <g key={level} pointerEvents="none">
                  <line x1={x1} y1={y} x2={x2} y2={y} {...line} strokeWidth={level === 0 || level === 1 ? sw : Math.max(1, sw - 0.5)} />
                  {st.labels && <text x={x1 + 4} y={y - 4} fontSize="11" fill={d.color} style={outline}>{level} ({fmt.price(price)})</text>}
                </g>
              );
            })}
            {handle(ax, ay, 'p0')}{handle(bx, by, 'p1')}
          </g>
        );
      }
      case 'long':
      case 'short': {
        const stop = d.stop ?? a.p;
        const sy = Y(stop);
        const x1 = Math.min(ax, bx), w = Math.max(Math.abs(bx - ax), 8), x2 = x1 + w;
        const s = positionStats(a.p, stop, b.p);
        const money = positionMoney(a.p, stop, b.p, st, mult);
        const mid = x1 + w / 2;
        const zone = (y1: number, y2: number, color: string) => (
          <rect x={x1} y={Math.min(y1, y2)} width={w} height={Math.abs(y2 - y1)} fill={color} fillOpacity={st.fill}
            style={ghost ? undefined : { pointerEvents: 'all', cursor }} {...events()} />
        );
        // 價格走勢有沒有碰到進場、目標、停損（只用畫面上已經有的 K 線，回放時不會偷看未來）
        const out = ghost ? { status: 'pending' as const } : positionOutcome(d.kind, a.p, stop, b.p, a.t, Math.max(b.t, a.t), candles);
        const dir = d.kind === 'long' ? 1 : -1;
        const pnlAt = (price: number) => (price - a.p) * dir * money.qty * mult;
        const showStats = st.labels || sel || hover === d.id;
        const targetAbove = by < ay;
        const center: string[] = [];
        if (out.status === 'open') center.push(`Open P&L: ${fmt.money(pnlAt(out.last))}, Qty: ${money.qty}`);
        else if (out.status === 'target' || out.status === 'stop') center.push(`Closed P&L: ${fmt.money(pnlAt(out.exit))}, Qty: ${money.qty}`);
        else center.push(`Qty: ${money.qty}`);
        center.push(`Risk/Reward Ratio: ${fmt.num(s.rr)}`);
        const centerFill = out.status === 'pending' ? '#434651'
          : (out.status === 'target' || (out.status === 'open' && pnlAt(out.last) >= 0)) ? st.tpColor : st.slColor;
        // 進場之後走到哪：從進場點畫一條虛線到出場點（或目前價格）
        let path: ReactNode = null;
        if (out.status !== 'pending') {
          const ex = out.status === 'open' ? X(times[times.length - 1] ?? out.enterTime) : X(out.exitTime);
          const ey = Y(out.status === 'open' ? out.last : out.exit);
          path = <line x1={X(out.enterTime)} y1={ay} x2={Math.min(ex, x2)} y2={ey} stroke="#d1d4dc" strokeWidth={1} strokeDasharray="4 3" pointerEvents="none" />;
        }
        return (
          <g key={d.id} opacity={op}>
            {zone(ay, by, st.tpColor)}{zone(ay, sy, st.slColor)}
            <line x1={x1} y1={ay} x2={x2} y2={ay} stroke="#787b86" strokeWidth={1} pointerEvents="none" />
            {path}
            {showStats && box(mid, by, [`Target: ${fmt.num(s.reward)} (${fmt.pct(s.rewardPct)}), Amount: ${fmt.money(money.rewardAmount)}`], st.tpColor, targetAbove ? 'above' : 'below', 'lbl-tp')}
            {showStats && box(mid, sy, [`Stop: ${fmt.num(s.risk)} (${fmt.pct(s.riskPct)}), Amount: ${fmt.money(money.riskAmount)}`], st.slColor, targetAbove ? 'below' : 'above', 'lbl-sl')}
            {showStats && box(mid, ay, center, centerFill, 'center', 'lbl-mid')}
            {handle(x1, ay, 'p0', '#d1d4dc', true)}
            {handle(x1, by, 'tp', st.tpColor, true)}
            {handle(x1, sy, 'stop', st.slColor, true)}
            {handle(x2, ay, 'right', '#d1d4dc', true)}
          </g>
        );
      }
      case 'text':
        return (
          <g key={d.id} opacity={op}>
            <text x={ax} y={ay} fontSize={st.fontSize} fill={d.color} fillOpacity={st.opacity} style={{ ...outline, pointerEvents: ghost ? 'none' : 'all', cursor, userSelect: 'none' }} {...events()}>
              {d.text}
            </text>
            {sel && <line x1={ax} y1={ay + 4} x2={ax + (d.text?.length ?? 1) * st.fontSize * 0.6} y2={ay + 4} stroke={d.color} strokeDasharray="3 3" pointerEvents="none" />}
          </g>
        );
    }
  };

  // 畫到一半的預覽
  const mousePt = mouse ? toPt(mouse.x, mouse.y, store.magnet) : null;
  let ghost: ReactNode = null;
  if (mousePt && tool !== 'cursor' && tool !== 'measure' && tool !== 'text' && tool !== 'long' && tool !== 'short') {
    const pts = [...draft, mousePt];
    if (pts.length >= POINTS_NEEDED[tool]) ghost = shape({ color: DEFAULT_COLOR[tool], ...store.defaults[tool], id: 'ghost', kind: tool, pts }, true);
  }

  // 量尺
  let ruler: ReactNode = null;
  const mb = measure ? measure.b ?? (tool === 'measure' ? mousePt : null) : null;
  if (measure && mb) {
    const { a } = measure;
    const ax = X(a.t), ay = Y(a.p), bx = X(mb.t), by = Y(mb.p);
    const diff = mb.p - a.p;
    const color = diff >= 0 ? '#2962ff' : '#f23645';
    const bars = Math.round(Math.abs(timeToLogical(times, step, mb.t) - timeToLogical(times, step, a.t)));
    const text = `${diff >= 0 ? '+' : ''}${fmt.num(diff)} (${fmt.pct(a.p ? diff / a.p : 0)}) · ${bars} bars · ${formatSpan(mb.t - a.t)}`;
    const w = text.length * 6.4 + 16;
    const cx = Math.min(Math.max((ax + bx) / 2, w / 2 + 4), W - w / 2 - 4);
    const ty = Math.min(Math.max(by + (diff >= 0 ? -30 : 10), 4), H - 26);
    ruler = (
      <g pointerEvents="none">
        <rect x={Math.min(ax, bx)} y={Math.min(ay, by)} width={Math.abs(bx - ax)} height={Math.abs(by - ay)} fill={color} fillOpacity={0.15} />
        <line x1={ax} y1={ay} x2={bx} y2={by} stroke={color} strokeWidth={1.5} />
        <rect x={cx - w / 2} y={ty} width={w} height={22} rx={4} fill={color} />
        <text x={cx} y={ty + 15} textAnchor="middle" fontSize="11" fill="#fff">{text}</text>
      </g>
    );
  }

  const selectedDrawing = store.drawings.find((d) => d.id === store.selected);
  const editingDrawing = store.drawings.find((d) => d.id === store.editing);
  const hint = tool === 'cursor' ? null
    : tool === 'measure' ? (measure && !measure.b ? '點第二下結束量測' : '點第一下開始量測')
      : POINTS_NEEDED[tool] === 2 ? (draft.length ? '點第二下完成' : '點第一下設起點') : '點一下放置';

  return (
    <div className="pointer-events-none absolute left-0 top-0 z-10 overflow-hidden" style={{ width: W, height: H }} data-testid="draw-layer">
      <svg ref={svgRef} width={W} height={H} className="absolute inset-0" style={{ pointerEvents: 'none' }}>
        {!store.hidden && store.drawings.map((d) => shape(d))}
        {ghost}
        {ruler}
        {tool !== 'cursor' && mouse && (
          <g pointerEvents="none">
            <line x1={0} y1={mouse.y} x2={W} y2={mouse.y} stroke="#787b86" strokeDasharray="3 3" strokeWidth={1} />
            <line x1={mouse.x} y1={0} x2={mouse.x} y2={H} stroke="#787b86" strokeDasharray="3 3" strokeWidth={1} />
            {mousePt && tool !== 'hline' && tool !== 'hray' && tag(Y(mousePt.p), fmt.price(mousePt.p), '#434651')}
          </g>
        )}
        {tool !== 'cursor' && (
          <rect width={W} height={H} fill="transparent" style={{ pointerEvents: 'all', cursor: 'crosshair' }} data-testid="draw-capture"
            onPointerMove={(e) => setMouse(local(e))} onPointerLeave={() => setMouse(null)}
            onPointerDown={(e) => { if (e.button === 0) { e.preventDefault(); place(local(e)); } }} />
        )}
      </svg>

      {hint && <div className="absolute left-1/2 top-2 -translate-x-1/2 rounded-md bg-accent px-2.5 py-1 text-xs text-white">{hint}　<span className="opacity-70">Esc 取消</span></div>}

      {selectedDrawing && tool === 'cursor' && !store.hidden && <FloatingBar d={selectedDrawing} store={store} />}
      {editingDrawing && <DrawingSettings d={editingDrawing} store={store} zone={zone} mult={mult} step={step} />}
    </div>
  );
}

// ---------- 選取後的浮動設定列（像 TradingView 圖形上方那條） ----------

const isPosition = (d: Drawing) => d.kind === 'long' || d.kind === 'short';
const hasLine = (d: Drawing) => d.kind !== 'text' && !isPosition(d);
const hasFill = (d: Drawing) => d.kind === 'rect' || d.kind === 'fib' || isPosition(d);
const DASHES: [Dash, string][] = [['solid', '實線'], ['dashed', '虛線'], ['dotted', '點線']];

function FloatingBar({ d, store }: { d: Drawing; store: DrawingStore }) {
  const [pop, setPop] = useState<'color' | 'width' | 'dash' | null>(null);
  const st = styleOf(d);
  useEffect(() => setPop(null), [d.id]);
  /** 改樣式：存進這個圖形，也記成這種圖形之後的預設值 */
  const set = (patch: Partial<Drawing>) => { store.update(d.id, patch); store.rememberStyle(d.kind, patch); };
  // 滑桿、選色器拖動時會連續觸發：途中只預覽，放開才存一次（不然一次拖曳會塞滿幾十筆復原紀錄）
  const slide = useRef<{ base: Drawing[]; patch: Partial<Drawing> } | null>(null);
  const sliding = (patch: Partial<Drawing>) => {
    const sl = slide.current ?? (slide.current = { base: store.drawings, patch: {} });
    sl.patch = { ...sl.patch, ...patch };
    store.preview(sl.base.map((it) => (it.id === d.id ? { ...it, ...sl.patch } : it)));
  };
  const slideEnd = () => {
    const sl = slide.current;
    if (!sl) return;
    slide.current = null;
    store.commit(sl.base.map((it) => (it.id === d.id ? { ...it, ...sl.patch } : it)), sl.base);
    store.rememberStyle(d.kind, sl.patch);
  };
  const endProps = { onPointerUp: slideEnd, onKeyUp: slideEnd, onBlur: slideEnd };
  const bbtn = (label: string, onClick: () => void, children: ReactNode, active = false) => (
    <button title={label} aria-label={label} aria-pressed={active} onClick={onClick}
      className={`grid h-7 min-w-7 place-items-center rounded px-1 ${active ? 'bg-panel text-ink' : 'text-muted hover:bg-panel hover:text-ink'}`}>{children}</button>
  );
  return (
    <div className="pointer-events-auto absolute left-1/2 top-2 -translate-x-1/2" onPointerDown={(e) => e.stopPropagation()}>
      <div className="flex items-center gap-0.5 rounded-lg border border-line bg-panel2 px-1 py-1 shadow-lg" role="toolbar" aria-label="Selected drawing">
        {!isPosition(d) && bbtn('顏色', () => setPop(pop === 'color' ? null : 'color'),
          <span className="block h-4 w-4 rounded-sm border border-white/30" style={{ background: d.color, opacity: st.opacity }} />, pop === 'color')}
        {hasLine(d) && bbtn('線寬', () => setPop(pop === 'width' ? null : 'width'),
          <span className="flex items-center gap-1 text-xs"><span className="block w-4 bg-current" style={{ height: st.width }} />{st.width}px</span>, pop === 'width')}
        {hasLine(d) && bbtn('線型', () => setPop(pop === 'dash' ? null : 'dash'),
          <svg width="18" height="16" aria-hidden><line x1="1" y1="8" x2="17" y2="8" stroke="currentColor" strokeWidth="2" strokeDasharray={dashArray(st.dash, 2)} /></svg>, pop === 'dash')}
        {d.kind === 'text' && bbtn('改文字', () => {
          const text = window.prompt('文字內容（最多 500 字）', d.text)?.trim().slice(0, 500);
          if (text) store.update(d.id, { text });
        }, <span className="text-xs">Aa</span>)}
        {isPosition(d) && <span className="px-1.5 text-xs text-muted">{d.kind === 'long' ? '多單部位' : '空單部位'}</span>}
        <span className="mx-0.5 h-5 w-px bg-line" />
        {bbtn('設定（雙擊圖形也可以開）', () => store.setEditing(d.id), <Icon name="gear" />)}
        {bbtn(st.locked ? '解除鎖定' : '鎖定（不能拖動）', () => store.update(d.id, { locked: !st.locked }), <Icon name={st.locked ? 'lock' : 'unlock'} />, st.locked)}
        <button title="刪除（Delete）" aria-label="Delete drawing" className="grid h-7 w-7 place-items-center rounded text-muted hover:bg-neg-soft hover:text-neg" onClick={() => store.remove(d.id)}>
          <Icon name="trash" />
        </button>
      </div>

      {pop === 'color' && (
        <div className="absolute left-0 top-full mt-1 w-[248px] rounded-lg border border-line bg-panel2 p-2 shadow-2xl">
          <div className="grid grid-cols-10 gap-1">
            {PALETTE.map((c) => (
              <button key={c} aria-label={`Color ${c}`} title={c} onClick={() => set({ color: c })}
                className={`h-5 w-5 rounded-sm border ${d.color.toLowerCase() === c ? 'border-white ring-1 ring-white' : 'border-white/10'}`} style={{ background: c }} />
            ))}
          </div>
          <div className="mt-2 flex items-center gap-2 text-xs text-muted">
            <span onBlur={slideEnd}><ColorField label="自訂顏色" value={/^#[0-9a-f]{6}$/i.test(d.color) ? d.color : '#2962ff'} onChange={(v) => sliding({ color: v })} /></span>
            自訂
          </div>
          <label className="mt-2 flex items-center gap-2 text-xs text-muted">
            不透明度
            <input type="range" min={0.1} max={1} step={0.05} value={st.opacity} onChange={(e) => sliding({ opacity: Number(e.target.value) })} {...endProps} className="flex-1" aria-label="不透明度" />
            <span className="w-8 text-right">{Math.round(st.opacity * 100)}%</span>
          </label>
          {hasFill(d) && (
            <label className="mt-1 flex items-center gap-2 text-xs text-muted">
              填色
              <input type="range" min={0} max={0.8} step={0.02} value={st.fill} onChange={(e) => sliding({ fill: Number(e.target.value) })} {...endProps} className="flex-1" aria-label="填色不透明度" />
              <span className="w-8 text-right">{Math.round(st.fill * 100)}%</span>
            </label>
          )}
        </div>
      )}
      {pop === 'width' && (
        <div className="absolute left-0 top-full mt-1 w-32 rounded-lg border border-line bg-panel2 py-1 shadow-2xl">
          {[1, 2, 3, 4].map((w) => (
            <button key={w} onClick={() => { set({ width: w }); setPop(null); }} className={`flex w-full items-center gap-2 px-3 py-1.5 text-xs hover:bg-panel ${st.width === w ? 'text-accent' : 'text-ink'}`}>
              <span className="block w-10 bg-current" style={{ height: w }} />{w}px
            </button>
          ))}
        </div>
      )}
      {pop === 'dash' && (
        <div className="absolute left-0 top-full mt-1 w-32 rounded-lg border border-line bg-panel2 py-1 shadow-2xl">
          {DASHES.map(([v, label]) => (
            <button key={v} onClick={() => { set({ dash: v }); setPop(null); }} className={`flex w-full items-center gap-2 px-3 py-1.5 text-xs hover:bg-panel ${st.dash === v ? 'text-accent' : 'text-ink'}`}>
              <svg width="40" height="8" aria-hidden><line x1="0" y1="4" x2="40" y2="4" stroke="currentColor" strokeWidth="2" strokeDasharray={dashArray(v, 2)} /></svg>{label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------- 完整設定視窗（雙擊圖形或按齒輪） ----------

/** 數字輸入框：打字時不打斷，按 Enter 或移開才套用 */
function NumField({ value, onChange, label, step = 'any', width = 'w-28' }: { value: number; onChange: (v: number) => void; label: string; step?: string; width?: string }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    if (text === String(value)) return; // 沒改就不要動（避免只是點進去再離開就改到值）
    const v = Number(text);
    if (text.trim() !== '' && Number.isFinite(v)) onChange(v); else setText(String(value));
  };
  return (
    <input className={`field py-1 ${width}`} aria-label={label} inputMode="decimal" step={step} value={text}
      onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') commit(); }} />
  );
}
// 顯示用：去掉浮點數雜訊（例如 4110.390000000001），但保留到小數 5 位，不會把價格改掉
const clean = (x: number) => Math.round(x * 1e5) / 1e5;

function DrawingSettings({ d: initial, store, zone, mult, step }: { d: Drawing; store: DrawingStore; zone: string; mult: number; step: number }) {
  const [before] = useState(store.drawings);
  const [orig] = useState(initial); // 開視窗當下的樣子（initial 會跟著預覽變，不能直接用）
  const [d, setD] = useState(initial);
  const pos = isPosition(d);
  const tabs = [
    ...(pos ? [['inputs', '輸入'] as const] : []),
    ['style', '樣式'] as const,
    ...(d.kind === 'text' ? [['text', '文字'] as const] : []),
    ['coords', '座標'] as const,
  ];
  const [tab, setTab] = useState<string>(tabs[0][0]);
  const st = styleOf(d);
  // 每改一個欄位就即時預覽在圖上；按「確定」才記進復原紀錄並存檔
  const set = (patch: Partial<Drawing>) => {
    const next = { ...d, ...patch };
    setD(next);
    store.preview(before.map((it) => (it.id === next.id ? next : it)));
  };
  const close = () => store.setEditing(null);
  const cancel = () => { store.preview(before); close(); };
  const ok = () => {
    const final = d.kind === 'text' && !d.text?.trim() ? { ...d, text: orig.text } : d; // 文字清空就保留原本的
    store.commit(before.map((it) => (it.id === final.id ? final : it)), before);
    close();
  };
  const setPt = (i: number, patch: Partial<Pt>) => set({ pts: d.pts.map((p, j) => (j === i ? { ...p, ...patch } : p)) });
  const timeField = (i: number, label: string) => (
    <input type="datetime-local" className="field py-1" aria-label={label} value={zonedInput(d.pts[i].t, zone)}
      onChange={(e) => {
        if (!e.target.value) return; // 清空時不動
        let t = Date.parse(zonedToIso(e.target.value, zone)) / 1000;
        if (!Number.isFinite(t)) return;
        if (pos && i === 0) t = Math.min(t, d.pts[1].t - step); // 部位工具的開始時間要早於結束時間
        setPt(i, { t });
      }} />
  );
  /** 部位工具改價位：把改的那個代入，再依方向夾住（不能跨過進場價） */
  const posFix = (v: number, which: 'entry' | 'stop' | 'target') => {
    const k = d.kind as 'long' | 'short';
    const e = which === 'entry' ? v : d.pts[0].p, sl = which === 'stop' ? v : d.stop ?? d.pts[0].p, tp = which === 'target' ? v : d.pts[1].p;
    return fixPosition(k, e, sl, tp, which);
  };
  const money = pos ? positionMoney(d.pts[0].p, d.stop ?? d.pts[0].p, d.pts[1].p, st, mult) : null;

  return (
    <Modal title={`${NAMES[d.kind]}設定`} onClose={cancel} width={440} footer={<>
      <button className="btn mr-auto" title="之後新畫的這種圖形都用這套樣式" onClick={() => store.rememberStyle(d.kind, d)}>設為預設樣式</button>
      <button className="btn" onClick={cancel}>取消</button>
      <button className="btn-primary" onClick={ok}>確定</button>
    </>}>
      <div className="pointer-events-auto">
        <div className="flex border-b border-line px-4 text-sm" role="tablist">
          {tabs.map(([k, label]) => (
            <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`px-3 py-2 ${tab === k ? 'border-b-2 border-accent text-ink' : 'text-muted hover:text-ink'}`}>{label}</button>
          ))}
        </div>
        <div className="px-4 py-2">
          {tab === 'inputs' && pos && money && (
            <>
              <Row label="帳戶大小"><NumField label="帳戶大小" value={st.account} onChange={(v) => set({ account: Math.min(Math.max(0, v), ACCOUNT_MAX) })} /></Row>
              <Row label="風險">
                <NumField label="風險" value={st.risk} width="w-20" onChange={(v) => set({ risk: Math.min(Math.max(0, v), st.riskMode === 'pct' ? 100 : ACCOUNT_MAX) })} />
                <select className="field py-1" aria-label="風險單位" value={st.riskMode} onChange={(e) => set({ riskMode: e.target.value as 'pct' | 'money' })}>
                  <option value="pct">% 帳戶</option><option value="money">$ 金額</option>
                </select>
              </Row>
              <Row label="進場價"><NumField label="進場價" value={clean(d.pts[0].p)} onChange={(v) => setPt(0, { p: posFix(v, 'entry').entry })} /></Row>
              <Row label="目標價"><NumField label="目標價" value={clean(d.pts[1].p)} onChange={(v) => setPt(1, { p: posFix(v, 'target').target })} /></Row>
              <Row label="停損價"><NumField label="停損價" value={clean(d.stop ?? d.pts[0].p)} onChange={(v) => set({ stop: posFix(v, 'stop').stop })} /></Row>
              <div className="mt-2 rounded-lg bg-panel2 px-3 py-2 text-xs leading-relaxed text-muted">
                手數 <b className="text-ink">{money.qty}</b>（一手 {mult} 單位）· 停損賠 <b className="text-neg">{fmt.money(money.riskAmount)}</b> · 目標賺 <b className="text-pos">{fmt.money(money.rewardAmount)}</b>
                <br />手數依「風險 ÷ 停損距離」算，0.01 手為單位、無條件捨去。
              </div>
            </>
          )}
          {tab === 'style' && (
            <>
              {!pos && (
                <Row label="顏色">
                  <ColorField label="顏色" value={/^#[0-9a-f]{6}$/i.test(d.color) ? d.color : '#2962ff'} onChange={(v) => set({ color: v })} />
                  <input type="range" min={0.1} max={1} step={0.05} value={st.opacity} onChange={(e) => set({ opacity: Number(e.target.value) })} aria-label="不透明度" />
                  <span className="text-xs text-muted">{Math.round(st.opacity * 100)}%</span>
                </Row>
              )}
              {pos && (
                <Row label="顏色">
                  <ColorField label="目標區顏色" value={st.tpColor} onChange={(v) => set({ tpColor: v })} /><span className="text-xs text-muted">目標</span>
                  <ColorField label="停損區顏色" value={st.slColor} onChange={(v) => set({ slColor: v })} /><span className="text-xs text-muted">停損</span>
                </Row>
              )}
              {hasLine(d) && (
                <Row label="線條">
                  <select className="field py-1" aria-label="線寬" value={st.width} onChange={(e) => set({ width: Number(e.target.value) })}>
                    {[1, 2, 3, 4].map((w) => <option key={w} value={w}>{w}px</option>)}
                  </select>
                  <select className="field py-1" aria-label="線型" value={st.dash} onChange={(e) => set({ dash: e.target.value as Dash })}>
                    {DASHES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                  </select>
                </Row>
              )}
              {hasFill(d) && (
                <Row label="填色">
                  <input type="range" min={0} max={0.8} step={0.02} value={st.fill} onChange={(e) => set({ fill: Number(e.target.value) })} aria-label="填色不透明度" />
                  <span className="text-xs text-muted">{Math.round(st.fill * 100)}%</span>
                </Row>
              )}
              {d.kind === 'text' && (
                <Row label="文字大小">
                  <select className="field py-1" aria-label="文字大小" value={st.fontSize} onChange={(e) => set({ fontSize: Number(e.target.value) })}>
                    {[10, 12, 14, 16, 20, 24, 28].map((n) => <option key={n} value={n}>{n}px</option>)}
                  </select>
                </Row>
              )}
              {d.kind !== 'trend' && d.kind !== 'rect' && d.kind !== 'text' && (
                <Row label={pos ? '數據' : '價格標籤'}>
                  <label className="flex items-center gap-2"><input type="checkbox" checked={st.labels} onChange={(e) => set({ labels: e.target.checked })} />
                    {pos ? '一直顯示（不勾 = 滑過或選取時才顯示）' : '顯示'}</label>
                </Row>
              )}
              <Row label="鎖定">
                <label className="flex items-center gap-2"><input type="checkbox" checked={st.locked} onChange={(e) => set({ locked: e.target.checked })} />不能拖動</label>
              </Row>
            </>
          )}
          {tab === 'text' && (
            <textarea className="field my-2 h-28 w-full" aria-label="文字內容" value={d.text ?? ''} maxLength={500} onChange={(e) => set({ text: e.target.value })} />
          )}
          {tab === 'coords' && (
            pos ? (
              <>
                <Row label="開始時間">{timeField(0, '開始時間')}</Row>
                <Row label="結束時間">
                  <input type="datetime-local" className="field py-1" aria-label="結束時間" value={zonedInput(d.pts[1].t, zone)}
                    onChange={(e) => {
                      if (!e.target.value) return;
                      const t = Date.parse(zonedToIso(e.target.value, zone)) / 1000;
                      if (Number.isFinite(t)) setPt(1, { t: Math.max(t, d.pts[0].t + step) });
                    }} />
                </Row>
              </>
            ) : d.pts.map((p, i) => (
              <Row key={i} label={d.pts.length > 1 ? `第 ${i + 1} 點` : '位置'}>
                <NumField label={`第 ${i + 1} 點價格`} value={clean(p.p)} onChange={(v) => setPt(i, { p: v })} />
                {d.kind !== 'hline' && timeField(i, `第 ${i + 1} 點時間`)}
              </Row>
            ))
          )}
          {tab === 'coords' && <p className="pb-2 pt-1 text-xs text-muted">時間是 {zone} 時區。</p>}
        </div>
      </div>
    </Modal>
  );
}
