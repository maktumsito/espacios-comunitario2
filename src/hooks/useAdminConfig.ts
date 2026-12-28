import { useState, useEffect, useCallback, useMemo, useRef, useSyncExternalStore } from 'react';
import {
  SpaceInfo,
  LoanType,
  ActivityTypeItem,
  EquipmentItem
} from '../types';
import {
  getStoredSpaces,
  saveSpaceItem,
  deleteSpaceItem,
  getStoredLoanTypes,
  saveLoanTypeItem,
  deleteLoanTypeItem,
  getStoredActivityTypes,
  saveActivityTypeItem,
  deleteActivityTypeItem,
  resetConfigToDefaults,
  reorderSpaces,
  subscribeToAdminConfig,
  hasSpaceMaterialChange
} from '../services/adminConfigService';
import { normalizeSpace } from '../utils/conflictDetector';
import { mergeSpaceOrder } from '../utils/spaceAvailability';
import { getOptimisticOverlayRevision, optimisticOverlay } from '../services/optimisticOverlay';
import {
  getStoredEquipment,
  saveEquipmentItem,
  deleteEquipmentItem,
  resetEquipmentToDefaults,
  subscribeToEquipment
} from '../services/equipmentService';
import {
  UserAccount,
  AuthUser,
  getAllAuthorizedUsers,
  saveUserAccount,
  deleteUserAccount,
  resetUsersToDefault,
  subscribeToUsers,
  syncAuthDirectoryFromUsers,
  isCoordinatorOrAdmin
} from '../services/authService';

export interface UseAdminConfigReturn {
  spaces: SpaceInfo[];
  setSpaces: React.Dispatch<React.SetStateAction<SpaceInfo[]>>;
  loanTypes: LoanType[];
  setLoanTypes: React.Dispatch<React.SetStateAction<LoanType[]>>;
  activityTypes: ActivityTypeItem[];
  setActivityTypes: React.Dispatch<React.SetStateAction<ActivityTypeItem[]>>;
  equipment: EquipmentItem[];
  setEquipment: React.Dispatch<React.SetStateAction<EquipmentItem[]>>;
  userAccounts: UserAccount[];
  setUserAccounts: React.Dispatch<React.SetStateAction<UserAccount[]>>;

  handleSaveSpace: (space: SpaceInfo) => Promise<void>;
  handleDeleteSpace: (id: string) => Promise<void>;
  handleReorderSpaces: (newSpaces: SpaceInfo[]) => Promise<void>;
  handleSaveLoanType: (loan: LoanType) => Promise<void>;
  handleDeleteLoanType: (id: string) => Promise<void>;
  handleSaveActivityType: (act: ActivityTypeItem) => Promise<void>;
  handleDeleteActivityType: (id: string) => Promise<void>;
  handleSaveEquipment: (item: EquipmentItem) => Promise<void>;
  handleDeleteEquipment: (id: string) => Promise<void>;
  handleResetEquipment: () => Promise<void>;
  handleResetDefaults: () => Promise<void>;
  handleSaveUser: (user: UserAccount, originalUsername?: string) => Promise<void>;
  handleDeleteUser: (username: string) => Promise<{ success: boolean; message?: string; users?: UserAccount[] }>;
  handleResetUsers: () => Promise<void>;
}

