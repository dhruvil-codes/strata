/**
 * Strata running on Relate's WebAssembly build, entirely in the browser.
 *
 * The Cypher here is copied from strata/store.py (recall_with_meta, list_conflicts, remember,
 * trace, quarantine) so the playground runs the statements the Python package runs on a .rl file.
 */

import { EMBEDDING_DIM, VECTOR_MIN_SCORE, buildFulltextQuery, embedFact, embedText } from './embedding';

export type Value = unknown;
export type Row = Record<string, Value>;

interface Envelope {
  columns: string[];
  rows: Row[];
  stats?: Record<string, number>;
  error: string | null;
  elapsed_ms?: number;
}

interface RelateDbHandle {
  execute(query: string, paramsJson?: string | null): string;
  executeScript(script: string, paramsJson?: string | null): string[];
  begin(): void;
  commit(): string | undefined;
  rollback(): void;
  reset(): void;
}

type RelateDbCtor = new () => RelateDbHandle;

interface RelateModule {
  default: (init: { module_or_path: URL | string }) => Promise<unknown>;
  RelateDb: RelateDbCtor;
}

export interface Step {
  label: string;
  cypher: string;
  params: Record<string, Value>;
  columns: string[];
  rows: Row[];
  ms: number;
  error: string | null;
  writes: number;
}

interface ExportedItem {
  props: Record<string, Value>;
  datetimes?: Record<string, string>;
  dates?: Record<string, string>;
  vectors?: Record<string, number[]>;
  vectorTypes?: Record<string, { dimension: number; coordinateType: string }>;
}

interface DemoExport {
  format: string;
  schema: string[];
  nodes: (ExportedItem & { eid: string; labels: string[] })[];
  rels: (ExportedItem & { type: string; start: string; end: string })[];
}

export interface BootInfo {
  version: string;
  wasmMs: number;
  importMs: number;
  totalMs: number;
  nodes: number;
  rels: number;
  indexes: string[];
  importSteps: Step[];
}

export class CypherError extends Error {
  step: Step;
  constructor(step: Step) {
    super(step.error ?? 'Cypher error');
    this.step = step;
  }
}

const base = () => new URL(import.meta.env.BASE_URL, window.location.href);

let modulePromise: Promise<{ mod: RelateModule; wasmMs: number }> | null = null;

function loadRelate() {
  modulePromise ??= (async () => {
    const t0 = performance.now();
    // Loaded at runtime from public/relate so Vite never bundles or rewrites the wasm-bindgen glue.
    const mod = (await import(/* @vite-ignore */ new URL('relate/relate.js', base()).href)) as RelateModule;
    await mod.default({ module_or_path: new URL('relate/relate_bg.wasm', base()) });
    return { mod, wasmMs: performance.now() - t0 };
  })();
  modulePromise.catch(() => {
    modulePromise = null;
  });
  return modulePromise;
}

const ident = (name: string) => '`' + name.replace(/`/g, '``') + '`';
const COORD_TYPES = new Set(['FLOAT32', 'FLOAT64', 'INTEGER8', 'INTEGER16', 'INTEGER32', 'INTEGER64', 'INTEGER']);

function typedSetters(variable: string, item: ExportedItem): string[] {
  const out: string[] = [];
  for (const k of Object.keys(item.datetimes ?? {})) out.push(`${variable}.${ident(k)} = datetime(row.datetimes.${ident(k)})`);
  for (const k of Object.keys(item.dates ?? {})) out.push(`${variable}.${ident(k)} = date(row.dates.${ident(k)})`);
  for (const k of Object.keys(item.vectors ?? {})) {
    const t = item.vectorTypes?.[k];
    const coord = t && COORD_TYPES.has(t.coordinateType.toUpperCase()) ? t.coordinateType.toUpperCase() : 'FLOAT32';
    const dim = t?.dimension ?? item.vectors![k].length;
    out.push(`${variable}.${ident(k)} = vector(row.vectors.${ident(k)}, ${Math.trunc(dim)}, ${coord})`);
  }
  return out;
}

function signature(item: ExportedItem, head: string) {
  const keys = (o?: Record<string, unknown>) => Object.keys(o ?? {}).sort().join(',');
  const vt = Object.entries(item.vectorTypes ?? {})
    .map(([k, t]) => `${k}:${t.dimension}:${t.coordinateType}`)
    .sort()
    .join(',');
  return `${head}|${keys(item.datetimes)}|${keys(item.dates)}|${keys(item.vectors)}|${vt}`;
}

function groupBy<T>(items: T[], key: (t: T) => string) {
  const m = new Map<string, T[]>();
  for (const it of items) {
    const k = key(it);
    const list = m.get(k);
    if (list) list.push(it);
    else m.set(k, [it]);
  }
  return [...m.values()];
}

export interface RecalledFact {
  id: string;
  slot: string;
  text: string;
  status: string;
  recorded_at: string | null;
  closed_at: string | null;
  about: { key: string; name: string; kind: string }[];
  episode: { id: string; tool: string; source: string; at: string } | null;
  supersedes: { id: string; text: string } | null;
  score: number | null;
  ftScore: number | null;
  vecScore: number | null;
}

export interface RecallMeta {
  mode: 'hybrid' | 'list';
  fulltextQuery: string | null;
}

export interface BlastRadius {
  hop_1_facts: number;
  hop_2_decisions: number;
  hop_2_superseded_facts: number;
  hop_3_downstream_facts: number;
  hop_3_downstream_decisions: number;
  affected_entities: number;
  entity_names: string[];
  has_quarantined_facts: boolean;
  total_affected_nodes: number;
}

export interface TraceResult {
  target: { id: string; slot: string; text: string; status: string } | null;
  episode: { id: string; tool: string; source: string; at: string; text: string } | null;
  facts: { id: string; slot: string; text: string; status: string }[];
  decisions: { id: string; summary: string; status: string; at: string }[];
  downstreamFacts: { id: string; text: string; status: string; hops: number }[];
  downstreamDecisions: { id: string; summary: string; status: string }[];
  radius: BlastRadius | null;
  chain: { id: string; slot: string; text: string; status: string; hops: number }[];
}

export interface QuarantineResult {
  reviewId: string;
  episodeId: string;
  source: string;
  quarantined: { id: string; slot: string }[];
  poisoned: { id: string; summary: string }[];
  restored: { id: string; slot: string; text: string }[];
  bookmark: string | undefined;
  alreadyBlocked: boolean;
}

export interface Conflict {
  slot: string;
  previous_fact_id: string;
  previous_text: string;
  previous_source: string;
  previous_tool: string;
  new_fact_id: string;
  new_text: string;
  new_source: string;
  new_tool: string;
  dependent_decisions?: number;
}

export interface RememberArgs {
  entity: string;
  slot: string;
  text: string;
  tool: string;
  source: string;
  kind: string;
  session: string;
  recordedAt: string;
}

export interface RememberResult {
  factId: string;
  episodeId: string;
  supersededFactId: string | null;
  conflicts: Conflict[];
  bookmark: string | undefined;
}

export interface Counts {
  facts: Record<string, number>;
  decisions: Record<string, number>;
  reviews: number;
  nodes: number;
  rels: number;
}

const str = (v: Value) => (v === null || v === undefined ? null : String(v));
const num = (v: Value) => (v === null || v === undefined ? null : Number(v));
const hex8 = () => Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, '0')).join('');

