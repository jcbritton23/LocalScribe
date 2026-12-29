// app/src/components/usage/Charts.tsx
import React from 'react';
import { fmtMs, fmtTokens, fmtInt } from '../../lib/formatters';

import * as Recharts from 'recharts';

// Recharts is now imported directly via ESM
const RechartsComponents = Recharts;

interface CreditsRingProps {
  used: number;
  total: number;
  size?: number;
}

export const CreditsRing: React.FC<CreditsRingProps> = ({ used, total, size = 100 }) => {
  const percentage = (used / total) * 100;
  const circumference = 2 * Math.PI * 45; // radius = 45
  const strokeDasharray = circumference;
  const strokeDashoffset = circumference - (percentage / 100) * circumference;

  return (
    <div className="credits-ring" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox="0 0 100 100" className="credits-ring-svg">
        <circle
          cx="50"
          cy="50"
          r="45"
          stroke="var(--color-border)"
          strokeWidth="8"
          fill="none"
        />
        <circle
          cx="50"
          cy="50"
          r="45"
          stroke="var(--color-accent)"
          strokeWidth="8"
          fill="none"
          strokeDasharray={strokeDasharray}
          strokeDashoffset={strokeDashoffset}
          strokeLinecap="round"
          transform="rotate(-90 50 50)"
        />
        <text
          x="50"
          y="42"
          textAnchor="middle"
          dominantBaseline="middle"
          className="credits-text credits-used"
        >
          {used}
        </text>
        <text
          x="50"
          y="58"
          textAnchor="middle"
          dominantBaseline="middle"
          className="credits-text credits-total"
        >
          /{total}
        </text>
      </svg>
    </div>
  );
};

interface BarDailyProps {
  data: Array<{ day: string; gens: number; msTotalAvg: number }>;
}

