import { AppError } from '../../shared/errors/app-error';
import type { MenuItem, CreateMenuItemInput, UpdateMenuItemInput } from './menu.types';
import {
  findAvailableMenuItems,
  findMenuItemsByIds,
  insertMenuItem,
  updateMenuItemById,
} from './menu.repository';

export async function getAvailableMenuItems(tenantId: number): Promise<MenuItem[]> {
  return findAvailableMenuItems(tenantId);
}

export async function getMenuItemsByIds(tenantId: number, ids: number[]): Promise<MenuItem[]> {
  return findMenuItemsByIds(tenantId, ids);
}

export async function createMenuItem(tenantId: number, input: CreateMenuItemInput): Promise<MenuItem> {
  if (input.price <= 0) {
    throw AppError.validation('Price must be greater than 0');
  }
  return insertMenuItem(tenantId, input);
}

export async function updateMenuItem(tenantId: number, id: number, input: UpdateMenuItemInput): Promise<MenuItem> {
  if (input.price !== undefined && input.price <= 0) {
    throw AppError.validation('Price must be greater than 0');
  }

  const updated = await updateMenuItemById(tenantId, id, input);
  if (!updated) {
    throw AppError.notFound(`Menu item ${id} not found`);
  }
  return updated;
}
