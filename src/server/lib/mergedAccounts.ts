import { findOne } from './couch.js';

/**
 * A user document that was merged into another account keeps its row as a
 * tombstone (never hard-deleted) so that the merge is auditable and revertible.
 * Written by the 3 Dec 2026 identity merge of hryhorii.pavlenko@gmail.com into
 * hphcsshtu@gmail.com (wiki: identity map).
 */
export type MergeTombstone = {
  mergedInto?: string;
  mergedIntoEmail?: string;
  mergedAt?: number;
};

export function isMergedUser(user: MergeTombstone | null | undefined): boolean {
  return Boolean(user && typeof user.mergedInto === 'string' && user.mergedInto.length > 0);
}

/**
 * The address that a merged address now belongs to. Used wherever an address
 * typed by a person (an invitation, a mention, a send) is resolved to an
 * account, so nothing creates a new row for a retired address.
 */
export async function resolveMergedEmail(email: string): Promise<string> {
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized) return normalized;
  try {
    const user = await findOne<MergeTombstone & { email?: string }>({ type: 'user', email: normalized });
    if (user && isMergedUser(user) && user.mergedIntoEmail) return String(user.mergedIntoEmail).trim().toLowerCase();
  } catch {
    // A failed lookup must never block an invitation or a send: fall back to the address as typed.
  }
  return normalized;
}

export const ACCOUNT_MERGED_ERROR = 'account_merged';

/** Error thrown by provider sign-in when the verified address was merged. */
export class AccountMergedError extends Error {
  readonly useEmail: string;
  constructor(useEmail: string) {
    super(ACCOUNT_MERGED_ERROR);
    this.name = 'AccountMergedError';
    this.useEmail = useEmail;
  }
}

/** Redirect target for a failed provider sign-in; merged accounts name the new address. */
export function authFailureRedirect(error: unknown, fallback: string): string {
  if (error instanceof AccountMergedError) {
    return `/?error=${ACCOUNT_MERGED_ERROR}&use=${encodeURIComponent(error.useEmail)}`;
  }
  return fallback;
}
