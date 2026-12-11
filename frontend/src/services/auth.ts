/**
 * Sign-in for multi-user deployments. When the backend reports `auth: true` (GET /auth/config), the
 * Studio shows the login screen until the user signs in; the token then rides on every same-origin
 * request (and the telemetry WebSocket), so the server runs each call in that user's own workspace.
 * Older / local backends without /auth simply run without sign-in.
 */

export interface AuthUser {
  id: string;
  username: string;
  email?: string;
  email_verified?: boolean;
  admin: boolean;
  role?: string;
  rbac_role?: 'super_admin' | 'org_admin' | 'employee';
  org_id?: string;
  org_name?: string;
  status?: 'active' | 'disabled';
  permissions?: string[];
}

export interface OtpSendResponse {
  status: 'otp_sent';
  email: string;
  expires_in_seconds: number;
  resend_after_seconds: number;
}

export interface UserSubscription {
  plan_id: string;
  status: 'active' | 'expired' | 'cancelled';
  started_at: number;
  expires_at: number;
}

interface StoredAuth {
  token: string;
  user: AuthUser;
}

const STORAGE_KEY = 'tectonic-auth';
let current: StoredAuth | null = null;

const read = (): StoredAuth | null => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as StoredAuth) : null;
  } catch {
    return null;
  }
};

current = read();

export const getToken = (): string | null => current?.token ?? null;
export const getUser = (): AuthUser | null => current?.user ?? null;

/** Keys per-user browser storage (chat history) so two accounts on one browser never share it
 *  ('' without sign-in: a local Studio keeps its existing history). */
export const storageScope = (): string => current?.user.id ?? '';

const save = (auth: StoredAuth | null) => {
  current = auth;
  try {
    if (auth) localStorage.setItem(STORAGE_KEY, JSON.stringify(auth));
    else localStorage.removeItem(STORAGE_KEY);
  } catch { /* storage blocked: the session lasts until the tab closes */ }
};

/** Sign out and reload into the login screen (the Studio's state belongs to the previous user). */
export const signOut = () => {
  save(null);
  window.location.reload();
};

const isSameOrigin = (input: RequestInfo | URL): boolean => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  try {
    return new URL(url, window.location.href).origin === window.location.origin;
  } catch {
    return false;
  }
};

/** Adds the bearer token to same-origin requests; a 401 on an API call means the session ended. */
export const installAuthFetch = () => {
  const original = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const token = getToken();
    if (!token || !isSameOrigin(input)) return original(input, init);
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    if (!headers.has('Authorization')) headers.set('Authorization', `Bearer ${token}`);
    const res = await original(input, { ...init, headers });
    const path = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, window.location.href).pathname;
    if (res.status === 401 && !path.startsWith('/auth/')) signOut();
    if (res.status === 403) {
      try {
        const cloned = res.clone();
        const data = await cloned.json();
        if (data && data.code === 'PLAN_EXPIRED') {
          window.dispatchEvent(new CustomEvent('tectonic:plan-expired', { detail: data }));
        }
      } catch {
        /* ignore non-json error */
      }
    }
    return res;
  };
};

/** Whether this backend requires sign-in (false for local / older servers without /auth). */
export const authRequired = async (): Promise<boolean> => {
  try {
    const res = await fetch('/auth/config');
    if (!res.ok) return false;
    const data = await res.json().catch(() => ({}));
    return data?.auth === true;
  } catch {
    return false;
  }
};

export const getAuthConfig = async (): Promise<{ auth: boolean; email_otp_required: boolean }> => {
  try {
    const res = await fetch('/auth/config');
    if (!res.ok) return { auth: false, email_otp_required: true };
    const data = await res.json().catch(() => ({}));
    return { auth: data?.auth === true, email_otp_required: data?.email_otp_required !== false };
  } catch {
    return { auth: false, email_otp_required: true };
  }
};

/** Confirms the stored token is still valid (refreshes the user's details, e.g. admin rights). */
export const verifySession = async (): Promise<boolean> => {
  if (!getToken()) return false;
  try {
    const res = await fetch('/auth/me');
    if (!res.ok) {
      save(null);
      return false;
    }
    const data = await res.json();
    save({ token: getToken()!, user: data.user });
    return true;
  } catch {
    return true; // offline: keep the token, the next request will tell
  }
};

const postAuthJson = async <T>(url: string, body: Record<string, unknown>): Promise<T> => {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.detail || `Request failed (${res.status})`);
  return data as T;
};

export const signIn = async (
  mode: 'login' | 'register',
  identifier: string,
  password: string,
  email?: string,
  orgName?: string
): Promise<AuthUser> => {
  const payload = mode === 'register'
    ? { username: identifier, password, email: email?.trim() || undefined, org_name: orgName?.trim() || undefined }
    : { username: identifier, password };
  const data = await postAuthJson<{ token: string; user: AuthUser }>(`/auth/${mode}`, payload);
  save({ token: data.token, user: data.user });
  return data.user;
};

export const requestSignupOtp = (
  username: string,
  password: string,
  email: string,
  orgName?: string
): Promise<OtpSendResponse> =>
  postAuthJson<OtpSendResponse>('/auth/register/request-otp', {
    username,
    password,
    email: email.trim(),
    ...(orgName?.trim() ? { org_name: orgName.trim() } : {}),
  });

export const resendSignupOtp = (email: string): Promise<OtpSendResponse> =>
  postAuthJson<OtpSendResponse>('/auth/register/resend-otp', { email: email.trim() });

export const verifySignupOtp = async (email: string, otp: string): Promise<AuthUser> => {
  const data = await postAuthJson<{ token: string; user: AuthUser }>('/auth/register/verify-otp', {
    email: email.trim(),
    otp: otp.trim(),
  });
  save({ token: data.token, user: data.user });
  return data.user;
};
