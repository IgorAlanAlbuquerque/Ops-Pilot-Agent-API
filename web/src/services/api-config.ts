export const API_CONFIG_KEY = 'opspilot.apiBase';
export const DEFAULT_API_BASE = 'http://localhost:3000/opspilot/';

export function normalizeApiBase(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) throw new Error('Informe a URL da API.');

  const url = new URL(trimmed);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Use uma URL HTTP ou HTTPS.');
  }
  if (url.username || url.password) throw new Error('A URL não pode conter credenciais.');
  if (url.search || url.hash) throw new Error('A URL não pode conter consulta ou fragmento.');

  const path = url.pathname.replace(/\/+$/, '').replace(/\/opspilot$/i, '');
  url.pathname = `${path}/opspilot/`.replace(/^\/{2,}/, '/');
  return url.origin + url.pathname;
}

export function loadApiBase(): string {
  try {
    return localStorage.getItem(API_CONFIG_KEY) ?? DEFAULT_API_BASE;
  } catch {
    return DEFAULT_API_BASE;
  }
}

export function saveApiBase(input: string): string {
  const normalized = normalizeApiBase(input);
  localStorage.setItem(API_CONFIG_KEY, normalized);
  return normalized;
}
