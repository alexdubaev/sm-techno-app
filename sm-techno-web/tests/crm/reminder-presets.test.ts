import { describe, expect, it } from 'vitest';
import { REMINDER_PRESETS, reminderPresetDueAt } from '@/components/crm/reminder-presets';

// 23:30 по Москве 30 сентября (UTC+3 без перехода на летнее время).
const lateEvening = new Date('2026-09-30T20:30:00Z');

describe('пресеты времени перезвона', () => {
  it('держит четыре подписи в заданном порядке', () => {
    expect(REMINDER_PRESETS.map(({ key, label }) => [key, label])).toEqual([
      ['hour', 'Через 1 час'],
      ['evening', 'Сегодня вечером'],
      ['tomorrowMorning', 'Завтра утром'],
      ['tomorrowAfternoon', 'Завтра после обеда'],
    ]);
  });

  it('считает время по Москве и возвращает UTC', () => {
    expect(reminderPresetDueAt('hour', lateEvening)).toBe('2026-09-30T21:30:00.000Z');
    expect(reminderPresetDueAt('evening', lateEvening)).toBe('2026-09-30T15:00:00.000Z');
    expect(reminderPresetDueAt('tomorrowMorning', lateEvening)).toBe('2026-10-01T06:00:00.000Z');
    expect(reminderPresetDueAt('tomorrowAfternoon', lateEvening)).toBe('2026-10-01T11:00:00.000Z');
  });

  it('переходит через границу года по московской дате, а не по UTC', () => {
    const newYearsEve = new Date('2026-12-31T20:30:00Z');
    expect(reminderPresetDueAt('tomorrowMorning', newYearsEve)).toBe('2027-01-01T06:00:00.000Z');
  });
});
