import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  fetchGraph,
  fetchHealth,
  fetchTrace,
  formatStoreLabel,
  postQuarantine,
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
import { Overview } from '@/components/Overview';
import { StoreSwitcherDialog } from '@/components/StoreSwitcherDialog';
import { TimeSlider } from '@/components/TimeSlider';
import { DataBase, Icon, Moon, Pause, Play, Renew, Sun, Terminal } from '@/components/sodium/icon';
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/sodium/ui/alert';
import { Button } from '@/components/sodium/ui/button';
import { SegmentedControl, SegmentedControlItem } from '@/components/sodium/ui/segmented-control';
import { StatusStrip, StatusStripCell, StatusStripLabel, StatusStripValue } from '@/components/sodium/ui/status-strip';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/sodium/ui/tooltip';
import { SodiumPortalProvider } from '@/lib/sodium/portal';

type WorkspaceView = 'overview' | 'debugger';

function readHashView(): WorkspaceView {
  return window.location.hash.toLowerCase() === '#debugger' ? 'debugger' : 'overview';
}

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

export default function App() {
  const [activeView, setActiveView] = useState<WorkspaceView>(() => readHashView());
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

  const [quarantinePending, setQuarantinePending] = useState(false);
  const [quarantineError, setQuarantineError] = useState<string | null>(null);
  const [quarantineResult, setQuarantineResult] = useState<QuarantineResponse | null>(null);

  const [agentModalOpen, setAgentModalOpen] = useState(false);
  const [storeSwitcherOpen, setStoreSwitcherOpen] = useState(false);
  const [autoPoll, setAutoPoll] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);

  const handleViewChange = useCallback((nextView: WorkspaceView) => {
    setActiveView(nextView);
    const targetHash = nextView === 'debugger' ? '#debugger' : '#overview';
    if (window.location.hash !== targetHash) {
      window.location.hash = targetHash;
    }
  }, []);

  useEffect(() => {
    const onHashChange = () => {
      setActiveView(readHashView());
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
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
    if (!autoPoll || activeView !== 'debugger') return;
    const id = window.setInterval(() => {
      setRefreshTick((t) => t + 1);
    }, 5000);
    return () => window.clearInterval(id);
  }, [autoPoll, activeView]);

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
    if (selectedNode.kind !== 'Decision' && selectedNode.kind !== 'Fact' && selectedNode.kind !== 'Episode') {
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

  const handleQuarantine = useCallback(async (targetId: string, reason: string) => {
    setQuarantinePending(true);
    setQuarantineError(null);
    try {
      const result = await postQuarantine({ target_id: targetId, reason, by: 'human' });
      setQuarantineResult(result);
      setRefreshTick((t) => t + 1);
    } catch (err) {
      setQuarantineError(err instanceof Error ? err.message : 'Quarantine request failed');
    } finally {
      setQuarantinePending(false);
    }
  }, []);

  const handleStoreSwitched = useCallback((result: OpenStoreResponse) => {
    setHealth((prev) => ({
      status: result.status,
      db_path: result.db_path,
      version: prev?.version ?? '0.1.0',
      available_stores: result.available_stores,
    }));
    setAt(null);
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

  const selectFirstByFilter = (predicate: (n: GraphResponse['nodes'][number]) => boolean) => {
    const match = graph?.nodes.find(predicate);
    if (match) {
      handleSelectNode(match.id);
    }
  };

  return (
    <div className="sodium min-h-dvh bg-page text-text-1" data-theme={theme}>
      <SodiumPortalProvider>
        <div className="mx-auto flex w-full max-w-360 flex-col gap-3 px-4 py-4 sm:px-6">
          {/* Page header */}
          <header className="flex flex-wrap items-end justify-between gap-3 border-b border-line pb-3">
            <div className="flex flex-col gap-0.5">
              <h1 className="type-title text-text-1">Strata</h1>
              <p className="type-body-sm text-text-2">
                Local memory and provenance debugger for coding agents.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <SegmentedControl
                size="sm"
                value={activeView}
                aria-label="Workspace view"
                onValueChange={(next) => {
                  if (next === 'overview' || next === 'debugger') {
                    handleViewChange(next);
                  }
                }}
              >
                <SegmentedControlItem value="overview">Overview</SegmentedControlItem>
                <SegmentedControlItem value="debugger">Debugger</SegmentedControlItem>
              </SegmentedControl>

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

                {activeView === 'debugger' ? (
                  <>
                    <Button
                      variant="secondary"
                      size="sm"
                      aria-pressed={autoPoll}
                      onClick={() => setAutoPoll((v) => !v)}
                    >
                      <Icon icon={autoPoll ? Pause : Play} size={14} />
                      {autoPoll ? 'Pause live poll' : 'Auto poll'}
                    </Button>

                    <Button
                      variant="secondary"
                      size="sm"
                      pending={loading}
                      onClick={() => setRefreshTick((t) => t + 1)}
                    >
                      <Icon icon={Renew} size={14} />
                      Refresh
                    </Button>
                  </>
                ) : null}

                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="icon-sm"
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

                <Button
                  variant={activeView === 'overview' ? 'secondary' : 'primary'}
                  size="sm"
                  onClick={() => setAgentModalOpen(true)}
                >
                  <Icon icon={Terminal} size={14} />
                  Connect agent
                </Button>
              </TooltipProvider>
            </div>
          </header>

          {activeView === 'overview' ? (
            <Overview
              theme={theme}
              health={health}
              graph={graph}
              loading={loading}
              error={error}
              onOpenDebugger={() => handleViewChange('debugger')}
              onOpenSwitcher={() => setStoreSwitcherOpen(true)}
              onOpenAgentModal={() => setAgentModalOpen(true)}
            />
          ) : (
            <>
              {/* Connection error banner */}
              {error ? (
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
              ) : null}

              {/* Summary status strip */}
              <StatusStrip label="Memory graph counts">
                <StatusStripCell
                  render={
                    <a
                      href="#active-facts"
                      onClick={(e) => {
                        e.preventDefault();
                        selectFirstByFilter((n) => n.kind === 'Fact' && n.status === 'active');
                      }}
                    />
                  }
                >
                  <StatusStripLabel>Active facts</StatusStripLabel>
                  <StatusStripValue className="text-ok-text">{counts.facts_active}</StatusStripValue>
                </StatusStripCell>
                <StatusStripCell
                  render={
                    <a
                      href="#superseded-facts"
                      onClick={(e) => {
                        e.preventDefault();
                        selectFirstByFilter((n) => n.kind === 'Fact' && n.status === 'superseded');
                      }}
                    />
                  }
                >
                  <StatusStripLabel>Superseded</StatusStripLabel>
                  <StatusStripValue>{counts.facts_superseded}</StatusStripValue>
                </StatusStripCell>
                <StatusStripCell
                  render={
                    <a
                      href="#quarantined-facts"
                      onClick={(e) => {
                        e.preventDefault();
                        selectFirstByFilter((n) => n.kind === 'Fact' && n.status === 'quarantined');
                      }}
                    />
                  }
                >
                  <StatusStripLabel>Quarantined</StatusStripLabel>
                  <StatusStripValue className={counts.facts_quarantined > 0 ? 'text-fail-text' : undefined}>
                    {counts.facts_quarantined}
                  </StatusStripValue>
                </StatusStripCell>
                <StatusStripCell
                  render={
                    <a
                      href="#decisions-ok"
                      onClick={(e) => {
                        e.preventDefault();
                        selectFirstByFilter((n) => n.kind === 'Decision' && n.status === 'ok');
                      }}
                    />
                  }
                >
                  <StatusStripLabel>Decisions ok</StatusStripLabel>
                  <StatusStripValue>{counts.decisions_ok}</StatusStripValue>
                </StatusStripCell>
                <StatusStripCell
                  selected={counts.decisions_poisoned > 0}
                  render={
                    <a
                      href="#poisoned-decisions"
                      onClick={(e) => {
                        e.preventDefault();
                        selectFirstByFilter((n) => n.kind === 'Decision' && n.status === 'poisoned');
                      }}
                    />
                  }
                >
                  <StatusStripLabel>Poisoned decisions</StatusStripLabel>
                  <StatusStripValue className={counts.decisions_poisoned > 0 ? 'text-fail-text' : undefined}>
                    {counts.decisions_poisoned}
                  </StatusStripValue>
                </StatusStripCell>
              </StatusStrip>

              {/* Bitemporal scrubber */}
              <TimeSlider
                timeline={graph?.timeline ?? []}
                at={at}
                mode={mode}
                onAtChange={setAt}
                onModeChange={setMode}
              />

              {/* Main graph + inspector workspace */}
              <main className="grid grid-cols-1 items-start gap-4 lg:grid-cols-12">
                <div className="min-w-0 lg:col-span-8">
                  <GraphView
                    nodes={graph?.nodes ?? []}
                    edges={graph?.edges ?? []}
                    selectedNodeId={selectedNodeId}
                    trace={trace}
                    theme={theme}
                    loading={loading}
                    onSelectNode={handleSelectNode}
                    onClearTrace={() => {
                      setTrace(null);
                      setSelectedNodeId(null);
                    }}
                    onRefresh={() => setRefreshTick((t) => t + 1)}
                  />
                </div>

                <div className="min-w-0 lg:col-span-4">
                  <Inspector
                    selectedNode={selectedNode}
                    allNodes={graph?.nodes ?? []}
                    allEdges={graph?.edges ?? []}
                    trace={trace}
                    traceLoading={traceLoading}
                    quarantineResult={quarantineResult}
                    quarantinePending={quarantinePending}
                    quarantineError={quarantineError}
                    onSelectNode={handleSelectNode}
                    onQuarantine={handleQuarantine}
                  />
                </div>
              </main>
            </>
          )}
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
      </SodiumPortalProvider>
    </div>
  );
}
