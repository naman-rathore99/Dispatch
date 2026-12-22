import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Boxes,
  Clock,
  ClipboardList,
  Download,
  Eye,
  Factory,
  FileSpreadsheet,
  Layers,
  Menu,
  X,
} from 'lucide-react';
import { fetchSharedSnapshot, type SharedSnapshotDoc } from '../lib/shareService';
import { buildReplaySnapshot } from '../lib/replayEngine';
import { exportExcelWorkbook, exportPdfReport } from '../lib/exportEngine';
import {
  type NavView,
  type SelectedEntity,
  type WorkspaceData,
} from '../types/ledger';
import { FlowOverview } from './FlowOverview';
import { TimelineView } from './TimelineView';
import {
  InventoryLedger,
  ProductionLedger,
  PurchaseOrdersLedger,
} from './LedgersView';
import { ExportCenter } from './ExportCenter';
import { InspectorDrawer } from './InspectorDrawer';
import { ErrorBoundary } from './ErrorBoundary';

interface Props {
  shareId: string;
  onExitToApp: () => void;
  isPreview?: boolean;
}

const EMPTY_DATA: WorkspaceData = {
  items: [],
  purchaseOrders: [],
  dispatches: [],
  productionRuns: [],
  timelineEvents: [],
};

export const SharedViewer: React.FC<Props> = ({ shareId, onExitToApp, isPreview = false }) => {
  const [loading, setLoading] = useState(true);
  const [docData, setDocData] = useState<SharedSnapshotDoc | null>(null);
  const [activeView, setActiveView] = useState<NavView>('stage');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [selectedEntity, setSelectedEntity] = useState<SelectedEntity | null>(null);
  const [focusSheetId, setFocusSheetId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((cur) => (cur === msg ? null : cur));
    }, 3400);
  };

  useEffect(() => {
    let active = true;
    setLoading(true);
    fetchSharedSnapshot(shareId).then((res) => {
      if (!active) return;
      setDocData(res);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [shareId]);

  const data = docData?.snapshot ?? EMPTY_DATA;
  const productionSheets = docData?.snapshot.productionSheets ?? [];
  const snapshot = useMemo(() => buildReplaySnapshot(data, selectedDate), [data, selectedDate]);

  const navItems = useMemo(() => {
    const list: { id: NavView; label: string; icon: typeof Layers }[] = [
      { id: 'stage', label: 'Operations Flow', icon: Layers },
      { id: 'timeline', label: 'Timeline', icon: Clock },
    ];
    if (docData?.includeFactory) {
      list.push({ id: 'pos', label: 'Purchase Orders', icon: ClipboardList });
    }
    if (docData?.includeFactory || docData?.includeOnline) {
      list.push({ id: 'inventory', label: 'Inventory', icon: Boxes });
    }
    if (docData?.includeProduction) {
      list.push({ id: 'production', label: 'Production', icon: Factory });
    }
    list.push({ id: 'export', label: 'Export Center', icon: FileSpreadsheet });
    return list;
  }, [docData]);

  const hasAnyData =
    data.items.length > 0 ||
    data.purchaseOrders.length > 0 ||
    data.productionRuns.length > 0 ||
    productionSheets.length > 0;

  const handleQuickExport = (kind: 'xlsx' | 'pdf') => {
    const scope =
      docData && !docData.includeFactory && docData.includeOnline && !docData.includeProduction
        ? ('online' as const)
        : ('full' as const);
    const titleOverride = docData?.title || 'FlowLedger Shared View';
    const name =
      kind === 'xlsx'
        ? exportExcelWorkbook(data, { scope, titleOverride })
        : exportPdfReport(data, { scope, titleOverride });
    showToast(`Downloaded ${name}`);
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[#F1F5F9] flex items-center justify-center">
        <div className="text-sm font-medium text-slate-600">Loading view-only operations flow...</div>
      </div>
    );
  }

  if (!docData) {
    return (
      <div className="min-h-screen bg-[#F1F5F9] flex items-center justify-center p-6">
        <div className="bg-white border border-slate-200 rounded-xl p-8 max-w-md w-full text-center space-y-4">
          <h1 className="font-display text-lg font-bold text-slate-900">
            View-Only Link Unavailable
          </h1>
          <p className="text-sm text-slate-600 leading-relaxed">
            This shared link is invalid, has expired, or was revoked by the workspace owner.
          </p>
          <button
            type="button"
            onClick={onExitToApp}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF] cursor-pointer"
          >
            Go to FlowLedger
          </button>
        </div>
      </div>
    );
  }

  const syncedAt = docData.updatedAt?.toDate().toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });

  return (
    <ErrorBoundary>
      <div className="h-screen w-full flex overflow-hidden bg-[#F1F5F9]">
        {mobileNavOpen && (
          <div
            className="fixed inset-0 z-30 bg-slate-900/35 lg:hidden"
            onClick={() => setMobileNavOpen(false)}
          />
        )}

        {/* Read-Only Sidebar */}
        <aside
          className={`fixed lg:static inset-y-0 left-0 z-40 w-[236px] shrink-0 bg-white border-r border-slate-200 flex flex-col transition-transform duration-150 ${
            mobileNavOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
          }`}
        >
          <div className="h-14 px-5 border-b border-slate-200 flex items-center justify-between">
            <span className="font-display text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
              FlowLedger
            </span>
            <button
              type="button"
              onClick={() => setMobileNavOpen(false)}
              className="lg:hidden p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              aria-label="Close navigation"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeView === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setActiveView(item.id);
                    setMobileNavOpen(false);
                  }}
                  className={`w-full flex items-center gap-2.5 px-3 py-2 text-sm font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    active
                      ? 'bg-blue-50 text-[#1D4ED8]'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="p-4 border-t border-slate-200 space-y-2 text-xs">
            <div className="flex items-center gap-1.5 font-medium text-slate-700">
              <Eye className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              View-Only Access
            </div>
            {syncedAt && (
              <div className="text-[11px] text-slate-500">
                Synced {syncedAt}
              </div>
            )}
            {!docData.active && isPreview && (
              <div className="text-[11px] font-medium text-amber-700">
                Revoked (owner preview only)
              </div>
            )}
            {isPreview && (
              <button
                type="button"
                onClick={onExitToApp}
                className="w-full mt-2 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-900 text-white rounded-md hover:bg-slate-800 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                Back to Editor
              </button>
            )}
          </div>
        </aside>

        {/* Main Viewport */}
        <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden">
          <header className="h-14 shrink-0 bg-white border-b border-slate-200 px-3 sm:px-4 lg:px-6 flex items-center justify-between gap-2 sm:gap-4 min-w-0">
            <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1">
              <button
                type="button"
                onClick={() => setMobileNavOpen(true)}
                className="lg:hidden p-1.5 text-slate-600 hover:bg-slate-100 rounded cursor-pointer shrink-0"
                aria-label="Open navigation"
              >
                <Menu className="w-5 h-5" />
              </button>
              <div className="flex items-center gap-2 text-sm min-w-0">
                <span className="font-semibold text-slate-900 truncate">{docData.title}</span>
                <span className="text-slate-300 hidden sm:inline">/</span>
                <span className="text-xs text-slate-500 hidden sm:inline whitespace-nowrap">
                  View Only
                </span>
              </div>
            </div>

            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
              {isPreview && (
                <button
                  type="button"
                  onClick={onExitToApp}
                  className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-100 text-slate-800 rounded-md hover:bg-slate-200 cursor-pointer whitespace-nowrap"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  Exit Preview
                </button>
              )}
              <button
                type="button"
                onClick={() => handleQuickExport('xlsx')}
                className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 text-slate-800 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap shrink-0"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                <span className="sm:hidden">Sheet</span>
                <span className="hidden sm:inline">Sheet (.xlsx)</span>
              </button>
              <button
                type="button"
                onClick={() => handleQuickExport('pdf')}
                className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 text-xs font-semibold bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF] cursor-pointer whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                <span className="sm:hidden">PDF</span>
                <span className="hidden sm:inline">Export PDF</span>
              </button>
            </div>
          </header>

          <main className="flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden">
            {activeView === 'stage' ? (
              <FlowOverview
                snapshot={snapshot}
                productionSheets={productionSheets}
                selectedDate={selectedDate}
                onSelectDate={setSelectedDate}
                selectedEntity={selectedEntity}
                onSelectEntity={setSelectedEntity}
                onOpenProductionSheet={(sheetId) => {
                  setFocusSheetId(sheetId);
                  setActiveView('pos');
                }}
                hasAnyData={hasAnyData}
                readOnly
              />
            ) : activeView === 'timeline' ? (
              <TimelineView
                data={data}
                onSelectEntity={setSelectedEntity}
                onJumpTo3DDate={(d) => {
                  setSelectedDate(d);
                  setActiveView('stage');
                }}
                onToast={showToast}
              />
            ) : activeView === 'pos' ? (
              <PurchaseOrdersLedger
                data={data}
                productionSheets={productionSheets}
                onSelectEntity={setSelectedEntity}
                onToast={showToast}
                initialSheetId={focusSheetId}
                readOnly
              />
            ) : activeView === 'inventory' ? (
              <InventoryLedger
                data={data}
                onSelectEntity={setSelectedEntity}
                onToast={showToast}
                readOnly
              />
            ) : activeView === 'production' ? (
              <ProductionLedger
                data={data}
                onSelectEntity={setSelectedEntity}
                onToast={showToast}
                readOnly
              />
            ) : (
              <ExportCenter data={data} onToast={showToast} />
            )}
          </main>
        </div>

        <InspectorDrawer
          entity={selectedEntity}
          data={data}
          onClose={() => setSelectedEntity(null)}
          onSelectEntity={(next) => setSelectedEntity(next)}
          onToast={showToast}
          readOnly
        />

        {toast && (
          <div className="fixed bottom-5 right-5 z-50 bg-slate-900 text-white text-xs font-medium px-4 py-2.5 rounded-md shadow-lg max-w-sm">
            {toast}
          </div>
        )}
      </div>
    </ErrorBoundary>
  );
};