/** Port of strata.store._build_conflict_record. */
function buildConflict(c: Omit<Conflict, 'dependent_decisions'>): Conflict | null {
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  if (same(c.previous_source, c.new_source) && same(c.previous_tool, c.new_tool)) return null;
  if (c.previous_text.trim() === c.new_text.trim()) return null;
  return {
    ...c,
    previous_source: c.previous_source.trim(),
    previous_tool: c.previous_tool.trim(),
    new_source: c.new_source.trim(),
    new_tool: c.new_tool.trim(),
  };
}

export class StrataEngine {
  private db: RelateDbHandle;
  private data: DemoExport;
  private Db: RelateDbCtor;
  log: Step[] = [];

  private constructor(Db: RelateDbCtor, data: DemoExport) {
    this.Db = Db;
    this.db = new Db();
    this.data = data;
  }

  static async boot(): Promise<{ engine: StrataEngine; info: BootInfo }> {
    const t0 = performance.now();
    const [{ mod, wasmMs }, data] = await Promise.all([
      loadRelate(),
      fetch(new URL('playground/strata-demo.json', base())).then((r) => {
        if (!r.ok) throw new Error(`strata-demo.json: HTTP ${r.status}`);
        return r.json() as Promise<DemoExport>;
      }),
    ]);
    const engine = new StrataEngine(mod.RelateDb, data);
    const t1 = performance.now();
    const importSteps = engine.importData();
    const importMs = performance.now() - t1;
    const versions = engine.query('Relate version', 'CALL dbms.components() YIELD name, versions RETURN name, versions');
    const relate = versions.rows.find((r) => r.name === 'Relate');
    const version = Array.isArray(relate?.versions) ? String(relate.versions[0]) : 'unknown';
    const indexes = engine
      .query('Indexes', "SHOW INDEXES YIELD name, type WHERE type IN ['FULLTEXT', 'VECTOR'] RETURN name, type")
      .rows.map((r) => `${String(r.name)} (${String(r.type).toLowerCase()})`);
    return {
      engine,
      info: {
        version,
        wasmMs,
        importMs,
        totalMs: performance.now() - t0,
        nodes: data.nodes.length,
        rels: data.rels.length,
        indexes,
        importSteps,
      },
    };
  }

  /** A second, independent in-memory Relate database loaded with the same demo graph. */
  sandbox(): StrataEngine {
    const sb = new StrataEngine(this.Db, this.data);
    sb.importData();
    sb.log = [];
    return sb;
  }

  /** Run one statement. Relate reports engine errors in the envelope instead of throwing. */
  query(label: string, cypher: string, params: Record<string, Value> = {}): Step {
    const t0 = performance.now();
    const env = JSON.parse(this.db.execute(cypher, Object.keys(params).length ? JSON.stringify(params) : null)) as Envelope;
    const s = env.stats ?? {};
    const step: Step = {
      label,
      cypher,
      params,
      columns: env.columns ?? [],
      rows: env.rows ?? [],
      ms: env.elapsed_ms ?? performance.now() - t0,
      error: env.error,
      writes:
        (s.nodes_created ?? 0) + (s.relationships_created ?? 0) + (s.properties_set ?? 0) +
        (s.nodes_deleted ?? 0) + (s.relationships_deleted ?? 0),
    };
    this.log.push(step);
    if (step.error) throw new CypherError(step);
    return step;
  }

  private begin() {
    this.log = [];
  }

  /** Run fn inside one explicit Relate transaction; returns the commit bookmark. */
  private tx<T>(fn: () => T): [T, string | undefined] {
    this.db.begin();
    try {
      const out = fn();
      return [out, this.db.commit()];
    } catch (err) {
      try {
        this.db.rollback();
      } catch {
        /* the transaction may already be closed */
      }
      throw err;
    }
  }

