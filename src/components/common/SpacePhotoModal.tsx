import React, { useRef, useState } from 'react';
import { Camera, RotateCcw, Upload, X, AlertCircle, Check } from 'lucide-react';
import type { SpaceInfo } from '../../types';
import { InteractiveSpaceImage } from './InteractiveSpaceImage';
import { ModalOverlay } from './ModalOverlay';
import { processSpacePhotoFile, SPACE_PHOTO_POSITIONS } from '../../utils/spacePhotoProcessor';

interface SpacePhotoFieldProps {
  spaceName: string;
  category?: string;
  color?: string;
  imageUrl?: string;
  imagePosition?: string;
  disabled?: boolean;
  onChange: (next: { imageUrl?: string; imagePosition?: string }) => void;
}

export const SpacePhotoField: React.FC<SpacePhotoFieldProps> = ({
  spaceName,
  category,
  color,
  imageUrl,
  imagePosition,
  disabled = false,
  onChange,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const [processing, setProcessing] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [error, setError] = useState('');

  const handleFile = async (file?: File | null) => {
    if (!file || disabled) return;
    setError('');
    setProcessing(true);
    try {
      const processedUrl = await processSpacePhotoFile(file);
      onChange({
        imageUrl: processedUrl,
        imagePosition: imagePosition || '50% 50%',
      });
    } catch (err: any) {
      setError(err?.message || 'No se pudo procesar la fotografía.');
    } finally {
      setProcessing(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  const activePosition = imagePosition || '50% 50%';
  const hasCustomImage = Boolean(imageUrl);

  return (
    <div className="space-y-3">
      {/* Live preview with the exact card aspect & interactive hover sheen */}
      <div
        onDragOver={(e) => {
          if (disabled) return;
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          if (disabled) return;
          const file = e.dataTransfer.files?.[0];
          void handleFile(file);
        }}
        className={`rounded-2xl overflow-hidden border transition-colors ${
          isDragging ? 'border-blue-500 ring-2 ring-blue-500/30' : 'border-slate-200'
        }`}
      >
        <InteractiveSpaceImage
          spaceName={spaceName || 'ESPACIO'}
          category={category}
          color={color}
          customPhotoOverride={
            hasCustomImage
              ? { imageUrl, imagePosition: activePosition }
              : { imagePosition }
          }
          eager
          sheen
          scrim="bottom"
          className="h-36 sm:h-40 w-full"
        >
          <div className="absolute top-2.5 left-2.5 z-10 inline-flex items-center gap-1.5 rounded-lg bg-slate-950/65 backdrop-blur-xs px-2.5 py-1 text-xs font-semibold text-white">
            <Camera className="w-3.5 h-3.5 text-slate-200" aria-hidden="true" />
            <span>{hasCustomImage ? 'Foto personalizada' : 'Foto predeterminada'}</span>
          </div>
          <div className="absolute inset-x-0 bottom-0 z-10 px-3.5 pb-2.5 pt-6">
            <p className="text-sm font-bold text-white truncate drop-shadow-xs">
              {spaceName || 'Vista previa del espacio'}
            </p>
            <p className="text-xs text-slate-200 truncate">
              Arrastra una imagen aquí o usa el botón para reemplazarla
            </p>
          </div>
        </InteractiveSpaceImage>
      </div>

      {error && (
        <div
          role="alert"
          className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-medium flex items-center gap-2"
        >
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {/* Upload & reset actions */}
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={inputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="hidden"
          disabled={disabled || processing}
          onChange={(e) => {
            void handleFile(e.target.files?.[0]);
          }}
        />
        <button
          type="button"
          disabled={disabled || processing}
          onClick={() => inputRef.current?.click()}
          className="min-h-11 inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold shadow-xs transition motion-reduce:transition-none cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <Upload className="w-3.5 h-3.5" aria-hidden="true" />
          <span>{processing ? 'Optimizando imagen…' : hasCustomImage ? 'Cambiar fotografía' : 'Subir fotografía'}</span>
        </button>

        {hasCustomImage && (
          <button
            type="button"
            disabled={disabled || processing}
            onClick={() => {
              setError('');
              onChange({ imageUrl: undefined, imagePosition: undefined });
            }}
            className="min-h-11 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white hover:bg-slate-50 border border-[var(--border-control)] text-slate-700 text-xs font-semibold transition motion-reduce:transition-none cursor-pointer disabled:opacity-50"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Restaurar predeterminada</span>
          </button>
        )}
      </div>

      {/* Vertical framing selector */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <span className="text-xs font-semibold text-slate-600">Encuadre vertical:</span>
        <div role="group" aria-label="Encuadre vertical de la fotografía" className="inline-flex rounded-xl border border-[var(--border-control)] bg-slate-50 p-0.5">
          {SPACE_PHOTO_POSITIONS.map((opt) => {
            const selected = activePosition === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                disabled={disabled || processing}
                aria-pressed={selected}
                onClick={() => onChange({ imageUrl, imagePosition: opt.value })}
                className={`min-h-9 px-3 rounded-lg text-xs font-semibold transition motion-reduce:transition-none cursor-pointer ${
                  selected
                    ? 'bg-white text-blue-700 shadow-2xs ring-1 ring-slate-200/80'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      <p className="text-xs text-slate-500">
        Formatos JPG, PNG o WebP (máx. 10 MB). La imagen se recorta a 16:9 y se optimiza automáticamente para sincronizarse en todos los dispositivos.
      </p>
    </div>
  );
};

interface SpacePhotoModalProps {
  space: SpaceInfo;
  onClose: () => void;
  onSave: (updatedSpace: SpaceInfo) => Promise<void>;
}

export const SpacePhotoModal: React.FC<SpacePhotoModalProps> = ({ space, onClose, onSave }) => {
  const [imageUrl, setImageUrl] = useState<string | undefined>(space.imageUrl);
  const [imagePosition, setImagePosition] = useState<string | undefined>(space.imagePosition);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');

  const hasChanges =
    (imageUrl || '') !== (space.imageUrl || '') ||
    (imagePosition || '') !== (space.imagePosition || '');

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    if (!hasChanges) {
      onClose();
      return;
    }
    setSaving(true);
    setSaveError('');
    try {
      const updatedSpace: SpaceInfo = {
        ...space,
        imageUrl,
        imagePosition,
      };
      await onSave(updatedSpace);
      onClose();
    } catch (err: any) {
      setSaveError(err?.message || 'No se pudo guardar la fotografía del espacio.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalOverlay onClose={() => { if (!saving) onClose(); }} closeOnBackdrop={!saving}>
      <div className="bg-white border border-slate-200 rounded-3xl max-w-lg w-full p-5 sm:p-6 shadow-2xl space-y-5 max-h-[90vh] overflow-y-auto my-6">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className="w-9 h-9 rounded-xl flex items-center justify-center text-white shadow-xs shrink-0"
              style={{ backgroundColor: space.color || '#1d4ed8' }}
            >
              <Camera className="w-4 h-4" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-bold text-slate-900 truncate">
                Fotografía de {space.name}
              </h3>
              <p className="text-xs text-slate-600">
                Se mostrará en Espacios, vista previa del horario y detalle de reserva
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={saving}
            aria-label="Cerrar editor de fotografía"
            onClick={() => { if (!saving) onClose(); }}
            className="min-h-11 min-w-11 flex items-center justify-center rounded-xl text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition motion-reduce:transition-none cursor-pointer disabled:opacity-50"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleConfirm} className="space-y-4">
          {saveError && (
            <div
              role="alert"
              className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-medium flex items-center gap-2"
            >
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" aria-hidden="true" />
              <span>{saveError}</span>
            </div>
          )}

          <SpacePhotoField
            spaceName={space.name}
            category={space.category}
            color={space.color}
            imageUrl={imageUrl}
            imagePosition={imagePosition}
            disabled={saving}
            onChange={(next) => {
              setImageUrl(next.imageUrl);
              setImagePosition(next.imagePosition);
            }}
          />

          <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-100">
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="min-h-11 px-4 py-2 rounded-xl bg-white hover:bg-slate-50 border border-[var(--border-control)] text-slate-700 text-xs font-semibold transition motion-reduce:transition-none cursor-pointer disabled:opacity-50"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving || !hasChanges}
              className="min-h-11 inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-xs font-bold shadow-xs transition motion-reduce:transition-none cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Check className="w-4 h-4" aria-hidden="true" />
              <span>{saving ? 'Guardando…' : 'Guardar foto'}</span>
            </button>
          </div>
        </form>
      </div>
    </ModalOverlay>
  );
};
