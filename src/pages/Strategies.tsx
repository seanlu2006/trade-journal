import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, fmt, tone, useApi, type DayPoint, type Strategy, type Summary, type Trade } from '../api.ts';
import { useFilters } from '../filters.tsx';
import { AutoText, Card, Empty, Loading, Page, StatusPill, Tabs } from '../ui.tsx';
import { CumulativeChart } from '../charts.tsx';

export function StrategyList() {
  const f = useFilters();
  const nav = useNavigate();
  const { data, reload } = useApi<(Strategy & { summary: Summary })[]>(`/strategies?kind=${f.kind}`);
  const [archived, setArchived] = useState<'active' | 'archived'>('active');
  if (!data) return <Page crumb="Tracking" title="Strategies"><Loading /></Page>;
  const used = data.filter((s) => s.summary.total_trades > 0);
  const best = [...used].sort((a, b) => b.summary.net_pnl - a.summary.net_pnl)[0];
  const worst = [...used].sort((a, b) => a.summary.net_pnl - b.summary.net_pnl)[0];
  const active = [...used].sort((a, b) => b.summary.total_trades - a.summary.total_trades)[0];
  const winner = [...used].sort((a, b) => b.summary.win_rate - a.summary.win_rate)[0];
  const create = async () => {
    const name = window.prompt('策略名稱');
    if (!name?.trim()) return;
    const r = await api<{ id: number }>('/strategies', { method: 'POST', json: { name: name.trim() } });
    f.reloadMeta();
    nav(`/strategies/${r.id}`);
  };
  const hi = (label: string, s: typeof best | undefined, sub: (s: NonNullable<typeof best>) => string, cls = '') => (
    <div className="card px-4 py-3">
      <div className="label">{label}</div>
      <div className="mt-1 text-lg font-semibold">{s?.name ?? '—'}</div>
      <div className={`text-xs ${cls || 'text-muted'}`}>{s ? sub(s) : ''}</div>
    </div>
  );
  const rows = data.filter((s) => (archived === 'archived' ? s.archived : !s.archived));
  return (
    <Page crumb={f.kind === 'live' ? 'Tracking' : 'Backtesting'} title="Strategies" right={<button className="btn-primary" onClick={create}>＋ Create strategy</button>}>
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {hi('Best performing strategy', best, (s) => `${s.summary.total_trades} trades · ${fmt.money(s.summary.net_pnl)}`, best ? tone(best.summary.net_pnl) : '')}
        {hi('Least performing strategy', worst, (s) => `${s.summary.total_trades} trades · ${fmt.money(s.summary.net_pnl)}`, worst ? tone(worst.summary.net_pnl) : '')}
        {hi('Most active strategy', active, (s) => `${s.summary.total_trades} trades`)}
        {hi('Best win rate', winner, (s) => `${fmt.pct(s.summary.win_rate)} / ${s.summary.total_trades} trades`)}
      </div>
      <div className="mb-3 mt-4"><Tabs value={archived} onChange={setArchived} items={[['active', 'Active'], ['archived', 'Archived']] as const} /></div>
      <Card>
        {rows.length === 0 ? <Empty>沒有策略。</Empty> : (
          <table className="w-full text-sm">
            <thead><tr>{['Title', 'Trades', 'Win rate', 'Profit factor', 'Average loser', 'Average winner', 'Total net P&L', 'Rules'].map((h) => <th key={h} className="th">{h}</th>)}</tr></thead>
            <tbody>
              {rows.map((s) => (
                <tr key={s.id} className="cursor-pointer border-t border-line hover:bg-panel2" onClick={() => nav(`/strategies/${s.id}`)}>
                  <td className="td font-medium">{s.name}</td>
                  <td className="td">{s.summary.total_trades}</td>
                  <td className="td">{fmt.pct(s.summary.win_rate)}</td>
                  <td className="td">{fmt.num(s.summary.profit_factor)}</td>
                  <td className="td text-neg">{fmt.money(s.summary.avg_loss)}</td>
                  <td className="td text-pos">{fmt.money(s.summary.avg_win)}</td>
                  <td className={`td font-medium ${tone(s.summary.net_pnl)}`}>{fmt.money(s.summary.net_pnl)}</td>
                  <td className="td text-muted">{s.groups.reduce((n, g) => n + g.rules.length, 0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      <p className="mt-3 text-xs text-muted" onClick={reload}>策略的統計只看目前模式（{f.kind === 'live' ? 'Journal' : 'Backtesting'}）的交易。</p>
    </Page>
  );
}

type Detail = {
  strategy: Strategy; summary: Summary; daily: DayPoint[]; trades: Trade[]; notes: string;
  rule_stats: { rule_id: number; followed: number; follow_rate: number; net_pnl: number; profit_factor: number | null; win_rate: number }[];
};
const TABS = [['stats', 'Stats'], ['rules', 'Rules'], ['trades', 'Trades'], ['notes', 'Notes']] as const;

export function StrategyDetail() {
  const { id } = useParams();
  const f = useFilters();
  const nav = useNavigate();
  const { data, reload } = useApi<Detail>(`/strategies/${id}?kind=${f.kind}`);
  const [tab, setTab] = useState<(typeof TABS)[number][0]>('rules');
  if (!data) return <Page crumb="Tracking" title="Strategy"><Loading /></Page>;
  const { strategy: st, summary: s } = data;
  const stat = new Map(data.rule_stats.map((r) => [r.rule_id, r]));
  const act = async (fn: () => Promise<unknown>) => { await fn(); reload(); f.reloadMeta(); };
  const ask = (msg: string, init = '') => window.prompt(msg, init)?.trim();

  const head: [string, string][] = [
    ['Win rate', fmt.pct(s.win_rate, 0)], ['Trades', String(s.total_trades)], ['Profit factor', fmt.num(s.profit_factor)],
    ['Daily win rate', fmt.pct(s.day_win_rate)], ['Avg trade duration', fmt.dur(s.avg_hold_sec)], ['Win/Loss', fmt.num(s.avg_win_loss)],
    ['Net P&L', fmt.money(s.net_pnl)],
  ];
  return (
    <Page crumb={f.kind === 'live' ? 'Tracking' : 'Backtesting'} title="Strategy">
      <div className="mb-3 text-sm"><Link to="/strategies" className="text-accent">Strategies</Link> <span className="text-muted">›</span> {st.name}</div>
      <div className="card p-4">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">{st.name}</h2>
          <div className="flex gap-2">
            <button className="btn" onClick={() => { const n = ask('策略名稱', st.name); if (n) act(() => api(`/strategies/${st.id}`, { method: 'PATCH', json: { name: n } })); }}>Rename</button>
            <button className="btn" onClick={() => act(() => api(`/strategies/${st.id}`, { method: 'PATCH', json: { archived: st.archived ? 0 : 1 } }))}>{st.archived ? 'Unarchive' : 'Archive'}</button>
          </div>
        </div>
        <dl className="mt-3 grid grid-cols-3 gap-4 border-t border-line pt-3 md:grid-cols-7">
          {head.map(([k, v]) => <div key={k}><dt className="label">{k}</dt><dd className="mt-0.5 font-semibold">{v}</dd></div>)}
        </dl>
      </div>

      <div className="mb-3 mt-4 flex items-center justify-between">
        <Tabs value={tab} onChange={setTab} items={TABS} />
        {tab === 'rules' && <button className="btn" onClick={() => { const n = ask('規則群組名稱'); if (n) act(() => api(`/strategies/${st.id}/groups`, { method: 'POST', json: { name: n } })); }}>Add rule group</button>}
      </div>

      {tab === 'stats' && (
        <div className="space-y-3">
          <Card title="Daily net cumulative P&L"><div className="p-2">{data.daily.length ? <CumulativeChart days={data.daily} height={280} /> : <Empty>還沒有交易用這個策略。</Empty>}</div></Card>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {([['Expectancy', fmt.money(s.expectancy)], ['Avg winner', fmt.money(s.avg_win)], ['Avg loser', fmt.money(s.avg_loss)], ['Largest win', fmt.money(s.largest_win)],
              ['Largest loss', fmt.money(s.largest_loss)], ['Max drawdown', fmt.money(s.max_drawdown)], ['Avg realized R', fmt.r(s.avg_realized_r)], ['Max consecutive losses', String(s.max_consecutive_losses)]] as const)
              .map(([k, v]) => <div key={k} className="card px-4 py-3"><div className="label">{k}</div><div className="mt-1 text-lg font-semibold">{v}</div></div>)}
          </div>
        </div>
      )}

      {tab === 'rules' && (
        <Card>
          <div className="grid grid-cols-[minmax(0,1fr)_110px_130px_110px_100px_70px] border-b border-line bg-panel2 text-xs text-muted">
            <div className="th">Rule</div><div className="th" title="用這個策略的交易裡，有幾成勾了這條">Follow rate</div><div className="th" title="勾了這條的交易加起來的損益">Net profit/loss</div><div className="th">Profit factor</div><div className="th">Win rate</div><div />
          </div>
          {st.groups.length === 0 && <Empty>還沒有規則。按右上「Add rule group」開始。</Empty>}
          {st.groups.map((g) => (
            <div key={g.id} className="border-b border-line p-4 last:border-0">
              <div className="mb-2 flex items-center gap-2">
                <h3 className="text-base font-semibold">{g.name}</h3>
                <button className="text-xs text-muted hover:text-ink" onClick={() => { const n = ask('群組名稱', g.name); if (n) act(() => api(`/groups/${g.id}`, { method: 'PATCH', json: { name: n } })); }}>rename</button>
                <button className="text-xs text-muted hover:text-neg" onClick={() => { if (window.confirm(`刪除群組「${g.name}」和裡面的 ${g.rules.length} 條規則？已勾選的紀錄也會一起刪掉。`)) act(() => api(`/groups/${g.id}`, { method: 'DELETE' })); }}>delete</button>
                <button className="btn ml-auto py-1 text-xs" onClick={() => { const n = ask('新規則'); if (n) act(() => api(`/groups/${g.id}/rules`, { method: 'POST', json: { text: n } })); }}>＋ Add rule</button>
              </div>
              <div className="overflow-hidden rounded-lg border border-line">
                {g.rules.map((r) => {
                  const x = stat.get(r.id);
                  return (
                    <div key={r.id} className="grid grid-cols-[minmax(0,1fr)_110px_130px_110px_100px_70px] items-center border-b border-line text-sm last:border-0 hover:bg-panel2">
                      <div className="td truncate">{r.text}</div>
                      <div className="td">{fmt.pct(x?.follow_rate)}</div>
                      <div className={`td ${tone(x?.net_pnl)}`}>{x?.followed ? fmt.money(x.net_pnl) : '—'}</div>
                      <div className="td">{x?.followed ? (x.profit_factor == null ? 'N/A' : fmt.num(x.profit_factor)) : '—'}</div>
                      <div className="td">{x?.followed ? fmt.pct(x.win_rate) : '—'}</div>
                      <div className="td flex gap-2 text-xs text-muted">
                        <button className="hover:text-ink" aria-label="Rename rule" onClick={() => { const n = ask('規則內容', r.text); if (n) act(() => api(`/rules/${r.id}`, { method: 'PATCH', json: { text: n } })); }}>✎</button>
                        <button className="hover:text-neg" aria-label="Delete rule" onClick={() => { if (window.confirm(`刪除規則「${r.text}」？已勾選的紀錄也會一起刪掉。`)) act(() => api(`/rules/${r.id}`, { method: 'DELETE' })); }}>✕</button>
                      </div>
                    </div>
                  );
                })}
                {g.rules.length === 0 && <div className="px-3 py-2.5 text-sm text-muted">這個群組還沒有規則</div>}
              </div>
            </div>
          ))}
        </Card>
      )}

      {tab === 'trades' && (
        <Card>
          {data.trades.length === 0 ? <Empty>還沒有交易用這個策略。</Empty> : (
            <table className="w-full text-sm">
              <thead><tr>{['Close date', 'Symbol', 'Status', 'Side', 'Net P&L', 'R-Multiple', 'Hold'].map((h) => <th key={h} className="th">{h}</th>)}</tr></thead>
              <tbody>
                {data.trades.map((t) => (
                  <tr key={t.id} className="cursor-pointer border-t border-line hover:bg-panel2" onClick={() => nav(`/trades/${t.id}`)}>
                    <td className="td">{fmt.date(t.date)}</td><td className="td font-medium">{t.symbol}</td><td className="td"><StatusPill status={t.status} /></td>
                    <td className="td uppercase">{t.side}</td><td className={`td ${tone(t.net_pnl)}`}>{fmt.money(t.net_pnl)}</td><td className="td">{fmt.r(t.realized_r)}</td><td className="td">{fmt.dur(t.hold_sec)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      )}

      {tab === 'notes' && <AutoText key={st.id} rows={16} value={data.notes} placeholder="這個策略的定義、進場條件、常犯的錯…" onSave={(body) => api(`/strategies/${st.id}/notes`, { method: 'PUT', json: { body } })} />}
    </Page>
  );
}
