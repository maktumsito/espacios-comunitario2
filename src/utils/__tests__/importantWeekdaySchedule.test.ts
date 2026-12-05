import { describe, expect, it } from 'vitest';
import { importantReminderDates, importantReminderLabel, nextImportantDispatchDate } from '../activityDispatchSelection';

describe('important weekday reminders', () => {
  it('advances weekend notices and collapses Monday notices into one Friday entry', () => {
    const cases = [
      ['2027-01-09', ['2027-01-06', '2027-01-08']],
      ['2027-01-10', ['2027-01-07', '2027-01-08']],
      ['2027-01-11', ['2027-01-08']],
      ['2027-01-12', ['2027-01-08', '2027-01-11']],
      ['2027-01-13', ['2027-01-08', '2027-01-12']],
      ['2027-01-14', ['2027-01-11', '2027-01-13']],
      ['2027-01-15', ['2027-01-12', '2027-01-14']],
    ] as const;
    const days = Array.from({ length: 14 }, (_, index) => `2027-01-${String(index + 1).padStart(2, '0')}`);
    for (const [event, expected] of cases) {
      expect(days.filter(day => importantReminderDates(day).includes(event)), event).toEqual(expected);
    }
  });

  it('crosses years and uses the actual anticipation label', () => {
    expect(importantReminderDates('2027-12-31')).toEqual(['2028-01-01', '2028-01-02', '2028-01-03', '2028-01-04', '2028-01-05']);
    expect(importantReminderLabel('2028-01-05', '2027-12-31')).toBe('En 5 días');
    expect(nextImportantDispatchDate('2028-01-01')).toBe('2028-01-03');
    expect(nextImportantDispatchDate('2028-01-02')).toBe('2028-01-03');
    expect(importantReminderDates('2028-01-01')).toEqual([]);
    expect(importantReminderDates('2028-01-02')).toEqual([]);
  });
});
