-- Borrador de pedido en curso, mismo patron que reservation_draft (005): el
-- flujo acumula items en mensajes distintos y la maquina de estados es pura,
-- sin esto no hay donde acumularlos entre turnos. Reemplaza el re-parseo de
-- conversations.last_message al confirmar, que podia divergir en silencio
-- del resumen mostrado si el menu cambiaba entre medio.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS order_draft JSONB;
