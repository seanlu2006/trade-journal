// 外框：左邊側欄＋右邊內容
import { NavLink, Route, Routes } from 'react-router';
import { useFilters } from './filters.tsx';
import Dashboard from './pages/Dashboard.tsx';
import Trades from './pages/Trades.tsx';
import TradeDetail from './pages/TradeDetail.tsx';
import Notebook from './pages/Notebook.tsx';
import Reports from './pages/Reports.tsx';
import { StrategyList, StrategyDetail } from './pages/Strategies.tsx';
import ImportPage from './pages/Import.tsx';
import Sessions from './pages/Sessions.tsx';
import Replay from './pages/Replay.tsx';

const NAV: [string, string, string][] = [
  ['/', 'Dashboard', '▦'],
  ['/trades', 'Trades', '☰'],
  ['/notebook', 'Notebook', '✎'],
  ['/reports', 'Reports', '◔'],
  ['/strategies', 'Strategies', '◈'],
  ['/sessions', 'Replay sessions', '▶'],
  ['/import', 'Trading accounts', '⇪'],
];

export default function App() {
  return (
    <Routes>
      <Route path="/sessions/:id" element={<Replay />} />
      <Route path="*" element={<Shell />} />
    </Routes>
  );
}

function Shell() {
  const f = useFilters();
  return (
    <div className="flex h-full">
      <aside className="flex w-52 shrink-0 flex-col border-r border-line bg-panel">
        <div className="px-4 pb-3 pt-4 text-[15px] font-semibold tracking-wide">Trade Journal</div>
        <div className="mx-3 mb-3 flex overflow-hidden rounded-lg border border-line text-xs">
          {(['live', 'backtest'] as const).map((k) => (
            <button key={k} onClick={() => f.set({ kind: k })}
              className={`flex-1 py-1.5 ${f.kind === k ? 'bg-accent text-white' : 'bg-panel2 text-muted hover:text-ink'}`}>
              {k === 'live' ? 'Journal' : 'Backtesting'}
            </button>
          ))}
        </div>
        <nav className="flex flex-col gap-0.5 px-2">
          {NAV.map(([to, label, icon]) => (
            <NavLink key={to} to={to} end={to === '/'}
              className={({ isActive }) => `flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm ${isActive ? 'bg-panel2 font-medium text-ink' : 'text-muted hover:bg-panel2/60 hover:text-ink'}`}>
              <span className="w-4 text-center text-[13px]" aria-hidden>{icon}</span>
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="mt-auto px-4 py-3 text-[11px] leading-relaxed text-muted">
          資料存在本機 <code>data/journal.db</code>
          <br />時區 {f.meta?.timezone ?? '…'}
        </div>
      </aside>
      <main className="min-w-0 flex-1 overflow-y-auto">
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/trades" element={<Trades />} />
          <Route path="/trades/:id" element={<TradeDetail />} />
          <Route path="/notebook" element={<Notebook />} />
          <Route path="/reports" element={<Reports />} />
          <Route path="/strategies" element={<StrategyList />} />
          <Route path="/strategies/:id" element={<StrategyDetail />} />
          <Route path="/import" element={<ImportPage />} />
          <Route path="/sessions" element={<Sessions />} />
        </Routes>
      </main>
    </div>
  );
}
