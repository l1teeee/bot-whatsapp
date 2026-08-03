import { pool } from '../../config/db';
import type {
  Account,
  AccountRole,
  AccountStatus,
  PublicAccount,
  RefreshTokenRecord,
  SessionContext,
} from './auth.types';

const ACCOUNT_COLUMNS = `id, tenant_id, email, password_hash, name, role, status,
                         last_login_at, created_at, updated_at`;

function mapAccount(row: Record<string, unknown>): Account {
  return {
    id: row.id as number,
    tenant_id: row.tenant_id as number,
    email: row.email as string,
    password_hash: row.password_hash as string,
    name: row.name as string,
    role: row.role as AccountRole,
    status: row.status as AccountStatus,
    last_login_at: (row.last_login_at as Date | null) ?? null,
    created_at: row.created_at as Date,
    updated_at: row.updated_at as Date,
  };
}

function mapPublicAccount(row: Record<string, unknown>): PublicAccount {
  return {
    id: row.id as number,
    email: row.email as string,
    name: row.name as string,
    role: row.role as AccountRole,
    status: row.status as AccountStatus,
    created_at: row.created_at as Date,
  };
}

export async function findAccountByEmail(email: string): Promise<Account | null> {
  const result = await pool.query(`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE email = $1`, [email]);
  const row = result.rows[0];
  return row ? mapAccount(row) : null;
}

export async function findAccountById(id: number): Promise<Account | null> {
  const result = await pool.query(`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE id = $1`, [id]);
  const row = result.rows[0];
  return row ? mapAccount(row) : null;
}

export async function countAccounts(): Promise<number> {
  const result = await pool.query('SELECT COUNT(*)::int AS count FROM accounts');
  return result.rows[0].count as number;
}

export async function listAccountsByTenant(tenantId: number): Promise<PublicAccount[]> {
  const result = await pool.query(
    'SELECT id, email, name, role, status, created_at FROM accounts WHERE tenant_id = $1 ORDER BY created_at ASC',
    [tenantId]
  );
  return result.rows.map(mapPublicAccount);
}

/**
 * Crea el tenant y su cuenta owner en una sola transaccion.
 *
 * Con `adoptOrphan`, si existe un tenant sin ninguna cuenta lo reutiliza en vez
 * de crear uno nuevo. Es el caso del primer registro: el tenant por defecto ya
 * tiene los pedidos y el menu anteriores a la migracion multi-tenant, y deben
 * quedar bajo esa primera cuenta en lugar de quedar huerfanos. A partir del
 * segundo restaurante siempre se crea uno nuevo y vacio.
 */
