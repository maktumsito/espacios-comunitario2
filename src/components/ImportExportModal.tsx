import React, { useState, useEffect } from 'react';
import { ActivityTypeItem, EquipmentItem, LoanType, Reservation, SpaceInfo, SpaceBlock } from '../types';
import { WorkshopImport } from './WorkshopImport';
import { readReservationImportFile } from '../utils/workshopImportFile';
import type { WorkshopRow } from '../utils/workshopImport';
import { exportToCsv } from '../utils/csvExportImport';
import { recordAuditEntry } from '../services/auditLogService';
import { getStoredAuthUser } from '../services/authService';
import { INITIAL_RESERVATIONS } from '../data/initialData';
import { getChileLocalDateString } from '../utils/dateUtils';
import { analyzeCsvImportPreview, type CsvImportAnalysis } from '../utils/csvImportValidator';
import { simulateBackupRestoreInIsolation, validateBackupRecord } from '../utils/backupIntegrity';
import { validateReservationWithZod } from '../schemas/reservationSchema';
import { normalizeReservationInput } from '../utils/dataNormalization';
import { AuthUser, canPerformMassDataSync, getRoleDisplayName, isCristianShute } from '../services/authService';
import { BaseModal } from './common/BaseModal';
import { ConfirmationModal } from './common/ConfirmationModal';
import { ApplicantRutExportModal } from './ApplicantRutExportModal';
import { formatDateWithWeekdayChile, humanizeSystemError } from '../utils/humanErrorPrevention';
import {
  getBackupScheduleConfig,
  saveBackupScheduleConfig,
  createDatabaseBackup,
  getDatabaseBackupsList,
  downloadBackupFile,
  restoreDatabaseFromBackup,
  deleteDatabaseBackup,
  DatabaseBackupMetadata,
  DatabaseBackupRecord,
  calculateNextBackupDate,
  getDaysUntilNextBackup,
  getBackupIdentitySignature
} from '../services/backupService';
import {
  X,
  FileSpreadsheet,
  Upload,
  Download,
  CloudUpload,
  CheckCircle2,
  AlertCircle,
  Database,
  RefreshCw,
  Sparkles,
  ShieldAlert,
  ShieldCheck,
  Info,
  Clock,
  Trash2,
  RotateCcw,
  Calendar,
  Layers
} from 'lucide-react';

interface ImportExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  reservations: Reservation[];
  filteredReservations?: readonly Reservation[];
  spaces: SpaceInfo[];
  spaceBlocks?: SpaceBlock[];
  activityTypes?: ActivityTypeItem[];
  loanTypes?: LoanType[];
  equipment?: EquipmentItem[];
  onImportReservations: (newReservations: Reservation[]) => Promise<void>;
  onSyncAllToFirebase: () => Promise<{ count: number; error?: string }>;
  currentUser?: AuthUser | null;
  onRestoreFromBackup?: (restoredReservations: Reservation[]) => void;
}

