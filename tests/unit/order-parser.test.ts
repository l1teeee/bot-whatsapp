import { describe, it, expect } from 'vitest';
import { parseOrderText, parseOrderSegments } from '../../src/shared/utils/order-parser';
import type { MenuItem } from '../../src/modules/menu/menu.types';

const testDate = new Date();

// Menu "realista": nombres como los escribe un restaurante de verdad (con
// palabras extra, en singular), no como los escribe el cliente (en plural,
// solo la palabra clave). Un menu donde el item se llama exactamente igual a
// lo que el cliente escribe no prueba nada del fuzzy match real.
const menuItems: MenuItem[] = [
  {
    id: 1,
    name: 'Pupusa revuelta',
    description: null,
    price: 1.5,
    category: 'comida',
    available: true,
    created_at: testDate,
  },
  {
    id: 2,
    name: 'Torta de pollo',
    description: null,
    price: 3,
    category: 'comida',
    available: true,
    created_at: testDate,
  },
  {
    id: 3,
    name: 'Horchata',
    description: null,
    price: 1.25,
    category: 'bebida',
    available: true,
    created_at: testDate,
  },
  {
    id: 4,
    name: 'Pupusa de queso y frijol',
    description: null,
    price: 1.75,
    category: 'comida',
    available: true,
    created_at: testDate,
  },
  {
    id: 5,
    name: 'Coca Cola',
    description: null,
    price: 2,
    category: 'bebida',
    available: true,
    created_at: testDate,
  },
];

const PUPUSA_REVUELTA_ID = 1;
const TORTA_ID = 2;
const HORCHATA_ID = 3;
const PUPUSA_COMBO_ID = 4;
const COCA_ID = 5;

