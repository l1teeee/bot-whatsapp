import './test-env-setup';

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/config/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/config/env')>();
  return { ...actual, isOpenAiConfigured: vi.fn(() => true) };
});

vi.mock('../../src/modules/integrations/openai/openai.client', () => ({
  chatCompletionJson: vi.fn(),
}));

import { isOpenAiConfigured } from '../../src/config/env';
import { resolveClarificationChoice } from '../../src/modules/integrations/openai/clarification-resolver';
import { chatCompletionJson } from '../../src/modules/integrations/openai/openai.client';

const mockedChat = vi.mocked(chatCompletionJson);
const mockedIsConfigured = vi.mocked(isOpenAiConfigured);

const alternatives = [
  { id: 'menu:5', label: 'Pupusa de Queso' },
  { id: 'menu:6', label: 'Pupusa de Frijol' },
];

beforeEach(() => {
  mockedChat.mockReset();
  mockedIsConfigured.mockReset();
  mockedIsConfigured.mockReturnValue(true);
});

describe('resolveClarificationChoice', () => {
  it('acepta solo una opción que el backend entregó en la lista cerrada', async () => {
    mockedChat.mockResolvedValueOnce(JSON.stringify({ action: 'choose_option', option_id: 'menu:6' }));

    const result = await resolveClarificationChoice(
      'la de frijol',
      { kind: 'product_alternative', options: alternatives },
      'Restaurante Prueba',
    );

    expect(result).toEqual({ action: 'choose_option', option_id: 'menu:6' });
  });

  it('convierte un id inventado por la IA en unclear', async () => {
    mockedChat.mockResolvedValueOnce(JSON.stringify({ action: 'choose_option', option_id: 'menu:999999' }));

    const result = await resolveClarificationChoice(
      'la que sea',
      { kind: 'product_alternative', options: alternatives },
      'Restaurante Prueba',
    );

    expect(result).toEqual({ action: 'unclear', option_id: null });
  });

  it('no llama a la red cuando OpenAI no está configurado', async () => {
    mockedIsConfigured.mockReturnValue(false);

    const result = await resolveClarificationChoice(
      'pupsa de qeso',
      { kind: 'product_alternative', options: alternatives },
      'Restaurante Prueba',
    );

    expect(result).toBeNull();
    expect(mockedChat).not.toHaveBeenCalled();
  });
});
