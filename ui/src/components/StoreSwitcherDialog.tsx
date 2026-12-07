import { useEffect, useState } from 'react';
import { formatStoreLabel, openStore, type OpenStoreResponse } from '@/api';
import { DataBase, Icon } from '@/components/sodium/icon';
import { Alert, AlertDescription, AlertTitle } from '@/components/sodium/ui/alert';
import { Button } from '@/components/sodium/ui/button';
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
import { Field, FieldDescription, FieldLabel } from '@/components/sodium/ui/field';
import { Input } from '@/components/sodium/ui/input';
import { Status } from '@/components/sodium/ui/status';
import { Tag } from '@/components/sodium/ui/tag';

interface StoreSwitcherDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currentDbPath: string | null;
  availableStores: string[];
  onSwitched: (result: OpenStoreResponse) => void;
}

export function StoreSwitcherDialog({
  open,
  onOpenChange,
  currentDbPath,
  availableStores,
  onSwitched,
}: StoreSwitcherDialogProps) {
  const [pathInput, setPathInput] = useState(currentDbPath ?? '');
  const [pending, setPending] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setPathInput(currentDbPath ?? '');
      setErrorMessage(null);
    }
  }, [open, currentDbPath]);

  const submitPath = async (targetPath: string) => {
    const trimmed = targetPath.trim();
    if (!trimmed) {
      setErrorMessage('Enter a path to an existing .rl file.');
      return;
    }
    setPending(true);
    setErrorMessage(null);
    try {
      const result = await openStore(trimmed);
      onSwitched(result);
      onOpenChange(false);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to open store file');
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg">
        <DialogHeader meta={formatStoreLabel(currentDbPath)}>
          <DialogTitle>Switch .rl store</DialogTitle>
        </DialogHeader>

        <DialogBody className="flex flex-col gap-4">
          <DialogDescription>
            Open any existing Relate <code>.rl</code> memory file on this machine. The active store
            closes cleanly before the new store loads.
          </DialogDescription>

          {/* Current store readout */}
          <div className="flex flex-col gap-1 border border-line bg-well px-3 py-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="type-micro text-text-3">Active store</span>
              <Status size="sm" status={currentDbPath ? 'ok' : 'idle'}>
                {currentDbPath ? 'Connected' : 'Offline'}
              </Status>
            </div>
            <span className="break-all type-code-sm text-text-1">
              {currentDbPath ?? 'No store loaded'}
            </span>
          </div>

          {/* Quick-pick discovered stores */}
          {availableStores.length > 0 ? (
            <div className="flex flex-col gap-2">
              <span className="type-label-sm text-text-3">Detected .rl files</span>
              <div className="border border-line bg-page">
                {availableStores.map((storePath) => {
                  const isActive = storePath === currentDbPath;
                  return (
                    <div
                      key={storePath}
                      className="rule-row flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        <Icon icon={DataBase} size={14} className="shrink-0 text-text-3" />
                        <span className="truncate type-code-sm text-text-1" title={storePath}>
                          {storePath}
                        </span>
                      </div>
                      {isActive ? (
                        <Tag variant="ok" size="sm">
                          Active
                        </Tag>
                      ) : (
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={pending}
                          onClick={() => void submitPath(storePath)}
                        >
                          Open
                        </Button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}

          {/* Manual path input */}
          <Field>
            <FieldLabel>Path to .rl store file</FieldLabel>
            <Input
              mono
              value={pathInput}
              onValueChange={(next) => setPathInput(next)}
              placeholder="./strata.rl"
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void submitPath(pathInput);
                }
              }}
            />
            <FieldDescription>
              Use an absolute path or a path relative to where <code>strata</code> was launched.
            </FieldDescription>
          </Field>

          {errorMessage ? (
            <Alert status="fail">
              <AlertTitle>Could not open store</AlertTitle>
              <AlertDescription>{errorMessage}</AlertDescription>
            </Alert>
          ) : null}
        </DialogBody>

        <DialogFooter meta="Single-writer safe swap">
          <DialogClose disabled={pending}>Cancel</DialogClose>
          <Button
            pending={pending}
            disabled={pathInput.trim().length === 0}
            onClick={() => void submitPath(pathInput)}
          >
            Switch store
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
