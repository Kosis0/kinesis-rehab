import { createClient, type SupabaseClient } from '@supabase/supabase-js';

let cachedClient: SupabaseClient | null | undefined;

export function getSupabaseConfig(): { url: string; key: string } | null {
  const url = String(import.meta.env.VITE_SUPABASE_URL ?? '').trim();
  const key = String(
    import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ??
      import.meta.env.VITE_SUPABASE_ANON_KEY ??
      '',
  ).trim();
  if (!url || !key) return null;
  return { url, key };
}

export function isCloudConfigured(): boolean {
  return getSupabaseConfig() !== null;
}

export function getSupabaseClient(): SupabaseClient | null {
  if (cachedClient !== undefined) return cachedClient;
  const cfg = getSupabaseConfig();
  if (!cfg) {
    cachedClient = null;
    return null;
  }
  cachedClient = createClient(cfg.url, cfg.key, {
    auth: {
      flowType: 'pkce',
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      storageKey: 'kinesis-supabase-auth-v1',
    },
  });
  return cachedClient;
}

/**
 * Translates raw Supabase Auth / network errors into calm, plain-English messages.
 */
export function mapAuthErrorMessage(err: unknown): string {
  const raw =
    err && typeof err === 'object' && 'message' in err && typeof err.message === 'string'
      ? err.message
      : typeof err === 'string'
        ? err
        : 'Something went wrong. Please try again.';

  const lower = raw.toLowerCase();
  if (lower.includes('invalid login credentials')) {
    return 'That email or password does not match our records. Please try again.';
  }
  if (lower.includes('email not confirmed')) {
    return 'Please confirm your email first using the link or code we sent you.';
  }
  if (lower.includes('user already registered') || lower.includes('already been registered')) {
    return 'Unable to create an account with those details. If you already have an account, try signing in or resetting your password.';
  }
  if (lower.includes('password should be at least') || lower.includes('weak password')) {
    return 'Please choose a stronger password with at least 8 characters.';
  }
  if (lower.includes('rate limit') || lower.includes('too many requests')) {
    return 'Too many attempts right now. Please wait a moment and try again.';
  }
  if (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('load failed')
  ) {
    return 'Could not reach the server. Check your internet connection and try again.';
  }
  if (lower.includes('token has expired') || lower.includes('otp_expired') || lower.includes('invalid token')) {
    return 'That verification code is invalid or has expired. Request a new code and try again.';
  }
  if (lower.includes('unable to validate email')) {
    return 'Please enter a valid email address like you@example.com.';
  }
  return raw;
}
