// app/src/lib/formatters.ts

export function fmtMs(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  return `${(ms / 60000).toFixed(1)}m`;
}

export function fmtPct(value: number): string {
  return `${Math.round(value)}%`;
}

export function fmtInt(value: number): string {
  return Math.round(value).toLocaleString();
}

export function fmtTokens(value: number): string {
  if (value < 1000) return `${Math.round(value)}`;
  if (value < 1000000) return `${(value / 1000).toFixed(1)}K`;
  return `${(value / 1000000).toFixed(1)}M`;
}

export function fmtMB(value: number): string {
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

export function fmtMinutes(minutes: number): string {
  if (minutes < 60) return `${Math.round(minutes)}m`;
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = Math.round(minutes % 60);
  return `${hours}h ${remainingMinutes}m`;
}
