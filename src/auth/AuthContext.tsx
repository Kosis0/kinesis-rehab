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
  pushCloudAccountState,
} from '../backend/cloudSync';
import { getSupabaseClient, isCloudConfigured, mapAuthErrorMessage } from '../backend/supabaseClient';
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
}

export interface AuthContextValue {
  status: AuthStatus;
  cloudConfigured: boolean;
  user: AuthUserSummary | null;
  needsOnboarding: boolean;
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
  updateDisplayName: (nextName: string) => Promise<AuthActionResult>;
  completeOnboarding: (nextStore: ClinicalStoreState) => Promise<void>;
  syncNow: () => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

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

  const saveStoreSilently = useCallback((state: ClinicalStoreState) => {
    suppressSyncEventRef.current = true;
    try {
      saveClinicalStore(state);
    } finally {
      window.setTimeout(() => {
        suppressSyncEventRef.current = false;
      }, 0);
    }
  }, []);

  const performSync = useCallback(async (overrideStore?: ClinicalStoreState) => {
    const client = getSupabaseClient();
    const activeUser = userRef.current;
    if (!client || !activeUser) return;

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      markSyncPending();
      setSyncStatus('offline');
      setSyncError('Offline — changes saved on this device and will sync when back online.');
      return;
    }

    setSyncStatus('syncing');
    setSyncError(null);
    const storeToPush = overrideStore ?? loadClinicalStore();
    const appPrefs = loadAppSettings();
    const result = await pushCloudAccountState(client, activeUser.id, storeToPush, appPrefs);
    if (result.ok) {
      setSyncStatus('synced');
      setLastSyncedAt(new Date().toISOString());
      setSyncError(null);
    } else {
      const offline =
        typeof navigator !== 'undefined' && navigator.onLine === false;
      setSyncStatus(offline ? 'offline' : 'error');
      setSyncError(result.error ?? 'Could not sync right now.');
    }
  }, []);

  const hydrateUserSession = useCallback(
    async (sessionUser: { id: string; email?: string; user_metadata?: Record<string, unknown> }) => {
      const client = getSupabaseClient();
      const summary: AuthUserSummary = {
        id: sessionUser.id,
        email: sessionUser.email ?? '',
        displayName: extractDisplayName(sessionUser),
      };
      setUser(summary);
      userRef.current = summary;

      if (!client) {
        setStatus('signed_in');
        setNeedsOnboarding(true);
        return;
      }

      try {
        const cloud = await fetchCloudAccountState(client, sessionUser.id, summary.displayName);
        if (cloud && cloud.store.onboardingCompleted) {
          saveStoreSilently(cloud.store);
          if (cloud.appPreferences) {
            saveAppSettings(cloud.appPreferences);
          }
          const resolvedName = cloud.store.profileDisplayName || summary.displayName;
          setUser({ ...summary, displayName: resolvedName });
          setNeedsOnboarding(false);
          setSyncStatus('synced');
          setLastSyncedAt(new Date().toISOString());
          setSyncError(null);
          setStoreRevision((n) => n + 1);
        } else {
          setNeedsOnboarding(true);
          setSyncStatus('idle');
          setSyncError(null);
        }
      } catch (err) {
        // If offline with a cached local session for this user, let them continue offline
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
        setStatus('signed_in');
      }
    },
    [saveStoreSilently],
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
        setUser(null);
        userRef.current = null;
        setNeedsOnboarding(false);
        setSyncStatus('idle');
        setSyncError(null);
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
  }, [hydrateUserSession]);

  // Debounced automatic cloud sync whenever local clinical store or app settings change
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
    const { error } = await client.auth.resetPasswordForEmail(email.trim());
    if (error) return { ok: false, error: mapAuthErrorMessage(error) };
    return { ok: true };
  }, []);

  const updateDisplayName = useCallback(
    async (nextName: string): Promise<AuthActionResult> => {
      const cleanName = nextName.trim().slice(0, 48);
      if (!cleanName) return { ok: false, error: 'Please enter a display name.' };
      const client = getSupabaseClient();
      const current = loadClinicalStore();
      const updatedStore: ClinicalStoreState = { ...current, profileDisplayName: cleanName };
      saveStoreSilently(updatedStore);
      setUser((prev) => (prev ? { ...prev, displayName: cleanName } : prev));
      setStoreRevision((n) => n + 1);
      if (client) {
        const { error } = await client.auth.updateUser({
          data: { display_name: cleanName },
        });
        if (error) return { ok: false, error: mapAuthErrorMessage(error) };
      }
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

  const signOut = useCallback(async () => {
    if (syncTimerRef.current !== null) {
      window.clearTimeout(syncTimerRef.current);
      syncTimerRef.current = null;
    }
    if (hasPendingSync()) {
      await performSync();
    }
    const client = getSupabaseClient();
    try {
      await client?.auth.signOut();
    } catch {
      // Clear local state regardless of network hiccup
    }
    clearClinicalStore();
    clearSyncPending();
    setUser(null);
    userRef.current = null;
    setNeedsOnboarding(false);
    setSyncStatus('idle');
    setLastSyncedAt(null);
    setSyncError(null);
    setStatus('signed_out');
    setStoreRevision((n) => n + 1);
  }, [performSync]);

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      cloudConfigured,
      user,
      needsOnboarding,
      syncStatus,
      lastSyncedAt,
      syncError,
      storeRevision,
      signUp,
      signIn,
      verifyEmailCode,
      resendConfirmation,
      sendPasswordReset,
      updateDisplayName,
      completeOnboarding,
      syncNow,
      signOut,
    }),
    [
      cloudConfigured,
      completeOnboarding,
      lastSyncedAt,
      needsOnboarding,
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
