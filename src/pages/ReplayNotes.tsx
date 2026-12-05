// 回放畫面的筆記與策略：可以放在右側面板，也可以拉出來變成浮動視窗
import { useEffect, useRef, useState, type PointerEvent as RPointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { api, useApi } from '../api.ts';
import { useFilters } from '../filters.tsx';
import { AutoText } from '../ui.tsx';

export type NotesTab = 'notes' | 'strategy';
type SessionLike = { id: number; notes?: string; strategy_id: number | null; strategy_name: string | null };

/** 場次筆記：一個回放場次一份，打字停一下就自動存到伺服器（手機、電腦都看得到） */
function SessionNotes({ session }: { session: SessionLike }) {
  // 只在第一次拿初值：之後回放重新讀場次資料時，不要用伺服器的舊版蓋掉正在打的字
  const [initial] = useState(session.notes ?? '');
  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      <p className="text-xs text-muted">這個回放場次的筆記：觀察、心得、要改進的地方。每筆交易自己的筆記在平倉列表的 Journal ↗。</p>
      <AutoText className="min-h-0 flex-1" rows={14} value={initial} placeholder="今天練什麼？看到什麼？哪裡做得不好？"
        onSave={(notes) => api(`/bt/sessions/${session.id}`, { method: 'PATCH', json: { notes } })} />
    </div>
  );
}

/** 策略：選這個場次用哪個策略、看規則、寫策略筆記（跟策略頁的 Notes 是同一份） */
function StrategyNotes({ session, reload }: { session: SessionLike; reload: () => void }) {
  const { meta, reloadMeta } = useFilters();
  const strategies = (meta?.strategies ?? []).filter((s) => !s.archived || s.id === session.strategy_id);
  const st = strategies.find((s) => s.id === session.strategy_id);
  const { data } = useApi<{ notes: string; strategy: { id: number } }>(session.strategy_id ? `/strategies/${session.strategy_id}` : null);
  const [err, setErr] = useState<string | null>(null);
  const choose = (id: number | null) => {
    setErr(null);
    api(`/bt/sessions/${session.id}`, { method: 'PATCH', json: { strategy_id: id } }).then(reload, (e: Error) => setErr(e.message));
  };
  const create = () => {
    const name = window.prompt('新策略名稱')?.trim();
    if (!name) return;
    api<{ id: number }>('/strategies', { method: 'POST', json: { name } })
      .then((r) => { reloadMeta(); choose(r.id); }, (e: Error) => setErr(e.message));
  };
  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <div className="flex items-center gap-2">
        <select className="field min-w-0 flex-1 py-1" aria-label="這個場次的策略" value={session.strategy_id ?? ''} onChange={(e) => choose(e.target.value ? Number(e.target.value) : null)}>
          <option value="">（沒有策略）</option>
          {strategies.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <button className="btn py-1 text-xs" onClick={create}>＋ 新策略</button>
      </div>
      {err && <p className="text-xs text-neg">{err}</p>}
      {!st ? (
        <p className="text-xs text-muted">選一個策略，就能在這裡看規則、寫策略筆記。之後平倉的回測交易會歸到這個策略。</p>
      ) : (
        <>
          {st.groups.some((g) => g.rules.length > 0) && (
            <div className="space-y-2 rounded-lg border border-line bg-panel2 p-2.5 text-sm">
              {st.groups.filter((g) => g.rules.length).map((g) => (
                <div key={g.id}>
                  <div className="text-xs font-medium text-muted">{g.name}</div>
                  <ul className="mt-0.5 list-disc space-y-0.5 pl-4">{g.rules.map((r) => <li key={r.id}>{r.text}</li>)}</ul>
                </div>
              ))}
            </div>
          )}
          <div className="flex items-center text-xs text-muted">
            策略筆記（跟策略頁同一份）
            <a className="ml-auto text-accent" href={`/strategies/${st.id}`} target="_blank" rel="noreferrer">編輯規則 ↗</a>
          </div>
          {/* 換策略後 data 可能還是上一個策略的，確定是這個策略的才畫，免得把舊內容存進新策略 */}
          {data && data.strategy.id === st.id ? (
            // key：換策略時換一個新的文字框，避免還沒存的字被存進另一個策略
            <AutoText key={st.id} className="min-h-0 flex-1" rows={10} value={data.notes} placeholder="這個策略的定義、進場條件、常犯的錯…"
              onSave={(body) => api(`/strategies/${st.id}/notes`, { method: 'PUT', json: { body } })} />
          ) : <p className="text-xs text-muted">Loading…</p>}
        </>
      )}
    </div>
  );
}

