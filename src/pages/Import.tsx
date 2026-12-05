import { useState } from 'react';
import { useFilters } from '../filters.tsx';
import { Card, Page } from '../ui.tsx';

type Result = { found: number; inserted: number; matched: number; duplicates: number; open_positions: number; skipped_rows: number };

export default function ImportPage() {
  const { meta, reloadMeta } = useFilters();
  const live = meta?.accounts.filter((a) => a.kind === 'live') ?? [];
  const [account, setAccount] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState('');
  const accountId = account || String(live[0]?.id ?? '');

  const upload = async (file: File) => {
    setBusy(true); setError(''); setResult(null);
    try {
      const res = await fetch(`/api/import/mt5?account=${accountId}`, { method: 'POST', headers: { 'Content-Type': 'text/csv' }, body: await file.text() });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setResult(data);
      reloadMeta();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page crumb="Tracking" title="Trading accounts">
      <div className="grid gap-3 lg:grid-cols-2">
        <Card title="Accounts">
          <table className="w-full text-sm">
            <thead><tr><th className="th">Name</th><th className="th">Broker</th><th className="th">Type</th></tr></thead>
            <tbody>{meta?.accounts.map((a) => <tr key={a.id} className="border-t border-line"><td className="td font-medium">{a.name}</td><td className="td">{a.broker || '—'}</td><td className="td">{a.kind === 'live' ? 'Journal' : 'Backtesting'}</td></tr>)}</tbody>
          </table>
        </Card>

        <Card title="Import from MT5">
          <div className="space-y-3 p-4 text-sm">
            <ol className="list-decimal space-y-1.5 pl-5 leading-relaxed text-muted">
              <li>在 Windows 的 MT5 裡執行 <code className="text-ink">ExportDeals</code> 腳本（放法見專案的 <code className="text-ink">mt5/README.md</code>）。</li>
              <li>把產生的 <code className="text-ink">tj_deals.csv</code> 拿到這台電腦。</li>
              <li>在下面選檔。重複匯入同一份檔案不會產生重複交易。</li>
            </ol>
            <div className="flex flex-wrap items-center gap-2">
              <select className="field" value={accountId} onChange={(e) => setAccount(e.target.value)} aria-label="Account">
                {live.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
              <label className={`btn-primary ${busy || !accountId ? 'pointer-events-none opacity-50' : ''}`}>
                {busy ? 'Importing…' : 'Choose CSV file'}
                <input type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => { const file = e.target.files?.[0]; if (file) upload(file); e.target.value = ''; }} />
              </label>
            </div>
            {error && <div className="rounded-lg border border-neg/50 bg-neg-soft px-3 py-2 text-neg">{error}</div>}
            {result && (
              <div className="rounded-lg border border-line bg-panel2 px-3 py-2 leading-relaxed">
                檔案裡有 <b>{result.found}</b> 筆已平倉交易：新增 <b className="text-pos">{result.inserted}</b> 筆、
                對上既有紀錄並更新 <b>{result.matched}</b> 筆、已匯過略過 <b>{result.duplicates}</b> 筆。
                {result.open_positions > 0 && <> 另有 {result.open_positions} 個還沒平倉的部位沒匯入。</>}
              </div>
            )}
          </div>
        </Card>
      </div>
    </Page>
  );
}
