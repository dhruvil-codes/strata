import { useRef } from 'react';
import { CodeBlock } from '@/components/sodium/ui/code-block';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/sodium/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/sodium/ui/tabs';

interface AgentModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  cypherUsed: string;
  cypherSource: 'graph' | 'trace';
  dbPath: string | null;
}

const INSTALL_COMMAND = `$ strata install
$ strata`;

const AGENT_PROMPT_SNIPPET = `Before making changes, call strata_context (or strata_recall) to load verified project memory.
Save architectural facts, constraints, or bug fixes with strata_remember (or strata_remember_batch for multiple items + decisions).
After shipping a non-trivial change, link it with strata_record_decision. If a memory turns out to be wrong, use strata_trace and strata_quarantine to roll it back.`;

const MCP_CONFIG_SNIPPET = JSON.stringify(
  {
    mcpServers: {
      strata: {
        command: 'strata',
        args: ['mcp'],
      },
    },
  },
  null,
  2,
);

export function AgentModal({
  open,
  onOpenChange,
  cypherUsed,
  cypherSource,
  dbPath,
}: AgentModalProps) {
  const firstTabRef = useRef<HTMLButtonElement | null>(null);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" initialFocus={firstTabRef}>
        <DialogHeader meta={dbPath ?? 'strata.rl'}>
          <DialogTitle>Connect your coding agent</DialogTitle>
        </DialogHeader>

        <DialogBody className="flex flex-col gap-4">
          <DialogDescription>
            Connect Claude Code, Codex, Cursor, Factory Droid, Windsurf, Gemini CLI, or Antigravity to this local memory file.
          </DialogDescription>

          <Tabs defaultValue="install">
            <TabsList>
              <TabsTrigger ref={firstTabRef} value="install">Quick setup</TabsTrigger>
              <TabsTrigger value="prompt">Tell your agent</TabsTrigger>
              <TabsTrigger value="mcp">MCP config</TabsTrigger>
              <TabsTrigger value="cypher">Live Cypher</TabsTrigger>
            </TabsList>

            <TabsContent value="install" className="flex flex-col gap-3 pt-3">
              <p className="type-body-sm text-text-2">
                Run once in your project folder. Creates <code>strata.rl</code>, wires MCP configs and Claude Code session hooks, and opens this view.
              </p>
              <CodeBlock variant="command" code={INSTALL_COMMAND} />
            </TabsContent>

            <TabsContent value="prompt" className="flex flex-col gap-3 pt-3">
              <p className="type-body-sm text-text-2">
                Paste this into any chat if your agent is not automatically reading or saving memories yet.
              </p>
              <CodeBlock code={AGENT_PROMPT_SNIPPET} filename="agent-prompt.txt" />
            </TabsContent>

            <TabsContent value="mcp" className="flex flex-col gap-3 pt-3">
              <p className="type-body-sm text-text-2">
                Add this entry to your editor&apos;s MCP config to connect manually.
              </p>
              <CodeBlock code={MCP_CONFIG_SNIPPET} language="json" filename=".mcp.json" />
            </TabsContent>

            <TabsContent value="cypher" className="flex flex-col gap-3 pt-3">
              <p className="type-body-sm text-text-2">
                {cypherSource === 'trace'
                  ? 'Parameterized Relate Cypher queries executed to trace this item and what it affected.'
                  : 'Parameterized Relate Cypher queries executed to load this timeline view.'}
              </p>
              <CodeBlock
                code={cypherUsed || '// No Cypher query loaded yet'}
                language="sql"
                filename={cypherSource === 'trace' ? 'trace.cypher' : 'graph_as_of.cypher'}
              />
            </TabsContent>
          </Tabs>
        </DialogBody>

        <DialogFooter meta="Local single-file Relate store">
          <DialogClose>Close</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
