import { describe, expect, it } from 'vitest';
import { endOfCalendarYear } from '../recurrenceDates';

describe('end of recurrence year', () => {
  it.each([
    ['2026-12-30', '2026-12-31'],
    ['2027-01-01', '2027-12-31'],
    ['2028-02-29', '2028-12-31'],
  ])('uses the year of %s', (start, expected) => {
    expect(endOfCalendarYear(start)).toBe(expected);
  });
});
