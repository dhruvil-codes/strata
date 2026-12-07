import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ForceGraph2D, { type ForceGraphMethods, type LinkObject, type NodeObject } from 'react-force-graph-2d';
import type { EdgeType, GraphEdge, GraphNode, TraceResponse } from '@/api';
import { Close, ExpandAll, Icon, Renew } from '@/components/sodium/icon';
import { Button } from '@/components/sodium/ui/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyIcon, EmptyTitle } from '@/components/sodium/ui/empty-state';
import { Frame, FrameActions, FrameBody, FrameHeader, FrameTitle, FrameValue } from '@/components/sodium/ui/frame';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/sodium/ui/tooltip';
import { readGraphTokens, resolveNodeVisual, type GraphPalette } from '@/lib/graph-tokens';

interface GraphViewProps {
  nodes: GraphNode[];
  edges: GraphEdge[];
  selectedNodeId: string | null;
  trace: TraceResponse | null;
  theme: 'dark' | 'light';
  loading: boolean;
  onSelectNode: (nodeId: string) => void;
  onClearTrace: () => void;
  onRefresh: () => void;
}

type CanvasNode = NodeObject<GraphNode>;
type CanvasLink = LinkObject<GraphNode, GraphEdge>;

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
  theme,
  loading,
  onSelectNode,
  onClearTrace,
  onRefresh,
}: GraphViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const fgRef = useRef<ForceGraphMethods<CanvasNode, CanvasLink> | undefined>(undefined);
  const [size, setSize] = useState({ width: 640, height: 520 });
  const [palette, setPalette] = useState<GraphPalette | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updatePalette = () => {
      setPalette(readGraphTokens(el));
    };
    const frameId = requestAnimationFrame(updatePalette);
    return () => cancelAnimationFrame(frameId);
  }, [theme]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setSize({
          width: Math.floor(rect.width),
          height: Math.max(420, Math.floor(rect.height)),
        });
      }
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const graphData = useMemo(() => {
    const nodeIds = new Set(nodes.map((n) => n.id));
    return {
      nodes: nodes.map((n) => ({ ...n })),
      links: edges
        .filter((e) => nodeIds.has(e.source) && nodeIds.has(e.target))
        .map((e) => ({ ...e })),
    };
  }, [nodes, edges]);

  const highlightedNodes = useMemo(() => {
    const set = new Set<string>(trace?.highlighted_node_ids ?? []);
    if (selectedNodeId) set.add(selectedNodeId);
    return set;
  }, [trace, selectedNodeId]);

  const highlightedEdges = useMemo(() => {
    const set = new Set<string>();
    for (const pair of trace?.highlighted_edge_pairs ?? []) {
      set.add(`${pair.source}->${pair.target}:${pair.type}`);
    }
    return set;
  }, [trace]);

  const hasTrace = Boolean(trace && trace.highlighted_node_ids.length > 0);

  const handleZoomToFit = useCallback(() => {
    const fg = fgRef.current;
    if (!fg) return;
    fg.zoomToFit(280, 72);
    window.setTimeout(() => {
      const currentZoom = fg.zoom();
      if (typeof currentZoom === 'number' && currentZoom > 1.75) {
        fg.zoom(1.75, 160);
      }
    }, 300);
  }, []);

  useEffect(() => {
    const fg = fgRef.current;
    if (!fg || nodes.length === 0) return;

    const chargeForce = fg.d3Force('charge') as { strength?: (n: number) => void } | undefined;
    if (chargeForce?.strength) {
      chargeForce.strength(-340);
    }
    const linkForce = fg.d3Force('link') as { distance?: (n: number) => void } | undefined;
    if (linkForce?.distance) {
      linkForce.distance(96);
    }
    fg.d3ReheatSimulation();

    const timer = window.setTimeout(() => {
      handleZoomToFit();
    }, 450);
    return () => window.clearTimeout(timer);
  }, [nodes.length, handleZoomToFit]);

  const paintNode = useCallback(
    (nodeObj: CanvasNode, ctx: CanvasRenderingContext2D, globalScale: number) => {
      if (!palette) return;
      const x = nodeObj.x ?? 0;
      const y = nodeObj.y ?? 0;
      const visual = resolveNodeVisual(nodeObj, palette);
      const isSelected = nodeObj.id === selectedNodeId;
      const isHighlighted = highlightedNodes.has(nodeObj.id);
      const dimmed = hasTrace && !isHighlighted;
      const scale = Math.max(globalScale, 0.65);
      const baseSize = (isSelected ? 8.5 : nodeObj.kind === 'Entity' ? 8 : 7) / scale;

      ctx.save();
      if (dimmed) {
        ctx.globalAlpha = 0.25;
      }

      if (isSelected || isHighlighted) {
        const pad = (isSelected ? 5 : 3.5) / scale;
        ctx.fillStyle = palette.selected;
        ctx.fillRect(x - baseSize - pad, y - baseSize - pad, (baseSize + pad) * 2, (baseSize + pad) * 2);
        ctx.strokeStyle = isSelected ? palette.accentEdge : palette.lineControl;
        ctx.lineWidth = (isSelected ? 1.5 : 1) / scale;
        ctx.strokeRect(x - baseSize - pad, y - baseSize - pad, (baseSize + pad) * 2, (baseSize + pad) * 2);
      }

      drawNodeShape(ctx, visual.shape, x, y, baseSize, visual.fill, visual.stroke, scale);

      const fontSize = 11 / scale;
      const subFontSize = 9 / scale;
      ctx.font = `400 ${fontSize}px ${palette.fontMono}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';

      const kindTag = nodeObj.kind.toUpperCase();
      const shortText = truncateLabel(nodeObj.label, 24);
      const subText = nodeObj.status ? `${kindTag} / ${nodeObj.status.toUpperCase()}` : kindTag;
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

      ctx.restore();
    },
    [palette, selectedNodeId, highlightedNodes, hasTrace],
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
      const dimmed = hasTrace && !isHighlighted;

      let stroke = palette.lineControl;
      if (edgeType === 'REJECTS') stroke = palette.fail;
      else if (edgeType === 'SUPERSEDES') stroke = palette.warn;
      else if (isHighlighted || touchesSelected) stroke = palette.accentEdge;

      ctx.save();
      ctx.globalAlpha = dimmed ? 0.16 : isHighlighted || touchesSelected ? 1 : 0.7;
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

      // Directional arrowhead near target node
      const angle = Math.atan2(tgt.y - src.y, tgt.x - src.x);
      const arrowDist = 13 / scale;
      const tipX = tgt.x - Math.cos(angle) * arrowDist;
      const tipY = tgt.y - Math.sin(angle) * arrowDist;
      const arrowLen = 6 / scale;

      ctx.fillStyle = stroke;
      ctx.beginPath();
      ctx.moveTo(tipX, tipY);
      ctx.lineTo(tipX - arrowLen * Math.cos(angle - Math.PI / 6), tipY - arrowLen * Math.sin(angle - Math.PI / 6));
      ctx.lineTo(tipX - arrowLen * Math.cos(angle + Math.PI / 6), tipY - arrowLen * Math.sin(angle + Math.PI / 6));
      ctx.closePath();
      ctx.fill();

      if (isHighlighted || touchesSelected) {
        const midX = (src.x + tgt.x) / 2;
        const midY = (src.y + tgt.y) / 2;
        const labelSize = 9 / scale;
        ctx.font = `400 ${labelSize}px ${palette.fontMono}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const w = ctx.measureText(edgeType).width;
        ctx.fillStyle = palette.page;
        ctx.fillRect(midX - w / 2 - 3 / scale, midY - labelSize / 2 - 1 / scale, w + 6 / scale, labelSize + 2 / scale);
        ctx.fillStyle = isHighlighted ? palette.text1 : palette.text3;
        ctx.fillText(edgeType, midX, midY);
      }

      ctx.restore();
    },
    [palette, highlightedEdges, selectedNodeId, hasTrace],
  );

  return (
    <Frame aria-label="Memory provenance graph" className="min-h-128">
      <FrameHeader>
        <FrameTitle>Memory graph</FrameTitle>
        <FrameValue meta>
          {nodes.length} nodes / {edges.length} edges
        </FrameValue>
        <FrameActions>
          <TooltipProvider>
            {hasTrace ? (
              <Button variant="secondary" size="sm" onClick={onClearTrace}>
                <Icon icon={Close} size={14} />
                Clear trace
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

      <FrameBody padding="none" className="flex flex-1 flex-col">
        <div ref={containerRef} className="relative min-h-112 flex-1 bg-page">
          {nodes.length === 0 ? (
            <div className="flex h-full min-h-112 items-center justify-center p-6">
              <Empty variant="plain" reason="empty">
                <EmptyIcon />
                <EmptyHeader>
                  <EmptyTitle>No graph nodes at this point in time</EmptyTitle>
                  <EmptyDescription>
                    Move the timeline slider forward, switch between Belief and Truth, or record memories from your coding agent.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            </div>
          ) : (
            <ForceGraph2D
              ref={fgRef}
              width={size.width}
              height={size.height}
              graphData={graphData}
              backgroundColor={palette?.page || 'transparent'}
              nodeId="id"
              nodeCanvasObject={paintNode}
              nodePointerAreaPaint={paintNodePointerArea}
              linkCanvasObject={paintLink}
              linkCanvasObjectMode={() => 'replace'}
              cooldownTicks={100}
              d3VelocityDecay={0.35}
              onNodeClick={(nodeObj) => {
                if (nodeObj.id) {
                  onSelectNode(String(nodeObj.id));
                }
              }}
            />
          )}
        </div>

        <div className="rule-row flex flex-wrap items-center gap-x-4 gap-y-1.5 bg-panel px-inset py-2">
          <LegendItem label="Entity" swatchClass="border border-text-1 bg-panel" />
          <LegendItem label="Episode" swatchClass="border border-warn bg-warn-tint" />
          <LegendItem label="Fact active" swatchClass="border border-ok bg-ok" />
          <LegendItem label="Fact superseded" swatchClass="border border-dashed border-text-3 bg-page" />
          <LegendItem label="Fact quarantined" swatchClass="border border-fail bg-fail-tint" />
          <LegendItem label="Decision ok" swatchClass="border border-text-1 bg-accent-fill" />
          <LegendItem label="Decision poisoned" swatchClass="border border-fail bg-fail" />
          <LegendItem label="Review" swatchClass="border border-text-1 bg-warn" />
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
