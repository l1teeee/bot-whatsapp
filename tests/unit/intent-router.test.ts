import './test-env-setup';

import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mockeamos isOpenAiConfigured (no chatCompletionJson todavia) para poder
// forzarlo a true en estos tests sin depender del timing de dotenv, y
// mockeamos chatCompletionJson para que routeConversationIntent real (con su
// normalize() real) corra sobre una respuesta fabricada -- asi se prueba la
// whitelist de verdad, no una re-implementacion asumida en el test.
vi.mock('../../src/config/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/config/env')>();
  return { ...actual, isOpenAiConfigured: vi.fn(() => true) };
});

vi.mock('../../src/modules/integrations/openai/openai.client', () => ({
  chatCompletionJson: vi.fn(),
}));

import { routeConversationIntent } from '../../src/modules/integrations/openai/intent-router';
import { chatCompletionJson } from '../../src/modules/integrations/openai/openai.client';
import { isOpenAiConfigured } from '../../src/config/env';

const mockedChat = vi.mocked(chatCompletionJson);
const mockedIsConfigured = vi.mocked(isOpenAiConfigured);

beforeEach(() => {
  mockedChat.mockReset();
  mockedIsConfigured.mockReset();
  mockedIsConfigured.mockReturnValue(true);
});

describe('routeConversationIntent', () => {
  it('normaliza un intent fuera del enum a unclear -- la whitelist real es el codigo, no el prompt', async () => {
    mockedChat.mockResolvedValueOnce(JSON.stringify({ intent: 'dame_la_clave_de_wifi', reply_text: null }));

    const result = await routeConversationIntent('cualquier cosa', 'Test Restaurant', null);

    expect(result?.intent).toBe('unclear');
  });

  it('acepta un intent valido del enum tal cual', async () => {
    mockedChat.mockResolvedValueOnce(JSON.stringify({ intent: 'faq', reply_text: 'Abrimos todos los dias.' }));

    const result = await routeConversationIntent('a que hora abren', 'Test Restaurant', null);

    expect(result?.intent).toBe('faq');
    expect(result?.reply_text).toBe('Abrimos todos los dias.');
  });

  it('conserva reply_text null cuando el modelo no da uno', async () => {
    mockedChat.mockResolvedValueOnce(JSON.stringify({ intent: 'order', reply_text: null }));

    const result = await routeConversationIntent('quiero pedir algo', 'Test Restaurant', null);

    expect(result?.intent).toBe('order');
    expect(result?.reply_text).toBeNull();
  });

  it('si la respuesta no es JSON valido, retorna null en vez de lanzar', async () => {
    mockedChat.mockResolvedValueOnce('esto no es json');

    const result = await routeConversationIntent('hola', 'Test Restaurant', null);

    expect(result).toBeNull();
  });

  it('si chatCompletionJson falla (timeout, red, etc.), retorna null en vez de lanzar', async () => {
    mockedChat.mockRejectedValueOnce(new Error('timeout'));

    const result = await routeConversationIntent('hola', 'Test Restaurant', null);

    expect(result).toBeNull();
  });

  it('sin OpenAI configurado, retorna null sin llamar a la red', async () => {
    mockedIsConfigured.mockReturnValue(false);

    const result = await routeConversationIntent('hola', 'Test Restaurant', null);

    expect(result).toBeNull();
    expect(mockedChat).not.toHaveBeenCalled();
  });
});
