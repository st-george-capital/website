import { ShieldCheck } from 'lucide-react';

/** Read-only marker for the holder of the Portfolio Manager grant. It cannot be toggled anywhere in the app. */
export function PortfolioManagerBadge({ className = '' }: { className?: string }) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border border-[#214a79]/30 bg-[#214a79]/5 px-2.5 py-0.5 text-xs font-semibold text-[#214a79] ${className}`}
      title="Portfolio Manager: can book trades and change fund holdings. Granted outside the dashboard."
    >
      <ShieldCheck size={12} aria-hidden="true" />
      Portfolio Manager
    </span>
  );
}

export function BetaBadge({ className = '' }: { className?: string }) {
  return (
    <span
      className={`inline-flex items-center rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-800 ${className}`}
      title="Beta: members-only and still being validated"
    >
      Beta
    </span>
  );
}
