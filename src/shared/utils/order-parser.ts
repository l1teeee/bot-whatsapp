import type { MenuItem } from '../../modules/menu/menu.types';

export interface ParsedItem {
  menuItem: MenuItem;
  quantity: number;
}

const DEFAULT_MATCH_THRESHOLD = 0.6;

// El cliente suele anteponer una petición natural al número: "dame 2",
// "quiero 2", "agrega 2". Si no quitamos ese prefijo, el fuzzy match puede
// reconocer el producto pero extractQuantityAndName cae silenciosamente en
// la cantidad por defecto (1).
const LEADING_ORDER_PREFIX_REGEX = /^(?:(?:por favor|porfa|porfavor|quiero pedir|quiero ordenar|me gustaria pedir|me gustaría pedir|voy a pedir|voy a ordenar|me das|me da|dame|quiero|quisiera|querria|querría|para mi|para mí|agrega|agregar|agregale|agregame|anade|añade|anadir|añadir|suma|sumar|sumale|sumame|pon|pone|ponga|poner|poneme|ponme|ponle|coloca|colocar|coloque|mete|meter|deja|dejame)\s+)+/i;
const TRAILING_ORDER_POLITENESS_REGEX = /\s+(?:por favor|porfa|porfavor|gracias|muchas gracias)$/i;

export const SPANISH_NUMBER_WORDS: Record<string, number> = {
  un: 1,
  uno: 1,
  una: 1,
  dos: 2,
  tres: 3,
  cuatro: 4,
  cinco: 5,
  seis: 6,
  siete: 7,
  ocho: 8,
  nueve: 9,
  diez: 10,
};

function normalize(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function levenshteinDistance(a: string, b: string): number {
  const matrix: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));

  for (let i = 0; i <= a.length; i += 1) matrix[i]![0] = i;
  for (let j = 0; j <= b.length; j += 1) matrix[0]![j] = j;

  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      matrix[i]![j] = Math.min(
        matrix[i - 1]![j]! + 1,
        matrix[i]![j - 1]! + 1,
        matrix[i - 1]![j - 1]! + cost,
      );
    }
  }

  return matrix[a.length]![b.length]!;
}

function similarityRatio(a: string, b: string): number {
  if (a.length === 0 && b.length === 0) return 1;
  const distance = levenshteinDistance(a, b);
  const maxLength = Math.max(a.length, b.length);
  return 1 - distance / maxLength;
}

function findBestMatch(candidate: string, menuItems: MenuItem[]): { item: MenuItem; score: number } | null {
  const normalizedCandidate = normalize(candidate);
  if (!normalizedCandidate) return null;

  let best: { item: MenuItem; score: number } | null = null;

  for (const item of menuItems) {
    const normalizedName = normalize(item.name);
    const containsBonus = normalizedName.includes(normalizedCandidate) || normalizedCandidate.includes(normalizedName) ? 0.15 : 0;
    const score = Math.min(1, similarityRatio(normalizedCandidate, normalizedName) + containsBonus);

    if (!best || score > best.score) {
      best = { item, score };
    }
  }

  return best;
}

function extractQuantityAndName(segment: string): { quantity: number; name: string } {
  const trimmed = segment.trim()
    .replace(LEADING_ORDER_PREFIX_REGEX, '')
    .replace(TRAILING_ORDER_POLITENESS_REGEX, '')
    .trim();
  const digitMatch = trimmed.match(/^(\d+)\s*x?\s*(.+)$/i);
  if (digitMatch && digitMatch[1] && digitMatch[2]) {
    return { quantity: parseInt(digitMatch[1], 10), name: digitMatch[2] };
  }

  const words = trimmed.split(/\s+/);
  const firstWord = normalize(words[0] ?? '');
  if (firstWord in SPANISH_NUMBER_WORDS) {
    return { quantity: SPANISH_NUMBER_WORDS[firstWord]!, name: words.slice(1).join(' ') };
  }

  return { quantity: 1, name: trimmed };
}

