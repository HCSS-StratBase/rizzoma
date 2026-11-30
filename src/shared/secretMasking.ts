/**
 * Secret masking for search (29 Nov 2026).
 *
 * Team members paste credentials into blips (a full Postgres connection string with its password sat in the
 * Integrum topic of the original Rizzoma). Search must never surface them: the indexer masks text BEFORE it
 * reaches the search index, so neither the index, the highlight nor the snippet ever holds the value, and the
 * server masks every snippet again before it leaves (defence in depth).
 *
 * Every pattern has exactly two capture groups: group 1 is kept (the prefix that names the secret), group 2 is
 * the secret and is replaced by MASK. Patterns use only syntax that JavaScript and Python share, with flags
 * kept separate, because the Python indexer reads the same list from services/search/secret_patterns.json; the
 * test `server.searchMasking.test.ts` fails if the two copies differ.
 */

export const MASK = '••••••';

export type SecretPattern = {
  /** short machine name of the kind of secret */
  kind: string;
  /** regular expression source with exactly two groups: (kept prefix)(secret) */
  source: string;
  /** 'i' for case-insensitive, '' otherwise */
  flags: '' | 'i';
};

export const SECRET_PATTERNS: SecretPattern[] = [
  // scheme://user:password@host  (postgres, mysql, mongodb, amqp, redis, http basic auth ...)
  { kind: 'url-credentials', source: "([a-z][a-z0-9+.-]*://[^\\s:/@<>\"']+:)([^\\s@/<>\"']+)(?=@)", flags: 'i' },
  // private key blocks
  { kind: 'private-key', source: '(-----BEGIN [A-Z ]*PRIVATE KEY-----)([\\s\\S]*?-----END [A-Z ]*PRIVATE KEY-----)', flags: '' },
  // well-known token formats
  { kind: 'github-token', source: '()(\\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{22,})', flags: '' },
  { kind: 'anthropic-key', source: '()(\\bsk-ant-[A-Za-z0-9_-]{20,})', flags: '' },
  { kind: 'openai-key', source: '()(\\bsk-(?!ant-)(?:proj-)?[A-Za-z0-9_-]{20,})', flags: '' },
  { kind: 'google-api-key', source: '()(\\bAIza[0-9A-Za-z_-]{35})', flags: '' },
  { kind: 'aws-access-key', source: '()(\\b(?:AKIA|ASIA)[0-9A-Z]{16}\\b)', flags: '' },
  { kind: 'slack-token', source: '()(\\bxox[abprs]-[A-Za-z0-9-]{10,})', flags: '' },
  { kind: 'jwt', source: '()(\\beyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,})', flags: '' },
  { kind: 'bearer-token', source: '(\\bBearer\\s+)([A-Za-z0-9._~+/=-]{20,})', flags: 'i' },
  // label: value  (English). Passwords: any value of 4+ characters after the label.
  {
    kind: 'labelled-password',
    source: "(\\b(?:password|passwd|pwd|passcode|client[ _-]?secret|secret[ _-]?key)\\s*[:=]\\s*[\"']?)([^\\s\"'<>,;]{4,})",
    flags: 'i',
  },
  // label: value for keys and tokens. Only key-like values (16+ characters, no spaces) count, because team
  // threads discuss language-model "tokens" constantly ("token: word").
  {
    kind: 'labelled-key',
    source: "(\\b(?:access[ _-]?token|auth[ _-]?token|api[ _-]?token|bot[ _-]?token|api[ _-]?key|apikey|token|key)\\s*[:=]\\s*[\"']?)(?!https?:)([A-Za-z0-9._:/+=-]{16,})",
    flags: 'i',
  },
  // label: value  (Russian / Ukrainian)
  { kind: 'labelled-secret-cyrillic', source: "((?:пароль|пароля|паролем)\\s*[:=–—-]\\s*[\"']?)([^\\s\"'<>,;]{4,})", flags: 'i' },
  // label, some words, then the value: "New shared VPS Postgres password (role: postgres), rotated 2026-07-17: <value>"
  // (30 Nov 2026: the plain label pattern missed this and the value showed in a snippet)
  { kind: 'labelled-password-later', source: "(\\b(?:password|passwd|пароль)\\b[^\\n<>]{0,80}?[:=]\\s*[\"']?)(?=[^\\s\"'<>,;]*\\d)([^\\s\"'<>,;]{8,})", flags: 'i' },
  // any long random-looking token (upper, lower and digits, 24+ characters), labelled or not
  { kind: 'random-token', source: "()(\\b(?=[A-Za-z0-9]*[A-Z])(?=[A-Za-z0-9]*[a-z])(?=[A-Za-z0-9]*\\d)[A-Za-z0-9]{24,}\\b)", flags: '' },
];

const compiled = SECRET_PATTERNS.map((p) => ({ ...p, re: new RegExp(p.source, `g${p.flags}`) }));

/** Replace every secret in `text` by MASK; returns the masked text. */
export function maskSecrets(text: string): string {
  let out = String(text ?? '');
  for (const p of compiled) {
    p.re.lastIndex = 0;
    out = out.replace(p.re, (_m, keep: string) => `${keep ?? ''}${MASK}`);
  }
  return out;
}

/** The kinds of secret found in `text` (no values), for audits and tests. */
export function findSecretKinds(text: string): string[] {
  const kinds: string[] = [];
  const s = String(text ?? '');
  for (const p of compiled) {
    p.re.lastIndex = 0;
    if (p.re.test(s)) kinds.push(p.kind);
  }
  return kinds;
}
