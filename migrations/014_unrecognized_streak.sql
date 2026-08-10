-- Cuenta turnos seguidos donde el bot NO entendio al cliente (producto no
-- reconocido, fecha de reserva invalida, cantidad de personas fuera de
-- rango, etc.). Sin esto, un mensaje que no matchea nada repite siempre el
-- mismo texto fijo sin escalar nunca a una persona del equipo. Se resetea a
-- 0 en cuanto un turno se entiende (agrega items, avanza un campo, confirma,
-- responde un FAQ/menu/saludo).
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS unrecognized_streak INTEGER NOT NULL DEFAULT 0;
