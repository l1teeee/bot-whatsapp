process.env.PORT = '3000';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/test';
process.env.META_ACCESS_TOKEN = 'test_token';
process.env.META_APP_SECRET = 'test_secret';
process.env.PHONE_NUMBER_ID = 'test_phone_id';
process.env.VERIFY_TOKEN = 'test_verify_token';
process.env.RESTAURANT_NAME = 'Test Restaurant';
process.env.MENU_LINK = 'https://example.com/menu';
process.env.CORS_ORIGINS = 'http://localhost:3000';
process.env.APP_URL = 'http://localhost:3000';
process.env.JWT_SECRET = 'test_jwt_secret_with_at_least_32_characters_long';
process.env.ENCRYPTION_KEY = '0'.repeat(64);

// String vacio, NO delete: dotenv.config() (perezoso, corre recien cuando
// env.ts se importa por primera vez, despues de este archivo) solo rellena
// claves ausentes via hasOwnProperty, no claves presentes-pero-vacias. Con
// delete, el .env real del desarrollador repuebla la key un instante despues
// y los tests del flujo de reservas terminan llamando a la API de verdad.
process.env.OPENAI_API_KEY = '';
