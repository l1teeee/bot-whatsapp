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
  once: 11,
  doce: 12,
  trece: 13,
  catorce: 14,
  quince: 15,
  dieciseis: 16,
  diecisiete: 17,
  dieciocho: 18,
  diecinueve: 19,
  veinte: 20,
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

// Singularizacion conservadora: el cliente escribe en plural ("pupusas",
// "tortas", "cocas") y el menu suele estar en singular ("Pupusa revuelta",
// "Torta de pollo"). Sin esto, comparar "pupusas" contra el nombre completo
// del menu arrastra palabras extra ("revuelta", "de pollo") que inflan la
// distancia de Levenshtein y el score nunca llega al threshold. Reglas:
// - "es" final se quita si la palabra queda con longitud razonable (evita
//   destruir palabras cortas como "mes" -> "m").
// - "s" final se quita salvo en palabras muy cortas donde la "s" es parte de
//   la raiz (ej "gas", "mas") -- exigimos longitud > 3 antes de quitarla.
function singularize(word: string): string {
  if (word.length > 4 && word.endsWith('es')) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s')) return word.slice(0, -1);
  return word;
}

function tokenize(normalized: string): string[] {
  return normalized.split(' ').filter((token) => token.length > 0);
}

// Identidad de producto para decidir si dos segmentos piden LO MISMO y hay que
// sumar cantidades. Va singularizada palabra por palabra porque "2 pupusas y 3
// pupusa" es el mismo producto escrito distinto: comparando el texto crudo,
// el segundo segmento se descartaba y el cliente perdia esas 3 unidades en
// silencio. No sirve para matchear contra el menu (eso es findBestMatch), solo
// para comparar dos pedidos del cliente entre si.
function productIdentity(name: string): string {
  return tokenize(normalize(name)).map(singularize).join(' ');
}

// Palabras funcionales sin peso semantico ("de", "y", "la"...). Un token asi
// no puede decidir un match por si solo: sin este filtro, "pupusas de queso
// y frijol" empataba en 1.0 contra "Torta de pollo" porque el token "de"
// matcheaba perfecto y el bonus de palabra completa saturaba el score.
const STOPWORD_TOKENS = new Set(['de', 'la', 'el', 'los', 'las', 'y', 'con', 'sin', 'del', 'al', 'un', 'una']);

function significantTokens(tokens: string[]): string[] {
  const significant = tokens.filter((token) => !STOPWORD_TOKENS.has(token));
  return significant.length > 0 ? significant : tokens;
}

function bestTokenPairSimilarity(token: string, otherTokens: string[]): number {
  const singularToken = singularize(token);
  let best = 0;
  for (const other of otherTokens) {
    const singularOther = singularize(other);
    const score = Math.max(similarityRatio(token, other), similarityRatio(singularToken, singularOther));
    if (score > best) best = score;
  }
  return best;
}

// Similitud por cobertura de tokens (en ambas direcciones) en vez de "mejor
// par unico": para cada token significativo del candidato, busca su mejor
// pareja en el nombre y promedia, y viceversa. Esto es lo que permite que
// "pupusas" matchee fuerte contra "Pupusa revuelta" (token "pupusa" cubierto)
// sin que un candidato de una sola palabra funcional como "de" pueda ganar
// por si solo contra cualquier nombre que tambien la contenga -- el promedio
// se hunde por el resto de tokens sin pareja.
function tokenCoverageScore(candidateTokens: string[], nameTokens: string[]): number {
  const sigCandidate = significantTokens(candidateTokens);
  const sigName = significantTokens(nameTokens);
  if (sigCandidate.length === 0 || sigName.length === 0) return 0;

  const candidateCoverage =
    sigCandidate.reduce((sum, token) => sum + bestTokenPairSimilarity(token, sigName), 0) / sigCandidate.length;
  const nameCoverage =
    sigName.reduce((sum, token) => sum + bestTokenPairSimilarity(token, sigCandidate), 0) / sigName.length;

  return (candidateCoverage + nameCoverage) / 2;
}