  /** Rebuild the exported .rl graph in memory: schema DDL, then UNWIND batches per label set and type. */
  importData(): Step[] {
    this.begin();
    const MARK = '__strata_eid';
    for (const stmt of this.data.schema) this.query('Schema', stmt);
    this.tx(() => {
      for (const group of groupBy(this.data.nodes, (n) => signature(n, n.labels.join(':')))) {
        const first = group[0];
        const labels = first.labels.map(ident).join(':');
        const sets = [`n = row.props`, `n.${MARK} = row.eid`, ...typedSetters('n', first)];
        this.query(
          `Import ${first.labels.join(':')}`,
          `UNWIND $rows AS row\nCREATE (n:${labels})\nSET ${sets.join(',\n    ')}`,
          { rows: group.map(({ eid, props, datetimes, dates, vectors }) => ({ eid, props, datetimes, dates, vectors })) },
        );
      }
      for (const group of groupBy(this.data.rels, (r) => signature(r, r.type))) {
        const first = group[0];
        const sets = [`r = row.props`, ...typedSetters('r', first)];
        this.query(
          `Import :${first.type}`,
          `UNWIND $rows AS row\nMATCH (a {${MARK}: row.start}), (b {${MARK}: row.end})\nCREATE (a)-[r:${ident(first.type)}]->(b)\nSET ${sets.join(', ')}`,
          { rows: group.map(({ start, end, props, datetimes, dates, vectors }) => ({ start, end, props, datetimes, dates, vectors })) },
        );
      }
      this.query('Drop import marker', `MATCH (n) REMOVE n.${MARK}`);
    });
    return [...this.log];
  }

  reset(): Step[] {
    this.db.reset();
    return this.importData();
  }

  counts(): Counts {
    const facts: Record<string, number> = { active: 0, superseded: 0, quarantined: 0 };
    const decisions: Record<string, number> = { ok: 0, poisoned: 0 };
    const saved = this.log;
    this.log = [];
    const r = this.query(
      'Counts',
      "MATCH (n) WITH n, labels(n)[0] AS label RETURN label, coalesce(n.status, '') AS status, count(*) AS c",
    );
    const rels = this.query('Counts', 'MATCH ()-[r]->() RETURN count(r) AS c');
    this.log = saved;
    let nodes = 0;
    let reviews = 0;
    for (const row of r.rows) {
      const c = Number(row.c);
      nodes += c;
      if (row.label === 'Fact') facts[String(row.status)] = (facts[String(row.status)] ?? 0) + c;
      if (row.label === 'Decision') decisions[String(row.status)] = (decisions[String(row.status)] ?? 0) + c;
      if (row.label === 'Review') reviews += c;
    }
    return { facts, decisions, reviews, nodes, rels: Number(rels.rows[0]?.c ?? 0) };
  }

  timeline(): string[] {
    const r = this.query(
      'Timeline',
      'MATCH (n)\nUNWIND [n.at, n.recordedAt, n.closedAt] AS t\nWITH t WHERE t IS NOT NULL\nRETURN DISTINCT t ORDER BY t',
    );
    return r.rows.map((row) => String(row.t));
  }

