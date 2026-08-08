import { describe, it, expect } from 'vitest';
import { RESERVATION_STATUS_TRANSITIONS } from '../../src/modules/reservations/reservations.types';

describe('Reservation Status Transitions', () => {
  describe('valid transitions', () => {
    it('allows pending -> confirmed', () => {
      const allowed = RESERVATION_STATUS_TRANSITIONS.pending;
      expect(allowed).toContain('confirmed');
    });

    it('allows pending -> cancelled', () => {
      const allowed = RESERVATION_STATUS_TRANSITIONS.pending;
      expect(allowed).toContain('cancelled');
    });

    it('allows confirmed -> seated', () => {
      const allowed = RESERVATION_STATUS_TRANSITIONS.confirmed;
      expect(allowed).toContain('seated');
    });

    it('allows confirmed -> cancelled', () => {
      const allowed = RESERVATION_STATUS_TRANSITIONS.confirmed;
      expect(allowed).toContain('cancelled');
    });

    it('allows confirmed -> no_show', () => {
      const allowed = RESERVATION_STATUS_TRANSITIONS.confirmed;
      expect(allowed).toContain('no_show');
    });

    it('allows seated -> completed', () => {
      const allowed = RESERVATION_STATUS_TRANSITIONS.seated;
      expect(allowed).toContain('completed');
    });

    it('allows seated -> cancelled', () => {
      const allowed = RESERVATION_STATUS_TRANSITIONS.seated;
      expect(allowed).toContain('cancelled');
    });
  });

  describe('terminal states', () => {
    it('completed has no valid transitions', () => {
      const allowed = RESERVATION_STATUS_TRANSITIONS.completed;
      expect(allowed).toHaveLength(0);
    });

    it('cancelled has no valid transitions', () => {
      const allowed = RESERVATION_STATUS_TRANSITIONS.cancelled;
      expect(allowed).toHaveLength(0);
    });

    it('no_show has no valid transitions', () => {
      const allowed = RESERVATION_STATUS_TRANSITIONS.no_show;
      expect(allowed).toHaveLength(0);
    });
  });

  describe('invalid transitions', () => {
    it('does not allow pending -> seated', () => {
      const allowed = RESERVATION_STATUS_TRANSITIONS.pending;
      expect(allowed).not.toContain('seated');
    });

    it('does not allow pending -> completed', () => {
      const allowed = RESERVATION_STATUS_TRANSITIONS.pending;
      expect(allowed).not.toContain('completed');
    });

    it('does not allow confirmed -> pending', () => {
      const allowed = RESERVATION_STATUS_TRANSITIONS.confirmed;
      expect(allowed).not.toContain('pending');
    });

    it('does not allow seated -> pending', () => {
      const allowed = RESERVATION_STATUS_TRANSITIONS.seated;
      expect(allowed).not.toContain('pending');
    });

    it('does not allow completed -> pending', () => {
      const allowed = RESERVATION_STATUS_TRANSITIONS.completed;
      expect(allowed).not.toContain('pending');
    });

    it('does not allow completed -> confirmed', () => {
      const allowed = RESERVATION_STATUS_TRANSITIONS.completed;
      expect(allowed).not.toContain('confirmed');
    });
  });

  describe('all statuses have transitions defined', () => {
    it('has entries for all valid statuses', () => {
      const validStatuses = ['pending', 'confirmed', 'seated', 'completed', 'cancelled', 'no_show'];
      for (const status of validStatuses) {
        expect(status in RESERVATION_STATUS_TRANSITIONS).toBe(true);
      }
    });
  });
});
