import './test-env-setup';

import { describe, it, expect } from 'vitest';
import {
  shouldCreateEvent,
  shouldUpdateEvent,
  shouldDeleteEvent,
} from '../../src/modules/integrations/google/google.service';

describe('Google Sync Decision Logic', () => {
  describe('shouldCreateEvent', () => {
    it('crea evento cuando transiciona a confirmed desde pending', () => {
      expect(shouldCreateEvent('pending', 'confirmed')).toBe(true);
    });

    it('crea evento cuando transiciona a confirmed desde null (nueva)', () => {
      expect(shouldCreateEvent(null, 'confirmed')).toBe(true);
    });

    it('no crea si ya estaba en confirmed', () => {
      expect(shouldCreateEvent('confirmed', 'confirmed')).toBe(false);
    });

    it('no crea si la nueva es pending', () => {
      expect(shouldCreateEvent(null, 'pending')).toBe(false);
    });

    it('no crea si la nueva es seated', () => {
      expect(shouldCreateEvent('pending', 'seated')).toBe(false);
    });

    it('no crea si la nueva es completed', () => {
      expect(shouldCreateEvent('pending', 'completed')).toBe(false);
    });

    it('no crea si la nueva es cancelled', () => {
      expect(shouldCreateEvent('pending', 'cancelled')).toBe(false);
    });

    it('no crea si la nueva es no_show', () => {
      expect(shouldCreateEvent('pending', 'no_show')).toBe(false);
    });
  });

  describe('shouldDeleteEvent', () => {
    it('borra evento cuando transiciona a cancelled desde confirmed', () => {
      expect(shouldDeleteEvent('confirmed', 'cancelled')).toBe(true);
    });

    it('borra evento cuando transiciona a no_show desde confirmed', () => {
      expect(shouldDeleteEvent('confirmed', 'no_show')).toBe(true);
    });

    it('no borra si no estaba en confirmed', () => {
      expect(shouldDeleteEvent('pending', 'cancelled')).toBe(false);
    });

    it('no borra si oldStatus es null', () => {
      expect(shouldDeleteEvent(null, 'cancelled')).toBe(false);
    });

    it('no borra si transiciona a seated', () => {
      expect(shouldDeleteEvent('confirmed', 'seated')).toBe(false);
    });

    it('no borra si transiciona a completed', () => {
      expect(shouldDeleteEvent('confirmed', 'completed')).toBe(false);
    });

    it('no borra si se mantiene en confirmed', () => {
      expect(shouldDeleteEvent('confirmed', 'confirmed')).toBe(false);
    });

    it('no borra si transiciona a pending (imposible pero cubierto)', () => {
      expect(shouldDeleteEvent('confirmed', 'pending')).toBe(false);
    });
  });

  describe('shouldUpdateEvent', () => {
    it('actualiza evento si cambio campos y sigue en confirmed', () => {
      expect(shouldUpdateEvent('confirmed', 'confirmed', true)).toBe(true);
    });

    it('no actualiza si no cambio ningun campo relevante', () => {
      expect(shouldUpdateEvent('confirmed', 'confirmed', false)).toBe(false);
    });

    it('no actualiza si el oldStatus no es confirmed', () => {
      expect(shouldUpdateEvent('pending', 'confirmed', true)).toBe(false);
    });

    it('no actualiza si la nueva no es confirmed', () => {
      expect(shouldUpdateEvent('confirmed', 'cancelled', true)).toBe(false);
    });

    it('no actualiza si oldStatus es null', () => {
      expect(shouldUpdateEvent(null, 'confirmed', true)).toBe(false);
    });

    it('no actualiza si transiciona a seated', () => {
      expect(shouldUpdateEvent('confirmed', 'seated', true)).toBe(false);
    });

    it('no actualiza si transiciona a completed', () => {
      expect(shouldUpdateEvent('confirmed', 'completed', true)).toBe(false);
    });
  });

  describe('Decision table: reserva en confirmed', () => {
    it('crea evento cuando pasa de pending a confirmed', () => {
      const shouldCreate = shouldCreateEvent('pending', 'confirmed');
      const shouldUpdate = shouldUpdateEvent('pending', 'confirmed', true);
      const shouldDelete = shouldDeleteEvent('pending', 'confirmed');

      expect(shouldCreate).toBe(true);
      expect(shouldUpdate).toBe(false);
      expect(shouldDelete).toBe(false);
    });

    it('actualiza evento cuando cambia reserved_at y sigue confirmed', () => {
      const shouldCreate = shouldCreateEvent('confirmed', 'confirmed');
      const shouldUpdate = shouldUpdateEvent('confirmed', 'confirmed', true);
      const shouldDelete = shouldDeleteEvent('confirmed', 'confirmed');

      expect(shouldCreate).toBe(false);
      expect(shouldUpdate).toBe(true);
      expect(shouldDelete).toBe(false);
    });

    it('borra evento cuando pasa de confirmed a cancelled', () => {
      const shouldCreate = shouldCreateEvent('confirmed', 'cancelled');
      const shouldUpdate = shouldUpdateEvent('confirmed', 'cancelled', true);
      const shouldDelete = shouldDeleteEvent('confirmed', 'cancelled');

      expect(shouldCreate).toBe(false);
      expect(shouldUpdate).toBe(false);
      expect(shouldDelete).toBe(true);
    });

    it('borra evento cuando pasa de confirmed a no_show', () => {
      const shouldCreate = shouldCreateEvent('confirmed', 'no_show');
      const shouldUpdate = shouldUpdateEvent('confirmed', 'no_show', true);
      const shouldDelete = shouldDeleteEvent('confirmed', 'no_show');

      expect(shouldCreate).toBe(false);
      expect(shouldUpdate).toBe(false);
      expect(shouldDelete).toBe(true);
    });

    it('no toca el evento cuando transiciona de confirmed a seated', () => {
      const shouldCreate = shouldCreateEvent('confirmed', 'seated');
      const shouldUpdate = shouldUpdateEvent('confirmed', 'seated', true);
      const shouldDelete = shouldDeleteEvent('confirmed', 'seated');

      expect(shouldCreate).toBe(false);
      expect(shouldUpdate).toBe(false);
      expect(shouldDelete).toBe(false);
    });

    it('no toca el evento cuando transiciona de confirmed a completed', () => {
      const shouldCreate = shouldCreateEvent('confirmed', 'completed');
      const shouldUpdate = shouldUpdateEvent('confirmed', 'completed', true);
      const shouldDelete = shouldDeleteEvent('confirmed', 'completed');

      expect(shouldCreate).toBe(false);
      expect(shouldUpdate).toBe(false);
      expect(shouldDelete).toBe(false);
    });
  });
});
