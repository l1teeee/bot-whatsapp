import { z } from 'zod';

export type AccountRole = 'owner' | 'staff';
export type AccountStatus = 'active' | 'disabled';

export interface Account {
  id: number;
  tenant_id: number;
  email: string;
  password_hash: string;
  name: string;
  role: AccountRole;
  status: AccountStatus;
  last_login_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

/** Lo que se expone al cliente: nunca incluye password_hash. */
export interface PublicAccount {
  id: number;
  email: string;
  name: string;
  role: AccountRole;
  status: AccountStatus;
  created_at: Date;
}

export interface AuthenticatedActor {
  accountId: number;
  tenantId: number;
  role: AccountRole;
  email: string;
}

export interface AccessTokenClaims {
  sub: string;
  tid: number;
  role: AccountRole;
  email: string;
}

export interface RefreshTokenRecord {
  id: string;
  account_id: number;
  expires_at: Date;
  revoked_at: Date | null;
  replaced_by_id: string | null;
}

export interface SessionContext {
  userAgent: string | null;
  ip: string | null;
}

// Un maximo explicito evita que un body enorme llegue a argon2, que es caro por
// diseno; sin el, la propia funcion de hashing seria un vector de DoS.
const passwordSchema = z
  .string()
  .min(10, 'La contrasena debe tener al menos 10 caracteres')
  .max(200, 'La contrasena no puede superar los 200 caracteres');

const emailSchema = z.string().email('Email invalido').max(254);

export const registerSchema = z.object({
  name: z.string().min(1, 'El nombre es obligatorio').max(120),
  email: emailSchema,
  password: passwordSchema,
  restaurant_name: z.string().min(1, 'El nombre del restaurante es obligatorio').max(120),
  // Solo se exige a partir del segundo restaurante. Ver auth.service#register.
  signup_code: z.string().max(200).optional(),
});

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'La contrasena es obligatoria').max(200),
});

export const createInvitationSchema = z.object({
  email: emailSchema,
  role: z.enum(['owner', 'staff']),
});

export const acceptInvitationSchema = z.object({
  token: z.string().min(1),
  name: z.string().min(1).max(120),
  password: passwordSchema,
});

export const changePasswordSchema = z.object({
  current_password: z.string().min(1).max(200),
  new_password: passwordSchema,
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type CreateInvitationInput = z.infer<typeof createInvitationSchema>;
export type AcceptInvitationInput = z.infer<typeof acceptInvitationSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
