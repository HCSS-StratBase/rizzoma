#!/usr/bin/env node
// Where does one press of Next spend its main-thread time? Reads a Chrome trace written by next-latency.mjs (TRACE=1)
// and, for the window between the user-timing marks press-N-start and press-N-end, reports
//   - main-thread CPU time (thread time, not wall time: robust when the machine is busy) by trace event kind
//   - JS self time per function from the sampled CPU profile, mapped back to source files with the bundle's source map
// Usage: node scripts/perf/analyse-trace.mjs TRACE.json N [--map URL_OR_FILE] [--top 25]
import fs from 'node:fs';
import { SourceMapConsumer } from 'source-map';

const [file, nArg, ...rest] = process.argv.slice(2);
if (!file || !nArg) { console.log('usage: analyse-trace.mjs TRACE.json N [--map URL_OR_FILE] [--top 25]'); process.exit(2); }
const arg = (k, d) => { const i = rest.indexOf(k); return i >= 0 ? rest[i + 1] : d; };
const TOP = Number(arg('--top', 25));
const mapSrc = arg('--map', '');
const n = Number(nArg);

const j = JSON.parse(fs.readFileSync(file, 'utf8'));
const events = Array.isArray(j) ? j : j.traceEvents;
const mark = (name) => events.find((e) => e.name === name && String(e.cat).includes('user_timing'));
const a = mark(`press-${n}-start`); const b = mark(`press-${n}-end`);
if (!a || !b) { console.log(`no marks for press ${n}`); process.exit(1); }
const wallMs = (b.ts - a.ts) / 1000;
console.log(`press ${n}: wall ${wallMs.toFixed(0)} ms (trace clock)`);

// 1. Thread CPU time by event kind (exclusive time, computed from nesting).
const slice = events.filter((e) => e.ph === 'X' && e.pid === a.pid && e.tid === a.tid && e.ts >= a.ts && e.ts <= b.ts && e.dur > 0).sort((x, y) => x.ts - y.ts || y.dur - x.dur);
const self = new Map();
const stack = [];
for (const e of slice) {
  while (stack.length && stack[stack.length - 1].end <= e.ts) stack.pop();
  const cpu = (e.tdur ?? e.dur) / 1000;
  if (stack.length) stack[stack.length - 1].children += cpu;
  const node = { e, end: e.ts + e.dur, cpu, children: 0 };
  stack.push(node);
  node.close = () => { const s = Math.max(0, node.cpu - node.children); const k = e.name; const g = self.get(k) || { ms: 0, n: 0 }; g.ms += s; g.n += 1; self.set(k, g); };
  e.__node = node;
}
for (const e of slice) e.__node.close();
const kinds = [...self.entries()].sort((x, y) => y[1].ms - x[1].ms).slice(0, 12);
console.log('\nMain-thread CPU time by event kind (exclusive, ms):');
for (const [k, g] of kinds) console.log(`  ${g.ms.toFixed(1).padStart(7)}  x${String(g.n).padStart(4)}  ${k}`);
const topLevel = slice.filter((e) => e.name === 'RunTask');
console.log(`  tasks in window: ${topLevel.length}, CPU in tasks ${topLevel.reduce((s, e) => s + (e.tdur ?? e.dur) / 1000, 0).toFixed(0)} ms, longest task ${Math.max(0, ...topLevel.map((e) => (e.tdur ?? e.dur) / 1000)).toFixed(0)} ms`);

// 2. JS self time per function from the CPU profile.
const profiles = new Map();
for (const e of events) {
  if (e.name === 'Profile') profiles.set(e.id || e.args?.data?.id || 'p', { start: e.args?.data?.startTime ?? e.ts, nodes: new Map(), samples: [], deltas: [], pid: e.pid });
}
for (const e of events) {
  if (e.name !== 'ProfileChunk') continue;
  const p = profiles.get(e.id) || [...profiles.values()].find((x) => x.pid === e.pid) || profiles.values().next().value;
  if (!p) continue;
  const cp = e.args?.data?.cpuProfile; if (!cp) continue;
  for (const nd of cp.nodes || []) p.nodes.set(nd.id, nd);
  p.samples.push(...(cp.samples || [])); p.deltas.push(...(e.args?.data?.timeDeltas || []));
}
let consumer = null;
if (mapSrc) {
  try {
    const raw = mapSrc.startsWith('http') ? await (await fetch(mapSrc)).text() : fs.readFileSync(mapSrc, 'utf8');
    consumer = await new SourceMapConsumer(JSON.parse(raw));
  } catch (e) { console.log('source map not loaded:', String(e).slice(0, 80)); }
}
const orig = (cf) => {
  if (!consumer || !cf.url || !/main-|chunk/.test(cf.url)) return `${cf.functionName || '(anon)'} ${String(cf.url || '').split('/').pop()}:${cf.lineNumber + 1}`;
  const o = consumer.originalPositionFor({ line: cf.lineNumber + 1, column: cf.columnNumber });
  const src = (o.source || '').replace(/^.*\/(src|node_modules)\//, '$1/');
  return `${o.name || cf.functionName || '(anon)'}  ${src}:${o.line ?? ''}`;
};
const bySelf = new Map(); const byIncl = new Map(); let sampled = 0;
for (const p of profiles.values()) {
  const parentOf = new Map();
  for (const nd of p.nodes.values()) { for (const c of nd.children || []) parentOf.set(c, nd.id); if (nd.parent !== undefined) parentOf.set(nd.id, nd.parent); }
  let t = p.start;
  for (let i = 0; i < p.samples.length; i += 1) {
    t += p.deltas[i] || 0;
    if (t < a.ts || t > b.ts) continue;
    const dt = (p.deltas[i + 1] || p.deltas[i] || 0) / 1000;
    const nd = p.nodes.get(p.samples[i]); if (!nd) continue;
    const cf = nd.callFrame; if (cf.functionName === '(idle)' || cf.functionName === '(program)') continue;
    const key = cf.functionName === '(garbage collector)' ? '(garbage collector)' : orig(cf);
    bySelf.set(key, (bySelf.get(key) || 0) + dt); sampled += dt;
    // inclusive: every function on the stack of this sample, once
    const seen = new Set(); let id = nd.id; let guard = 0;
    while (id !== undefined && guard++ < 200) {
      const cur = p.nodes.get(id); if (!cur) break;
      const k2 = cur.callFrame.functionName === '(garbage collector)' ? '(garbage collector)' : orig(cur.callFrame);
      if (!seen.has(k2) && cur.callFrame.functionName !== '(root)' && cur.callFrame.functionName !== '(program)') { seen.add(k2); byIncl.set(k2, (byIncl.get(k2) || 0) + dt); }
      id = parentOf.get(id);
    }
  }
}
console.log(`\nJS self time from the CPU profile in the window (sampled total ${sampled.toFixed(0)} ms), top ${TOP}:`);
for (const [k, ms] of [...bySelf.entries()].sort((x, y) => y[1] - x[1]).slice(0, TOP)) console.log(`  ${ms.toFixed(1).padStart(7)}  ${k}`);

console.log(`\nJS INCLUSIVE time (function plus everything it called), top ${TOP}:`);
for (const [k, ms] of [...byIncl.entries()].sort((x, y) => y[1] - x[1]).slice(0, TOP)) console.log(`  ${ms.toFixed(1).padStart(7)}  ${k}`);