export const BarDaily: React.FC<BarDailyProps> = ({ data }) => {
  const chartData = data.map(item => ({
    ...item,
    day: new Date(item.day).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  }));

  // Fallback table if Recharts is not available
  if (!RechartsComponents) {
    return (
      <div className="chart-container">
        <div className="chart-fallback">
          <table>
            <thead>
              <tr>
                <th>Day</th>
                <th>Generations</th>
              </tr>
            </thead>
            <tbody>
              {chartData.map((item, index) => (
                <tr key={index}>
                  <td>{item.day}</td>
                  <td>{item.gens}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  const { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip } = RechartsComponents;

  return (
    <div className="chart-container">
      <ResponsiveContainer width="100%" height={200}>
        <BarChart data={chartData} margin={{ top: 5, right: 30, left: 20, bottom: 5 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" />
          <XAxis
            dataKey="day"
            tick={{ fontSize: 12, fill: 'var(--color-text-muted)' }}
            axisLine={{ stroke: 'var(--color-border)' }}
          />
          <YAxis
            tick={{ fontSize: 12, fill: 'var(--color-text-muted)' }}
            axisLine={{ stroke: 'var(--color-border)' }}
          />
          <Tooltip
            cursor={false}
            isAnimationActive={false}
            offset={10}
            allowEscapeViewBox={{ x: true, y: true }}
            contentStyle={{
              backgroundColor: 'var(--color-card)',
              border: '1px solid var(--color-border)',
              borderRadius: 'var(--radius-md)',
              color: 'var(--color-text)'
            }}
            formatter={(value: any) => [value, 'Generations']}
          />
          <Bar dataKey="gens" fill="var(--color-accent)" radius={[2, 2, 0, 0]} />
        </BarChart>
      </ResponsiveContainer>
      <div className="chart-summary" aria-hidden="true">
        <table>
          <thead>
            <tr>
              <th>Day</th>
              <th>Generations</th>
            </tr>
          </thead>
          <tbody>
            {chartData.map((item, index) => (
              <tr key={index}>
                <td>{item.day}</td>
                <td>{item.gens}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

interface SparklineProps {
  data: Array<{ x: number; y: number }>;
}

export const Sparkline: React.FC<SparklineProps> = ({ data }) => {
  if (!RechartsComponents) return null;
  const { ResponsiveContainer, LineChart, Line } = RechartsComponents;

  return (
    <div className="sparkline-container">
      <ResponsiveContainer width="100%" height={40}>
        <LineChart data={data} margin={{ top: 5, right: 5, left: 5, bottom: 5 }}>
          <Line
            type="monotone"
            dataKey="y"
            stroke="var(--color-accent)"
            strokeWidth={2}
            dot={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
};

interface StackedByTemplateProps {
  data: Array<{ template: string; gens: number }>;
}

export const StackedByTemplate: React.FC<StackedByTemplateProps> = ({ data }) => {
  // Fallback table if Recharts is not available
  if (!RechartsComponents) {
    return (
      <div className="chart-container">
        <div className="chart-fallback">
          <table>
            <thead>
              <tr>
                <th>Template</th>
                <th>Generations</th>
              </tr>
            </thead>
            <tbody>
              {data.map((item, index) => (
                <tr key={index}>
                  <td>{item.template}</td>
                  <td>{item.gens}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  const { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip } = RechartsComponents;

  return (
    <div className="chart-container">
      <ResponsiveContainer width="100%" height={200}>
        <BarChart data={data} margin={{ top: 5, right: 30, left: 20, bottom: 5 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" />
          <XAxis
            dataKey="template"
            tick={{ fontSize: 12, fill: 'var(--color-text-muted)' }}
            axisLine={{ stroke: 'var(--color-border)' }}
          />
          <YAxis
            tick={{ fontSize: 12, fill: 'var(--color-text-muted)' }}
            axisLine={{ stroke: 'var(--color-border)' }}
          />
          <Tooltip
            cursor={false}
            isAnimationActive={false}
            offset={10}
            allowEscapeViewBox={{ x: true, y: true }}
            contentStyle={{
              backgroundColor: 'var(--color-card)',
              border: '1px solid var(--color-border)',
              borderRadius: 'var(--radius-md)',
              color: 'var(--color-text)'
            }}
            formatter={(value: any) => [value, 'Generations']}
          />
          <Bar dataKey="gens" fill="var(--color-accent)" radius={[2, 2, 0, 0]} />
        </BarChart>
      </ResponsiveContainer>
      <div className="chart-summary" aria-hidden="true">
        <table>
          <thead>
            <tr>
              <th>Template</th>
              <th>Generations</th>
            </tr>
          </thead>
          <tbody>
            {data.map((item, index) => (
              <tr key={index}>
                <td>{item.template}</td>
                <td>{item.gens}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

interface DonutEngineMixProps {
  data: Array<{ name: string; value: number }>;
}

export const DonutEngineMix: React.FC<DonutEngineMixProps> = ({ data }) => {
  const colors = ['var(--color-accent)', 'var(--color-warn)'];

  // Fallback table if Recharts is not available
  if (!RechartsComponents) {
    return (
      <div className="chart-container">
        <div className="chart-fallback">
          <div className="chart-legend">
            {data.map((item, index) => (
              <div key={index} className="legend-item">
                <div
                  className="legend-color"
                  style={{ backgroundColor: colors[index % colors.length] }}
                />
                <span className="legend-label">{item.name}</span>
                <span className="legend-value">{item.value}</span>
              </div>
            ))}
          </div>
          <table>
            <thead>
              <tr>
                <th>Engine</th>
                <th>Uses</th>
              </tr>
            </thead>
            <tbody>
              {data.map((item, index) => (
                <tr key={index}>
                  <td>{item.name}</td>
                  <td>{item.value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  const { ResponsiveContainer, PieChart, Pie, Cell, Tooltip } = RechartsComponents;

  return (
    <div className="chart-container">
      <ResponsiveContainer width="100%" height={200}>
        <PieChart>
          <Pie
            data={data}
            cx="50%"
            cy="50%"
            innerRadius={40}
            outerRadius={80}
            paddingAngle={2}
            dataKey="value"
          >
            {data.map((entry, index) => (
              <Cell key={`cell-${index}`} fill={colors[index % colors.length]} />
            ))}
          </Pie>
          <Tooltip
            isAnimationActive={false}
            offset={10}
            allowEscapeViewBox={{ x: true, y: true }}
            contentStyle={{
              backgroundColor: 'var(--color-card)',
              border: '1px solid var(--color-border)',
              borderRadius: 'var(--radius-md)',
              color: 'var(--color-text)'
            }}
            formatter={(value: any) => [value, 'Uses']}
          />
        </PieChart>
      </ResponsiveContainer>
      <div className="chart-legend">
        {data.map((item, index) => (
          <div key={index} className="legend-item">
            <div
              className="legend-color"
              style={{ backgroundColor: colors[index % colors.length] }}
            />
            <span className="legend-label">{item.name}</span>
            <span className="legend-value">{item.value}</span>
          </div>
        ))}
      </div>
      <div className="chart-summary" aria-hidden="true">
        <table>
          <thead>
            <tr>
              <th>Engine</th>
              <th>Uses</th>
            </tr>
          </thead>
          <tbody>
            {data.map((item, index) => (
              <tr key={index}>
                <td>{item.name}</td>
                <td>{item.value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
