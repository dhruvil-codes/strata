import { useEffect, useMemo, useState } from 'react';
import {
  formatUtcTimestamp,
  type GraphEdge,
  type GraphNode,
  type QuarantineResponse,
  type TraceResponse,
} from '@/api';
import { ArrowLeft, Branch, Icon, Search, WarningAlt } from '@/components/sodium/icon';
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
import {
  baseKindLabel,
  formatNodeHeadline,
  formatPropertyLabel,
  kindLabel,
  statusBadge,
  tagVariantForStatus,
} from '@/lib/labels';

interface InspectorProps {
  selectedNode: GraphNode | null;
  allNodes: GraphNode[];
  allEdges: GraphEdge[];
  trace: TraceResponse | null;
  traceLoading: boolean;
  searchQuery: string;
  searchMatchedIds: Set<string> | null;
  quarantineResult: QuarantineResponse | null;
  quarantinePending: boolean;
  quarantineError: string | null;
  onSelectNode: (nodeId: string) => void;
  onClearSelection: () => void;
  onQuarantine: (targetId: string, reason: string) => Promise<void>;
}

interface ComponentGroup {
  id: string;
  entityNode: GraphNode | null;
  name: string;
  facts: GraphNode[];
  decisions: GraphNode[];
  activeCount: number;
  oldCount: number;
  rejectedCount: number;
}

const FACT_STATUS_RANK: Record<string, number> = {
  active: 0,
  quarantined: 1,
  superseded: 2,
};