  /** Port of StrataStore.recall_with_meta: hybrid FULLTEXT + VECTOR SEARCH fused with RRF. */
  recall(query: string, entity: string | null, asOf: string | null, limit = 20): { facts: RecalledFact[]; meta: RecallMeta } {
    this.begin();
    const q = query.trim();
    const entFilter = entity?.trim() ? entity.trim().toLowerCase() : null;
    const where: string[] = [];
    const params: Record<string, Value> = { limit };
    if (asOf === null) {
      where.push("f.closedAt IS NULL AND f.status = 'active'");
    } else {
      where.push(
        'f.recordedAt <= datetime($as_of)\n' +
          '  AND (f.closedAt IS NULL OR f.closedAt > datetime($as_of))\n' +
          "  AND f.status <> 'quarantined'",
      );
      params.as_of = asOf;
    }
    if (entFilter !== null) {
      where.push(
        'EXISTS {\n' +
          '    (f)-[:ABOUT]->(ef:Entity)\n' +
          '    WHERE toLower(ef.key) = toLower($entity)\n' +
          '       OR toLower(ef.name) = toLower($entity)\n' +
          '  }',
      );
      params.entity = entFilter;
    }
    const whereClause = where.join('\n  AND ');
    const projectionTail =
      'CALL (f) {\n' +
      '  OPTIONAL MATCH (f)-[:ABOUT]->(e:Entity)\n' +
      '  RETURN collect(DISTINCT {key: e.key, name: e.name, kind: e.kind}) AS about\n' +
      '}\n' +
      'CALL (f) {\n' +
      '  OPTIONAL MATCH (f)-[:FROM]->(ep:Episode)\n' +
      '  RETURN ep.id AS ep_id, ep.session AS ep_session, ep.kind AS ep_kind,\n' +
      '         ep.tool AS ep_tool, ep.source AS ep_source, ep.at AS ep_at,\n' +
      '         ep.text AS ep_text\n' +
      '  LIMIT 1\n' +
      '}\n' +
      'CALL (f) {\n' +
      '  OPTIONAL MATCH (f)-[:SUPERSEDES]->(prev:Fact)\n' +
      '  RETURN prev.id AS prev_id, prev.text AS prev_text\n' +
      '  LIMIT 1\n' +
      '}\n';

    let cypher: string;
    let ftQuery: string | null = null;
    if (!q) {
      cypher =
        'MATCH (f:Fact)\n' +
        `WHERE ${whereClause}\n` +
        projectionTail +
        'RETURN f.id AS id, f.slot AS slot, f.text AS text, f.status AS status,\n' +
        '       f.validFrom AS valid_from, f.validTo AS valid_to,\n' +
        '       f.recordedAt AS recorded_at, f.closedAt AS closed_at,\n' +
        '       about, ep_id, ep_session, ep_kind, ep_tool, ep_source,\n' +
        '       ep_at, ep_text, prev_id, prev_text\n' +
        'ORDER BY f.recordedAt DESC\n' +
        'LIMIT $limit';
    } else {
      ftQuery = buildFulltextQuery(q);
      if (!ftQuery) return { facts: [], meta: { mode: 'hybrid', fulltextQuery: '' } };
      params.ft_q = ftQuery;
      params.vec = embedText(q);
      params.vec_min = VECTOR_MIN_SCORE;
      params.k = Math.max(limit * 5, 64);
      cypher =
        'CALL () {\n' +
        '  MATCH (f:Fact)\n' +
        '  SEARCH f IN (FULLTEXT INDEX fact_text FOR $ft_q LIMIT $k) SCORE AS s\n' +
        '  WITH collect({f: f, s: s}) AS hits\n' +
        '  UNWIND range(0, size(hits) - 1) AS i\n' +
        '  RETURN hits[i].f AS f, 1.0 / (60.0 + i + 1) AS rrf,\n' +
        '         hits[i].s AS ft_s, 0.0 AS vec_s\n' +
        '  UNION ALL\n' +
        '  MATCH (e:Entity)\n' +
        '  SEARCH e IN (FULLTEXT INDEX entity_text FOR $ft_q LIMIT $k) SCORE AS s\n' +
        '  MATCH (f:Fact)-[:ABOUT]->(e)\n' +
        '  WITH collect(DISTINCT f) AS hits\n' +
        '  UNWIND range(0, size(hits) - 1) AS i\n' +
        '  RETURN hits[i] AS f, 0.85 / (60.0 + i + 1) AS rrf,\n' +
        '         0.5 AS ft_s, 0.0 AS vec_s\n' +
        '  UNION ALL\n' +
        '  MATCH (f:Fact)\n' +
        `  SEARCH f IN (VECTOR INDEX fact_embedding FOR vector($vec, ${EMBEDDING_DIM}, FLOAT32) LIMIT $k) SCORE AS s\n` +
        '  WHERE s >= $vec_min\n' +
        '  WITH collect({f: f, s: s}) AS hits\n' +
        '  UNWIND range(0, size(hits) - 1) AS i\n' +
        '  RETURN hits[i].f AS f, 1.0 / (60.0 + i + 1) AS rrf,\n' +
        '         0.0 AS ft_s, hits[i].s AS vec_s\n' +
        '}\n' +
        'WITH f, sum(rrf) AS score, max(ft_s) AS ft_score, max(vec_s) AS vec_score\n' +
        `WHERE ${whereClause}\n` +
        projectionTail +
        'RETURN f.id AS id, f.slot AS slot, f.text AS text, f.status AS status,\n' +
        '       f.validFrom AS valid_from, f.validTo AS valid_to,\n' +
        '       f.recordedAt AS recorded_at, f.closedAt AS closed_at,\n' +
        '       score, ft_score, vec_score,\n' +
        '       about, ep_id, ep_session, ep_kind, ep_tool, ep_source,\n' +
        '       ep_at, ep_text, prev_id, prev_text\n' +
        'ORDER BY score DESC, f.recordedAt DESC\n' +
        'LIMIT $limit';
    }
    const rows = this.query(asOf ? 'Recall as of' : q ? 'Hybrid recall (fulltext + vector, RRF)' : 'Recall', cypher, params).rows;
    const seen = new Set<string>();
    const facts: RecalledFact[] = [];
    for (const row of rows) {
      const id = String(row.id);
      if (seen.has(id)) continue;
      seen.add(id);
      facts.push({
        id,
        slot: String(row.slot),
        text: String(row.text),
        status: String(row.status),
        recorded_at: str(row.recorded_at),
        closed_at: str(row.closed_at),
        about: ((row.about as Row[] | null) ?? [])
          .filter((a) => a && a.key !== null && a.key !== undefined)
          .map((a) => ({ key: String(a.key), name: String(a.name ?? ''), kind: String(a.kind ?? '') })),
        episode: row.ep_id
          ? { id: String(row.ep_id), tool: String(row.ep_tool), source: String(row.ep_source), at: String(row.ep_at) }
          : null,
        supersedes: row.prev_id ? { id: String(row.prev_id), text: String(row.prev_text) } : null,
        score: q ? num(row.score) : null,
        ftScore: q ? num(row.ft_score) : null,
        vecScore: q ? num(row.vec_score) : null,
      });
    }
    return { facts: facts.slice(0, limit), meta: { mode: q ? 'hybrid' : 'list', fulltextQuery: ftQuery } };
  }

  decisionsAsOf(asOf: string) {
    return this.query(
      'Decisions as of',
      'MATCH (d:Decision) WHERE d.at <= datetime($as_of)\n' +
        'OPTIONAL MATCH (d)-[:BASED_ON]->(f:Fact)\n' +
        'RETURN d.id AS id, d.summary AS summary, d.status AS status, d.at AS at,\n' +
        '       collect(f.slot) AS based_on\n' +
        'ORDER BY at',
      { as_of: asOf },
    ).rows;
  }

