import { AppError } from '../../shared/errors/app-error';
import type { MenuItem, CreateMenuItemInput, UpdateMenuItemInput } from './menu.types';
import {
  findAvailableMenuItems,
  insertMenuItem,
  updateMenuItemById,
} from './menu.repository';

export async function getAvailableMenuItems(): Promise<MenuItem[]> {
  return findAvailableMenuItems();
}

export async function createMenuItem(input: CreateMenuItemInput): Promise<MenuItem> {
  if (input.price <= 0) {
    throw AppError.validation('Price must be greater than 0');
  }
  return insertMenuItem(input);
}

export async function updateMenuItem(id: number, input: UpdateMenuItemInput): Promise<MenuItem> {
  if (input.price !== undefined && input.price <= 0) {
    throw AppError.validation('Price must be greater than 0');
  }

  const updated = await updateMenuItemById(id, input);
  if (!updated) {
    throw AppError.notFound(`Menu item ${id} not found`);
  }
  return updated;
}
