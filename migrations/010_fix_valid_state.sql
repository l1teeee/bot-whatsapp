-- 005_reservations agrego los estados 5-9 (RESERVATION_*) al enum de
-- ConversationState pero nunca actualizo el check constraint valid_state,
-- que seguia limitado a 0-4. Cualquier mensaje que avanzara a un estado de
-- reserva rompia el INSERT/UPDATE y el bot se quedaba sin responder.
ALTER TABLE conversations DROP CONSTRAINT IF EXISTS valid_state;
ALTER TABLE conversations ADD CONSTRAINT valid_state CHECK (state BETWEEN 0 AND 9);
