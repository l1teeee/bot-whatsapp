-- Multi-tenancy: cada restaurante es un tenant aislado.
--
-- El esquema original fue creado por un script externo (servicio init-db-schema),
-- por lo que los nombres de las constraints no son conocidos de antemano. Las
-- secciones que tocan constraints existentes las descubren via information_schema
-- en vez de asumir nombres.

CREATE TABLE IF NOT EXISTS tenants (
  id                        SERIAL PRIMARY KEY,
  name                      TEXT NOT NULL,
  slug                      TEXT NOT NULL UNIQUE,
  menu_link                 TEXT,
  whatsapp_phone_number_id  TEXT UNIQUE,
  whatsapp_access_token     TEXT,
  created_at                TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at                TIMESTAMPTZ
);

-- Tenant por defecto para adoptar las filas que ya existen. Los campos de
-- WhatsApp quedan NULL: el backend los rellena desde env en el primer arranque
-- (ver src/modules/tenants/tenants.bootstrap.ts).
INSERT INTO tenants (name, slug)
SELECT 'Restaurante', 'default'
WHERE NOT EXISTS (SELECT 1 FROM tenants);

ALTER TABLE users        ADD COLUMN IF NOT EXISTS tenant_id INTEGER;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS tenant_id INTEGER;
ALTER TABLE menu_items   ADD COLUMN IF NOT EXISTS tenant_id INTEGER;
ALTER TABLE orders       ADD COLUMN IF NOT EXISTS tenant_id INTEGER;
ALTER TABLE order_logs   ADD COLUMN IF NOT EXISTS tenant_id INTEGER;

UPDATE users         SET tenant_id = (SELECT id FROM tenants ORDER BY id LIMIT 1) WHERE tenant_id IS NULL;
UPDATE conversations SET tenant_id = (SELECT id FROM tenants ORDER BY id LIMIT 1) WHERE tenant_id IS NULL;
UPDATE menu_items    SET tenant_id = (SELECT id FROM tenants ORDER BY id LIMIT 1) WHERE tenant_id IS NULL;
UPDATE orders        SET tenant_id = (SELECT id FROM tenants ORDER BY id LIMIT 1) WHERE tenant_id IS NULL;

UPDATE order_logs ol
SET tenant_id = o.tenant_id
FROM orders o
WHERE ol.order_id = o.id AND ol.tenant_id IS NULL;

-- order_logs huerfanos (si los hubiera) van al tenant por defecto.
UPDATE order_logs SET tenant_id = (SELECT id FROM tenants ORDER BY id LIMIT 1) WHERE tenant_id IS NULL;

ALTER TABLE users        ALTER COLUMN tenant_id SET NOT NULL;
ALTER TABLE conversations ALTER COLUMN tenant_id SET NOT NULL;
ALTER TABLE menu_items   ALTER COLUMN tenant_id SET NOT NULL;
ALTER TABLE orders       ALTER COLUMN tenant_id SET NOT NULL;
ALTER TABLE order_logs   ALTER COLUMN tenant_id SET NOT NULL;

-- Las FKs de conversations/orders apuntan hoy a users(phone_number). Con varios
-- tenants el mismo telefono puede escribirle a dos restaurantes, asi que la
-- referencia pasa a ser compuesta (tenant_id, phone_number).
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT DISTINCT tc.table_name, tc.constraint_name
    FROM information_schema.table_constraints tc
    JOIN information_schema.constraint_column_usage ccu
      ON tc.constraint_name = ccu.constraint_name
     AND tc.constraint_schema = ccu.constraint_schema
    WHERE tc.constraint_type = 'FOREIGN KEY'
      AND tc.table_schema = current_schema()
      AND ccu.table_name = 'users'
      AND tc.table_name IN ('conversations', 'orders')
  LOOP
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', r.table_name, r.constraint_name);
  END LOOP;
END $$;