export async function createTenantWithOwner(params: {
  restaurantName: string;
  slug: string;
  email: string;
  passwordHash: string;
  name: string;
  adoptOrphan: boolean;
}): Promise<{ account: Account; tenantId: number }> {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const orphan = params.adoptOrphan
      ? await client.query<{ id: number }>(
          `SELECT t.id FROM tenants t
           WHERE t.deleted_at IS NULL
             AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.tenant_id = t.id)
           ORDER BY t.id LIMIT 1
           FOR UPDATE`
        )
      : { rows: [] as { id: number }[] };

    let tenantId: number;

    if (orphan.rows.length > 0) {
      tenantId = orphan.rows[0].id;
      await client.query('UPDATE tenants SET name = $1, updated_at = NOW() WHERE id = $2', [
        params.restaurantName,
        tenantId,
      ]);
    } else {
      const inserted = await client.query<{ id: number }>(
        'INSERT INTO tenants (name, slug) VALUES ($1, $2) RETURNING id',
        [params.restaurantName, params.slug]
      );
      tenantId = inserted.rows[0].id;
    }

    const accountResult = await client.query(
      `INSERT INTO accounts (tenant_id, email, password_hash, name, role)
       VALUES ($1, $2, $3, $4, 'owner')
       RETURNING ${ACCOUNT_COLUMNS}`,
      [tenantId, params.email, params.passwordHash, params.name]
    );

    await client.query('COMMIT');

    return { account: mapAccount(accountResult.rows[0]), tenantId };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function insertAccount(params: {
  tenantId: number;
  email: string;
  passwordHash: string;
  name: string;
  role: AccountRole;
}): Promise<Account> {
  const result = await pool.query(
    `INSERT INTO accounts (tenant_id, email, password_hash, name, role)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING ${ACCOUNT_COLUMNS}`,
    [params.tenantId, params.email, params.passwordHash, params.name, params.role]
  );
  return mapAccount(result.rows[0]);
}

export async function touchLastLogin(accountId: number): Promise<void> {
  await pool.query('UPDATE accounts SET last_login_at = NOW() WHERE id = $1', [accountId]);
}

export async function updateAccountPassword(accountId: number, passwordHash: string): Promise<void> {
  await pool.query('UPDATE accounts SET password_hash = $1, updated_at = NOW() WHERE id = $2', [
    passwordHash,
    accountId,
  ]);
}

export async function updateAccountStatus(
  accountId: number,
  tenantId: number,
  status: AccountStatus
): Promise<PublicAccount | null> {
  const result = await pool.query(
    `UPDATE accounts SET status = $1, updated_at = NOW()
     WHERE id = $2 AND tenant_id = $3
     RETURNING id, email, name, role, status, created_at`,
    [status, accountId, tenantId]
  );
  const row = result.rows[0];
  return row ? mapPublicAccount(row) : null;
}

export async function countOwners(tenantId: number): Promise<number> {
  const result = await pool.query(
    `SELECT COUNT(*)::int AS count FROM accounts
     WHERE tenant_id = $1 AND role = 'owner' AND status = 'active'`,
    [tenantId]
  );
  return result.rows[0].count as number;
}

// --- Refresh tokens ---

export async function insertRefreshToken(params: {
  accountId: number;
  tokenHash: string;
  expiresAt: Date;
  session: SessionContext;
}): Promise<string> {
  const result = await pool.query<{ id: string }>(
    `INSERT INTO refresh_tokens (account_id, token_hash, expires_at, user_agent, ip)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id`,
    [
      params.accountId,
      params.tokenHash,
      params.expiresAt,
      params.session.userAgent,
      params.session.ip,
    ]
  );
  return result.rows[0].id;
}

export async function findRefreshTokenByHash(tokenHash: string): Promise<RefreshTokenRecord | null> {
  const result = await pool.query(
    'SELECT id, account_id, expires_at, revoked_at, replaced_by_id FROM refresh_tokens WHERE token_hash = $1',
    [tokenHash]
  );
  const row = result.rows[0];

  if (!row) return null;

  return {
    id: row.id as string,
    account_id: row.account_id as number,
    expires_at: row.expires_at as Date,
    revoked_at: (row.revoked_at as Date | null) ?? null,
    replaced_by_id: (row.replaced_by_id as string | null) ?? null,
  };
}

/**
 * Rota un refresh token: revoca el anterior y emite el nuevo en una sola
 * transaccion, de modo que dos refresh concurrentes no puedan producir dos
 * tokens vivos a partir del mismo padre.
 */
export async function rotateRefreshToken(params: {
  currentId: string;
  accountId: number;
  newTokenHash: string;
  expiresAt: Date;
  session: SessionContext;
}): Promise<string | null> {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const locked = await client.query<{ revoked_at: Date | null }>(
      'SELECT revoked_at FROM refresh_tokens WHERE id = $1 FOR UPDATE',
      [params.currentId]
    );

    if (locked.rows.length === 0 || locked.rows[0].revoked_at !== null) {
      await client.query('ROLLBACK');
      return null;
    }

    const inserted = await client.query<{ id: string }>(
      `INSERT INTO refresh_tokens (account_id, token_hash, expires_at, user_agent, ip)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id`,
      [
        params.accountId,
        params.newTokenHash,
        params.expiresAt,
        params.session.userAgent,
        params.session.ip,
      ]
    );

    await client.query('UPDATE refresh_tokens SET revoked_at = NOW(), replaced_by_id = $1 WHERE id = $2', [
      inserted.rows[0].id,
      params.currentId,
    ]);

    await client.query('COMMIT');
    return inserted.rows[0].id;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function revokeRefreshToken(tokenHash: string): Promise<void> {
  await pool.query(
    'UPDATE refresh_tokens SET revoked_at = NOW() WHERE token_hash = $1 AND revoked_at IS NULL',
    [tokenHash]
  );
}

export async function revokeAllRefreshTokensForAccount(accountId: number): Promise<void> {
  await pool.query(
    'UPDATE refresh_tokens SET revoked_at = NOW() WHERE account_id = $1 AND revoked_at IS NULL',
    [accountId]
  );
}

export async function deleteExpiredRefreshTokens(): Promise<number> {
  const result = await pool.query(
    "DELETE FROM refresh_tokens WHERE expires_at < NOW() - INTERVAL '7 days'"
  );
  return result.rowCount ?? 0;
}

// --- Invitaciones ---

export interface InvitationRecord {
  id: number;
  tenant_id: number;
  email: string;
  role: AccountRole;
  expires_at: Date;
  accepted_at: Date | null;
}

export async function insertInvitation(params: {
  tenantId: number;
  email: string;
  role: AccountRole;
  tokenHash: string;
  invitedByAccountId: number;
  expiresAt: Date;
}): Promise<InvitationRecord> {
  const result = await pool.query(
    `INSERT INTO invitations (tenant_id, email, role, token_hash, invited_by_account_id, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (tenant_id, email) WHERE accepted_at IS NULL
     DO UPDATE SET role = EXCLUDED.role,
                   token_hash = EXCLUDED.token_hash,
                   invited_by_account_id = EXCLUDED.invited_by_account_id,
                   expires_at = EXCLUDED.expires_at,
                   created_at = NOW()
     RETURNING id, tenant_id, email, role, expires_at, accepted_at`,
    [
      params.tenantId,
      params.email,
      params.role,
      params.tokenHash,
      params.invitedByAccountId,
      params.expiresAt,
    ]
  );

  const row = result.rows[0];
  return {
    id: row.id as number,
    tenant_id: row.tenant_id as number,
    email: row.email as string,
    role: row.role as AccountRole,
    expires_at: row.expires_at as Date,
    accepted_at: (row.accepted_at as Date | null) ?? null,
  };
}

export async function findInvitationByHash(tokenHash: string): Promise<InvitationRecord | null> {
  const result = await pool.query(
    'SELECT id, tenant_id, email, role, expires_at, accepted_at FROM invitations WHERE token_hash = $1',
    [tokenHash]
  );
  const row = result.rows[0];

  if (!row) return null;

  return {
    id: row.id as number,
    tenant_id: row.tenant_id as number,
    email: row.email as string,
    role: row.role as AccountRole,
    expires_at: row.expires_at as Date,
    accepted_at: (row.accepted_at as Date | null) ?? null,
  };
}

/**
 * Acepta la invitacion y crea la cuenta atomicamente: si dos personas abren el
 * mismo link a la vez, solo una gana (el UPDATE condicional actua de cerrojo).
 */
export async function acceptInvitationAndCreateAccount(params: {
  invitationId: number;
  tenantId: number;
  email: string;
  passwordHash: string;
  name: string;
  role: AccountRole;
}): Promise<Account | null> {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const claimed = await client.query(
      'UPDATE invitations SET accepted_at = NOW() WHERE id = $1 AND accepted_at IS NULL RETURNING id',
      [params.invitationId]
    );

    if (claimed.rowCount === 0) {
      await client.query('ROLLBACK');
      return null;
    }

    const accountResult = await client.query(
      `INSERT INTO accounts (tenant_id, email, password_hash, name, role)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING ${ACCOUNT_COLUMNS}`,
      [params.tenantId, params.email, params.passwordHash, params.name, params.role]
    );

    await client.query('COMMIT');
    return mapAccount(accountResult.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function listPendingInvitations(tenantId: number): Promise<InvitationRecord[]> {
  const result = await pool.query(
    `SELECT id, tenant_id, email, role, expires_at, accepted_at FROM invitations
     WHERE tenant_id = $1 AND accepted_at IS NULL AND expires_at > NOW()
     ORDER BY created_at DESC`,
    [tenantId]
  );

  return result.rows.map((row) => ({
    id: row.id as number,
    tenant_id: row.tenant_id as number,
    email: row.email as string,
    role: row.role as AccountRole,
    expires_at: row.expires_at as Date,
    accepted_at: (row.accepted_at as Date | null) ?? null,
  }));
}

export async function deleteInvitation(id: number, tenantId: number): Promise<boolean> {
  const result = await pool.query(
    'DELETE FROM invitations WHERE id = $1 AND tenant_id = $2 AND accepted_at IS NULL',
    [id, tenantId]
  );
  return (result.rowCount ?? 0) > 0;
}
