import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  fetchGraph,
  fetchHealth,
  fetchRecall,
  fetchTrace,
  formatStoreLabel,
  postQuarantine,
  postSeedDemo,
  type GraphMode,
  type GraphResponse,
  type HealthResponse,
  type OpenStoreResponse,
  type QuarantineResponse,
  type TraceResponse,
} from '@/api';
import { AgentModal } from '@/components/AgentModal';
import { GraphView } from '@/components/GraphView';
import { Inspector } from '@/components/Inspector';
import { OnboardingTour, TOUR_STORAGE_KEY } from '@/components/OnboardingTour';
import { StoreSwitcherDialog } from '@/components/StoreSwitcherDialog';
import { TimeSlider } from '@/components/TimeSlider';
import {
  DataBase,
  Icon,
  Information,
  Moon,
  Pause,
  Play,
  Renew,
  Sun,
  Terminal,
} from '@/components/sodium/icon';
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/sodium/ui/alert';
import { Button } from '@/components/sodium/ui/button';
import { StatusStrip, StatusStripCell, StatusStripLabel, StatusStripValue } from '@/components/sodium/ui/status-strip';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/sodium/ui/tooltip';
import { formatNodeHeadline } from '@/lib/labels';
import { SodiumPortalProvider } from '@/lib/sodium/portal';

const EMPTY_COUNTS = {
  entities: 0,
  episodes: 0,
  facts_active: 0,
  facts_superseded: 0,
  facts_quarantined: 0,
  decisions_ok: 0,
  decisions_poisoned: 0,
  reviews: 0,
};

function shouldAutoStartTour(): boolean {
  try {
    return window.localStorage.getItem(TOUR_STORAGE_KEY) !== '1';
  } catch {
    return false;
  }
}

