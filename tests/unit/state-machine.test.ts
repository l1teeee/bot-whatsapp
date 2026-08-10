import './test-env-setup';

import { describe, it, expect } from 'vitest';
import { processMessage, ORDER_ID_PLACEHOLDER } from '../../src/modules/conversations/state-machine';
import { ConversationState, type ConversationContext, type Conversation } from '../../src/modules/conversations/conversations.types';
import type { MenuItem } from '../../src/modules/menu/menu.types';

const testDate = new Date();

const menuItems: MenuItem[] = [
  {
    id: 1,
    tenant_id: 1,
    name: 'Hamburguesa Clasica',
    description: null,
    price: 8.5,
    category: 'comida',
    available: true,
    created_at: testDate,
  },
  {
    id: 2,
    tenant_id: 1,
    name: 'Coca Cola',
    description: null,
    price: 2,
    category: 'bebida',
    available: true,
    created_at: testDate,
  },
  {
    id: 3,
    tenant_id: 1,
    name: 'Papas Fritas',
    description: null,
    price: 3.5,
    category: 'comida',
    available: true,
    created_at: testDate,
  },
];

const baseConversation: Conversation = {
  id: 1,
  tenant_id: 1,
  phone_number: '+5215555555555',
  state: ConversationState.INITIAL,
  last_message: null,
  created_at: testDate,
  updated_at: testDate,
};

