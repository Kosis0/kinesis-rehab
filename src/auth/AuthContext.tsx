import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  clearSyncPending,
  fetchCloudAccountState,
  hasPendingSync,
  markSyncPending,
  mergeLocalAndCloudState,
  pushCloudAccountState,
  type SyncDeletions,
} from '../backend/cloudSync';
import {
  getSupabaseClient,
  getSupabaseConfig,
  isCloudConfigured,
  mapAuthErrorMessage,
} from '../backend/supabaseClient';
import {
  CLINICAL_STORE_CHANGED_EVENT,
  clearClinicalStore,
  loadClinicalStore,
  saveClinicalStore,
  type ClinicalStoreState,
} from '../clinical/clinicalLogic';
import { APP_SETTINGS_EVENT, loadAppSettings, saveAppSettings } from '../settings/appSettings';

export type AuthStatus = 'loading' | 'signed_out' | 'signed_in';
export type CloudSyncStatus = 'idle' | 'syncing' | 'synced' | 'offline' | 'error';

export interface AuthUserSummary {
  id: string;
  email: string;
  displayName: string;
}

export interface AuthActionResult {
  ok: boolean;
  error?: string;
  needsEmailConfirmation?: boolean;
  hasUnsyncedChanges?: boolean;
}

export interface AuthContextValue {
  status: AuthStatus;
  cloudConfigured: boolean;
  user: AuthUserSummary | null;
  needsOnboarding: boolean;
  passwordRecoveryPending: boolean;
  syncStatus: CloudSyncStatus;
  lastSyncedAt: string | null;
  syncError: string | null;
  storeRevision: number;
  signUp: (opts: {
    displayName: string;
    email: string;
    password: string;
  }) => Promise<AuthActionResult>;
  signIn: (opts: { email: string; password: string }) => Promise<AuthActionResult>;
  verifyEmailCode: (opts: {
    email: string;
    token: string;
    type?: 'signup' | 'email';
  }) => Promise<AuthActionResult>;
  resendConfirmation: (email: string) => Promise<AuthActionResult>;
  sendPasswordReset: (email: string) => Promise<AuthActionResult>;
  updatePassword: (newPassword: string) => Promise<AuthActionResult>;
  updateDisplayName: (nextName: string) => Promise<AuthActionResult>;
  completeOnboarding: (nextStore: ClinicalStoreState) => Promise<void>;
  syncNow: () => Promise<void>;
  signOut: (opts?: { force?: boolean }) => Promise<AuthActionResult>;
  deleteAccount: () => Promise<AuthActionResult>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const USER_LOCAL_STORAGE_KEYS = [
  'kinesis-app-settings-v1',
  'kinesis-voice-coach-verbosity-v1',
  'kinesis-cloud-tts-v1',
  'kinesis-a11y-v4',
] as const;

function purgeAllLocalUserState(): void {
  clearClinicalStore();
  clearSyncPending();
  if (typeof window !== 'undefined') {
    for (const key of USER_LOCAL_STORAGE_KEYS) {
      try {
        window.localStorage.removeItem(key);
      } catch {
        // Ignore restricted storage
      }
    }
    try {
      window.indexedDB?.deleteDatabase('kinesis-tts-cache-v1');
    } catch {
      // Ignore restricted IndexedDB
    }
  }
  // Best-effort lock of native Tauri vault if present (avoid eager import cycle)
  void import('../clinical/vaultBridge')
    .then((m) => {
      if ('lockVault' in m && typeof (m as { lockVault?: () => Promise<void> }).lockVault === 'function') {
        return (m as { lockVault: () => Promise<void> }).lockVault();
      }
      return undefined;
    })
    .catch(() => {});
}

function extractDisplayName(user: {
  email?: string;
  user_metadata?: Record<string, unknown>;
}): string {
  const metaName = user.user_metadata?.display_name ?? user.user_metadata?.full_name;
  if (typeof metaName === 'string' && metaName.trim()) {
    return metaName.trim().slice(0, 48);
  }
  const emailPrefix = user.email?.split('@')[0]?.trim();
  if (emailPrefix) return emailPrefix.slice(0, 48);
  return 'My Profile';
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const cloudConfigured = isCloudConfigured();
  const [status, setStatus] = useState<AuthStatus>(() => (cloudConfigured ? 'loading' : 'signed_out'));
  const [user, setUser] = useState<AuthUserSummary | null>(null);
  const [needsOnboarding, setNeedsOnboarding] = useState(false);
  const [passwordRecoveryPending, setPasswordRecoveryPending] = useState(false);
  const [syncStatus, setSyncStatus] = useState<CloudSyncStatus>('idle');
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [storeRevision, setStoreRevision] = useState(0);

  const userRef = useRef<AuthUserSummary | null>(null);
  userRef.current = user;
  const needsOnboardingRef = useRef(needsOnboarding);
  needsOnboardingRef.current = needsOnboarding;
  const suppressSyncEventRef = useRef(false);
  const syncTimerRef = useRef<number | null>(null);
  const authEpochRef = useRef(0);
  const hydratingRef = useRef<{ userId: string; promise: Promise<void> } | null>(null);
  const syncInFlightRef = useRef(false);
  const syncQueuedRef = useRef<{ store?: ClinicalStoreState } | null>(null);
  const lastSyncedIdsRef = useRef<{
    sessions: Set<string>;
    proms: Set<string>;
    checkIns: Set<string>;
  }>({
    sessions: new Set(),
    proms: new Set(),
    checkIns: new Set(),
  });

  const recordSyncedSnapshot = useCallback((store: ClinicalStoreState) => {
    lastSyncedIdsRef.current = {
      sessions: new Set(store.sessions.map((s) => s.id)),
      proms: new Set(store.proms.map((p) => p.id)),
      checkIns: new Set(store.dailyCheckIns.map((c) => c.dateIso)),
    };
  }, []);

  const computeDeletions = useCallback((nextStore: ClinicalStoreState): SyncDeletions => {
    const prev = lastSyncedIdsRef.current;
    const nextSessions = new Set(nextStore.sessions.map((s) => s.id));
    const nextProms = new Set(nextStore.proms.map((p) => p.id));
    const nextCheckIns = new Set(nextStore.dailyCheckIns.map((c) => c.dateIso));
    const sessionIds = Array.from(prev.sessions).filter((id) => !nextSessions.has(id));
    const promIds = Array.from(prev.proms).filter((id) => !nextProms.has(id));
    const checkInDates = Array.from(prev.checkIns).filter((d) => !nextCheckIns.has(d));
    return {
      sessionIds: sessionIds.length > 0 ? sessionIds : undefined,
      promIds: promIds.length > 0 ? promIds : undefined,
      checkInDates: checkInDates.length > 0 ? checkInDates : undefined,
    };
  }, []);

  const withSyncSuppressed = useCallback((fn: () => void) => {
    suppressSyncEventRef.current = true;
    try {
      fn();
    } finally {
      suppressSyncEventRef.current = false;
    }
  }, []);

  const saveStoreSilently = useCallback(
    (state: ClinicalStoreState) => {
      withSyncSuppressed(() => saveClinicalStore(state));
    },
    [withSyncSuppressed],
  );

  const resetAuthState = useCallback(() => {
    authEpochRef.current += 1;
    hydratingRef.current = null;
    syncQueuedRef.current = null;
    if (syncTimerRef.current !== null) {
      window.clearTimeout(syncTimerRef.current);
      syncTimerRef.current = null;
    }
    lastSyncedIdsRef.current = {
      sessions: new Set(),
      proms: new Set(),
      checkIns: new Set(),
    };
    setUser(null);
    userRef.current = null;
    setNeedsOnboarding(false);
    setPasswordRecoveryPending(false);
    setSyncStatus('idle');
    setLastSyncedAt(null);
    setSyncError(null);
    setStatus('signed_out');
    setStoreRevision((n) => n + 1);
  }, []);

  const performSync = useCallback(
    async (overrideStore?: ClinicalStoreState): Promise<boolean> => {
      const client = getSupabaseClient();
      const activeUser = userRef.current;
      if (!client || !activeUser) return false;

      if (syncInFlightRef.current) {
        syncQueuedRef.current = { store: overrideStore };
        return true;
      }

      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        markSyncPending();
        setSyncStatus('offline');
        setSyncError('Offline — changes saved on this device and will sync when back online.');
        return false;
      }

      const epoch = authEpochRef.current;
      syncInFlightRef.current = true;
      let ok = false;
      try {
        setSyncStatus('syncing');
        setSyncError(null);
        const storeToPush = overrideStore ?? loadClinicalStore();
        const appPrefs = loadAppSettings();
        const deletions = computeDeletions(storeToPush);
        const result = await pushCloudAccountState(
          client,
          activeUser.id,
          storeToPush,
          appPrefs,
          deletions,
        );
        if (epoch !== authEpochRef.current) return false;
        if (result.ok) {
          recordSyncedSnapshot(storeToPush);
          setSyncStatus('synced');
          setLastSyncedAt(new Date().toISOString());
          setSyncError(null);
          ok = true;
        } else {
          const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
          setSyncStatus(offline ? 'offline' : 'error');
          setSyncError(result.error ?? 'Could not sync right now.');
        }
      } finally {
        syncInFlightRef.current = false;
        if (syncQueuedRef.current && epoch === authEpochRef.current) {
          const queued = syncQueuedRef.current;
          syncQueuedRef.current = null;
          void performSync(queued.store);
        }
      }
      return ok;
    },
    [computeDeletions, recordSyncedSnapshot],
  );

