// Jornada de negocio de un tenant, separada del dia calendario UTC: un pedido
// hecho a las 23:50 local no debe caer en la jornada de manana solo porque en
// UTC ya cambio de fecha. Funciones puras para poder testearlas sin DB.

/** 'YYYY-MM-DD' en la hora local del tenant. Cae a UTC si la timezone es invalida. */
export function resolveBusinessDay(now: Date, timezone: string): string {
  try {
    const dtf = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    // en-CA formatea como YYYY-MM-DD directamente.
    return dtf.format(now);
  } catch {
    const dtf = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    return dtf.format(now);
  }
}

const MAX_CLOSED_DAY_ADVANCES = 7;

/**
 * Si calendarDay ya fue cerrado manualmente, las ordenes nuevas van al dia
 * siguiente (y al siguiente, si ese tambien esta cerrado). Tope de 7 dias
 * para no entrar en un loop si closedDays viene con datos raros.
 */
export function effectiveBusinessDay(calendarDay: string, closedDays: string[]): string {
  const closedSet = new Set(closedDays);
  let current = calendarDay;

  for (let i = 0; i < MAX_CLOSED_DAY_ADVANCES; i++) {
    if (!closedSet.has(current)) {
      return current;
    }
    current = addOneDay(current);
  }

  return current;
}

function addOneDay(day: string): string {
  const [year, month, date] = day.split('-').map(Number);
  const next = new Date(Date.UTC(year, month - 1, date));
  next.setUTCDate(next.getUTCDate() + 1);
  const y = next.getUTCFullYear();
  const m = String(next.getUTCMonth() + 1).padStart(2, '0');
  const d = String(next.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}