interface MatchCandidate {
  item: MenuItem;
  score: number;
}

// Puntua el candidato contra TODOS los items del menu (no solo el mejor) para
// poder detectar ambiguedad cuando dos items quedan empatados arriba -- ver
// findBestMatch y findMatches.
function scoreAllItems(candidate: string, menuItems: MenuItem[]): MatchCandidate[] {
  const normalizedCandidate = normalize(candidate);
  if (!normalizedCandidate) return [];

  const candidateTokens = tokenize(normalizedCandidate);

  return menuItems.map((item) => {
    const normalizedName = normalize(item.name);
    const nameTokens = tokenize(normalizedName);

    // Score por nombre completo (comportamiento historico, fuerte cuando el
    // candidato es casi identico al nombre) y por cobertura de tokens (fuerte
    // cuando el candidato nombra solo una palabra de un nombre compuesto, ej
    // "pupusas" contra "Pupusa revuelta"). Nos quedamos con el mayor.
    const wholeNameScore = similarityRatio(normalizedCandidate, normalizedName);
    const tokenScore = tokenCoverageScore(candidateTokens, nameTokens);
    const score = Math.max(wholeNameScore, tokenScore);

    return { item, score };
  });
}

// Devuelve todos los candidatos ordenados por score descendente. Se usa para
// decidir el mejor match Y para detectar ambiguedad (score del 2do muy cerca
// del 1ro) sin tener que recalcular todo de nuevo.
function findMatches(candidate: string, menuItems: MenuItem[]): MatchCandidate[] {
  return scoreAllItems(candidate, menuItems).sort((a, b) => b.score - a.score);
}

function findBestMatch(candidate: string, menuItems: MenuItem[]): { item: MenuItem; score: number } | null {
  const matches = findMatches(candidate, menuItems);
  return matches.length > 0 ? matches[0]! : null;
}

// Diferencia de score por debajo de la cual dos candidatos se consideran
// "empatados" y por lo tanto ambiguos -- no hay que adivinar cual querio el
// cliente, hay que repreguntar.
const AMBIGUITY_SCORE_GAP = 0.08;

// Cuando el mejor match y el segundo estan a menos de AMBIGUITY_SCORE_GAP,
// devuelve los items candidatos (mejor primero) para que el llamador pueda
// repreguntar en vez de elegir a ciegas. null si no hay ambiguedad.
function findAmbiguousCandidates(candidate: string, menuItems: MenuItem[], threshold: number): MenuItem[] | null {
  const matches = findMatches(candidate, menuItems);
  if (matches.length < 2) return null;

  const [best, second] = matches;
  if (!best || !second) return null;
  if (best.score < threshold) return null;
  if (best.score - second.score >= AMBIGUITY_SCORE_GAP) return null;

  // Puede haber mas de dos empatados; incluimos todos los que esten dentro
  // del margen del mejor.
  return matches.filter((match) => best.score - match.score < AMBIGUITY_SCORE_GAP).map((match) => match.item);
}

// Cantidad al final del segmento: "pupusas 3", "horchata x2". El separador
// "x" opcional va pegado o con espacio antes del numero; requerimos al menos
// una letra antes para no confundir con un segmento que ya es solo un numero.
const TRAILING_QUANTITY_REGEX = /^(.+?)\s+x?(\d+)$/i;

