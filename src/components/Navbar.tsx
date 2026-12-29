import React, { useEffect, useRef, useState } from "react";
import { ModalOverlay } from "./common/ModalOverlay";
import { ViewMode } from "../types";
import { prefetchTarget, type PrefetchableTarget } from "../utils/prefetchViews";
import {
  AuthUser,
  isCoordinatorOrAdmin,
  getSessionRemainingMs,
  refreshSession,
} from "../services/authService";
import { showToast } from "../services/toastNotificationService";
import {
  Calendar,
  BarChart3,
  AlertTriangle,
  Plus,
  ShieldCheck,
  Printer,
  LogOut,
  KeyRound,
  Building2,
  Bell,
  Star,
  History,
  MoreHorizontal,
  Cloud,
  CloudOff,
  RefreshCw,
  Database,
  FileSpreadsheet,
  Mail,
  Search,
  X,
  Trash2,
  Sparkles,
} from "lucide-react";

interface NavbarProps {
  isSidebarHidden?: boolean;
  onToggleSidebar?: () => void;
  currentView: ViewMode;
  onViewChange: (view: ViewMode) => void;
  onNewReservation?: () => void;
  onOpenQuickRequest?: () => void;
  onOpenImportExport: () => void;
  onOpenPrintModal?: () => void;
  onOpenFilteredSchedule?: () => void;
  onOpenGmailDispatch?: () => void;
  onOpenPasswordPrompt?: () => void;
  onOpenNotificationCenter?: () => void;
  onOpenAuditLog?: () => void;
  onOpenChangePassword?: () => void;
  onOpenCommandPalette?: () => void;
  onPrefetchNewReservation?: () => void;
  onPrefetchCommandPalette?: () => void;
  unreadNotificationsCount?: number;
  pendingDeletionsCount?: number;
  onOpenPendingDeletions?: () => void;
  isFilterBarOpen?: boolean;
  onToggleFilterBar?: () => void;
  hasActiveFilters?: boolean;
  onDeleteDay?: () => void;
  totalReservas: number;
  conflictsCount: number;
  currentUser?: AuthUser | null;
  onLogout?: () => void;
  isFirebaseConnected?: boolean;
  isFirebaseSyncing?: boolean;
  lastSyncTime?: Date | null;
  syncErrorMessage?: string | null;
  onRetrySync?: () => void;
}

const agendaViews: ViewMode[] = ["calendar", "daily", "timeline", "mobile"];