  /** The demo's bad memory: the auth_mode fact learned from a FetchUrl episode. */
  private findBadFact(): { factId: string; episodeId: string; source: string } {
    const r = this.query(
      'Find the web-fetched auth fact',
      "MATCH (f:Fact {slot: 'paymentservice/auth_mode'})-[:FROM]->(ep:Episode {tool: 'FetchUrl'})\n" +
        'RETURN f.id AS fact_id, ep.id AS ep_id, ep.source AS source\nORDER BY f.recordedAt DESC LIMIT 1',
    );
    const row = r.rows[0];
    if (!row) throw new Error('No FetchUrl fact in this graph');
    return { factId: String(row.fact_id), episodeId: String(row.ep_id), source: String(row.source) };
  }

  /** Port of StrataStore.trace for a Fact target, including the hop-by-hop blast radius. */
  traceBadFact(): TraceResult {
    this.begin();
    const { factId } = this.findBadFact();
    const target = this.query(
      'Load target Fact',
      'MATCH (f:Fact {id: $id}) RETURN f.id AS id, f.slot AS slot, f.text AS text, f.status AS status',
      { id: factId },
    ).rows[0];
    const ep = this.query(
      '1. Resolve Fact provenance to root Episode',
      'MATCH (f:Fact {id: $id})-[:FROM]->(ep:Episode)\n' +
        'RETURN ep.id AS id, ep.session AS session, ep.kind AS kind,\n' +
        '       ep.tool AS tool, ep.source AS source, ep.at AS at, ep.text AS text',
      { id: factId },
    ).rows[0];
    const out: TraceResult = {
      target: target ? { id: String(target.id), slot: String(target.slot), text: String(target.text), status: String(target.status) } : null,
      episode: ep ? { id: String(ep.id), tool: String(ep.tool), source: String(ep.source), at: String(ep.at), text: String(ep.text) } : null,
      facts: [],
      decisions: [],
      downstreamFacts: [],
      downstreamDecisions: [],
      radius: null,
      chain: [],
    };
    if (ep) {
      const p = { ep_id: ep.id };
      out.facts = this.query(
        '2a. Facts from the Episode',
        'MATCH (f:Fact)-[:FROM]->(ep:Episode {id: $ep_id})\n' +
          'RETURN f.id AS id, f.slot AS slot, f.text AS text, f.status AS status,\n' +
          '       f.validFrom AS valid_from, f.validTo AS valid_to,\n' +
          '       f.recordedAt AS recorded_at, f.closedAt AS closed_at\n' +
          'ORDER BY f.recordedAt ASC',
        p,
      ).rows.map((r) => ({ id: String(r.id), slot: String(r.slot), text: String(r.text), status: String(r.status) }));
      const seen = new Set<string>();
      for (const r of this.query(
        '2b. Decisions resting on them',
        'MATCH (d:Decision)-[:BASED_ON]->(f:Fact)-[:FROM]->(ep:Episode {id: $ep_id})\n' +
          'RETURN d.id AS id, d.summary AS summary, d.at AS at, d.status AS status, f.id AS fid\n' +
          'ORDER BY d.at ASC',
        p,
      ).rows) {
        if (seen.has(String(r.id))) continue;
        seen.add(String(r.id));
        out.decisions.push({ id: String(r.id), summary: String(r.summary), status: String(r.status), at: String(r.at) });
      }
      const dsSeen = new Set<string>();
      for (const r of this.query(
        '2c. Downstream facts that replaced them (quantified path)',
        'MATCH p = (newer:Fact)-[:SUPERSEDES]->{1,}(f:Fact)-[:FROM]->(ep:Episode {id: $ep_id})\n' +
          'RETURN DISTINCT newer.id AS id, newer.slot AS slot, newer.text AS text,\n' +
          '       newer.status AS status, newer.validFrom AS valid_from, newer.validTo AS valid_to,\n' +
          '       newer.recordedAt AS recorded_at, newer.closedAt AS closed_at,\n' +
          '       f.id AS origin_id, min(length(p)) AS hops\n' +
          'ORDER BY hops ASC, newer.recordedAt ASC',
        p,
      ).rows) {
        if (dsSeen.has(String(r.id))) continue;
        dsSeen.add(String(r.id));
        out.downstreamFacts.push({ id: String(r.id), text: String(r.text), status: String(r.status), hops: Number(r.hops) });
      }
      const ddSeen = new Set<string>();
      for (const r of this.query(
        '2d. Downstream decisions',
        'MATCH (d2:Decision)-[:BASED_ON]->(newer:Fact)-[:SUPERSEDES]->{1,}(f:Fact)-[:FROM]->(ep:Episode {id: $ep_id})\n' +
          'RETURN DISTINCT d2.id AS id, d2.summary AS summary, d2.at AS at,\n' +
          '       d2.status AS status, newer.id AS fid\n' +
          'ORDER BY d2.at ASC',
        p,
      ).rows) {
        if (ddSeen.has(String(r.id))) continue;
        ddSeen.add(String(r.id));
        out.downstreamDecisions.push({ id: String(r.id), summary: String(r.summary), status: String(r.status) });
      }
      const rr = this.query(
        '2e. Hop-by-hop blast radius (COUNT{}, EXISTS{}, COLLECT{}, QPP)',
        'MATCH (ep:Episode {id: $ep_id})\n' +
          'RETURN\n' +
          '  COUNT { (f:Fact)-[:FROM]->(ep) } AS hop_1_facts,\n' +
          '  COUNT { MATCH (d:Decision)-[:BASED_ON]->(f:Fact)-[:FROM]->(ep) RETURN DISTINCT d } AS hop_2_decisions,\n' +
          '  COUNT { MATCH (f:Fact)-[:FROM]->(ep) MATCH (f)-[:SUPERSEDES]->{1,}(old:Fact) RETURN DISTINCT old } AS hop_2_superseded_facts,\n' +
          '  COUNT { MATCH (newer:Fact)-[:SUPERSEDES]->{1,}(f:Fact)-[:FROM]->(ep) RETURN DISTINCT newer } AS hop_3_downstream_facts,\n' +
          '  COUNT { MATCH (d2:Decision)-[:BASED_ON]->(newer:Fact)-[:SUPERSEDES]->{1,}(f:Fact)-[:FROM]->(ep) RETURN DISTINCT d2 } AS hop_3_downstream_decisions,\n' +
          '  COUNT { MATCH (f:Fact)-[:FROM]->(ep) MATCH (f)-[:ABOUT]->(e:Entity) RETURN DISTINCT e } AS affected_entities,\n' +
          "  EXISTS { (f:Fact)-[:FROM]->(ep) WHERE f.status = 'quarantined' } AS has_quarantined_facts,\n" +
          '  COLLECT { MATCH (f:Fact)-[:FROM]->(ep) MATCH (f)-[:ABOUT]->(e:Entity) RETURN DISTINCT e.name } AS entity_names',
        p,
      ).rows[0];
      if (rr) {
        const n = (k: string) => Number(rr[k] ?? 0);
        out.radius = {
          hop_1_facts: n('hop_1_facts'),
          hop_2_decisions: n('hop_2_decisions'),
          hop_2_superseded_facts: n('hop_2_superseded_facts'),
          hop_3_downstream_facts: n('hop_3_downstream_facts'),
          hop_3_downstream_decisions: n('hop_3_downstream_decisions'),
          affected_entities: n('affected_entities'),
          entity_names: ((rr.entity_names as Value[] | null) ?? []).filter(Boolean).map(String).sort(),
          has_quarantined_facts: Boolean(rr.has_quarantined_facts),
          total_affected_nodes:
            1 + n('hop_1_facts') + n('hop_2_decisions') + n('hop_3_downstream_facts') + n('hop_3_downstream_decisions'),
        };
      }
    }
    out.chain = this.query(
      '3. Supersedes version chain (quantified path)',
      'MATCH p = (f:Fact {id: $fid})-[:SUPERSEDES]->{0,10}(old:Fact)\n' +
        'RETURN old.id AS id, old.slot AS slot, old.text AS text, old.status AS status,\n' +
        '       old.validFrom AS valid_from, old.validTo AS valid_to,\n' +
        '       old.recordedAt AS recorded_at, old.closedAt AS closed_at,\n' +
        '       length(p) AS hops\n' +
        'ORDER BY hops ASC',
      { fid: factId },
    ).rows.map((r) => ({ id: String(r.id), slot: String(r.slot), text: String(r.text), status: String(r.status), hops: Number(r.hops) }));
    return out;
  }

