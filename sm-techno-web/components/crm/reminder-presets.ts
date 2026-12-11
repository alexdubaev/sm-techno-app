export type ReminderPresetKey = 'hour' | 'evening' | 'tomorrowMorning' | 'tomorrowAfternoon';

export const REMINDER_PRESETS: { key: ReminderPresetKey; label: string }[] = [
  { key: 'hour', label: 'Через 1 час' },
  { key: 'evening', label: 'Сегодня вечером' },
  { key: 'tomorrowMorning', label: 'Завтра утром' },
  { key: 'tomorrowAfternoon', label: 'Завтра после обеда' },
];

const HOUR = 3_600_000;
// Москва без перехода на летнее время: UTC+3 круглый год.
const MOSCOW_OFFSET = 3 * HOUR;

/** Момент напоминания в UTC (ISO). «Своё время» вводится вручную и пресетом не является. */
export function reminderPresetDueAt(key: ReminderPresetKey, now: Date): string {
  if (key === 'hour') return new Date(now.getTime() + HOUR).toISOString();
  const moscowDay = Math.floor((now.getTime() + MOSCOW_OFFSET) / (24 * HOUR));
  const [dayShift, hour] = { evening: [0, 18], tomorrowMorning: [1, 9], tomorrowAfternoon: [1, 14] }[key];
  return new Date((moscowDay + dayShift) * 24 * HOUR + hour * HOUR - MOSCOW_OFFSET).toISOString();
}
