import './test-env-setup';

import { describe, it, expect } from 'vitest';
import { resolveBusinessDay, effectiveBusinessDay } from '../../src/modules/orders/business-day';

describe('resolveBusinessDay', () => {
  it('uses the local date, not the UTC date, near midnight UTC', () => {
    // 2026-08-10T05:30:00Z es 2026-08-09T23:30:00 en America/El_Salvador (UTC-6):
    // en UTC ya es dia 10, pero localmente todavia es dia 9.
    const now = new Date('2026-08-10T05:30:00Z');
    expect(resolveBusinessDay(now, 'America/El_Salvador')).toBe('2026-08-09');
  });

  it('falls back to UTC without throwing for an invalid timezone', () => {
    const now = new Date('2026-08-10T05:30:00Z');
    expect(() => resolveBusinessDay(now, 'Not/A_Timezone')).not.toThrow();
    expect(resolveBusinessDay(now, 'Not/A_Timezone')).toBe('2026-08-10');
  });
});

describe('effectiveBusinessDay', () => {
  it('returns the same day when nothing is closed', () => {
    expect(effectiveBusinessDay('2026-08-10', [])).toBe('2026-08-10');
  });

  it('advances one day when the current day is closed', () => {
    expect(effectiveBusinessDay('2026-08-10', ['2026-08-10'])).toBe('2026-08-11');
  });

  it('advances two days when two consecutive days are closed', () => {
    expect(effectiveBusinessDay('2026-08-10', ['2026-08-10', '2026-08-11'])).toBe('2026-08-12');
  });

  it('caps advancement at 7 iterations', () => {
    const closedDays = [
      '2026-08-10',
      '2026-08-11',
      '2026-08-12',
      '2026-08-13',
      '2026-08-14',
      '2026-08-15',
      '2026-08-16',
      '2026-08-17',
    ];
    // 7 avances desde 08-10 llegan a 08-17, que tambien esta cerrado, pero el
    // tope corta ahi en vez de seguir buscando un dia libre.
    expect(effectiveBusinessDay('2026-08-10', closedDays)).toBe('2026-08-17');
  });
});
