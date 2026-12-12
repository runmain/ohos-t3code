export function formatTurnStart(startedAt: number, language: string): string {
  const start = new Date(startedAt);
  const today = new Date();
  if (start.toDateString() === today.toDateString()) {
    return start.toLocaleTimeString(language || undefined, { hour: '2-digit', minute: '2-digit' });
  }
  return start.toLocaleString(language || undefined, {
    year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

export function formatTurnDuration(durationMs: number, language: string): string {
  const seconds = Math.max(0, Math.floor(durationMs / 1000));
  const minutes = Math.floor(seconds / 60);
  const locale = language || new Intl.NumberFormat().resolvedOptions().locale;
  const part = (value: number, unit: string): string => new Intl.NumberFormat(locale, {
    style: 'unit', unit, unitDisplay: 'narrow', useGrouping: false,
  }).format(value);
  const separator = locale.startsWith('zh') ? '' : ' ';
  if (minutes >= 60) return part(Math.floor(minutes / 60), 'hour') + separator + part(minutes % 60, 'minute');
  if (minutes > 0) return part(minutes, 'minute') + separator + part(seconds % 60, 'second');
  return part(seconds, 'second');
}

export function formatTurnCompletedAt(completedAt: number): string {
  const end = new Date(completedAt);
  const pad = (value: number): string => value.toString().padStart(2, '0');
  return `${pad(end.getMonth() + 1)}-${pad(end.getDate())} ${pad(end.getHours())}:${pad(end.getMinutes())}:${pad(end.getSeconds())}`;
}