export function useAdminConfig(
  currentUser: AuthUser | null,
  onToast: (msg: string, type?: 'success' | 'info' | 'error' | 'warning') => void,
  { equipmentEnabled = true, enabled = true }: { equipmentEnabled?: boolean; enabled?: boolean } = {},
): UseAdminConfigReturn {
  const [confirmedSpaces, setConfirmedSpaces] = useState<SpaceInfo[]>(() => getStoredSpaces());
  const spacesRef = useRef<SpaceInfo[]>(confirmedSpaces);
  spacesRef.current = confirmedSpaces;
  const overlayRevision = useSyncExternalStore(
    optimisticOverlay.subscribe,
    () => getOptimisticOverlayRevision(),
  );
  const spaces = useMemo(
    () => (enabled ? optimisticOverlay.projectSpaces(confirmedSpaces) : confirmedSpaces),
    [enabled, confirmedSpaces, overlayRevision],
  );
  const spaceOpSeq = useRef(0);
  const spaceWriteQueueRef = useRef<Promise<void> | null>(null);

  const enqueueSpaceWrite = (task: () => Promise<void>) => {
    const prev = spaceWriteQueueRef.current;
    const next = (prev ? prev.catch(() => undefined).then(task) : task()).finally(() => {
      if (spaceWriteQueueRef.current === next) {
        spaceWriteQueueRef.current = null;
      }
    });
    spaceWriteQueueRef.current = next;
    return next;
  };
  const [loanTypes, setLoanTypes] = useState<LoanType[]>(() => getStoredLoanTypes());
  const [activityTypes, setActivityTypes] = useState<ActivityTypeItem[]>(() => getStoredActivityTypes());
  const [equipment, setEquipment] = useState<EquipmentItem[]>(() => getStoredEquipment());
  const [userAccounts, setUserAccounts] = useState<UserAccount[]>(() => getAllAuthorizedUsers());

  const canReadUsers = isCoordinatorOrAdmin(currentUser);
  const authDirSyncedRef = useRef(false);

  // Subscribe to Users from Firestore across all devices (Coordinators/Admins only)
  useEffect(() => {
    if (!enabled || !canReadUsers) return;
    const unsubUsers = subscribeToUsers((data, isLive) => {
      setUserAccounts(data);
      if (isLive && !authDirSyncedRef.current && data.length > 0) {
        authDirSyncedRef.current = true;
        void syncAuthDirectoryFromUsers(data);
      }
    });
    return () => {
      if (typeof unsubUsers === 'function') {
        unsubUsers();
      }
    };
  }, [enabled, canReadUsers]);

  // Subscribe to Admin Configuration from Firestore (Spaces, Loans, Activities)
  useEffect(() => {
    if (!enabled) return;
    const unsubConfig = subscribeToAdminConfig((data) => {
      if (data.spaces) {
        spacesRef.current = data.spaces;
        setConfirmedSpaces(data.spaces);
      }
      if (data.loanTypes) setLoanTypes(data.loanTypes);
      if (data.activityTypes) setActivityTypes(data.activityTypes);
    });
    return () => {
      if (typeof unsubConfig === 'function') {
        unsubConfig();
      }
    };
  }, [enabled]);

  // Subscribe to Equipment Configuration from Firestore & Local Events
  useEffect(() => {
    if (!equipmentEnabled) return;
    const unsubEquipment = subscribeToEquipment((data) => {
      if (Array.isArray(data) && data.length > 0) {
        setEquipment(data);
      }
    });

    const handleEquipmentUpdate = (e: Event) => {
      const customEvent = e as CustomEvent<EquipmentItem[]>;
      if (customEvent.detail) {
        setEquipment(customEvent.detail);
      }
    };

    window.addEventListener('app_equipment_changed', handleEquipmentUpdate);

    return () => {
      if (typeof unsubEquipment === 'function') unsubEquipment();
      window.removeEventListener('app_equipment_changed', handleEquipmentUpdate);
    };
  }, [equipmentEnabled]);

  const handleSaveSpace = useCallback(async (space: SpaceInfo) => {
    const projectedCurrent = optimisticOverlay.projectSpaces(spacesRef.current);
    if (projectedCurrent.some(s => s.id !== space.id && normalizeSpace(s.name) === normalizeSpace(space.name))) {
      throw new Error('Ya existe un espacio con ese nombre. Edítalo o reactívalo desde Administración.');
    }
    const index = projectedCurrent.findIndex(s => s.id === space.id);
    if (index >= 0 && !hasSpaceMaterialChange(projectedCurrent[index], space)) {
      return;
    }
    const nextSpaces = index >= 0
      ? projectedCurrent.map((s, idx) => (idx === index ? { ...space, isCustom: true } : s))
      : [...projectedCurrent, { ...space, isCustom: true }];
    const opId = `space:save:${space.id}:${++spaceOpSeq.current}`;
    const handle = optimisticOverlay.applySpacePatch(opId, nextSpaces);
    await enqueueSpaceWrite(async () => {
      try {
        const updated = await saveSpaceItem(space, spacesRef.current);
        spacesRef.current = updated;
        setConfirmedSpaces(updated);
        handle.commit();
      } catch (err) {
        handle.rollback();
        throw err;
      }
    });
  }, []);

  const handleDeleteSpace = useCallback(async (id: string) => {
    const updated = await deleteSpaceItem(id, spacesRef.current);
    spacesRef.current = updated;
    setConfirmedSpaces(updated);
  }, []);

  const handleReorderSpaces = useCallback(async (newSpaces: SpaceInfo[]) => {
    const projectedCurrent = optimisticOverlay.projectSpaces(spacesRef.current);
    const nextSpaces = mergeSpaceOrder(projectedCurrent, newSpaces);
    if (
      nextSpaces.length === projectedCurrent.length &&
      nextSpaces.every((s, idx) => !hasSpaceMaterialChange(projectedCurrent[idx], s))
    ) {
      return;
    }
    const opId = `space:reorder:${++spaceOpSeq.current}`;
    const handle = optimisticOverlay.applySpacePatch(opId, nextSpaces);
    await enqueueSpaceWrite(async () => {
      try {
        const updated = await reorderSpaces(newSpaces, spacesRef.current);
        spacesRef.current = updated;
        setConfirmedSpaces(updated);
        handle.commit();
      } catch (err) {
        handle.rollback();
        throw err;
      }
    });
  }, []);

  const handleSaveLoanType = useCallback(async (loan: LoanType) => {
    const updated = await saveLoanTypeItem(loan);
    setLoanTypes(updated);
  }, []);

  const handleDeleteLoanType = useCallback(async (id: string) => {
    const updated = await deleteLoanTypeItem(id);
    setLoanTypes(updated);
  }, []);

  const handleSaveActivityType = useCallback(async (act: ActivityTypeItem) => {
    const updated = await saveActivityTypeItem(act);
    setActivityTypes(updated);
  }, []);

  const handleDeleteActivityType = useCallback(async (id: string) => {
    const updated = await deleteActivityTypeItem(id);
    setActivityTypes(updated);
  }, []);

  const handleSaveEquipment = useCallback(async (item: EquipmentItem) => {
    const updated = await saveEquipmentItem(item);
    setEquipment(updated);
  }, []);

  const handleDeleteEquipment = useCallback(async (id: string) => {
    const updated = await deleteEquipmentItem(id);
    setEquipment(updated);
  }, []);

  const handleResetEquipment = useCallback(async () => {
    const updated = await resetEquipmentToDefaults();
    setEquipment(updated);
  }, []);

  const handleResetDefaults = useCallback(async () => {
    await resetConfigToDefaults();
    const defaults = getStoredSpaces();
    spacesRef.current = defaults;
    setConfirmedSpaces(defaults);
    setLoanTypes(getStoredLoanTypes());
    setActivityTypes(getStoredActivityTypes());
    setEquipment(getStoredEquipment());
  }, []);

  const handleSaveUser = useCallback(async (user: UserAccount, originalUsername?: string) => {
    if (!isCoordinatorOrAdmin(currentUser)) {
      onToast(
        'Permiso denegado: Solo usuarios con perfil Administrador o Coordinador están autorizados para crear o modificar usuarios.',
        'error'
      );
      throw new Error('No tienes permiso para guardar usuarios.');
    }
    const updated = await saveUserAccount(user, originalUsername);
    setUserAccounts(updated);
  }, [currentUser, onToast]);

  const handleDeleteUser = useCallback(async (username: string) => {
    if (!isCoordinatorOrAdmin(currentUser)) {
      onToast(
        'Permiso denegado: Solo usuarios con perfil Administrador o Coordinador están autorizados para eliminar usuarios.',
        'error'
      );
      return {
        success: false,
        message: 'Permiso denegado: Solo Administradores y Coordinadores pueden eliminar usuarios.'
      };
    }
    const res = await deleteUserAccount(username);
    if (res.success && res.users) {
      setUserAccounts(res.users);
    }
    return res;
  }, [currentUser, onToast]);

  const handleResetUsers = useCallback(async () => {
    if (!isCoordinatorOrAdmin(currentUser)) {
      onToast(
        'Permiso denegado: Solo usuarios con perfil Administrador o Coordinador están autorizados para restablecer usuarios.',
        'error'
      );
      return;
    }
    const updated = await resetUsersToDefault();
    setUserAccounts(updated);
  }, [currentUser, onToast]);

  return {
    spaces,
    setSpaces: setConfirmedSpaces,
    loanTypes,
    setLoanTypes,
    activityTypes,
    setActivityTypes,
    equipment,
    setEquipment,
    userAccounts,
    setUserAccounts,
    handleSaveSpace,
    handleDeleteSpace,
    handleReorderSpaces,
    handleSaveLoanType,
    handleDeleteLoanType,
    handleSaveActivityType,
    handleDeleteActivityType,
    handleSaveEquipment,
    handleDeleteEquipment,
    handleResetEquipment,
    handleResetDefaults,
    handleSaveUser,
    handleDeleteUser,
    handleResetUsers
  };
}
