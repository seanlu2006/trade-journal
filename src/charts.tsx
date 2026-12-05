// 圖表（Recharts 的薄包裝，統一配色與格式）
import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, ReferenceLine, ResponsiveContainer,
  Scatter, ScatterChart, Tooltip, XAxis, YAxis,
} from 'recharts';
import { fmt, type DayPoint } from './api.ts';

const GRID = '#27272e';
const AXIS = { fontSize: 11, fill: '#8c8c99' };
const tip = {
  contentStyle: { background: '#1c1c21', border: '1px solid #27272e', borderRadius: 8, fontSize: 12 },
  labelStyle: { color: '#8c8c99' },
  itemStyle: { color: '#e8e8ec' },
};
const money0 = (v: number) => fmt.money(v, 0);

export function CumulativeChart({ days, height = 240 }: { days: DayPoint[]; height?: number }) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <AreaChart data={days} margin={{ top: 8, right: 12, bottom: 0, left: 4 }}>
        <defs>
          <linearGradient id="cum" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#2ebd85" stopOpacity={0.55} />
            <stop offset="100%" stopColor="#2ebd85" stopOpacity={0.03} />
          </linearGradient>
        </defs>
        <CartesianGrid stroke={GRID} strokeDasharray="3 3" vertical={false} />
        <XAxis dataKey="date" tick={AXIS} tickFormatter={fmt.shortDate} minTickGap={50} axisLine={false} tickLine={false} />
        <YAxis tick={AXIS} tickFormatter={money0} width={52} axisLine={false} tickLine={false} />
        <ReferenceLine y={0} stroke="#55555f" />
        <Tooltip {...tip} labelFormatter={(d) => fmt.longDate(String(d))} formatter={(v) => [fmt.money(Number(v)), 'Cumulative P&L']} />
        <Area isAnimationActive={false} type="monotone" dataKey="cumulative" stroke="#2ebd85" strokeWidth={1.8} fill="url(#cum)" />
      </AreaChart>
    </ResponsiveContainer>
  );
}

export function DrawdownChart({ days, height = 240 }: { days: DayPoint[]; height?: number }) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <AreaChart data={days} margin={{ top: 8, right: 12, bottom: 0, left: 4 }}>
        <defs>
          <linearGradient id="dd" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#f0566a" stopOpacity={0.05} />
            <stop offset="100%" stopColor="#f0566a" stopOpacity={0.55} />
          </linearGradient>
        </defs>
        <CartesianGrid stroke={GRID} strokeDasharray="3 3" vertical={false} />
        <XAxis dataKey="date" tick={AXIS} tickFormatter={fmt.shortDate} minTickGap={50} axisLine={false} tickLine={false} />
        <YAxis tick={AXIS} tickFormatter={money0} width={52} axisLine={false} tickLine={false} />
        <Tooltip {...tip} labelFormatter={(d) => fmt.longDate(String(d))} formatter={(v) => [fmt.money(Number(v)), 'Drawdown']} />
        <Area isAnimationActive={false} type="monotone" dataKey="drawdown" stroke="#7a63f0" strokeWidth={1.5} fill="url(#dd)" />
      </AreaChart>
    </ResponsiveContainer>
  );
}

type BarDatum = { label: string; value: number };

/** 長條圖：正值綠、負值紅；color 指定時全部同色（用在勝率、筆數） */
export function Bars({ data, height = 240, format = money0, name = 'Net P&L', color }: { data: BarDatum[]; height?: number; format?: (v: number) => string; name?: string; color?: string }) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 4 }}>
        <CartesianGrid stroke={GRID} strokeDasharray="3 3" vertical={false} />
        <XAxis dataKey="label" tick={AXIS} axisLine={false} tickLine={false} minTickGap={12} />
        <YAxis tick={AXIS} tickFormatter={format} width={52} axisLine={false} tickLine={false} />
        <ReferenceLine y={0} stroke="#55555f" />
        <Tooltip {...tip} cursor={{ fill: '#ffffff0d' }} formatter={(v) => [format(Number(v)), name]} />
        <Bar isAnimationActive={false} dataKey="value" radius={[3, 3, 0, 0]} maxBarSize={46}>
          {data.map((d, i) => <Cell key={i} fill={color ?? (d.value >= 0 ? '#2ebd85' : '#f0566a')} />)}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

/** 散點圖：x = 進場時間（小時），y = 該筆損益 */
export function TimeScatter({ points, height = 240 }: { points: { x: number; y: number }[]; height?: number }) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <ScatterChart margin={{ top: 8, right: 12, bottom: 0, left: 4 }}>
        <CartesianGrid stroke={GRID} strokeDasharray="3 3" />
        <XAxis type="number" dataKey="x" domain={[0, 24]} ticks={[0, 4, 8, 12, 16, 20, 24]} tick={AXIS} tickFormatter={(h) => `${String(h).padStart(2, '0')}:00`} axisLine={false} tickLine={false} />
        <YAxis type="number" dataKey="y" tick={AXIS} tickFormatter={money0} width={52} axisLine={false} tickLine={false} />
        <ReferenceLine y={0} stroke="#55555f" />
        <Tooltip {...tip} cursor={{ strokeDasharray: '3 3' }}
          formatter={(v, n) => (n === 'x' ? [`${String(Math.floor(Number(v))).padStart(2, '0')}:${String(Math.round((Number(v) % 1) * 60)).padStart(2, '0')}`, 'Entry time'] : [fmt.money(Number(v)), 'Net P&L'])} />
        <Scatter data={points} isAnimationActive={false}>
          {points.map((p, i) => <Cell key={i} fill={p.y >= 0 ? '#2ebd85' : '#f0566a'} />)}
        </Scatter>
      </ScatterChart>
    </ResponsiveContainer>
  );
}

/** 迷你走勢：一串數字畫成一條線（不帶座標軸） */
export function Spark({ values, width = 220, height = 90 }: { values: number[]; width?: number; height?: number }) {
  const pts = [0, ...values];
  const min = Math.min(...pts), max = Math.max(...pts);
  const span = max - min || 1;
  const x = (i: number) => (i / Math.max(pts.length - 1, 1)) * width;
  const y = (v: number) => height - 6 - ((v - min) / span) * (height - 12);
  const line = pts.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const end = pts[pts.length - 1];
  const color = end >= 0 ? '#2ebd85' : '#f0566a';
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden>
      <path d={`${line} L${width},${y(0)} L0,${y(0)} Z`} fill={color} opacity="0.22" />
      <path d={line} fill="none" stroke={color} strokeWidth="1.5" />
      <line x1="0" x2={width} y1={y(0)} y2={y(0)} stroke="#55555f" strokeDasharray="2 3" />
    </svg>
  );
}
