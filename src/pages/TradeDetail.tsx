import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, fmt, tone, useApi, type Note, type Trade } from '../api.ts';
import { useFilters } from '../filters.tsx';
import { AutoText, Card, Loading, Stars, StatusPill, Tabs } from '../ui.tsx';
import TradeChart from './TradeChart.tsx';

type Detail = {
  trade: Trade; executions: { id: number; time: string; price: number; quantity: number; gross_pnl: number }[];
  rules: number[]; note: Note | null; daily_note: Note | null; prev_id: number | null; next_id: number | null;
};
const LEFT = [['stats', 'Stats'], ['strategy', 'Strategy'], ['executions', 'Executions'], ['attachments', 'Attachments']] as const;
const NOTES = [['trade', 'Trade note'], ['daily', 'Daily Journal']] as const;

export default function TradeDetail() {
  const { id } = useParams();
  const nav = useNavigate();
  const { meta } = useFilters();
  const { data, reload } = useApi<Detail>(`/trades/${id}`);
  const [left, setLeft] = useState<(typeof LEFT)[number][0]>('stats');
  const [noteTab, setNoteTab] = useState<(typeof NOTES)[number][0]>('trade');
  const [rules, setRules] = useState<Set<number>>(new Set());
  useEffect(() => { if (data) setRules(new Set(data.rules)); }, [data]);

  // 鍵盤左右鍵切換上一筆／下一筆（游標在輸入框裡時不觸發）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!data || (e.target as HTMLElement).closest('input, textarea, select')) return;
      if (e.key === 'ArrowLeft' && data.prev_id) nav(`/trades/${data.prev_id}`);
      if (e.key === 'ArrowRight' && data.next_id) nav(`/trades/${data.next_id}`);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [data, nav]);

  if (!data) return <Loading />;
  const t = data.trade;
  const patch = (body: Partial<Trade>) => api(`/trades/${t.id}`, { method: 'PATCH', json: body }).then(reload);
  const strategy = meta?.strategies.find((s) => s.id === t.strategy_id);
  const allRules = strategy?.groups.flatMap((g) => g.rules) ?? [];
  const saveRules = (next: Set<number>) => {
    setRules(next);
    api(`/trades/${t.id}/rules`, { method: 'PUT', json: { rule_ids: [...next] } });
  };
  const toggle = (rid: number) => { const n = new Set(rules); if (n.has(rid)) n.delete(rid); else n.add(rid); saveRules(n); };
  const zone = meta?.timezone ?? 'UTC';
  const clock = (iso: string) => new Date(iso).toLocaleString('sv-SE', { timeZone: zone }).replace('T', ' ');

  const num = (label: string, key: 'stop_loss' | 'take_profit' | 'initial_risk' | 'initial_target') => (
    <div className="flex items-center justify-between border-b border-line py-2">
      <dt className="text-muted">{label}</dt>
      <dd>
        <input key={`${t.id}-${key}-${t[key]}`} type="number" step="any" defaultValue={t[key] ?? ''} aria-label={label}
          className="w-28 rounded border border-line bg-panel2 px-2 py-1 text-right"
          onBlur={(e) => { const v = e.target.value === '' ? null : Number(e.target.value); if (v !== t[key]) patch({ [key]: v }); }} />
      </dd>
    </div>
  );
  const row = (k: string, v: string, cls = '') => (
    <div key={k} className="flex justify-between border-b border-line py-2"><dt className="text-muted">{k}</dt><dd className={cls}>{v}</dd></div>
  );

  return (
    <div className="flex h-full flex-col">
      <header className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-3">
        <Link to="/trades?view=all" className="btn px-2" aria-label="Back to trades">☰</Link>
        <button className="btn px-2" disabled={!data.prev_id} onClick={() => nav(`/trades/${data.prev_id}`)} aria-label="Go to previous trade">‹</button>
        <button className="btn px-2" disabled={!data.next_id} onClick={() => nav(`/trades/${data.next_id}`)} aria-label="Go to next trade">›</button>
        <span className="text-lg font-semibold">{t.symbol}</span>
        <span className="text-sm text-muted">{fmt.longDate(t.date)}</span>
        <StatusPill status={t.status} />
        <button className={`btn ml-auto ${t.reviewed ? 'border-pos text-pos' : ''}`} onClick={() => patch({ reviewed: t.reviewed ? 0 : 1 })}>
          {t.reviewed ? '✓ Reviewed' : 'Mark as reviewed'}
        </button>
      </header>

      <div className="grid min-h-0 flex-1 gap-0 lg:grid-cols-[380px_minmax(0,1fr)]">
        <div className="overflow-y-auto border-r border-line p-4">
          <Tabs value={left} onChange={setLeft} items={LEFT} />
          {left === 'stats' && (
            <div className="card mt-3 p-4">
              <div className={`border-l-4 pl-3 ${t.net_pnl >= 0 ? 'border-pos' : 'border-neg'}`}>
                <div className="label">Net P&L</div>
                <div className={`text-3xl font-semibold ${tone(t.net_pnl)}`}>{fmt.money(t.net_pnl)}</div>
              </div>
              <dl className="mt-3 text-sm">
                {row('Side', t.side.toUpperCase(), t.side === 'long' ? 'text-pos' : 'text-neg')}
                {row('Account', t.account_name)}
                {row('Quantity', String(t.quantity))}
                {row('Points', fmt.num((t.exit_price - t.entry_price) * (t.side === 'long' ? 1 : -1)), tone((t.exit_price - t.entry_price) * (t.side === 'long' ? 1 : -1)))}
                {row('Commissions & Fees', fmt.money(Math.abs(t.commission)))}
                {row('Total Swap', fmt.money(t.swap))}
                {row('Net ROI', fmt.pct(t.roi), tone(t.roi))}
                {row('Gross P&L', fmt.money(t.gross_pnl), tone(t.gross_pnl))}
                {row('Adjusted Cost', fmt.money(t.entry_price * t.quantity * (t.multiplier ?? 1)))}
                {row('Strategy', t.strategy_name ?? '—', 'text-accent')}
                <div className="flex items-center justify-between border-b border-line py-2"><dt className="text-muted">Trade Rating</dt><dd><Stars value={t.rating} onChange={(v) => patch({ rating: v })} /></dd></div>
                {num('Profit Target (price)', 'take_profit')}
                {num('Stop Loss (price)', 'stop_loss')}
                {num('Initial Target ($)', 'initial_target')}
                {num('Trade Risk ($)', 'initial_risk')}
                {row('Planned R-Multiple', fmt.r(t.planned_r))}
                {row('Realized R-Multiple', fmt.r(t.realized_r), tone(t.realized_r))}
                {row('Average Entry', `$${fmt.price(t.entry_price)}`)}
                {row('Average Exit', `$${fmt.price(t.exit_price)}`)}
                {row('Entry Time', clock(t.open_time))}
                {row('Exit Time', clock(t.close_time))}
                {row('Hold Time', fmt.dur(t.hold_sec))}
              </dl>
            </div>
          )}

          {left === 'strategy' && (
            <div className="mt-3 space-y-3">
              <select className="field w-full" value={t.strategy_id ?? ''} aria-label="Strategy"
                onChange={(e) => patch({ strategy_id: e.target.value ? Number(e.target.value) : null })}>
                <option value="">＋ Pick from your strategy library</option>
                {meta?.strategies.filter((s) => !s.archived || s.id === t.strategy_id).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
              {strategy && (
                <div className="card">
                  <div className="flex items-center gap-3 border-b border-line p-4">
                    <span className="grid h-11 w-11 place-items-center rounded-full border-2 border-accent text-xs">{allRules.length ? Math.round((allRules.filter((r) => rules.has(r.id)).length / allRules.length) * 100) : 0}%</span>
                    <div>
                      <div className="font-semibold">{strategy.name}</div>
                      <div className="text-xs text-muted">{allRules.filter((r) => rules.has(r.id)).length} of {allRules.length} rules followed</div>
                    </div>
                  </div>
                  {strategy.groups.map((g) => {
                    const allOn = g.rules.length > 0 && g.rules.every((r) => rules.has(r.id));
                    return (
                      <div key={g.id} className="p-4 pt-3">
                        <div className="mb-2 flex items-center justify-between">
                          <span className="text-sm font-medium text-muted">{g.name}</span>
                          <button className="text-xs hover:text-accent" onClick={() => { const n = new Set(rules); for (const r of g.rules) { if (allOn) n.delete(r.id); else n.add(r.id); } saveRules(n); }}>
                            {allOn ? 'Uncheck all' : 'Check all'}
                          </button>
                        </div>
                        <div className="overflow-hidden rounded-lg border border-line">
                          {g.rules.map((r) => (
                            <label key={r.id} className="flex cursor-pointer items-center gap-3 border-b border-line px-3 py-2.5 last:border-0 hover:bg-panel2">
                              <input type="checkbox" className="h-4 w-4 accent-[var(--color-accent)]" checked={rules.has(r.id)} onChange={() => toggle(r.id)} />
                              {r.text}
                            </label>
                          ))}
                          {g.rules.length === 0 && <div className="px-3 py-2.5 text-muted">這個群組還沒有規則</div>}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {left === 'executions' && (
            <Card className="mt-3" title={`${data.executions.length} executions`}>
              <table className="w-full text-sm">
                <thead><tr><th className="th">Date/Time ({zone})</th><th className="th text-right">Price</th><th className="th text-right">Quantity</th></tr></thead>
                <tbody>
                  {data.executions.map((e) => (
                    <tr key={e.id} className="border-t border-line">
                      <td className="td">{clock(e.time)}</td>
                      <td className="td text-right">${fmt.price(e.price)}</td>
                      <td className={`td text-right ${e.quantity >= 0 ? 'text-pos' : 'text-neg'}`}>{e.quantity}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}

          {left === 'attachments' && <div className="card mt-3 p-8 text-center text-sm text-muted">附件上傳排在第二階段。</div>}
        </div>

        <div className="flex min-h-0 flex-col overflow-y-auto p-4">
          <TradeChart trade={t} executions={data.executions} zone={zone} />
          <div className="mt-4 flex items-center gap-3">
            <span className="font-medium">Notes</span>
            <Tabs value={noteTab} onChange={setNoteTab} items={NOTES} />
            {noteTab === 'daily' && <span className="text-xs text-muted">{fmt.longDate(t.date)}（當天所有交易共用）</span>}
          </div>
          {noteTab === 'trade' ? (
            <AutoText key={`t${t.id}`} className="mt-3 min-h-64 flex-1" rows={12} value={data.note?.body ?? ''}
              placeholder={'Why did you take this trade?\nDid you follow your rules?\nNote any emotions, chart patterns, or trade management lessons learned.'}
              onSave={(body) => api(`/trades/${t.id}/note`, { method: 'PUT', json: { body } })} />
          ) : (
            <AutoText key={`d${t.date}`} className="mt-3 min-h-64 flex-1" rows={12} value={data.daily_note?.body ?? ''}
              placeholder="今天的市場、心態、做對與做錯的事…"
              onSave={(body) => api(`/daily/${t.date}`, { method: 'PUT', json: { body } })} />
          )}
        </div>
      </div>
    </div>
  );
}
