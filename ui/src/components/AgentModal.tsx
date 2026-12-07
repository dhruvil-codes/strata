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
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg">
        <DialogHeader meta={dbPath ?? 'strata.rl'}>
          <DialogTitle>Connect coding agents</DialogTitle>
        </DialogHeader>

        <DialogBody className="flex flex-col gap-4">
          <DialogDescription>
            Wire any MCP-compatible agent to this single-file Relate store or inspect the live Cypher query powering the current view.
          </DialogDescription>

          <Tabs defaultValue="install">
            <TabsList>
              <TabsTrigger value="install">Install</TabsTrigger>
              <TabsTrigger value="mcp">MCP config</TabsTrigger>
              <TabsTrigger value="cypher">Live Cypher</TabsTrigger>
            </TabsList>

            <TabsContent value="install" className="flex flex-col gap-3 pt-3">
              <p className="type-body-sm text-text-2">
                Initialize the local store, write project MCP configs, and start the unified web app and API server.
              </p>
              <CodeBlock variant="command" code={INSTALL_COMMAND} />
            </TabsContent>

            <TabsContent value="mcp" className="flex flex-col gap-3 pt-3">
              <p className="type-body-sm text-text-2">
                Add this entry to project or editor MCP configuration so Claude Code, Cursor, Gemini CLI, and Codex share one lock-safe store.
              </p>
              <CodeBlock code={MCP_CONFIG_SNIPPET} language="json" filename=".mcp.json" />
            </TabsContent>

            <TabsContent value="cypher" className="flex flex-col gap-3 pt-3">
              <p className="type-body-sm text-text-2">
                {cypherSource === 'trace'
                  ? 'Active provenance and blast-radius query from the selected node.'
                  : 'Active bitemporal graph query for the current timeline and mode.'}
              </p>
              <CodeBlock
                code={cypherUsed || '// No Cypher query loaded yet'}
                language="sql"
                filename={cypherSource === 'trace' ? 'trace.cypher' : 'graph_as_of.cypher'}
              />
            </TabsContent>
          </Tabs>
        </DialogBody>

        <DialogFooter meta="Relate single-file mode">
          <DialogClose>Close</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