  const hydrateUserSession = useCallback(
    async (sessionUser: { id: string; email?: string; user_metadata?: Record<string, unknown> }) => {
      if (hydratingRef.current?.userId === sessionUser.id) {
        return hydratingRef.current.promise;
      }

      const epoch = ++authEpochRef.current;
      const run = (async () => {
        const client = getSupabaseClient();
        const summary: AuthUserSummary = {
          id: sessionUser.id,
          email: sessionUser.email ?? '',
          displayName: extractDisplayName(sessionUser),
        };
        setUser(summary);
        userRef.current = summary;

        if (!client) {
          if (epoch !== authEpochRef.current) return;
          setStatus('signed_in');
          setNeedsOnboarding(true);
          return;
        }

        const localBefore = loadClinicalStore();
        const localIsSameUser = localBefore.activeProfileId === sessionUser.id;
        const pendingLocal = localIsSameUser && hasPendingSync();

        try {
          const cloud = await fetchCloudAccountState(
            client,
            sessionUser.id,
            summary.displayName,
            localIsSameUser ? localBefore.biometricConsentOptIn : false,
          );
          if (epoch !== authEpochRef.current) return;

          if (cloud && cloud.store.onboardingCompleted) {
            const nextStore = pendingLocal
              ? mergeLocalAndCloudState(localBefore, cloud.store)
              : {
                  ...cloud.store,
                  vaultProfileId: localIsSameUser ? localBefore.vaultProfileId ?? null : null,
                };
            withSyncSuppressed(() => {
              saveClinicalStore(nextStore);
              if (cloud.appPreferences && !pendingLocal) {
                saveAppSettings(cloud.appPreferences);
              }
            });
            recordSyncedSnapshot(cloud.store);
            const resolvedName = nextStore.profileDisplayName || summary.displayName;
            setUser({ ...summary, displayName: resolvedName });
            setNeedsOnboarding(false);
            setSyncStatus(pendingLocal ? 'syncing' : 'synced');
            setLastSyncedAt(new Date().toISOString());
            setSyncError(null);
            setStoreRevision((n) => n + 1);
            if (pendingLocal) {
              void performSync(nextStore);
            }
          } else if (localIsSameUser && localBefore.onboardingCompleted && pendingLocal) {
            setNeedsOnboarding(false);
            setStoreRevision((n) => n + 1);
            void performSync(localBefore);
          } else {
            setNeedsOnboarding(true);
            setSyncStatus('idle');
            setSyncError(null);
          }
        } catch (err) {
          if (epoch !== authEpochRef.current) return;
          const local = loadClinicalStore();
          if (local.activeProfileId === sessionUser.id && local.onboardingCompleted) {
            setNeedsOnboarding(false);
            setSyncStatus('offline');
            setSyncError(mapAuthErrorMessage(err));
            setStoreRevision((n) => n + 1);
          } else {
            setNeedsOnboarding(true);
            setSyncStatus('error');
            setSyncError(mapAuthErrorMessage(err));
          }
        } finally {
          if (epoch === authEpochRef.current) {
            setStatus('signed_in');
          }
          if (hydratingRef.current?.userId === sessionUser.id) {
            hydratingRef.current = null;
          }
        }
      })();

      hydratingRef.current = { userId: sessionUser.id, promise: run };
      return run;
    },
    [performSync, recordSyncedSnapshot, withSyncSuppressed],
  );

