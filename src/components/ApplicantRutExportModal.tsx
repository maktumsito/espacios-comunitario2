import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  Download,
  FileSpreadsheet,
  Loader2,
  RefreshCw,
  Search,
  Users,
} from 'lucide-react';
import type { Reservation } from '../types';
import { reloadAllFromFirestore } from '../services/reservationService';
import { recordAuditEntry } from '../services/auditLogService';
import { getStoredAuthUser } from '../services/authService';
import { showToast } from '../services/toastNotificationService';
import { normalizeApplicantNameKey, normalizeApplicantRutKey } from '../services/applicantDirectoryService';
import {
  buildApplicantRutPlainText,
  downloadApplicantRutCsv,
  extractApplicantNamesWithRut,
} from '../utils/applicantRutExport';
import { formatDisplayTitle } from '../utils/reservationVisuals';
import { BaseModal } from './common/BaseModal';

export interface ApplicantRutExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  reservations: readonly Reservation[];
  layer?: 'base' | 'nested';
  /** Optional override for full-database fetch (used in tests). */
  loadAllReservations?: () => Promise<Reservation[]>;
}

export const ApplicantRutExportModal: React.FC<ApplicantRutExportModalProps> = ({
  isOpen,
  onClose,
  reservations,
  layer = 'base',
  loadAllReservations = reloadAllFromFirestore,
}) => {
  const [allReservations, setAllReservations] = useState<Reservation[] | null>(null);
  const [isLoadingAll, setIsLoadingAll] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [mode, setMode] = useState<'unique' | 'all'>('unique');
  const [excludeCancelled, setExcludeCancelled] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [copied, setCopied] = useState(false);
  const requestIdRef = useRef(0);

  const fetchCompleteHistory = useCallback(
    async (notifySuccess = false) => {
      const reqId = ++requestIdRef.current;
      setIsLoadingAll(true);
      setLoadError(null);
      try {
        const fetched = await loadAllReservations();
        if (requestIdRef.current !== reqId) return;
        setAllReservations(fetched);
        if (notifySuccess) {
          showToast.success(`Base completa cargada (${fetched.length} reservas).`);
        }
      } catch (err) {
        if (requestIdRef.current !== reqId) return;
        const msg = err instanceof Error ? err.message : 'No se pudo consultar toda la base de datos.';
        setLoadError(`${msg} Mostrando las ${reservations.length} reservas cargadas en memoria.`);
      } finally {
        if (requestIdRef.current === reqId) {
          setIsLoadingAll(false);
        }
      }
    },
    [loadAllReservations, reservations.length]
  );

  useEffect(() => {
    if (!isOpen) return;
    setCopied(false);
    void fetchCompleteHistory(false);
    return () => {
      requestIdRef.current += 1;
    };
  }, [isOpen, fetchCompleteHistory]);

  const sourceReservations = allReservations ?? reservations;

  const extraction = useMemo(
    () =>
      extractApplicantNamesWithRut(sourceReservations, {
        mode,
        excludeCancelledOrRejected: excludeCancelled,
      }),
    [sourceReservations, mode, excludeCancelled]
  );

  const visibleRecords = useMemo(() => {
    const q = searchTerm.trim();
    if (!q) return extraction.records;
    const nameQ = normalizeApplicantNameKey(q);
    const rutQ = normalizeApplicantRutKey(q);
    return extraction.records.filter((rec) => {
      const matchName = nameQ && normalizeApplicantNameKey(rec.nombre).includes(nameQ);
      const matchRut = rutQ && rec.rutKey.includes(rutQ);
      return Boolean(matchName || matchRut);
    });
  }, [extraction.records, searchTerm]);

  const recordAuditExport = (formatLabel: string, count: number) => {
    void recordAuditEntry({
      action: 'DATA_EXPORTED',
      description: `Extracción de solicitantes (${formatLabel}): ${count} registros solo Nombre y RUT (sin talleres ni actividad municipal)`,
      reservaId: 'applicant_rut_export',
      user: getStoredAuthUser(),
    }).catch(() => {});
  };

  const handleCopy = async () => {
    if (visibleRecords.length === 0) return;
    const text = buildApplicantRutPlainText(visibleRecords);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      recordAuditExport('Portapapeles', visibleRecords.length);
      showToast.success(`${visibleRecords.length} registros (Nombre y RUT) copiados.`);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      showToast.error('No se pudo copiar automáticamente. Usa el botón Descargar CSV.');
    }
  };

  const handleDownloadCsv = () => {
    if (visibleRecords.length === 0) return;
    downloadApplicantRutCsv(visibleRecords);
    recordAuditExport('CSV', visibleRecords.length);
    showToast.success(`CSV descargado con ${visibleRecords.length} registros (Nombre y RUT).`);
  };

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={onClose}
      id="applicant-rut-export-modal"
      layer={layer}
      maxWidth="3xl"
      icon={<FileSpreadsheet className="h-5 w-5 text-blue-700" />}
      title="Extracción de Solicitantes (Solo Nombre y RUT)"
      subtitle="Excluye talleres y actividades municipales · Incluye únicamente personas con RUT registrado"
      containerClassName="max-h-[90vh] flex flex-col overflow-hidden"
      bodyClassName="p-4 sm:p-5 overflow-y-auto flex-1 space-y-4 text-slate-700"
      footer={
        <div className="flex w-full flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <span className="text-xs font-medium text-slate-600">
            {visibleRecords.length} {visibleRecords.length === 1 ? 'registro listo' : 'registros listos'} para extraer
          </span>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="min-h-10 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
            >
              Cerrar
            </button>
            <button
              type="button"
              onClick={() => void handleCopy()}
              disabled={visibleRecords.length === 0}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3.5 py-2 text-xs font-bold text-blue-800 hover:bg-blue-100 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              {copied ? <Check className="h-4 w-4 text-emerald-600" /> : <Copy className="h-4 w-4" />}
              <span>{copied ? 'Copiado' : 'Copiar lista (Nombre y RUT)'}</span>
            </button>
            <button
              type="button"
              onClick={handleDownloadCsv}
              disabled={visibleRecords.length === 0}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-bold text-white hover:bg-blue-800 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              <Download className="h-4 w-4" />
              <span>Descargar CSV ({visibleRecords.length})</span>
            </button>
          </div>
        </div>
      }
    >
      {/* Data source status banner */}
      <div className="flex flex-col gap-2 rounded-xl border border-blue-200 bg-blue-50/70 p-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-2 text-xs text-slate-700">
          {isLoadingAll ? (
            <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-blue-700" />
          ) : (
            <Users className="mt-0.5 h-4 w-4 shrink-0 text-blue-700" />
          )}
          <div>
            <p className="font-semibold text-slate-900">
              {isLoadingAll
                ? 'Cargando todas las reservas desde Firestore...'
                : allReservations !== null
                  ? `Base completa cargada (${allReservations.length} reservas totales)`
                  : `Usando reservas en memoria (${reservations.length} reservas)`}
            </p>
            <p className="text-[11px] text-slate-600">
              {extraction.records.length}{' '}
              {mode === 'unique' ? 'personas únicas con RUT' : 'reservas con RUT'} ·{' '}
              {extraction.excludedWorkshopsOrMunicipalCount} talleres/municipales excluidos ·{' '}
              {extraction.skippedWithoutRutCount} sin RUT omitidas
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void fetchCompleteHistory(true)}
          disabled={isLoadingAll}
          className="inline-flex min-h-9 shrink-0 items-center gap-1.5 self-start rounded-lg border border-blue-300 bg-white px-3 py-1.5 text-xs font-semibold text-blue-800 hover:bg-blue-100 disabled:opacity-50 cursor-pointer sm:self-center"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isLoadingAll ? 'animate-spin' : ''}`} />
          <span>Recargar todas</span>
        </button>
      </div>

      {loadError && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
          <span>{loadError}</span>
        </div>
      )}

      {/* Controls */}
      <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex-1 sm:max-w-xs">
          <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
          <input
            type="search"
            aria-label="Filtrar resultados por nombre o RUT"
            placeholder="Filtrar por nombre o RUT..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full rounded-lg border border-slate-300 bg-white py-1.5 pl-9 pr-3 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs">
          <div className="inline-flex rounded-lg border border-slate-300 bg-white p-0.5">
            <button
              type="button"
              aria-pressed={mode === 'unique'}
              onClick={() => setMode('unique')}
              className={`rounded-md px-2.5 py-1 font-semibold cursor-pointer ${
                mode === 'unique' ? 'bg-blue-700 text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Personas únicas
            </button>
            <button
              type="button"
              aria-pressed={mode === 'all'}
              onClick={() => setMode('all')}
              className={`rounded-md px-2.5 py-1 font-semibold cursor-pointer ${
                mode === 'all' ? 'bg-blue-700 text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Por reserva
            </button>
          </div>

          <label className="inline-flex items-center gap-1.5 font-medium text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={excludeCancelled}
              onChange={(e) => setExcludeCancelled(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
            />
            <span>Excluir canceladas/rechazadas</span>
          </label>
        </div>
      </div>

      {/* Results table: Strictly Nombre and RUT */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        {visibleRecords.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            {isLoadingAll
              ? 'Buscando personas con RUT...'
              : 'No se encontraron reservas no municipales ni de talleres con RUT registrado.'}
          </div>
        ) : (
          <div className="max-h-80 overflow-y-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
              <thead className="sticky top-0 bg-slate-100 text-slate-700">
                <tr>
                  <th className="w-12 px-3 py-2 font-semibold">#</th>
                  <th className="px-3 py-2 font-semibold">Nombre</th>
                  <th className="px-3 py-2 font-semibold">RUT</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visibleRecords.map((rec, idx) => (
                  <tr key={`${rec.rutKey}-${idx}`} className="hover:bg-slate-50">
                    <td className="px-3 py-2 font-mono text-slate-400">{idx + 1}</td>
                    <td className="px-3 py-2 font-semibold text-slate-900">
                      {formatDisplayTitle(rec.nombre)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-slate-700">
                      {rec.rut}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </BaseModal>
  );
};
