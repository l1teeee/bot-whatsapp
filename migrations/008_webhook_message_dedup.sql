-- Idempotencia de entrega de Meta + limite de mensajes por telefono. Un
-- reintento de Meta (o un doble envio del cliente) no debe disparar el
-- pipeline de IA ni crear un pedido/reserva duplicado. message_id de Meta
-- es unico globalmente segun su documentacion.
CREATE TABLE IF NOT EXISTS processed_webhook_messages (
  message_id   TEXT PRIMARY KEY,
  tenant_id    INTEGER NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  phone_number TEXT NOT NULL,
  received_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_processed_webhook_messages_phone_received
  ON processed_webhook_messages (tenant_id, phone_number, received_at);
