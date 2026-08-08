CREATE TABLE IF NOT EXISTS reservations (
  id             SERIAL PRIMARY KEY,
  tenant_id      INTEGER NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  phone_number   TEXT,
  customer_name  TEXT NOT NULL,
  party_size     INTEGER NOT NULL CHECK (party_size >= 1 AND party_size <= 50),
  reserved_at    TIMESTAMPTZ NOT NULL,
  status         TEXT NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending','confirmed','seated','completed','cancelled','no_show')),
  notes          TEXT,
  source         TEXT NOT NULL DEFAULT 'whatsapp' CHECK (source IN ('whatsapp','dashboard')),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at     TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS reservation_logs (
  id              SERIAL PRIMARY KEY,
  tenant_id       INTEGER NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  reservation_id  INTEGER NOT NULL REFERENCES reservations (id) ON DELETE CASCADE,
  status_change   TEXT NOT NULL,
  notes           TEXT,
  changed_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Borrador de reserva en curso. El flujo recoge fecha, personas y nombre en mensajes
-- distintos y la maquina de estados es pura: sin esto no hay donde acumularlos.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS reservation_draft JSONB;

-- Railway corre en UTC. Sin zona por tenant, "manana a las 8" se guardaria como 08:00 UTC.
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS timezone TEXT NOT NULL DEFAULT 'America/Mexico_City';

CREATE INDEX IF NOT EXISTS idx_reservations_tenant_reserved
  ON reservations (tenant_id, reserved_at) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_reservations_tenant_status_reserved
  ON reservations (tenant_id, status, reserved_at) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_reservations_tenant_phone
  ON reservations (tenant_id, phone_number) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_reservation_logs_tenant_reservation
  ON reservation_logs (tenant_id, reservation_id);
