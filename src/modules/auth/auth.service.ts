import crypto from 'crypto';
import { hash as argonHash, verify as argonVerify, Algorithm } from '@node-rs/argon2';
import jwt from 'jsonwebtoken';
import { env } from '../../config/env';
import { AppError } from '../../shared/errors/app-error';
import { generateOpaqueToken, hashToken } from '../../shared/utils/crypto';
import type {
  Account,
  AccessTokenClaims,
  AccountRole,
  AuthenticatedActor,
  PublicAccount,
  SessionContext,
} from './auth.types';
import {
  acceptInvitationAndCreateAccount,
  countAccounts,
  countOwners,
  createTenantWithOwner,
  deleteInvitation,
  findAccountByEmail,
  findAccountById,
  findInvitationByHash,
  findRefreshTokenByHash,
  insertInvitation,
  insertRefreshToken,
  listAccountsByTenant,
  listPendingInvitations,
  revokeAllRefreshTokensForAccount,
  revokeRefreshToken,
  rotateRefreshToken,
  touchLastLogin,
  updateAccountPassword,
  updateAccountStatus,
} from './auth.repository';

// Parametros minimos recomendados por OWASP para Argon2id (19 MiB, 2 pasadas).
const ARGON_OPTIONS = {
  algorithm: Algorithm.Argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
} as const;

const JWT_ISSUER = 'whatsapp-order-bot';
const JWT_AUDIENCE = 'dashboard';
const INVITATION_TTL_DAYS = 7;

// Un login contra un email inexistente debe costar lo mismo que uno con la
// contrasena equivocada; si no, el tiempo de respuesta delata que cuentas existen.
let dummyHashPromise: Promise<string> | null = null;

function dummyHash(): Promise<string> {
  dummyHashPromise ??= argonHash('nonexistent-account-placeholder', ARGON_OPTIONS);
  return dummyHashPromise;
}

export function hashPassword(password: string): Promise<string> {
  return argonHash(password, ARGON_OPTIONS);
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await argonVerify(passwordHash, password, ARGON_OPTIONS);
  } catch {
    return false;
  }
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function slugify(value: string): string {
  const base = value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);

  return `${base || 'tenant'}-${Date.now().toString(36)}`;
}

export function signAccessToken(account: Account): string {
  const claims: AccessTokenClaims = {
    sub: String(account.id),
    tid: account.tenant_id,
    role: account.role,
    email: account.email,
  };

  return jwt.sign(claims, env.JWT_SECRET, {
    algorithm: 'HS256',
    expiresIn: `${env.ACCESS_TOKEN_TTL_MINUTES}m`,
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
  });
}

export function verifyAccessToken(token: string): AuthenticatedActor {
  let decoded: jwt.JwtPayload;

  try {
    decoded = jwt.verify(token, env.JWT_SECRET, {
      algorithms: ['HS256'],
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    }) as jwt.JwtPayload;
  } catch {
    throw AppError.unauthorized('Sesion invalida o expirada');
  }

  const accountId = Number(decoded.sub);
  const tenantId = decoded.tid as number | undefined;
  const role = decoded.role as AccountRole | undefined;
  const email = decoded.email as string | undefined;

  if (!Number.isInteger(accountId) || !Number.isInteger(tenantId) || !role || !email) {
    throw AppError.unauthorized('Sesion invalida o expirada');
  }

  return { accountId, tenantId: tenantId as number, role, email };
}

function refreshExpiry(): Date {
  return new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);
}

export function toPublicAccount(account: Account): PublicAccount {
  return {
    id: account.id,
    email: account.email,
    name: account.name,
    role: account.role,
    status: account.status,
    created_at: account.created_at,
  };
}

export interface AuthResult {
  account: PublicAccount;
  tenantId: number;
  accessToken: string;
  refreshToken: string;
}

async function issueSession(account: Account, session: SessionContext): Promise<AuthResult> {
  const refreshToken = generateOpaqueToken();

  await insertRefreshToken({
    accountId: account.id,
    tokenHash: hashToken(refreshToken),
    expiresAt: refreshExpiry(),
    session,
  });

  return {
    account: toPublicAccount(account),
    tenantId: account.tenant_id,
    accessToken: signAccessToken(account),
    refreshToken,
  };
}

export interface RegistrationStatus {
  /** Si es true el formulario de registro funciona sin nada mas. */
  open: boolean;
  /** Si es true hace falta un codigo de alta para crear un restaurante nuevo. */
  requires_code: boolean;
}

