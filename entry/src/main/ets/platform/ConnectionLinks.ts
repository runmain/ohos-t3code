export interface ConnectionLink {
  kind: 'pair' | 'auth';
  value: string;
  state: string;
  nonce?: string;
}

function parameter(query: string, name: string): string | undefined {
  let value: string | undefined;
  for (const part of query.split('&')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    if (decodeURIComponent(part.slice(0, separator)) !== name) continue;
    if (value !== undefined) throw new Error('Duplicate link parameter');
    value = decodeURIComponent(part.slice(separator + 1).replace(/\+/g, ' ')).trim();
  }
  return value;
}

export function routeWant(uri: string): ConnectionLink | undefined {
  if (uri.length > 16384) return undefined;
  const match = /^t3code:\/\/(pair\/?|auth\/callback)\?([^#]+)$/.exec(uri.trim());
  if (match === null) return undefined;
  try {
    const query = match[2]!;
    if (match[1]!.startsWith('pair')) {
      const link = parameter(query, 'pairingUrl');
      if (link) return { kind: 'pair', value: link, state: '' };
    } else {
      const state = parameter(query, 'state');
      const ticket = parameter(query, 'ticket');
      const nonce = parameter(query, 'rotating_token_nonce');
      if (state) return nonce === undefined ? { kind: 'auth', value: ticket ?? '', state: state } :
        { kind: 'auth', value: ticket ?? '', state: state, nonce: nonce };
    }
  } catch (error) {
    return undefined;
  }
  return undefined;
}

export interface PairingInput {
  pairingUrl?: string;
  host?: string;
  pairingCode?: string;
}

export function parsePairingInput(raw: string, rawCode: string): PairingInput {
  const input = raw.trim();
  const code = rawCode.trim();
  const link = routeWant(input);
  const value = link?.kind === 'pair' ? link.value : input;
  const origin = /^https?:\/\/([^/?#\\\s]+)/i.exec(value);
  if (!value || value.length > 16384 || code.length > 4096 || /\s|\\/.test(value) ||
      (origin !== null && origin[1]!.includes('@'))) throw new Error('Invalid pairing address');
  if (!code || link !== undefined) {
    if (origin === null) throw new Error('Enter a pairing link or address and code');
    return { pairingUrl: value };
  }
  if (origin === null && (value.includes('://') || value.includes('@'))) throw new Error('Invalid pairing address');
  return { host: value, pairingCode: code };
}
