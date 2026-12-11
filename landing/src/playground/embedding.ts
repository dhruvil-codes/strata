/**
 * TypeScript port of strata/embedding.py. Vectors must match Python within 1e-6, because the
 * exported demo graph stores Python-computed fact embeddings and the browser embeds the query.
 * Checked by scripts/embedding-parity.mjs.
 */

export const EMBEDDING_DIM = 256;
export const VECTOR_MIN_SCORE = 0.6;

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'do', 'does', 'for', 'from',
  'how', 'in', 'is', 'it', 'of', 'on', 'or', 'that', 'the', 'this', 'to',
  'use', 'used', 'using', 'was', 'we', 'what', 'when', 'where', 'which', 'with',
]);

const LUCENE_RESERVED = new Set(['and', 'or', 'not', 'to']);

const CONCEPT_GROUPS: Record<string, string[]> = {
  auth: [
    'auth', 'authentication', 'authenticate', 'authenticates', 'authenticated',
    'authorize', 'authorizes', 'authorization', 'oauth', 'oauth2', 'bearer',
    'jwt', 'token', 'tokens', 'credential', 'credentials', 'apikey', 'key', 'keys',
    'secret', 'secrets', 'login', 'signin', 'sso', 'oidc', 'pkce', 'mtls',
    'identity', 'verify', 'verification', 'caller', 'rbac', 'acl',
    'permission', 'permissions',
  ],
  retry: [
    'retry', 'retries', 'retrying', 'backoff', 'exponential', 'attempt',
    'attempts', 'resilience', 'resilient', 'transient', '5xx', 'failure',
    'failures', 'timeout', 'timeouts', 'circuit', 'breaker', 'fallback',
    'idempotent', 'idempotency',
  ],
  ratelimit: [
    'rate', 'limit', 'limits', 'limiter', 'throttle', 'throttling',
    'quota', 'burst', 'rpm', 'rps', '429', 'concurrency',
  ],
  http_api: [
    'endpoint', 'endpoints', 'route', 'routes', 'url', 'uri', 'path',
    'rest', 'grpc', 'graphql', 'http', 'https', 'webhook', 'webhooks',
    'request', 'response', 'payload', 'api',
  ],
  payment: [
    'payment', 'payments', 'billing', 'charge', 'charges', 'checkout',
    'invoice', 'stripe', 'card', 'currency', 'usd', 'refund', 'subscription',
  ],
  database: [
    'database', 'db', 'sql', 'postgres', 'postgresql', 'mysql', 'sqlite',
    'relate', 'neo4j', 'cypher', 'graph', 'index', 'indexes', 'schema',
    'migration', 'migrations', 'table', 'query', 'storage', 'persist',
    'persistence', 'transaction', 'acid',
  ],
  cache: [
    'cache', 'caching', 'redis', 'memcached', 'ttl', 'expire', 'expires',
    'expiration', 'evict', 'eviction', 'memoize', 'invalidate', 'invalidation',
  ],
  crypto: [
    'tls', 'ssl', 'encrypt', 'encryption', 'decrypt', 'hash', 'hashing',
    'bcrypt', 'argon2', 'argon2id', 'hmac', 'sha256', 'rsa', 'rs256',
    'hs256', 'signature', 'signing', 'cert', 'certificate', 'cipher',
  ],
  deploy: [
    'deploy', 'deployment', 'docker', 'container', 'kubernetes', 'k8s',
    'pipeline', 'release', 'env', 'dotenv', 'config', 'configuration',
    'staging', 'production', 'prod', 'infra',
  ],
  async_queue: [
    'queue', 'kafka', 'worker', 'workers', 'job', 'jobs', 'async',
    'background', 'event', 'events', 'stream', 'pubsub', 'broker',
    'consumer', 'producer',
  ],
  observability: [
    'log', 'logs', 'logging', 'metric', 'metrics', 'trace', 'tracing',
    'telemetry', 'observability', 'alert', 'alerts', 'monitor', 'monitoring',
    'audit',
  ],
  search: [
    'search', 'fulltext', 'vector', 'embedding', 'embeddings', 'semantic',
    'fuzzy', 'bm25', 'rrf', 'ranking', 'recall', 'retrieve', 'retrieval',
    'hybrid',
  ],
};

const TOKEN_TO_CONCEPTS = new Map<string, string[]>();
for (const [concept, words] of Object.entries(CONCEPT_GROUPS)) {
  for (const w of words) TOKEN_TO_CONCEPTS.set(w, [...(TOKEN_TO_CONCEPTS.get(w) ?? []), concept]);
}

