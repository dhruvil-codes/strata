import type { EdgeType, GraphMode, GraphNode, NodeKind, NodeStatus } from '@/api';

export function baseKindLabel(kind: NodeKind): string {
  switch (kind) {
    case 'Entity':
      return 'Component';
    case 'Episode':
      return 'Source';
    case 'Fact':
      return 'Memory';
    case 'Decision':
      return 'Decision';
    case 'Review':
      return 'Undo record';
  }
}

export function kindLabel(kind: NodeKind, status?: NodeStatus | string | null): string {
  switch (kind) {
    case 'Entity':
      return 'Component';
    case 'Episode':
      return 'Source';
    case 'Fact':
      if (status === 'quarantined') return 'Blocked';
      if (status === 'superseded') return 'Replaced';
      return 'Active';
    case 'Decision':
      if (status === 'poisoned' || status === 'quarantined') return 'Needs review';
      return 'Decision';
    case 'Review':
      return 'Undo record';
  }
}

export function statusBadge(
  status: NodeStatus | string | null,
  kind?: NodeKind,
): {
  kind: 'ok' | 'warn' | 'fail' | 'idle';
  label: string;
} {
  switch (status) {
    case 'active':
      return { kind: 'ok', label: 'Active' };
    case 'ok':
      return { kind: 'ok', label: kind === 'Decision' ? 'Decision' : 'Active' };
    case 'superseded':
      return { kind: 'idle', label: 'Replaced' };
    case 'quarantined':
      return { kind: 'fail', label: 'Blocked' };
    case 'poisoned':
      return { kind: 'fail', label: 'Needs review' };
    default:
      return { kind: 'idle', label: kind ? baseKindLabel(kind) : 'Recorded' };
  }
}

export function tagVariantForStatus(
  status: NodeStatus | string | null,
): 'ok' | 'warn' | 'fail' | 'neutral' {
  switch (status) {
    case 'active':
    case 'ok':
      return 'ok';
    case 'quarantined':
    case 'poisoned':
      return 'fail';
    default:
      return 'neutral';
  }
}

export function edgeLabel(type: EdgeType): string {
  switch (type) {
    case 'ABOUT':
      return 'About';
    case 'FROM':
      return 'From';
    case 'SUPERSEDES':
      return 'Replaced';
    case 'BASED_ON':
      return 'Used';
    case 'REJECTS':
      return 'Blocked';
    case 'MENTIONS':
      return 'Mentions';
  }
}

export function modeLabel(mode: GraphMode): string {
  return mode === 'belief' ? 'What agent thought' : 'What was actually true';
}

export function formatNodeHeadline(node: GraphNode): string {
  switch (node.kind) {
    case 'Fact':
      return node.properties.text || node.properties.slot || node.label;
    case 'Decision':
      return node.properties.summary || node.label;
    case 'Entity':
      return node.properties.name || node.label;
    case 'Episode':
      return node.properties.source || node.properties.tool || node.label;
    case 'Review':
      return node.properties.reason || node.label;
  }
}

export function formatPropertyLabel(key: string): string {
  switch (key) {
    case 'at':
      return 'Recorded';
    case 'validFrom':
      return 'Valid from';
    case 'validTo':
      return 'Valid until';
    case 'recordedAt':
      return 'Saved at';
    case 'closedAt':
      return 'Closed at';
    case 'entityKey':
      return 'Component';
    case 'by':
      return 'Reviewed by';
    default:
      return key.charAt(0).toUpperCase() + key.slice(1);
  }
}