export const ImportExportModal: React.FC<ImportExportModalProps> = ({
  isOpen,
  onClose,
  reservations,
  filteredReservations,
  spaces,
  spaceBlocks = [],
  activityTypes,
  loanTypes,
  equipment,
  onImportReservations,
  onSyncAllToFirebase,
  currentUser,
  onRestoreFromBackup
}) => {
  const [activeTab, setActiveTab] = useState<'backups' | 'csv'>('backups');
  const [, setIsUploading] = useState(false);
  const [syncStatus, setSyncStatus] = useState<{ type: 'idle' | 'loading' | 'success' | 'error'; msg?: string }>({
    type: 'idle'
  });
  const [importedCount, setImportedCount] = useState<number | null>(null);
  const [workshopSource, setWorkshopSource] = useState<{ rows: WorkshopRow[]; name: string } | null>(null);
  const [csvPreview, setCsvPreview] = useState<{ fileName: string; analysis: CsvImportAnalysis } | null>(null);

  // Backup state
  const [backupConfig, setBackupConfig] = useState(getBackupScheduleConfig());
  const [backupList, setBackupList] = useState<DatabaseBackupMetadata[]>([]);
  const [isLoadingBackups, setIsLoadingBackups] = useState(false);
  const [isCreatingBackup, setIsCreatingBackup] = useState(false);
  const [backupMessage, setBackupMessage] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);
  const [restoringBackupId, setRestoringBackupId] = useState<string | null>(null);
  const [includePersonalDataInCsv, setIncludePersonalDataInCsv] = useState(false);
  const [showRutExportModal, setShowRutExportModal] = useState(false);

  const [confirmDialog, setConfirmDialog] = useState<{
    isOpen: boolean;
    title: string;
    message: React.ReactNode;
    confirmLabel?: string;
    variant?: 'danger' | 'warning' | 'info' | 'primary';
    onConfirm: () => void;
  }>({
    isOpen: false,
    title: '',
    message: '',
    onConfirm: () => { }
  });

  // Load backups when opening modal
  useEffect(() => {
    if (isOpen) {
      loadBackups();
      setBackupConfig(getBackupScheduleConfig());
    }
  }, [isOpen]);

  const loadBackups = async () => {
    setIsLoadingBackups(true);
    try {
      const list = await getDatabaseBackupsList();
      setBackupList(list);
    } catch (err) {
      console.warn('Error loading backups:', err);
    } finally {
      setIsLoadingBackups(false);
    }
  };

  if (!isOpen) return null;

  const canManageSync = canPerformMassDataSync(currentUser);
  const roleName = getRoleDisplayName(currentUser?.role);

  const handleManualBackup = async () => {
    setIsCreatingBackup(true);
    setBackupMessage(null);
    try {
      const record = await createDatabaseBackup({
        tipo: 'manual',
        creadoPor: currentUser?.name || currentUser?.username || 'Administrador'
      });
      setBackupMessage({
        type: 'success',
        text: `¡Copia de seguridad creada exitosamente! Respaldo ${record.id} con ${record.totalReservas} reservas guardado en Firebase.`
      });
      setBackupConfig(getBackupScheduleConfig());
      await loadBackups();
    } catch (err: any) {
      setBackupMessage({
        type: 'error',
        text: `Error al crear la copia de seguridad: ${err?.message || 'Fallo de conexión'}`
      });
    } finally {
      setIsCreatingBackup(false);
    }
  };

  const handleRestoreBackup = async (backupMeta: DatabaseBackupMetadata) => {
    if (!canManageSync) {
      setBackupMessage({
        type: 'error',
        text: `Acceso restringido: El perfil ${roleName} no tiene permisos para restaurar copias de seguridad.`
      });
      return;
    }

    setConfirmDialog({
      isOpen: true,
      title: 'Restaurar Copia de Seguridad',
      message: `Vas a restaurar la base de datos a la copia del ${formatDateWithWeekdayChile(backupMeta.fecha) || backupMeta.fecha} (${backupMeta.id}). Se restablecerán ${backupMeta.totalReservas} reservas desde el respaldo reemplazando las ${reservations.length} reservas actuales. Crea una copia previa si deseas conservar el estado presente.`,
      variant: 'warning',
      confirmLabel: 'Restaurar Respaldo',
      onConfirm: async () => {
        setConfirmDialog(prev => ({ ...prev, isOpen: false }));
        setRestoringBackupId(backupMeta.id);
        setBackupMessage(null);
        try {
          // Fetch full payload and restore
          const res = await restoreDatabaseFromBackup(backupMeta as DatabaseBackupRecord, currentUser);
          if (res.success) {
            setBackupMessage({
              type: 'success',
              text: `¡Base de datos restaurada con éxito! ${res.count} reservas aplicadas.`
            });
            const restoredList = res.restoredReservations || (backupMeta as any).data?.reservas;
            if (onRestoreFromBackup && restoredList) {
              onRestoreFromBackup(restoredList);
            } else if (restoredList) {
              // If in-memory reservations need refresh
              // The restore service has already persisted these rows.
              await onRestoreFromBackup?.(restoredList);
            }
          } else {
            setBackupMessage({
              type: 'error',
              text: res.error || 'No se pudo restaurar la copia de seguridad.'
            });
          }
        } catch (err: any) {
          setBackupMessage({
            type: 'error',
            text: `Error durante la restauración: ${err?.message || 'Error inesperado'}`
          });
        } finally {
          setRestoringBackupId(null);
        }
      }
    });
  };

  const handleDeleteBackup = async (backupId: string) => {
    if (!isCristianShute(currentUser)) {
      setBackupMessage({ type: 'error', text: 'Solo Cristian Shute puede eliminar respaldos.' });
      return;
    }
    if (backupList.find(backup => backup.id === backupId)?.protected) {
      setBackupMessage({ type: 'error', text: 'Esta copia está protegida. Revisa su conservación en Salud y mantención del sistema.' });
      return;
    }
    if (!canManageSync) {
      setBackupMessage({
        type: 'error',
        text: 'Solo coordinadores y administradores pueden eliminar copias de seguridad.'
      });
      return;
    }

    setConfirmDialog({
      isOpen: true,
      title: 'Eliminar Copia de Seguridad',
      message: `Vas a eliminar permanentemente el respaldo "${backupId}" almacenado en la nube. Las reservas actuales de la agenda no se modificarán, pero no podrás volver a descargar ni restaurar esta copia.`,
      variant: 'danger',
      confirmLabel: 'Eliminar Respaldo',
      onConfirm: async () => {
        setConfirmDialog(prev => ({ ...prev, isOpen: false }));
        try {
          await deleteDatabaseBackup(backupId);
          setBackupList(prev => prev.filter(b => b.id !== backupId));
          setBackupMessage({
            type: 'success',
            text: 'Copia de seguridad eliminada.'
          });
        } catch {
          setBackupMessage({
            type: 'error',
            text: 'Error al eliminar la copia de seguridad.'
          });
        }
      }
    });
  };

  const handleToggleAutoBackup = async (enabled: boolean) => {
    const updated = await saveBackupScheduleConfig({ enabled });
    setBackupConfig(updated);
    setBackupMessage({
      type: 'info',
      text: enabled
        ? 'Copia de seguridad automática cada 15 días ACTIVADA.'
        : 'Copia de seguridad automática cada 15 días DESACTIVADA.'
    });
  };

  const handleDownloadBackup = async (backupId: string) => {
    try {
      await downloadBackupFile(backupId);
    } catch (err: any) {
      setBackupMessage({
        type: 'error',
        text: err?.message || 'No se pudo descargar la copia de seguridad.'
      });
    }
  };

  const handleUploadBackupJson = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!canManageSync) {
      setSyncStatus({
        type: 'error',
        msg: `Acceso restringido: El perfil ${roleName} no tiene permisos para restaurar archivos de respaldo.`
      });
      return;
    }
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 25 * 1024 * 1024) {
      setSyncStatus({
        type: 'error',
        msg: 'El archivo JSON excede el límite máximo seguro de 25 MB.'
      });
      return;
    }

    const reader = new FileReader();
    reader.onload = async (ev) => {
      try {
        const text = ev.target?.result as string;
        const parsed = JSON.parse(text);
        if (!parsed.data?.reservas && !Array.isArray(parsed.reservas)) {
          setSyncStatus({
            type: 'error',
            msg: 'El archivo JSON no tiene un formato válido de copia de seguridad.'
          });
          return;
        }
        if (parsed.data) {
          await validateBackupRecord(parsed);
        }

        if (parsed.data && (parsed.checksum || parsed.data.espacios)) {
          const simReport = await simulateBackupRestoreInIsolation(parsed);
          if (!simReport.valid) {
            setSyncStatus({
              type: 'error',
              msg: `Respaldo JSON rechazado en validación aislada: ${simReport.error || 'integridad comprometida.'}`
            });
            return;
          }
        }

        const rawList: any[] = parsed.data?.reservas || parsed.reservas;
        const validatedList: Reservation[] = [];
        const invalidErrors: string[] = [];
        rawList.forEach((item, idx) => {
          const normalized = normalizeReservationInput(item);
          const check = validateReservationWithZod(normalized);
          if (check.success) {
            validatedList.push(check.data as Reservation);
          } else {
            invalidErrors.push(`Fila ${idx + 1} (${item?.id || 'sin ID'}): ${check.firstError || 'Datos de reserva no válidos'}`);
          }
        });

        if (invalidErrors.length > 0) {
          setSyncStatus({
            type: 'error',
            msg: `El archivo JSON contiene ${invalidErrors.length} registro(s) inválido(s) (ej: ${invalidErrors[0]}). No se aplicaron cambios.`
          });
          return;
        }

        setConfirmDialog({
          isOpen: true,
          title: 'Restaurar Reservas desde Archivo JSON',
          message: `Archivo JSON verificado (${parsed.fecha || 'Sin fecha'}). Se validaron ${validatedList.length} reservas válidas sin errores de esquema. ¿Deseas restaurarlas en Firebase?`,
          variant: 'warning',
          confirmLabel: 'Restaurar Reservas',
          onConfirm: async () => {
            setConfirmDialog(prev => ({ ...prev, isOpen: false }));
            setSyncStatus({ type: 'loading', msg: 'Restaurando reservas desde archivo JSON...' });
            try {
              await onImportReservations(validatedList);
              setSyncStatus({
                type: 'success',
                msg: `¡Copia restaurada exitosamente! ${validatedList.length} reservas validadas y registradas en Firebase.`
              });
            } catch (error: any) {
              setSyncStatus({ type: 'error', msg: humanizeSystemError(error, { operation: 'restaurar el archivo JSON' }) });
            }
          }
        });
      } catch (err) {
        console.error('Error parsing backup JSON', err);
        setSyncStatus({
          type: 'error',
          msg: humanizeSystemError(err, { operation: 'leer el archivo JSON de copia de seguridad' })
        });
      }
    };
    reader.readAsText(file);
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!canManageSync) {
      setSyncStatus({
        type: 'error',
        msg: `Acceso restringido: El perfil ${roleName} no tiene permisos para importar archivos.`
      });
      return;
    }

    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';

    setIsUploading(true);
    try {
      const result = await readReservationImportFile(file);
      if (result.workshops) {
        setCsvPreview(null);
        setWorkshopSource({ rows: result.workshops, name: file.name });
        setSyncStatus({ type: 'idle' });
        setImportedCount(null);
        return;
      }
      const analysis = analyzeCsvImportPreview(result.csv, reservations);
      if (!analysis.headersValid) {
        setCsvPreview(null);
        setSyncStatus({
          type: 'error',
          msg: `Columnas requeridas faltantes en CSV: ${analysis.missingRequiredHeaders.join(', ')}.`
        });
        return;
      }
      if (analysis.totalRows === 0) {
        setCsvPreview(null);
        setSyncStatus({
          type: 'error',
          msg: 'No se pudieron extraer filas válidas del archivo CSV.'
        });
        return;
      }
      setCsvPreview({ fileName: file.name, analysis });
      setImportedCount(null);
      setSyncStatus({ type: 'idle' });
    } catch (err: any) {
      console.error('Error importing CSV', err);
      setSyncStatus({
        type: 'error',
        msg: err?.message || 'Error al importar el archivo CSV.'
      });
    } finally {
      setIsUploading(false);
    }
  };

  const handleSyncFirestore = async () => {
    if (!canManageSync) {
      setSyncStatus({
        type: 'error',
        msg: `Acceso restringido: El perfil ${roleName} no tiene permisos de sincronización masiva.`
      });
      return;
    }

    setSyncStatus({ type: 'loading', msg: 'Sincronizando todas las reservas con Firebase Firestore...' });
    const res = await onSyncAllToFirebase();
    if (res.error) {
      setSyncStatus({ type: 'error', msg: res.error });
    } else {
      setSyncStatus({
        type: 'success',
        msg: `¡Sincronización exitosa! ${res.count} reservas guardadas en Firebase Firestore en tiempo real.`
      });
    }
  };

  const handleLoadAndSyncSpreadsheet = async () => {
    if (!canManageSync) {
      setSyncStatus({
        type: 'error',
        msg: `Acceso restringido: El perfil ${roleName} no tiene permisos para sobreescribir la planilla.`
      });
      return;
    }

    setSyncStatus({ type: 'loading', msg: `Cargando las ${INITIAL_RESERVATIONS.length} reservas de la plantilla base a Firestore...` });
    try {
      await onImportReservations(INITIAL_RESERVATIONS);
      const res = { error: undefined as string | undefined };
      if (res.error) {
        setSyncStatus({ type: 'error', msg: res.error });
      } else {
        setSyncStatus({
          type: 'success',
          msg: `¡Plantilla base restaurada! ${INITIAL_RESERVATIONS.length} reservas registradas en la base de datos.`
        });
      }
    } catch (error: any) { setSyncStatus({ type: "error", msg: error?.message || "No se pudo importar." }); }
  };

  const nextBackupDateStr = calculateNextBackupDate(backupConfig.lastBackupTimestamp, backupConfig.intervalDays);
  const daysRemaining = getDaysUntilNextBackup(backupConfig.lastBackupTimestamp, backupConfig.intervalDays);

  return (
    <>
      <BaseModal
        isOpen={isOpen}
        onClose={onClose}
        maxWidth="2xl"
        layer="base"
        title="Base de Datos y Copias de Seguridad"
        subtitle="Respaldos periódicos automáticos cada 15 días, snapshots en Firebase y exportación CSV"
        icon={<Database className="w-5 h-5 text-blue-600" />}
        containerClassName="max-h-[92vh] flex flex-col overflow-hidden"
        bodyClassName="p-4 sm:p-6 overflow-y-auto space-y-4"
        footer={
          <div className="flex justify-end w-full">
            <button
              onClick={onClose}
              className="min-h-[44px] px-5 py-2 rounded-xl bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 text-xs sm:text-sm font-bold shadow-2xs transition cursor-pointer"
            >
              Cerrar
            </button>
          </div>
        }
      >
        {/* Tab Navigation */}
        <div role="group" aria-label="Copias, importación y exportación" className="flex flex-wrap items-center p-1 bg-slate-100/80 rounded-2xl border border-slate-200 gap-1 text-xs font-semibold">
          <button
            id="tab-btn-backups"
            type="button"
            aria-pressed={activeTab === 'backups'}
            onClick={() => setActiveTab('backups')}
            className={`min-h-[44px] flex-1 py-2 px-3 rounded-xl flex items-center justify-center space-x-2 transition cursor-pointer ${activeTab === 'backups'
              ? 'bg-white text-blue-700 font-bold shadow-xs border border-slate-200/80'
              : 'text-slate-600 hover:text-slate-900'
              }`}
          >
            <ShieldCheck className="w-4 h-4 text-emerald-600" />
            <span>Copias de Seguridad (Cada 15 Días)</span>
            <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-emerald-100 text-emerald-800 font-bold">
              {backupConfig.enabled ? 'ACTIVO' : 'PAUSADO'}
            </span>
          </button>

          <button
            id="tab-btn-csv"
            type="button"
            aria-pressed={activeTab === 'csv'}
            onClick={() => setActiveTab('csv')}
            className={`min-h-11 flex-1 py-2 px-3 rounded-xl flex items-center justify-center space-x-2 transition cursor-pointer ${activeTab === 'csv'
              ? 'bg-white text-blue-700 font-bold shadow-xs border border-slate-200/80'
              : 'text-slate-600 hover:text-slate-900'
              }`}
          >
            <FileSpreadsheet className="w-4 h-4 text-blue-600" />
            <span>Excel, Planilla y CSV</span>
          </button>
        </div>

        {/* Backup Feedback Message */}
        {backupMessage && (
          <div
            className={`p-3 rounded-xl text-xs flex items-center justify-between border ${backupMessage.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : backupMessage.type === 'error'
                ? 'bg-rose-50 border-rose-200 text-rose-900'
                : 'bg-blue-50 border-blue-200 text-blue-900'
              }`}
          >
            <div className="flex items-center space-x-2">
              {backupMessage.type === 'success' && <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />}
              {backupMessage.type === 'error' && <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />}
              {backupMessage.type === 'info' && <Info className="w-4 h-4 text-blue-600 shrink-0" />}
              <span>{backupMessage.text}</span>
            </div>
            <button
              onClick={() => setBackupMessage(null)}
              className="text-slate-400 hover:text-slate-700 ml-2"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* ========================================================================= */}
        {/* TAB 1: COPIAS DE SEGURIDAD AUTOMÁTICAS (CADA 15 DÍAS)                     */}
        {/* ========================================================================= */}
        {activeTab === 'backups' && (
          <div className="space-y-4">
            {/* 1. Automated 15-Day Status Card */}
            <div className="p-4 rounded-2xl bg-gradient-to-br from-emerald-50/70 via-blue-50/40 to-slate-50 border border-emerald-200/80 space-y-3">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div className="flex items-center space-x-2">
                  <div className="p-1.5 bg-emerald-600 text-white rounded-lg shadow-2xs">
                    <ShieldCheck className="w-4 h-4" />
                  </div>
                  <div>
                    <h4 className="text-sm font-bold text-slate-900">
                      Copia de Seguridad Automática de Base de Datos
                    </h4>
                    <p className="text-[11px] text-slate-500">
                      Ciclo programado: <strong>Una vez cada 15 días</strong> (Firestore + Caché local)
                    </p>
                  </div>
                </div>

                {/* Automation Toggle Switch */}
                <div className="flex items-center space-x-2">
                  {(() => {
                    const hasConfirmedRemote = backupList.some(b => b.storageStatus === 'firestore_confirmed');
                    return (
                      <span className={`text-[11px] font-bold ${!backupConfig.enabled
                        ? 'text-slate-400'
                        : hasConfirmedRemote
                          ? 'text-emerald-700'
                          : 'text-amber-700'
                        }`}>
                        {!backupConfig.enabled
                          ? 'Automatización Pausada'
                          : hasConfirmedRemote
                            ? 'Automatización Activa (Confirmada en Firestore)'
                            : 'Solo Local (Sin confirmación remota)'}
                      </span>
                    );
                  })()}
                  <label className="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      checked={backupConfig.enabled}
                      onChange={(e) => handleToggleAutoBackup(e.target.checked)}
                      className="sr-only peer"
                    />
                    <div className="w-9 h-5 bg-slate-300 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-emerald-600"></div>
                  </label>
                </div>
              </div>

              {/* Status metrics grid */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1 text-xs">
                {(() => {
                  const latestBackup = backupList.length > 0 ? backupList[0] : null;
                  const displayDate = latestBackup ? latestBackup.fecha : null;
                  const displayTimestamp = latestBackup?.timestamp ? new Date(latestBackup.timestamp).getTime() : null;

                  return (
                    <div className="p-3 bg-white/90 rounded-xl border border-emerald-100 shadow-2xs">
                      <div className="flex items-center space-x-1.5 text-slate-500 text-[11px] font-medium">
                        <Clock className="w-3.5 h-3.5 text-emerald-600" />
                        <span>Último Respaldo:</span>
                      </div>
                      <div className="text-sm font-bold text-slate-800 mt-1">
                        {displayDate || 'Sin respaldos registrados'}
                      </div>
                      <div className="text-[10px] text-slate-400 mt-0.5">
                        {displayTimestamp
                          ? `Hace ${Math.floor((Date.now() - displayTimestamp) / (1000 * 60 * 60 * 24))} día(s) (${latestBackup?.storageStatus === 'firestore_confirmed' ? 'Confirmado en Firestore' : 'Solo local'})`
                          : 'Aún no hay copias de seguridad'}
                      </div>
                    </div>
                  );
                })()}

                <div className="p-3 bg-white/90 rounded-xl border border-blue-100 shadow-2xs">
                  <div className="flex items-center space-x-1.5 text-slate-500 text-[11px] font-medium">
                    <Calendar className="w-3.5 h-3.5 text-blue-600" />
                    <span>Próximo Respaldo:</span>
                  </div>
                  <div className="text-sm font-bold text-blue-800 mt-1">
                    {nextBackupDateStr}
                  </div>
                  <div className="text-[10px] text-blue-600 font-medium mt-0.5">
                    {daysRemaining === 0 ? 'Programado para hoy' : `En ${daysRemaining} día(s)`}
                  </div>
                </div>

                <div className="p-3 bg-white/90 rounded-xl border border-slate-200 shadow-2xs">
                  <div className="flex items-center space-x-1.5 text-slate-500 text-[11px] font-medium">
                    <Layers className="w-3.5 h-3.5 text-slate-600" />
                    <span>Alcance del Snapshot:</span>
                  </div>
                  <div className="text-sm font-bold text-slate-800 mt-1">
                    {reservations.length} reservas
                  </div>
                  <div className="text-[10px] text-slate-500 mt-0.5">
                    Incluye salas, inventario y usuarios
                  </div>
                </div>
              </div>

              {/* Action buttons */}
              <div className="flex flex-col sm:flex-row gap-2 pt-1">
                <button
                  id="btn-create-manual-backup"
                  onClick={handleManualBackup}
                  disabled={isCreatingBackup}
                  className="flex-1 py-2.5 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold shadow-xs flex items-center justify-center space-x-2 transition cursor-pointer"
                >
                  {isCreatingBackup ? (
                    <>
                      <RefreshCw className="w-4 h-4 animate-spin" />
                      <span>Generando Copia de Seguridad en Firebase...</span>
                    </>
                  ) : (
                    <>
                      <CloudUpload className="w-4 h-4" />
                      <span>Crear Copia de Seguridad Ahora (Manual)</span>
                    </>
                  )}
                </button>

                {/* Upload and restore JSON file */}
                {canManageSync && (
                  <label className="py-2.5 px-3 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-xs font-semibold shadow-2xs flex items-center justify-center space-x-1.5 cursor-pointer transition focus-within:ring-2 focus-within:ring-blue-500">
                    <Upload className="w-4 h-4 text-blue-600" />
                    <span>Cargar Respaldo JSON</span>
                    <input
                      type="file"
                      accept=".json,application/json"
                      onChange={handleUploadBackupJson}
                      className="sr-only"
                    />
                  </label>
                )}
              </div>
            </div>

            {/* 2. Historial de Copias de Seguridad Guardadas */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-bold text-slate-900 flex items-center space-x-1.5">
                  <Clock className="w-3.5 h-3.5 text-slate-500" />
                  <span>Historial de Copias de Seguridad Disponibles</span>
                  <span className="text-[11px] font-mono text-slate-400 font-normal">
                    ({backupList.length})
                  </span>
                </h4>

                <button
                  onClick={loadBackups}
                  disabled={isLoadingBackups}
                  className="text-[11px] text-blue-600 hover:text-blue-800 flex items-center space-x-1 cursor-pointer"
                >
                  <RefreshCw className={`w-3 h-3 ${isLoadingBackups ? 'animate-spin' : ''}`} />
                  <span>Actualizar lista</span>
                </button>
              </div>

              {(() => {
                // Deduplicación reactiva garantizada: evita mostrar respaldos idénticos (misma fecha, hora, tamaño y cantidad de reservas)
                const seenKeys = new Set<string>();
                const deduplicatedBackups = backupList.filter((b) => {
                  const sig = `${getBackupIdentitySignature(b)}:${b.checksum || b.id}:${b.protected ? b.id : ""}`;
                  if (seenKeys.has(sig)) return false;
                  seenKeys.add(sig);
                  return true;
                });

                if (isLoadingBackups) {
                  return (
                    <div className="p-6 text-center text-xs text-slate-400 bg-slate-50 rounded-2xl border border-slate-200">
                      <RefreshCw className="w-5 h-5 animate-spin mx-auto text-blue-500 mb-1" />
                      <span>Cargando lista de copias de seguridad...</span>
                    </div>
                  );
                }

                if (deduplicatedBackups.length === 0) {
                  return (
                    <div className="p-6 text-center text-xs text-slate-500 bg-slate-50 rounded-2xl border border-dashed border-slate-200 space-y-1">
                      <ShieldCheck className="w-6 h-6 text-emerald-500 mx-auto mb-1" />
                      <p className="font-semibold text-slate-700">Aún no hay copias de seguridad registradas</p>
                      <p className="text-[11px] text-slate-400">
                        El sistema creará la primera copia automáticamente en segundo plano o puedes pulsar "Crear Copia de Seguridad Ahora".
                      </p>
                    </div>
                  );
                }

                return (
                  <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                    {deduplicatedBackups.map((backup) => (
                      <div
                        key={backup.id}
                        className="p-3 bg-white rounded-xl border border-slate-200 hover:border-slate-300 shadow-2xs flex items-center justify-between gap-3 text-xs transition"
                      >
                        <div className="space-y-0.5 min-w-0 flex-1">
                          <div className="flex items-center space-x-2 flex-wrap gap-y-1">
                            <span className="font-bold text-slate-800">
                              {backup.fecha}
                            </span>
                            <span
                              className={`text-[10px] px-2 py-0.5 rounded-md font-semibold ${backup.tipo === 'automatica_15_dias'
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                : 'bg-purple-50 text-purple-700 border border-purple-200'
                                }`}
                            >
                              {backup.tipo === 'automatica_15_dias' ? 'Automática (15 días)' : 'Manual'}
                            </span>
                            <span
                              className={`text-[10px] px-2 py-0.5 rounded-md font-semibold flex items-center space-x-1 ${backup.storageStatus === 'firestore_confirmed'
                                ? 'bg-blue-50 text-blue-700 border border-blue-200'
                                : 'bg-amber-50 text-amber-700 border border-amber-200'
                                }`}
                            >
                              <span>{backup.storageStatus === 'firestore_confirmed' ? '☁️ En Firestore' : '💾 Solo local'}</span>
                            </span>
                            <span className="text-[10px] font-mono text-slate-400">
                              {backup.timestamp.slice(11, 16)} hrs
                            </span>
                          </div>

                          <div className="text-[11px] text-slate-500 truncate">
                            {backup.totalReservas} {backup.totalReservas === 1 ? 'reserva' : 'reservas'} • {backup.totalEspacios} {backup.totalEspacios === 1 ? 'espacio' : 'espacios'} • {Math.round((backup.tamanoBytes || 0) / 1024)} KB
                          </div>
                        </div>

                        {/* Action buttons */}
                        <div className="flex items-center space-x-1.5 shrink-0">
                          <button
                            id={`btn-download-${backup.id}`}
                            onClick={() => handleDownloadBackup(backup.id)}
                            title="Descargar copia como archivo JSON"
                            className="p-1.5 rounded-lg bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-600 hover:text-slate-900 transition cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5 text-blue-600" />
                          </button>

                          {canManageSync && (
                            <button
                              id={`btn-restore-${backup.id}`}
                              onClick={() => handleRestoreBackup(backup)}
                              disabled={restoringBackupId === backup.id}
                              title="Restaurar base de datos a este punto"
                              className="p-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-700 transition cursor-pointer disabled:opacity-50"
                            >
                              <RotateCcw className={`w-3.5 h-3.5 ${restoringBackupId === backup.id ? 'animate-spin' : ''}`} />
                            </button>
                          )}

                          {isCristianShute(currentUser) && (
                            <button
                              id={`btn-delete-${backup.id}`}
                              onClick={() => handleDeleteBackup(backup.id)}
                              disabled={backup.protected}
                              title={backup.protected ? 'Copia protegida contra eliminación' : 'Eliminar registro de copia de seguridad'}
                              className="p-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-600 transition cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                );
              })()}
            </div>
          </div>
        )}

        {/* ========================================================================= */}
        {/* TAB 2: PLANILLA Y ARCHIVOS CSV                                            */}
        {/* ========================================================================= */}
        {activeTab === 'csv' && (
          <div className="space-y-4">
            {/* Informative Explanation */}
            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-2xl space-y-1.5 text-xs">
              <div className="flex items-center space-x-1.5 font-bold text-slate-800">
                <Info className="w-4 h-4 text-blue-600 shrink-0" />
                <span>Gestión de Planilla y Exportaciones CSV:</span>
              </div>
              <p className="text-[11px] text-slate-600 leading-relaxed">
                • <strong>Exportar CSV ({reservations.length} registros):</strong> Genera un archivo tabular compatible con Excel y Google Sheets con todas las reservas registradas.
              </p>
              <p className="text-[11px] text-slate-600 leading-relaxed">
                • <strong>Restaurar Planilla Base ({INITIAL_RESERVATIONS.length} registros):</strong> Restaura el catálogo a la plantilla estándar inicial de talleres y préstamos fijos.
              </p>
            </div>

            {/* Firebase Mass Sync Section */}
            {canManageSync ? (
              <div className="p-4 rounded-2xl bg-blue-50/60 border border-blue-200 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center space-x-2">
                    <CloudUpload className="w-5 h-5 text-blue-600" />
                    <span className="font-bold text-sm text-slate-900">Sincronización a Base de Datos</span>
                  </div>
                  <span className="text-[11px] font-mono font-medium px-2 py-0.5 rounded bg-blue-100 text-blue-700 border border-blue-200">
                    {reservations.length} reservas activas
                  </span>
                </div>

                <p className="text-xs text-slate-600 leading-relaxed">
                  Sube y actualiza en masa todas las reservas a Firebase Firestore para mantener sincronizados todos los dispositivos de la red municipal.
                </p>

                <div className="flex flex-col sm:flex-row gap-2 pt-1">
                  <button
                    id="btn-sync-all-firebase"
                    onClick={handleSyncFirestore}
                    disabled={syncStatus.type === 'loading'}
                    className="flex-1 py-2.5 px-3 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-bold shadow-xs flex items-center justify-center space-x-2 transition cursor-pointer"
                  >
                    {syncStatus.type === 'loading' ? (
                      <>
                        <RefreshCw className="w-4 h-4 animate-spin" />
                        <span>Sincronizando...</span>
                      </>
                    ) : (
                      <>
                        <CloudUpload className="w-4 h-4" />
                        <span>Sincronizar a Firebase ({reservations.length})</span>
                      </>
                    )}
                  </button>

                  <button
                    id="btn-load-full-spreadsheet"
                    onClick={handleLoadAndSyncSpreadsheet}
                    disabled={syncStatus.type === 'loading'}
                    className="py-2.5 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold shadow-xs flex items-center justify-center space-x-1.5 transition cursor-pointer"
                  >
                    <Sparkles className="w-4 h-4" />
                    <span>Restaurar Planilla Base ({INITIAL_RESERVATIONS.length})</span>
                  </button>
                </div>

                {syncStatus.type === 'success' && (
                  <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-800 flex items-center space-x-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>{syncStatus.msg}</span>
                  </div>
                )}

                {syncStatus.type === 'error' && (
                  <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex items-center space-x-2">
                    <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                    <span>{syncStatus.msg}</span>
                  </div>
                )}
              </div>
            ) : (
              <div className="p-4 rounded-2xl bg-amber-50/70 border border-amber-200 space-y-2">
                <div className="flex items-center space-x-2 text-amber-900 font-bold text-xs">
                  <ShieldAlert className="w-4 h-4 text-amber-600" />
                  <span>Funciones de Carga Masiva y Sincronización Restringidas</span>
                </div>
                <p className="text-xs text-amber-800 leading-relaxed">
                  El perfil de usuario actual (<strong>{roleName}</strong>) tiene permisos de operación y consulta. Por seguridad de los datos municipales, la sobreescritura masiva de la base de datos y la restauración de la plantilla están reservadas exclusivamente a los perfiles <strong>Administrador</strong> y <strong>Coordinador</strong>.
                </p>
              </div>
            )}

            {canManageSync && <WorkshopImport spaces={spaces} spaceBlocks={spaceBlocks} reservations={reservations} onImportReservations={onImportReservations} source={workshopSource} currentUser={currentUser} activityTypes={activityTypes} loanTypes={loanTypes} equipment={equipment} />}

            <section aria-labelledby="reservation-csv-title" className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50 p-4">
              <h3 id="reservation-csv-title" className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <Download aria-hidden="true" className="h-4 w-4 text-emerald-700" />
                Descargar reservas en CSV
              </h3>
              <p className="text-sm text-slate-700">
                El archivo se puede abrir en Excel o Google Sheets. Incluye solo datos que el sistema ya cargó.
              </p>
              {canManageSync && (
                <label className="flex items-center gap-2 text-xs text-slate-700 py-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includePersonalDataInCsv}
                    onChange={(e) => setIncludePersonalDataInCsv(e.target.checked)}
                    className="w-4 h-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                  />
                  <span>Incluir datos personales (RUT, domicilio, teléfono y correo)</span>
                </label>
              )}
              {filteredReservations && (
                <>
                  <button type="button" id="btn-modal-export-filtered-csv"
                    disabled={filteredReservations.length === 0}
                    onClick={() => {
                      const withPii = canManageSync && includePersonalDataInCsv;
                      exportToCsv(filteredReservations, 'reservas_filtradas_' + getChileLocalDateString() + '.csv', {
                        includePersonalData: withPii,
                      });
                      if (canManageSync) {
                        void recordAuditEntry({
                          action: 'DATA_EXPORTED',
                          description: `Exportación CSV filtrada de ${filteredReservations.length} registros (${withPii ? 'con datos personales' : 'sin datos personales'})`,
                          reservaId: 'csv_export',
                          user: getStoredAuthUser(),
                        }).catch(() => {});
                      }
                    }}
                    className="min-h-11 w-full rounded-lg bg-blue-700 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:bg-slate-200 disabled:text-slate-700">
                    Descargar resultados filtrados ({filteredReservations.length})
                  </button>
                  {filteredReservations.length === 0 && <p className="text-sm text-slate-700">Los filtros no tienen resultados para descargar.</p>}
                </>
              )}
              <button type="button" id="btn-modal-export-csv"
                disabled={reservations.length === 0}
                onClick={() => {
                  const withPii = canManageSync && includePersonalDataInCsv;
                  exportToCsv(reservations, 'respaldo_reservas_' + getChileLocalDateString() + '.csv', {
                    includePersonalData: withPii,
                  });
                  if (canManageSync) {
                    void recordAuditEntry({
                      action: 'DATA_EXPORTED',
                      description: `Exportación CSV de ${reservations.length} registros (${withPii ? 'con datos personales' : 'sin datos personales'})`,
                      reservaId: 'csv_export',
                      user: getStoredAuthUser(),
                    }).catch(() => {});
                  }
                }}
                className="min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-100 disabled:text-slate-500">
                Descargar todas las reservas cargadas ({reservations.length})
              </button>
              {canManageSync && (
                <button
                  type="button"
                  id="btn-modal-extract-rut-names"
                  onClick={() => setShowRutExportModal(true)}
                  className="min-h-11 w-full rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm font-semibold text-blue-800 hover:bg-blue-100 cursor-pointer"
                >
                  Extraer solicitantes (solo Nombre y RUT, sin talleres ni actividad municipal)
                </button>
              )}
            </section>

            {/* CSV Import */}
            {canManageSync && (
              <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-xs text-slate-800 flex items-center space-x-1.5">
                    <Upload className="w-4 h-4 text-blue-600" />
                    <span>Importar Excel o CSV</span>
                  </span>
                  <span className="text-[10px] bg-blue-100 text-blue-800 px-2 py-0.5 rounded-full font-semibold">
                    Gestión
                  </span>
                </div>
                <p className="text-xs text-slate-500">
                  Sube talleres en Excel o CSV para revisarlos y elegir sus espacios. También admite respaldos CSV con columnas de reservas.
                </p>
                <label className="w-full py-3 px-4 rounded-xl bg-white hover:bg-slate-50 border border-dashed border-slate-300 hover:border-blue-500 text-xs font-semibold text-slate-600 flex flex-col items-center justify-center cursor-pointer transition shadow-2xs focus-within:ring-2 focus-within:ring-blue-500">
                  <Upload className="w-5 h-5 text-slate-400 mb-1" />
                  <span>Seleccionar archivo Excel o CSV</span>
                  <input
                    type="file"
                    accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                    onChange={handleFileUpload}
                    className="sr-only"
                  />
                </label>
                {csvPreview && (
                  <div className="p-3.5 bg-white border border-blue-200 rounded-xl space-y-2.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-slate-900 truncate">
                        Vista previa de importación: {csvPreview.fileName}
                      </span>
                      <span className="text-[11px] font-mono text-slate-500">
                        {csvPreview.analysis.totalRows} filas
                      </span>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5 text-[11px]">
                      <div className="p-2 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-900">
                        <div className="font-bold">{csvPreview.analysis.toCreate.length}</div>
                        <div>A crear</div>
                      </div>
                      <div className="p-2 rounded-lg bg-blue-50 border border-blue-200 text-blue-900">
                        <div className="font-bold">{csvPreview.analysis.toUpdate.length}</div>
                        <div>A actualizar</div>
                      </div>
                      <div className="p-2 rounded-lg bg-slate-100 border border-slate-200 text-slate-700">
                        <div className="font-bold">{csvPreview.analysis.unchanged.length}</div>
                        <div>Sin cambios</div>
                      </div>
                      <div className="p-2 rounded-lg bg-amber-50 border border-amber-200 text-amber-900">
                        <div className="font-bold">{csvPreview.analysis.duplicates.length}</div>
                        <div>Duplicados</div>
                      </div>
                      <div className="p-2 rounded-lg bg-rose-50 border border-rose-200 text-rose-900">
                        <div className="font-bold">{csvPreview.analysis.rejected.length}</div>
                        <div>Rechazados</div>
                      </div>
                    </div>
                    {(csvPreview.analysis.duplicates.length > 0 || csvPreview.analysis.rejected.length > 0) && (
                      <ul className="space-y-1 text-[11px] text-rose-800 bg-rose-50/60 border border-rose-200 rounded-lg p-2 max-h-28 overflow-y-auto">
                        {[...csvPreview.analysis.rejected, ...csvPreview.analysis.duplicates].slice(0, 5).map(issue => (
                          <li key={`${issue.action}-${issue.rowNumber}`}>
                            Fila {issue.rowNumber} ({issue.action === 'duplicate' ? 'duplicado' : 'rechazado'}): {issue.reason}
                          </li>
                        ))}
                      </ul>
                    )}
                    <div className="flex items-center justify-end gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setCsvPreview(null)}
                        className="px-3 py-1.5 rounded-lg border border-slate-300 text-slate-700 text-xs font-semibold hover:bg-slate-50 cursor-pointer"
                      >
                        Cancelar
                      </button>
                      <button
                        type="button"
                        disabled={csvPreview.analysis.importableReservations.length === 0}
                        onClick={async () => {
                          const toCommit = csvPreview.analysis.importableReservations;
                          setIsUploading(true);
                          try {
                            await onImportReservations(toCommit);
                            setImportedCount(toCommit.length);
                            setCsvPreview(null);
                            setSyncStatus({
                              type: 'success',
                              msg: `¡Importación confirmada! ${toCommit.length} registro(s) creados/actualizados (${csvPreview.analysis.duplicates.length} duplicados y ${csvPreview.analysis.rejected.length} inválidos omitidos).`
                            });
                          } catch (err: any) {
                            setSyncStatus({ type: 'error', msg: err?.message || 'Error al confirmar importación CSV.' });
                          } finally {
                            setIsUploading(false);
                          }
                        }}
                        className="px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
                      >
                        Confirmar importación ({csvPreview.analysis.importableReservations.length})
                      </button>
                    </div>
                  </div>
                )}
                {importedCount !== null && (
                  <div className="p-2.5 bg-blue-50 border border-blue-200 rounded-xl text-xs text-blue-800 flex items-center space-x-2">
                    <CheckCircle2 className="w-4 h-4 text-blue-600 shrink-0" />
                    <span>¡Se importaron correctamente {importedCount} registros!</span>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </BaseModal>

      <ConfirmationModal
        isOpen={confirmDialog.isOpen}
        title={confirmDialog.title}
        message={confirmDialog.message}
        variant={confirmDialog.variant}
        confirmLabel={confirmDialog.confirmLabel}
        onConfirm={confirmDialog.onConfirm}
        onCancel={() => setConfirmDialog((prev) => ({ ...prev, isOpen: false }))}
      />

      <ApplicantRutExportModal
        isOpen={showRutExportModal}
        onClose={() => setShowRutExportModal(false)}
        reservations={reservations}
        layer="nested"
      />
    </>
  );
};
