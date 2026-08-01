import { z } from 'zod';
import dotenv from 'dotenv';

dotenv.config();

const envSchema = z.object({
  PORT: z.coerce.number().default(3000),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  META_ACCESS_TOKEN: z.string().min(1, 'META_ACCESS_TOKEN is required'),
  META_APP_SECRET: z.string().min(1, 'META_APP_SECRET is required'),
  PHONE_NUMBER_ID: z.string().min(1, 'PHONE_NUMBER_ID is required'),
  VERIFY_TOKEN: z.string().min(1, 'VERIFY_TOKEN is required'),
  RESTAURANT_NAME: z.string().min(1, 'RESTAURANT_NAME is required'),
  MENU_LINK: z.string().url('MENU_LINK must be a valid URL'),
  CORS_ORIGINS: z.string().default('http://localhost:3000'),
  ADMIN_API_KEY: z.string().min(32, 'ADMIN_API_KEY must be at least 32 characters'),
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

export type Env = typeof env;
