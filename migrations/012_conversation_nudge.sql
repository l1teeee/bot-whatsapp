-- Marca de cuando se le mando al cliente el aviso de inactividad ("seguis
-- ahi?") a mitad de un flujo. NULL = no se le aviso todavia. Sirve tanto para
-- no repetir el aviso como para contar el segundo plazo antes de cerrar solo.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS nudge_sent_at TIMESTAMPTZ;
