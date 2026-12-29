import { formatDisplayTitle } from '../utils/reservationVisuals';
import React, { useDeferredValue, useState, useMemo } from 'react';
import { normalizeApplicantNameKey } from '../services/applicantDirectoryService';
import { SpaceRating, Reservation } from '../types';
import { addChileCalendarDays, formatDateDDMMYYYY, getChileLocalDateString } from '../utils/dateUtils';
import { getPhoneContactActions } from '../utils/phoneUtils';
import {
  generateMondayEmailReport,
  isEligibleForRating,
  getCurrentWeekendEndStr
} from '../services/ratingService';
import {
  Star,
  Cake,
  AlertTriangle,
  CheckCircle2,
  Copy,
  Trash2,
  Search,
  Building2,
  Clock,
  Send
} from 'lucide-react';
import { ConfirmationModal } from './common/ConfirmationModal';
import { EmptyState } from './common/EmptyState';

interface RatingsDashboardViewProps {
  ratings: SpaceRating[];
  reservations: Reservation[];
  currentUser?: { name?: string; role?: string; email?: string;[key: string]: any } | null;
  onOpenRatingModal: (reservation: Reservation, rating?: SpaceRating) => void;
  onDeleteRating: (ratingId: string) => void;
}

export const RatingsDashboardView: React.FC<RatingsDashboardViewProps> = ({
  ratings,
  reservations,
  onOpenRatingModal,
  onDeleteRating
}) => {
  const [searchTerm, setSearchTerm] = useState('');
  const deferredSearch = useDeferredValue(searchTerm);
  const [filterMode, setFilterMode] = useState<'all' | 'incidents' | 'positive'>('all');
  const [copiedEmail, setCopiedEmail] = useState(false);
  const [autoSendSuccess, setAutoSendSuccess] = useState(false);
  const [isReportOpen, setIsReportOpen] = useState(false);
  const [ratingToDelete, setRatingToDelete] = useState<string | null>(null);

  // Date boundary: 1 week ago from today (yyyy-MM-dd) in America/Santiago
  const todayStr = useMemo(() => getChileLocalDateString(), []);
  const oneWeekAgoStr = useMemo(() => addChileCalendarDays(todayStr, -7), [todayStr]);

  // End of current weekend (Sunday of current week) to prevent rating birthdays in advance
  const currentWeekendEndStr = useMemo(() => {
    return getCurrentWeekendEndStr(new Date());
  }, []);

  // Calculate Monday report data lazily when the report details section is opened or requested
  const mondayReport = useMemo(() => {
    if (!isReportOpen) return null;
    return generateMondayEmailReport(ratings, reservations);
  }, [isReportOpen, ratings, reservations]);

  const reservationById = useMemo(() => {
    const map = new Map<string, Reservation>();
    for (let i = 0; i < reservations.length; i++) {
      const r = reservations[i];
      if (r.id) map.set(r.id, r);
    }
    return map;
  }, [reservations]);

  // Filter reservations strictly to Birthday Loans from the current weekend or past 7 days (never in advance)
  const birthdayReservations = useMemo(() => {
    return reservations.filter(r =>
      isEligibleForRating(r) &&
      r.fecha >= oneWeekAgoStr &&
      r.fecha <= currentWeekendEndStr
    );
  }, [reservations, oneWeekAgoStr, currentWeekendEndStr]);

  const ratedReservationIds = useMemo(() => {
    return new Set(ratings.map(r => r.reservationId));
  }, [ratings]);

  const [pendingTab, setPendingTab] = useState<'ready' | 'upcoming'>('ready');

  // Pending Birthday loans that haven't been rated yet
  const { readyToRateReservations, upcomingReservations, pendingBirthdayReservations } = useMemo(() => {
    const unrated = birthdayReservations
      .filter(r => !ratedReservationIds.has(r.id))
      .sort((a, b) => b.fecha.localeCompare(a.fecha));

    return {
      pendingBirthdayReservations: unrated,
      readyToRateReservations: unrated.filter(r => r.fecha <= todayStr),
      upcomingReservations: unrated.filter(r => r.fecha > todayStr)
    };
  }, [birthdayReservations, ratedReservationIds, todayStr]);

  // Filtered ratings list (strictly Birthday loans ratings from 1 week ago onwards)
  const filteredRatings = useMemo(() => {
    const query = normalizeApplicantNameKey(deferredSearch);
    return ratings
      .filter(r => r.esCumpleanos !== false && r.fecha >= oneWeekAgoStr)
      .filter((r) => {
        const matchSearch = !query || [r.responsable, r.espacio, r.tipoActividad, r.auxiliarName]
          .some(text => normalizeApplicantNameKey(text).includes(query));

        if (!matchSearch) return false;

        if (filterMode === 'incidents') return r.huboDanos || r.dejoBasura || (typeof r.puntajeGeneral === 'number' && r.puntajeGeneral > 0 && r.puntajeGeneral <= 2);
        if (filterMode === 'positive') return (typeof r.puntajeGeneral === 'number' && r.puntajeGeneral >= 4 && !r.huboDanos);

        return true;
      });
  }, [ratings, deferredSearch, filterMode, oneWeekAgoStr]);

  // Overall statistics
  const stats = useMemo(() => {
    const bdayRatings = ratings.filter(r => r.esCumpleanos !== false && r.fecha >= oneWeekAgoStr);
    const total = bdayRatings.length;
    const incidents = bdayRatings.filter(r => r.huboDanos || r.dejoBasura || (typeof r.puntajeGeneral === 'number' && r.puntajeGeneral > 0 && r.puntajeGeneral <= 2)).length;
    const validRatings = bdayRatings.filter(r => typeof r.puntajeGeneral === 'number' && !isNaN(r.puntajeGeneral) && r.puntajeGeneral > 0);
    const avg = validRatings.length > 0
      ? validRatings.reduce((acc, r) => acc + r.puntajeGeneral, 0) / validRatings.length
      : null;
    return { total, incidents, avg, pending: pendingBirthdayReservations.length };
  }, [ratings, pendingBirthdayReservations, oneWeekAgoStr]);

  const handleCopyEmailText = () => {
    const report = mondayReport ?? generateMondayEmailReport(ratings, reservations);
    navigator.clipboard.writeText(report.body);
    setCopiedEmail(true);
    setTimeout(() => setCopiedEmail(false), 3000);
  };

  const handleTriggerAutoSend = () => {
    const report = mondayReport ?? generateMondayEmailReport(ratings, reservations);
    // Open mail client with pre-filled automated report
    window.location.href = report.mailtoUrl;
    setAutoSendSuccess(true);
    setTimeout(() => setAutoSendSuccess(false), 4000);
  };

  return (
    <div className="space-y-6 animate-in fade-in duration-150 motion-reduce:animate-none">
      <header className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div><h1 className="text-xl font-bold tracking-tight text-slate-900">Calificaciones</h1><p className="mt-1 text-sm text-slate-600">Revisa los préstamos de cumpleaños y registra su evaluación.</p><p className="mt-1 text-xs text-slate-600">Última semana y próximos cumpleaños</p></div>
          <details
            className="soft-card rounded-2xl border-slate-200 bg-white p-3 sm:max-w-sm"
            onToggle={(e) => setIsReportOpen(e.currentTarget.open)}
          >
            <summary className="min-h-11 flex items-center cursor-pointer text-sm font-semibold text-slate-800">Informe de cumpleaños</summary>
            <p className="mt-2 text-sm text-slate-600">Prepara el reporte semanal para revisarlo en tu aplicación de correo antes de enviarlo.</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" onClick={handleCopyEmailText} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--border-control)] bg-white px-3 text-sm font-medium text-slate-700 hover:bg-slate-50 transition motion-reduce:transition-none cursor-pointer"><Copy className="h-4 w-4" />{copiedEmail ? 'Texto copiado' : 'Copiar informe'}</button>
              <button type="button" onClick={handleTriggerAutoSend} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-blue-700 px-3 text-sm font-semibold text-white hover:bg-blue-800 transition motion-reduce:transition-none cursor-pointer"><Send className="h-4 w-4" />{autoSendSuccess ? 'Correo preparado' : 'Preparar correo'}</button>
            </div>
          </details>
        </div>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 border-y border-slate-200 py-4 sm:grid-cols-4">
          <div><dt className="text-sm text-slate-600">Listos para calificar</dt><dd className="text-2xl font-bold text-slate-900">{readyToRateReservations.length}</dd></div>
          <div><dt className="text-sm text-slate-600">Evaluados</dt><dd className="text-2xl font-bold text-slate-900">{stats.total}</dd></div>
          <div><dt className="text-sm text-slate-600">Con incidentes</dt><dd className="text-2xl font-bold text-slate-900">{stats.incidents}</dd></div>
          <div><dt className="text-sm text-slate-600">Evaluación promedio</dt><dd className="text-2xl font-bold text-slate-900">{stats.avg !== null ? `${stats.avg.toFixed(1)} / 5` : <span className="text-sm font-medium">Sin evaluaciones</span>}</dd></div>
        </dl>
      </header>

      {/* Main Grid: Pending Birthday Loans on Left, Completed Ratings on Right */}
      <div className="grid grid-cols-1 xl:grid-cols-[minmax(300px,0.9fr)_minmax(0,1.5fr)] gap-6">
        {/* Left Column: Préstamos de Cumpleaños Pendientes de Calificar */}
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-800 flex items-center space-x-2">
              <Cake className="w-4 h-4 text-amber-600" />
              <span>Cumpleaños por Calificar</span>
            </h3>
          </div>

          {/* Sub-tabs for Pending: Listas vs Por Realizar */}
          <div className="flex bg-slate-100 p-1 rounded-xl gap-1 text-xs font-bold">
            <button
              type="button"
              onClick={() => setPendingTab('ready')}
              className={`flex-1 min-h-11 py-1.5 px-2 rounded-lg transition motion-reduce:transition-none cursor-pointer flex items-center justify-center space-x-1.5 ${pendingTab === 'ready'
                ? 'bg-white text-slate-900 shadow-2xs'
                : 'text-slate-700 hover:text-slate-900'
                }`}
            >
              <span>Por calificar</span>
              <span className={`px-1.5 py-0.2 rounded-full text-xs ${pendingTab === 'ready' ? 'bg-amber-100 text-amber-800' : 'bg-slate-200 text-slate-700'
                }`}>
                {readyToRateReservations.length}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setPendingTab('upcoming')}
              className={`flex-1 min-h-11 py-1.5 px-2 rounded-lg transition motion-reduce:transition-none cursor-pointer flex items-center justify-center space-x-1.5 ${pendingTab === 'upcoming'
                ? 'bg-white text-slate-900 shadow-2xs'
                : 'text-slate-700 hover:text-slate-900'
                }`}
            >
              <span>Próximos</span>
              <span className={`px-1.5 py-0.2 rounded-full text-xs ${pendingTab === 'upcoming' ? 'bg-blue-100 text-blue-800' : 'bg-slate-200 text-slate-700'
                }`}>
                {upcomingReservations.length}
              </span>
            </button>
          </div>

          <div className="space-y-2.5 max-h-[70dvh] overflow-y-auto pr-1">
            {pendingTab === 'ready' ? (
              readyToRateReservations.length === 0 ? (
                <EmptyState
                  compact
                  variant="success"
                  role={'none' as 'status'}
                  icon={<CheckCircle2 className="w-5 h-5" />}
                  title="¡Al día con los Cumpleaños!"
                  description="No hay préstamos de cumpleaños pasados pendientes de calificación."
                />
              ) : (
                readyToRateReservations.map((res) => (
                  <div
                    key={res.id}
                    className="soft-card p-4 border-amber-200 rounded-2xl hover:shadow-md transition motion-reduce:transition-none space-y-2.5 dynamic-hover-card"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                          <span className="text-xs bg-amber-100 text-amber-900 font-bold px-2 py-0.5 rounded-md border border-amber-300 flex items-center space-x-1 shrink-0">
                            <Cake className="w-3 h-3 text-amber-700" />
                            <span>Cumpleaños</span>
                          </span>
                          <span className="text-xs font-bold text-slate-900 truncate block min-w-0">
                            {formatDisplayTitle(res.descripcion || res.tipoActividad)}
                          </span>
                        </div>
                        <span className="text-sm text-blue-700 font-semibold flex items-center space-x-1 min-w-0">
                          <Building2 className="w-3 h-3 shrink-0" />
                          <span className="truncate">{formatDisplayTitle(res.espacio)}</span>
                        </span>
                      </div>

                      <span className="text-xs font-mono font-bold bg-slate-100 text-slate-700 px-2 py-1 rounded-lg shrink-0">
                        {formatDateDDMMYYYY(res.fecha)}
                      </span>
                    </div>

                    <div className="text-sm text-slate-600 space-y-0.5 pt-1 border-t border-slate-100">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium text-slate-700">Solicitante: {formatDisplayTitle(res.responsable)}</span>
                        <span className="font-mono text-slate-600">{res.horaInicio} - {res.horaFin}</span>
                      </div>
                      {res.telefonoContacto && (() => {
                        const phoneAction = getPhoneContactActions(res.telefonoContacto);
                        if (!phoneAction) return <div className="text-xs text-slate-600 font-mono">📞 {res.telefonoContacto}</div>;
                        return (
                          <div className="flex items-center space-x-1.5 text-xs font-mono">
                            <a
                              href={phoneAction.telHref}
                              className="text-blue-700 hover:text-blue-800 hover:underline flex items-center space-x-1"
                              title="Llamar"
                            >
                              <span>📞</span>
                              <span>{res.telefonoContacto}</span>
                            </a>
                            <a
                              href={phoneAction.waHref}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="px-1 py-0.2 rounded text-[9px] font-bold bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-200"
                              title="WhatsApp"
                            >
                              WA
                            </a>
                          </div>
                        );
                      })()}
                    </div>

                    <button
                      type="button"
                      onClick={() => onOpenRatingModal(res)}
                      className="w-full min-h-11 py-2 bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-black rounded-xl shadow-xs transition motion-reduce:transition-none flex items-center justify-center space-x-1.5 cursor-pointer"
                    >
                      <Star className="w-3.5 h-3.5 fill-slate-950 text-slate-950" />
                      <span>Calificar Cumpleaños</span>
                    </button>
                  </div>
                ))
              )
            ) : (
              upcomingReservations.length === 0 ? (
                <EmptyState
                  compact
                  variant="neutral"
                  role={'none' as 'status'}
                  icon={<Clock className="w-5 h-5 text-blue-700" />}
                  title="Sin cumpleaños futuros"
                  description="No hay préstamos de cumpleaños programados para los próximos días del ciclo."
                />
              ) : (
                upcomingReservations.map((res) => (
                  <div
                    key={res.id}
                    className="soft-card p-4 border-blue-200 rounded-2xl space-y-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                          <span className="text-xs bg-blue-100 text-blue-900 font-bold px-2 py-0.5 rounded-md border border-blue-300 flex items-center space-x-1 shrink-0">
                            <Clock className="w-3 h-3 text-blue-700" />
                            <span>Por Realizar</span>
                          </span>
                          <span className="text-xs font-bold text-slate-900 truncate block min-w-0">
                            {formatDisplayTitle(res.descripcion || res.tipoActividad)}
                          </span>
                        </div>
                        <span className="text-sm text-blue-700 font-semibold flex items-center space-x-1">
                          <Building2 className="w-3 h-3 shrink-0" />
                          <span className="truncate">{formatDisplayTitle(res.espacio)}</span>
                        </span>
                      </div>

                      <span className="text-xs font-mono font-bold bg-blue-50 text-blue-800 border border-blue-200 px-2 py-1 rounded-lg shrink-0">
                        {formatDateDDMMYYYY(res.fecha)}
                      </span>
                    </div>

                    <div className="text-sm text-slate-600 space-y-0.5 pt-1 border-t border-slate-100">
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-slate-700">Solicitante: {formatDisplayTitle(res.responsable)}</span>
                        <span className="font-mono text-slate-600">{res.horaInicio} - {res.horaFin}</span>
                      </div>
                    </div>

                    <div className="p-2 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600 text-center font-medium">
                      🔒 La calificación se habilitará cuando concluya el evento
                    </div>
                  </div>
                ))
              )
            )}
          </div>
        </div>

        {/* Right Column (2 cols wide): Historial de Calificaciones de Cumpleaños */}
        <div className="min-w-0 space-y-4">
          {/* Filters & Search Header */}
          <div className="soft-card flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white p-4 rounded-2xl border-slate-200">
            <div className="relative flex-1">
              <Search aria-hidden="true" className="w-4 h-4 text-slate-600 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                aria-label="Buscar evaluaciones por solicitante, espacio o evaluador"
                placeholder="Buscar evaluaciones"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="min-h-11 w-full pl-9 pr-3 py-2 bg-slate-50 border border-[var(--border-control)] rounded-xl text-base text-slate-800 placeholder-slate-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div role="group" aria-label="Filtrar evaluaciones" className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                aria-pressed={filterMode === 'all'}
                onClick={() => setFilterMode('all')}
                className={`min-h-11 px-3 py-1.5 rounded-xl text-xs font-bold transition motion-reduce:transition-none cursor-pointer ${filterMode === 'all'
                  ? 'bg-amber-500 text-slate-950 shadow-xs'
                  : 'bg-slate-100 border border-slate-200 text-slate-700 hover:bg-slate-200'
                  }`}
              >
                Todos ({stats.total})
              </button>
              <button
                type="button"
                aria-pressed={filterMode === 'positive'}
                onClick={() => setFilterMode('positive')}
                className={`min-h-11 px-3 py-1.5 rounded-xl text-xs font-bold transition motion-reduce:transition-none cursor-pointer ${filterMode === 'positive'
                  ? 'bg-emerald-700 text-white shadow-xs'
                  : 'bg-emerald-50 border border-emerald-200 text-emerald-900 hover:bg-emerald-100'
                  }`}
              >
                ⭐ Excelentes (4.0+)
              </button>
              <button
                type="button"
                aria-pressed={filterMode === 'incidents'}
                onClick={() => setFilterMode('incidents')}
                className={`min-h-11 px-3 py-1.5 rounded-xl text-xs font-bold transition motion-reduce:transition-none cursor-pointer ${filterMode === 'incidents'
                  ? 'bg-rose-700 text-white shadow-xs'
                  : 'bg-rose-50 border border-rose-200 text-rose-900 hover:bg-rose-100'
                  }`}
              >
                ⚠️ Incidentes / Daños
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-x-3 text-sm text-slate-700">
            <p role="status">{filteredRatings.length} de {stats.total} evaluaciones</p>
            {filteredRatings.length > 0 && (searchTerm.trim() || filterMode !== 'all') && (
              <button type="button" onClick={() => { setSearchTerm(''); setFilterMode('all'); }}
                className="min-h-11 text-sm font-semibold text-blue-700 underline cursor-pointer">
                Limpiar filtros
              </button>
            )}
          </div>

          {/* Ratings Cards List */}
          <div className="space-y-3 max-h-[70dvh] overflow-y-auto pr-1">
            {filteredRatings.length === 0 ? (
              <EmptyState
                variant={stats.total ? 'filtered' : 'neutral'}
                role={'none' as 'status'}
                icon={<Cake className="w-6 h-6" />}
                title={stats.total ? 'Ninguna evaluación coincide con los filtros.' : 'No hay evaluaciones de cumpleaños en la última semana.'}
                description={stats.total ? 'Cambia la búsqueda o limpia los filtros.' : 'Selecciona un préstamo de cumpleaños pendiente para evaluarlo.'}
                action={
                  stats.total && (searchTerm.trim() || filterMode !== 'all')
                    ? {
                        label: 'Limpiar filtros',
                        onClick: () => {
                          setSearchTerm('');
                          setFilterMode('all');
                        },
                      }
                    : undefined
                }
              />
            ) : (
              filteredRatings.map((rating) => {
                const res = reservationById.get(rating.reservationId);

                return (
                  <div
                    key={rating.id}
                    className={`soft-card p-4 bg-white rounded-2xl border transition motion-reduce:transition-none dynamic-hover-card space-y-3 ${rating.huboDanos || rating.puntajeGeneral <= 2
                      ? 'border-rose-300 ring-1 ring-rose-200'
                      : 'border-amber-200'
                      }`}
                  >
                    {/* Card Header */}
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="space-y-1">
                        <div className="flex items-center space-x-2">
                          <span className="font-bold text-slate-900 text-sm">{formatDisplayTitle(rating.responsable)}</span>
                          {rating.telefonoContacto && (() => {
                            const phoneAction = getPhoneContactActions(rating.telefonoContacto);
                            if (!phoneAction) return <span className="text-sm font-mono text-slate-600">📞 {rating.telefonoContacto}</span>;
                            return (
                              <div className="flex items-center space-x-1.5">
                                <a
                                  href={phoneAction.telHref}
                                  className="text-sm font-mono text-blue-700 hover:text-blue-800 hover:underline flex items-center space-x-1"
                                  title="Llamar"
                                >
                                  <span>📞</span>
                                  <span>{rating.telefonoContacto}</span>
                                </a>
                                <a
                                  href={phoneAction.waHref}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="px-1 py-0.2 rounded text-[9px] font-bold bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-200"
                                  title="WhatsApp"
                                >
                                  WA
                                </a>
                              </div>
                            );
                          })()}
                          <span className="text-xs bg-amber-100 text-amber-800 font-bold px-2 py-0.5 rounded-full border border-amber-300 flex items-center space-x-1">
                            <Cake className="w-3 h-3 text-amber-700" />
                            <span>Cumpleaños</span>
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                          <span className="font-semibold text-blue-700">{formatDisplayTitle(rating.espacio)}</span>
                          <span>•</span>
                          <span className="font-mono">{formatDateDDMMYYYY(rating.fecha)}</span>
                          <span>•</span>
                          <span>Actividad: {formatDisplayTitle(rating.tipoActividad)}</span>
                        </div>
                      </div>

                      {/* Overall Star Badge */}
                      <div className="flex items-center space-x-2">
                        <div className={`px-3 py-1.5 rounded-xl font-bold text-xs flex items-center space-x-1.5 shadow-2xs ${rating.puntajeGeneral >= 4
                          ? 'bg-emerald-50 text-emerald-800 border border-emerald-300'
                          : rating.puntajeGeneral === 3
                            ? 'bg-amber-50 text-amber-800 border border-amber-300'
                            : 'bg-rose-50 text-rose-800 border border-rose-300'
                          }`}>
                          <Star className="w-4 h-4 fill-current" />
                          <span className="text-sm font-black">{rating.puntajeGeneral}.0</span>
                        </div>

                        {res && (
                          <button
                            type="button"
                            onClick={() => onOpenRatingModal(res, rating)}
                            className="min-h-11 px-3 py-1.5 bg-white hover:bg-slate-50 border border-[var(--border-control)] text-slate-700 text-xs font-semibold rounded-xl transition motion-reduce:transition-none cursor-pointer"
                            title="Editar calificación"
                          >
                            Editar
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => setRatingToDelete(rating.id)}
                          aria-label="Eliminar calificación"
                          className="min-h-11 min-w-11 p-2 text-slate-600 hover:text-rose-700 hover:bg-rose-50 border border-slate-200 hover:border-rose-200 rounded-xl transition motion-reduce:transition-none cursor-pointer flex items-center justify-center"
                          title="Eliminar calificación"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    {/* Breakdown Scores Grid */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-slate-100 text-sm">
                      <div className="p-2 bg-slate-50 rounded-xl">
                        <span className="text-slate-600 block">Limpieza y Orden</span>
                        <span className="font-bold text-slate-800">{rating.limpieza} / 5 ⭐</span>
                      </div>
                      <div className="p-2 bg-slate-50 rounded-xl">
                        <span className="text-slate-600 block">Puntualidad</span>
                        <span className="font-bold text-slate-800">{rating.puntualidad} / 5 ⭐</span>
                      </div>
                      <div className="p-2 bg-slate-50 rounded-xl">
                        <span className="text-slate-600 block">Cuidado Mobiliario</span>
                        <span className="font-bold text-slate-800">{rating.cuidadoInstalaciones} / 5 ⭐</span>
                      </div>
                      <div className="p-2 bg-slate-50 rounded-xl">
                        <span className="text-slate-600 block">Normas / Convivencia</span>
                        <span className="font-bold text-slate-800">{rating.comportamiento} / 5 ⭐</span>
                      </div>
                    </div>

                    {/* Critical Flags / Incident Alerts */}
                    {(rating.huboDanos || rating.dejoBasura || rating.excedioHorario) && (
                      <div className="p-2.5 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-900 space-y-1">
                        <span className="font-bold flex items-center space-x-1 text-rose-700">
                          <AlertTriangle className="w-3.5 h-3.5" />
                          <span>Incidentes Reportados en Cumpleaños:</span>
                        </span>
                        <ul className="list-disc list-inside text-sm space-y-0.5 pl-1">
                          {rating.huboDanos && (
                            <li><strong>Daños / Roturas:</strong> {rating.detalleDanos || 'Daños en el mobiliario o espacio.'}</li>
                          )}
                          {rating.dejoBasura && <li><strong>Limpieza:</strong> Dejó residuos, restos de comida o basura acumulada.</li>}
                          {rating.excedioHorario && (
                            <li><strong>Horario:</strong> Excedió la hora de salida en {rating.minutosExceso || 15} minutos.</li>
                          )}
                        </ul>
                      </div>
                    )}

                    {/* Observaciones & Evaluator Signature */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-sm text-slate-600">
                      {rating.observaciones ? (
                        <p className="italic text-slate-700 max-w-lg">
                          "{rating.observaciones}"
                        </p>
                      ) : (
                        <span>Sin observaciones adicionales.</span>
                      )}

                      <span className="font-medium text-slate-700 bg-slate-100 px-2 py-0.5 rounded-md">
                        Evaluado por: <strong>{rating.auxiliarName}</strong>
                      </span>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>

      {ratingToDelete && (() => {
        const targetRating = ratings.find((r) => r.id === ratingToDelete);
        const ratingSummary = targetRating
          ? `"${targetRating.tipoActividad || targetRating.espacio}" (${targetRating.responsable})`
          : `registro ${ratingToDelete}`;
        return (
          <ConfirmationModal
            isOpen={Boolean(ratingToDelete)}
            title="¿Eliminar Calificación?"
            message={`Vas a eliminar permanentemente la calificación de ${ratingSummary}. Los indicadores y promedios del solicitante se recalcularán de inmediato y esta eliminación no se puede deshacer.`}
            variant="danger"
            confirmLabel="Eliminar Calificación"
            onConfirm={() => {
              onDeleteRating(ratingToDelete);
              setRatingToDelete(null);
            }}
            onCancel={() => setRatingToDelete(null)}
          />
        );
      })()}
    </div>
  );
};
