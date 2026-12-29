import { ModalOverlay } from './common/ModalOverlay';
import React, { useState, useMemo } from 'react';
import { SpaceBlock, SpaceInfo, Reservation } from '../types';
import { SPACES_LIST } from '../data/spacesData';
import { formatDateDDMMYYYY } from '../utils/dateUtils';
import {
  Hammer,
  Plus,
  Trash2,
  Edit2,
  Calendar,
  Clock,
  AlertTriangle,
  Search,
  Wrench,
  Repeat
} from 'lucide-react';
import { SpaceBlockModal } from './SpaceBlockModal';
import { EmptyState } from './common/EmptyState';

interface MaintenanceDashboardViewProps {
  blocks: SpaceBlock[];
  reservations?: Reservation[];
  onSaveBlock: (block: SpaceBlock) => Promise<void>;
  onSaveBlocksBatch?: (blocks: SpaceBlock[]) => Promise<SpaceBlock[] | void>;
  onDeleteBlock: (id: string) => Promise<void>;
  availableSpaces?: SpaceInfo[];
}

export const MaintenanceDashboardView: React.FC<MaintenanceDashboardViewProps> = ({
  blocks,
  reservations = [],
  onSaveBlock,
  onSaveBlocksBatch,
  onDeleteBlock,
  availableSpaces
}) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [filterMotivo, setFilterMotivo] = useState('all');
  const [filterSpace, setFilterSpace] = useState('all');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingBlock, setEditingBlock] = useState<SpaceBlock | null>(null);
  const [blockToDelete, setBlockToDelete] = useState<SpaceBlock | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [showHistory, setShowHistory] = useState(false);

  const todayStr = new Intl.DateTimeFormat('en-CA', {timeZone:'America/Santiago', year:'numeric', month:'2-digit', day:'2-digit'}).format(new Date());

  const spacesList = useMemo(() => {
    return availableSpaces && availableSpaces.length > 0 ? availableSpaces : SPACES_LIST;
  }, [availableSpaces]);

  // Filter and sort blocks
  const filteredBlocks = blocks.filter((b) => {
    if (!showHistory && b.fechaFin < todayStr) return false;
    if (filterMotivo !== 'all' && b.motivo !== filterMotivo) return false;
    if (filterSpace !== 'all' && b.espacio !== filterSpace) return false;
    if (searchTerm) {
      const q = searchTerm.toLowerCase();
      const matchSpace = b.espacio.toLowerCase().includes(q);
      const matchDesc = b.descripcion.toLowerCase().includes(q);
      const matchResp = (b.responsableMantenimiento || '').toLowerCase().includes(q);
      if (!matchSpace && !matchDesc && !matchResp) return false;
    }
    return true;
  }).sort((a, b) => {
    // Active / ongoing first, then by fechaInicio descending
    const aOngoing = todayStr >= a.fechaInicio && todayStr <= a.fechaFin;
    const bOngoing = todayStr >= b.fechaInicio && todayStr <= b.fechaFin;
    if (aOngoing && !bOngoing) return -1;
    if (!aOngoing && bOngoing) return 1;
    return b.fechaInicio.localeCompare(a.fechaInicio);
  });

  const activeCount = blocks.filter((b) => b.activo && todayStr >= b.fechaInicio && todayStr <= b.fechaFin).length;
  const scheduledCount = blocks.filter((b) => b.activo && b.fechaInicio > todayStr).length;
  const pastBlocks = useMemo(() => blocks.filter((b) => b.fechaFin < todayStr), [blocks, todayStr]);

  const handleOpenNew = () => {
    setEditingBlock(null);
    setIsModalOpen(true);
  };

  const handleEdit = (b: SpaceBlock) => {
    setEditingBlock(b);
    setIsModalOpen(true);
  };

  const handleConfirmDelete = async () => {
    if (!blockToDelete) return;
    setIsDeleting(true);
    try {
      await onDeleteBlock(blockToDelete.id);
      setBlockToDelete(null);
    } catch (err) {
      console.error(err);
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div className="w-full max-w-[1680px] mx-auto px-3 sm:px-4 lg:px-6 py-6 space-y-6">
      {/* Top Banner / Actions */}
      <div className="soft-card rounded-2xl p-5 flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <div className="flex items-center space-x-3.5">
          <div className="w-12 h-12 rounded-xl bg-amber-600 flex items-center justify-center text-white shadow-md shadow-amber-600/20 shrink-0">
            <Hammer className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-900 tracking-tight flex flex-wrap items-center gap-2">
              <span>Mantención y Bloqueos de Espacios</span>
              <span className="text-xs px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300 font-bold">
                {blocks.length} registrados
              </span>
            </h1>
            <p className="text-xs text-slate-600 mt-0.5">
              Administra inhabilitaciones de canchas, salas y recintos por obras, pintura o mantención preventiva
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={handleOpenNew}
          className="min-h-11 px-4 py-2.5 rounded-xl bg-amber-700 hover:bg-amber-800 text-white font-bold text-xs sm:text-sm shadow-md shadow-amber-700/20 transition motion-reduce:transition-none cursor-pointer flex items-center space-x-2 shrink-0 active:scale-95 motion-reduce:active:scale-100"
        >
          <Plus className="w-4 h-4 stroke-[2.5]" />
          <span>Nuevo Bloqueo</span>
        </button>
      </div>

      {/* KPI Stats Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="soft-card rounded-2xl p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-600">En Curso Hoy</span>
            <span className="w-2.5 h-2.5 rounded-full bg-amber-500 animate-ping motion-reduce:animate-none" />
          </div>
          <p className="text-2xl font-black text-amber-700 mt-2">{activeCount}</p>
          <span className="text-[11px] text-slate-600">Espacios con obras activas hoy</span>
        </div>

        <div className="soft-card rounded-2xl p-4">
          <span className="text-xs font-semibold text-slate-600">Programados a Futuro</span>
          <p className="text-2xl font-black text-blue-700 mt-2">{scheduledCount}</p>
          <span className="text-[11px] text-slate-600">Bloqueos futuros calendarizados</span>
        </div>

        <div className="soft-card rounded-2xl p-4">
          <span className="text-xs font-semibold text-slate-600">Total Histórico</span>
          <p className="text-2xl font-black text-slate-800 mt-2">{blocks.length}</p>
          <span className="text-[11px] text-slate-600">Total de mantenciones en base de datos</span>
        </div>
      </div>

      {/* Filter and Search Bar */}
      <div className="soft-card rounded-2xl p-3 flex flex-col sm:flex-row items-center justify-between gap-3">
        <div className="relative w-full sm:w-80">
          <Search aria-hidden="true" className="w-4 h-4 absolute left-3 top-3.5 text-slate-600" />
          <input
            type="text"
            aria-label="Buscar mantenciones por espacio, motivo, obra o encargado"
            placeholder="Buscar por espacio, motivo, obra o encargado..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full min-h-11 pl-9 pr-3 py-1.5 bg-slate-50 border border-[var(--border-control)] rounded-lg text-sm text-slate-800 placeholder-slate-500 focus:bg-white focus:ring-2 focus:ring-blue-600 focus:outline-hidden"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          <div className="flex items-center space-x-1.5">
            <span className="text-xs font-semibold text-slate-600 shrink-0">Espacio:</span>
            <select
              aria-label="Filtrar mantenciones por espacio"
              value={filterSpace}
              onChange={(e) => setFilterSpace(e.target.value)}
              className="min-h-11 px-2.5 py-1.5 bg-white border border-[var(--border-control)] rounded-lg text-sm font-semibold text-slate-700 focus:ring-2 focus:ring-blue-600 focus:outline-hidden"
            >
              <option value="all">Todos los espacios</option>
              {spacesList.map((sp) => (
                <option key={sp.id} value={sp.name}>
                  {sp.name}{sp.activo === false ? ' (Inactivo)' : ''}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center space-x-1.5">
            <span className="text-xs font-semibold text-slate-600 shrink-0">Motivo:</span>
            <select
              aria-label="Filtrar mantenciones por motivo"
              value={filterMotivo}
              onChange={(e) => setFilterMotivo(e.target.value)}
              className="min-h-11 px-2.5 py-1.5 bg-white border border-[var(--border-control)] rounded-lg text-sm font-semibold text-slate-700 focus:ring-2 focus:ring-blue-600 focus:outline-hidden"
            >
              <option value="all">Todos los motivos</option>
              <option value="Mantención">Mantención General</option>
              <option value="Pintura">Pintura</option>
              <option value="Reparaciones">Reparaciones</option>
              <option value="Aseo Profundo">Aseo Profundo</option>
              <option value="Obras">Obras Mayores</option>
              <option value="Evento Institucional">Evento Institucional</option>
              <option value="Otro">Otro</option>
            </select>
          </div>
        </div>
      </div>

      {/* Blocks Grid / Table */}
      {filteredBlocks.length === 0 ? (
        <EmptyState
          variant={searchTerm || filterMotivo !== 'all' || filterSpace !== 'all' ? 'filtered' : 'neutral'}
          icon={<Wrench className="w-6 h-6" />}
          title="No hay mantenciones que coincidan con esta vista"
          description="Ajusta los filtros o activa el historial para consultar mantenciones concluidas."
          action={{
            label: '+ Registrar primer bloqueo',
            onClick: handleOpenNew,
          }}
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredBlocks.map((block) => {
            const isOngoing = todayStr >= block.fechaInicio && todayStr <= block.fechaFin;
            const isFuture = block.fechaInicio > todayStr;

            return (
              <div
                key={block.id}
                className={`soft-card rounded-2xl p-4.5 transition motion-reduce:transition-none hover:shadow-md flex flex-col justify-between ${
                  isOngoing
                    ? 'border-amber-400 ring-2 ring-amber-400/20'
                    : isFuture
                    ? 'border-blue-200'
                    : 'border-slate-200 opacity-85'
                }`}
              >
                <div>
                  {/* Card Header */}
                  <div className="flex items-start justify-between gap-2 mb-2.5">
                    <div>
                      <span className="text-[11px] font-mono font-bold px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 border border-slate-200">
                        {block.motivo}
                      </span>
                      <h2 className="font-extrabold text-base text-slate-900 mt-1">
                        {block.espacio}
                      </h2>
                    </div>

                    {isOngoing ? (
                      <span className="px-2 py-0.5 rounded-full text-[10.5px] font-bold bg-amber-100 text-amber-900 border border-amber-300 shrink-0">
                        🚧 En Curso
                      </span>
                    ) : isFuture ? (
                      <span className="px-2 py-0.5 rounded-full text-[10.5px] font-bold bg-blue-100 text-blue-800 border border-blue-300 shrink-0">
                        📅 Programado
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 rounded-full text-[10.5px] font-bold bg-slate-100 text-slate-700 border border-slate-200 shrink-0">
                        Concluido
                      </span>
                    )}
                  </div>

                  {/* Description */}
                  <p className="text-xs text-slate-700 font-medium bg-amber-50/50 p-2.5 rounded-xl border border-amber-100 mb-3">
                    {block.descripcion}
                  </p>

                  {/* Details metadata */}
                  <div className="space-y-1.5 text-xs text-slate-600">
                    <div className="flex items-center space-x-2">
                      <Calendar className="w-3.5 h-3.5 text-slate-600 shrink-0" aria-hidden="true" />
                      <span>
                        {formatDateDDMMYYYY(block.fechaInicio)}
                        {block.fechaInicio !== block.fechaFin && ` hasta ${formatDateDDMMYYYY(block.fechaFin)}`}
                      </span>
                    </div>

                    {block.fechaFinRecurrencia && (
                      <div className="flex items-center space-x-1.5 text-amber-900 font-bold bg-amber-50 px-2 py-1 rounded-md border border-amber-200 text-[11px]">
                        <Repeat className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                        <span>Se repite hasta: {formatDateDDMMYYYY(block.fechaFinRecurrencia)}</span>
                      </div>
                    )}

                    <div className="flex items-center space-x-2">
                      <Clock className="w-3.5 h-3.5 text-slate-600 shrink-0" aria-hidden="true" />
                      <span>
                        {block.todoElDia ? 'Jornada completa (Todo el día)' : `${block.horaInicio || '08:00'} a ${block.horaFin || '22:30'}`}
                      </span>
                    </div>

                    {block.responsableMantenimiento && (
                      <div className="text-[11px] text-slate-600 pt-1 border-t border-slate-100">
                        Encargado: <strong className="text-slate-800">{block.responsableMantenimiento}</strong>
                        {block.contactoEmpresa && ` (${block.contactoEmpresa})`}
                      </div>
                    )}
                  </div>
                </div>

                {/* Card Actions */}
                <div className="pt-3 mt-3 border-t border-slate-100 flex items-center justify-end space-x-2">
                  <button
                    type="button"
                    onClick={() => handleEdit(block)}
                    className="min-h-11 min-w-11 inline-flex items-center justify-center p-2 rounded-lg text-slate-700 hover:text-blue-700 hover:bg-blue-50 border border-[var(--border-control)] hover:border-blue-300 transition motion-reduce:transition-none cursor-pointer"
                    title="Editar bloqueo"
                    aria-label="Editar bloqueo"
                  >
                    <Edit2 className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setBlockToDelete(block)}
                    className="min-h-11 min-w-11 inline-flex items-center justify-center p-2 rounded-lg text-slate-600 hover:text-rose-700 hover:bg-rose-50 border border-[var(--border-control)] hover:border-rose-300 transition motion-reduce:transition-none cursor-pointer"
                    title="Eliminar bloqueo"
                    aria-label="Eliminar bloqueo"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <label className="flex min-h-11 items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-700">
        <input type="checkbox" checked={showHistory} onChange={event => setShowHistory(event.target.checked)} />
        Mostrar historial de mantenciones concluidas ({pastBlocks.length})
      </label>

      {isModalOpen && (
        <SpaceBlockModal
          isOpen={isModalOpen}
          onClose={() => { setIsModalOpen(false); setEditingBlock(null); }}
          onSave={onSaveBlock}
          onSaveBatch={onSaveBlocksBatch}
          editingBlock={editingBlock}
          availableSpaces={spacesList}
          reservations={reservations}
        />
      )}

      {blockToDelete && (
        <ModalOverlay onClose={() => { if (!isDeleting) setBlockToDelete(null); }} className="fixed inset-0 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl p-5 max-w-sm w-full border border-slate-200 shadow-2xl space-y-4">
            <div className="flex items-center space-x-3 text-rose-700">
              <AlertTriangle className="w-6 h-6" />
              <h3 className="font-bold text-base text-slate-900">¿Eliminar bloqueo de mantención?</h3>
            </div>
            <p className="text-xs text-slate-600">
              Se rehabilitará de inmediato el espacio <strong>{blockToDelete.espacio}</strong> para permitir nuevas reservas durante este horario.
            </p>
            <div className="flex items-center justify-end space-x-2 pt-2">
              <button
                type="button"
                onClick={() => setBlockToDelete(null)}
                className="min-h-11 px-3 py-1.5 rounded-xl border border-[var(--border-control)] bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer transition motion-reduce:transition-none"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={isDeleting}
                onClick={handleConfirmDelete}
                className="min-h-11 px-4 py-1.5 rounded-xl bg-rose-700 hover:bg-rose-800 text-white text-xs font-bold transition motion-reduce:transition-none cursor-pointer"
              >
                {isDeleting ? 'Eliminando...' : 'Sí, Eliminar'}
              </button>
            </div>
          </div>
        </ModalOverlay>
      )}


    </div>
  );
};
