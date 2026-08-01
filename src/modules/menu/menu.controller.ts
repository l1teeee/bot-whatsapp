import { z } from 'zod';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { apiSuccess } from '../../shared/types/api-response';
import { AppError } from '../../shared/errors/app-error';
import { createMenuItem, getAvailableMenuItems, updateMenuItem } from './menu.service';
import type { MenuItem } from './menu.types';

export async function listAvailable(
  _request: FastifyRequest,
  _reply: FastifyReply,
): Promise<ReturnType<typeof apiSuccess<MenuItem[]>>> {
  const items = await getAvailableMenuItems();
  return apiSuccess(items);
}

export async function create(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<ReturnType<typeof apiSuccess<MenuItem>>> {
  const bodySchema = z.object({
    name: z.string().min(1),
    description: z.string().optional(),
    price: z.number().positive(),
    category: z.string().optional(),
    available: z.boolean().optional(),
  });

  const parsed = bodySchema.safeParse(request.body);
  if (!parsed.success) {
    throw AppError.validation(parsed.error.issues.map((i) => i.message).join(', '));
  }

  const item = await createMenuItem(parsed.data);
  reply.code(201);
  return apiSuccess(item);
}

export async function updatePatch(
  request: FastifyRequest,
  _reply: FastifyReply,
): Promise<ReturnType<typeof apiSuccess<MenuItem>>> {
  const paramsSchema = z.object({
    id: z.coerce.number().int().positive(),
  });

  const parsedParams = paramsSchema.safeParse(request.params);
  if (!parsedParams.success) {
    throw AppError.validation(parsedParams.error.issues.map((i) => i.message).join(', '));
  }

  const bodySchema = z.object({
    name: z.string().min(1).optional(),
    description: z.string().optional(),
    price: z.number().positive().optional(),
    category: z.string().optional(),
    available: z.boolean().optional(),
  });

  const parsedBody = bodySchema.safeParse(request.body);
  if (!parsedBody.success) {
    throw AppError.validation(parsedBody.error.issues.map((i) => i.message).join(', '));
  }

  const item = await updateMenuItem(parsedParams.data.id, parsedBody.data);
  return apiSuccess(item);
}