export default function App() {
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [mode, setMode] = useState<GraphMode>('belief');
  const [at, setAt] = useState<string | null>(null);
  const [graph, setGraph] = useState<GraphResponse | null>(null);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [trace, setTrace] = useState<TraceResponse | null>(null);
  const [traceLoading, setTraceLoading] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [recallMatchedIds, setRecallMatchedIds] = useState<Set<string> | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);

  const [quarantinePending, setQuarantinePending] = useState(false);
  const [quarantineError, setQuarantineError] = useState<string | null>(null);
  const [quarantineResult, setQuarantineResult] = useState<QuarantineResponse | null>(null);

  const [agentModalOpen, setAgentModalOpen] = useState(false);
  const [storeSwitcherOpen, setStoreSwitcherOpen] = useState(false);
  const [tourOpen, setTourOpen] = useState<boolean>(() => shouldAutoStartTour());
  const [demoSeeding, setDemoSeeding] = useState(false);
  const [autoPoll, setAutoPoll] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);

  const handleSeedDemo = useCallback(async () => {
    setDemoSeeding(true);
    setError(null);
    try {
      await postSeedDemo();
      setAt(null);
      setMode('belief');
      setSelectedNodeId(null);
      setTrace(null);
      setQuarantineResult(null);
      setRefreshTick((t) => t + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load sample demo');
    } finally {
      setDemoSeeding(false);
    }
  }, []);

  useEffect(() => {
    // Normalize any legacy /overview or /debugger URLs back to /
    const pathname = window.location.pathname.replace(/\/+$/, '') || '/';
    if (pathname !== '/' || window.location.hash) {
      window.history.replaceState({}, '', '/');
    }
  }, []);

  const loadGraph = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      try {
        const data = await fetchGraph({ at, mode }, signal);
        setGraph(data);
        setError(null);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(err instanceof Error ? err.message : 'Unable to reach Strata API');
      } finally {
        setLoading(false);
      }
    },
    [at, mode],
  );

  useEffect(() => {
    const controller = new AbortController();
    fetchHealth(controller.signal)
      .then((h) => setHealth(h))
      .catch(() => {
        // handled through graph fetch banner
      });
    return () => controller.abort();
  }, [refreshTick]);

  useEffect(() => {
    const controller = new AbortController();
    void loadGraph(controller.signal);
    return () => controller.abort();
  }, [loadGraph, refreshTick]);

  useEffect(() => {
    if (!autoPoll) return;
    const id = window.setInterval(() => {
      setRefreshTick((t) => t + 1);
    }, 5000);
    return () => window.clearInterval(id);
  }, [autoPoll]);

  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setRecallMatchedIds(null);
      setSearchLoading(false);
      return;
    }

    const controller = new AbortController();
    setSearchLoading(true);
    const timer = window.setTimeout(() => {
      fetchRecall({ q: trimmed, as_of: at ?? undefined }, controller.signal)
        .then((res) => {
          const ids = new Set<string>();
          for (const fact of res.facts) {
            ids.add(fact.id);
            if (fact.from_episode?.id) {
              ids.add(fact.from_episode.id);
            }
            for (const entity of fact.about) {
              ids.add(`ent:${entity.key}`);
            }
          }
          setRecallMatchedIds(ids);
        })
        .catch((err) => {
          if (err instanceof DOMException && err.name === 'AbortError') return;
          setRecallMatchedIds(new Set());
        })
        .finally(() => {
          setSearchLoading(false);
        });
    }, 200);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [searchQuery, at, refreshTick]);

  const combinedSearchMatchedIds = useMemo(() => {
    const trimmed = searchQuery.trim().toLowerCase();
    if (!trimmed) return null;
    const merged = new Set<string>(recallMatchedIds ?? []);
    for (const node of graph?.nodes ?? []) {
      const text = `${formatNodeHeadline(node)} ${node.properties.slot ?? ''}`.toLowerCase();
      if (text.includes(trimmed)) {
        merged.add(node.id);
      }
    }
    return merged;
  }, [searchQuery, recallMatchedIds, graph?.nodes]);

  const selectedNode = useMemo(() => {
    if (!selectedNodeId || !graph) return null;
    return graph.nodes.find((n) => n.id === selectedNodeId) ?? null;
  }, [graph, selectedNodeId]);

  useEffect(() => {
    if (!selectedNode) {
      setTrace(null);
      setTraceLoading(false);
      return;
    }
    if (
      selectedNode.kind !== 'Decision' &&
      selectedNode.kind !== 'Fact' &&
      selectedNode.kind !== 'Episode'
    ) {
      setTrace(null);
      setTraceLoading(false);
      return;
    }

    const controller = new AbortController();
    setTraceLoading(true);
    fetchTrace(selectedNode.id, controller.signal)
      .then((data) => {
        setTrace(data);
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setTrace(null);
      })
      .finally(() => {
        setTraceLoading(false);
      });

    return () => controller.abort();
  }, [selectedNode, refreshTick]);

  const handleSelectNode = useCallback((nodeId: string) => {
    setSelectedNodeId(nodeId);
    setQuarantineError(null);
    setQuarantineResult(null);
  }, []);

  const handleClearSelection = useCallback(() => {
    setSelectedNodeId(null);
    setTrace(null);
    setQuarantineError(null);
    setQuarantineResult(null);
  }, []);

  const handleQuarantine = useCallback(async (targetId: string, reason: string) => {
    setQuarantinePending(true);
    setQuarantineError(null);
    try {
      const result = await postQuarantine({ target_id: targetId, reason, by: 'human' });
      setQuarantineResult(result);
      setAt(null);
      setRefreshTick((t) => t + 1);
    } catch (err) {
      setQuarantineError(err instanceof Error ? err.message : 'Could not undo memory');
    } finally {
      setQuarantinePending(false);
    }
  }, []);

  const handleStoreSwitched = useCallback((result: OpenStoreResponse) => {
    setHealth((prev) => ({
      status: result.status,
      db_path: result.db_path,
      version: prev?.version ?? '0.2.3',
      available_stores: result.available_stores,
    }));
    setAt(null);
    setSearchQuery('');
    setRecallMatchedIds(null);
    setSelectedNodeId(null);
    setTrace(null);
    setQuarantineResult(null);
    setQuarantineError(null);
    setError(null);
    setRefreshTick((t) => t + 1);
  }, []);

  const counts = graph?.counts ?? EMPTY_COUNTS;
  const activeCypher = trace?.cypher_used || graph?.cypher_used || '';
  const cypherSource: 'graph' | 'trace' = trace?.cypher_used ? 'trace' : 'graph';
  const storeChipLabel = formatStoreLabel(health?.db_path);
  const hasAnyMemories = (graph?.timeline?.length ?? 0) > 0;

  const selectFirstByFilter = (predicate: (n: GraphResponse['nodes'][number]) => boolean) => {
    const match = graph?.nodes.find(predicate);
    if (match) {
      handleSelectNode(match.id);
    }
  };

  return (
    <div
      className="sodium strata-shell-debugger flex min-h-dvh flex-col bg-page text-text-1"
      data-theme={theme}
    >
      <SodiumPortalProvider>
        <div className="mx-auto flex min-h-0 w-full max-w-360 flex-1 flex-col gap-2.5 px-4 py-3 sm:px-6">
          {/* Page header */}
          <header className="flex shrink-0 flex-wrap items-end justify-between gap-3 border-b border-line pb-2.5">
            <div className="flex flex-col gap-0.5">
              <h1 className="type-title text-text-1">Strata</h1>
              <p className="type-body-sm text-text-2">
                See what your coding agent remembers, when it changed, and undo bad facts.
              </p>
            </div>

            <div data-tour="connect" className="flex flex-wrap items-center gap-2">
              <TooltipProvider>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => setStoreSwitcherOpen(true)}
                      />
                    }
                  >
                    <Icon icon={DataBase} size={14} />
                    <span className="max-w-36 truncate">{storeChipLabel}</span>
                  </TooltipTrigger>
                  <TooltipContent>
                    {health?.db_path ? `Switch store: ${health.db_path}` : 'Switch .rl store'}
                  </TooltipContent>
                </Tooltip>

                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        variant={autoPoll ? 'secondary' : 'ghost'}
                        size="icon-sm"
                        aria-pressed={autoPoll}
                        aria-label={autoPoll ? 'Pause live sync' : 'Enable live sync'}
                        onClick={() => setAutoPoll((v) => !v)}
                      />
                    }
                  >
                    <Icon icon={autoPoll ? Pause : Play} size={14} />
                  </TooltipTrigger>
                  <TooltipContent>
                    {autoPoll ? 'Pause live sync (5s)' : 'Live sync (5s)'}
                  </TooltipContent>
                </Tooltip>

                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        pending={loading}
                        aria-label="Refresh graph"
                        onClick={() => setRefreshTick((t) => t + 1)}
                      />
                    }
                  >
                    <Icon icon={Renew} size={14} />
                  </TooltipTrigger>
                  <TooltipContent>Refresh graph</TooltipContent>
                </Tooltip>

                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label="Quick walkthrough"
                        onClick={() => setTourOpen(true)}
                      />
                    }
                  >
                    <Icon icon={Information} size={14} />
                  </TooltipTrigger>
                  <TooltipContent>Quick walkthrough</TooltipContent>
                </Tooltip>

                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
                        onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
                      />
                    }
                  >
                    <Icon icon={theme === 'dark' ? Sun : Moon} size={14} />
                  </TooltipTrigger>
                  <TooltipContent>
                    {theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
                  </TooltipContent>
                </Tooltip>

                <Button variant="primary" size="sm" onClick={() => setAgentModalOpen(true)}>
                  <Icon icon={Terminal} size={14} />
                  Connect agent
                </Button>
              </TooltipProvider>
            </div>
          </header>

          {/* Connection error banner */}
          {error ? (
            <div className="shrink-0">
              <Alert status="fail">
                <AlertTitle>Cannot connect to Strata backend</AlertTitle>
                <AlertDescription>
                  {error}. Start the local server with <code>strata</code> and retry.
                </AlertDescription>
                <AlertAction>
                  <Button variant="secondary" size="sm" onClick={() => setRefreshTick((t) => t + 1)}>
                    Retry connection
                  </Button>
                </AlertAction>
              </Alert>
            </div>
          ) : null}

          {/* Plain-English summary status strip */}
          <div data-tour="status" className="shrink-0">
            <StatusStrip label="Memory summary">
              <StatusStripCell
                render={
                  <a
                    href="#active-memories"
                    onClick={(e) => {
                      e.preventDefault();
                      selectFirstByFilter((n) => n.kind === 'Fact' && n.status === 'active');
                    }}
                  />
                }
              >
                <StatusStripLabel>Active</StatusStripLabel>
                <StatusStripValue className="text-ok-text">
                  <span key={`a-${counts.facts_active}`} className="strata-count-pop">
                    {counts.facts_active}
                  </span>
                </StatusStripValue>
              </StatusStripCell>
              <StatusStripCell
                render={
                  <a
                    href="#replaced-memories"
                    onClick={(e) => {
                      e.preventDefault();
                      selectFirstByFilter((n) => n.kind === 'Fact' && n.status === 'superseded');
                    }}
                  />
                }
              >
                <StatusStripLabel>Replaced</StatusStripLabel>
                <StatusStripValue>
                  <span key={`s-${counts.facts_superseded}`} className="strata-count-pop">
                    {counts.facts_superseded}
                  </span>
                </StatusStripValue>
              </StatusStripCell>
              <StatusStripCell
                render={
                  <a
                    href="#blocked-memories"
                    onClick={(e) => {
                      e.preventDefault();
                      selectFirstByFilter((n) => n.kind === 'Fact' && n.status === 'quarantined');
                    }}
                  />
                }
              >
                <StatusStripLabel>Blocked</StatusStripLabel>
                <StatusStripValue
                  className={counts.facts_quarantined > 0 ? 'text-fail-text' : undefined}
                >
                  <span key={`q-${counts.facts_quarantined}`} className="strata-count-pop">
                    {counts.facts_quarantined}
                  </span>
                </StatusStripValue>
              </StatusStripCell>
              <StatusStripCell
                render={
                  <a
                    href="#decisions"
                    onClick={(e) => {
                      e.preventDefault();
                      selectFirstByFilter((n) => n.kind === 'Decision' && n.status === 'ok');
                    }}
                  />
                }
              >
                <StatusStripLabel>Decisions</StatusStripLabel>
                <StatusStripValue>
                  <span key={`d-${counts.decisions_ok}`} className="strata-count-pop">
                    {counts.decisions_ok}
                  </span>
                </StatusStripValue>
              </StatusStripCell>
              <StatusStripCell
                selected={counts.decisions_poisoned > 0}
                render={
                  <a
                    href="#needs-review"
                    onClick={(e) => {
                      e.preventDefault();
                      selectFirstByFilter((n) => n.kind === 'Decision' && n.status === 'poisoned');
                    }}
                  />
                }
              >
                <StatusStripLabel>Needs review</StatusStripLabel>
                <StatusStripValue
                  className={counts.decisions_poisoned > 0 ? 'text-fail-text' : undefined}
                >
                  <span key={`p-${counts.decisions_poisoned}`} className="strata-count-pop">
                    {counts.decisions_poisoned}
                  </span>
                </StatusStripValue>
              </StatusStripCell>
            </StatusStrip>
          </div>

          {/* Timeline scrubber */}
          <div data-tour="timeline" className="shrink-0">
            <TimeSlider
              timeline={graph?.timeline ?? []}
              at={at}
              mode={mode}
              onAtChange={setAt}
              onModeChange={setMode}
            />
          </div>

          {/* Main graph + inspector workspace */}
          <main className="strata-workspace grid min-h-0 flex-1 grid-cols-1 items-stretch gap-3 lg:grid-cols-12">
            <div data-tour="graph" className="flex min-h-0 min-w-0 flex-col lg:col-span-8">
              <GraphView
                nodes={graph?.nodes ?? []}
                edges={graph?.edges ?? []}
                hasAnyMemories={hasAnyMemories}
                selectedNodeId={selectedNodeId}
                trace={trace}
                searchQuery={searchQuery}
                searchLoading={searchLoading}
                searchMatchedIds={combinedSearchMatchedIds}
                storeKey={health?.db_path ?? 'default'}
                theme={theme}
                loading={loading}
                demoSeeding={demoSeeding}
                onSearchQueryChange={setSearchQuery}
                onClearSearch={() => {
                  setSearchQuery('');
                  setRecallMatchedIds(null);
                }}
                onSelectNode={handleSelectNode}
                onClearTrace={handleClearSelection}
                onRefresh={() => setRefreshTick((t) => t + 1)}
                onSeedDemo={handleSeedDemo}
                onConnectAgent={() => setAgentModalOpen(true)}
              />
            </div>

            <div data-tour="inspector" className="flex min-h-0 min-w-0 flex-col lg:col-span-4">
              <Inspector
                selectedNode={selectedNode}
                allNodes={graph?.nodes ?? []}
                allEdges={graph?.edges ?? []}
                trace={trace}
                traceLoading={traceLoading}
                searchQuery={searchQuery}
                searchMatchedIds={combinedSearchMatchedIds}
                quarantineResult={quarantineResult}
                quarantinePending={quarantinePending}
                quarantineError={quarantineError}
                onSelectNode={handleSelectNode}
                onClearSelection={handleClearSelection}
                onQuarantine={handleQuarantine}
              />
            </div>
          </main>
        </div>

        <AgentModal
          open={agentModalOpen}
          onOpenChange={setAgentModalOpen}
          cypherUsed={activeCypher}
          cypherSource={cypherSource}
          dbPath={health?.db_path ?? null}
        />

        <StoreSwitcherDialog
          open={storeSwitcherOpen}
          onOpenChange={setStoreSwitcherOpen}
          currentDbPath={health?.db_path ?? null}
          availableStores={health?.available_stores ?? []}
          onSwitched={handleStoreSwitched}
        />

        <OnboardingTour
          open={tourOpen}
          hasAnyMemories={hasAnyMemories}
          demoSeeding={demoSeeding}
          onClose={() => setTourOpen(false)}
          onSeedDemo={handleSeedDemo}
        />
      </SodiumPortalProvider>
    </div>
  );
}