// Saludo u otra palabra suelta antes del numero que LEADING_ORDER_PREFIX_REGEX
// no reconoce (ej "hola quiero 3 pupusas" -- "hola" no esta en la lista de
// prefijos porque stripGreetingPrefix en state-machine.ts ya se encarga de
// eso en el camino normal). Como respaldo aca tambien, si el numero no esta
// al principio del segmento pero aparece despues de un puñado de palabras
// sueltas, se descarta ese ruido en vez de arrastrarlo al nombre del
// producto y hundir el score del fuzzy match.
const LEADING_NOISE_BEFORE_NUMBER_REGEX = /^[a-záéíóúñ]+(?:\s+[a-záéíóúñ]+){0,3}\s+(\d+\s*x?\s*.+)$/i;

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

  const trailingMatch = trimmed.match(TRAILING_QUANTITY_REGEX);
  if (trailingMatch && trailingMatch[1] && trailingMatch[2] && /[a-zA-Z]/.test(trailingMatch[1])) {
    return { quantity: parseInt(trailingMatch[2], 10), name: trailingMatch[1].trim() };
  }

  const noiseMatch = trimmed.match(LEADING_NOISE_BEFORE_NUMBER_REGEX);
  if (noiseMatch && noiseMatch[1]) {
    const afterNoise = noiseMatch[1].match(/^(\d+)\s*x?\s*(.+)$/i);
    if (afterNoise && afterNoise[1] && afterNoise[2]) {
      return { quantity: parseInt(afterNoise[1], 10), name: afterNoise[2] };
    }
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

// Separadores "duros": nunca aparecen dentro de un nombre de producto, asi
// que se puede partir por ellos sin mirar el menu.
// El punto entra solo en dos formas seguras: pegado entre una letra y un
// digito ("3 pupusas.2 tortas", muy comun en WhatsApp cuando se usa "." en
// vez de ",") o seguido de espacio. Un punto suelto NO se parte, para no
// romper decimales de precio ni abreviaturas dentro de un nombre.
const HARD_SEGMENT_SPLIT_REGEX = /,|\n|\+|;|\/|(?<=[a-zA-Z])\.(?=\d)|\.\s/;

// Separadores "blandos": palabras que normalmente separan productos ("2
// pupusas y 3 tortas", "pupusas mas horchata") pero que tambien pueden
// aparecer DENTRO de un nombre de producto ("Pupusa de queso y frijol"). Por
// eso partir por estas palabras es tentativo -- se valida contra el menu en
// splitSoftSegment antes de aceptarlo.
const SOFT_SEGMENT_SPLIT_REGEX = /\b(?:y|mas|más|tambien|también)\b/i;

function isIgnorableOrEmpty(segment: string): boolean {
  return isIgnorableOrderSegment(segment) || !extractQuantityAndName(segment).name.trim();
}

function matchesConfidently(text: string, menuItems: MenuItem[], threshold: number): MatchCandidate | null {
  if (isIgnorableOrEmpty(text)) return null;
  const { name } = extractQuantityAndName(text);
  const match = findBestMatch(name, menuItems);
  return match && match.score >= threshold ? match : null;
}

// Particion binaria y recursiva: prueba cada aparicion de un separador
// blando como punto de corte candidato (una por una, no todas a la vez) y
// para cada uno verifica si TANTO la izquierda COMO la derecha matchean con
// confianza -- la derecha puede a su vez contener otra "y" y necesitar su
// propia particion recursiva. Esto es necesario porque "pupusas revueltas y
// 3 de queso y frijol" tiene una "y" real (separador) seguida de otra "y"
// que es parte del nombre compuesto "Pupusa de queso y frijol": partir por
// TODAS las apariciones a la vez rompe "3 de queso" en un pedazo que solo
// puntua 0.5 (por debajo del threshold) y descarta toda la particion.
// Si algun punto de corte funciona, devuelve [izquierda, ...particion
// recursiva de la derecha]. Si ninguno funciona, se prefiere la clausula
// completa sin partir (probablemente sea un solo nombre compuesto).
function splitSoftSegment(clause: string, menuItems: MenuItem[], threshold: number): string[] {
  const wholeMatch = matchesConfidently(clause, menuItems, threshold);

  const separatorRegex = new RegExp(SOFT_SEGMENT_SPLIT_REGEX.source, 'gi');
  const cutPoints: { index: number; length: number }[] = [];
  let regexMatch: RegExpExecArray | null;
  while ((regexMatch = separatorRegex.exec(clause)) !== null) {
    cutPoints.push({ index: regexMatch.index, length: regexMatch[0].length });
    if (regexMatch[0].length === 0) separatorRegex.lastIndex += 1;
  }

  if (cutPoints.length === 0) return [clause];

  for (const cutPoint of cutPoints) {
    const left = clause.slice(0, cutPoint.index).trim();
    const right = clause.slice(cutPoint.index + cutPoint.length).trim();
    if (!left || !right) continue;

    const leftMatch = matchesConfidently(left, menuItems, threshold);
    if (!leftMatch) continue;

    const rightPieces = splitSoftSegment(right, menuItems, threshold);
    const rightMatches = rightPieces.map((piece) => matchesConfidently(piece, menuItems, threshold));
    if (rightMatches.some((match) => !match)) continue;

    // Si la izquierda y la primera pieza de la derecha resuelven al MISMO
    // item con texto de producto DISTINTO, la "y" en este punto de corte es
    // parte de un nombre compuesto, no un separador real -- se descarta este
    // punto de corte y se prueba el siguiente.
    const firstRightMatch = rightMatches[0];
    if (firstRightMatch && firstRightMatch.item.id === leftMatch.item.id) {
      const leftIdentity = productIdentity(extractQuantityAndName(left).name);
      const rightIdentity = productIdentity(extractQuantityAndName(rightPieces[0]!).name);
      if (leftIdentity !== rightIdentity) continue;
    }

    return [left, ...rightPieces];
  }

  // Ningun punto de corte partio la clausula en pedazos que matcheen todos.
  // Si la clausula completa matchea (el nombre del producto probablemente
  // contiene la palabra separadora), se devuelve entera.
  if (wholeMatch) return [clause];

  // Ni partir ni la clausula completa matchean con confianza: se devuelve la
  // particion simple (todas las apariciones a la vez) para que el llamador
  // registre cada pedazo como no reconocido en vez de un solo bloque de
  // texto grande.
  return clause
    .split(SOFT_SEGMENT_SPLIT_REGEX)
    .map((piece) => piece.trim())
    .filter((piece) => piece.length > 0);
}

function segmentOrderText(text: string): string[] {
  const clauses = text
    .split(HARD_SEGMENT_SPLIT_REGEX)
    .map((clause) => clause.trim())
    .filter((clause) => clause.length > 0);

  return clauses;
}

export interface AmbiguousOrderSegment {
  text: string;
  candidates: MenuItem[];
}

interface SegmentMatchResult {
  items: ParsedItem[];
  unmatched: string[];
  ambiguous: AmbiguousOrderSegment[];
}

// Nucleo compartido: separa el texto en segmentos (duros + blandos,
// resolviendo blandos contra el menu) y matchea cada uno contra el menu.
// `resolveAmbiguous` decide que hacer cuando un segmento empata entre dos o
// mas items -- parseOrderSegments lo reporta en `ambiguous` sin adivinar,
// parseOrderText (para no romper llamadores existentes) toma el de mejor
// score, igual que su comportamiento historico.
function matchSegments(
  text: string,
  menuItems: MenuItem[],
  threshold: number,
  resolveAmbiguous: boolean,
): SegmentMatchResult {
  if (!text.trim() || menuItems.length === 0) return { items: [], unmatched: [], ambiguous: [] };

  const clauses = segmentOrderText(text);
  const segments = clauses.flatMap((clause) => splitSoftSegment(clause, menuItems, threshold));

  // Cada entrada matcheada guarda tambien el texto normalizado del producto
  // pedido, para poder distinguir "2 pupusas y 3 pupusas" (mismo texto, se
  // suma) de dos segmentos distintos que el fuzzy match empareja al mismo id
  // (no se suma, el debil pasa a unmatched).
  const matchedByItemId = new Map<number, ParsedItem & { score: number; normalizedText: string }>();
  const unmatched: string[] = [];
  const ambiguous: AmbiguousOrderSegment[] = [];

  for (const segment of segments) {
    if (isIgnorableOrderSegment(segment)) continue;
    const { quantity, name } = extractQuantityAndName(segment);
    if (!name.trim()) continue;

    if (!resolveAmbiguous) {
      const ambiguousCandidates = findAmbiguousCandidates(name, menuItems, threshold);
      if (ambiguousCandidates) {
        ambiguous.push({ text: name.trim(), candidates: ambiguousCandidates });
        continue;
      }
    }

    const match = findBestMatch(name, menuItems);
    if (!match || match.score < threshold) {
      unmatched.push(name.trim());
      continue;
    }

    const normalizedText = productIdentity(name);
    const existing = matchedByItemId.get(match.item.id);

    if (!existing) {
      matchedByItemId.set(match.item.id, { menuItem: match.item, quantity, score: match.score, normalizedText });
      continue;
    }

    if (existing.normalizedText === normalizedText) {
      existing.quantity += quantity;
      continue;
    }

    // Mismo id, texto distinto: nos quedamos con el segmento de mayor score
    // y el otro se reporta como no reconocido en vez de sumarlo a ciegas.
    if (match.score > existing.score) {
      unmatched.push(existing.normalizedText);
      matchedByItemId.set(match.item.id, { menuItem: match.item, quantity, score: match.score, normalizedText });
    } else {
      unmatched.push(name.trim());
    }
  }

  const items = Array.from(matchedByItemId.values()).map(({ menuItem, quantity }) => ({ menuItem, quantity }));

  return { items, unmatched, ambiguous };
}

// Separa el texto en segmentos, matchea cada uno contra el menu, y junta
// cantidades SOLO cuando dos segmentos piden el mismo producto en texto
// (normalizado), no simplemente porque el fuzzy match cayo en el mismo id.
// Si dos segmentos con texto distinto caen en el mismo id, gana el de mayor
// score y el otro queda en `unmatched` -- asi nunca se pierde en silencio
// ("3 pupusas, 2 tortas" no puede terminar en "5 pupusas" si el match de
// "tortas" fue debil). Si un segmento matchea dos o mas items del menu con
// score casi identico (ej "pupusas" contra dos variedades de pupusa), no se
// adivina: el segmento se reporta en `ambiguous` para que el llamador
// repregunte en vez de agregar el item incorrecto.
export function parseOrderSegments(
  text: string,
  menuItems: MenuItem[],
  threshold: number = DEFAULT_MATCH_THRESHOLD,
): { items: ParsedItem[]; unmatched: string[]; ambiguous: AmbiguousOrderSegment[] } {
  return matchSegments(text, menuItems, threshold, false);
}

// strict=true: si CUALQUIER segmento no matchea con confianza, se descarta
// todo el resultado en vez de devolver solo lo que si matcheo. El modo no
// estricto (default, usado en TAKING_ORDER con el draft ya en curso) ignora
// segmentos ruidosos porque ahi el costo de un falso negativo es bajo -- el
// cliente ve el resumen y corrige. Pero en el "intento gratis" del primer
// mensaje (INITIAL) un resultado parcial se muestra como si fuera completo y
// el cliente pierde un item sin darse cuenta (ej: "quiero 3 horchatas, 3
// pupusas" con ruido antes de la cantidad puede matchear solo pupusas).
//
// Wrapper delgado sobre matchSegments: en modo strict, cualquier `unmatched`
// hace que se descarte todo (return null), igual que antes cuando cualquier
// segmento fallaba el threshold. A diferencia de parseOrderSegments, esta
// funcion NO reporta ambiguedad -- eso rompería a todos los llamadores
// existentes que no saben que hacer con `ambiguous` -- asi que un segmento
// empatado entre dos items se resuelve tomando el de mejor score, igual que
// el comportamiento historico de esta funcion (findBestMatch ya hacia eso
// antes de que existiera el concepto de ambiguedad).
export function parseOrderText(
  text: string,
  menuItems: MenuItem[],
  threshold: number = DEFAULT_MATCH_THRESHOLD,
  strict = false,
): ParsedItem[] | null {
  if (!text.trim() || menuItems.length === 0) return null;

  const { items, unmatched } = matchSegments(text, menuItems, threshold, true);

  if (strict && unmatched.length > 0) return null;
  if (items.length === 0) return null;

  return items;
}
