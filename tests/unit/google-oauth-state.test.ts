import './test-env-setup';

import { describe, it, expect } from 'vitest';
import jwt from 'jsonwebtoken';
import { generateOAuthState, verifyOAuthState } from '../../src/modules/integrations/google/google.oauth';
import { AppError } from '../../src/shared/errors/app-error';

describe('Google OAuth State', () => {
  describe('generateOAuthState', () => {
    it('genera un JWT con tenantId y purpose', () => {
      const state = generateOAuthState(42);
      const decoded = jwt.verify(state, process.env.JWT_SECRET as string) as any;

      expect(decoded.tenantId).toBe(42);
      expect(decoded.purpose).toBe('google-oauth');
    });

    it('genera un JWT valido cada vez', () => {
      const state = generateOAuthState(42);
      const decoded = jwt.verify(state, process.env.JWT_SECRET as string) as any;

      expect(decoded.tenantId).toBe(42);
      expect(decoded.purpose).toBe('google-oauth');
    });
  });

  describe('verifyOAuthState', () => {
    it('recupera el tenantId de un state valido', () => {
      const state = generateOAuthState(42);
      const decoded = verifyOAuthState(state);

      expect(decoded.tenantId).toBe(42);
      expect(decoded.purpose).toBe('google-oauth');
    });

    it('rechaza un state con purpose distinto', () => {
      const wrongPurpose = jwt.sign(
        { tenantId: 42, purpose: 'panel-access' },
        process.env.JWT_SECRET as string,
        { algorithm: 'HS256', expiresIn: '10m' }
      );

      expect(() => verifyOAuthState(wrongPurpose)).toThrow(AppError);
    });

    it('rechaza un state caducado', () => {
      const expired = jwt.sign(
        { tenantId: 42, purpose: 'google-oauth' },
        process.env.JWT_SECRET as string,
        { algorithm: 'HS256', expiresIn: '-1s' }
      );

      expect(() => verifyOAuthState(expired)).toThrow(AppError);
    });

    it('rechaza un state firmado con otro secreto', () => {
      const foreign = jwt.sign(
        { tenantId: 42, purpose: 'google-oauth' },
        'otro-secreto',
        { algorithm: 'HS256', expiresIn: '10m' }
      );

      expect(() => verifyOAuthState(foreign)).toThrow(AppError);
    });

    it('rechaza un state sin tenantId', () => {
      const noTenantId = jwt.sign(
        { purpose: 'google-oauth' },
        process.env.JWT_SECRET as string,
        { algorithm: 'HS256', expiresIn: '10m' }
      );

      expect(() => verifyOAuthState(noTenantId)).toThrow(AppError);
    });
  });
});
