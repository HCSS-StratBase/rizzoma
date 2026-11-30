import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MASK, SECRET_PATTERNS, findSecretKinds, maskSecrets } from '../shared/secretMasking';
import { safeSnippet } from '../server/search/searchService';

describe('secret masking for search', () => {
  it('masks a database connection string but keeps user, host and database', () => {
    const s = 'db: postgresql+psycopg2://postgres:S3cretPass@138.201.62.161:5432/integrum';
    const m = maskSecrets(s);
    expect(m).not.toContain('S3cretPass');
    expect(m).toContain(`postgres:${MASK}@138.201.62.161:5432/integrum`);
  });

  it('masks labelled passwords in English and Cyrillic, and key-like tokens', () => {
    const m = maskSecrets('password: hunter22 pwd=abcd1234 пароль: секрет123 api_key="AbCdEf0123456789XyZ"');
    for (const secret of ['hunter22', 'abcd1234', 'секрет123', 'AbCdEf0123456789XyZ']) expect(m).not.toContain(secret);
  });

  it('masks well-known key formats', () => {
    // fake keys, assembled at run time so secret scanners do not mistake the test for a leak
    const keys = [
      ['gh', 'p_', 'abcdefghijklmnopqrstuvwxyz0123456789'].join(''),
      ['sk', '-ant-', 'abcdefghijklmnopqrstuvwxyz0123'].join(''),
      ['sk', '-proj-', 'abcdefghijklmnopqrstuvwxyz0123'].join(''),
      ['AI', 'za', 'SyA1234567890abcdefghijklmnopqrstuv'].join(''),
      ['AK', 'IA', 'ABCDEFGHIJKLMNOP'].join(''),
      ['eyJ', 'hbGciOiJIUzI1NiJ9', '.eyJzdWIiOiIxMjM0NTY3ODkwIn0', '.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U'].join(''),
    ];
    for (const k of keys) expect(maskSecrets(`x ${k} y`)).not.toContain(k);
  });

  it('leaves ordinary prose alone', () => {
    const prose = 'We discussed the token count, the risk-assessment framework and a key: point about passwords.';
    expect(maskSecrets(prose)).toBe(prose);
    expect(findSecretKinds(prose)).toEqual([]);
  });

  it('a link after "key:" is not taken for a key', () => {
    const s = 'key: https://docs.google.com/document/d/abcdefghijklmnop/edit';
    expect(maskSecrets(s)).toBe(s);
  });

  it('masks a password whose label comes some words before the value, and long random tokens (30 Nov 2026 leak)', () => {
    const value = ['Q7x', 'Mz', '2026', 'kPw', 'Lr9', 'Tz', 'Ab4', 'Cd', 'Ef9z'].join('');   // assembled at run time
    const m = maskSecrets(`New shared VPS Postgres password (role: postgres), rotated 2026-07-17: ${value} so services restart`);
    expect(m).not.toContain(value);
    expect(m).toContain('rotated 2026-07-17');
    expect(maskSecrets(`see token ${value} in the log`)).not.toContain(value);
    // ordinary prose and dates are left alone
    expect(maskSecrets('The password policy: please ask Hryhorii')).toContain('please ask');
    expect(maskSecrets('meeting on 2026-07-17: notes')).toBe('meeting on 2026-07-17: notes');
  });

  it('the Python indexer reads exactly the same patterns (services/search/secret_patterns.json)', () => {
    const py = JSON.parse(readFileSync(resolve(process.cwd(), 'services/search/secret_patterns.json'), 'utf8'));
    expect(py.mask).toBe(MASK);
    expect(py.patterns).toEqual(SECRET_PATTERNS);
  });

  it('every pattern has exactly two capture groups (kept prefix, secret)', () => {
    for (const p of SECRET_PATTERNS) {
      const groups = new RegExp(`${p.source}|`).exec('')!.length - 1;
      expect(groups, p.kind).toBe(2);
    }
  });

  it('a snippet keeps only <mark> and masks again, even if the index held a secret', () => {
    const hit: any = {
      _id: 'w:b', _score: 1, _source: { text: '' },
      highlight: { text: ['the <mark>login</mark> is password: hunter22 <script>x</script>'] },
    };
    const out = safeSnippet(hit);
    expect(out).toContain('<mark>login</mark>');
    expect(out).not.toContain('hunter22');
    expect(out).not.toContain('<script>');
  });
});
