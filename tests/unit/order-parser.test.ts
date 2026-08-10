import { describe, it, expect } from 'vitest';
import { parseOrderText, type ParsedItem } from '../../src/shared/utils/order-parser';
import type { MenuItem } from '../../src/modules/menu/menu.types';

const testDate = new Date();

const menuItems: MenuItem[] = [
  {
    id: 1,
    name: 'Hamburguesa Clasica',
    description: null,
    price: 8.5,
    category: 'comida',
    available: true,
    created_at: testDate,
  },
  {
    id: 2,
    name: 'Coca Cola',
    description: null,
    price: 2,
    category: 'bebida',
    available: true,
    created_at: testDate,
  },
  {
    id: 3,
    name: 'Papas Fritas',
    description: null,
    price: 3.5,
    category: 'comida',
    available: true,
    created_at: testDate,
  },
  {
    id: 4,
    name: 'Pupusa',
    description: null,
    price: 1.5,
    category: 'comida',
    available: true,
    created_at: testDate,
  },
];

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

  it('parses single item with explicit numeric quantity', () => {
    const result = parseOrderText('2 hamburguesas', menuItems);
    expect(result).not.toBeNull();
    expect(result).toHaveLength(1);
    expect(result![0]!.quantity).toBe(2);
    expect(result![0]!.menuItem.id).toBe(1);
    expect(result![0]!.menuItem.name).toBe('Hamburguesa Clasica');
  });

  it('parses multiple items separated by comma', () => {
    const result = parseOrderText('2 hamburguesas, 1 coca cola', menuItems);
    expect(result).not.toBeNull();
    expect(result).toHaveLength(2);

    const items = result!.sort((a, b) => a.menuItem.id - b.menuItem.id);
    expect(items[0]!.quantity).toBe(2);
    expect(items[0]!.menuItem.id).toBe(1);
    expect(items[1]!.quantity).toBe(1);
    expect(items[1]!.menuItem.id).toBe(2);
  });

  it('parses item with lower threshold for fuzzy matching', () => {
    const result = parseOrderText('coca', menuItems, 0.4);
    expect(result).not.toBeNull();
    expect(result).toHaveLength(1);
    expect(result![0]!.menuItem.id).toBe(2);
  });

  it('assumes quantity of 1 when no number is provided', () => {
    const result = parseOrderText('coca cola', menuItems);
    expect(result).not.toBeNull();
    expect(result).toHaveLength(1);
    expect(result![0]!.quantity).toBe(1);
    expect(result![0]!.menuItem.id).toBe(2);
  });

  it('parses Spanish number words', () => {
    const result = parseOrderText('dos hamburguesas', menuItems);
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
    expect(result![0]!.menuItem.id).toBe(4);
    expect(result![0]!.quantity).toBe(2);
  });

  it('parses items separated by newline', () => {
    const result = parseOrderText('2 hamburguesas\n1 coca cola', menuItems);
    expect(result).not.toBeNull();
    expect(result).toHaveLength(2);
  });

  it('parses items separated by "y"', () => {
    const result = parseOrderText('2 hamburguesas y 3 papas fritas', menuItems);
    expect(result).not.toBeNull();
    expect(result).toHaveLength(2);
    const items = result!.sort((a, b) => a.menuItem.id - b.menuItem.id);
    expect(items[1]!.quantity).toBe(3);
    expect(items[1]!.menuItem.id).toBe(3);
  });

  it('respects custom threshold', () => {
    const result = parseOrderText('xyz', menuItems, 0.99);
    expect(result).toBeNull();
  });

  it('accumulates quantities for duplicate items in single order', () => {
    const result = parseOrderText('1 hamburguesa, 1 hamburguesa', menuItems);
    expect(result).not.toBeNull();
    expect(result).toHaveLength(1);
    expect(result![0]!.quantity).toBe(2);
    expect(result![0]!.menuItem.id).toBe(1);
  });
});