describe('parseOrderText', () => {
  it('returns null for empty text', () => {
    const result = parseOrderText('', menuItems);
    expect(result).toBeNull();
  });

  it('returns null for text with only spaces', () => {
    const result = parseOrderText('   ', menuItems);
    expect(result).toBeNull();
  });

  it('returns null when text does not match any menu items', () => {
    const result = parseOrderText('asdfasdf qwerty', menuItems);
    expect(result).toBeNull();
  });

  it('parses single item with explicit numeric quantity, plural against a singular menu name', () => {
    const result = parseOrderText('2 tortas', menuItems);
    expect(result).not.toBeNull();
    expect(result).toHaveLength(1);
    expect(result![0]!.quantity).toBe(2);
    expect(result![0]!.menuItem.id).toBe(TORTA_ID);
    expect(result![0]!.menuItem.name).toBe('Torta de pollo');
  });

  it('parses multiple items separated by comma', () => {
    const result = parseOrderText('2 tortas, 1 coca cola', menuItems);
    expect(result).not.toBeNull();
    expect(result).toHaveLength(2);

    const byId = new Map(result!.map((item) => [item.menuItem.id, item]));
    expect(byId.get(TORTA_ID)!.quantity).toBe(2);
    expect(byId.get(COCA_ID)!.quantity).toBe(1);
  });

  it('parses item with lower threshold for fuzzy matching', () => {
    const result = parseOrderText('coca', menuItems, 0.4);
    expect(result).not.toBeNull();
    expect(result).toHaveLength(1);
    expect(result![0]!.menuItem.id).toBe(COCA_ID);
  });

  it('assumes quantity of 1 when no number is provided', () => {
    const result = parseOrderText('coca cola', menuItems);
    expect(result).not.toBeNull();
    expect(result).toHaveLength(1);
    expect(result![0]!.quantity).toBe(1);
    expect(result![0]!.menuItem.id).toBe(COCA_ID);
  });

  it('parses Spanish number words', () => {
    const result = parseOrderText('dos tortas', menuItems);
    expect(result).not.toBeNull();
    expect(result).toHaveLength(1);
    expect(result![0]!.quantity).toBe(2);
  });

  it.each([
    'quiero 2 pupusas',
    'dame 2 pupusas',
    'agrega 2 pupusas',
    'coloque 2 pupusas',
    'quiero colocar 2 pupusas',
    'me da dos pupusas',
    '2 pupusas, por favor',
  ])('preserves the quantity in natural phrasing: %s', (message) => {
    const result = parseOrderText(message, menuItems, undefined, true);
    expect(result).toHaveLength(1);
    expect(result![0]!.menuItem.id).toBe(PUPUSA_REVUELTA_ID);
    expect(result![0]!.quantity).toBe(2);
  });

  it('parses items separated by newline', () => {
    const result = parseOrderText('2 pupusas\n1 coca cola', menuItems);
    expect(result).not.toBeNull();
    expect(result).toHaveLength(2);
  });

  it('parses items separated by "y"', () => {
    const result = parseOrderText('2 pupusas y 3 tortas', menuItems);
    expect(result).not.toBeNull();
    expect(result).toHaveLength(2);
    const byId = new Map(result!.map((item) => [item.menuItem.id, item]));
    expect(byId.get(PUPUSA_REVUELTA_ID)!.quantity).toBe(2);
    expect(byId.get(TORTA_ID)!.quantity).toBe(3);
  });

  it('respects custom threshold', () => {
    const result = parseOrderText('xyz', menuItems, 0.99);
    expect(result).toBeNull();
  });

  it('accumulates quantities for duplicate items in single order', () => {
    const result = parseOrderText('1 pupusa, 1 pupusa', menuItems);
    expect(result).not.toBeNull();
    expect(result).toHaveLength(1);
    expect(result![0]!.quantity).toBe(2);
    expect(result![0]!.menuItem.id).toBe(PUPUSA_REVUELTA_ID);
  });

  // Casos de aceptacion pedidos por el coordinador: menu realista (nombres
  // compuestos, singular) contra mensajes del cliente (plural, informal).
  it('caso 1: no pierde productos con "hola quiero 3 pupusas, 2 tortas y una horchata"', () => {
    const result = parseOrderText('hola quiero 3 pupusas, 2 tortas y una horchata', menuItems);
    expect(result).not.toBeNull();
    expect(result).toHaveLength(3);

    const byId = new Map(result!.map((item) => [item.menuItem.id, item]));
    expect(byId.get(PUPUSA_REVUELTA_ID)!.quantity).toBe(3);
    expect(byId.get(TORTA_ID)!.quantity).toBe(2);
    expect(byId.get(HORCHATA_ID)!.quantity).toBe(1);
  });

  it('caso 2: "2 pupusas y 3 pupusas" suma a 5, no da cero', () => {
    const result = parseOrderText('2 pupusas y 3 pupusas', menuItems);
    expect(result).not.toBeNull();
    expect(result).toHaveLength(1);
    expect(result![0]!.quantity).toBe(5);
    expect(result![0]!.menuItem.id).toBe(PUPUSA_REVUELTA_ID);
  });

  it('caso 3: "3 pupusas; 2 tortas / 1 horchata" reconoce los 3 productos', () => {
    const result = parseOrderText('3 pupusas; 2 tortas / 1 horchata', menuItems);
    expect(result).not.toBeNull();
    expect(result).toHaveLength(3);

    const byId = new Map(result!.map((item) => [item.menuItem.id, item]));
    expect(byId.get(PUPUSA_REVUELTA_ID)!.quantity).toBe(3);
    expect(byId.get(TORTA_ID)!.quantity).toBe(2);
    expect(byId.get(HORCHATA_ID)!.quantity).toBe(1);
  });

  it('caso 4: "pupusas 3" (cantidad despues del nombre, plural contra menu singular)', () => {
    const result = parseOrderText('pupusas 3', menuItems);
    expect(result).not.toBeNull();
    expect(result).toHaveLength(1);
    expect(result![0]!.quantity).toBe(3);
    expect(result![0]!.menuItem.id).toBe(PUPUSA_REVUELTA_ID);
  });

  it('caso 5: "dame dos cocas y una torta tambien 4 pupusas" reconoce los 3 productos', () => {
    const result = parseOrderText('dame dos cocas y una torta tambien 4 pupusas', menuItems);
    expect(result).not.toBeNull();
    expect(result).toHaveLength(3);

    const byId = new Map(result!.map((item) => [item.menuItem.id, item]));
    expect(byId.get(COCA_ID)!.quantity).toBe(2);
    expect(byId.get(TORTA_ID)!.quantity).toBe(1);
    expect(byId.get(PUPUSA_REVUELTA_ID)!.quantity).toBe(4);
  });

  it('el item mas especifico gana: "2 pupusas de queso y frijol" no se confunde con "Pupusa revuelta"', () => {
    const result = parseOrderText('2 pupusas de queso y frijol', menuItems);
    expect(result).not.toBeNull();
    expect(result).toHaveLength(1);
    expect(result![0]!.quantity).toBe(2);
    expect(result![0]!.menuItem.id).toBe(PUPUSA_COMBO_ID);
  });

  it('distingue dos variedades de pupusa en el mismo mensaje: "2 pupusas revueltas y 3 de queso y frijol"', () => {
    const result = parseOrderText('quiero 2 pupusas revueltas y 3 de queso y frijol', menuItems);
    expect(result).not.toBeNull();
    expect(result).toHaveLength(2);

    const byId = new Map(result!.map((item) => [item.menuItem.id, item]));
    expect(byId.get(PUPUSA_REVUELTA_ID)!.quantity).toBe(2);
    expect(byId.get(PUPUSA_COMBO_ID)!.quantity).toBe(3);
  });

  it.each([
    ['3 pupusas; 2 tortas', PUPUSA_REVUELTA_ID, 3, TORTA_ID, 2],
    ['3 pupusas / 2 tortas', PUPUSA_REVUELTA_ID, 3, TORTA_ID, 2],
    ['3 pupusas mas 2 tortas', PUPUSA_REVUELTA_ID, 3, TORTA_ID, 2],
  ])('supports separator: %s', (message, idA, qtyA, idB, qtyB) => {
    const result = parseOrderText(message, menuItems);
    expect(result).not.toBeNull();
    expect(result).toHaveLength(2);
    const byId = new Map(result!.map((item) => [item.menuItem.id, item]));
    expect(byId.get(idA as number)!.quantity).toBe(qtyA);
    expect(byId.get(idB as number)!.quantity).toBe(qtyB);
  });

  it('parses quantity written after the product name: "pupusas 3"', () => {
    const result = parseOrderText('pupusas 3', menuItems);
    expect(result).not.toBeNull();
    expect(result).toHaveLength(1);
    expect(result![0]!.quantity).toBe(3);
    expect(result![0]!.menuItem.id).toBe(PUPUSA_REVUELTA_ID);
  });

  it('parses quantity written after the product name: "horchata x2"', () => {
    const result = parseOrderText('horchata x2', menuItems);
    expect(result).not.toBeNull();
    expect(result).toHaveLength(1);
    expect(result![0]!.quantity).toBe(2);
    expect(result![0]!.menuItem.id).toBe(HORCHATA_ID);
  });
});

