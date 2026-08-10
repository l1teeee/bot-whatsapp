import './test-env-setup';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { updatePendingOrder } from '../../src/modules/orders/orders.service';
import type { MenuItem } from '../../src/modules/menu/menu.types';
import type { Order } from '../../src/modules/orders/orders.types';
import {
  findOrderById,
  insertOrderLog,
  updateOrderContentIfPending,
} from '../../src/modules/orders/orders.repository';
import { getMenuItemsByIds } from '../../src/modules/menu/menu.service';

vi.mock('../../src/modules/orders/orders.repository', () => ({
  findOrderById: vi.fn(),
  insertOrderLog: vi.fn(),
  updateOrderContentIfPending: vi.fn(),
}));

vi.mock('../../src/modules/menu/menu.service', () => ({
  getMenuItemsByIds: vi.fn(),
}));

const mockedFindOrderById = vi.mocked(findOrderById);
const mockedInsertOrderLog = vi.mocked(insertOrderLog);
const mockedUpdateOrderContentIfPending = vi.mocked(updateOrderContentIfPending);
const mockedGetMenuItemsByIds = vi.mocked(getMenuItemsByIds);
const now = new Date('2026-08-10T18:00:00.000Z');

const baseOrder: Order = {
  id: 42,
  tenant_id: 1,
  phone_number: '+50370000000',
  items: [{ menu_item_id: 1, name: 'Hamburguesa Clasica', quantity: 1, unit_price: 8.5 }],
  total: 8.5,
  status: 'pending',
  notes: null,
  position: 0,
  created_at: now,
  updated_at: now,
};

const coca: MenuItem = {
  id: 2,
  tenant_id: 1,
  name: 'Coca Cola',
  description: null,
  price: 2,
  category: 'bebida',
  available: true,
  created_at: now,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockedFindOrderById.mockResolvedValue(baseOrder);
  mockedGetMenuItemsByIds.mockResolvedValue([coca]);
  mockedUpdateOrderContentIfPending.mockResolvedValue({
    ...baseOrder,
    items: [...baseOrder.items, { menu_item_id: 2, name: 'Coca Cola', quantity: 1, unit_price: 2 }],
    total: 10.5,
  });
  mockedInsertOrderLog.mockResolvedValue();
});

describe('updatePendingOrder', () => {
  it('valida pending y actualiza contenido con precio fresco del menu', async () => {
    const result = await updatePendingOrder(
      1,
      42,
      [
        ...baseOrder.items,
        { menu_item_id: 2, name: 'texto del cliente', quantity: 1, unit_price: 999 },
      ],
      'que la horchata sea de morro',
    );

    expect(result.kind).toBe('updated');
    expect(mockedUpdateOrderContentIfPending).toHaveBeenCalledWith(
      1,
      42,
      [
        baseOrder.items[0],
        { menu_item_id: 2, name: 'Coca Cola', quantity: 1, unit_price: 2 },
      ],
      10.5,
      'que la horchata sea de morro',
    );
    expect(mockedInsertOrderLog).toHaveBeenCalledWith(1, 42, 'updated', 'Pedido modificado desde WhatsApp');
  });

  it('bloquea processing antes de consultar o guardar cambios', async () => {
    const processingOrder = { ...baseOrder, status: 'processing' as const };
    mockedFindOrderById.mockResolvedValue(processingOrder);

    const result = await updatePendingOrder(
      1,
      42,
      [...baseOrder.items, { menu_item_id: 2, name: 'Coca Cola', quantity: 1, unit_price: 2 }],
      null,
    );

    expect(result).toEqual({ kind: 'blocked', order: processingOrder });
    expect(mockedGetMenuItemsByIds).not.toHaveBeenCalled();
    expect(mockedUpdateOrderContentIfPending).not.toHaveBeenCalled();
  });

  it('detecta una carrera si el pedido pasa a processing durante la escritura', async () => {
    const processingOrder = { ...baseOrder, status: 'processing' as const };
    mockedFindOrderById
      .mockResolvedValueOnce(baseOrder)
      .mockResolvedValueOnce(processingOrder);
    mockedUpdateOrderContentIfPending.mockResolvedValue(null);

    const result = await updatePendingOrder(
      1,
      42,
      [...baseOrder.items, { menu_item_id: 2, name: 'Coca Cola', quantity: 1, unit_price: 2 }],
      null,
    );

    expect(result).toEqual({ kind: 'blocked', order: processingOrder });
  });
});
