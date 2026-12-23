import React, { useEffect, useState } from 'react';
import { ArrowRight, Boxes, Clock, FileSpreadsheet, Layers } from 'lucide-react';
import {
  hasPendingGoogleRedirect,
  prewarmGoogleSignIn,
  resolveGoogleRedirect,
  signInWithGoogle,
} from '../lib/firebase';

export const AuthGate: React.FC = () => {
  const [checkingRedirect, setCheckingRedirect] = useState(hasPendingGoogleRedirect);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!hasPendingGoogleRedirect()) {
      void prewarmGoogleSignIn();
    }
    resolveGoogleRedirect()
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'Unable to complete Google sign-in.');
      })
      .finally(() => {
        setCheckingRedirect(false);
        void prewarmGoogleSignIn();
      });
  }, []);

  const handleSignIn = async () => {
    setError(null);
    setLoading(true);
    try {
      await signInWithGoogle();
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setError('Sign-in window closed before it finished. Please try again.');
      } else {
        setError(err instanceof Error ? err.message : 'Unable to sign in with Google.');
      }
      setLoading(false);
    }
  };

  if (checkingRedirect) {
    return (
      <div className="min-h-screen bg-[#F1F5F9] flex items-center justify-center">
        <div className="text-sm font-medium text-slate-600">Completing Google sign-in...</div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F1F5F9] flex flex-col">
      <header className="w-full max-w-[1240px] mx-auto px-6 py-5 flex items-center justify-between gap-8">
        <span className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
          FlowLedger
        </span>
        <button
          type="button"
          onClick={handleSignIn}
          disabled={loading}
          className="px-4 py-2 text-xs font-medium bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF] transition-colors disabled:opacity-60 cursor-pointer whitespace-nowrap shrink-0"
        >
          {loading ? 'Signing in...' : 'Sign in'}
        </button>
      </header>

      <main className="flex-1 w-full max-w-[1240px] mx-auto px-6 py-10 lg:py-16 grid lg:grid-cols-12 gap-10 items-center">
        <div className="lg:col-span-6 space-y-6">
          <p className="text-xs font-mono text-slate-500 tracking-wide">
            Purchase Orders · Inventory · Production · Timeline
          </p>
          <h1
            className="font-display text-4xl lg:text-5xl font-bold tracking-tight text-slate-900 leading-[1.1]"
            style={{ textWrap: 'balance' }}
          >
            See what moved, why it moved, and what is left.
          </h1>
          <p className="text-base text-slate-600 leading-relaxed max-w-[54ch]">
            One connected ledger combining a filterable SKU operations board, a date-by-date
            What / Why / How timeline, atomic PO dispatch balances, and one-click Excel &amp; PDF reports.
          </p>

          <div className="pt-2 flex flex-col sm:flex-row sm:items-center gap-4">
            <button
              type="button"
              onClick={handleSignIn}
              disabled={loading}
              className="inline-flex items-center justify-center gap-2.5 px-6 py-3 text-sm font-semibold bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF] transition-colors disabled:opacity-60 cursor-pointer whitespace-nowrap"
            >
              <span>{loading ? 'Connecting account...' : 'Continue with Google'}</span>
              <ArrowRight className="w-4 h-4" />
            </button>
            <span className="text-xs text-slate-500">
              Your PO, stock, and production history syncs securely to Firestore.
            </span>
          </div>

          {error && (
            <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-md px-3 py-2 max-w-md">
              {error}
            </p>
          )}

          <div className="pt-6 border-t border-slate-200 grid grid-cols-2 sm:grid-cols-4 gap-5 text-xs">
            <div className="space-y-1">
              <Layers className="w-4 h-4 text-[#1D4ED8]" />
              <div className="font-semibold text-slate-900">Operations Flow</div>
              <div className="text-slate-500">Raw to PO dispatch</div>
            </div>
            <div className="space-y-1">
              <Clock className="w-4 h-4 text-[#1D4ED8]" />
              <div className="font-semibold text-slate-900">What · Why · How</div>
              <div className="text-slate-500">Date replay timeline</div>
            </div>
            <div className="space-y-1">
              <Boxes className="w-4 h-4 text-[#1D4ED8]" />
              <div className="font-semibold text-slate-900">Live Stock Sync</div>
              <div className="text-slate-500">Gone vs. left math</div>
            </div>
            <div className="space-y-1">
              <FileSpreadsheet className="w-4 h-4 text-[#1D4ED8]" />
              <div className="font-semibold text-slate-900">Excel &amp; PDF</div>
              <div className="text-slate-500">Instant formatted export</div>
            </div>
          </div>
        </div>

        {/* Custom architectural isometric flow preview (zero external assets) */}
        <div className="lg:col-span-6">
          <div className="bg-white border border-slate-200 rounded-xl p-6 lg:p-8">
            <svg
              viewBox="0 0 600 380"
              className="w-full h-auto"
              role="img"
              aria-label="Isometric schematic showing Raw Stock flowing to Production, Warehouse Inventory, and PO Dispatches"
            >
              <defs>
                <pattern id="grid" width="24" height="24" patternUnits="userSpaceOnUse">
                  <path d="M 24 0 L 0 0 0 24" fill="none" stroke="#E2E8F0" strokeWidth="0.7" />
                </pattern>
              </defs>
              <rect width="600" height="380" rx="8" fill="#F8FAFC" />
              <rect width="600" height="380" rx="8" fill="url(#grid)" />

              {/* Flow connectors */}
              <path d="M128 210 C 175 140, 195 140, 232 195" fill="none" stroke="#1D4ED8" strokeWidth="2.5" strokeDasharray="6 4" />
              <path d="M286 195 C 325 130, 345 130, 382 185" fill="none" stroke="#1D4ED8" strokeWidth="2.5" strokeDasharray="6 4" />
              <path d="M438 185 C 475 130, 490 130, 520 175" fill="none" stroke="#16A34A" strokeWidth="2.5" />

              {/* Stage 1: Raw Materials */}
              <g transform="translate(46, 175)">
                <polygon points="40,0 80,22 40,44 0,22" fill="#E2E8F0" stroke="#94A3B8" strokeWidth="1" />
                <polygon points="0,22 40,44 40,104 0,82" fill="#CBD5E1" stroke="#94A3B8" strokeWidth="1" />
                <polygon points="40,44 80,22 80,82 40,104" fill="#94A3B8" stroke="#64748B" strokeWidth="1" />
                <polygon points="10,20 40,36 40,78 10,62" fill="#334155" opacity="0.85" />
                <text x="40" y="130" textAnchor="middle" fill="#0F172A" fontSize="11" fontWeight="600" fontFamily="Plus Jakarta Sans, sans-serif">
                  1. Raw Stock
                </text>
                <text x="40" y="146" textAnchor="middle" fill="#64748B" fontSize="9.5" fontFamily="IBM Plex Mono, monospace">
                  1,420 kg
                </text>
              </g>

              {/* Stage 2: Production */}
              <g transform="translate(198, 150)">
                <polygon points="42,0 84,22 42,44 0,22" fill="#DBEAFE" stroke="#1D4ED8" strokeWidth="1" />
                <polygon points="0,22 42,44 42,118 0,96" fill="#BFDBFE" stroke="#1D4ED8" strokeWidth="1" />
                <polygon points="42,44 84,22 84,96 42,118" fill="#1D4ED8" stroke="#1E40AF" strokeWidth="1" />
                <rect x="14" y="42" width="18" height="28" fill="#EFF6FF" opacity="0.9" transform="skewY(28)" />
                <text x="42" y="145" textAnchor="middle" fill="#0F172A" fontSize="11" fontWeight="600" fontFamily="Plus Jakarta Sans, sans-serif">
                  2. Production
                </text>
                <text x="42" y="161" textAnchor="middle" fill="#1D4ED8" fontSize="9.5" fontFamily="IBM Plex Mono, monospace">
                  780 / 1,200
                </text>
              </g>

              {/* Stage 3: Inventory */}
              <g transform="translate(348, 130)">
                <polygon points="42,0 84,22 42,44 0,22" fill="#FEF3C7" stroke="#D97706" strokeWidth="1" />
                <polygon points="0,22 42,44 42,130 0,108" fill="#FDE68A" stroke="#D97706" strokeWidth="1" />
                <polygon points="42,44 84,22 84,108 42,130" fill="#F59E0B" stroke="#B45309" strokeWidth="1" />
                <text x="42" y="156" textAnchor="middle" fill="#0F172A" fontSize="11" fontWeight="600" fontFamily="Plus Jakarta Sans, sans-serif">
                  3. Inventory
                </text>
                <text x="42" y="172" textAnchor="middle" fill="#B45309" fontSize="9.5" fontFamily="IBM Plex Mono, monospace">
                  1,550 pcs
                </text>
              </g>

              {/* Stage 4: PO Dispatches */}
              <g transform="translate(480, 120)">
                <polygon points="36,0 72,20 36,40 0,20" fill="#DCFCE7" stroke="#16A34A" strokeWidth="1" />
                <polygon points="0,20 36,40 36,120 0,100" fill="#86EFAC" stroke="#16A34A" strokeWidth="1" />
                <polygon points="36,40 72,20 72,100 36,120" fill="#16A34A" stroke="#15803D" strokeWidth="1" />
                <polygon points="36,-28 72,-8 36,12 0,-8" fill="none" stroke="#94A3B8" strokeWidth="1.2" strokeDasharray="3 3" />
                <line x1="0" y1="-8" x2="0" y2="20" stroke="#94A3B8" strokeWidth="1.2" strokeDasharray="3 3" />
                <line x1="72" y1="-8" x2="72" y2="20" stroke="#94A3B8" strokeWidth="1.2" strokeDasharray="3 3" />
                <text x="36" y="146" textAnchor="middle" fill="#0F172A" fontSize="11" fontWeight="600" fontFamily="Plus Jakarta Sans, sans-serif">
                  4. PO Left
                </text>
                <text x="36" y="162" textAnchor="middle" fill="#15803D" fontSize="9.5" fontFamily="IBM Plex Mono, monospace">
                  820 gone · 340 left
                </text>
              </g>

              {/* Bottom Timeline Spine */}
              <line x1="56" y1="336" x2="544" y2="336" stroke="#CBD5E1" strokeWidth="2" />
              <circle cx="96" cy="336" r="5" fill="#475569" />
              <circle cx="238" cy="336" r="5" fill="#1D4ED8" />
              <circle cx="388" cy="336" r="5" fill="#D97706" />
              <circle cx="516" cy="336" r="5" fill="#16A34A" />
              <text x="300" y="360" textAnchor="middle" fill="#64748B" fontSize="9.5" fontFamily="IBM Plex Mono, monospace">
                WHAT · WHY · HOW TIMELINE SCRUBBER
              </text>
            </svg>
          </div>
        </div>
      </main>
    </div>
  );
};