  useEffect(() => {
    const client = getSupabaseClient();
    if (!client) {
      setStatus('signed_out');
      return;
    }

    let active = true;
    void client.auth
      .getSession()
      .then(({ data }) => {
        if (!active) return;
        const sessionUser = data.session?.user;
        if (sessionUser) {
          void hydrateUserSession(sessionUser);
        } else {
          setStatus('signed_out');
        }
      })
      .catch(() => {
        if (active) setStatus('signed_out');
      });

    const { data: sub } = client.auth.onAuthStateChange((event, session) => {
      if (!active) return;
      if (event === 'SIGNED_OUT') {
        purgeAllLocalUserState();
        resetAuthState();
        return;
      }
      if (event === 'PASSWORD_RECOVERY') {
        setPasswordRecoveryPending(true);
        setStatus('signed_out');
        return;
      }
      if (
        (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') &&
        session?.user
      ) {
        if (userRef.current?.id === session.user.id && event === 'TOKEN_REFRESHED') {
          return;
        }
        if (event === 'USER_UPDATED') {
          setUser({
            id: session.user.id,
            email: session.user.email ?? '',
            displayName: extractDisplayName(session.user),
          });
          return;
        }
        if (userRef.current?.id !== session.user.id) {
          void hydrateUserSession(session.user);
        }
      }
    });

    return () => {
      active = false;
      sub.subscription.unsubscribe();
    };
  }, [hydrateUserSession, resetAuthState]);

  useEffect(() => {
    if (status !== 'signed_in' || needsOnboarding) return;

    const scheduleSync = () => {
      if (suppressSyncEventRef.current || needsOnboardingRef.current || !userRef.current) return;
      if (syncTimerRef.current !== null) {
        window.clearTimeout(syncTimerRef.current);
      }
      markSyncPending();
      syncTimerRef.current = window.setTimeout(() => {
        syncTimerRef.current = null;
        void performSync();
      }, 800);
    };

    const onOnline = () => {
      if (hasPendingSync()) {
        void performSync();
      }
    };

    window.addEventListener(CLINICAL_STORE_CHANGED_EVENT, scheduleSync);
    window.addEventListener(APP_SETTINGS_EVENT, scheduleSync);
    window.addEventListener('online', onOnline);
    return () => {
      if (syncTimerRef.current !== null) {
        window.clearTimeout(syncTimerRef.current);
        syncTimerRef.current = null;
      }
      window.removeEventListener(CLINICAL_STORE_CHANGED_EVENT, scheduleSync);
      window.removeEventListener(APP_SETTINGS_EVENT, scheduleSync);
      window.removeEventListener('online', onOnline);
    };
  }, [needsOnboarding, performSync, status]);

  const signUp = useCallback(
    async ({
      displayName,
      email,
      password,
    }: {
      displayName: string;
      email: string;
      password: string;
    }): Promise<AuthActionResult> => {
      const client = getSupabaseClient();
      if (!client) {
        return {
          ok: false,
          error: 'Cloud accounts are not configured yet. Please check your Supabase setup.',
        };
      }
      const cleanName = displayName.trim().slice(0, 48) || 'My Profile';
      const cleanEmail = email.trim();
      const { data, error } = await client.auth.signUp({
        email: cleanEmail,
        password,
        options: {
          data: { display_name: cleanName },
        },
      });
      if (error) return { ok: false, error: mapAuthErrorMessage(error) };
      if (!data.session && data.user) {
        return { ok: true, needsEmailConfirmation: true };
      }
      if (data.session?.user) {
        await hydrateUserSession(data.session.user);
      }
      return { ok: true };
    },
    [hydrateUserSession],
  );

  const signIn = useCallback(
    async ({ email, password }: { email: string; password: string }): Promise<AuthActionResult> => {
      const client = getSupabaseClient();
      if (!client) {
        return {
          ok: false,
          error: 'Cloud accounts are not configured yet. Please check your Supabase setup.',
        };
      }
      const { data, error } = await client.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (error) return { ok: false, error: mapAuthErrorMessage(error) };
      if (data.user) {
        await hydrateUserSession(data.user);
      }
      return { ok: true };
    },
    [hydrateUserSession],
  );

  const verifyEmailCode = useCallback(
    async ({
      email,
      token,
      type = 'signup',
    }: {
      email: string;
      token: string;
      type?: 'signup' | 'email';
    }): Promise<AuthActionResult> => {
      const client = getSupabaseClient();
      if (!client) return { ok: false, error: 'Cloud accounts are not configured.' };
      const { data, error } = await client.auth.verifyOtp({
        email: email.trim(),
        token: token.trim(),
        type,
      });
      if (error) return { ok: false, error: mapAuthErrorMessage(error) };
      if (data.user) {
        await hydrateUserSession(data.user);
      }
      return { ok: true };
    },
    [hydrateUserSession],
  );

  const resendConfirmation = useCallback(async (email: string): Promise<AuthActionResult> => {
    const client = getSupabaseClient();
    if (!client) return { ok: false, error: 'Cloud accounts are not configured.' };
    const { error } = await client.auth.resend({
      type: 'signup',
      email: email.trim(),
    });
    if (error) return { ok: false, error: mapAuthErrorMessage(error) };
    return { ok: true };
  }, []);

  const sendPasswordReset = useCallback(async (email: string): Promise<AuthActionResult> => {
    const client = getSupabaseClient();
    if (!client) return { ok: false, error: 'Cloud accounts are not configured.' };
    const redirectTo = typeof window !== 'undefined' ? window.location.origin : undefined;
    const { error } = await client.auth.resetPasswordForEmail(
      email.trim(),
      redirectTo ? { redirectTo } : undefined,
    );
    if (error) return { ok: false, error: mapAuthErrorMessage(error) };
    return { ok: true };
  }, []);

  const updatePassword = useCallback(
    async (newPassword: string): Promise<AuthActionResult> => {
      const client = getSupabaseClient();
      if (!client) return { ok: false, error: 'Cloud accounts are not configured.' };
      const { data, error } = await client.auth.updateUser({ password: newPassword });
      if (error) return { ok: false, error: mapAuthErrorMessage(error) };
      setPasswordRecoveryPending(false);
      if (data.user) {
        await hydrateUserSession(data.user);
      }
      return { ok: true };
    },
    [hydrateUserSession],
  );

  const updateDisplayName = useCallback(
    async (nextName: string): Promise<AuthActionResult> => {
      const cleanName = nextName.trim().slice(0, 48);
      if (!cleanName) return { ok: false, error: 'Please enter a display name.' };
      const client = getSupabaseClient();
      if (client) {
        const { error } = await client.auth.updateUser({
          data: { display_name: cleanName },
        });
        if (error) return { ok: false, error: mapAuthErrorMessage(error) };
      }
      const current = loadClinicalStore();
      const updatedStore: ClinicalStoreState = { ...current, profileDisplayName: cleanName };
      saveStoreSilently(updatedStore);
      setUser((prev) => (prev ? { ...prev, displayName: cleanName } : prev));
      setStoreRevision((n) => n + 1);
      await performSync(updatedStore);
      return { ok: true };
    },
    [performSync, saveStoreSilently],
  );

  const completeOnboarding = useCallback(
    async (nextStore: ClinicalStoreState) => {
      const activeUser = userRef.current;
      const stamped: ClinicalStoreState = {
        ...nextStore,
        onboardingCompleted: true,
        usingSampleData: false,
        activeProfileId: activeUser?.id ?? nextStore.activeProfileId,
        vaultProfileId: nextStore.vaultProfileId ?? null,
        profileDisplayName: nextStore.profileDisplayName.trim() || activeUser?.displayName || 'My Profile',
      };
      saveStoreSilently(stamped);
      setUser((prev) =>
        prev ? { ...prev, displayName: stamped.profileDisplayName } : prev,
      );
      setNeedsOnboarding(false);
      setStoreRevision((n) => n + 1);
      await performSync(stamped);
    },
    [performSync, saveStoreSilently],
  );

  const syncNow = useCallback(async () => {
    await performSync();
  }, [performSync]);

  const signOut = useCallback(
    async (opts?: { force?: boolean }): Promise<AuthActionResult> => {
      if (syncTimerRef.current !== null) {
        window.clearTimeout(syncTimerRef.current);
        syncTimerRef.current = null;
      }
      if (hasPendingSync()) {
        const synced = await performSync();
        if (!synced && !opts?.force) {
          return {
            ok: false,
            hasUnsyncedChanges: true,
            error:
              'You have unsynced changes saved on this device. Connect to sync first, or sign out anyway to discard them.',
          };
        }
      }
      const client = getSupabaseClient();
      try {
        await client?.auth.signOut();
      } catch {
        // Clear local state regardless of network hiccup
      }
      purgeAllLocalUserState();
      resetAuthState();
      return { ok: true };
    },
    [performSync, resetAuthState],
  );

  const deleteAccount = useCallback(async (): Promise<AuthActionResult> => {
    const client = getSupabaseClient();
    const cfg = getSupabaseConfig();
    if (!client || !cfg) {
      return { ok: false, error: 'Cloud accounts are not configured.' };
    }
    const { data: sessionData } = await client.auth.getSession();
    const accessToken = sessionData.session?.access_token;
    if (!accessToken) {
      return { ok: false, error: 'Your session has expired. Please sign in again and retry.' };
    }
    try {
      const endpoint = `${cfg.url.replace(/\/+$/, '')}/functions/v1/delete-account`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          apikey: cfg.key,
          'Content-Type': 'application/json',
        },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        return {
          ok: false,
          error: 'Could not delete your cloud account right now. Please try again shortly.',
        };
      }
    } catch (err) {
      return { ok: false, error: mapAuthErrorMessage(err) };
    }
    try {
      await client.auth.signOut();
    } catch {
      // Account is already deleted server-side
    }
    purgeAllLocalUserState();
    resetAuthState();
    return { ok: true };
  }, [resetAuthState]);

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      cloudConfigured,
      user,
      needsOnboarding,
      passwordRecoveryPending,
      syncStatus,
      lastSyncedAt,
      syncError,
      storeRevision,
      signUp,
      signIn,
      verifyEmailCode,
      resendConfirmation,
      sendPasswordReset,
      updatePassword,
      updateDisplayName,
      completeOnboarding,
      syncNow,
      signOut,
      deleteAccount,
    }),
    [
      cloudConfigured,
      completeOnboarding,
      deleteAccount,
      lastSyncedAt,
      needsOnboarding,
      passwordRecoveryPending,
      resendConfirmation,
      sendPasswordReset,
      signIn,
      signOut,
      signUp,
      status,
      storeRevision,
      syncError,
      syncNow,
      syncStatus,
      updateDisplayName,
      updatePassword,
      user,
      verifyEmailCode,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}
