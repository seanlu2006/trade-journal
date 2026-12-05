// 圖表設定：K 棒顏色、背景、格線、十字線、座標軸文字。所有圖表共用同一份設定，存在伺服器。
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { api } from '../api.ts';
import { TV_DARK, normalizeStyle, type ChartStyle } from '../chartstyle.ts';

// ---------- 全站共用的設定（一個模組層級的小 store，任何圖表都能訂閱） ----------

let current: ChartStyle = TV_DARK;
let loaded = false;  // 已經發出讀取（避免每張圖表各讀一次）
let fails = 0;
let ready = false;   // 伺服器的設定讀回來了：讀回來前不開設定視窗，免得拿預設值蓋掉存好的設定
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

function load() {
  if (loaded) return;
  loaded = true;
  api<unknown>('/settings/chart')
    .then((v) => { current = normalizeStyle(v); ready = true; fails = 0; emit(); })
    .catch(() => {
      // 讀不到先用預設值畫；還有圖表開著就隔一陣子再試（2、4、8… 最多 30 秒）
      loaded = false;
      fails++;
      setTimeout(() => { if (subs.size) load(); }, Math.min(30_000, 1000 * 2 ** fails));
    });
}
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

/** 目前的圖表設定；設定一改，用到它的元件都會重畫 */
export function useChartStyle(): ChartStyle {
  useEffect(load, []);
  return useSyncExternalStore(subscribe, () => current);
}
function useChartReady(): boolean {
  useEffect(load, []);
  return useSyncExternalStore(subscribe, () => ready);
}
/** 只改畫面上的樣子（設定視窗的即時預覽），不存檔 */
function previewStyle(s: ChartStyle) { current = s; emit(); }
function saveStyle(s: ChartStyle) {
  previewStyle(s);
  return api('/settings/chart', { method: 'PUT', json: s });
}

// ---------- 共用的對話框外框 ----------

export function Modal({ title, onClose, children, footer, width = 420 }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; width?: number }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  return (
    <div className="pointer-events-auto fixed inset-0 z-50 grid place-items-center bg-black/50 p-4" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal aria-label={title} className="flex max-h-full flex-col overflow-hidden rounded-xl border border-line bg-panel shadow-2xl" style={{ width, maxWidth: '100%' }}>
        <div className="flex items-center border-b border-line px-4 py-3">
          <h2 className="font-semibold">{title}</h2>
          <button className="ml-auto grid h-7 w-7 place-items-center rounded text-muted hover:bg-panel2 hover:text-ink" aria-label="Close" onClick={onClose}>✕</button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
        {footer && <div className="flex items-center justify-end gap-2 border-t border-line px-4 py-3">{footer}</div>}
      </div>
    </div>
  );
}

/** 顏色格子：點了開系統的選色器 */
export function ColorField({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return (
    <label className="relative inline-grid h-7 w-7 cursor-pointer place-items-center rounded-md border border-line" title={label} style={{ background: value }}>
      <input type="color" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className="absolute inset-0 h-full w-full cursor-pointer opacity-0" />
    </label>
  );
}

export const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex min-h-10 items-center gap-3 py-1.5 text-sm">
    <span className="w-28 shrink-0 text-muted">{label}</span>
    <div className="flex flex-wrap items-center gap-2">{children}</div>
  </div>
);

// ---------- 圖表設定視窗 ----------

export function ChartSettingsButton() {
  const [open, setOpen] = useState(false);
  const ready = useChartReady();
  return (
    <>
      <button className="grid h-7 w-7 place-items-center rounded-md text-muted hover:bg-panel2 hover:text-ink disabled:opacity-40" title={ready ? '圖表設定' : '圖表設定讀取中…'} aria-label="Chart settings" disabled={!ready} onClick={() => setOpen(true)}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden>
          <circle cx="8" cy="8" r="2.2" />
          <path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4" strokeLinecap="round" />
        </svg>
      </button>
      {open && <ChartSettingsDialog onClose={() => setOpen(false)} />}
    </>
  );
}

function ChartSettingsDialog({ onClose }: { onClose: () => void }) {
  const original = useChartStyle();
  const [orig] = useState(original);
  const [s, setS] = useState(original);
  const [tab, setTab] = useState<'symbol' | 'canvas'>('symbol');
  const [err, setErr] = useState<string | null>(null);
  const set = (patch: Partial<ChartStyle>) => { const next = { ...s, ...patch }; setS(next); previewStyle(next); };
  const cancel = () => { previewStyle(orig); onClose(); };
  const ok = () => { saveStyle(s).then(onClose, (e: Error) => setErr(`存檔失敗：${e.message}`)); };
  const pair = (up: keyof ChartStyle, down: keyof ChartStyle, name: string) => (
    <Row label={name}>
      <ColorField label={`${name}（漲）`} value={s[up] as string} onChange={(v) => set({ [up]: v })} />
      <ColorField label={`${name}（跌）`} value={s[down] as string} onChange={(v) => set({ [down]: v })} />
      <span className="text-xs text-muted">漲／跌</span>
    </Row>
  );
  return (
    <Modal title="圖表設定" onClose={cancel} width={460} footer={<>
      {err && <span className="mr-auto text-xs text-neg">{err}</span>}
      <button className="btn mr-auto" onClick={() => set(TV_DARK)} title="回到 TradingView 深色預設">恢復預設</button>
      <button className="btn" onClick={cancel}>取消</button>
      <button className="btn-primary" onClick={ok}>確定</button>
    </>}>
      <div className="flex border-b border-line px-4 text-sm" role="tablist">
        {([['symbol', 'K 棒'], ['canvas', '畫布']] as const).map(([k, label]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`px-3 py-2 ${tab === k ? 'border-b-2 border-accent text-ink' : 'text-muted hover:text-ink'}`}>{label}</button>
        ))}
      </div>
      <div className="px-4 py-2">
        {tab === 'symbol' ? (
          <>
            {pair('upBody', 'downBody', '實體')}
            {pair('upBorder', 'downBorder', '邊框')}
            {pair('upWick', 'downWick', '影線')}
          </>
        ) : (
          <>
            <Row label="背景"><ColorField label="背景" value={s.background} onChange={(v) => set({ background: v })} /></Row>
            <Row label="直格線">
              <input type="checkbox" aria-label="顯示直格線" checked={s.vertGridOn} onChange={(e) => set({ vertGridOn: e.target.checked })} />
              <ColorField label="直格線" value={s.vertGrid} onChange={(v) => set({ vertGrid: v })} />
            </Row>
            <Row label="橫格線">
              <input type="checkbox" aria-label="顯示橫格線" checked={s.horzGridOn} onChange={(e) => set({ horzGridOn: e.target.checked })} />
              <ColorField label="橫格線" value={s.horzGrid} onChange={(v) => set({ horzGrid: v })} />
            </Row>
            <Row label="十字線"><ColorField label="十字線" value={s.crosshair} onChange={(v) => set({ crosshair: v })} /></Row>
            <Row label="座標軸文字">
              <ColorField label="座標軸文字" value={s.scaleText} onChange={(v) => set({ scaleText: v })} />
              <select className="field py-1" aria-label="座標軸文字大小" value={s.fontSize} onChange={(e) => set({ fontSize: Number(e.target.value) })}>
                {[10, 11, 12, 13, 14].map((n) => <option key={n} value={n}>{n}px</option>)}
              </select>
            </Row>
            <Row label="座標軸邊線"><ColorField label="座標軸邊線" value={s.scaleBorder} onChange={(v) => set({ scaleBorder: v })} /></Row>
          </>
        )}
      </div>
    </Modal>
  );
}
