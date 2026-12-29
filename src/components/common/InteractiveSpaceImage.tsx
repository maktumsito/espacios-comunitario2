import React, { useState } from 'react';
import { Building2 } from 'lucide-react';
import { getSpaceVisualAsset, type CustomSpacePhotoOverride } from '../../data/spaceVisuals';
import { useReservationVisuals } from '../../contexts/ReservationVisualsContext';

interface InteractiveSpaceImageProps {
  spaceName: string;
  category?: string;
  color?: string;
  /** Optional explicit override for live previews before saving (null previews default image). */
  customPhotoOverride?: CustomSpacePhotoOverride | null;
  className?: string;
  imgClassName?: string;
  eager?: boolean;
  /** Enables diagonal hover sheen sweep (triggered by parent .fx-depth-card or self .fx-image-surface). */
  sheen?: boolean;
  /** Renders a measured bottom gradient scrim for readable overlaid text. */
  scrim?: 'none' | 'subtle' | 'bottom';
  children?: React.ReactNode;
}

export const InteractiveSpaceImage: React.FC<InteractiveSpaceImageProps> = ({
  spaceName,
  category,
  color,
  customPhotoOverride,
  className = '',
  imgClassName = '',
  eager = false,
  sheen = true,
  scrim = 'bottom',
  children,
}) => {
  const { getSpaceCustomPhoto } = useReservationVisuals();
  const effectiveOverride = customPhotoOverride !== undefined ? customPhotoOverride : getSpaceCustomPhoto(spaceName);
  const asset = getSpaceVisualAsset(spaceName, category, color, effectiveOverride);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);

  const hasError = failedSrc === asset.src;
  const isLoaded = loadedSrc === asset.src;

  return (
    <div
      className={`fx-image-surface relative overflow-hidden bg-slate-900 select-none ${sheen ? 'fx-sheen' : ''} ${className}`}
    >
      {!hasError ? (
        <img
          src={asset.src}
          alt={asset.alt}
          loading={eager ? 'eager' : 'lazy'}
          decoding="async"
          referrerPolicy="no-referrer"
          style={{ objectPosition: asset.objectPosition }}
          onLoad={() => setLoadedSrc(asset.src)}
          onError={() => setFailedSrc(asset.src)}
          className={`fx-image-zoom-target h-full w-full object-cover transition-opacity duration-300 motion-reduce:transition-none ${
            isLoaded ? 'opacity-100' : 'opacity-90'
          } ${imgClassName}`}
        />
      ) : (
        <div
          aria-hidden="true"
          className="fx-image-zoom-target flex h-full w-full items-center justify-center"
          style={{
            background: `linear-gradient(135deg, ${asset.accentColor}dd 0%, #0f172a 100%)`,
          }}
        >
          <Building2 className="h-8 w-8 text-white/45" />
        </div>
      )}

      {scrim === 'bottom' && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-gradient-to-t from-slate-950/80 via-slate-900/25 to-slate-950/10"
        />
      )}
      {scrim === 'subtle' && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-gradient-to-t from-slate-950/65 via-slate-900/15 to-transparent"
        />
      )}

      {children}
    </div>
  );
};
