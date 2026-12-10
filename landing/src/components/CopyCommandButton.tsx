import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Terminal } from 'lucide-react';

interface CopyCommandButtonProps {
  command: string;
  variant?: 'slab' | 'edged';
  size?: 'sm' | 'md' | 'lg';
  showPrefix?: boolean;
  className?: string;
}

export function CopyCommandButton({
  command,
  variant = 'slab',
  size = 'md',
  showPrefix = true,
  className = '',
}: CopyCommandButtonProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(command);
    } catch {
      const area = document.createElement('textarea');
      area.value = command;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      document.body.removeChild(area);
    }
    setCopied(true);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setCopied(false), 1800);
  }

  const sizeClass =
    size === 'lg'
      ? 'h-10 px-4 type-code'
      : size === 'sm'
        ? 'h-7 px-2.5 type-code-sm'
        : 'h-9 px-3.5 type-code-sm';

  return (
    <button
      type="button"
      onClick={handleCopy}
      aria-label={copied ? `Copied ${command}` : `Copy command: ${command}`}
      className={`${variant} tx-press inline-flex items-center gap-2.5 select-none ${sizeClass} ${className}`}
    >
      {showPrefix && <Terminal size={13} strokeWidth={1.6} aria-hidden="true" className="shrink-0 opacity-75" />}
      <span key={copied ? 'copied' : 'cmd'} className="tx-text-swap truncate">
        {copied ? 'Copied to clipboard' : command}
      </span>
      <span
        key={copied ? 'check' : 'copy'}
        className="tx-icon-in ms-1 shrink-0"
        aria-hidden="true"
      >
        {copied ? <Check size={13} strokeWidth={2} /> : <Copy size={13} strokeWidth={1.6} />}
      </span>
    </button>
  );
}
