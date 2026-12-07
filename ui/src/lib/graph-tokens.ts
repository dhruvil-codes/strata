import type { GraphNode } from '@/api';

export interface GraphPalette {
  page: string;
  panel: string;
  well: string;
  line: string;
  lineControl: string;
  text1: string;
  text2: string;
  text3: string;
  accent: string;
  accentText: string;
  accentEdge: string;
  ok: string;
  okTint: string;
  warn: string;
  warnTint: string;
  fail: string;
  failTint: string;
  selected: string;
  fontMono: string;
  fontSans: string;
}

export type CanvasNodeShape =
  | 'square'
  | 'hollow-square'
  | 'crossed-square'
  | 'diamond'
  | 'triangle'
  | 'bar';

export interface NodeVisualStyle {
  shape: CanvasNodeShape;
  fill: string;
  stroke: string;
  textColor: string;
}

function readVar(styles: CSSStyleDeclaration, name: string): string {
  return styles.getPropertyValue(name).trim();
}

export function readGraphTokens(element: HTMLElement | null): GraphPalette {
  const scope = element?.closest<HTMLElement>('.sodium') ?? document.querySelector<HTMLElement>('.sodium') ?? document.documentElement;
  const styles = getComputedStyle(scope);

  return {
    page: readVar(styles, '--page'),
    panel: readVar(styles, '--panel'),
    well: readVar(styles, '--well'),
    line: readVar(styles, '--line'),
    lineControl: readVar(styles, '--line-control'),
    text1: readVar(styles, '--text-1'),
    text2: readVar(styles, '--text-2'),
    text3: readVar(styles, '--text-3'),
    accent: readVar(styles, '--accent'),
    accentText: readVar(styles, '--accent-text'),
    accentEdge: readVar(styles, '--accent-edge'),
    ok: readVar(styles, '--ok'),
    okTint: readVar(styles, '--ok-tint'),
    warn: readVar(styles, '--warn'),
    warnTint: readVar(styles, '--warn-tint'),
    fail: readVar(styles, '--fail'),
    failTint: readVar(styles, '--fail-tint'),
    selected: readVar(styles, '--selected'),
    fontMono: readVar(styles, '--font-mono') || 'monospace',
    fontSans: readVar(styles, '--font-sans') || 'sans-serif',
  };
}

export function resolveNodeVisual(node: GraphNode, palette: GraphPalette): NodeVisualStyle {
  switch (node.kind) {
    case 'Entity':
      return {
        shape: 'square',
        fill: palette.panel,
        stroke: palette.text1,
        textColor: palette.text1,
      };
    case 'Episode':
      return {
        shape: 'diamond',
        fill: palette.warnTint,
        stroke: palette.warn,
        textColor: palette.text2,
      };
    case 'Fact':
      if (node.status === 'quarantined') {
        return {
          shape: 'crossed-square',
          fill: palette.failTint,
          stroke: palette.fail,
          textColor: palette.fail,
        };
      }
      if (node.status === 'superseded') {
        return {
          shape: 'hollow-square',
          fill: palette.page,
          stroke: palette.text3,
          textColor: palette.text3,
        };
      }
      return {
        shape: 'square',
        fill: palette.ok,
        stroke: palette.ok,
        textColor: palette.text1,
      };
    case 'Decision':
      if (node.status === 'poisoned' || node.status === 'quarantined') {
        return {
          shape: 'triangle',
          fill: palette.fail,
          stroke: palette.fail,
          textColor: palette.fail,
        };
      }
      return {
        shape: 'triangle',
        fill: palette.accent,
        stroke: palette.text1,
        textColor: palette.text1,
      };
    case 'Review':
      return {
        shape: 'bar',
        fill: palette.warn,
        stroke: palette.text1,
        textColor: palette.text2,
      };
  }
}