export async function getRegistrationStatus(): Promise<RegistrationStatus> {
  const bootstrap = (await countAccounts()) === 0;

  return {
    open: bootstrap || env.TENANT_SIGNUP_CODE !== undefined,
    requires_code: !bootstrap && env.TENANT_SIGNUP_CODE !== undefined,
  };
}

/**
 * El primer registro crea el tenant inicial y adopta los datos que ya existian.
 *
 * A partir de ahi el alta de companeros de equipo va por invitacion, y dar de
 * alta un restaurante NUEVO exige TENANT_SIGNUP_CODE. Un tenant nuevo nace
 * vacio y aislado, asi que esto no expone datos de nadie: el codigo esta para
 * evitar altas masivas, no para proteger informacion.
 */
export async function register(
  input: {
    name: string;
    email: string;
    password: string;
    restaurant_name: string;
    signup_code?: string;
  },
  session: SessionContext
): Promise<AuthResult> {
  const isBootstrap = (await countAccounts()) === 0;

  if (!isBootstrap) {
    const expected = env.TENANT_SIGNUP_CODE;

    if (expected === undefined) {
      throw AppError.forbidden(
        'El registro publico esta cerrado. Pide una invitacion al administrador de tu equipo.'
      );
    }

    const provided = input.signup_code ?? '';
    const providedBuffer = Buffer.from(provided);
    const expectedBuffer = Buffer.from(expected);
    const matches =
      providedBuffer.length === expectedBuffer.length &&
      crypto.timingSafeEqual(providedBuffer, expectedBuffer);

    if (!matches) {
      throw AppError.forbidden('Codigo de alta invalido');
    }
  }

  const email = normalizeEmail(input.email);

  if (await findAccountByEmail(email)) {
    throw AppError.conflict('Ya existe una cuenta con ese email');
  }

  const passwordHash = await hashPassword(input.password);

  const { account } = await createTenantWithOwner({
    restaurantName: input.restaurant_name,
    slug: slugify(input.restaurant_name),
    email,
    passwordHash,
    name: input.name,
    adoptOrphan: isBootstrap,
  });

  return issueSession(account, session);
}

export async function login(
  input: { email: string; password: string },
  session: SessionContext
): Promise<AuthResult> {
  const email = normalizeEmail(input.email);
  const account = await findAccountByEmail(email);

  // Mismo mensaje y mismo coste en los tres casos de fallo: nada distingue
  // "no existe" de "contrasena incorrecta" de "deshabilitada".
  if (!account) {
    await verifyPassword(await dummyHash(), input.password);
    throw AppError.unauthorized('Email o contrasena incorrectos');
  }

  const passwordOk = await verifyPassword(account.password_hash, input.password);

  if (!passwordOk || account.status !== 'active') {
    throw AppError.unauthorized('Email o contrasena incorrectos');
  }

  await touchLastLogin(account.id);

  return issueSession(account, session);
}

export async function refreshSession(
  presentedToken: string,
  session: SessionContext
): Promise<AuthResult> {
  const tokenHash = hashToken(presentedToken);
  const record = await findRefreshTokenByHash(tokenHash);

  if (!record) {
    throw AppError.unauthorized('Sesion invalida');
  }

  // Un token ya rotado que vuelve a aparecer significa que alguien tiene una
  // copia robada: se cierran todas las sesiones de la cuenta.
  if (record.revoked_at !== null) {
    await revokeAllRefreshTokensForAccount(record.account_id);
    throw AppError.unauthorized('Sesion invalida');
  }

  if (record.expires_at.getTime() < Date.now()) {
    throw AppError.unauthorized('Sesion expirada');
  }

  const account = await findAccountById(record.account_id);

  if (!account || account.status !== 'active') {
    await revokeAllRefreshTokensForAccount(record.account_id);
    throw AppError.unauthorized('Sesion invalida');
  }

  const newToken = generateOpaqueToken();
  const rotated = await rotateRefreshToken({
    currentId: record.id,
    accountId: account.id,
    newTokenHash: hashToken(newToken),
    expiresAt: refreshExpiry(),
    session,
  });

  if (rotated === null) {
    throw AppError.unauthorized('Sesion invalida');
  }

  return {
    account: toPublicAccount(account),
    tenantId: account.tenant_id,
    accessToken: signAccessToken(account),
    refreshToken: newToken,
  };
}

