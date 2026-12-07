import { useEffect, useMemo, useState } from 'react';
import {
  formatUtcTimestamp,
  type GraphEdge,
  type GraphNode,
  type NodeStatus,
  type QuarantineResponse,
  type TraceResponse,
} from '@/api';
import { Branch, Icon, WarningAlt } from '@/components/sodium/icon';
import { Alert, AlertDescription, AlertTitle } from '@/components/sodium/ui/alert';
import { Button } from '@/components/sodium/ui/button';
import { CopyButton } from '@/components/sodium/ui/copy-button';
import { DataList, DataListItem, DataListLabel, DataListValue } from '@/components/sodium/ui/data-list';
import { Empty, EmptyDescription, EmptyHeader, EmptyIcon, EmptyTitle } from '@/components/sodium/ui/empty-state';
import { Field, FieldDescription, FieldLabel } from '@/components/sodium/ui/field';
import { Frame, FrameBody, FrameHeader, FrameStatus, FrameTitle, FrameValue } from '@/components/sodium/ui/frame';
import { Input } from '@/components/sodium/ui/input';
import { Item, ItemContent, ItemDescription, ItemGroup, ItemLink, ItemMeta, ItemTitle } from '@/components/sodium/ui/item';
import { Status } from '@/components/sodium/ui/status';
import { Tag } from '@/components/sodium/ui/tag';

interface InspectorProps {
  selectedNode: GraphNode | null;
  allNodes: GraphNode[];
  allEdges: GraphEdge[];
  trace: TraceResponse | null;
  traceLoading: boolean;
  quarantineResult: QuarantineResponse | null;
  quarantinePending: boolean;
  quarantineError: string | null;
  onSelectNode: (nodeId: string) => void;
  onQuarantine: (targetId: string, reason: string) => Promise<void>;
}

function statusToSodium(status: NodeStatus | string | null): {
  kind: 'ok' | 'warn' | 'fail' | 'idle';
  label: string;
} {
  switch (status) {
    case 'active':
      return { kind: 'ok', label: 'Active' };
    case 'ok':
      return { kind: 'ok', label: 'Valid' };
    case 'superseded':
      return { kind: 'idle', label: 'Superseded' };
    case 'quarantined':
      return { kind: 'fail', label: 'Quarantined' };
    case 'poisoned':
      return { kind: 'fail', label: 'Poisoned' };
    default:
      return { kind: 'idle', label: 'Recorded' };
  }
}