-- Unicidad de un solo campo sobre phone_number: ya no aplica por tenant. Se
-- contempla tambien PRIMARY KEY porque no consta como fue definido el esquema
-- original; si phone_number era la clave primaria, mantenerla impediria que dos
-- restaurantes atiendan al mismo numero.
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT tc.table_name, tc.constraint_name
    FROM information_schema.table_constraints tc
    JOIN information_schema.key_column_usage kcu
      ON tc.constraint_name = kcu.constraint_name
     AND tc.constraint_schema = kcu.constraint_schema
    WHERE tc.constraint_type IN ('UNIQUE', 'PRIMARY KEY')
      AND tc.table_schema = current_schema()
      AND tc.table_name IN ('users', 'conversations')
    GROUP BY tc.table_name, tc.constraint_name
    HAVING COUNT(*) = 1 AND MIN(kcu.column_name) = 'phone_number'
  LOOP
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', r.table_name, r.constraint_name);
  END LOOP;
END $$;

-- Las FKs compuestas de abajo exigen que todo (tenant_id, phone_number) de
-- conversations y orders exista en users. Deberia cumplirse ya, pero si el
-- esquema original no tenia la FK podria haber huerfanos que harian fallar el
-- ALTER; se adoptan aqui en vez de reventar el despliegue.
INSERT INTO users (tenant_id, phone_number, restaurant_name, created_at, updated_at)
SELECT DISTINCT o.tenant_id, o.phone_number, t.name, NOW(), NOW()
FROM orders o
JOIN tenants t ON t.id = o.tenant_id
WHERE NOT EXISTS (
  SELECT 1 FROM users u WHERE u.tenant_id = o.tenant_id AND u.phone_number = o.phone_number
);

INSERT INTO users (tenant_id, phone_number, restaurant_name, created_at, updated_at)
SELECT DISTINCT c.tenant_id, c.phone_number, t.name, NOW(), NOW()
FROM conversations c
JOIN tenants t ON t.id = c.tenant_id
WHERE NOT EXISTS (
  SELECT 1 FROM users u WHERE u.tenant_id = c.tenant_id AND u.phone_number = c.phone_number
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'users_tenant_phone_key'
  ) THEN
    ALTER TABLE users ADD CONSTRAINT users_tenant_phone_key UNIQUE (tenant_id, phone_number);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'conversations_tenant_phone_key'
  ) THEN
    ALTER TABLE conversations ADD CONSTRAINT conversations_tenant_phone_key UNIQUE (tenant_id, phone_number);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'users_tenant_id_fkey'
  ) THEN
    ALTER TABLE users ADD CONSTRAINT users_tenant_id_fkey
      FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'menu_items_tenant_id_fkey'
  ) THEN
    ALTER TABLE menu_items ADD CONSTRAINT menu_items_tenant_id_fkey
      FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'conversations_tenant_phone_fkey'
  ) THEN
    ALTER TABLE conversations ADD CONSTRAINT conversations_tenant_phone_fkey
      FOREIGN KEY (tenant_id, phone_number) REFERENCES users (tenant_id, phone_number) ON DELETE CASCADE;
  END IF;

  -- Sin CASCADE: borrar un usuario nunca debe borrar su historial de pedidos.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'orders_tenant_phone_fkey'
  ) THEN
    ALTER TABLE orders ADD CONSTRAINT orders_tenant_phone_fkey
      FOREIGN KEY (tenant_id, phone_number) REFERENCES users (tenant_id, phone_number);
  END IF;
END $$;

-- Indices alineados al patron de consulta real: siempre filtrando por tenant.
CREATE INDEX IF NOT EXISTS idx_orders_tenant_status_position
  ON orders (tenant_id, status, position) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_orders_tenant_created
  ON orders (tenant_id, created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_orders_tenant_phone
  ON orders (tenant_id, phone_number) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_menu_items_tenant_available
  ON menu_items (tenant_id, available);
CREATE INDEX IF NOT EXISTS idx_order_logs_tenant_order
  ON order_logs (tenant_id, order_id);
CREATE INDEX IF NOT EXISTS idx_tenants_phone_number_id
  ON tenants (whatsapp_phone_number_id) WHERE deleted_at IS NULL;

-- Reemplazados por sus equivalentes con tenant_id al frente.
DROP INDEX IF EXISTS idx_orders_status_position;
DROP INDEX IF EXISTS idx_orders_deleted_at;
