// Parity check: the browser's embedding.ts must reproduce strata/embedding.py.
// Usage (from landing/): node scripts/embedding-parity.mjs   (Node 22.6+ for .ts imports; Python with strata importable)
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const landing = join(dirname(fileURLToPath(import.meta.url)), '..');
const repo = join(landing, '..');
const { embedText, embedFact, buildFulltextQuery } = await import(pathToFileURL(join(landing, 'src', 'playground', 'embedding.ts')).href);

const SAMPLES = [
  'how does checkout authenticate?',
  'how does chekout auth work',
  'PaymentService authenticates via static legacy v1 X-API-Key header.',
  'PaymentService requires OAuth2 client credentials with short-lived bearer tokens.',
  'CheckoutAPI retries 5xx errors with exponential backoff (max 3 attempts).',
  'which endpoint charges cards',
  'getUserById and HTTPServerConfig',
  'to be or not to be',
  '',
  '!!! ???',
  'Ünïcödé café naïve résumé',
  'a'.repeat(300) + ' rate limiting with redis cache ttl',
];
const FACTS = [
  { slot: 'paymentservice/auth_mode', text: 'PaymentService authenticates via static legacy v1 X-API-Key header.', entities: 'PaymentService' },
  { slot: 'checkoutapi/retry_policy', text: 'CheckoutAPI retries 5xx errors with exponential backoff (max 3 attempts).', entities: ['CheckoutAPI'] },
];

const py = `
import json, sys
from strata.embedding import embed_text, embed_fact, build_fulltext_query
d = json.loads(sys.stdin.read())
print(json.dumps({
  "text": [embed_text(s) for s in d["samples"]],
  "fact": [embed_fact(**f) for f in d["facts"]],
  "ft": [build_fulltext_query(s) for s in d["samples"]],
}))
`;
const out = JSON.parse(
  execFileSync(process.env.PYTHON ?? 'python', ['-c', py], {
    cwd: repo,
    input: JSON.stringify({ samples: SAMPLES, facts: FACTS }),
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  }),
);

let maxDiff = 0;
let failures = 0;
const cmp = (label, a, b) => {
  let d = 0;
  for (let i = 0; i < Math.max(a.length, b.length); i++) d = Math.max(d, Math.abs((a[i] ?? NaN) - (b[i] ?? NaN)));
  maxDiff = Math.max(maxDiff, d);
  const ok = d < 1e-6;
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${d.toExponential(2)}  ${label.slice(0, 60)}`);
};
SAMPLES.forEach((s, i) => cmp(`embed_text(${JSON.stringify(s)})`, embedText(s), out.text[i]));
FACTS.forEach((f, i) => cmp(`embed_fact(${f.slot})`, embedFact(f), out.fact[i]));
SAMPLES.forEach((s, i) => {
  const ts = buildFulltextQuery(s);
  const ok = ts === out.ft[i];
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} fulltext ${JSON.stringify(s).slice(0, 40)} -> ${ts.slice(0, 70)}`);
});
console.log(`\nmax |ts - py| = ${maxDiff.toExponential(3)} over ${SAMPLES.length + FACTS.length} vectors; ${failures} failures`);
process.exit(failures ? 1 : 0);