function tagVariantForStatus(status: NodeStatus | string | null): 'ok' | 'warn' | 'fail' | 'neutral' {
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

export function Inspector({
  selectedNode,
  allNodes,
  allEdges,
  trace,
  traceLoading,
  quarantineResult,
  quarantinePending,
  quarantineError,
  onSelectNode,
  onQuarantine,
}: InspectorProps) {
  const defaultReason = useMemo(() => {
    const source = trace?.root_episode?.source || selectedNode?.properties.source;
    if (source) {
      return `Unverified or stale source (${source}); restore prior verified fact`;
    }
    return 'Incorrect memory from stale source; rollback to prior verified fact';
  }, [trace?.root_episode?.source, selectedNode?.properties.source]);

  const [reason, setReason] = useState(defaultReason);

  useEffect(() => {
    setReason(defaultReason);
  }, [defaultReason, selectedNode?.id]);

  const nodeMap = useMemo(() => new Map(allNodes.map((n) => [n.id, n])), [allNodes]);

  const quickPickNodes = useMemo(() => {
    const decisions = allNodes.filter((n) => n.kind === 'Decision');
    const facts = allNodes.filter((n) => n.kind === 'Fact');
    return [...decisions, ...facts].slice(0, 8);
  }, [allNodes]);

  const directBasedOnFacts = useMemo(() => {
    if (!selectedNode || selectedNode.kind !== 'Decision') return [];
    return allEdges
      .filter((e) => e.source === selectedNode.id && e.type === 'BASED_ON')
      .map((e) => nodeMap.get(e.target))
      .filter((n): n is GraphNode => Boolean(n));
  }, [selectedNode, allEdges, nodeMap]);

  const priorSupersededFact = useMemo(() => {
    if (!selectedNode || selectedNode.kind !== 'Fact') return null;
    if (trace && trace.supersedes_chain.length > 1) {
      const idx = trace.supersedes_chain.findIndex((f) => f.id === selectedNode.id);
      if (idx >= 0 && trace.supersedes_chain[idx + 1]) {
        return trace.supersedes_chain[idx + 1];
      }
      return trace.supersedes_chain[1];
    }
    const edge = allEdges.find((e) => e.source === selectedNode.id && e.type === 'SUPERSEDES');
    if (!edge) return null;
    const prev = nodeMap.get(edge.target);
    if (!prev) return null;
    return {
      id: prev.id,
      slot: prev.properties.slot ?? prev.label,
      text: prev.properties.text ?? prev.label,
      status: prev.status ?? 'superseded',
      valid_from: prev.properties.validFrom ?? '',
      valid_to: prev.properties.validTo ?? null,
      recorded_at: prev.properties.recordedAt ?? '',
      closed_at: prev.properties.closedAt ?? null,
    };
  }, [selectedNode, trace, allEdges, nodeMap]);

  const quarantineTargetId = useMemo(() => {
    if (!selectedNode) return null;
    if (selectedNode.kind === 'Episode') return selectedNode.id;
    if (selectedNode.kind === 'Fact') return trace?.root_episode?.id ?? selectedNode.id;
    if (selectedNode.kind === 'Decision') return trace?.root_episode?.id ?? directBasedOnFacts[0]?.id ?? null;
    return null;
  }, [selectedNode, trace?.root_episode?.id, directBasedOnFacts]);

  const canQuarantine = useMemo(() => {
    if (!selectedNode || !quarantineTargetId) return false;
    if (selectedNode.kind === 'Entity' || selectedNode.kind === 'Review') return false;
    if (selectedNode.stored_status === 'quarantined' || selectedNode.stored_status === 'poisoned') {
      return false;
    }
    if (trace && trace.facts.length > 0 && trace.facts.every((f) => f.status === 'quarantined')) {
      return false;
    }
    return true;
  }, [selectedNode, quarantineTargetId, trace]);

  if (!selectedNode) {
    return (
      <Frame variant="panel" aria-label="Node inspector">
        <FrameHeader>
          <FrameTitle>Inspector</FrameTitle>
          <FrameValue meta>{allNodes.length} nodes</FrameValue>
        </FrameHeader>
        <FrameBody padding="none" className="flex flex-col">
          <div className="p-inset">
            <Empty variant="plain" size="sm" reason="empty">
              <EmptyIcon icon={Branch} />
              <EmptyHeader>
                <EmptyTitle>Select a node to inspect provenance</EmptyTitle>
                <EmptyDescription>
                  Click any node in the graph or choose a decision or fact below to trace its lineage and rollback poisoned memories.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          </div>

          {quickPickNodes.length > 0 ? (
            <div className="rule-row">
              <div className="px-inset py-2">
                <p className="type-label-sm text-text-3">Recent decisions and facts</p>
              </div>
              <ItemGroup variant="plain">
                {quickPickNodes.map((node) => {
                  const st = statusToSodium(node.status);
                  return (
                    <Item key={node.id} size="sm">
                      <ItemContent>
                        <ItemTitle>
                          <ItemLink
                            href={`#node-${node.id}`}
                            onClick={(e) => {
                              e.preventDefault();
                              onSelectNode(node.id);
                            }}
                          >
                            {node.label}
                          </ItemLink>
                        </ItemTitle>
                        <ItemDescription>
                          {node.kind} / {st.label}
                        </ItemDescription>
                      </ItemContent>
                      <ItemMeta>
                        <Tag size="sm" variant={tagVariantForStatus(node.status)}>
                          {st.label}
                        </Tag>
                      </ItemMeta>
                    </Item>
                  );
                })}
              </ItemGroup>
            </div>
          ) : null}
        </FrameBody>
      </Frame>
    );
  }

  const badge = statusToSodium(selectedNode.status);

  return (
    <Frame variant="panel" aria-label="Node inspector">
      <FrameHeader>
        <FrameTitle>{selectedNode.label}</FrameTitle>
        <FrameStatus>
          <Status size="sm" status={badge.kind}>
            {badge.label}
          </Status>
        </FrameStatus>
      </FrameHeader>

      <FrameBody padding="none" className="flex flex-col">
        {/* Identity strip */}
        <div className="flex items-center justify-between gap-2 px-inset py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <Tag size="sm" variant="neutral">
              {selectedNode.kind}
            </Tag>
            <code className="truncate text-text-2">{selectedNode.id}</code>
          </div>
          <CopyButton value={selectedNode.id} label="node ID" size="icon-sm" />
        </div>

        {/* Quarantine success / failure feedback */}
        {quarantineResult ? (
          <div className="rule-row p-inset">
            <Alert status="ok">
              <AlertTitle>Quarantine and rollback applied</AlertTitle>
              <AlertDescription>
                Quarantined {quarantineResult.quarantined_facts.length} fact(s), marked{' '}
                {quarantineResult.poisoned_decisions.length} decision(s) poisoned, and restored{' '}
                {quarantineResult.restored_facts.length} prior fact(s) to active.
              </AlertDescription>
            </Alert>
          </div>
        ) : null}

        {quarantineError ? (
          <div className="rule-row p-inset">
            <Alert status="fail">
              <AlertTitle>Quarantine failed</AlertTitle>
              <AlertDescription>{quarantineError}</AlertDescription>
            </Alert>
          </div>
        ) : null}

        {/* Fact details: bitemporal intervals + SUPERSEDES diff */}
        {selectedNode.kind === 'Fact' ? (
          <>
            <div className="rule-row flex flex-col gap-2 p-inset">
              <span className="type-label-sm text-text-3">Fact statement</span>
              <p className="type-body-sm text-text-1">{selectedNode.properties.text ?? selectedNode.label}</p>
            </div>

            <div className="rule-row px-inset py-2">
              <DataList variant="plain" orientation="vertical">
                <DataListItem>
                  <DataListLabel>Slot</DataListLabel>
                  <DataListValue>{selectedNode.properties.slot ?? null}</DataListValue>
                </DataListItem>
                <DataListItem>
                  <DataListLabel>Valid time</DataListLabel>
                  <DataListValue>
                    {formatUtcTimestamp(selectedNode.properties.validFrom)} to{' '}
                    {selectedNode.properties.validTo
                      ? formatUtcTimestamp(selectedNode.properties.validTo)
                      : 'open'}
                  </DataListValue>
                </DataListItem>
                <DataListItem>
                  <DataListLabel>Belief time</DataListLabel>
                  <DataListValue>
                    {formatUtcTimestamp(selectedNode.properties.recordedAt)} to{' '}
                    {selectedNode.properties.closedAt
                      ? formatUtcTimestamp(selectedNode.properties.closedAt)
                      : 'open'}
                  </DataListValue>
                </DataListItem>
              </DataList>
            </div>

            {priorSupersededFact ? (
              <div className="rule-row flex flex-col gap-2 p-inset">
                <div className="flex items-center justify-between gap-2">
                  <span className="type-label-sm text-text-3">Supersedes diff</span>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => onSelectNode(priorSupersededFact.id)}
                  >
                    Open prior fact
                  </Button>
                </div>
                <div className="flex flex-col gap-2 bg-well p-2.5">
                  <div className="flex flex-col gap-1">
                    <Tag size="sm" variant="outline">
                      Prior value
                    </Tag>
                    <p className="type-body-sm text-text-2">{priorSupersededFact.text}</p>
                  </div>
                  <div className="rule-row flex flex-col gap-1 pt-2">
                    <Tag size="sm" variant={tagVariantForStatus(selectedNode.status)}>
                      This value
                    </Tag>
                    <p className="type-body-sm text-text-1">
                      {selectedNode.properties.text ?? selectedNode.label}
                    </p>
                  </div>
                </div>
              </div>
            ) : null}
          </>
        ) : null}

        {/* Decision details: BASED_ON facts */}
        {selectedNode.kind === 'Decision' ? (
          <>
            <div className="rule-row flex flex-col gap-2 p-inset">
              <span className="type-label-sm text-text-3">Decision summary</span>
              <p className="type-body-sm text-text-1">
                {selectedNode.properties.summary ?? selectedNode.label}
              </p>
              <span className="type-code-sm text-text-3">
                {formatUtcTimestamp(selectedNode.properties.at ?? selectedNode.at)}
              </span>
            </div>

            {directBasedOnFacts.length > 0 ? (
              <div className="rule-row">
                <div className="px-inset py-2">
                  <span className="type-label-sm text-text-3">
                    Based on facts ({directBasedOnFacts.length})
                  </span>
                </div>
                <ItemGroup variant="plain">
                  {directBasedOnFacts.map((fact) => {
                    const st = statusToSodium(fact.status);
                    return (
                      <Item key={fact.id} size="sm">
                        <ItemContent>
                          <ItemTitle>
                            <ItemLink
                              href={`#node-${fact.id}`}
                              onClick={(e) => {
                                e.preventDefault();
                                onSelectNode(fact.id);
                              }}
                            >
                              {fact.properties.slot ?? fact.label}
                            </ItemLink>
                          </ItemTitle>
                          <ItemDescription>{fact.properties.text ?? fact.label}</ItemDescription>
                        </ItemContent>
                        <ItemMeta>
                          <Tag size="sm" variant={tagVariantForStatus(fact.status)}>
                            {st.label}
                          </Tag>
                        </ItemMeta>
                      </Item>
                    );
                  })}
                </ItemGroup>
              </div>
            ) : null}
          </>
        ) : null}

        {/* Episode / Entity / Review properties */}
        {selectedNode.kind !== 'Fact' && selectedNode.kind !== 'Decision' ? (
          <div className="rule-row px-inset py-2">
            <DataList variant="plain" orientation="vertical">
              {Object.entries(selectedNode.properties).map(([key, value]) => (
                <DataListItem key={key}>
                  <DataListLabel>{key}</DataListLabel>
                  <DataListValue prose={key === 'text' || key === 'reason' || key === 'summary'}>
                    {key === 'at' && value ? formatUtcTimestamp(value) : value}
                  </DataListValue>
                </DataListItem>
              ))}
            </DataList>
          </div>
        ) : null}

        {/* Root-cause Episode from trace */}
        {trace?.root_episode ? (
          <div className="rule-row flex flex-col gap-2 p-inset">
            <div className="flex items-center justify-between gap-2">
              <span className="type-label-sm text-text-3">Root source episode</span>
              {selectedNode.id !== trace.root_episode.id ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => onSelectNode(trace.root_episode!.id)}
                >
                  Inspect episode
                </Button>
              ) : null}
            </div>
            <DataList variant="plain" orientation="vertical">
              <DataListItem>
                <DataListLabel>Tool</DataListLabel>
                <DataListValue>{trace.root_episode.tool}</DataListValue>
              </DataListItem>
              <DataListItem>
                <DataListLabel>Source</DataListLabel>
                <DataListValue>{trace.root_episode.source}</DataListValue>
              </DataListItem>
              <DataListItem>
                <DataListLabel>Recorded</DataListLabel>
                <DataListValue>{formatUtcTimestamp(trace.root_episode.at)}</DataListValue>
              </DataListItem>
            </DataList>
          </div>
        ) : null}

        {/* Forward blast radius */}
        {trace && (trace.facts.length > 0 || trace.decisions.length > 0) ? (
          <div className="rule-row flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2 px-inset pt-3">
              <span className="type-label-sm text-text-3">Blast radius</span>
              <span className="type-code-sm text-text-2">
                {trace.facts.length} facts / {trace.decisions.length} decisions
              </span>
            </div>
            <ItemGroup variant="plain">
              {trace.decisions.map((dec) => {
                const st = statusToSodium(dec.status);
                return (
                  <Item key={dec.id} size="sm" selected={dec.id === selectedNode.id}>
                    <ItemContent>
                      <ItemTitle>
                        <ItemLink
                          href={`#node-${dec.id}`}
                          onClick={(e) => {
                            e.preventDefault();
                            onSelectNode(dec.id);
                          }}
                        >
                          {dec.summary}
                        </ItemLink>
                      </ItemTitle>
                      <ItemDescription>Decision / {formatUtcTimestamp(dec.at)}</ItemDescription>
                    </ItemContent>
                    <ItemMeta>
                      <Tag size="sm" variant={tagVariantForStatus(dec.status)}>
                        {st.label}
                      </Tag>
                    </ItemMeta>
                  </Item>
                );
              })}
              {trace.facts.map((fact) => {
                const st = statusToSodium(fact.status);
                return (
                  <Item key={fact.id} size="sm" selected={fact.id === selectedNode.id}>
                    <ItemContent>
                      <ItemTitle>
                        <ItemLink
                          href={`#node-${fact.id}`}
                          onClick={(e) => {
                            e.preventDefault();
                            onSelectNode(fact.id);
                          }}
                        >
                          {fact.slot}
                        </ItemLink>
                      </ItemTitle>
                      <ItemDescription>{fact.text}</ItemDescription>
                    </ItemContent>
                    <ItemMeta>
                      <Tag size="sm" variant={tagVariantForStatus(fact.status)}>
                        {st.label}
                      </Tag>
                    </ItemMeta>
                  </Item>
                );
              })}
            </ItemGroup>
          </div>
        ) : traceLoading ? (
          <div className="rule-row p-inset">
            <p className="type-caption text-text-3">Tracing provenance and blast radius...</p>
          </div>
        ) : null}

        {/* Quarantine & Rollback action */}
        {canQuarantine && quarantineTargetId ? (
          <div className="rule-row flex flex-col gap-3 p-inset">
            <Field>
              <FieldLabel>Quarantine reason</FieldLabel>
              <Input
                value={reason}
                onValueChange={(next) => setReason(next)}
                placeholder="Explain why this memory source is invalid"
              />
              <FieldDescription>
                Rejects every fact from the root episode, marks dependent decisions poisoned, and restores prior verified facts.
              </FieldDescription>
            </Field>
            <div className="flex items-center justify-end gap-2">
              <Button
                variant="destructive"
                pending={quarantinePending}
                disabled={reason.trim().length === 0}
                onClick={() => void onQuarantine(quarantineTargetId, reason.trim())}
              >
                <Icon icon={WarningAlt} size={14} />
                Quarantine and rollback
              </Button>
            </div>
          </div>
        ) : null}
      </FrameBody>
    </Frame>
  );
}
