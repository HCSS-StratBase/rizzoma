import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  docs: new Map<string, Record<string, any>>(),
  sent: [] as Array<Record<string, any>>,
}));

function matches(doc: Record<string, any>, selector: Record<string, any>): boolean {
  return Object.entries(selector).every(([key, value]) => doc[key] === value);
}

vi.mock('../server/lib/couch.js', () => ({
  getDoc: vi.fn(async (id: string) => {
    const doc = state.docs.get(id);
    if (!doc) throw new Error('404 not_found');
    return structuredClone(doc);
  }),
  find: vi.fn(async (selector: Record<string, any>) => ({
    docs: [...state.docs.values()].filter((doc) => matches(doc, selector)).map((doc) => structuredClone(doc)),
  })),
  findOne: vi.fn(async (selector: Record<string, any>) => {
    const doc = [...state.docs.values()].find((candidate) => matches(candidate, selector));
    return doc ? structuredClone(doc) : null;
  }),
  updateDoc: vi.fn(async (doc: Record<string, any>) => {
    const id = String(doc['_id'] || '');
    const current = state.docs.get(id);
    if (!current) throw new Error('404 not_found');
    state.docs.set(id, { ...structuredClone(doc), _rev: '2-test' });
    return { ok: true, id, rev: '2-test' };
  }),
}));

vi.mock('../server/services/email.js', () => ({
  sendPasswordResetEmail: vi.fn(async (data: Record<string, any>) => {
    state.sent.push(structuredClone(data));
    return { success: true, messageId: 'mail-1' };
  }),
}));

import {
  AccountMergedError,
  authFailureRedirect,
  isMergedUser,
  resolveMergedEmail,
} from '../server/lib/mergedAccounts.js';
import { deliverPasswordReset } from '../server/lib/passwordReset.js';

const OLD = 'hryhorii.pavlenko@gmail.com';
const NEW = 'hphcsshtu@gmail.com';

function seed(): void {
  state.docs.clear();
  state.sent.length = 0;
  state.docs.set('user:email:new', {
    _id: 'user:email:new', _rev: '1-test', type: 'user', email: NEW, name: 'Hryhorii Pavlenko',
    passwordHash: 'x', createdAt: 1, updatedAt: 1,
  });
  state.docs.set('user:email:old', {
    _id: 'user:email:old', _rev: '1-test', type: 'user', email: OLD, name: 'Hryhorii Pavlenko',
    passwordHash: 'y', createdAt: 1, updatedAt: 1,
    mergedInto: 'user:email:new', mergedIntoEmail: NEW, mergedAt: 2,
  });
}

describe('merged accounts (identity merge of 3 Dec 2026)', () => {
  beforeEach(seed);

  it('recognises a tombstone and nothing else', () => {
    expect(isMergedUser(state.docs.get('user:email:old') as any)).toBe(true);
    expect(isMergedUser(state.docs.get('user:email:new') as any)).toBe(false);
    expect(isMergedUser(null)).toBe(false);
  });

  it('resolves an invited or mentioned retired address to the account it moved to', async () => {
    expect(await resolveMergedEmail(' Hryhorii.Pavlenko@Gmail.com ')).toBe(NEW);
    expect(await resolveMergedEmail(NEW)).toBe(NEW);
    expect(await resolveMergedEmail('someone@example.org')).toBe('someone@example.org');
  });

  it('names the new address in the provider-login redirect, and only then', () => {
    expect(authFailureRedirect(new AccountMergedError(NEW), '/?error=google_auth_error'))
      .toBe('/?error=account_merged&use=hphcsshtu%40gmail.com');
    expect(authFailureRedirect(new Error('boom'), '/?error=google_auth_error')).toBe('/?error=google_auth_error');
  });

  it('sends no password reset to a retired address and stores no token on it', async () => {
    await deliverPasswordReset(OLD, 'https://app.example');
    expect(state.sent).toHaveLength(0);
    expect(state.docs.get('user:email:old')?.['passwordReset']).toBeUndefined();
  });

  it('still sends the reset for the account the address moved to', async () => {
    await deliverPasswordReset(NEW, 'https://app.example');
    expect(state.sent).toHaveLength(1);
    expect(state.sent[0]?.['recipientEmail']).toBe(NEW);
  });
});
