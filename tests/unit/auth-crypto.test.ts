import './test-env-setup';

import { describe, it, expect } from 'vitest';
import jwt from 'jsonwebtoken';
import {
  encryptSecret,
  decryptSecret,
  generateOpaqueToken,
  hashToken,
} from '../../src/shared/utils/crypto';
import {
  hashPassword,
  verifyPassword,
  signAccessToken,
  verifyAccessToken,
  normalizeEmail,
} from '../../src/modules/auth/auth.service';
import type { Account } from '../../src/modules/auth/auth.types';

const account: Account = {
  id: 42,
  tenant_id: 7,
  email: 'owner@example.com',
  password_hash: 'unused',
  name: 'Owner',
  role: 'owner',
  status: 'active',
  last_login_at: null,
  created_at: new Date(),
  updated_at: new Date(),
};

describe('encryptSecret / decryptSecret', () => {
  it('recupera el texto original', () => {
    const secret = 'EAAG...token-de-whatsapp';
    expect(decryptSecret(encryptSecret(secret))).toBe(secret);
  });

  it('produce un ciphertext distinto cada vez (IV aleatorio)', () => {
    expect(encryptSecret('mismo-valor')).not.toBe(encryptSecret('mismo-valor'));
  });

  it('rechaza un payload manipulado', () => {
    const encrypted = encryptSecret('valor');
    const raw = Buffer.from(encrypted, 'base64');
    raw[raw.length - 1] ^= 0xff;

    expect(() => decryptSecret(raw.toString('base64'))).toThrow();
  });
});

describe('tokens opacos', () => {
  it('genera valores distintos', () => {
    const tokens = new Set(Array.from({ length: 100 }, generateOpaqueToken));
    expect(tokens.size).toBe(100);
  });

  it('hashea de forma determinista y sin exponer el original', () => {
    const token = generateOpaqueToken();
    expect(hashToken(token)).toBe(hashToken(token));
    expect(hashToken(token)).not.toContain(token);
  });
});

describe('password hashing', () => {
  it('verifica la contrasena correcta', async () => {
    const hash = await hashPassword('contrasena-larga-123');
    expect(await verifyPassword(hash, 'contrasena-larga-123')).toBe(true);
  });

  it('rechaza la incorrecta', async () => {
    const hash = await hashPassword('contrasena-larga-123');
    expect(await verifyPassword(hash, 'contrasena-larga-124')).toBe(false);
  });

  it('usa un salt distinto por hash', async () => {
    expect(await hashPassword('misma')).not.toBe(await hashPassword('misma'));
  });

  it('devuelve false ante un hash corrupto en vez de lanzar', async () => {
    expect(await verifyPassword('no-es-un-hash', 'cualquiera')).toBe(false);
  });
});

describe('access tokens', () => {
  it('conserva los claims al verificar', () => {
    const actor = verifyAccessToken(signAccessToken(account));

    expect(actor).toEqual({
      accountId: 42,
      tenantId: 7,
      role: 'owner',
      email: 'owner@example.com',
    });
  });

  it('rechaza un token con la firma alterada', () => {
    const token = signAccessToken(account);
    const tampered = `${token.slice(0, -3)}abc`;

    expect(() => verifyAccessToken(tampered)).toThrow();
  });

  it('rechaza un token firmado con otro secreto', () => {
    const foreign = jwt.sign({ sub: '1', tid: 1, role: 'owner', email: 'a@b.c' }, 'otro-secreto', {
      algorithm: 'HS256',
      issuer: 'whatsapp-order-bot',
      audience: 'dashboard',
    });

    expect(() => verifyAccessToken(foreign)).toThrow();
  });

  it('rechaza un token expirado', () => {
    const expired = jwt.sign(
      { sub: '1', tid: 1, role: 'owner', email: 'a@b.c' },
      process.env.JWT_SECRET as string,
      { algorithm: 'HS256', issuer: 'whatsapp-order-bot', audience: 'dashboard', expiresIn: '-1s' }
    );

    expect(() => verifyAccessToken(expired)).toThrow();
  });

  // Un JWT con alg:none es el ataque clasico contra verificadores mal configurados.
  it('rechaza alg:none', () => {
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(
      JSON.stringify({ sub: '1', tid: 1, role: 'owner', email: 'a@b.c' })
    ).toString('base64url');

    expect(() => verifyAccessToken(`${header}.${payload}.`)).toThrow();
  });

  it('rechaza un token sin tenant', () => {
    const noTenant = jwt.sign({ sub: '1', role: 'owner', email: 'a@b.c' }, process.env.JWT_SECRET as string, {
      algorithm: 'HS256',
      issuer: 'whatsapp-order-bot',
      audience: 'dashboard',
    });

    expect(() => verifyAccessToken(noTenant)).toThrow();
  });
});

describe('normalizeEmail', () => {
  it('recorta y pasa a minusculas', () => {
    expect(normalizeEmail('  Owner@Example.COM ')).toBe('owner@example.com');
  });
});