// ---- BLAKE2b (RFC 7693), unkeyed, matching hashlib.blake2b(digest_size=n) ----

const MASK = (1n << 64n) - 1n;
const IV = [
  0x6a09e667f3bcc908n, 0xbb67ae8584caa73bn, 0x3c6ef372fe94f82bn, 0xa54ff53a5f1d36f1n,
  0x510e527fade682d1n, 0x9b05688c2b3e6c1fn, 0x1f83d9abfb41bd6bn, 0x5be0cd19137e2179n,
];
const SIGMA = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
  [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
  [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4],
  [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
  [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13],
  [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
  [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11],
  [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
  [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5],
  [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0],
];

const rotr = (x: bigint, n: bigint) => ((x >> n) | (x << (64n - n))) & MASK;

function compress(h: bigint[], block: Uint8Array, t: bigint, last: boolean) {
  const v = [...h, ...IV];
  v[12] ^= t & MASK;
  v[13] ^= t >> 64n;
  if (last) v[14] ^= MASK;
  const m: bigint[] = [];
  for (let i = 0; i < 16; i++) {
    let w = 0n;
    for (let b = 7; b >= 0; b--) w = (w << 8n) | BigInt(block[i * 8 + b]);
    m.push(w);
  }
  const g = (a: number, b: number, c: number, d: number, x: bigint, y: bigint) => {
    v[a] = (v[a] + v[b] + x) & MASK;
    v[d] = rotr(v[d] ^ v[a], 32n);
    v[c] = (v[c] + v[d]) & MASK;
    v[b] = rotr(v[b] ^ v[c], 24n);
    v[a] = (v[a] + v[b] + y) & MASK;
    v[d] = rotr(v[d] ^ v[a], 16n);
    v[c] = (v[c] + v[d]) & MASK;
    v[b] = rotr(v[b] ^ v[c], 63n);
  };
  for (let r = 0; r < 12; r++) {
    const s = SIGMA[r % 10];
    g(0, 4, 8, 12, m[s[0]], m[s[1]]);
    g(1, 5, 9, 13, m[s[2]], m[s[3]]);
    g(2, 6, 10, 14, m[s[4]], m[s[5]]);
    g(3, 7, 11, 15, m[s[6]], m[s[7]]);
    g(0, 5, 10, 15, m[s[8]], m[s[9]]);
    g(1, 6, 11, 12, m[s[10]], m[s[11]]);
    g(2, 7, 8, 13, m[s[12]], m[s[13]]);
    g(3, 4, 9, 14, m[s[14]], m[s[15]]);
  }
  for (let i = 0; i < 8; i++) h[i] ^= v[i] ^ v[i + 8];
}

export function blake2b(input: Uint8Array, outLen: number): Uint8Array {
  const h = [...IV];
  h[0] ^= 0x01010000n ^ BigInt(outLen);
  let t = 0n;
  let off = 0;
  while (input.length - off > 128) {
    t += 128n;
    compress(h, input.subarray(off, off + 128), t, false);
    off += 128;
  }
  const lastBlock = new Uint8Array(128);
  lastBlock.set(input.subarray(off));
  t += BigInt(input.length - off);
  compress(h, lastBlock, t, true);
  const out = new Uint8Array(outLen);
  for (let i = 0; i < outLen; i++) out[i] = Number((h[i >> 3] >> BigInt(8 * (i & 7))) & 0xffn);
  return out;
}

const encoder = new TextEncoder();
const featureCache = new Map<string, [number, number]>();

function featureSlot(feature: string, dim: number): [number, number] {
  const key = `${dim}|${feature}`;
  let hit = featureCache.get(key);
  if (!hit) {
    const d = blake2b(encoder.encode(feature), 8);
    const idx = (d[0] | (d[1] << 8) | (d[2] << 16) | (d[3] << 24)) >>> 0;
    hit = [idx % dim, (d[4] & 1) === 0 ? 1 : -1];
    featureCache.set(key, hit);
  }
  return hit;
}

function addFeature(vec: number[], feature: string, weight: number, dim: number) {
  const [idx, sign] = featureSlot(feature, dim);
  vec[idx] += sign * weight;
}

function splitCamel(token: string): string[] {
  const spaced = token.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');
  return (spaced.match(/[a-zA-Z0-9]+/g) ?? []).map((p) => p.toLowerCase());
}

export function extractTokens(text: string): string[] {
  const chunks = (text || '').match(/[a-zA-Z0-9]+/g) ?? [];
  let tokens: string[] = [];
  for (const chunk of chunks) {
    const low = chunk.toLowerCase();
    if (low.length >= 2) tokens.push(low);
    const parts = splitCamel(chunk);
    if (parts.length > 1) {
      for (const part of parts) if (part.length >= 2 && part !== low) tokens.push(part);
    }
  }
  if (!tokens.length) tokens = chunks.filter(Boolean).map((c) => c.toLowerCase());
  const filtered = tokens.filter((t) => !STOP_WORDS.has(t));
  return filtered.length ? filtered : tokens;
}

/** Python's round(x, 6): both work on the double's exact decimal value, so toFixed agrees except at exact ties. */
const round6 = (x: number) => Number(x.toFixed(6)) + 0;

export function embedText(text: string, dim = EMBEDDING_DIM): number[] {
  const vec = new Array<number>(dim).fill(0);
  const tokens = extractTokens(text);
  if (!tokens.length) {
    const cleaned = (text || '').trim().toLowerCase();
    if (!cleaned) {
      vec[0] = 1;
      return vec;
    }
    addFeature(vec, `raw:${cleaned}`, 1.0, dim);
  } else {
    const conceptCounts = new Map<string, number>();
    const seen = new Set<string>();
    for (const tok of tokens) {
      addFeature(vec, `w:${tok}`, 2.0, dim);
      if (tok.length >= 5) addFeature(vec, `s:${tok.slice(0, 4)}`, 1.0, dim);
      const padded = `<${tok}>`;
      if (padded.length >= 3) for (let i = 0; i < padded.length - 2; i++) addFeature(vec, `g3:${padded.slice(i, i + 3)}`, 0.65, dim);
      if (padded.length >= 4) for (let i = 0; i < padded.length - 3; i++) addFeature(vec, `g4:${padded.slice(i, i + 4)}`, 0.45, dim);
      if (!seen.has(tok)) {
        seen.add(tok);
        for (const c of TOKEN_TO_CONCEPTS.get(tok) ?? []) conceptCounts.set(c, (conceptCounts.get(c) ?? 0) + 1);
      }
    }
    for (const [concept, count] of conceptCounts) {
      const weight = 2.4 * (1.0 + 0.35 * Math.log1p(count));
      for (let slot = 0; slot < 4; slot++) addFeature(vec, `c:${concept}:${slot}`, weight, dim);
    }
    for (let i = 0; i < tokens.length - 1; i++) {
      if (tokens[i] !== tokens[i + 1]) addFeature(vec, `b:${tokens[i]}_${tokens[i + 1]}`, 0.9, dim);
    }
  }
  let sq = 0;
  for (const v of vec) sq += v * v;
  const norm = Math.sqrt(sq);
  if (norm <= 1e-12) {
    vec[0] = 1;
    return vec;
  }
  return vec.map((v) => round6(v / norm));
}

export function embedFact({ slot, text, entities }: { slot: string; text: string; entities?: string | string[] | null }): number[] {
  const parts: string[] = [];
  if (typeof entities === 'string') {
    if (entities.trim()) parts.push(entities.trim());
  } else if (entities) {
    for (const e of entities) if (e && String(e).trim()) parts.push(String(e).trim());
  }
  if (slot) parts.push(slot.replace(/\//g, ' ').replace(/_/g, ' ').replace(/-/g, ' '));
  if (text) parts.push(text);
  return embedText(parts.join(' '));
}

export function buildFulltextQuery(query: string): string {
  const tokens = extractTokens(query);
  if (!tokens.length) return '';
  const clauses: string[] = [];
  const seen = new Set<string>();
  const seenStems = new Set<string>();
  for (const tok of tokens.slice(0, 8)) {
    if (seen.has(tok)) continue;
    seen.add(tok);
    if (LUCENE_RESERVED.has(tok)) {
      clauses.push(`"${tok}"`);
      continue;
    }
    clauses.push(`${tok}^2.5`);
    if (tok.length >= 4) {
      clauses.push(`${tok}~1`);
      clauses.push(`${tok}*`);
    }
    if (tok.length >= 7) {
      const stem = tok.slice(0, 4);
      if (!STOP_WORDS.has(stem) && !LUCENE_RESERVED.has(stem) && !seen.has(stem) && !seenStems.has(stem)) {
        seenStems.add(stem);
        clauses.push(`${stem}*^0.3`);
      }
    }
  }
  return clauses.join(' OR ');
}