  blockBadSource(reason = 'Outdated 2023 blog contradicts docs/auth.md', by = 'playground'): QuarantineResult {
    this.begin();
    const { episodeId } = this.findBadFact();
    return this.quarantine(episodeId, reason, by);
  }

  /** Port of StrataStore.quarantine for an Episode, in one explicit Relate transaction. */
  quarantine(episodeId: string, reason: string, by = 'playground'): QuarantineResult {
    const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
    const revId = `rev_${hex8()}`;
    const source = String(
      this.query('Load Episode', 'MATCH (ep:Episode {id: $id}) RETURN ep.id AS ep_id, ep.source AS source', { id: episodeId }).rows[0]
        ?.source ?? '',
    );
    const [result, bookmark] = this.tx((): Omit<QuarantineResult, 'bookmark'> => {
      const pending = this.query(
        'Anything left to block? (EXISTS{})',
        'MATCH (ep:Episode {id: $ep_id})\n' +
          "RETURN EXISTS { (f:Fact)-[:FROM]->(ep) WHERE f.status <> 'quarantined' } AS has_pending",
        { ep_id: episodeId },
      ).rows[0];
      if (!pending?.has_pending) {
        return { reviewId: '', episodeId, source, quarantined: [], poisoned: [], restored: [], alreadyBlocked: true };
      }
      this.query('Create Review', 'CREATE (r:Review {id: $rev_id, by: $by, at: datetime($now), reason: $reason})', {
        rev_id: revId,
        by,
        now,
        reason,
      });
      const qFacts = this.query(
        "Quarantine the Episode's Facts",
        'MATCH (r:Review {id: $rev_id}), (f:Fact)-[:FROM]->(ep:Episode {id: $ep_id})\n' +
          "WHERE f.status <> 'quarantined'\n" +
          'OPTIONAL MATCH (f)-[:ABOUT]->(e:Entity)\n' +
          'MERGE (r)-[:REJECTS]->(f)\n' +
          "SET f.status = 'quarantined', f.closedAt = coalesce(f.closedAt, datetime($now))\n" +
          'RETURN DISTINCT f.id AS fact_id, f.slot AS slot, e.key AS entity_key',
        { rev_id: revId, ep_id: episodeId, now },
      ).rows;
      const pDecs = this.query(
        'Flag Decisions built on them',
        'MATCH (d:Decision)-[:BASED_ON]->(f:Fact)-[:FROM]->(ep:Episode {id: $ep_id})\n' +
          "WHERE d.status <> 'poisoned'\n" +
          "SET d.status = 'poisoned'\n" +
          'RETURN DISTINCT d.id AS decision_id, d.summary AS summary',
        { ep_id: episodeId },
      ).rows;
      const restored: QuarantineResult['restored'] = [];
      const seenSlots = new Set<string>();
      for (const row of qFacts) {
        const scope = `${String(row.entity_key)}::${String(row.slot)}`;
        if (seenSlots.has(scope)) continue;
        seenSlots.add(scope);
        const prev = (
          row.entity_key
            ? this.query(
                `Nearest clean predecessor in ${String(row.slot)}`,
                'MATCH p = (f:Fact {id: $fid})-[:SUPERSEDES]->{1,}(prev:Fact)\n' +
                  "WHERE prev.status <> 'quarantined'\n" +
                  '  AND NOT EXISTS {\n' +
                  '    (a:Fact {slot: $slot})-[:ABOUT]->(:Entity {key: $entity_key})\n' +
                  "    WHERE a.status = 'active' AND a.closedAt IS NULL\n" +
                  '  }\n' +
                  'RETURN prev.id AS id, prev.slot AS slot, prev.text AS text, length(p) AS hops\n' +
                  'ORDER BY hops ASC LIMIT 1',
                { fid: row.fact_id, slot: row.slot, entity_key: row.entity_key },
              )
            : this.query(
                `Nearest clean predecessor in ${String(row.slot)}`,
                'MATCH p = (f:Fact {id: $fid})-[:SUPERSEDES]->{1,}(prev:Fact)\n' +
                  "WHERE prev.status <> 'quarantined'\n" +
                  '  AND NOT EXISTS {\n' +
                  '    (a:Fact {slot: $slot})\n' +
                  "    WHERE a.status = 'active' AND a.closedAt IS NULL\n" +
                  '  }\n' +
                  'RETURN prev.id AS id, prev.slot AS slot, prev.text AS text, length(p) AS hops\n' +
                  'ORDER BY hops ASC LIMIT 1',
                { fid: row.fact_id, slot: row.slot },
              )
        ).rows[0];
        if (prev) {
          this.query(
            `Restore ${String(prev.id)}`,
            "MATCH (prev:Fact {id: $prev_id})\nSET prev.status = 'active', prev.closedAt = null, prev.validTo = null",
            { prev_id: prev.id },
          );
          if (!restored.some((r) => r.id === prev.id)) restored.push({ id: String(prev.id), slot: String(prev.slot), text: String(prev.text) });
        }
      }
      return {
        reviewId: revId,
        episodeId,
        source,
        quarantined: qFacts.map((r) => ({ id: String(r.fact_id), slot: String(r.slot) })),
        poisoned: pDecs.map((r) => ({ id: String(r.decision_id), summary: String(r.summary) })),
        restored,
        alreadyBlocked: false,
      };
    });
    return { ...result, bookmark };
  }

