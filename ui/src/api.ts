export type NodeKind = 'Entity' | 'Episode' | 'Fact' | 'Decision' | 'Review';
export type NodeStatus = 'active' | 'superseded' | 'quarantined' | 'ok' | 'poisoned' | null;
export type EdgeType = 'MENTIONS' | 'FROM' | 'ABOUT' | 'SUPERSEDES' | 'BASED_ON' | 'REJECTS';
export type GraphMode = 'belief' | 'truth';

export interface GraphNode {
  id: string;
  kind: NodeKind;
  label: string;
  status: NodeStatus;
  stored_status: NodeStatus;
  at: string | null;
  properties: Record<string, string | null>;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  type: EdgeType;
}

export interface GraphCounts {
  entities: number;
  episodes: number;
  facts_active: number;
  facts_superseded: number;
  facts_quarantined: number;
  decisions_ok: number;
  decisions_poisoned: number;
  reviews: number;
}

export interface GraphResponse {
  mode: GraphMode;
  at: string | null;
  nodes: GraphNode[];
  edges: GraphEdge[];
  timeline: string[];
  min_at: string | null;
  max_at: string | null;
  counts: GraphCounts;
  cypher_used: string;
}

export interface RecallEntity {
  key: string;
  name: string;
  kind: string;
}

export interface RecallEpisode {
  id: string;
  session: string;
  kind: string;
  tool: string;
  source: string;
  at: string;
  text: string;
}

export interface RecallFact {
  id: string;
  slot: string;
  text: string;
  status: 'active' | 'superseded' | 'quarantined';
  valid_from: string;
  valid_to: string | null;
  recorded_at: string;
  closed_at: string | null;
  about: RecallEntity[];
  from_episode: RecallEpisode | null;
  supersedes: { id: string; text: string } | null;
}

export interface RecallResponse {
  facts: RecallFact[];
  as_of: string | null;
  count: number;
  cypher_used: string;
}

export interface TraceFact {
  id: string;
  slot: string;
  text: string;
  status: string;
  valid_from: string;
  valid_to: string | null;
  recorded_at: string;
  closed_at: string | null;
}

export interface TraceDecision {
  id: string;
  summary: string;
  at: string;
  status: string;
}

export interface TraceResponse {
  target_id: string;
  target_kind: 'Decision' | 'Fact' | 'Episode';
  root_episode: RecallEpisode | null;
  facts: TraceFact[];
  decisions: TraceDecision[];
  supersedes_chain: TraceFact[];
  highlighted_node_ids: string[];
  highlighted_edge_pairs: Array<{ source: string; target: string; type: EdgeType }>;
  cypher_used: string;
}

export interface QuarantineResponse {
  review_id: string;
  episode_id: string;
  quarantined_facts: string[];
  poisoned_decisions: string[];
  restored_facts: string[];
  cypher_used: string;
}

export interface HealthResponse {
  status: string;
  db_path: string;
  version: string;
  available_stores?: string[];
}

export interface OpenStoreResponse {
  status: string;
  db_path: string;
  previous_db_path: string;
  switched: boolean;
  available_stores: string[];
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (!response.ok) {
    let detail = `Request failed (${response.status})`;
    try {
      const body = (await response.json()) as { detail?: string };
      if (body?.detail) {
        detail = body.detail;
      }
    } catch {
      // keep status fallback
    }
    throw new Error(detail);
  }
  return (await response.json()) as T;
}

export function fetchHealth(signal?: AbortSignal): Promise<HealthResponse> {
  return requestJson<HealthResponse>('/api/health', { signal });
}

export function openStore(dbPath: string): Promise<OpenStoreResponse> {
  return requestJson<OpenStoreResponse>('/api/open', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ db_path: dbPath }),
  });
}

export function fetchGraph(
  params: { at?: string | null; mode: GraphMode },
  signal?: AbortSignal,
): Promise<GraphResponse> {
  const qs = new URLSearchParams();
  qs.set('mode', params.mode);
  if (params.at) {
    qs.set('at', params.at);
  }
  return requestJson<GraphResponse>(`/api/graph?${qs.toString()}`, { signal });
}

export function fetchTrace(nodeId: string, signal?: AbortSignal): Promise<TraceResponse> {
  return requestJson<TraceResponse>(`/api/trace/${encodeURIComponent(nodeId)}`, { signal });
}

export function fetchRecall(
  params?: { q?: string; entity?: string; as_of?: string; limit?: number },
  signal?: AbortSignal,
): Promise<RecallResponse> {
  const qs = new URLSearchParams();
  if (params?.q) qs.set('q', params.q);
  if (params?.entity) qs.set('entity', params.entity);
  if (params?.as_of) qs.set('as_of', params.as_of);
  if (params?.limit) qs.set('limit', String(params.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return requestJson<RecallResponse>(`/api/recall${suffix}`, { signal });
}

export function postQuarantine(payload: {
  target_id: string;
  reason: string;
  by?: string;
}): Promise<QuarantineResponse> {
  return requestJson<QuarantineResponse>('/api/quarantine', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ by: 'human', ...payload }),
  });
}

export function postSeedDemo(): Promise<{ db_path: string; counts: GraphResponse['counts'] }> {
  return requestJson<{ db_path: string; counts: GraphResponse['counts'] }>('/api/demo/seed', {
    method: 'POST',
  });
}

export function formatStoreLabel(dbPath: string | null | undefined): string {
  if (!dbPath) return 'No .rl store';
  const normalized = dbPath.replace(/\\/g, '/');
  const parts = normalized.split('/').filter(Boolean);
  if (parts.length >= 2) {
    const parent = parts[parts.length - 2];
    const file = parts[parts.length - 1];
    if (parent === 'demo') {
      return `${parent}/${file}`;
    }
    return file;
  }
  return parts[0] ?? dbPath;
}

export function formatUtcTimestamp(iso: string | null | undefined): string {
  if (!iso) return 'Live';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const month = date.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
  const day = String(date.getUTCDate()).padStart(2, '0');
  const hours = String(date.getUTCHours()).padStart(2, '0');
  const minutes = String(date.getUTCMinutes()).padStart(2, '0');
  return `${month} ${day} ${hours}:${minutes} UTC`;
}

export function formatShortTick(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const month = date.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
  const day = String(date.getUTCDate()).padStart(2, '0');
  const hours = String(date.getUTCHours()).padStart(2, '0');
  const minutes = String(date.getUTCMinutes()).padStart(2, '0');
  return `${month} ${day} ${hours}:${minutes}`;
}
