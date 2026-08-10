import { describe, it, expect } from 'vitest';
import { parseReservationDateTime, formatReservationDateTime } from '../../src/shared/utils/reservation-parser';

describe('parseReservationDateTime', () => {
  const now = new Date('2025-08-15T14:30:00Z');
  const timeZone = 'UTC';

  describe('today', () => {
    it('parses "hoy a las 20:30"', () => {
      const result = parseReservationDateTime('hoy a las 20:30', now, timeZone);
      expect(result).not.toBeNull();
      if (result) {
        expect(result.getTime()).toBeGreaterThan(now.getTime());
      }
    });

    it('parses "hoy 20:30"', () => {
      const result = parseReservationDateTime('hoy 20:30', now, timeZone);
      expect(result).not.toBeNull();
    });

    it('parses "hoy 20.30"', () => {
      const result = parseReservationDateTime('hoy 20.30', now, timeZone);
      expect(result).not.toBeNull();
    });

    it('parses "hoy 8pm"', () => {
      const result = parseReservationDateTime('hoy 8pm', now, timeZone);
      expect(result).not.toBeNull();
    });

    it('returns null if time is in the past', () => {
      const resultNow = parseReservationDateTime('hoy a las 14', new Date('2025-08-15T15:00:00Z'), timeZone);
      expect(resultNow).toBeNull();
    });
  });

  describe('tomorrow', () => {
    it('parses "manana a las 8"', () => {
      const result = parseReservationDateTime('manana a las 8', now, timeZone);
      expect(result).not.toBeNull();
      if (result) {
        const daysDiff = Math.floor((result.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
        expect(daysDiff).toBeGreaterThanOrEqual(0);
        expect(daysDiff).toBeLessThan(3);
      }
    });

    it('parses "mañana a las 8"', () => {
      const result = parseReservationDateTime('mañana a las 8', now, timeZone);
      expect(result).not.toBeNull();
    });

    it('parses "manana 8 am"', () => {
      const result = parseReservationDateTime('manana 8 am', now, timeZone);
      expect(result).not.toBeNull();
    });

    it('parses "manana 8:30pm"', () => {
      const result = parseReservationDateTime('manana 8:30pm', now, timeZone);
      expect(result).not.toBeNull();
    });
  });

  describe('day after tomorrow', () => {
    it('parses "pasado manana a las 8"', () => {
      const result = parseReservationDateTime('pasado manana a las 8', now, timeZone);
      expect(result).not.toBeNull();
    });

    it('parses "pasado mañana a las 8"', () => {
      const result = parseReservationDateTime('pasado mañana a las 8', now, timeZone);
      expect(result).not.toBeNull();
    });
  });

  describe('day of week', () => {
    it('parses "viernes a las 8"', () => {
      const result = parseReservationDateTime('viernes a las 8', now, timeZone);
      expect(result).not.toBeNull();
    });

    it('parses "el lunes 20:30"', () => {
      const result = parseReservationDateTime('el lunes 20:30', now, timeZone);
      expect(result).not.toBeNull();
    });

    it('parses "sabado 8 de la noche"', () => {
      const result = parseReservationDateTime('sabado 8 de la noche', now, timeZone);
      expect(result).not.toBeNull();
    });

    it('parses "domingo 8 de la tarde"', () => {
      const result = parseReservationDateTime('domingo 8 de la tarde', now, timeZone);
      expect(result).not.toBeNull();
    });

    it('parses "martes 8 de la manana"', () => {
      const result = parseReservationDateTime('martes 8 de la manana', now, timeZone);
      expect(result).not.toBeNull();
    });
  });

  describe('date formats', () => {
    it('parses "20/8 a las 20:30" in current year', () => {
      const result = parseReservationDateTime('20/8 a las 20:30', now, timeZone);
      expect(result).not.toBeNull();
    });

    it('parses "20-8 a las 20:30"', () => {
      const result = parseReservationDateTime('20-8 a las 20:30', now, timeZone);
      expect(result).not.toBeNull();
    });

    it('parses "20/8/2025 a las 20:30"', () => {
      const result = parseReservationDateTime('20/8/2025 a las 20:30', now, timeZone);
      expect(result).not.toBeNull();
    });

    it('rolls over to next year if DD/MM has passed', () => {
      const nowAugust25 = new Date('2025-08-25T14:30:00Z');
      const result = parseReservationDateTime('15/8 a las 20:30', nowAugust25, timeZone);
      expect(result).not.toBeNull();
      if (result) {
        const parts = result.toISOString().split('-');
        expect(parts[0]).toBe('2026');
      }
    });

    it('parses "20h" as 20:00 (hour format)', () => {
      const result = parseReservationDateTime('20/8 20h', now, timeZone);
      expect(result).not.toBeNull();
    });

    it('does not confuse the day number with the requested clock time', () => {
      const result = parseReservationDateTime('20/8 a las 20:30', now, timeZone);
      expect(result?.toISOString()).toBe('2025-08-20T20:30:00.000Z');
    });
  });

  describe('hour only formats', () => {
    it('parses "8 y media" as 8:30 PM by default', () => {
      const result = parseReservationDateTime('8 y media', now, timeZone);
      expect(result).not.toBeNull();
    });

    it('defaults to PM for hours 1-11 without marker', () => {
      const result = parseReservationDateTime('8', now, timeZone);
      expect(result).not.toBeNull();
    });
  });

  describe('ambiguous or invalid', () => {
    it('returns null for unrecognized formats', () => {
      const result = parseReservationDateTime('foo bar baz', now, timeZone);
      expect(result).toBeNull();
    });

    it('returns null for invalid dates', () => {
      const result = parseReservationDateTime('31/2 a las 8', now, timeZone);
      expect(result).toBeNull();
    });

    it('returns null for empty string', () => {
      const result = parseReservationDateTime('', now, timeZone);
      expect(result).toBeNull();
    });
  });

  describe('midnight crossing', () => {
    it('handles times near midnight', () => {
      const almostMidnight = new Date('2025-08-15T23:30:00Z');
      const result = parseReservationDateTime('manana a las 1', almostMidnight, timeZone);
      expect(result).not.toBeNull();
    });
  });

  describe('DST transitions', () => {
    it('handles DST forward transition in America/Mexico_City', () => {
      const dstDate = new Date('2025-03-08T14:30:00Z');
      const result = parseReservationDateTime('hoy a las 18:00', dstDate, 'America/Mexico_City');
      expect(result).not.toBeNull();
    });

    it('handles DST backward transition in America/Mexico_City', () => {
      const dstDate = new Date('2025-11-02T14:30:00Z');
      const result = parseReservationDateTime('hoy a las 18:00', dstDate, 'America/Mexico_City');
      expect(result).not.toBeNull();
    });
  });
});

// Los casos de arriba solo comprueban que se parsea algo. Estos fijan el instante
// exacto, que es donde estaban los fallos: aritmetica de dias hecha en la zona del
// servidor en vez de la del restaurante.
describe('parseReservationDateTime: instante exacto', () => {
  const MX = 'America/Mexico_City';

  it('resuelve el dia de la semana en la zona del tenant, no en la del servidor', () => {
    // 2026-08-09T01:00Z es sabado 8 a las 19:00 en Mexico, pero ya es domingo 9 en UTC.
    // Tomando el domingo desde UTC, "domingo" se iria una semana entera.
    const now = new Date('2026-08-09T01:00:00Z');
    const result = parseReservationDateTime('domingo a las 8', now, MX);
    expect(result?.toISOString()).toBe('2026-08-10T02:00:00.000Z');
  });

  it('no manda al ano siguiente una fecha DD/MM que es hoy', () => {
    const now = new Date('2026-08-08T18:00:00Z'); // 12:00 en Mexico
    const result = parseReservationDateTime('08/08 9pm', now, MX);
    expect(result?.toISOString()).toBe('2026-08-09T03:00:00.000Z');
  });

  it('manda al ano siguiente una fecha DD/MM ya pasada', () => {
    const now = new Date('2026-08-08T18:00:00Z');
    const result = parseReservationDateTime('03/02 9pm', now, MX);
    expect(result?.toISOString()).toBe('2027-02-04T03:00:00.000Z');
  });

  it('pasa a manana cuando la hora suelta ya paso hoy', () => {
    const now = new Date('2026-08-09T04:00:00Z'); // 22:00 del 8 en Mexico
    const result = parseReservationDateTime('9', now, MX);
    expect(result?.toISOString()).toBe('2026-08-10T03:00:00.000Z');
  });

  it('se queda hoy cuando la hora suelta todavia da margen', () => {
    const now = new Date('2026-08-08T18:00:00Z'); // 12:00 en Mexico
    const result = parseReservationDateTime('9', now, MX);
    expect(result?.toISOString()).toBe('2026-08-09T03:00:00.000Z');
  });

  it('devuelve null si hay dia pero no hora', () => {
    const now = new Date('2026-08-08T18:00:00Z');
    expect(parseReservationDateTime('manana', now, MX)).toBeNull();
    expect(parseReservationDateTime('el viernes', now, MX)).toBeNull();
  });

  it('aplica el offset correcto al cruzar el inicio del horario de verano', () => {
    // En America/New_York el DST de 2026 arranca el domingo 8 de marzo: las 20:00
    // de ese dia ya son EDT (UTC-4), no EST (UTC-5).
    const now = new Date('2026-03-01T12:00:00Z');
    const result = parseReservationDateTime('08/03 20:00', now, 'America/New_York');
    expect(result?.toISOString()).toBe('2026-03-09T00:00:00.000Z');
  });

  it('distingue am de pm explicito', () => {
    const now = new Date('2026-08-08T18:00:00Z');
    expect(parseReservationDateTime('manana a las 8', now, MX)?.toISOString()).toBe('2026-08-10T02:00:00.000Z');
    expect(parseReservationDateTime('manana 8 am', now, MX)?.toISOString()).toBe('2026-08-09T14:00:00.000Z');
  });
});

describe('formatReservationDateTime', () => {
  it('formats a date in Spanish', () => {
    const date = new Date('2025-08-15T20:30:00Z');
    const timeZone = 'America/Mexico_City';
    const formatted = formatReservationDateTime(date, timeZone);
    expect(formatted).toContain(':');
    expect(formatted.length > 0).toBe(true);
  });
});