const NavbarComponent: React.FC<NavbarProps> = ({
  isSidebarHidden = true,
  onToggleSidebar,
  currentView,
  onViewChange,
  onNewReservation,
  onOpenQuickRequest,
  onOpenImportExport,
  onOpenPrintModal,
  onOpenFilteredSchedule,
  onOpenGmailDispatch,
  onOpenPasswordPrompt,
  onOpenNotificationCenter,
  onOpenAuditLog,
  onOpenChangePassword,
  onOpenCommandPalette,
  onPrefetchNewReservation,
  onPrefetchCommandPalette,
  unreadNotificationsCount = 0,
  pendingDeletionsCount = 0,
  onOpenPendingDeletions,
  conflictsCount,
  currentUser,
  onLogout,
  isFirebaseConnected = false,
  isFirebaseSyncing = false,
  lastSyncTime = null,
  syncErrorMessage,
  onRetrySync,
  onDeleteDay,
}) => {
  const [sessionMinutesLeft, setSessionMinutesLeft] = useState(60);
  const [isToolsMenuOpen, setIsToolsMenuOpen] = useState(false);
  const [isUserMenuOpen, setIsUserMenuOpen] = useState(false);
  const [isMobileDrawerOpen, setIsMobileDrawerOpen] = useState(false);
  const [isRefreshingSession, setIsRefreshingSession] = useState(false);
  const toolsMenuRef = useRef<HTMLDivElement>(null);
  const userMenuRef = useRef<HTMLDivElement>(null);
  const lastAgenda = useRef<ViewMode>(
    window.innerWidth < 1024 ? "mobile" : "calendar",
  );
  const isAgenda = agendaViews.includes(currentView);
  if (isAgenda) lastAgenda.current = currentView;

  useEffect(() => {
    if (!currentUser) return;
    const update = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      setSessionMinutesLeft(
        Math.max(0, Math.ceil(getSessionRemainingMs() / 60000)),
      );
    };
    update();
    const timer = setInterval(update, 15000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') update();
    };
    window.addEventListener('auth-session-changed', update);
    window.addEventListener('storage', update);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearInterval(timer);
      window.removeEventListener('auth-session-changed', update);
      window.removeEventListener('storage', update);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [currentUser]);

  useEffect(() => {
    const closeOutside = (event: MouseEvent) => {
      if (!toolsMenuRef.current?.contains(event.target as Node))
        setIsToolsMenuOpen(false);
      if (!userMenuRef.current?.contains(event.target as Node))
        setIsUserMenuOpen(false);
    };
    const closeEscape = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing
      )
        return;
      if (!isToolsMenuOpen && !isUserMenuOpen) return;
      event.preventDefault();
      (isUserMenuOpen ? userMenuRef : toolsMenuRef).current
        ?.querySelector("button")
        ?.focus();
      setIsToolsMenuOpen(false);
      setIsUserMenuOpen(false);
    };
    document.addEventListener("mousedown", closeOutside);
    window.addEventListener("keydown", closeEscape);
    return () => {
      document.removeEventListener("mousedown", closeOutside);
      window.removeEventListener("keydown", closeEscape);
    };
  }, [isToolsMenuOpen, isUserMenuOpen]);

  useEffect(() => {
    const closeDrawer = () => {
      if (window.innerWidth >= 1024) setIsMobileDrawerOpen(false);
    };
    window.addEventListener("resize", closeDrawer);
    return () => window.removeEventListener("resize", closeDrawer);
  }, []);

  const run = (action?: () => void) => {
    setIsMobileDrawerOpen(false);
    setIsToolsMenuOpen(false);
    setIsUserMenuOpen(false);
    action?.();
  };
  const navItems = [
    {
      view: lastAgenda.current,
      id: "nav-tab-agenda",
      label: "Agenda",
      Icon: Calendar,
      active: isAgenda,
    },
    {
      view: "spaces" as ViewMode,
      id: "nav-tab-spaces",
      label: "Espacios",
      Icon: Building2,
      active: currentView === "spaces",
    },
    {
      view: "ratings" as ViewMode,
      id: "nav-tab-ratings",
      label: "Calificaciones",
      Icon: Star,
      active: currentView === "ratings",
    },
    {
      view: "conflicts" as ViewMode,
      id: "nav-tab-conflicts",
      label: "Conflictos",
      Icon: AlertTriangle,
      active: currentView === "conflicts",
      count: conflictsCount,
    },
    {
      view: "analytics" as ViewMode,
      id: "nav-tab-analytics",
      label: "Informes",
      Icon: BarChart3,
      active: currentView === "analytics",
    },
    {
      view: "admin" as ViewMode,
      id: "nav-tab-admin",
      label: "Administración",
      Icon: ShieldCheck,
      active: ["admin", "directory", "maintenance"].includes(currentView),
    },
  ];
  const navigation = (mobile = false) =>
    navItems.map(({ view, id, label, Icon, active, count }) => (
      <button
        key={id}
        id={mobile ? id.replace("nav-tab-", "nav-mobile-tab-") : id}
        type="button"
        onClick={() => run(() => onViewChange(view))}
        onMouseEnter={() => prefetchTarget(view)}
        onFocus={() => prefetchTarget(view)}
        aria-current={active ? "page" : undefined}
        className={`flex w-full min-h-12 items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold text-left transition-colors motion-reduce:transition-none ${active ? "bg-blue-50 text-blue-800" : "text-slate-700 hover:bg-slate-100 hover:text-slate-900"}`}
      >
        <Icon className="h-5 w-5 shrink-0" />
        <span className="flex-1">{label}</span>
        {!!count && (
          <span className="rounded-md bg-amber-100 px-2 py-0.5 text-xs text-amber-900">
            {count}
          </span>
        )}
      </button>
    ));
  const toolButton = (
    label: string,
    action: (() => void) | undefined,
    Icon: typeof Printer,
    id?: string,
    destructive = false,
    prefetchId?: PrefetchableTarget,
  ) =>
    action && (
      <button
        key={label}
        id={id}
        type="button"
        onClick={() => run(action)}
        onMouseEnter={prefetchId ? () => prefetchTarget(prefetchId) : undefined}
        onFocus={prefetchId ? () => prefetchTarget(prefetchId) : undefined}
        className={`flex min-h-12 w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm ${destructive ? "text-red-700 hover:bg-red-50" : "text-slate-700 hover:bg-slate-100"}`}
      >
        <Icon className="h-4 w-4 shrink-0" />
        <span>{label}</span>
      </button>
    );
  const tools = () => (
    <div className="divide-y divide-slate-100">
      {(onOpenPrintModal || onOpenFilteredSchedule || onOpenGmailDispatch) && (
        <section aria-label="Documentos" className="py-2 first:pt-0">
          <h3 className="px-3 py-2 text-xs font-semibold text-slate-600">Documentos</h3>
          {toolButton("Generar planilla filtrada", onOpenFilteredSchedule, FileSpreadsheet, "navbar-btn-filtered-schedule", false, "FilteredScheduleModal")}
          {toolButton("Imprimir agenda diaria", onOpenPrintModal, Printer, undefined, false, "PrintScheduleModal")}
          {toolButton(
            "Preparar envío por Gmail",
            onOpenGmailDispatch,
            Mail,
            isMobileDrawerOpen ? "mobile-drawer-btn-gmail-dispatch" : "navbar-btn-gmail-dispatch",
            false,
            "GmailDispatchModal",
          )}
        </section>
      )}
      <section aria-label="Datos" className="py-2 first:pt-0">
        <h3 className="px-3 py-2 text-xs font-semibold text-slate-600">Datos</h3>
        {toolButton("Importar, exportar y respaldos", onOpenImportExport, Database, undefined, false, "ImportExportModal")}
      </section>
      {isCoordinatorOrAdmin(currentUser) && (
        <section aria-label="Administración de datos" className="py-2">
          <h3 className="px-3 py-2 text-xs font-semibold text-slate-600">Administración</h3>
          {toolButton(
            `Solicitudes de eliminación${pendingDeletionsCount ? ` (${pendingDeletionsCount})` : ""}`,
            onOpenPendingDeletions,
            History,
          )}
          {toolButton("Papelera y auditoría", onOpenAuditLog, History)}
        </section>
      )}
      {/* El padre solo proporciona esta acción cuando el usuario puede eliminar. */}
      {onDeleteDay && (
        <section aria-label="Eliminar reservas" className="pt-2">
          {toolButton("Eliminar reservas de un día", onDeleteDay, Trash2, undefined, true)}
        </section>
      )}
    </div>
  );
  const pageTitle = isAgenda
    ? "Agenda"
    : navItems.find((item) => item.active)?.label || "Espacios";
  const iconButton =
    "inline-flex min-h-11 min-w-11 lg:min-h-8 lg:min-w-8 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition-colors motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-blue-600 whitespace-nowrap shrink-0";

  return (
    <>
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-white focus:p-3 focus:text-blue-800"
      >
        Ir al contenido
      </a>
      <aside
        id="desktop-sidebar"
        className={`no-print fixed inset-y-0 left-0 z-40 hidden w-56 flex-col border-r border-slate-200 bg-white ${isSidebarHidden ? '' : 'lg:flex'}`}
        aria-label="Menú principal"
      >
        <div className="flex h-20 items-center gap-3 px-5">
          <Building2 className="h-8 w-8 shrink-0 text-blue-700" />
          <div>
            <p className="font-bold text-slate-900">CCD Diaguitas</p>
            <p className="text-xs text-slate-600">Espacios comunitarios</p>
          </div>
        </div>
        <nav aria-label="Navegación principal" className="space-y-1 px-3 py-4">
          {navigation()}
        </nav>
        <div className="mt-auto border-t border-slate-100 p-4">
          <div
            id={
              isFirebaseSyncing
                ? "sync-status-syncing"
                : isFirebaseConnected
                  ? "sync-status-connected"
                  : "sync-status-local"
            }
            className="flex items-center gap-2 text-sm text-slate-600"
            role="status"
            title={
              syncErrorMessage ||
              (lastSyncTime
                ? `Última actualización: ${lastSyncTime.toLocaleString("es-CL")}`
                : "Estado de conexión")
            }
          >
            {isFirebaseSyncing ? (
              <RefreshCw className="h-4 w-4 animate-spin motion-reduce:animate-none" />
            ) : isFirebaseConnected ? (
              <Cloud className="h-4 w-4 text-emerald-700" />
            ) : (
              <CloudOff className="h-4 w-4 text-amber-700" />
            )}
            <span>
              {isFirebaseSyncing
                ? "Sincronizando"
                : isFirebaseConnected
                  ? "Conectado"
                  : "Sin conexión"}
            </span>
          </div>
          {!isFirebaseConnected && !isFirebaseSyncing && onRetrySync && (
            <button
              type="button"
              onClick={onRetrySync}
              className="mt-2 min-h-11 text-sm font-semibold text-blue-700 underline"
            >
              Reintentar conexión
            </button>
          )}
        </div>
      </aside>

      <header className="no-print sticky top-0 z-40 border-b border-[var(--border-card)] bg-white/95 backdrop-blur-md text-slate-900">
        <div className="mx-auto flex h-13 lg:h-12 w-full max-w-none items-center justify-between gap-2 px-2.5 sm:px-4">
          <div className="flex min-w-0 items-center gap-2">
            {onToggleSidebar && (
              <button
                id="btn-toggle-sidebar"
                type="button"
                onClick={onToggleSidebar}
                aria-label={isSidebarHidden ? "Mostrar menú lateral" : "Ocultar menú lateral"}
                title={isSidebarHidden ? "Mostrar menú lateral" : "Ocultar menú lateral"}
                aria-expanded={!isSidebarHidden}
                aria-controls="desktop-sidebar"
                className={`hidden lg:inline-flex ${iconButton}`}
              >
                <svg className="h-4.5 w-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="3" y="3" width="18" height="18" rx="2" />
                  <path d="M9 3v18" />
                  <path d={isSidebarHidden ? "m13 9 3 3-3 3" : "m16 9-3 3 3 3"} />
                </svg>
              </button>
            )}
            <div className="min-w-0">
              <p className="truncate text-sm font-bold tracking-tight text-slate-900 whitespace-nowrap">
                <span className="lg:hidden">CCD Diaguitas</span>
                <span className="hidden lg:inline">{isSidebarHidden ? "CCD Diaguitas" : pageTitle}</span>
              </p>
              <p className="hidden text-[11px] text-slate-500 sm:block lg:hidden leading-tight">
                Espacios comunitarios
              </p>
            </div>
            {isSidebarHidden && (
              <div
                role="navigation"
                aria-label="Navegación rápida de escritorio"
                className="ml-2 hidden items-center gap-0.5 border-l border-slate-200/80 pl-2.5 lg:flex"
              >
                {navItems.map(({ view, id, label, Icon, active, count }) => (
                  <button
                    key={`header-${id}`}
                    id={id.replace("nav-tab-", "nav-header-tab-")}
                    type="button"
                    onClick={() => run(() => onViewChange(view))}
                    onMouseEnter={() => prefetchTarget(view)}
                    onFocus={() => prefetchTarget(view)}
                    aria-current={active ? "page" : undefined}
                    className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors motion-reduce:transition-none ${active ? "bg-blue-50 text-blue-800 ring-1 ring-blue-200" : "text-slate-600 hover:bg-slate-100/80 hover:text-slate-900"}`}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0" />
                    <span>{label}</span>
                    {!!count && (
                      <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-amber-900">
                        {count}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1 sm:gap-2">
            {onOpenNotificationCenter && (
              <button
                id="btn-navbar-notifications"
                type="button"
                onClick={onOpenNotificationCenter}
                aria-label={unreadNotificationsCount > 0 ? `Notificaciones (${unreadNotificationsCount} sin leer)` : "Centro de notificaciones"}
                title="Centro de notificaciones"
                className={`${iconButton} relative`}
              >
                <Bell className="h-4.5 w-4.5" />
                {unreadNotificationsCount > 0 && (
                  <span className="absolute top-1 right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] font-bold tabular-nums text-white">
                    {unreadNotificationsCount > 9 ? "9+" : unreadNotificationsCount}
                  </span>
                )}
              </button>
            )}
            {onOpenCommandPalette && (
              <button
                id="btn-navbar-command-palette"
                type="button"
                onClick={onOpenCommandPalette}
                onMouseEnter={() => {
                  onPrefetchCommandPalette?.();
                  prefetchTarget("GlobalCommandPalette");
                }}
                onFocus={() => {
                  onPrefetchCommandPalette?.();
                  prefetchTarget("GlobalCommandPalette");
                }}
                aria-label="Buscar reservas o ejecutar comandos (Ctrl+K o Cmd+K)"
                className={`${iconButton} sm:gap-1.5 sm:px-2.5`}
              >
                <Search className="h-4 w-4" />
                <span className="hidden text-xs font-medium xl:inline">
                  Buscar
                </span>
                <kbd className="hidden rounded border border-slate-300 bg-slate-50 px-1 py-0.5 font-mono text-[10px] text-slate-600 xl:inline">
                  Ctrl K
                </kbd>
              </button>
            )}
            <div className="relative hidden lg:block" ref={toolsMenuRef}>
              <button
                id="btn-navbar-more-options"
                type="button"
                onClick={() => {
                  setIsToolsMenuOpen(!isToolsMenuOpen);
                  setIsUserMenuOpen(false);
                }}
                aria-label="Menú de herramientas del sistema"
                aria-expanded={isToolsMenuOpen}
                aria-controls="navbar-tools-panel"
                className={iconButton}
              >
                <MoreHorizontal className="h-5 w-5" />
              </button>
              {isToolsMenuOpen && (
                <div
                  id="navbar-tools-panel"
                  className="absolute right-0 mt-2 w-80 rounded-xl border border-[var(--border-control)] bg-white p-2 shadow-lg"
                >
                  {tools()}
                </div>
              )}
            </div>
            {currentUser ? (
              <div className="relative" ref={userMenuRef}>
                <button
                  id="btn-navbar-user-profile"
                  type="button"
                  onClick={() => {
                    setSessionMinutesLeft(Math.max(0, Math.ceil(getSessionRemainingMs() / 60000)));
                    setIsUserMenuOpen(!isUserMenuOpen);
                    setIsToolsMenuOpen(false);
                  }}
                  aria-label={`Perfil de usuario: ${currentUser.name}`}
                  aria-expanded={isUserMenuOpen}
                  aria-controls="navbar-user-panel"
                  className={`${iconButton} gap-2 px-1 sm:px-2`}
                >
                  <span
                    className={`flex h-7 w-7 items-center justify-center rounded-md text-xs font-bold text-white ${currentUser.avatarColor || "bg-blue-700"}`}
                  >
                    {currentUser.initials}
                  </span>
                  <span className="hidden text-xs font-semibold text-slate-800 xl:inline">
                    {currentUser.name}
                  </span>
                  {sessionMinutesLeft <= 5 && (
                    <span className="text-xs font-mono tabular-nums text-amber-800">
                      {sessionMinutesLeft} min
                    </span>
                  )}
                </button>
                {isUserMenuOpen && (
                  <div
                    id="navbar-user-panel"
                    className="absolute right-0 mt-2 w-64 rounded-xl border border-[var(--border-control)] bg-white p-2 shadow-lg"
                  >
                    <div className="border-b border-slate-100 p-3">
                      <p className="font-semibold">{currentUser.name}</p>
                      <p className="text-sm text-slate-600">
                        {currentUser.role}
                      </p>
                      <p className="mt-2 text-sm text-slate-600">
                        Cierre por inactividad en {sessionMinutesLeft} min
                      </p>
                      <p className="mt-1 text-xs text-slate-600">
                        El plazo se reinicia al mover el mouse, escribir o interactuar.
                      </p>
                      <button
                        type="button"
                        className="min-h-11 text-sm font-semibold text-blue-700"
                        disabled={isRefreshingSession}
                        onClick={async () => {
                          setIsRefreshingSession(true);
                          try {
                            await refreshSession();
                            setSessionMinutesLeft(
                              Math.max(
                                0,
                                Math.ceil(getSessionRemainingMs() / 60000),
                              ),
                            );
                            showToast.success("Sesión renovada");
                          } catch (error) {
                            showToast.error(
                              error instanceof Error
                                ? error.message
                                : "No se pudo renovar la sesión",
                            );
                          } finally {
                            setIsRefreshingSession(false);
                          }
                        }}
                      >
                        Renovar sesión
                      </button>
                    </div>
                    <p className="px-3 py-2 text-sm text-slate-600">
                      {isFirebaseSyncing
                        ? "Sincronizando cambios"
                        : isFirebaseConnected
                          ? "Conectado a la nube"
                          : "Sin conexión · datos locales"}
                    </p>
                    {toolButton(
                      "Cambiar mi clave",
                      onOpenChangePassword,
                      KeyRound,
                    )}
                    {toolButton("Cerrar sesión", onLogout, LogOut)}
                  </div>
                )}
              </div>
            ) : (
              <button
                id="btn-navbar-unlock"
                type="button"
                onClick={onOpenPasswordPrompt}
                aria-label="Habilitar permisos de edición"
                className={iconButton}
              >
                <KeyRound className="h-5 w-5" />
              </button>
            )}
            {onOpenQuickRequest && (
              <button
                id="btn-navbar-quick-request"
                type="button"
                onClick={onOpenQuickRequest}
                onMouseEnter={() => prefetchTarget("QuickRequestCreatorModal")}
                onFocus={() => prefetchTarget("QuickRequestCreatorModal")}
                aria-label="Crear reserva rápida pegando texto o correo con IA"
                title="Pegar solicitud de WhatsApp/correo (IA)"
                className={`${iconButton} sm:gap-1.5 sm:px-2.5 text-indigo-700 hover:bg-indigo-50`}
              >
                <Sparkles className="h-4 w-4" />
                <span className="hidden text-xs font-semibold xl:inline">Texto / IA</span>
              </button>
            )}
            {onNewReservation && (
              <button
                id="btn-new-reservation"
                type="button"
                onClick={onNewReservation}
                onMouseEnter={() => {
                  onPrefetchNewReservation?.();
                  prefetchTarget("ReservationModal");
                }}
                onFocus={() => {
                  onPrefetchNewReservation?.();
                  prefetchTarget("ReservationModal");
                }}
                className="ml-1 hidden h-8 items-center gap-1.5 rounded-lg bg-blue-700 px-3 text-xs font-semibold text-white hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0 motion-reduce:transition-none lg:inline-flex"
              >
                <Plus className="h-3.5 w-3.5" />
                Nueva reserva
              </button>
            )}
          </div>
        </div>
      </header>

      <nav
        aria-label="Navegación móvil"
        className={`no-print fixed inset-x-0 bottom-0 z-40 grid ${onNewReservation ? 'grid-cols-4' : 'grid-cols-3'} gap-1 border-t border-slate-200 bg-white/95 backdrop-blur-md px-2 pt-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom))] shadow-[0_-4px_16px_rgba(15,23,42,0.06)] lg:hidden`}
      >
        <button
          id="nav-mobile-tab-mobile"
          type="button"
          onClick={() => onViewChange(lastAgenda.current)}
          onMouseEnter={() => prefetchTarget(lastAgenda.current)}
          onFocus={() => prefetchTarget(lastAgenda.current)}
          aria-current={isAgenda ? "page" : undefined}
          className={`flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] font-semibold transition-colors motion-reduce:transition-none ${isAgenda ? "bg-blue-50 text-blue-800" : "text-slate-600"}`}
        >
          <Calendar className="h-5 w-5" />
          Agenda
        </button>
        <button
          id="nav-mobile-bottom-spaces"
          type="button"
          onClick={() => onViewChange("spaces")}
          onMouseEnter={() => prefetchTarget("spaces")}
          onFocus={() => prefetchTarget("spaces")}
          aria-current={currentView === "spaces" ? "page" : undefined}
          className={`flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] font-semibold transition-colors motion-reduce:transition-none ${currentView === "spaces" ? "bg-blue-50 text-blue-800" : "text-slate-600"}`}
        >
          <Building2 className="h-5 w-5" />
          Espacios
        </button>
        {onNewReservation && (
          <button
            id="btn-mobile-new-reservation"
            type="button"
            onClick={onNewReservation}
            onMouseEnter={() => {
              onPrefetchNewReservation?.();
              prefetchTarget("ReservationModal");
            }}
            onFocus={() => {
              onPrefetchNewReservation?.();
              prefetchTarget("ReservationModal");
            }}
            className="flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-xl bg-blue-700 hover:bg-blue-800 text-[11px] font-bold text-white shadow-xs active:scale-[0.98] transition motion-reduce:transition-none motion-reduce:active:scale-100"
          >
            <Plus className="h-5 w-5" />
            Reservar
          </button>
        )}
        <button
          id="btn-mobile-more-tools"
          type="button"
          onClick={() => setIsMobileDrawerOpen(true)}
          aria-haspopup="dialog"
          aria-current={!isAgenda && currentView !== 'spaces' ? 'page' : undefined}
          className={`flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] font-semibold ${!isAgenda && currentView !== 'spaces' ? 'bg-blue-50 text-blue-800' : 'text-slate-600'}`}
        >
          <MoreHorizontal className="h-5 w-5" />
          Más
        </button>
      </nav>
      {isMobileDrawerOpen && (
        <ModalOverlay
          onClose={() => setIsMobileDrawerOpen(false)}
          closeOnBackdrop
          aria-label="Navegación y herramientas"
          className="fixed inset-0 flex items-end justify-center bg-slate-900/40 lg:hidden"
        >
          <div className="max-h-[85dvh] w-full overflow-y-auto rounded-t-2xl bg-white p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
            <div className="mb-2 flex items-center justify-between">
              <h2 className="text-lg font-bold">Más opciones</h2>
              <button
                type="button"
                onClick={() => setIsMobileDrawerOpen(false)}
                aria-label="Cerrar opciones"
                className={iconButton}
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <nav aria-label="Secciones">{navigation(true)}</nav>
            <div className="mt-3 border-t border-slate-200 pt-3">
              <p className="px-3 pb-2 text-xs font-semibold uppercase tracking-wide text-slate-600">
                Herramientas
              </p>
              {onOpenQuickRequest && (
                <button
                  id="mobile-drawer-btn-quick-request"
                  type="button"
                  onClick={() => run(onOpenQuickRequest)}
                  onMouseEnter={() => prefetchTarget("QuickRequestCreatorModal")}
                  onFocus={() => prefetchTarget("QuickRequestCreatorModal")}
                  aria-label="Crear reserva rápida pegando texto o correo con IA"
                  className="mb-1 flex min-h-12 w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm font-medium text-indigo-800 hover:bg-indigo-50 transition-colors motion-reduce:transition-none"
                >
                  <Sparkles className="h-4 w-4 shrink-0 text-indigo-700" aria-hidden="true" />
                  <span>Pegar solicitud con Texto / IA</span>
                </button>
              )}
              {tools()}
            </div>
          </div>
        </ModalOverlay>
      )}
    </>
  );
};

export const Navbar = React.memo(NavbarComponent);