describe('processMessage', () => {
  describe('INITIAL state', () => {
    it('transitions to MENU_SENT', async () => {
      const context: ConversationContext = {
        conversation: baseConversation,
        menuItems,
        pendingOrder: null,
        restaurantName: 'Test Restaurant',
        menuLink: 'https://example.com/menu',
      };

      const result = await processMessage(ConversationState.INITIAL, 'Hola', context);

      expect(result.newState).toBe(ConversationState.MENU_SENT);
      expect(result.sideEffects).toHaveLength(1);
      expect(result.sideEffects[0]!.type).toBe('UPSERT_USER');
    });

    it('includes restaurant name in response', async () => {
      const context: ConversationContext = {
        conversation: baseConversation,
        menuItems,
        pendingOrder: null,
        restaurantName: 'Test Restaurant',
        menuLink: 'https://example.com/menu',
      };

      const result = await processMessage(ConversationState.INITIAL, 'Hola', context);

      expect(result.responseMessage).toContain('Test Restaurant');
    });
  });

  describe('MENU_SENT state', () => {
    it('transitions to TAKING_ORDER', async () => {
      const context: ConversationContext = {
        conversation: { ...baseConversation, state: ConversationState.MENU_SENT },
        menuItems,
        pendingOrder: null,
      };

      const result = await processMessage(ConversationState.MENU_SENT, 'Ok', context);

      expect(result.newState).toBe(ConversationState.TAKING_ORDER);
    });

    it('sends menu in side effects', async () => {
      const context: ConversationContext = {
        conversation: { ...baseConversation, state: ConversationState.MENU_SENT },
        menuItems,
        pendingOrder: null,
      };

      const result = await processMessage(ConversationState.MENU_SENT, 'Ok', context);

      expect(result.sideEffects).toHaveLength(1);
      expect(result.sideEffects[0]!.type).toBe('SEND_MENU');
    });
  });

  describe('TAKING_ORDER state', () => {
    it('stays in TAKING_ORDER when text does not match any menu items', async () => {
      const context: ConversationContext = {
        conversation: { ...baseConversation, state: ConversationState.TAKING_ORDER },
        menuItems,
        pendingOrder: null,
      };

      const result = await processMessage(ConversationState.TAKING_ORDER, 'asdfasdf qwerty', context);

      expect(result.newState).toBe(ConversationState.TAKING_ORDER);
      expect(result.pendingOrder).toBeNull();
    });

    it('transitions to CONFIRMING when text matches menu items', async () => {
      const context: ConversationContext = {
        conversation: { ...baseConversation, state: ConversationState.TAKING_ORDER },
        menuItems,
        pendingOrder: null,
      };

      const result = await processMessage(ConversationState.TAKING_ORDER, '2 hamburguesas', context);

      expect(result.newState).toBe(ConversationState.CONFIRMING);
      expect(result.pendingOrder).not.toBeNull();
      expect(result.pendingOrder).toHaveLength(1);
    });

    it('includes order summary in response when transitioning to CONFIRMING', async () => {
      const context: ConversationContext = {
        conversation: { ...baseConversation, state: ConversationState.TAKING_ORDER },
        menuItems,
        pendingOrder: null,
      };

      const result = await processMessage(ConversationState.TAKING_ORDER, '2 hamburguesas', context);

      expect(result.responseMessage).toContain('2x');
      expect(result.responseMessage).toContain('Hamburguesa Clasica');
    });
  });

  describe('CONFIRMING state', () => {
    it('transitions to ORDER_PLACED on "si" confirmation', async () => {
      const context: ConversationContext = {
        conversation: { ...baseConversation, state: ConversationState.CONFIRMING },
        menuItems,
        pendingOrder: [{ menuItem: menuItems[0]!, quantity: 2 }],
      };

      const result = await processMessage(ConversationState.CONFIRMING, 'si', context);

      expect(result.newState).toBe(ConversationState.ORDER_PLACED);
    });

    it('creates order in side effects on confirmation', async () => {
      const context: ConversationContext = {
        conversation: { ...baseConversation, state: ConversationState.CONFIRMING },
        menuItems,
        pendingOrder: [{ menuItem: menuItems[0]!, quantity: 2 }],
      };

      const result = await processMessage(ConversationState.CONFIRMING, 'si', context);

      expect(result.sideEffects).toHaveLength(1);
      expect(result.sideEffects[0]!.type).toBe('CREATE_ORDER');
    });

    it('includes ORDER_ID_PLACEHOLDER in response on confirmation', async () => {
      const context: ConversationContext = {
        conversation: { ...baseConversation, state: ConversationState.CONFIRMING },
        menuItems,
        pendingOrder: [{ menuItem: menuItems[0]!, quantity: 2 }],
      };

      const result = await processMessage(ConversationState.CONFIRMING, 'si', context);

      expect(result.responseMessage).toContain(ORDER_ID_PLACEHOLDER);
    });

    it('accepts "sí" with accent on confirmation', async () => {
      const context: ConversationContext = {
        conversation: { ...baseConversation, state: ConversationState.CONFIRMING },
        menuItems,
        pendingOrder: [{ menuItem: menuItems[0]!, quantity: 2 }],
      };

      const result = await processMessage(ConversationState.CONFIRMING, 'sí', context);

      expect(result.newState).toBe(ConversationState.ORDER_PLACED);
    });

    it('accepts "ok" as confirmation', async () => {
      const context: ConversationContext = {
        conversation: { ...baseConversation, state: ConversationState.CONFIRMING },
        menuItems,
        pendingOrder: [{ menuItem: menuItems[0]!, quantity: 2 }],
      };

      const result = await processMessage(ConversationState.CONFIRMING, 'ok', context);

      expect(result.newState).toBe(ConversationState.ORDER_PLACED);
    });

    it('transitions to TAKING_ORDER on "no" rejection', async () => {
      const context: ConversationContext = {
        conversation: { ...baseConversation, state: ConversationState.CONFIRMING },
        menuItems,
        pendingOrder: [{ menuItem: menuItems[0]!, quantity: 2 }],
      };

      const result = await processMessage(ConversationState.CONFIRMING, 'no', context);

      expect(result.newState).toBe(ConversationState.TAKING_ORDER);
    });

    it('accepts "cancelar" as rejection', async () => {
      const context: ConversationContext = {
        conversation: { ...baseConversation, state: ConversationState.CONFIRMING },
        menuItems,
        pendingOrder: [{ menuItem: menuItems[0]!, quantity: 2 }],
      };

      const result = await processMessage(ConversationState.CONFIRMING, 'cancelar', context);

      expect(result.newState).toBe(ConversationState.TAKING_ORDER);
    });

    it('stays in CONFIRMING on unrecognized response', async () => {
      const context: ConversationContext = {
        conversation: { ...baseConversation, state: ConversationState.CONFIRMING },
        menuItems,
        pendingOrder: [{ menuItem: menuItems[0]!, quantity: 2 }],
      };

      const result = await processMessage(ConversationState.CONFIRMING, 'maybe later', context);

      expect(result.newState).toBe(ConversationState.CONFIRMING);
      expect(result.pendingOrder).toEqual(context.pendingOrder);
    });

    it('does not transition on confirmation if pendingOrder is null', async () => {
      const context: ConversationContext = {
        conversation: { ...baseConversation, state: ConversationState.CONFIRMING },
        menuItems,
        pendingOrder: null,
      };

      const result = await processMessage(ConversationState.CONFIRMING, 'si', context);

      expect(result.newState).toBe(ConversationState.CONFIRMING);
    });

    it('does not transition on confirmation if pendingOrder is empty', async () => {
      const context: ConversationContext = {
        conversation: { ...baseConversation, state: ConversationState.CONFIRMING },
        menuItems,
        pendingOrder: [],
      };

      const result = await processMessage(ConversationState.CONFIRMING, 'si', context);

      expect(result.newState).toBe(ConversationState.CONFIRMING);
    });
  });

  describe('ORDER_PLACED state', () => {
    it('transitions to INITIAL on any message', async () => {
      const context: ConversationContext = {
        conversation: { ...baseConversation, state: ConversationState.ORDER_PLACED },
        menuItems,
        pendingOrder: null,
      };

      const result = await processMessage(ConversationState.ORDER_PLACED, 'Gracias', context);

      expect(result.newState).toBe(ConversationState.INITIAL);
    });

    it('clears pendingOrder', async () => {
      const context: ConversationContext = {
        conversation: { ...baseConversation, state: ConversationState.ORDER_PLACED },
        menuItems,
        pendingOrder: [{ menuItem: menuItems[0]!, quantity: 2 }],
      };

      const result = await processMessage(ConversationState.ORDER_PLACED, 'Gracias', context);

      expect(result.pendingOrder).toBeNull();
    });
  });
});
