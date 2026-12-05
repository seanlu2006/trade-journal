import { useState } from 'react';
import { fmt, tone, useApi, type Group, type Stats } from '../api.ts';
import { FilterBar, useFilters } from '../filters.tsx';
import { Card, Empty, Loading, Page, Tabs } from '../ui.tsx';
import { Bars, CumulativeChart } from '../charts.tsx';

const TABS = [['overview', 'Overview'], ['daytime', 'Day & Time'], ['symbols', 'Symbols']] as const;
const SUBS = [['days', 'Days'], ['months', 'Months'], ['time', 'Trade time'], ['duration', 'Trade duration']] as const;

export default function Reports() {
  const f = useFilters();
  const { data } = useApi<Stats>(`/stats?${f.qs}`);
  const [tab, setTab] = useState<(typeof TABS)[number][0]>('overview');
  return (
    <Page crumb={f.kind === 'live' ? 'Tracking' : 'Backtesting'} title="Reports" right={<FilterBar />}>
      <div className="mb-3"><Tabs value={tab} onChange={setTab} items={TABS} /></div>
      {!data ? <Loading /> : data.summary.total_trades === 0 ? <Card><Empty>這個篩選條件下沒有交易。</Empty></Card>
        : tab === 'overview' ? <Overview d={data} /> : tab === 'daytime' ? <DayTime d={data} /> : <Symbols d={data} />}
    </Page>
  );
}

function Overview({ d }: { d: Stats }) {
  const s = d.summary;
  const months = [...d.by_month].sort((a, b) => b.net_pnl - a.net_pnl);
  const best = months[0], worst = months[months.length - 1];
  const avgMonth = d.by_month.reduce((x, m) => x + m.net_pnl, 0) / (d.by_month.length || 1);
  const left: [string, string][] = [
    ['Total P&L', fmt.money(s.net_pnl)], ['Average daily volume', fmt.num(s.avg_daily_volume)],
    ['Average winning trade', fmt.money(s.avg_win)], ['Average losing trade', fmt.money(s.avg_loss)],
    ['Total number of trades', String(s.total_trades)], ['Number of winning trades', String(s.wins)],
    ['Number of losing trades', String(s.losses)], ['Number of break even trades', String(s.breakevens)],
    ['Max consecutive wins', String(s.max_consecutive_wins)], ['Max consecutive losses', String(s.max_consecutive_losses)],
    ['Total commissions', fmt.money(Math.abs(s.commissions))], ['Total swap', fmt.money(s.swaps)],
    ['Largest profit', fmt.money(s.largest_win)], ['Largest loss', fmt.money(s.largest_loss)],
    ['Average hold time (All trades)', fmt.dur(s.avg_hold_sec)], ['Average hold time (Winning trades)', fmt.dur(s.avg_hold_win_sec)],
    ['Average hold time (Losing trades)', fmt.dur(s.avg_hold_loss_sec)], ['Average trade P&L', fmt.money(s.avg_net_trade)],
    ['Profit factor', fmt.num(s.profit_factor)], ['Trade expectancy', fmt.money(s.expectancy)],
  ];
  const right: [string, string][] = [
    ['Total trading days', String(s.trading_days)], ['Winning days', String(s.winning_days)],
    ['Losing days', String(s.losing_days)], ['Breakeven days', String(s.breakeven_days)],
    ['Max consecutive winning days', String(s.max_consecutive_winning_days)], ['Max consecutive losing days', String(s.max_consecutive_losing_days)],
    ['Average daily P&L', fmt.money(s.avg_daily_pnl)], ['Average winning day P&L', fmt.money(s.avg_winning_day)],
    ['Average losing day P&L', fmt.money(s.avg_losing_day)], ['Largest profitable day', fmt.money(s.largest_winning_day)],
    ['Largest losing day', fmt.money(s.largest_losing_day)], ['Average daily win/loss', fmt.num(s.avg_daily_win_loss)],
    ['Day win %', fmt.pct(s.day_win_rate)], ['Trade win %', fmt.pct(s.win_rate)],
    ['Average planned R-Multiple', fmt.r(s.avg_planned_r)], ['Average realized R-Multiple', fmt.r(s.avg_realized_r)],
    ['Max drawdown', fmt.money(s.max_drawdown)], ['Average drawdown', fmt.money(s.avg_drawdown)],
  ];
  const list = (rows: [string, string][]) => (
    <dl>{rows.map(([k, v]) => <div key={k} className="flex justify-between border-b border-line py-2 text-sm"><dt className="text-muted">{k}</dt><dd>{v}</dd></div>)}</dl>
  );
  return (
    <div className="space-y-3">
      <Card title="Your stats">
        <div className="p-4">
          <div className="mb-4 flex flex-wrap gap-10">
            <div><div className="label">Best month</div><div className={`text-lg font-semibold ${tone(best?.net_pnl)}`}>{fmt.money(best?.net_pnl)}</div><div className="text-xs text-muted">in {best?.key}</div></div>
            <div><div className="label">Lowest month</div><div className={`text-lg font-semibold ${tone(worst?.net_pnl)}`}>{fmt.money(worst?.net_pnl)}</div><div className="text-xs text-muted">in {worst?.key}</div></div>
            <div><div className="label">Average</div><div className={`text-lg font-semibold ${tone(avgMonth)}`}>{fmt.money(avgMonth)}</div><div className="text-xs text-muted">per month</div></div>
          </div>
          <div className="grid gap-x-10 md:grid-cols-2">{list(left)}{list(right)}</div>
        </div>
      </Card>
      <Card title="Daily net cumulative P&L"><div className="p-2"><CumulativeChart days={d.daily} height={280} /></div></Card>
    </div>
  );
}

