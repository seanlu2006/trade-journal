import { Link, useNavigate } from 'react-router';
import { fmt, tone, useApi, type Stats, type Trade } from '../api.ts';
import { FilterBar, useFilters } from '../filters.tsx';
import { Card, Empty, Loading, MonthCalendar, Page, StatCards } from '../ui.tsx';
import { Bars, CumulativeChart, DrawdownChart, TimeScatter } from '../charts.tsx';

export default function Dashboard() {
  const f = useFilters();
  const nav = useNavigate();
  const { data: stats } = useApi<Stats>(`/stats?${f.qs}`);
  const { data: trades } = useApi<Trade[]>(`/trades?${f.qs}`);
  if (!stats || !trades) return <Page crumb="Tracking" title="Dashboard"><Loading /></Page>;
  const s = stats.summary;

  return (
    <Page crumb={f.kind === 'live' ? 'Tracking' : 'Backtesting'} title="Dashboard" right={<FilterBar />}>
      {s.total_trades === 0 ? (
        <Card><Empty>這個篩選條件下沒有交易。到 <Link className="text-accent" to="/import">Trading accounts</Link> 匯入，或把篩選清掉。</Empty></Card>
      ) : (
        <div className="space-y-3">
          <StatCards s={s} />
          <div className="grid gap-3 xl:grid-cols-3">
            <Card title="Daily net cumulative P&L"><div className="p-2"><CumulativeChart days={stats.daily} /></div></Card>
            <Card title="Net daily P&L">
              <div className="p-2"><Bars data={stats.daily.map((d) => ({ label: fmt.shortDate(d.date), value: d.pnl }))} /></div>
            </Card>
            <Card title="Recent trades" right={<Link to="/trades?view=all" className="text-xs text-accent">View more</Link>}>
              <div className="max-h-[256px] overflow-y-auto">
                <table className="w-full text-sm">
                  <thead className="sticky top-0 bg-panel"><tr><th className="th">Close date</th><th className="th">Symbol</th><th className="th text-right">Net P&L</th></tr></thead>
                  <tbody>
                    {trades.slice(0, 20).map((t) => (
                      <tr key={t.id} className="cursor-pointer border-t border-line hover:bg-panel2" onClick={() => nav(`/trades/${t.id}`)}>
                        <td className="td">{fmt.date(t.date)}</td>
                        <td className="td font-medium">{t.symbol}</td>
                        <td className={`td text-right ${tone(t.net_pnl)}`}>{fmt.money(t.net_pnl)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          </div>
          <div className="grid gap-3 xl:grid-cols-3">
            <Card className="xl:col-span-2"><MonthCalendar days={stats.daily} onPick={(d) => nav(`/trades?day=${d}`)} /></Card>
            <div className="space-y-3">
              <Card title="Drawdown"><div className="p-2"><DrawdownChart days={stats.daily} height={200} /></div></Card>
              <Card title="Trade time performance">
                <div className="p-2">
                  <TimeScatter height={200} points={trades.map((t) => {
                    const [h, m] = t.open_clock.split(':').map(Number);
                    return { x: h + m / 60, y: t.net_pnl };
                  })} />
                </div>
              </Card>
            </div>
          </div>
          <div className="grid gap-3 xl:grid-cols-2">
            <Card title="Trade duration performance">
              <div className="p-2"><Bars height={200} data={stats.by_duration.map((g) => ({ label: g.key, value: g.net_pnl }))} /></div>
            </Card>
            <Card title="Performance by weekday">
              <div className="p-2"><Bars height={200} data={stats.by_weekday.map((g) => ({ label: fmt.weekday(g.key), value: g.net_pnl }))} /></div>
            </Card>
          </div>
        </div>
      )}
    </Page>
  );
}
