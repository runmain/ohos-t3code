export interface ClerkSession {
  readonly id: string;
  readonly clientToken: string;
}

export interface ClerkAttempt {
  readonly id: string;
  readonly clientToken: string;
  readonly state: string;
  readonly expires: number;
}

const isId = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,256}$/.test(value);
const isToken = (value: unknown): value is string => typeof value === 'string' && /^[!-~]{1,16384}$/.test(value);
export const isClerkSession = (value: unknown): value is ClerkSession => {
  const v = value as Partial<ClerkSession> | null;
  return v !== null && typeof v === 'object' && isId(v.id) && isToken(v.clientToken);
};
export const isClerkAttempt = (value: unknown): value is ClerkAttempt => {
  const v = value as Partial<ClerkAttempt> | null;
  return isClerkSession(v) && typeof (value as Partial<ClerkAttempt>).state === 'string' && Number.isFinite((value as Partial<ClerkAttempt>).expires);
};

export function makeClerkOAuth(
  config: { readonly origin: string; readonly template: string },
  fetch: typeof globalThis.fetch,
  random: (length: number) => Uint8Array,
  persistAttempt: (attempt: ClerkAttempt | null) => Promise<void> = async () => {},
  persistRotation: (session: ClerkSession) => Promise<void> = async () => {},
) {
  let pending: ClerkAttempt | null = null;
  let busy = false;
  let rotated: ClerkSession | undefined;
  interface ClerkResponse {
    readonly id?: unknown;
    readonly created_session_id?: unknown;
    readonly status?: string;
    readonly jwt?: unknown;
    readonly first_factor_verification?: {
      readonly status?: string;
      readonly external_verification_redirect_url?: string;
    };
  }
  async function request(path: string, clientToken?: string, form?: Record<string, string>, nonce?: string) {
    const url = new URL(`/v1/client${path}`, config.origin);
    url.searchParams.set('_is_native', '1');
    url.searchParams.set('__clerk_api_version', '2026-11-18');
    if (nonce) url.searchParams.set('rotating_token_nonce', nonce);
    const headers: Record<string, string> = { accept: 'application/json' };
    if (clientToken) headers.authorization = clientToken;
    if (form) headers['content-type'] = 'application/x-www-form-urlencoded';
    const body = form === undefined ? undefined : Object.entries(form).map(([k, v]) =>
      `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
    const response = await fetch(url.href, { method: form ? 'POST' : 'GET', headers, body, redirect: 'error' });
    if (!response.ok) throw new Error('Clerk could not complete sign-in');
    const json = await response.json() as ClerkResponse & { readonly response?: ClerkResponse };
    const token = response.headers.get('authorization');
    return { data: json.response ?? json, clientToken: isToken(token) ? token : clientToken };
  }
  return {
    restore(attempt: ClerkAttempt | null) { pending = attempt; },
    async cancel() {
      if (busy) return;
      pending = null;
      await persistAttempt(null);
    },
    async begin(strategy: string) {
      if (busy || !['oauth_google', 'oauth_github'].includes(strategy)) throw new Error('Sign-in is unavailable');
      busy = true;
      try {
        const state = Array.from(random(32), (byte) => byte.toString(16).padStart(2, '0')).join('');
        const redirectUrl = `t3code://auth/callback?state=${state}`;
        const { data, clientToken } = await request('/sign_ins', undefined, { strategy, redirect_url: redirectUrl });
        const redirect = new URL(data.first_factor_verification?.external_verification_redirect_url ?? '');
        if (redirect.protocol !== 'https:' || redirect.username || redirect.password || !isId(data.id) || !clientToken) {
          throw new Error('Clerk did not start sign-in');
        }
        const attempt = { id: data.id, clientToken, state, expires: Date.now() + 10 * 60_000 };
        await persistAttempt(attempt);
        pending = attempt;
        return redirect.href;
      } finally { busy = false; }
    },
    async complete(state: string, nonce = '', ticket = '') {
      const attempt = pending;
      if (busy || attempt === null || attempt.state !== state || Date.now() > attempt.expires ||
        (nonce !== '' && !isToken(nonce)) || (ticket !== '' && !isToken(ticket))) {
        throw new Error('Sign-in callback is invalid or expired');
      }
      busy = true;
      pending = null;
      try {
        await persistAttempt(null);
        let { data, clientToken } = ticket && !nonce
          ? await request('/sign_ins', attempt.clientToken, { strategy: 'ticket', ticket })
          : await request(`/sign_ins/${attempt.id}`, attempt.clientToken, undefined, nonce);
        if (data.first_factor_verification?.status === 'transferable') {
          ({ data, clientToken } = await request('/sign_ups', clientToken, { transfer: 'true' }));
        }
        if (data.status !== 'complete' || !isId(data.created_session_id) || !clientToken) {
          throw new Error('Clerk sign-in did not finish');
        }
        return { id: data.created_session_id, clientToken };
      } finally { busy = false; }
    },
    currentSession(session: ClerkSession) { return rotated?.id === session.id ? rotated : session; },
    async token(session: ClerkSession) {
      const current = rotated?.id === session.id ? rotated : session;
      const { data, clientToken } = await request(`/sessions/${current.id}/tokens/${encodeURIComponent(config.template)}`,
        current.clientToken, {});
      if (!isToken(data.jwt)) throw new Error('Clerk session did not return a token');
      if (clientToken && clientToken !== current.clientToken) {
        const next = { id: current.id, clientToken };
        await persistRotation(next);
        rotated = next;
      }
      return data.jwt;
    },
  };
}