describe('parseOrderSegments', () => {
  it('reports a colliding weak match as unmatched instead of merging silently', () => {
    // Menu de una sola palabra parecida para forzar que dos segmentos con
    // texto distinto puedan caer en el mismo id via fuzzy match.
    const collisionMenu: MenuItem[] = [
      {
        id: 1,
        name: 'Pupusa',
        description: null,
        price: 1.5,
        category: 'comida',
        available: true,
        created_at: testDate,
      },
    ];

    const { items, unmatched } = parseOrderSegments('3 pupusas, 2 pupusaz raras', collisionMenu, 0.5);
    expect(items).toHaveLength(1);
    expect(items[0]!.menuItem.id).toBe(1);
    expect(unmatched.length).toBeGreaterThan(0);
  });

  it('does not lose items across multiple products in one message (menu realista)', () => {
    const { items, unmatched, ambiguous } = parseOrderSegments('hola quiero 3 pupusas, 2 tortas y una horchata', menuItems);
    expect(items).toHaveLength(3);
    expect(unmatched).toHaveLength(0);
    expect(ambiguous).toHaveLength(0);
  });

  it('returns unmatched text for segments with no confident match', () => {
    const { items, unmatched } = parseOrderSegments('2 pupusas, asdfasdf qwerty', menuItems);
    expect(items).toHaveLength(1);
    expect(unmatched).toHaveLength(1);
    expect(unmatched[0]).toContain('asdfasdf');
  });

  it('does not split a menu item name that contains "y"', () => {
    const { items, unmatched, ambiguous } = parseOrderSegments('2 pupusas de queso y frijol', menuItems);
    expect(items).toHaveLength(1);
    expect(items[0]!.quantity).toBe(2);
    expect(items[0]!.menuItem.id).toBe(PUPUSA_COMBO_ID);
    expect(unmatched).toHaveLength(0);
    expect(ambiguous).toHaveLength(0);
  });

  // En WhatsApp es comun escribir "." donde iria una coma, sin espacio. Antes
  // de reconocerlo como separador, el mensaje entero caia como un solo
  // segmento ambiguo y el cliente perdia el pedido completo.
  it('splits on a dot used instead of a comma between products', () => {
    const { items } = parseOrderSegments('quiero 3 pupusas revueltas.2 tortas de pollo', menuItems);
    expect(items).toHaveLength(2);
    expect(items.map((entry) => entry.quantity).sort()).toEqual([2, 3]);
  });

  // Contracara del test de arriba: un decimal no puede partirse, o "1.5" se
  // convierte en dos segmentos y la cantidad se corrompe.
  it('does not split a decimal number', () => {
    const { items } = parseOrderSegments('2 pupusas revueltas por 1.50', menuItems);
    expect(items).toHaveLength(1);
    expect(items[0]!.quantity).toBe(2);
  });

  it('reports ambiguous when two menu items tie within the score gap instead of guessing', () => {
    const tiedMenu: MenuItem[] = [
      {
        id: 1,
        name: 'Pupusa revuelta',
        description: null,
        price: 1.5,
        category: 'comida',
        available: true,
        created_at: testDate,
      },
      {
        id: 2,
        name: 'Pupusa revoltosa',
        description: null,
        price: 1.5,
        category: 'comida',
        available: true,
        created_at: testDate,
      },
    ];

    const { items, ambiguous } = parseOrderSegments('quiero 2 pupusas', tiedMenu);
    expect(items).toHaveLength(0);
    expect(ambiguous).toHaveLength(1);
    expect(ambiguous[0]!.text).toBe('pupusas');
    expect(ambiguous[0]!.candidates.map((c) => c.id).sort()).toEqual([1, 2]);
  });

  it('does not report ambiguity for the acceptance cases (menu realista, 5 mensajes)', () => {
    const cases = [
      'hola quiero 3 pupusas, 2 tortas y una horchata',
      '2 pupusas y 3 pupusas',
      '3 pupusas; 2 tortas / 1 horchata',
      'pupusas 3',
      'dame dos cocas y una torta tambien 4 pupusas',
    ];

    for (const text of cases) {
      const { ambiguous, unmatched } = parseOrderSegments(text, menuItems);
      expect(ambiguous, `ambiguous for "${text}"`).toHaveLength(0);
      expect(unmatched, `unmatched for "${text}"`).toHaveLength(0);
    }
  });
});