function isIgnorableOrderSegment(segment: string): boolean {
  const normalizedSegment = normalize(segment);
  return /^(por favor|porfa|porfavor|gracias|muchas gracias|ok|dale)$/.test(normalizedSegment);
}

// Pura y exportada a proposito (mismo criterio que shouldCreateEvent en
// google.service.ts): decide si hay que volver a mostrar el resumen en vez de
// confirmar a ciegas, cuando el precio o la disponibilidad cambiaron entre el
// resumen mostrado y el momento en que el cliente confirma.
export function pendingOrderDrifted(pendingOrder: ParsedItem[], menuItems: MenuItem[]): boolean {
  const byId = new Map(menuItems.map((item) => [item.id, item]));
  return pendingOrder.some((entry) => {
    const fresh = byId.get(entry.menuItem.id);
    return !fresh || !fresh.available || fresh.price !== entry.menuItem.price;
  });
}

export function findMenuItemByName(
  name: string,
  menuItems: MenuItem[],
  threshold: number = DEFAULT_MATCH_THRESHOLD,
): MenuItem | null {
  const match = findBestMatch(name, menuItems);
  return match && match.score >= threshold ? match.item : null;
}

// Unico punto que traduce ids+cantidades de un OrderDraft a items reales con
// precio. Lo usan el camino IA y el camino regex-fallback en state-machine.ts,
// y conversations.service.ts para pendingOrder: sin importar de donde vino el
// dato, un menu_item_id que ya no existe o paso a no disponible se descarta
// aca, nunca crea un item fantasma ni arrastra un precio viejo.
export function resolveOrderDraft(
  draftItems: { menu_item_id: number; quantity: number }[],
  menuItems: MenuItem[],
): { items: ParsedItem[]; droppedCount: number } {
  const byId = new Map(menuItems.map((item) => [item.id, item]));
  const items: ParsedItem[] = [];
  let droppedCount = 0;

  for (const draftItem of draftItems) {
    const menuItem = byId.get(draftItem.menu_item_id);
    if (!menuItem || draftItem.quantity < 1) {
      droppedCount += 1;
      continue;
    }
    items.push({ menuItem, quantity: draftItem.quantity });
  }

  return { items, droppedCount };
}

// strict=true: si CUALQUIER segmento no matchea con confianza, se descarta
// todo el resultado en vez de devolver solo lo que si matcheo. El modo no
// estricto (default, usado en TAKING_ORDER con el draft ya en curso) ignora
// segmentos ruidosos porque ahi el costo de un falso negativo es bajo -- el
// cliente ve el resumen y corrige. Pero en el "intento gratis" del primer
// mensaje (INITIAL) un resultado parcial se muestra como si fuera completo y
// el cliente pierde un item sin darse cuenta (ej: "quiero 3 horchatas, 3
// pupusas" con ruido antes de la cantidad puede matchear solo pupusas).
export function parseOrderText(
  text: string,
  menuItems: MenuItem[],
  threshold: number = DEFAULT_MATCH_THRESHOLD,
  strict = false,
): ParsedItem[] | null {
  if (!text.trim() || menuItems.length === 0) return null;

  const segments = text
    .split(/,|\n|(?:\by\b)|\+/i)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);

  if (segments.length === 0) return null;

  const matchedByItemId = new Map<number, ParsedItem>();
  let confidentMatchCount = 0;

  for (const segment of segments) {
    if (isIgnorableOrderSegment(segment)) continue;
    const { quantity, name } = extractQuantityAndName(segment);
    if (!name.trim()) continue;

    const match = findBestMatch(name, menuItems);
    if (!match || match.score < threshold) {
      if (strict) return null;
      continue;
    }

    confidentMatchCount += 1;
    const existing = matchedByItemId.get(match.item.id);
    if (existing) {
      existing.quantity += quantity;
    } else {
      matchedByItemId.set(match.item.id, { menuItem: match.item, quantity });
    }
  }

  if (confidentMatchCount === 0) return null;

  return Array.from(matchedByItemId.values());
}
