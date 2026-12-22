import { useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  Boxes,
  Clock,
  ClipboardList,
  Download,
  Factory,
  FileSpreadsheet,
  Layers,
  LogOut,
  Menu,
  Plus,
  Share2,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { auth, signOutUser, testConnection } from './lib/firebase';
import {
  clearWorkspaceData,
  ensureUserProfile,
  loadSampleOperations,
  subscribeWorkspace,
  syncMisclassifiedOnlineItems,
} from './lib/ledgerService';
import { subscribeProductionSheets } from './lib/productionSheetService';
import { buildReplaySnapshot } from './lib/replayEngine';
import { exportExcelWorkbook, exportPdfReport } from './lib/exportEngine';
import {
  ItemCategory,
  type ActiveModal,
  type NavView,
  type ProductionSheet,
  type SelectedEntity,
  type WorkspaceData,
} from './types/ledger';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AuthGate } from './components/AuthGate';
import { FlowOverview } from './components/FlowOverview';
import { TimelineView } from './components/TimelineView';
import {
  InventoryLedger,
  ProductionLedger,
  PurchaseOrdersLedger,
} from './components/LedgersView';
import { ExportCenter } from './components/ExportCenter';
import { DataUploader, type UploadTab } from './components/DataUploader';
import { InspectorDrawer } from './components/InspectorDrawer';
import { ActionModals } from './components/ActionModals';
import { ShareModal } from './components/ShareModal';
import { SharedViewer } from './components/SharedViewer';

const EMPTY_DATA: WorkspaceData = {
  items: [],
  purchaseOrders: [],
  dispatches: [],
  productionRuns: [],
  timelineEvents: [],
};

