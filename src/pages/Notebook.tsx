import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api, fmt, tone, useApi, type Note } from '../api.ts';
import { AutoText, Empty, Page } from '../ui.tsx';

const FOLDERS: [string, string][] = [
  ['all', 'All notes'], ['favorites', 'Favorites'], ['trade', 'Trade Notes'], ['daily', 'Daily Journal'],
  ['general', 'My notes'], ['recap', 'Sessions Recap'], ['backtest', 'Backtesting'],
];

export default function Notebook() {
  const [folder, setFolder] = useState('all');
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<number | null>(null);
  const trash = folder === 'trash';
  const listUrl = `/notes?${new URLSearchParams({ ...(trash ? { trash: '1' } : { folder }), ...(q ? { q } : {}) })}`;
  const { data: notes, reload } = useApi<Note[]>(listUrl);
  const { data: counts, reload: reloadCounts } = useApi<Record<string, number>>('/notes/counts');
  const { data: note, reload: reloadNote } = useApi<Note>(sel ? `/notes/${sel}` : null);
  const refresh = () => { reload(); reloadCounts(); };
  useEffect(() => setSel(null), [folder]);

  const create = async () => {
    const target = ['trade', 'all', 'favorites', 'trash'].includes(folder) ? 'general' : folder;
    const today = new Date().toLocaleDateString('en-CA');
    const r = await api<{ id: number }>('/notes', { method: 'POST', json: { folder: target, title: target === 'daily' ? today : 'Untitled', note_date: target === 'daily' ? today : null } });
    if (target !== folder) setFolder(target);
    refresh();
    setSel(r.id);
  };
  const title = (n: Note) => n.title || (n.folder === 'daily' && n.note_date ? fmt.longDate(n.note_date) : n.symbol ? `${n.symbol} : ${fmt.date(n.close_time?.slice(0, 10))}` : 'Untitled');

  return (
    <Page crumb="Tracking" title="Notebook" right={<button className="btn-primary" onClick={create}>＋ New note</button>}>
      <div className="grid h-[calc(100vh-130px)] gap-3 lg:grid-cols-[210px_300px_minmax(0,1fr)]">
        <nav className="card overflow-y-auto p-2">
          {[...FOLDERS, ['trash', 'Trash'] as [string, string]].map(([k, label]) => (
            <button key={k} onClick={() => setFolder(k)}
              className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm ${folder === k ? 'bg-panel2 font-medium' : 'text-muted hover:text-ink'} ${k === 'trash' ? 'mt-2 border-t border-line pt-3' : ''}`}>
              {label}<span className="text-xs text-muted">{counts?.[k] ?? 0}</span>
            </button>
          ))}
        </nav>

        <div className="card flex min-h-0 flex-col">
          <div className="border-b border-line p-2">
            <input className="field w-full" placeholder="Search notes" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search notes" />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {notes?.length === 0 && <Empty>沒有筆記。</Empty>}
            {notes?.map((n) => (
              <button key={n.id} onClick={() => setSel(n.id)} className={`block w-full border-b border-line px-3 py-2.5 text-left ${sel === n.id ? 'bg-panel2' : 'hover:bg-panel2/60'}`}>
                <div className="flex items-center gap-1.5 text-sm font-medium">
                  {n.favorite ? <span className="text-amber-400">★</span> : null}
                  <span className="truncate">{title(n)}</span>
                  {n.net_pnl != null && <span className={`ml-auto text-xs ${tone(n.net_pnl)}`}>{fmt.money(n.net_pnl)}</span>}
                </div>
                <div className="mt-0.5 truncate text-xs text-muted">{n.snippet?.replace(/\s+/g, ' ') || '（空白）'}</div>
              </button>
            ))}
          </div>
        </div>

        <div className="card flex min-h-0 flex-col p-4">
          {!sel || !note ? <Empty>Select a note to view</Empty> : (
            <>
              <div className="mb-3 flex items-center gap-2">
                <input key={note.id} className="min-w-0 flex-1 bg-transparent text-lg font-semibold outline-none" defaultValue={note.title} placeholder="Untitled" aria-label="Note title"
                  onBlur={(e) => { if (e.target.value !== note.title) api(`/notes/${note.id}`, { method: 'PATCH', json: { title: e.target.value } }).then(refresh); }} />
                {note.trade_id && <Link className="btn" to={`/trades/${note.trade_id}`}>Open trade</Link>}
                {note.deleted_at ? (
                  <>
                    <button className="btn" onClick={() => api(`/notes/${note.id}/restore`, { method: 'POST' }).then(() => { setSel(null); refresh(); })}>Restore</button>
                    <button className="btn text-neg" onClick={() => { if (window.confirm('永久刪除這篇筆記？這個動作無法復原。')) api(`/notes/${note.id}?hard=1`, { method: 'DELETE' }).then(() => { setSel(null); refresh(); }); }}>Delete forever</button>
                  </>
                ) : (
                  <>
                    <button className="btn" aria-label="Toggle favorite" onClick={() => api(`/notes/${note.id}`, { method: 'PATCH', json: { favorite: note.favorite ? 0 : 1 } }).then(() => { reloadNote(); refresh(); })}>
                      <span className={note.favorite ? 'text-amber-400' : 'text-muted'}>★</span>
                    </button>
                    <button className="btn" onClick={() => api(`/notes/${note.id}`, { method: 'DELETE' }).then(() => { setSel(null); refresh(); })}>Move to trash</button>
                  </>
                )}
              </div>
              <AutoText key={note.id} className="min-h-0 flex-1" value={note.body} placeholder="開始寫…" onSave={(body) => api(`/notes/${note.id}`, { method: 'PATCH', json: { body } }).then(reload)} />
            </>
          )}
        </div>
      </div>
    </Page>
  );
}
