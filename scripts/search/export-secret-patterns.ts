// Writes services/search/secret_patterns.json from src/shared/secretMasking.ts so the Python indexer masks
// exactly what the server masks. Run after any change to SECRET_PATTERNS:
//   node --import tsx/esm scripts/search/export-secret-patterns.ts
// The vitest `server.searchMasking.test.ts` fails when the two copies differ.
import { writeFileSync } from 'node:fs';
import { MASK, SECRET_PATTERNS } from '../../src/shared/secretMasking.js';

const out = new URL('../../services/search/secret_patterns.json', import.meta.url);
writeFileSync(out, `${JSON.stringify({ mask: MASK, patterns: SECRET_PATTERNS }, null, 1)}\n`);
console.log(`wrote ${SECRET_PATTERNS.length} patterns to services/search/secret_patterns.json`);
