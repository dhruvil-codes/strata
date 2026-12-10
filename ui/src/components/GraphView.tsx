import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ForceGraph2D, { type ForceGraphMethods, type LinkObject, type NodeObject } from 'react-force-graph-2d';
import type { EdgeType, GraphEdge, GraphNode, TraceResponse } from '@/api';
import { Close, ExpandAll, Icon, Renew, Search } from '@/components/sodium/icon';
import { Button } from '@/components/sodium/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyIcon, EmptyTitle } from '@/components/sodium/ui/empty-state';
import { Field, FieldLabel } from '@/components/sodium/ui/field';
import { Frame, FrameActions, FrameBody, FrameHeader, FrameTitle, FrameValue } from '@/components/sodium/ui/frame';
import { Input } from '@/components/sodium/ui/input';
import { Tag } from '@/components/sodium/ui/tag';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/sodium/ui/tooltip';
import { readGraphTokens, resolveNodeVisual, type GraphPalette } from '@/lib/graph-tokens';
import { edgeLabel, formatNodeHeadline, kindLabel } from '@/lib/labels';

interface GraphViewProps {
  nodes: GraphNode[];
  edges: GraphEdge[];
  hasAnyMemories: boolean;
  selectedNodeId: string | null;
  trace: TraceResponse | null;
  searchQuery: string;
  searchLoading: boolean;
  searchMatchedIds: Set<string> | null;
  storeKey: string;
  theme: 'dark' | 'light';
  loading: boolean;
  demoSeeding: boolean;
  onSearchQueryChange: (next: string) => void;
  onClearSearch: () => void;
  onSelectNode: (nodeId: string) => void;
  onClearTrace: () => void;
  onRefresh: () => void;
  onSeedDemo: () => void;
  onConnectAgent: () => void;
}

type CanvasNode = NodeObject<GraphNode>;
type CanvasLink = LinkObject<GraphNode, GraphEdge>;

interface ForceNodeLike {
  x?: number;
  y?: number;
  vx?: number;
  vy?: number;
}

function createGravityForce(strength = 0.1) {
  let forceNodes: ForceNodeLike[] = [];
  const force = (alpha: number) => {
    const k = strength * alpha;
    for (const node of forceNodes) {
      node.vx = (node.vx ?? 0) - (node.x ?? 0) * k;
      node.vy = (node.vy ?? 0) - (node.y ?? 0) * k;
    }
  };
  force.initialize = (nextNodes: ForceNodeLike[]) => {
    forceNodes = nextNodes;
  };
  return force;
}

function createCollisionForce(minDistance = 36) {
  let forceNodes: ForceNodeLike[] = [];
  const force = (alpha: number) => {
    const count = forceNodes.length;
    for (let i = 0; i < count; i += 1) {
      const a = forceNodes[i];
      const ax = a.x ?? 0;
      const ay = a.y ?? 0;
      for (let j = i + 1; j < count; j += 1) {
        const b = forceNodes[j];
        let dx = (b.x ?? 0) - ax;
        let dy = (b.y ?? 0) - ay;
        let dist = Math.hypot(dx, dy);
        if (dist < 0.01) {
          dx = 0.5;
          dy = 0.5;
          dist = Math.hypot(dx, dy);
        }
        if (dist < minDistance) {
          const push = ((minDistance - dist) / dist) * 0.45 * alpha;
          const ox = dx * push;
          const oy = dy * push;
          a.vx = (a.vx ?? 0) - ox;
          a.vy = (a.vy ?? 0) - oy;
          b.vx = (b.vx ?? 0) + ox;
          b.vy = (b.vy ?? 0) + oy;
        }
      }
    }
  };
  force.initialize = (nextNodes: ForceNodeLike[]) => {
    forceNodes = nextNodes;
  };
  return force;
}

function getEndpointId(endpoint: string | number | CanvasNode | undefined): string {
  if (typeof endpoint === 'string') return endpoint;
  if (typeof endpoint === 'number') return String(endpoint);
  return endpoint?.id ?? '';
}

