-- Cuentas del panel: login con email + password, alcance de un tenant.
--
-- El email se normaliza a minusculas en la aplicacion (auth.service) en vez de
-- depender de la extension citext, que requiere privilegios que no siempre
-- estan disponibles en un Postgres gestionado.

CREATE TABLE IF NOT EXISTS accounts (
  id             SERIAL PRIMARY KEY,
  tenant_id      INTEGER NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  email          TEXT NOT NULL UNIQUE,
  password_hash  TEXT NOT NULL,
  name           TEXT NOT NULL,
  role           TEXT NOT NULL CHECK (role IN ('owner', 'staff')),
  status         TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  last_login_at  TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_accounts_tenant ON accounts (tenant_id);

-- Refresh tokens opacos y rotativos. Se guarda solo el SHA-256: una filtracion
-- de la tabla no permite reutilizarlos. replaced_by_id conserva la cadena de
-- rotacion para poder detectar reuso de un token ya rotado.
CREATE TABLE IF NOT EXISTS refresh_tokens (
  id              BIGSERIAL PRIMARY KEY,
  account_id      INTEGER NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  token_hash      TEXT NOT NULL UNIQUE,
  expires_at      TIMESTAMPTZ NOT NULL,
  revoked_at      TIMESTAMPTZ,
  replaced_by_id  BIGINT REFERENCES refresh_tokens (id) ON DELETE SET NULL,
  user_agent      TEXT,
  ip              TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_refresh_tokens_account ON refresh_tokens (account_id);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_expires ON refresh_tokens (expires_at);

CREATE TABLE IF NOT EXISTS invitations (
  id                     SERIAL PRIMARY KEY,
  tenant_id              INTEGER NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  email                  TEXT NOT NULL,
  role                   TEXT NOT NULL CHECK (role IN ('owner', 'staff')),
  token_hash             TEXT NOT NULL UNIQUE,
  invited_by_account_id  INTEGER REFERENCES accounts (id) ON DELETE SET NULL,
  expires_at             TIMESTAMPTZ NOT NULL,
  accepted_at            TIMESTAMPTZ,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Una sola invitacion viva por email y tenant; las ya aceptadas no estorban.
CREATE UNIQUE INDEX IF NOT EXISTS idx_invitations_pending_email
  ON invitations (tenant_id, email) WHERE accepted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_invitations_tenant ON invitations (tenant_id);
