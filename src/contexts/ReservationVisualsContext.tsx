import React, { createContext, useContext, useMemo } from 'react';
import type { ActivityTypeItem, Reservation } from '../types';
import { createReservationVisualRegistry } from '../utils/reservationVisuals';

const ReservationVisualsContext = createContext(createReservationVisualRegistry());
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

export function ReservationVisualsProvider({ activityTypes, reservations, children }: {
  activityTypes: readonly ActivityTypeItem[];
  reservations: readonly Reservation[];
  children: React.ReactNode;
}) {
  // Stabilize context value: O(1) WeakMap fast-path for repeated renders with same reservations reference
  const extraTypesKey = useMemo(() => getExtraTypesKey(reservations), [reservations]);

  const registry = useMemo(
    () => createReservationVisualRegistry(
      activityTypes,
      extraTypesKey ? extraTypesKey.split('\u0000').map(tipoActividad => ({ tipoActividad } as Reservation)) : []
    ),
    [activityTypes, extraTypesKey]
  );
  return <ReservationVisualsContext.Provider value={registry}>{children}</ReservationVisualsContext.Provider>;
}

export const useReservationVisuals = () => useContext(ReservationVisualsContext);