export async function logout(presentedToken: string | undefined): Promise<void> {
  if (presentedToken) {
    await revokeRefreshToken(hashToken(presentedToken));
  }
}

export async function getCurrentAccount(accountId: number): Promise<Account> {
  const account = await findAccountById(accountId);

  if (!account || account.status !== 'active') {
    throw AppError.unauthorized('Sesion invalida');
  }

  return account;
}

export async function changePassword(
  accountId: number,
  input: { current_password: string; new_password: string }
): Promise<void> {
  const account = await getCurrentAccount(accountId);
  const ok = await verifyPassword(account.password_hash, input.current_password);

  if (!ok) {
    throw AppError.unauthorized('La contrasena actual es incorrecta');
  }

  await updateAccountPassword(accountId, await hashPassword(input.new_password));
  // Cambiar la contrasena expulsa cualquier sesion abierta en otro dispositivo.
  await revokeAllRefreshTokensForAccount(accountId);
}

// --- Gestion de equipo ---

export async function listTeam(tenantId: number): Promise<PublicAccount[]> {
  return listAccountsByTenant(tenantId);
}

export async function inviteMember(
  actor: AuthenticatedActor,
  input: { email: string; role: AccountRole }
): Promise<{ email: string; role: AccountRole; invite_url: string; expires_at: Date }> {
  const email = normalizeEmail(input.email);

  if (await findAccountByEmail(email)) {
    throw AppError.conflict('Ya existe una cuenta con ese email');
  }

  const token = generateOpaqueToken();
  const expiresAt = new Date(Date.now() + INVITATION_TTL_DAYS * 24 * 60 * 60 * 1000);

  const invitation = await insertInvitation({
    tenantId: actor.tenantId,
    email,
    role: input.role,
    tokenHash: hashToken(token),
    invitedByAccountId: actor.accountId,
    expiresAt,
  });

  // No hay proveedor de email configurado: el owner comparte el link a mano.
  return {
    email: invitation.email,
    role: invitation.role,
    invite_url: `${env.APP_URL}/accept-invite?token=${token}`,
    expires_at: invitation.expires_at,
  };
}

export async function acceptInvitation(
  input: { token: string; name: string; password: string },
  session: SessionContext
): Promise<AuthResult> {
  const invitation = await findInvitationByHash(hashToken(input.token));

  if (!invitation || invitation.accepted_at !== null) {
    throw AppError.unauthorized('Invitacion invalida o ya utilizada');
  }

  if (invitation.expires_at.getTime() < Date.now()) {
    throw AppError.unauthorized('La invitacion expiro');
  }

  if (await findAccountByEmail(invitation.email)) {
    throw AppError.conflict('Ya existe una cuenta con ese email');
  }

  const account = await acceptInvitationAndCreateAccount({
    invitationId: invitation.id,
    tenantId: invitation.tenant_id,
    email: invitation.email,
    passwordHash: await hashPassword(input.password),
    name: input.name,
    role: invitation.role,
  });

  if (!account) {
    throw AppError.unauthorized('Invitacion invalida o ya utilizada');
  }

  return issueSession(account, session);
}

export async function listInvitations(tenantId: number) {
  return listPendingInvitations(tenantId);
}

export async function revokeInvitation(id: number, tenantId: number): Promise<void> {
  const deleted = await deleteInvitation(id, tenantId);

  if (!deleted) {
    throw AppError.notFound('Invitacion no encontrada');
  }
}

export async function setMemberStatus(
  actor: AuthenticatedActor,
  targetAccountId: number,
  status: 'active' | 'disabled'
): Promise<PublicAccount> {
  if (targetAccountId === actor.accountId) {
    throw AppError.validation('No puedes cambiar el estado de tu propia cuenta');
  }

  const target = await findAccountById(targetAccountId);

  if (!target || target.tenant_id !== actor.tenantId) {
    throw AppError.notFound('Cuenta no encontrada');
  }

  // Dejar el tenant sin ningun owner activo lo volveria inadministrable.
  if (status === 'disabled' && target.role === 'owner' && (await countOwners(actor.tenantId)) <= 1) {
    throw AppError.validation('No puedes deshabilitar al unico owner activo');
  }

  const updated = await updateAccountStatus(targetAccountId, actor.tenantId, status);

  if (!updated) {
    throw AppError.notFound('Cuenta no encontrada');
  }

  if (status === 'disabled') {
    await revokeAllRefreshTokensForAccount(targetAccountId);
  }

  return updated;
}
