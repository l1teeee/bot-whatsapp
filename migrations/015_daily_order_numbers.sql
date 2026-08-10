-- Cierre de dia: los numeros de pedido visibles para el staff se reinician en
-- 1 cada jornada en vez de crecer para siempre con el SERIAL global de
-- orders.id. business_day/daily_number son el numero "humano"; id sigue
-- existiendo como PK tecnica y no se toca.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS business_day DATE;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS daily_number INTEGER;

-- Parcial porque las ordenes borradas (soft delete) no deben competir por
-- numero, y las filas viejas sin business_day todavia no aplican.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE indexname = 'orders_tenant_business_day_daily_number_idx'
  ) THEN
    CREATE UNIQUE INDEX orders_tenant_business_day_daily_number_idx
      ON orders (tenant_id, business_day, daily_number)
      WHERE deleted_at IS NULL AND business_day IS NOT NULL;
  END IF;
END $$;

-- Registro de cierres manuales de jornada. Una fila con closed_at NO NULL es
-- la que hace que las ordenes nuevas se corran al dia siguiente.
CREATE TABLE IF NOT EXISTS business_days (
  id SERIAL PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  business_day DATE NOT NULL,
  closed_at TIMESTAMPTZ,
  closed_by INTEGER,
  order_count INTEGER NOT NULL DEFAULT 0,
  total_revenue NUMERIC(10,2) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, business_day)
);

-- Backfill idempotente (WHERE business_day IS NULL) para las ordenes que ya
-- existian antes de esta migracion: la jornada sale de created_at convertido
-- a la hora local del tenant, y el numero diario sigue el orden de creacion
-- dentro de cada (tenant_id, business_day).
WITH numbered AS (
  SELECT
    o.id,
    (o.created_at AT TIME ZONE COALESCE(t.timezone, 'UTC'))::date AS computed_day,
    ROW_NUMBER() OVER (
      PARTITION BY o.tenant_id, (o.created_at AT TIME ZONE COALESCE(t.timezone, 'UTC'))::date
      ORDER BY o.created_at, o.id
    ) AS rn
  FROM orders o
  JOIN tenants t ON t.id = o.tenant_id
  WHERE o.business_day IS NULL
)
UPDATE orders o
SET business_day = numbered.computed_day,
    daily_number = numbered.rn
FROM numbered
WHERE o.id = numbered.id;