function truncateLabel(text: string, maxLen = 28): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 1)}...`;
}

function drawNodeShape(
  ctx: CanvasRenderingContext2D,
  shape: ReturnType<typeof resolveNodeVisual>['shape'],
  x: number,
  y: number,
  size: number,
  fill: string,
  stroke: string,
  scale: number,
) {
  ctx.lineWidth = 1.5 / scale;
  ctx.fillStyle = fill;
  ctx.strokeStyle = stroke;

  switch (shape) {
    case 'square':
      ctx.fillRect(x - size, y - size, size * 2, size * 2);
      ctx.strokeRect(x - size, y - size, size * 2, size * 2);
      break;
    case 'hollow-square':
      ctx.fillRect(x - size, y - size, size * 2, size * 2);
      ctx.save();
      ctx.setLineDash([2.5, 2]);
      ctx.strokeRect(x - size, y - size, size * 2, size * 2);
      ctx.restore();
      break;
    case 'crossed-square':
      ctx.fillRect(x - size, y - size, size * 2, size * 2);
      ctx.strokeRect(x - size, y - size, size * 2, size * 2);
      ctx.beginPath();
      ctx.moveTo(x - size, y - size);
      ctx.lineTo(x + size, y + size);
      ctx.moveTo(x + size, y - size);
      ctx.lineTo(x - size, y + size);
      ctx.stroke();
      break;
    case 'diamond':
      ctx.beginPath();
      ctx.moveTo(x, y - size * 1.25);
      ctx.lineTo(x + size * 1.25, y);
      ctx.lineTo(x, y + size * 1.25);
      ctx.lineTo(x - size * 1.25, y);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      break;
    case 'triangle':
      ctx.beginPath();
      ctx.moveTo(x, y - size * 1.25);
      ctx.lineTo(x + size * 1.2, y + size);
      ctx.lineTo(x - size * 1.2, y + size);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      break;
    case 'bar':
      ctx.fillRect(x - size * 1.3, y - size * 0.65, size * 2.6, size * 1.3);
      ctx.strokeRect(x - size * 1.3, y - size * 0.65, size * 2.6, size * 1.3);
      break;
  }
}

export function GraphView({
  nodes,
  edges,
  selectedNodeId,
  trace,
  searchQuery,
  searchLoading,
  searchMatchedIds,
  hasAnyMemories,
  storeKey,
  theme,
  loading,
  demoSeeding,
  onSearchQueryChange,
  onClearSearch,
  onSelectNode,
  onClearTrace,
  onRefresh,
  onSeedDemo,
  onConnectAgent,
}: GraphViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const fgRef = useRef<ForceGraphMethods<CanvasNode, CanvasLink> | undefined>(undefined);
  const posCacheRef = useRef<Map<string, { x: number; y: number }>>(new Map());
  const lastStoreKeyRef = useRef<string>(storeKey);
  const [size, setSize] = useState({ width: 640, height: 520 });
  const [palette, setPalette] = useState<GraphPalette | null>(null);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updatePalette = () => {
      setPalette(readGraphTokens(el));
    };
    const frameId = requestAnimationFrame(updatePalette);
    return () => cancelAnimationFrame(frameId);
  }, [theme]);

  const handleZoomToFit = useCallback(() => {
    const fg = fgRef.current;
    if (!fg) return;
    fg.zoomToFit(300, 52);
    window.setTimeout(() => {
      const currentZoom = fg.zoom();
      if (typeof currentZoom === 'number' && currentZoom > 1.6) {
        fg.zoom(1.6, 160);
      }
    }, 320);
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    let resizeTimer: number | null = null;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      const nextWidth = Math.floor(rect.width);
      const nextHeight = Math.floor(rect.height);
      if (nextWidth > 0 && nextHeight > 0) {
        setSize((prev) =>
          prev.width === nextWidth && prev.height === nextHeight
            ? prev
            : { width: nextWidth, height: nextHeight },
        );
        if (resizeTimer !== null) window.clearTimeout(resizeTimer);
        resizeTimer = window.setTimeout(() => {
          handleZoomToFit();
        }, 220);
      }
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => {
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      observer.disconnect();
    };
  }, [handleZoomToFit]);

  const graphData = useMemo(() => {
    if (lastStoreKeyRef.current !== storeKey) {
      posCacheRef.current.clear();
      lastStoreKeyRef.current = storeKey;
    }
    const cache = posCacheRef.current;
    const nodeIds = new Set(nodes.map((n) => n.id));
    return {
      nodes: nodes.map((n) => {
        const prev = cache.get(n.id);
        return prev ? { ...n, x: prev.x, y: prev.y } : { ...n };
      }),
      links: edges
        .filter((e) => nodeIds.has(e.source) && nodeIds.has(e.target))
        .map((e) => ({ ...e })),
    };
  }, [nodes, edges, storeKey]);

  const hasTrace = Boolean(trace && trace.highlighted_node_ids.length > 0);
  const hasSearchHighlight = !hasTrace && searchMatchedIds !== null;

  const highlightedNodes = useMemo(() => {
    if (hasTrace) {
      const set = new Set<string>(trace?.highlighted_node_ids ?? []);
      if (selectedNodeId) set.add(selectedNodeId);
      return set;
    }
    if (searchMatchedIds !== null) {
      const set = new Set<string>(searchMatchedIds);
      if (selectedNodeId) set.add(selectedNodeId);
      return set;
    }
    const set = new Set<string>();
    if (selectedNodeId) set.add(selectedNodeId);
    return set;
  }, [hasTrace, trace, searchMatchedIds, selectedNodeId]);

  const highlightedEdges = useMemo(() => {
    const set = new Set<string>();
    for (const pair of trace?.highlighted_edge_pairs ?? []) {
      set.add(`${pair.source}->${pair.target}:${pair.type}`);
    }
    return set;
  }, [trace]);

  const nodeSignature = useMemo(
    () => `${storeKey}:${nodes.map((n) => n.id).join(',')}`,
    [storeKey, nodes],
  );

  useEffect(() => {
    const fg = fgRef.current;
    if (!fg || nodes.length === 0) return;

    const chargeForce = fg.d3Force('charge') as { strength?: (n: number) => void } | undefined;
    if (chargeForce?.strength) {
      chargeForce.strength(-300);
    }
    const linkForce = fg.d3Force('link') as { distance?: (n: number) => void } | undefined;
    if (linkForce?.distance) {
      linkForce.distance(96);
    }
    fg.d3Force('strataGravity', createGravityForce(0.04) as never);
    fg.d3Force('strataCollision', createCollisionForce(38) as never);
    fg.d3ReheatSimulation();

    const timer = window.setTimeout(() => {
      handleZoomToFit();
    }, 120);
    return () => window.clearTimeout(timer);
  }, [nodeSignature, nodes.length, handleZoomToFit]);

  useEffect(() => {
    if (!selectedNodeId) return;
    const fg = fgRef.current;
    if (!fg) return;
    const target = graphData.nodes.find((n) => n.id === selectedNodeId) as CanvasNode | undefined;
    if (target && typeof target.x === 'number' && typeof target.y === 'number') {
      fg.centerAt(target.x, target.y, 280);
    }
  }, [selectedNodeId, graphData.nodes]);

  const paintNode = useCallback(
    (nodeObj: CanvasNode, ctx: CanvasRenderingContext2D, globalScale: number) => {
      if (!palette) return;
      const x = nodeObj.x ?? 0;
      const y = nodeObj.y ?? 0;
      if (nodeObj.id && Number.isFinite(x) && Number.isFinite(y)) {
        posCacheRef.current.set(String(nodeObj.id), { x, y });
      }
      const visual = resolveNodeVisual(nodeObj, palette);
      const isSelected = nodeObj.id === selectedNodeId;
      const isHighlighted = highlightedNodes.has(nodeObj.id);
      const dimmed = (hasTrace || hasSearchHighlight) && !isHighlighted;
      const scale = Math.max(globalScale, 0.65);
      const baseSize = (isSelected ? 8.5 : nodeObj.kind === 'Entity' ? 8 : 7) / scale;

      ctx.save();
      if (dimmed) {
        ctx.globalAlpha = 0.22;
      }

      if (isSelected || isHighlighted) {
        const pad = (isSelected ? 5 : 3.5) / scale;
        ctx.fillStyle = palette.selected;
        ctx.fillRect(
          x - baseSize - pad,
          y - baseSize - pad,
          (baseSize + pad) * 2,
          (baseSize + pad) * 2,
        );
        ctx.strokeStyle = isSelected ? palette.accentEdge : palette.lineControl;
        ctx.lineWidth = (isSelected ? 1.5 : 1) / scale;
        ctx.strokeRect(
          x - baseSize - pad,
          y - baseSize - pad,
          (baseSize + pad) * 2,
          (baseSize + pad) * 2,
        );
      }

      drawNodeShape(ctx, visual.shape, x, y, baseSize, visual.fill, visual.stroke, scale);

      const isHovered = nodeObj.id === hoveredNodeId;
      const showLabel =
        nodes.length <= 24 ||
        globalScale >= 1.15 ||
        isSelected ||
        isHighlighted ||
        isHovered ||
        nodeObj.kind === 'Entity' ||
        nodeObj.kind === 'Decision';

      if (showLabel) {
        const fontSize = 11 / scale;
        const subFontSize = 9 / scale;
        ctx.font = `400 ${fontSize}px ${palette.fontMono}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';

        const shortText = truncateLabel(formatNodeHeadline(nodeObj), 22);
        const subText = kindLabel(nodeObj.kind, nodeObj.status).toUpperCase();
        const textY = y + baseSize + 5 / scale;

        const primaryWidth = ctx.measureText(shortText).width;
        ctx.font = `400 ${subFontSize}px ${palette.fontMono}`;
        const subWidth = ctx.measureText(subText).width;
        const boxW = Math.max(primaryWidth, subWidth) + 8 / scale;
        const boxH = fontSize + subFontSize + 6 / scale;

        ctx.fillStyle = palette.page;
        ctx.fillRect(x - boxW / 2, textY - 2 / scale, boxW, boxH);

        ctx.font = `400 ${fontSize}px ${palette.fontMono}`;
        ctx.fillStyle = visual.textColor;
        ctx.fillText(shortText, x, textY);

        ctx.font = `400 ${subFontSize}px ${palette.fontMono}`;
        ctx.fillStyle = palette.text3;
        ctx.fillText(subText, x, textY + fontSize + 2 / scale);
      }

      ctx.restore();
    },
    [palette, selectedNodeId, hoveredNodeId, highlightedNodes, hasTrace, hasSearchHighlight, nodes.length],
  );

  const paintNodePointerArea = useCallback(
    (nodeObj: CanvasNode, color: string, ctx: CanvasRenderingContext2D) => {
      const x = nodeObj.x ?? 0;
      const y = nodeObj.y ?? 0;
      ctx.fillStyle = color;
      ctx.fillRect(x - 16, y - 16, 32, 32);
    },
    [],
  );

  const paintLink = useCallback(
    (linkObj: CanvasLink, ctx: CanvasRenderingContext2D, globalScale: number) => {
      if (!palette) return;
      const src = linkObj.source as CanvasNode;
      const tgt = linkObj.target as CanvasNode;
      if (src.x === undefined || src.y === undefined || tgt.x === undefined || tgt.y === undefined) {
        return;
      }

      const scale = Math.max(globalScale, 0.65);
      const srcId = getEndpointId(linkObj.source);
      const tgtId = getEndpointId(linkObj.target);
      const edgeType = linkObj.type as EdgeType;
      const edgeKey = `${srcId}->${tgtId}:${edgeType}`;
      const isHighlighted = highlightedEdges.has(edgeKey);
      const touchesSelected = srcId === selectedNodeId || tgtId === selectedNodeId;
      const matchesSearch =
        hasSearchHighlight && (highlightedNodes.has(srcId) || highlightedNodes.has(tgtId));
      const dimmed = (hasTrace && !isHighlighted) || (hasSearchHighlight && !matchesSearch);

      let stroke = palette.lineControl;
      if (edgeType === 'REJECTS') stroke = palette.fail;
      else if (edgeType === 'SUPERSEDES') stroke = palette.warn;
      else if (isHighlighted || touchesSelected) stroke = palette.accentEdge;

      ctx.save();
      ctx.globalAlpha = dimmed ? 0.14 : isHighlighted || touchesSelected ? 1 : 0.7;
      ctx.strokeStyle = stroke;
      ctx.lineWidth = (isHighlighted || touchesSelected ? 1.6 : 1) / scale;

      if (edgeType === 'SUPERSEDES') {
        ctx.setLineDash([4 / scale, 3 / scale]);
      }

      ctx.beginPath();
      ctx.moveTo(src.x, src.y);
      ctx.lineTo(tgt.x, tgt.y);
      ctx.stroke();
      ctx.setLineDash([]);

      const angle = Math.atan2(tgt.y - src.y, tgt.x - src.x);
      const arrowDist = 13 / scale;
      const tipX = tgt.x - Math.cos(angle) * arrowDist;
      const tipY = tgt.y - Math.sin(angle) * arrowDist;
      const arrowLen = 6 / scale;

      ctx.fillStyle = stroke;
      ctx.beginPath();
      ctx.moveTo(tipX, tipY);
      ctx.lineTo(
        tipX - arrowLen * Math.cos(angle - Math.PI / 6),
        tipY - arrowLen * Math.sin(angle - Math.PI / 6),
      );
      ctx.lineTo(
        tipX - arrowLen * Math.cos(angle + Math.PI / 6),
        tipY - arrowLen * Math.sin(angle + Math.PI / 6),
      );
      ctx.closePath();
      ctx.fill();

      if (isHighlighted || touchesSelected) {
        const midX = (src.x + tgt.x) / 2;
        const midY = (src.y + tgt.y) / 2;
        const labelSize = 9 / scale;
        const text = edgeLabel(edgeType);
        ctx.font = `400 ${labelSize}px ${palette.fontMono}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const w = ctx.measureText(text).width;
        ctx.fillStyle = palette.page;
        ctx.fillRect(
          midX - w / 2 - 3 / scale,
          midY - labelSize / 2 - 1 / scale,
          w + 6 / scale,
          labelSize + 2 / scale,
        );
        ctx.fillStyle = isHighlighted ? palette.text1 : palette.text3;
        ctx.fillText(text, midX, midY);
      }

      ctx.restore();
    },
    [palette, highlightedEdges, highlightedNodes, selectedNodeId, hasTrace, hasSearchHighlight],
  );

  const clearCanvasFrame = useCallback(
    (ctx: CanvasRenderingContext2D) => {
      if (!palette?.page) return;
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = palette.page;
      ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
      ctx.restore();
    },
    [palette],
  );

  return (
    <Frame aria-label="Memory provenance graph" className="flex h-full min-h-0 flex-1 flex-col">
      <FrameHeader>
        <FrameTitle>Memory graph</FrameTitle>
        <FrameValue meta>
          {nodes.length} items / {edges.length} links
        </FrameValue>
        <FrameActions>
          {hasSearchHighlight && searchMatchedIds ? (
            <Tag size="sm" variant="ok">
              {searchMatchedIds.size} matched
            </Tag>
          ) : null}
          <TooltipProvider>
            {hasTrace ? (
              <Button variant="secondary" size="sm" onClick={onClearTrace}>
                <Icon icon={Close} size={14} />
                Clear selection
              </Button>
            ) : null}
            <Tooltip>
              <TooltipTrigger
                render={<Button variant="ghost" size="icon-sm" onClick={handleZoomToFit} />}
              >
                <Icon icon={ExpandAll} size={14} />
              </TooltipTrigger>
              <TooltipContent>Fit graph to view</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger
                render={<Button variant="ghost" size="icon-sm" pending={loading} onClick={onRefresh} />}
              >
                <Icon icon={Renew} size={14} />
              </TooltipTrigger>
              <TooltipContent>Refresh graph</TooltipContent>
            </Tooltip>
          </TooltipProvider>
        </FrameActions>
      </FrameHeader>

      <FrameBody padding="none" className="flex min-h-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center gap-2 border-b border-line bg-panel px-inset py-2">
          <div className="min-w-0 flex-1">
            <Field>
              <FieldLabel className="sr-only">Search memories</FieldLabel>
              <Input
                value={searchQuery}
                onValueChange={(next) => onSearchQueryChange(next)}
                placeholder="Search memories, components, or decisions..."
                leading={<Icon icon={Search} size={14} />}
              />
            </Field>
          </div>
          {searchQuery.trim() ? (
            <div className="flex items-center gap-2">
              <span className="type-caption text-text-2">
                {searchLoading ? 'Searching...' : `${searchMatchedIds?.size ?? 0} matches`}
              </span>
              <Button variant="ghost" size="sm" onClick={onClearSearch}>
                <Icon icon={Close} size={14} />
                Clear
              </Button>
            </div>
          ) : null}
        </div>
        <div ref={containerRef} className="relative min-h-72 flex-1 overflow-hidden bg-page lg:min-h-0">
          {nodes.length === 0 ? (
            <div className="flex h-full min-h-72 items-center justify-center p-6 lg:min-h-0">
              {hasAnyMemories ? (
                <Empty variant="plain" reason="empty">
                  <EmptyIcon />
                  <EmptyHeader>
                    <EmptyTitle>Nothing saved at this checkpoint</EmptyTitle>
                    <EmptyDescription>
                      Move the timeline slider forward, or switch between What agent thought and
                      What was actually true.
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : (
                <Empty variant="plain" reason="empty">
                  <EmptyIcon />
                  <EmptyHeader>
                    <EmptyTitle>No memories yet</EmptyTitle>
                    <EmptyDescription>
                      Your coding agent saves memories here automatically, or load the 4-day sample
                      incident to try time-travel and rollback now.
                    </EmptyDescription>
                  </EmptyHeader>
                  <EmptyContent>
                    <Button
                      variant="primary"
                      size="sm"
                      pending={demoSeeding}
                      pendingLabel="Loading demo"
                      onClick={onSeedDemo}
                    >
                      Load 4-day demo
                    </Button>
                    <Button variant="secondary" size="sm" onClick={onConnectAgent}>
                      Connect agent
                    </Button>
                  </EmptyContent>
                </Empty>
              )}
            </div>
          ) : palette ? (
            <div className="absolute inset-0 overflow-hidden">
              <ForceGraph2D
                ref={fgRef}
                width={size.width}
                height={size.height}
                graphData={graphData}
                backgroundColor={palette.page}
                nodeId="id"
                onRenderFramePre={clearCanvasFrame}
                nodeCanvasObject={paintNode}
                nodePointerAreaPaint={paintNodePointerArea}
                linkCanvasObject={paintLink}
                linkCanvasObjectMode={() => 'replace'}
                warmupTicks={40}
                cooldownTicks={60}
                d3AlphaDecay={0.05}
                d3VelocityDecay={0.35}
                onEngineStop={handleZoomToFit}
                onNodeHover={(nodeObj) => {
                  setHoveredNodeId(nodeObj?.id ? String(nodeObj.id) : null);
                }}
                onNodeClick={(nodeObj) => {
                  if (nodeObj.id) {
                    onSelectNode(String(nodeObj.id));
                  }
                }}
              />
            </div>
          ) : null}
        </div>

        <div className="rule-row flex flex-wrap items-center gap-x-4 gap-y-1.5 bg-panel px-inset py-2">
          <LegendItem label="Component" swatchClass="border border-text-1 bg-panel" />
          <LegendItem label="Source" swatchClass="border border-warn bg-warn-tint" />
          <LegendItem label="Active" swatchClass="border border-ok bg-ok" />
          <LegendItem label="Replaced" swatchClass="border border-dashed border-text-3 bg-page" />
          <LegendItem label="Decision" swatchClass="border border-text-1 bg-accent-fill" />
          {nodes.some((n) => n.kind === 'Fact' && n.status === 'quarantined') ? (
            <LegendItem label="Blocked" swatchClass="border border-fail bg-fail-tint" />
          ) : null}
          {nodes.some((n) => n.kind === 'Decision' && n.status === 'poisoned') ? (
            <LegendItem label="Needs review" swatchClass="border border-fail bg-fail" />
          ) : null}
          {nodes.some((n) => n.kind === 'Review') ? (
            <LegendItem label="Undo record" swatchClass="border border-text-1 bg-warn" />
          ) : null}
        </div>
      </FrameBody>
    </Frame>
  );
}

function LegendItem({ label, swatchClass }: { label: string; swatchClass: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span aria-hidden="true" className={`inline-block size-2.5 shrink-0 ${swatchClass}`} />
      <span className="type-micro text-text-2">{label}</span>
    </span>
  );
}