/**
 * 筆記與策略整個回放期間只建立一次，畫在一個獨立的 DOM 節點裡；
 * 放在右側面板或浮動視窗，只是把這個節點搬過去（NotesSlot）。
 * 這樣切分頁、拉出來、放回去，打到一半的字和自動存檔都不會中斷。
 */
export function useNotesPortal(tab: NotesTab, session: SessionLike, reload: () => void) {
  const [node] = useState(() => { const d = document.createElement('div'); d.className = 'h-full'; return d; });
  const portal = createPortal(
    <>
      <div className={tab === 'notes' ? 'h-full' : 'hidden'}><SessionNotes session={session} /></div>
      <div className={tab === 'strategy' ? 'h-full' : 'hidden'}><StrategyNotes session={session} reload={reload} /></div>
    </>,
    node,
  );
  return { portal, node };
}
/** 把筆記節點放進這裡 */
export function NotesSlot({ node }: { node: HTMLElement }) {
  return <div className="h-full" ref={(el) => { if (el && node.parentNode !== el) el.appendChild(node); }} />;
}

// ---------- 浮動視窗：拖標題列移動、拖右下角改大小，位置與大小記在這台裝置 ----------

type Rect = { x: number; y: number; w: number; h: number };
const KEY = 'tj.replayNotesWindow';
function loadRect(): Rect {
  try {
    const r = JSON.parse(localStorage.getItem(KEY) ?? '') as Rect;
    if ([r.x, r.y, r.w, r.h].every(Number.isFinite)) return r;
  } catch { /* 沒存過或讀不到 */ }
  return { x: Math.max(16, window.innerWidth - 760), y: 80, w: 420, h: 480 };
}
/** 視窗不能整個跑出畫面外（換成小螢幕時也拉得回來） */
function clampRect(r: Rect): Rect {
  const w = Math.min(Math.max(r.w, 300), window.innerWidth - 16);
  const h = Math.min(Math.max(r.h, 220), window.innerHeight - 16);
  return { w, h, x: Math.min(Math.max(r.x, 8), window.innerWidth - w - 8), y: Math.min(Math.max(r.y, 8), window.innerHeight - h - 8) };
}

export function FloatingNotes({ title, onDock, children, tabs }: { title: string; onDock: () => void; children: ReactNode; tabs: ReactNode }) {
  const [rect, setRect] = useState<Rect>(() => clampRect(loadRect()));
  const live = useRef(rect);
  live.current = rect;
  useEffect(() => {
    try { localStorage.setItem(KEY, JSON.stringify(rect)); } catch { /* 存不了沒關係 */ }
  }, [rect]);
  useEffect(() => {
    const fit = () => setRect((r) => clampRect(r));
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);
  const drag = (e: RPointerEvent, mode: 'move' | 'size') => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button, select, input, textarea')) return;
    e.preventDefault();
    const sx = e.clientX, sy = e.clientY, o = live.current;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      setRect(clampRect(mode === 'move' ? { ...o, x: o.x + dx, y: o.y + dy } : { ...o, w: o.w + dx, h: o.h + dy }));
    };
    document.body.style.userSelect = 'none'; // 拖的時候不要選到文字
    const up = () => {
      document.body.style.userSelect = '';
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up); // 觸控被瀏覽器接走時也要收尾
  };
  return (
    <div role="dialog" aria-label={title} className="fixed z-40 flex flex-col overflow-hidden rounded-xl border border-line bg-panel shadow-2xl"
      style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}>
      <div className="flex cursor-move touch-none select-none items-center gap-1 border-b border-line bg-panel2 pl-2 pr-1" onPointerDown={(e) => drag(e, 'move')}>
        {tabs}
        <button className="ml-auto grid h-7 w-7 place-items-center rounded text-muted hover:bg-panel hover:text-ink" title="放回右側面板" aria-label="Dock notes" onClick={onDock}>⇲</button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3">{children}</div>
      <div className="absolute bottom-0 right-0 h-4 w-4 cursor-nwse-resize touch-none" onPointerDown={(e) => drag(e, 'size')} aria-hidden
        style={{ background: 'linear-gradient(135deg, transparent 50%, var(--color-line) 50%)' }} />
    </div>
  );
}
