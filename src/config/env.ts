import { z } from 'zod';
import dotenv from 'dotenv';

dotenv.config();

const envSchema = z.object({
  PORT: z.coerce.number().default(3000),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),

  // Credenciales a nivel de App de Meta: son las mismas para todos los tenants.
  // Lo que varia por tenant es el numero (PHONE_NUMBER_ID) y su access token,
  // que viven en la tabla tenants.
  META_APP_SECRET: z.string().min(1, 'META_APP_SECRET is required'),
  VERIFY_TOKEN: z.string().min(1, 'VERIFY_TOKEN is required'),

  // Valores de arranque del tenant por defecto (el que adopta los datos que ya
  // existian antes de la migracion multi-tenant). Solo se leen la primera vez.
  META_ACCESS_TOKEN: z.string().min(1, 'META_ACCESS_TOKEN is required'),
  PHONE_NUMBER_ID: z.string().min(1, 'PHONE_NUMBER_ID is required'),
  RESTAURANT_NAME: z.string().min(1, 'RESTAURANT_NAME is required'),
  MENU_LINK: z.string().url('MENU_LINK must be a valid URL'),

  CORS_ORIGINS: z.string().default('http://localhost:3000'),
  APP_URL: z.string().url('APP_URL must be a valid URL').default('http://localhost:3000'),

  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  ACCESS_TOKEN_TTL_MINUTES: z.coerce.number().int().positive().default(15),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(30),

  // 32 bytes en hex. Cifra los access tokens de WhatsApp por tenant en reposo.
  ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'ENCRYPTION_KEY must be 64 hex characters (32 bytes)'),

  // Sin definir, solo se permite el registro de la primera cuenta. Definida,
  // habilita el alta de restaurantes nuevos a quien conozca el codigo.
  TENANT_SIGNUP_CODE: z.string().min(8, 'TENANT_SIGNUP_CODE must be at least 8 characters').optional(),

  // Google Calendar: opcionales. Sin ellas, la integracion esta deshabilitada
  // pero el backend funciona igual.
  GOOGLE_CLIENT_ID: z.string().min(1).optional(),
  GOOGLE_CLIENT_SECRET: z.string().min(1).optional(),
  GOOGLE_REDIRECT_URI: z
    .string()
    .url()
    .default('https://backend-production-ed49.up.railway.app/api/integrations/google/callback'),

  // OpenAI: opcional. Sin ella, el flujo de reservas cae al parser por regex
  // (fecha/personas/nombre uno a la vez) pero el backend funciona igual.
  // Sin min(1) a proposito: isOpenAiConfigured() ya hace el chequeo real con
  // !!, y test-env-setup.ts necesita poder setearla a '' (no undefined) para
  // que dotenv.config() no la repueble desde un .env real del desarrollador.
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_MODEL: z.string().min(1).default('gpt-4o-mini'),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('Invalid environment variables:');
  console.error(parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = {
  ...parsed.data,
  CORS_ORIGINS_LIST: parsed.data.CORS_ORIGINS.split(',').map((origin) => origin.trim()),
};

export function isGoogleConfigured(): boolean {
  return !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
}

export function isOpenAiConfigured(): boolean {
  return !!env.OPENAI_API_KEY;
}

export type Env = typeof env;