function DayTime({ d }: { d: Stats }) {
  const [sub, setSub] = useState<(typeof SUBS)[number][0]>('days');
  const groups: Group[] = sub === 'days' ? d.by_weekday : sub === 'months' ? d.by_month : sub === 'time' ? d.by_hour : d.by_duration;
  const label = (g: Group) => (sub === 'days' ? fmt.weekday(g.key as number) : sub === 'time' ? `${String(g.key).padStart(2, '0')}:00` : String(g.key));
  const unit = sub === 'days' ? 'day' : sub === 'months' ? 'month' : sub === 'time' ? 'hour' : 'duration';
  const best = [...groups].sort((a, b) => b.net_pnl - a.net_pnl)[0];
  const worst = [...groups].sort((a, b) => a.net_pnl - b.net_pnl)[0];
  const active = [...groups].sort((a, b) => b.trades - a.trades)[0];
  const winner = [...groups].filter((g) => g.wins + g.losses >= 3).sort((a, b) => b.win_rate - a.win_rate)[0];
  const hi = (title: string, g: Group | undefined, sub2: string, cls = 'text-muted') => (
    <div className="card px-4 py-3"><div className="label">{title}</div><div className="mt-1 text-lg font-semibold">{g ? label(g) : '—'}</div><div className={`text-xs ${cls}`}>{g ? sub2 : ''}</div></div>
  );
  return (
    <div className="space-y-3">
      <Tabs value={sub} onChange={setSub} items={SUBS} />
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {hi(`Best performing ${unit}`, best, `${best?.trades} trades · ${fmt.money(best?.net_pnl)}`, tone(best?.net_pnl))}
        {hi(`Least performing ${unit}`, worst, `${worst?.trades} trades · ${fmt.money(worst?.net_pnl)}`, tone(worst?.net_pnl))}
        {hi(`Most active ${unit}`, active, `${active?.trades} trades`)}
        {hi('Best win rate', winner, `${fmt.pct(winner?.win_rate, 0)} / ${winner?.trades} trades`)}
      </div>
      <div className="grid gap-3 xl:grid-cols-3">
        <Card title="Net P&L"><div className="p-2"><Bars data={groups.map((g) => ({ label: label(g), value: g.net_pnl }))} /></div></Card>
        <Card title="Win %"><div className="p-2"><Bars color="#2ebd85" name="Win %" format={(v) => `${v.toFixed(0)}%`} data={groups.map((g) => ({ label: label(g), value: g.win_rate * 100 }))} /></div></Card>
        <Card title="Trade count"><div className="p-2"><Bars color="#7a63f0" name="Trades" format={(v) => String(v)} data={groups.map((g) => ({ label: label(g), value: g.trades }))} /></div></Card>
      </div>
      <GroupTable groups={groups} label={label} head={unit} />
    </div>
  );
}

function Symbols({ d }: { d: Stats }) {
  return (
    <div className="space-y-3">
      <Card title="Net P&L by symbol"><div className="p-2"><Bars data={d.by_symbol.map((g) => ({ label: g.key, value: g.net_pnl }))} /></div></Card>
      <GroupTable groups={d.by_symbol} label={(g) => String(g.key)} head="symbol" />
    </div>
  );
}

function GroupTable({ groups, label, head }: { groups: Group[]; label: (g: Group) => string; head: string }) {
  return (
    <Card>
      <table className="w-full text-sm">
        <thead><tr>{[head, 'Trades', 'Net P&L', 'Win %', 'Profit factor', 'Avg trade P&L', 'Winners', 'Losers'].map((h) => <th key={h} className="th capitalize">{h}</th>)}</tr></thead>
        <tbody>
          {groups.map((g) => (
            <tr key={String(g.key)} className="border-t border-line">
              <td className="td font-medium">{label(g)}</td><td className="td">{g.trades}</td>
              <td className={`td ${tone(g.net_pnl)}`}>{fmt.money(g.net_pnl)}</td><td className="td">{fmt.pct(g.win_rate)}</td>
              <td className="td">{g.profit_factor == null ? 'N/A' : fmt.num(g.profit_factor)}</td>
              <td className={`td ${tone(g.avg_net_trade)}`}>{fmt.money(g.avg_net_trade)}</td><td className="td">{g.wins}</td><td className="td">{g.losses}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}
