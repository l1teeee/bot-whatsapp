export { SPANISH_NUMBER_WORDS } from './order-parser';

function offsetAt(utcMs: number, timeZone: string): number {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const p = Object.fromEntries(dtf.formatToParts(new Date(utcMs)).map((x) => [x.type, x.value]));
  const h = Number(p.hour) === 24 ? 0 : Number(p.hour);
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), h, Number(p.minute), Number(p.second));
  return asUtc - utcMs;
}

function zonedWallClockToUtc(y: number, mo: number, d: number, h: number, mi: number, timeZone: string): Date {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const off1 = offsetAt(guess, timeZone);
  let result = guess - off1;
  const off2 = offsetAt(result, timeZone);
  if (off2 !== off1) result = guess - off2;
  return new Date(result);
}

function getLocalDateComponents(date: Date, timeZone: string): { year: number; month: number; day: number; hour: number; minute: number } {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
  const p = Object.fromEntries(dtf.formatToParts(date).map((x) => [x.type, x.value]));
  return {
    year: Number(p.year),
    month: Number(p.month),
    day: Number(p.day),
    hour: Number(p.hour) === 24 ? 0 : Number(p.hour),
    minute: Number(p.minute),
  };
}

interface LocalDate {
  year: number;
  month: number;
  day: number;
}

// Toda la aritmetica de calendario se hace sobre la fecha local del tenant,
// anclada a UTC solo para poder sumar dias y sacar el dia de la semana sin que
// intervenga la zona del servidor. Mezclar `now.getDay()` (que en Railway es
// UTC) con componentes locales es lo que hacia que "el lunes" cayera una semana
// tarde cuando en el restaurante todavia era domingo por la noche.
function asUtcAnchor(date: LocalDate): Date {
  return new Date(Date.UTC(date.year, date.month - 1, date.day));
}

function addDays(date: LocalDate, amount: number): LocalDate {
  const anchor = asUtcAnchor(date);
  anchor.setUTCDate(anchor.getUTCDate() + amount);
  return { year: anchor.getUTCFullYear(), month: anchor.getUTCMonth() + 1, day: anchor.getUTCDate() };
}

function weekdayOf(date: LocalDate): number {
  return asUtcAnchor(date).getUTCDay();
}

function isRealCalendarDate(date: LocalDate): boolean {
  const anchor = asUtcAnchor(date);
  return (
    anchor.getUTCFullYear() === date.year &&
    anchor.getUTCMonth() === date.month - 1 &&
    anchor.getUTCDate() === date.day
  );
}

function extractTime(text: string): { hour: number; minute: number } | null {
  const timeRegex = /(\d{1,2})(?:[:\.h](\d{2}))?/;
  const timeMatch = text.match(timeRegex);

  if (!timeMatch) {
    return null;
  }

  let hour = parseInt(timeMatch[1], 10);
  const minute = timeMatch[2] ? parseInt(timeMatch[2], 10) : 0;

  if (hour > 23 || minute > 59) {
    return null;
  }

  const isPm = text.match(/(pm|de\s+la\s+noche|de\s+la\s+tarde)/);
  const isAm = text.match(/(am|de\s+la\s+manana|de\s+la\s+mañana)/);

  if (isPm && hour < 12) {
    hour += 12;
  } else if (isAm && hour === 12) {
    hour = 0;
  } else if (!isAm && !isPm && hour >= 1 && hour <= 11) {
    hour += 12;
  }

  return { hour, minute };
}

const DAY_NAMES = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'];

/** Margen minimo para asumir que una hora suelta se refiere a hoy y no a manana. */
const MIN_LEAD_MINUTES = 30;

export function parseReservationDateTime(text: string, now: Date, timeZone: string): Date | null {
  const normalizedText = text.trim().toLowerCase().replace(/ñ/g, 'n');

  const nowLocal = getLocalDateComponents(now, timeZone);
  const today: LocalDate = { year: nowLocal.year, month: nowLocal.month, day: nowLocal.day };

  let targetDate: LocalDate | null = null;
  let timeStr = normalizedText;

  const relativeMatch = normalizedText.match(/^(pasado\s+manana|manana|hoy)\b/);
  const weekdayMatch = normalizedText.match(/^(?:el\s+)?(domingo|lunes|martes|miercoles|jueves|viernes|sabado)\b/);
  const dateMatch = normalizedText.match(/^(\d{1,2})[-/](\d{1,2})(?:[-/](\d{4}))?/);

  if (relativeMatch) {
    const offset = relativeMatch[1] === 'hoy' ? 0 : relativeMatch[1] === 'manana' ? 1 : 2;
    targetDate = addDays(today, offset);
    timeStr = normalizedText.slice(relativeMatch[0].length).trim();
  } else if (weekdayMatch) {
    // Un dia de la semana siempre apunta a la proxima ocurrencia futura: pedir
    // "el viernes" un viernes significa el de la semana que viene.
    let daysToAdd = (DAY_NAMES.indexOf(weekdayMatch[1]) - weekdayOf(today) + 7) % 7;
    if (daysToAdd === 0) daysToAdd = 7;
    targetDate = addDays(today, daysToAdd);
    timeStr = normalizedText.slice(weekdayMatch[0].length).trim();
  } else if (dateMatch) {
    const day = parseInt(dateMatch[1], 10);
    const month = parseInt(dateMatch[2], 10);
    const hasExplicitYear = dateMatch[3] !== undefined;
    const year = hasExplicitYear ? parseInt(dateMatch[3], 10) : today.year;

    let candidate: LocalDate = { year, month, day };
    if (!isRealCalendarDate(candidate)) {
      return null;
    }

    // Sin año explicito, una fecha de calendario ya pasada se entiende del año
    // siguiente. La comparacion es entre fechas, no entre instantes: "08/08"
    // escrito el mismo 8 de agosto es hoy, no dentro de doce meses.
    const asNumber = (d: LocalDate) => d.year * 10000 + d.month * 100 + d.day;
    if (!hasExplicitYear && asNumber(candidate) < asNumber(today)) {
      candidate = { year: year + 1, month, day };
    }

    targetDate = candidate;
    timeStr = normalizedText.slice(dateMatch[0].length).trim();
  }

  // Sin hora no se reserva nada: es preferible repreguntar a inventar un horario.
  const time = extractTime(timeStr);
  if (!time) {
    return null;
  }

  if (!targetDate) {
    // Solo hora, sin dia. Es hoy si todavia da margen, si no manana.
    const todayAt = zonedWallClockToUtc(today.year, today.month, today.day, time.hour, time.minute, timeZone);
    targetDate = todayAt.getTime() - now.getTime() >= MIN_LEAD_MINUTES * 60 * 1000 ? today : addDays(today, 1);
  }

  const result = zonedWallClockToUtc(targetDate.year, targetDate.month, targetDate.day, time.hour, time.minute, timeZone);
  return result < now ? null : result;
}

export function formatReservationDateTime(date: Date, timeZone: string): string {
  const dtf = new Intl.DateTimeFormat('es-ES', {
    timeZone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });

  const formatted = dtf.format(date);
  return formatted.charAt(0).toUpperCase() + formatted.slice(1);
}
