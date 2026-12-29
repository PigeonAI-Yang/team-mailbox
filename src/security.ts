export const SECURITY_HEADERS: Record<string, string> = {
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
};

const LOOPBACK_HOST = /^(?:127\.0\.0\.1|localhost)(?::8788)?$/i;
const ALLOWED_ORIGINS = new Set(['http://127.0.0.1:8788', 'http://localhost:8788']);

export interface SecurityRejection {
  status: number;
  message: string;
}

export function validateRequestSecurity(request: Request, method: string): SecurityRejection | null {
  const host = request.headers.get('host');
  if (host && !LOOPBACK_HOST.test(host.trim())) return { status: 403, message: 'Forbidden' };
  if (method === 'GET' || method === 'HEAD') return null;

  const origin = request.headers.get('origin');
  if (origin && !ALLOWED_ORIGINS.has(origin)) return { status: 403, message: 'Forbidden' };
  if ((request.headers.get('sec-fetch-site') || '').toLowerCase() === 'cross-site') return { status: 403, message: 'Forbidden' };

  const contentType = (request.headers.get('content-type') || '').split(';', 1)[0]!.trim().toLowerCase();
  if (contentType !== 'application/json') return { status: 415, message: 'Content-Type 必须是 application/json' };
  return null;
}