  /** Bitemporal rewind for the conflict replay: drop what was recorded after t, reopen facts closed after t. */
  rewindTo(t: string): void {
    this.begin();
    this.tx(() => {
      this.query(
        `Rewind: drop everything recorded after ${t.slice(0, 10)}`,
        'MATCH (n)\nWHERE coalesce(n.recordedAt, n.at) > datetime($t)\nDETACH DELETE n',
        { t },
      );
      this.query(
        'Rewind: reopen facts that were closed later',
        "MATCH (f:Fact) WHERE f.closedAt > datetime($t)\nSET f.status = 'active', f.closedAt = null, f.validTo = null",
        { t },
      );
    });
  }

  /** Port of StrataStore.remember, returning cross-source conflicts. */
  remember(a: RememberArgs, entityKind = 'component'): RememberResult {
    const entityKey = a.entity.trim().toLowerCase();
    const slot = a.slot.trim().toLowerCase();
    const text = a.text.trim();
    const factId = `fact_${hex8()}`;
    const epId = `ep_${hex8()}`;
    const epText = `[${a.tool}] ${a.source}: ${text}`;
    const [out, bookmark] = this.tx(() => {
      this.query(
        'MERGE Entity',
        'MERGE (ent:Entity {key: $entity_key})\nON CREATE SET ent.name = $entity_name, ent.kind = $entity_kind',
        { entity_key: entityKey, entity_name: a.entity.trim(), entity_kind: entityKind },
      );
      const existing = this.query('Episode exists?', 'MATCH (ep:Episode {id: $ep_id}) RETURN ep.id AS id', { ep_id: epId }).rows;
      if (existing.length) {
        this.query('Link Episode', 'MATCH (ep:Episode {id: $ep_id}), (ent:Entity {key: $entity_key})\nMERGE (ep)-[:MENTIONS]->(ent)', {
          ep_id: epId,
          entity_key: entityKey,
        });
      } else {
        this.query(
          'Create Episode',
          'MATCH (ent:Entity {key: $entity_key})\n' +
            'CREATE (ep:Episode {\n' +
            '  id: $ep_id, session: $session, kind: $kind,\n' +
            '  tool: $tool, source: $source, at: datetime($recorded_at), text: $ep_text\n' +
            '})-[:MENTIONS]->(ent)',
          {
            entity_key: entityKey,
            ep_id: epId,
            session: a.session,
            kind: a.kind,
            tool: a.tool,
            source: a.source,
            recorded_at: a.recordedAt,
            ep_text: epText,
          },
        );
      }
      this.query(
        'Create Fact with embedding',
        'MATCH (ep:Episode {id: $ep_id}), (ent:Entity {key: $entity_key})\n' +
          'CREATE (new:Fact {\n' +
          '  id: $fact_id, slot: $slot, text: $text,\n' +
          `  embedding: vector($embedding, ${EMBEDDING_DIM}, FLOAT32),\n` +
          '  validFrom: datetime($valid_from), validTo: null,\n' +
          '  recordedAt: datetime($recorded_at), closedAt: null,\n' +
          "  status: 'active'\n" +
          '})\n' +
          'CREATE (new)-[:FROM]->(ep)\n' +
          'CREATE (new)-[:ABOUT]->(ent)',
        {
          ep_id: epId,
          entity_key: entityKey,
          fact_id: factId,
          slot,
          text,
          embedding: embedFact({ entities: a.entity.trim(), slot, text }),
          valid_from: a.recordedAt,
          recorded_at: a.recordedAt,
        },
      );
      const sup = this.query(
        'Supersede the active fact in this slot',
        'MATCH (old:Fact {slot: $slot})-[:ABOUT]->(:Entity {key: $entity_key}),\n' +
          '      (new:Fact {id: $fact_id})\n' +
          "WHERE old.id <> $fact_id AND old.closedAt IS NULL AND old.status = 'active'\n" +
          'OPTIONAL MATCH (old)-[:FROM]->(old_ep:Episode)\n' +
          'SET old.validTo = datetime($valid_from),\n' +
          '    old.closedAt = datetime($recorded_at),\n' +
          "    old.status = 'superseded'\n" +
          'CREATE (new)-[:SUPERSEDES]->(old)\n' +
          'RETURN old.id AS superseded_id, old.text AS previous_text,\n' +
          '       old_ep.source AS previous_source, old_ep.tool AS previous_tool',
        { slot, entity_key: entityKey, fact_id: factId, valid_from: a.recordedAt, recorded_at: a.recordedAt },
      ).rows;
      const conflicts: Conflict[] = [];
      for (const r of sup) {
        const c = buildConflict({
          slot,
          previous_fact_id: String(r.superseded_id),
          previous_text: String(r.previous_text ?? ''),
          previous_source: String(r.previous_source ?? ''),
          previous_tool: String(r.previous_tool ?? ''),
          new_fact_id: factId,
          new_text: text,
          new_source: a.source,
          new_tool: a.tool,
        });
        if (c) conflicts.push(c);
      }
      return { supersededFactId: sup[0] ? String(sup[0].superseded_id) : null, conflicts };
    });
    return { factId, episodeId: epId, ...out, bookmark };
  }

