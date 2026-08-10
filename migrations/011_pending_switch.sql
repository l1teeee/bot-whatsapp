-- Cuando el cliente escribe algo que no encaja con el campo que se le esta
-- preguntando (reserva o pedido en curso) y parece otra intencion, el bot
-- pausa en SWITCH_CONFIRM en vez de descartar el draft directo. Aca se guarda
-- a que estado volver y que mensaje reprocesar si el cliente confirma el cambio.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS pending_switch JSONB;

ALTER TABLE conversations DROP CONSTRAINT IF EXISTS valid_state;
ALTER TABLE conversations ADD CONSTRAINT valid_state CHECK (state BETWEEN 0 AND 10);
