-- Numero de WhatsApp del staff a avisar cuando un cliente pide hablar con una
-- persona. Nullable a proposito: sin configurar, la funcion no dispara nada
-- (mismo patron que GOOGLE_CLIENT_ID/OPENAI_API_KEY -- opcional, el backend
-- funciona igual sin ella).
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS notification_phone_number TEXT;