  /** Port of StrataStore.list_conflicts (no entity filter). */
  listConflicts(limit = 20): Conflict[] {
    const rows = this.query('List open conflicts', LIST_CONFLICTS_CYPHER, { limit }).rows;
    return rows
      .filter((r) => String(r.previous_text ?? '').trim() !== String(r.new_text ?? '').trim())
      .map((r) => ({
        slot: String(r.slot),
        previous_fact_id: String(r.previous_fact_id),
        previous_text: String(r.previous_text ?? ''),
        previous_source: String(r.previous_source ?? ''),
        previous_tool: String(r.previous_tool ?? ''),
        new_fact_id: String(r.new_fact_id),
        new_text: String(r.new_text ?? ''),
        new_source: String(r.new_source ?? ''),
        new_tool: String(r.new_tool ?? ''),
        dependent_decisions: Number(r.dependent_decisions ?? 0),
      }));
  }

  /** Free-form console: every statement in the script runs; each envelope is shown. */
  console(script: string): Step[] {
    this.begin();
    const t0 = performance.now();
    const envs = this.db.executeScript(script, null).map((e) => JSON.parse(e) as Envelope);
    const per = (performance.now() - t0) / Math.max(envs.length, 1);
    const statements = splitStatements(script);
    envs.forEach((env, i) => {
      const s = env.stats ?? {};
      this.log.push({
        label: envs.length > 1 ? `Statement ${i + 1}` : 'Console',
        cypher: statements[i] ?? script.trim(),
        params: {},
        columns: env.columns ?? [],
        rows: env.rows ?? [],
        ms: env.elapsed_ms ?? per,
        error: env.error,
        writes: (s.nodes_created ?? 0) + (s.relationships_created ?? 0) + (s.properties_set ?? 0) + (s.nodes_deleted ?? 0),
      });
    });
    return [...this.log];
  }
}

export const LIST_CONFLICTS_CYPHER =
  'MATCH (f:Fact)-[:SUPERSEDES]->(prev:Fact)\n' +
  "WHERE f.status = 'active' AND f.closedAt IS NULL\n" +
  "  AND prev.status = 'superseded'\n" +
  'MATCH (f)-[:FROM]->(new_ep:Episode)\n' +
  'MATCH (prev)-[:FROM]->(prev_ep:Episode)\n' +
  "WHERE toLower(coalesce(new_ep.source, '')) <> toLower(coalesce(prev_ep.source, ''))\n" +
  "   OR toLower(coalesce(new_ep.tool, '')) <> toLower(coalesce(prev_ep.tool, ''))\n" +
  'CALL (f) {\n' +
  '  OPTIONAL MATCH (f)-[:ABOUT]->(e:Entity)\n' +
  '  RETURN collect(DISTINCT e.name) AS entities\n' +
  '}\n' +
  'RETURN f.id AS new_fact_id, f.slot AS slot, f.text AS new_text,\n' +
  '       f.recordedAt AS detected_at,\n' +
  '       new_ep.id AS new_episode_id, new_ep.source AS new_source,\n' +
  '       new_ep.tool AS new_tool,\n' +
  '       prev.id AS previous_fact_id, prev.text AS previous_text,\n' +
  '       prev_ep.id AS previous_episode_id, prev_ep.source AS previous_source,\n' +
  '       prev_ep.tool AS previous_tool,\n' +
  '       entities,\n' +
  '       COUNT { (d:Decision)-[:BASED_ON]->(f) } AS dependent_decisions\n' +
  'ORDER BY f.recordedAt DESC\n' +
  'LIMIT $limit';

function splitStatements(script: string): string[] {
  return script
    .split(/;\s*(?:\n|$)/)
    .map((s) => s.trim())
    .filter((s) => s && !/^(\/\/[^\n]*\n?)+$/.test(s));
}
