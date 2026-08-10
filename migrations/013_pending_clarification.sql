-- Una alternativa o pregunta de contexto debe sobrevivir entre mensajes: de
-- otro modo un "si" llega sin referente y se procesa como una conversacion
-- nueva. Solo se guardan opciones seguras ya obtenidas del menu real; nunca
-- texto libre o una instruccion generada por IA.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS pending_clarification JSONB;
