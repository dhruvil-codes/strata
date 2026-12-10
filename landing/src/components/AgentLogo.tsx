import claudecode from '../logos/claudecode.svg?raw';
import claudecodeColor from '../logos/claudecode-color.svg?raw';
import cursor from '../logos/cursor.svg?raw';
import windsurf from '../logos/windsurf.svg?raw';
import codex from '../logos/codex.svg?raw';
import codexColor from '../logos/codex-color.svg?raw';
import geminicli from '../logos/geminicli.svg?raw';
import geminicliColor from '../logos/geminicli-color.svg?raw';
import antigravity from '../logos/antigravity.svg?raw';
import antigravityColor from '../logos/antigravity-color.svg?raw';

export const AGENT_LOGOS = {
  'Claude Code': { mono: claudecode, color: claudecodeColor },
  Cursor: { mono: cursor, color: null },
  Windsurf: { mono: windsurf, color: null },
  Codex: { mono: codex, color: codexColor },
  'Gemini CLI': { mono: geminicli, color: geminicliColor },
  Antigravity: { mono: antigravity, color: antigravityColor },
} as const;

export type AgentName = keyof typeof AGENT_LOGOS;
export const AGENT_NAMES = Object.keys(AGENT_LOGOS) as AgentName[];

// SVG strings are bundled local assets from @lobehub/icons-static-svg (MIT), not user input.
export function AgentLogo({ name, size = 16, color = false, hoverColor = false }: { name: AgentName; size?: number; color?: boolean; hoverColor?: boolean }) {
  const logo = AGENT_LOGOS[name];
  return (
    <span
      aria-hidden="true"
      data-color={color && !!logo.color}
      data-hover={hoverColor && !!logo.color}
      className="logo-wrap relative inline-flex shrink-0"
      style={{ width: size, height: size, fontSize: size }}
    >
      <span className="logo-mono absolute inset-0 inline-flex" dangerouslySetInnerHTML={{ __html: logo.mono }} />
      {logo.color && <span className="logo-color absolute inset-0 inline-flex" dangerouslySetInnerHTML={{ __html: logo.color }} />}
    </span>
  );
}