const NAV_ITEMS: { id: NavView; label: string; icon: typeof Layers }[] = [
  { id: 'stage', label: 'Operations Flow', icon: Layers },
  { id: 'timeline', label: 'Timeline', icon: Clock },
  { id: 'pos', label: 'PO & Dispatches', icon: ClipboardList },
  { id: 'inventory', label: 'Inventory', icon: Boxes },
  { id: 'production', label: 'Production', icon: Factory },
  { id: 'upload', label: 'Upload Data', icon: Upload },
  { id: 'export', label: 'Export Center', icon: FileSpreadsheet },
];

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [data, setData] = useState<WorkspaceData>(EMPTY_DATA);
  const [productionSheets, setProductionSheets] = useState<ProductionSheet[]>([]);
  const [focusSheetId, setFocusSheetId] = useState<string | null>(null);
  const [dataReady, setDataReady] = useState(false);
  const [activeView, setActiveView] = useState<NavView>('stage');
  const [uploadTab, setUploadTab] = useState<UploadTab | undefined>(undefined);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [selectedEntity, setSelectedEntity] = useState<SelectedEntity | null>(null);
  const [activeModal, setActiveModal] = useState<ActiveModal>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [loadingSample, setLoadingSample] = useState(false);
  const [quickMenuOpen, setQuickMenuOpen] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [sharedToken, setSharedToken] = useState<string | null>(() => {
    try {
      return new URLSearchParams(window.location.search).get('share');
    } catch {
      return null;
    }
  });
  const [previewShareId, setPreviewShareId] = useState<string | null>(null);
  const [runtimeError, setRuntimeError] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((cur) => (cur === msg ? null : cur));
    }, 3600);
  };

  useEffect(() => {
    testConnection();
    const unsub = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (!nextUser) {
        setData(EMPTY_DATA);
        setProductionSheets([]);
        setFocusSheetId(null);
        setDataReady(false);
        setSelectedEntity(null);
        setSelectedDate(null);
      } else {
        ensureUserProfile().catch((err) => {
          console.error(err);
        });
      }
    });
    return unsub;
  }, []);

  const uid = user?.uid;
  useEffect(() => {
    if (!authReady || !uid) return;
    setRuntimeError(null);
    const unsub = subscribeWorkspace(
      uid,
      (partial, ready) => {
        setData((prev) => ({ ...prev, ...partial }));
        if (ready) setDataReady(true);
      },
      (err) => {
        setRuntimeError(err.message);
      },
    );
    const unsubSheets = subscribeProductionSheets(
      uid,
      (sheets) => setProductionSheets(sheets),
      (err) => setRuntimeError(err.message),
    );
    return () => {
      unsub();
      unsubSheets();
    };
  }, [authReady, uid]);

  const onlineSyncUidRef = useRef<string | null>(null);
  useEffect(() => {
    if (!authReady || !uid || !dataReady) return;
    if (onlineSyncUidRef.current === uid) return;
    onlineSyncUidRef.current = uid;
    syncMisclassifiedOnlineItems()
      .then((count) => {
        if (count > 0) {
          showToast(`Moved ${count} Roadster/Based online items to Online Stock.`);
        }
      })
      .catch((err) => {
        console.error(err);
      });
  }, [authReady, uid, dataReady]);

  const snapshot = useMemo(() => buildReplaySnapshot(data, selectedDate), [data, selectedDate]);

  const hasAnyData =
    data.items.length > 0 ||
    data.purchaseOrders.length > 0 ||
    data.productionRuns.length > 0 ||
    productionSheets.length > 0;

  const handleLoadSample = async () => {
    setLoadingSample(true);
    try {
      await loadSampleOperations();
      setSelectedDate(null);
      showToast('Loaded sample operations across Raw, Production, Inventory, and POs.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to load sample data.');
    } finally {
      setLoadingSample(false);
    }
  };

  const handleClearAll = async () => {
    try {
      await clearWorkspaceData();
      setSelectedEntity(null);
      setSelectedDate(null);
      showToast('Workspace cleared.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to clear workspace.');
    }
  };

  const handleQuickExport = (kind: 'xlsx' | 'pdf') => {
    setExportMenuOpen(false);
    const name =
      kind === 'xlsx'
        ? exportExcelWorkbook(data, { scope: 'full' })
        : exportPdfReport(data, { scope: 'full' });
    showToast(`Downloaded ${name}`);
  };

  if (sharedToken) {
    return (
      <SharedViewer
        shareId={sharedToken}
        onExitToApp={() => {
          const url = new URL(window.location.href);
          url.searchParams.delete('share');
          window.history.replaceState({}, '', url.toString());
          setSharedToken(null);
        }}
      />
    );
  }

  if (previewShareId) {
    return (
      <SharedViewer
        shareId={previewShareId}
        isPreview
        onExitToApp={() => setPreviewShareId(null)}
      />
    );
  }

  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#F1F5F9] flex items-center justify-center">
        <div className="text-sm font-medium text-slate-600">Loading FlowLedger...</div>
      </div>
    );
  }

  if (!user) {
    return (
      <ErrorBoundary>
        <AuthGate />
      </ErrorBoundary>
    );
  }

  const currentNavLabel = NAV_ITEMS.find((n) => n.id === activeView)?.label || 'Operations Flow';

  return (
    <ErrorBoundary>
      <div className="h-screen w-full flex overflow-hidden bg-[#F1F5F9]">
        {/* Mobile Sidebar Backdrop */}
        {mobileNavOpen && (
          <div
            className="fixed inset-0 z-30 bg-slate-900/35 lg:hidden"
            onClick={() => setMobileNavOpen(false)}
          />
        )}

        {/* Sidebar Navigation (236px) */}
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
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeView === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    if (item.id === 'upload') setUploadTab(undefined);
                    if (item.id === 'pos' || item.id === 'production') setFocusSheetId(null);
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

          <div className="p-3 border-t border-slate-200 space-y-2">
            {hasAnyData && (
              <button
                type="button"
                onClick={handleClearAll}
                className="w-full flex items-center gap-2 px-3 py-1.5 text-xs text-slate-500 hover:text-red-700 rounded-md hover:bg-red-50 transition-colors cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5 shrink-0" />
                Clear all data
              </button>
            )}
            <div className="flex items-center justify-between gap-2 px-2 py-1">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-slate-900 truncate">
                  {user.displayName || 'Workspace User'}
                </div>
                <div className="text-[11px] text-slate-500 truncate">{user.email}</div>
              </div>
              <button
                type="button"
                onClick={() => signOutUser()}
                className="p-1.5 text-slate-400 hover:text-slate-800 rounded cursor-pointer shrink-0"
                title="Sign out"
                aria-label="Sign out"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          </div>
        </aside>

        {/* Main Content Viewport */}
        <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden">
          {/* Clean single-row Top Header */}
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
                <span className="text-slate-400 hidden sm:inline whitespace-nowrap">Workspace</span>
                <span className="text-slate-300 hidden sm:inline">/</span>
                <span className="font-semibold text-slate-900 truncate">{currentNavLabel}</span>
              </div>
            </div>

            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0 relative">
              {/* Quick Stock Update (±) */}
              <button
                type="button"
                onClick={() => {
                  setQuickMenuOpen(false);
                  setExportMenuOpen(false);
                  setActiveModal({ type: 'quick_update' });
                }}
                aria-label="Quick stock update"
                title="Add (+ return) or subtract (− sold) stock by item name"
                className="inline-flex items-center gap-1 px-2.5 sm:px-3 py-1.5 text-xs font-semibold bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-md hover:bg-emerald-100 cursor-pointer whitespace-nowrap shrink-0"
              >
                <span className="font-mono font-bold text-sm leading-none">±</span>
                <span className="hidden md:inline">Quick Update</span>
              </button>

              {/* Share View-Only Link */}
              <button
                type="button"
                onClick={() => {
                  setShareModalOpen(true);
                  setExportMenuOpen(false);
                  setQuickMenuOpen(false);
                }}
                aria-label="Share"
                className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 text-slate-800 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap shrink-0"
              >
                <Share2 className="w-3.5 h-3.5 text-[#1D4ED8]" />
                <span className="hidden sm:inline">Share</span>
              </button>

              {/* Quick Export Menu */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setExportMenuOpen((v) => !v);
                    setQuickMenuOpen(false);
                  }}
                  aria-label="Export"
                  className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 text-slate-800 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Export</span>
                </button>
                {exportMenuOpen && (
                  <div className="absolute right-0 mt-1.5 w-48 bg-white border border-slate-200 rounded-md shadow-lg py-1 z-50">
                    <button
                      type="button"
                      onClick={() => handleQuickExport('xlsx')}
                      className="w-full text-left px-3 py-2 text-xs text-slate-800 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                      Full Excel (.xlsx)
                    </button>
                    <button
                      type="button"
                      onClick={() => handleQuickExport('pdf')}
                      className="w-full text-left px-3 py-2 text-xs text-slate-800 hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5 text-[#1D4ED8]" />
                      Full PDF (.pdf)
                    </button>
                    <div className="my-1 border-t border-slate-100" />
                    <button
                      type="button"
                      onClick={() => {
                        setExportMenuOpen(false);
                        setActiveView('export');
                      }}
                      className="w-full text-left px-3 py-2 text-xs text-slate-600 hover:bg-slate-50 cursor-pointer"
                    >
                      Open Export Center...
                    </button>
                  </div>
                )}
              </div>

              {/* Quick New Entry Menu */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setQuickMenuOpen((v) => !v);
                    setExportMenuOpen(false);
                  }}
                  className="inline-flex items-center gap-1.5 px-2.5 sm:px-3.5 py-1.5 text-xs font-semibold bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF] cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span className="sm:hidden">New</span>
                  <span className="hidden sm:inline">New Entry</span>
                </button>
                {quickMenuOpen && (
                  <div className="absolute right-0 mt-1.5 w-56 bg-white border border-slate-200 rounded-md shadow-lg py-1 z-50">
                    <button
                      type="button"
                      onClick={() => {
                        setQuickMenuOpen(false);
                        setActiveModal({ type: 'quick_update' });
                      }}
                      className="w-full text-left px-3 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-50/70 cursor-pointer"
                    >
                      Quick Stock Update (±)
                    </button>
                    <div className="my-1 border-t border-slate-100" />
                    <button
                      type="button"
                      onClick={() => {
                        setQuickMenuOpen(false);
                        setActiveModal({ type: 'log_dispatch' });
                      }}
                      className="w-full text-left px-3 py-2 text-xs text-slate-800 hover:bg-slate-50 cursor-pointer"
                    >
                      Log Dispatch (PO Gone)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setQuickMenuOpen(false);
                        setActiveModal({ type: 'new_po' });
                      }}
                      className="w-full text-left px-3 py-2 text-xs text-slate-800 hover:bg-slate-50 cursor-pointer"
                    >
                      New Purchase Order
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setQuickMenuOpen(false);
                        setActiveModal({ type: 'new_production' });
                      }}
                      className="w-full text-left px-3 py-2 text-xs text-slate-800 hover:bg-slate-50 cursor-pointer"
                    >
                      New Production Run
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setQuickMenuOpen(false);
                        setActiveModal({ type: 'new_item' });
                      }}
                      className="w-full text-left px-3 py-2 text-xs text-slate-800 hover:bg-slate-50 cursor-pointer"
                    >
                      Add Inventory Item
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setQuickMenuOpen(false);
                        setActiveModal({ type: 'new_item', defaultCategory: ItemCategory.ONLINE_ITEM });
                      }}
                      className="w-full text-left px-3 py-2 text-xs text-teal-800 hover:bg-teal-50/70 cursor-pointer"
                    >
                      Add Online Item
                    </button>
                  </div>
                )}
              </div>
            </div>
          </header>

          {runtimeError && (
            <div className="px-6 py-2 bg-red-50 border-b border-red-200 text-xs text-red-700">
              Sync error: {runtimeError}
            </div>
          )}

          {/* Active View */}
          <main
            className="flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden"
            onMouseDown={() => {
              if (quickMenuOpen) setQuickMenuOpen(false);
              if (exportMenuOpen) setExportMenuOpen(false);
            }}
          >
            {!dataReady ? (
              <div className="p-8 space-y-4 max-w-4xl mx-auto">
                <div className="h-6 w-48 bg-slate-200 rounded animate-pulse" />
                <div className="h-64 w-full bg-white border border-slate-200 rounded-lg animate-pulse" />
              </div>
            ) : activeView === 'stage' ? (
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
                onNavigate={(v) => setActiveView(v)}
                onOpenModal={setActiveModal}
                onLoadSample={handleLoadSample}
                loadingSample={loadingSample}
                hasAnyData={hasAnyData}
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
                onSelectEntity={setSelectedEntity}
                onOpenModal={setActiveModal}
                onToast={showToast}
                uid={user.uid}
                productionSheets={productionSheets}
                onNavigate={(v) => {
                  setFocusSheetId(null);
                  if (v === 'upload') setUploadTab('matrix');
                  setActiveView(v);
                }}
                onOpenScanner={() => {
                  setUploadTab('scan');
                  setActiveView('upload');
                }}
                initialSheetId={focusSheetId}
              />
            ) : activeView === 'inventory' ? (
              <InventoryLedger
                data={data}
                onSelectEntity={setSelectedEntity}
                onOpenModal={setActiveModal}
                onToast={showToast}
              />
            ) : activeView === 'production' ? (
              <ProductionLedger
                data={data}
                onSelectEntity={setSelectedEntity}
                onOpenModal={setActiveModal}
                onToast={showToast}
                uid={user.uid}
                productionSheets={productionSheets}
                onNavigate={(v) => {
                  setFocusSheetId(null);
                  if (v === 'upload') setUploadTab('matrix');
                  setActiveView(v);
                }}
                onOpenScanner={() => {
                  setUploadTab('scan');
                  setActiveView('upload');
                }}
                initialSheetId={focusSheetId}
              />
            ) : activeView === 'upload' ? (
              <DataUploader
                data={data}
                productionSheets={productionSheets}
                initialTab={uploadTab}
                onNavigate={(v, matrixSheetId) => {
                  if (matrixSheetId) setFocusSheetId(matrixSheetId);
                  setActiveView(v);
                }}
                onToast={showToast}
              />
            ) : (
              <ExportCenter data={data} onToast={showToast} />
            )}
          </main>
        </div>

        {/* Slide-over What/Why/How Inspector Drawer */}
        <InspectorDrawer
          entity={selectedEntity}
          data={data}
          onClose={() => setSelectedEntity(null)}
          onSelectEntity={(next) => setSelectedEntity(next)}
          onOpenModal={setActiveModal}
          onToast={showToast}
        />

        {/* Guided Entry Modals */}
        <ActionModals
          modal={activeModal}
          data={data}
          onClose={() => setActiveModal(null)}
          onSuccess={showToast}
          onSwitchModal={setActiveModal}
        />

        {/* View-Only Share Access Modal */}
        <ShareModal
          open={shareModalOpen}
          uid={user.uid}
          data={data}
          productionSheets={productionSheets}
          onClose={() => setShareModalOpen(false)}
          onPreviewShare={(id) => {
            setShareModalOpen(false);
            setPreviewShareId(id);
          }}
          onToast={showToast}
        />

        {/* Toast Feedback */}
        {toast && (
          <div className="fixed bottom-5 right-5 z-50 bg-slate-900 text-white text-xs font-medium px-4 py-2.5 rounded-md shadow-lg max-w-sm">
            {toast}
          </div>
        )}
      </div>
    </ErrorBoundary>
  );
}