export function Inspector({
  selectedNode,
  allNodes,
  allEdges,
  trace,
  traceLoading,
  searchQuery,
  searchMatchedIds,
  quarantineResult,
  quarantinePending,
  quarantineError,
  onSelectNode,
  onClearSelection,
  onQuarantine,
}: InspectorProps) {
  const defaultReason = useMemo(() => {
    const source = trace?.root_episode?.source || selectedNode?.properties.source;
    if (source) {
      return `Unverified or stale source (${source}); restore previous verified memory`;
    }
    return 'Incorrect memory from stale source; restore previous verified memory';
  }, [trace?.root_episode?.source, selectedNode?.properties.source]);

  const [reason, setReason] = useState(defaultReason);

  useEffect(() => {
    setReason(defaultReason);
  }, [defaultReason, selectedNode?.id]);

  const nodeMap = useMemo(() => new Map(allNodes.map((n) => [n.id, n])), [allNodes]);

  const componentGroups = useMemo<ComponentGroup[]>(() => {
    const entities = allNodes.filter((n) => n.kind === 'Entity');
    const facts = allNodes.filter((n) => n.kind === 'Fact');
    const decisions = allNodes.filter((n) => n.kind === 'Decision');

    const groupsById = new Map<string, ComponentGroup>();
    for (const entity of entities) {
      groupsById.set(entity.id, {
        id: entity.id,
        entityNode: entity,
        name: formatNodeHeadline(entity),
        facts: [],
        decisions: [],
        activeCount: 0,
        oldCount: 0,
        rejectedCount: 0,
      });
    }

    const factToEntityIds = new Map<string, string[]>();
    for (const edge of allEdges) {
      if (edge.type === 'ABOUT' && groupsById.has(edge.target)) {
        const list = factToEntityIds.get(edge.source) ?? [];
        list.push(edge.target);
        factToEntityIds.set(edge.source, list);
      }
    }

    const ensureGeneral = (): ComponentGroup => {
      let group = groupsById.get('__general__');
      if (!group) {
        group = {
          id: '__general__',
          entityNode: null,
          name: 'General',
          facts: [],
          decisions: [],
          activeCount: 0,
          oldCount: 0,
          rejectedCount: 0,
        };
        groupsById.set('__general__', group);
      }
      return group;
    };

    for (const fact of facts) {
      const entityIds = factToEntityIds.get(fact.id);
      const targets =
        entityIds && entityIds.length > 0
          ? entityIds.map((id) => groupsById.get(id)!).filter(Boolean)
          : [ensureGeneral()];
      for (const group of targets) {
        group.facts.push(fact);
        if (fact.status === 'active') group.activeCount += 1;
        else if (fact.status === 'superseded') group.oldCount += 1;
        else if (fact.status === 'quarantined') group.rejectedCount += 1;
      }
    }

    for (const decision of decisions) {
      const linkedFactEdges = allEdges.filter(
        (e) => e.source === decision.id && e.type === 'BASED_ON',
      );
      const targetEntityIds = new Set<string>();
      for (const edge of linkedFactEdges) {
        for (const eid of factToEntityIds.get(edge.target) ?? []) {
          targetEntityIds.add(eid);
        }
      }
      if (targetEntityIds.size > 0) {
        for (const eid of targetEntityIds) {
          groupsById.get(eid)?.decisions.push(decision);
        }
      } else {
        ensureGeneral().decisions.push(decision);
      }
    }

    const list = Array.from(groupsById.values())
      .filter((g) => g.facts.length > 0 || g.decisions.length > 0 || g.entityNode !== null)
      .map((g) => ({
        ...g,
        facts: [...g.facts].sort(
          (a, b) =>
            (FACT_STATUS_RANK[a.status ?? 'active'] ?? 9) -
            (FACT_STATUS_RANK[b.status ?? 'active'] ?? 9),
        ),
      }));

    list.sort((a, b) => {
      if (a.id === '__general__') return 1;
      if (b.id === '__general__') return -1;
      return a.name.localeCompare(b.name);
    });

    const trimmedQuery = searchQuery.trim().toLowerCase();
    if (!trimmedQuery) {
      return list;
    }

    return list
      .map((group) => {
        const componentMatches =
          group.name.toLowerCase().includes(trimmedQuery) ||
          (group.entityNode !== null && Boolean(searchMatchedIds?.has(group.entityNode.id)));
        if (componentMatches) {
          return group;
        }
        const matchedFacts = group.facts.filter(
          (f) =>
            Boolean(searchMatchedIds?.has(f.id)) ||
            formatNodeHeadline(f).toLowerCase().includes(trimmedQuery) ||
            (f.properties.slot ?? '').toLowerCase().includes(trimmedQuery),
        );
        const matchedDecisions = group.decisions.filter(
          (d) =>
            Boolean(searchMatchedIds?.has(d.id)) ||
            formatNodeHeadline(d).toLowerCase().includes(trimmedQuery),
        );
        if (matchedFacts.length === 0 && matchedDecisions.length === 0) {
          return null;
        }
        return {
          ...group,
          facts: matchedFacts,
          decisions: matchedDecisions,
          activeCount: matchedFacts.filter((f) => f.status === 'active').length,
          oldCount: matchedFacts.filter((f) => f.status === 'superseded').length,
          rejectedCount: matchedFacts.filter((f) => f.status === 'quarantined').length,
        };
      })
      .filter((g): g is ComponentGroup => g !== null);
  }, [allNodes, allEdges, searchQuery, searchMatchedIds]);

  const directBasedOnFacts = useMemo(() => {
    if (!selectedNode || selectedNode.kind !== 'Decision') return [];
    return allEdges
      .filter((e) => e.source === selectedNode.id && e.type === 'BASED_ON')
      .map((e) => nodeMap.get(e.target))
      .filter((n): n is GraphNode => Boolean(n));
  }, [selectedNode, allEdges, nodeMap]);

  const entityMemories = useMemo(() => {
    if (!selectedNode || selectedNode.kind !== 'Entity') return [];
    return allEdges
      .filter((e) => e.target === selectedNode.id && e.type === 'ABOUT')
      .map((e) => nodeMap.get(e.source))
      .filter((n): n is GraphNode => Boolean(n))
      .sort(
        (a, b) =>
          (FACT_STATUS_RANK[a.status ?? 'active'] ?? 9) -
          (FACT_STATUS_RANK[b.status ?? 'active'] ?? 9),
      );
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
    if (selectedNode.kind === 'Decision') {
      return trace?.root_episode?.id ?? directBasedOnFacts[0]?.id ?? null;
    }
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

  // Default view: Grouped-by-Component list of learned memories
  if (!selectedNode) {
    const totalVisibleMemories = componentGroups.reduce(
      (sum, g) => sum + g.facts.length + g.decisions.length,
      0,
    );
    const hasFilter = searchQuery.trim().length > 0;

    return (
      <Frame variant="panel" aria-label="Components" className="flex h-full min-h-0 flex-1 flex-col">
        <FrameHeader>
          <FrameTitle>Components</FrameTitle>
          <FrameValue meta>
            {componentGroups.length} {componentGroups.length === 1 ? 'component' : 'components'}
          </FrameValue>
        </FrameHeader>
        <FrameBody padding="none" className="flex min-h-0 flex-1 flex-col">
          {componentGroups.length === 0 ? (
            <div className="flex flex-1 items-center justify-center p-inset">
              <Empty variant="plain" size="sm" reason="empty">
                <EmptyIcon icon={hasFilter ? Search : Branch} />
                <EmptyHeader>
                  <EmptyTitle>
                    {hasFilter ? 'No matching memories' : 'No memories yet'}
                  </EmptyTitle>
                  <EmptyDescription>
                    {hasFilter
                      ? `Nothing matched "${searchQuery.trim()}". Try another keyword or clear search.`
                      : 'Work with your coding agent or load the 4-day demo to browse memories by component.'}
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            </div>
          ) : (
            <>
              <div className="flex shrink-0 items-center justify-between gap-2 bg-well px-inset py-2">
                <span className="type-caption text-text-2">
                  {hasFilter
                    ? `${totalVisibleMemories} matching items`
                    : 'Click any item to inspect its source and history.'}
                </span>
              </div>

              <div className="strata-text-swap min-h-0 flex-1 overflow-y-auto">
                {componentGroups.map((group) => (
                  <div key={group.id} className="rule-row flex flex-col">
                    <div className="flex flex-wrap items-center justify-between gap-2 bg-panel px-inset py-2">
                      {group.entityNode ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => onSelectNode(group.entityNode!.id)}
                        >
                          {group.name}
                        </Button>
                      ) : (
                        <span className="type-label-sm text-text-1">{group.name}</span>
                      )}

                      <div className="flex flex-wrap items-center gap-1.5">
                        {group.activeCount > 0 ? (
                          <Tag size="sm" variant="ok">
                            {group.activeCount} active
                          </Tag>
                        ) : null}
                        {group.oldCount > 0 ? (
                          <Tag size="sm" variant="neutral">
                            {group.oldCount} replaced
                          </Tag>
                        ) : null}
                        {group.rejectedCount > 0 ? (
                          <Tag size="sm" variant="fail">
                            {group.rejectedCount} blocked
                          </Tag>
                        ) : null}
                      </div>
                    </div>

                    {group.facts.length > 0 || group.decisions.length > 0 ? (
                      <ItemGroup variant="plain">
                        {group.facts.map((fact) => {
                          const st = statusBadge(fact.status, fact.kind);
                          return (
                            <Item key={fact.id} size="sm">
                              <ItemContent>
                                <ItemTitle>
                                  <ItemLink
                                    href={`#item-${fact.id}`}
                                    onClick={(e) => {
                                      e.preventDefault();
                                      onSelectNode(fact.id);
                                    }}
                                  >
                                    {formatNodeHeadline(fact)}
                                  </ItemLink>
                                </ItemTitle>
                                <ItemDescription>
                                  {fact.properties.slot ?? kindLabel(fact.kind, fact.status)}
                                </ItemDescription>
                              </ItemContent>
                              <ItemMeta>
                                <Tag size="sm" variant={tagVariantForStatus(fact.status)}>
                                  {st.label}
                                </Tag>
                              </ItemMeta>
                            </Item>
                          );
                        })}

                        {group.decisions.map((dec) => {
                          const st = statusBadge(dec.status, dec.kind);
                          return (
                            <Item key={dec.id} size="sm">
                              <ItemContent>
                                <ItemTitle>
                                  <ItemLink
                                    href={`#item-${dec.id}`}
                                    onClick={(e) => {
                                      e.preventDefault();
                                      onSelectNode(dec.id);
                                    }}
                                  >
                                    {formatNodeHeadline(dec)}
                                  </ItemLink>
                                </ItemTitle>
                                <ItemDescription>
                                  {formatUtcTimestamp(dec.properties.at ?? dec.at)}
                                </ItemDescription>
                              </ItemContent>
                              <ItemMeta>
                                <Tag size="sm" variant={tagVariantForStatus(dec.status)}>
                                  {st.label}
                                </Tag>
                              </ItemMeta>
                            </Item>
                          );
                        })}
                      </ItemGroup>
                    ) : (
                      <p className="px-inset py-2 type-caption text-text-3">
                        No memories recorded for this component at this point in time.
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
        </FrameBody>
      </Frame>
    );
  }

  const badge = statusBadge(selectedNode.status, selectedNode.kind);
  const headline = formatNodeHeadline(selectedNode);
  const baseKind = baseKindLabel(selectedNode.kind);

  return (
    <Frame variant="panel" aria-label="Memory details" className="flex h-full min-h-0 flex-1 flex-col">
      <FrameHeader>
        <FrameTitle>{headline}</FrameTitle>
        <FrameStatus>
          <Status size="sm" status={badge.kind}>
            {badge.label}
          </Status>
        </FrameStatus>
      </FrameHeader>

      <FrameBody padding="none" className="flex min-h-0 flex-1 flex-col">
        {/* Back to grouped list + clean identity row (no duplicate status tag) */}
        <div className="flex shrink-0 items-center justify-between gap-2 bg-well px-inset py-2">
          <Button variant="ghost" size="sm" onClick={onClearSelection}>
            <Icon icon={ArrowLeft} size={14} />
            Back
          </Button>
          <div className="flex min-w-0 items-center gap-1.5">
            {baseKind !== badge.label ? (
              <span className="type-caption text-text-3">{baseKind}</span>
            ) : null}
            <CopyButton value={selectedNode.id} label="ID" size="icon-sm" />
          </div>
        </div>

        <div key={selectedNode.id} className="strata-text-swap min-h-0 flex-1 overflow-y-auto">
          {/* Block & restore success / failure feedback */}
          {quarantineResult ? (
            <div className="strata-reveal rule-row p-inset">
              <Alert status="ok">
                <AlertTitle>Blocked &amp; restored</AlertTitle>
                <AlertDescription>
                  Blocked {quarantineResult.quarantined_facts.length}{' '}
                  {quarantineResult.quarantined_facts.length === 1 ? 'memory' : 'memories'}, flagged{' '}
                  {quarantineResult.poisoned_decisions.length}{' '}
                  {quarantineResult.poisoned_decisions.length === 1 ? 'decision' : 'decisions'}, and
                  restored {quarantineResult.restored_facts.length} previous{' '}
                  {quarantineResult.restored_facts.length === 1 ? 'version' : 'versions'}.
                </AlertDescription>
              </Alert>
            </div>
          ) : null}

          {quarantineError ? (
            <div className="strata-reveal rule-row p-inset">
              <Alert status="fail">
                <AlertTitle>Could not undo memory</AlertTitle>
                <AlertDescription>{quarantineError}</AlertDescription>
              </Alert>
            </div>
          ) : null}

          {/* Memory (Fact) details */}
          {selectedNode.kind === 'Fact' ? (
            <>
              <div className="rule-row flex flex-col gap-2 p-inset">
                <span className="type-label-sm text-text-3">Memory</span>
                <p className="type-body-sm text-text-1">{headline}</p>
              </div>

              <div className="rule-row px-inset py-2">
                <DataList variant="plain" orientation="vertical">
                  <DataListItem>
                    <DataListLabel>Topic</DataListLabel>
                    <DataListValue>{selectedNode.properties.slot ?? null}</DataListValue>
                  </DataListItem>
                  <DataListItem>
                    <DataListLabel>Valid window</DataListLabel>
                    <DataListValue>
                      {formatUtcTimestamp(selectedNode.properties.validFrom)} to{' '}
                      {selectedNode.properties.validTo
                        ? formatUtcTimestamp(selectedNode.properties.validTo)
                        : 'present'}
                    </DataListValue>
                  </DataListItem>
                  <DataListItem>
                    <DataListLabel>Saved window</DataListLabel>
                    <DataListValue>
                      {formatUtcTimestamp(selectedNode.properties.recordedAt)} to{' '}
                      {selectedNode.properties.closedAt
                        ? formatUtcTimestamp(selectedNode.properties.closedAt)
                        : 'present'}
                    </DataListValue>
                  </DataListItem>
                </DataList>
              </div>

              {priorSupersededFact ? (
                <div className="rule-row flex flex-col gap-2 p-inset">
                  <div className="flex items-center justify-between gap-2">
                    <span className="type-label-sm text-text-3">What changed</span>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => onSelectNode(priorSupersededFact.id)}
                    >
                      Open previous
                    </Button>
                  </div>
                  <div className="flex flex-col gap-2 bg-well p-2.5">
                    <div className="flex flex-col gap-1">
                      <Tag size="sm" variant="outline">
                        Before
                      </Tag>
                      <p className="type-body-sm text-text-2">{priorSupersededFact.text}</p>
                    </div>
                    <div className="rule-row flex flex-col gap-1 pt-2">
                      <Tag size="sm" variant={tagVariantForStatus(selectedNode.status)}>
                        After
                      </Tag>
                      <p className="type-body-sm text-text-1">{headline}</p>
                    </div>
                  </div>
                </div>
              ) : null}
            </>
          ) : null}

          {/* Decision details */}
          {selectedNode.kind === 'Decision' ? (
            <>
              <div className="rule-row flex flex-col gap-2 p-inset">
                <span className="type-label-sm text-text-3">Decision</span>
                <p className="type-body-sm text-text-1">{headline}</p>
                <span className="type-code-sm text-text-3">
                  {formatUtcTimestamp(selectedNode.properties.at ?? selectedNode.at)}
                </span>
              </div>

              {directBasedOnFacts.length > 0 ? (
                <div className="rule-row">
                  <div className="px-inset py-2">
                    <span className="type-label-sm text-text-3">
                      Relied on ({directBasedOnFacts.length})
                    </span>
                  </div>
                  <ItemGroup variant="plain">
                    {directBasedOnFacts.map((fact) => {
                      const st = statusBadge(fact.status, fact.kind);
                      return (
                        <Item key={fact.id} size="sm">
                          <ItemContent>
                            <ItemTitle>
                              <ItemLink
                                href={`#item-${fact.id}`}
                                onClick={(e) => {
                                  e.preventDefault();
                                  onSelectNode(fact.id);
                                }}
                              >
                                {formatNodeHeadline(fact)}
                              </ItemLink>
                            </ItemTitle>
                            <ItemDescription>{fact.properties.slot ?? null}</ItemDescription>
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

          {/* Component (Entity) memories list */}
          {selectedNode.kind === 'Entity' ? (
            <div className="rule-row">
              <div className="px-inset py-2">
                <span className="type-label-sm text-text-3">
                  Memories ({entityMemories.length})
                </span>
              </div>
              {entityMemories.length > 0 ? (
                <ItemGroup variant="plain">
                  {entityMemories.map((fact) => {
                    const st = statusBadge(fact.status, fact.kind);
                    return (
                      <Item key={fact.id} size="sm">
                        <ItemContent>
                          <ItemTitle>
                            <ItemLink
                              href={`#item-${fact.id}`}
                              onClick={(e) => {
                                e.preventDefault();
                                onSelectNode(fact.id);
                              }}
                            >
                              {formatNodeHeadline(fact)}
                            </ItemLink>
                          </ItemTitle>
                          <ItemDescription>{fact.properties.slot ?? null}</ItemDescription>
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
              ) : (
                <p className="px-inset pb-3 type-caption text-text-3">
                  No memories for this component at this checkpoint.
                </p>
              )}
            </div>
          ) : null}

          {/* Source (Episode) / Undo record properties */}
          {selectedNode.kind === 'Episode' || selectedNode.kind === 'Review' ? (
            <div className="rule-row px-inset py-2">
              <DataList variant="plain" orientation="vertical">
                {Object.entries(selectedNode.properties)
                  .filter(([, value]) => value !== null && value !== '')
                  .map(([key, value]) => (
                    <DataListItem key={key}>
                      <DataListLabel>{formatPropertyLabel(key)}</DataListLabel>
                      <DataListValue prose={key === 'text' || key === 'reason' || key === 'summary'}>
                        {key === 'at' && value ? formatUtcTimestamp(value) : value}
                      </DataListValue>
                    </DataListItem>
                  ))}
              </DataList>
            </div>
          ) : null}

          {/* Root Source from trace */}
          {trace?.root_episode ? (
            <div className="rule-row flex flex-col gap-2 p-inset">
              <div className="flex items-center justify-between gap-2">
                <span className="type-label-sm text-text-3">Where this came from</span>
                {selectedNode.id !== trace.root_episode.id ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => onSelectNode(trace.root_episode!.id)}
                  >
                    Open source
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

          {/* Forward impact */}
          {trace && (trace.facts.length > 0 || trace.decisions.length > 0) ? (
            <div className="rule-row flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2 px-inset pt-3">
                <span className="type-label-sm text-text-3">What this affected</span>
                <span className="type-code-sm text-text-2">
                  {trace.facts.length} memories / {trace.decisions.length} decisions
                </span>
              </div>
              <ItemGroup variant="plain">
                {trace.decisions.map((dec) => {
                  const st = statusBadge(dec.status, 'Decision');
                  return (
                    <Item key={dec.id} size="sm" selected={dec.id === selectedNode.id}>
                      <ItemContent>
                        <ItemTitle>
                          <ItemLink
                            href={`#item-${dec.id}`}
                            onClick={(e) => {
                              e.preventDefault();
                              onSelectNode(dec.id);
                            }}
                          >
                            {dec.summary}
                          </ItemLink>
                        </ItemTitle>
                        <ItemDescription>{formatUtcTimestamp(dec.at)}</ItemDescription>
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
                  const st = statusBadge(fact.status, 'Fact');
                  return (
                    <Item key={fact.id} size="sm" selected={fact.id === selectedNode.id}>
                      <ItemContent>
                        <ItemTitle>
                          <ItemLink
                            href={`#item-${fact.id}`}
                            onClick={(e) => {
                              e.preventDefault();
                              onSelectNode(fact.id);
                            }}
                          >
                            {fact.text}
                          </ItemLink>
                        </ItemTitle>
                        <ItemDescription>{fact.slot}</ItemDescription>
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
              <p className="type-caption text-text-3">Tracing source and affected decisions...</p>
            </div>
          ) : null}

          {/* Block & restore action */}
          {canQuarantine && quarantineTargetId ? (
            <div className="rule-row flex flex-col gap-3 p-inset">
              <Field>
                <FieldLabel>Why is this wrong?</FieldLabel>
                <Input
                  value={reason}
                  onValueChange={(next) => setReason(next)}
                  placeholder="Explain why this source is wrong"
                />
                <FieldDescription>
                  Blocks every memory from this source, marks affected decisions for review, and
                  restores the previous verified version.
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
                  Block &amp; restore
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      </FrameBody>
    </Frame>
  );
}
