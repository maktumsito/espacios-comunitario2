import React, { createContext, useContext, useMemo } from 'react';
import type { ActivityTypeItem, Reservation, SpaceInfo } from '../types';
import { createReservationVisualRegistry } from '../utils/reservationVisuals';
import { normalizeSpaceName } from '../data/spacesData';
import type { CustomSpacePhotoOverride } from '../data/spaceVisuals';

type VisualRegistry = ReturnType<typeof createReservationVisualRegistry>;

export interface ReservationVisualsContextValue extends VisualRegistry {
  getSpaceCustomPhoto: (spaceName?: string) => CustomSpacePhotoOverride | undefined;
}

const defaultRegistry = createReservationVisualRegistry();
const ReservationVisualsContext = createContext<ReservationVisualsContextValue>({
  ...defaultRegistry,
  getSpaceCustomPhoto: () => undefined,
});
const extraTypesKeyCache = new WeakMap<readonly Reservation[], string>();

function getExtraTypesKey(reservations: readonly Reservation[]): string {
  const cached = extraTypesKeyCache.get(reservations);
  if (cached !== undefined) return cached;

  const seen = new Set<string>();
  for (let i = 0; i < reservations.length; i++) {
    const t = reservations[i].tipoActividad?.trim();
    if (t) seen.add(t);
  }
  const key = seen.size === 0 ? '' : [...seen].sort().join('\u0000');
  extraTypesKeyCache.set(reservations, key);
  return key;
}

export function ReservationVisualsProvider({ activityTypes, reservations, spaces = [], children }: {
  activityTypes: readonly ActivityTypeItem[];
  reservations: readonly Reservation[];
  spaces?: readonly SpaceInfo[];
  children: React.ReactNode;
}) {
  // Stabilize context value: O(1) WeakMap fast-path for repeated renders with same reservations reference
  const extraTypesKey = useMemo(() => getExtraTypesKey(reservations), [reservations]);

  const spacePhotosKey = useMemo(
    () => spaces.map((s) => `${s.id}|${s.name}|${s.imageUrl || ''}|${s.imagePosition || ''}`).join('\u0000'),
    [spaces]
  );

  const spacePhotoMap = useMemo(() => {
    const map = new Map<string, CustomSpacePhotoOverride>();
    for (let i = 0; i < spaces.length; i++) {
      const sp = spaces[i];
      if (!sp.imageUrl && !sp.imagePosition) continue;
      const override: CustomSpacePhotoOverride = {
        imageUrl: sp.imageUrl,
        imagePosition: sp.imagePosition,
      };
      const normalized = normalizeSpaceName(sp.name);
      map.set(normalized, override);
      if (sp.id) {
        map.set(normalizeSpaceName(sp.id), override);
      }
    }
    return map;
  }, [spacePhotosKey]);

  const registry = useMemo(
    () => createReservationVisualRegistry(
      activityTypes,
      extraTypesKey ? extraTypesKey.split('\u0000').map(tipoActividad => ({ tipoActividad } as Reservation)) : []
    ),
    [activityTypes, extraTypesKey]
  );

  const value = useMemo<ReservationVisualsContextValue>(
    () => ({
      ...registry,
      getSpaceCustomPhoto: (spaceName?: string) => {
        if (!spaceName || spacePhotoMap.size === 0) return undefined;
        const primary = spaceName.split(/[+,/]/)[0]?.trim();
        if (!primary) return undefined;
        return spacePhotoMap.get(normalizeSpaceName(primary));
      },
    }),
    [registry, spacePhotoMap]
  );

  return <ReservationVisualsContext.Provider value={value}>{children}</ReservationVisualsContext.Provider>;
}

export const useReservationVisuals = () => useContext(ReservationVisualsContext);
