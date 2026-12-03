import { createRemoteJWKSet, errors, jwtVerify } from 'jose';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INVALID_TOKEN_CODES = new Set([
  'ERR_JWT_EXPIRED',
  'ERR_JWT_CLAIM_VALIDATION_FAILED',
  'ERR_JWT_INVALID',
  'ERR_JWS_INVALID',
  'ERR_JWS_SIGNATURE_VERIFICATION_FAILED',
  'ERR_JOSE_ALG_NOT_ALLOWED',
  'ERR_JWKS_NO_MATCHING_KEY',
]);

export function configureHttpAuth(app, env, { keySet } = {}) {
  const mode = env.MCP_AUTH_MODE ?? 'api-key';
  if (mode === 'api-key') {
    if (!env.MCP_API_KEY) throw new Error('Missing required environment variable: MCP_API_KEY');
    return (req, res, next) => {
      if (req.method !== 'OPTIONS' && req.headers['x-api-key'] !== env.MCP_API_KEY) {
        res.status(401).json({ error: 'Invalid or missing API key' });
        return;
      }
      next();
    };
  }
  if (mode !== 'oauth') throw new Error('MCP_AUTH_MODE must be api-key or oauth');

  for (const name of ['OAUTH_TENANT_ID', 'OAUTH_CLIENT_ID']) {
    if (!GUID.test(env[name] ?? '')) throw new Error(`${name} must be a tenant-specific UUID`);
  }
  if (!env.MCP_PUBLIC_URL) throw new Error('Missing required environment variable: MCP_PUBLIC_URL');
  const publicUrl = new URL(env.MCP_PUBLIC_URL);
  if (publicUrl.protocol !== 'https:' || publicUrl.pathname !== '/' ||
      publicUrl.search || publicUrl.hash || publicUrl.username || publicUrl.password) {
    throw new Error('MCP_PUBLIC_URL must be an HTTPS origin without a path, query, or credentials');
  }

  const issuer = `https://login.microsoftonline.com/${env.OAUTH_TENANT_ID}/v2.0`;
  const scope = `api://${env.OAUTH_CLIENT_ID}/access_as_user`;
  const metadataUrl = `${publicUrl.origin}/.well-known/oauth-protected-resource`;
  const metadata = {
    resource: `${publicUrl.origin}/mcp`,
    authorization_servers: [issuer],
    scopes_supported: [scope],
    bearer_methods_supported: ['header'],
  };
  const keys = keySet ?? createRemoteJWKSet(new URL(
    `https://login.microsoftonline.com/${env.OAUTH_TENANT_ID}/discovery/v2.0/keys`
  ));

  app.get([
    '/.well-known/oauth-protected-resource',
    '/.well-known/oauth-protected-resource/mcp',
    '/.well-known/oauth-protected-resource/sse',
  ], (_req, res) => res.json(metadata));

  return async (req, res, next) => {
    if (req.method === 'OPTIONS') return next();
    const challenge = `Bearer resource_metadata="${metadataUrl}", scope="${scope}"`;
    const match = /^Bearer ([^\s]+)$/i.exec(req.headers.authorization ?? '');
    if (!match) {
      res.set('WWW-Authenticate', challenge).status(401).json({ error: 'Bearer access token required' });
      return;
    }

    let payload;
    try {
      ({ payload } = await jwtVerify(match[1], keys, {
        algorithms: ['RS256'],
        issuer,
        audience: env.OAUTH_CLIENT_ID,
        requiredClaims: ['exp', 'iat', 'sub', 'oid', 'tid'],
      }));
    } catch (err) {
      if (err instanceof errors.JOSEError && INVALID_TOKEN_CODES.has(err.code)) {
        res.set('WWW-Authenticate', `${challenge}, error="invalid_token"`)
          .status(401).json({ error: 'Invalid or expired access token' });
      } else {
        console.error('OAuth token validation unavailable:', err.code ?? err.name);
        res.status(503).json({ error: 'OAuth token validation unavailable' });
      }
      return;
    }
    if (payload.tid !== env.OAUTH_TENANT_ID || payload.ver !== '2.0' ||
        typeof payload.oid !== 'string' || !GUID.test(payload.oid)) {
      res.set('WWW-Authenticate', `${challenge}, error="invalid_token"`)
        .status(401).json({ error: 'Invalid access token claims' });
      return;
    }
    if (typeof payload.scp !== 'string' || !payload.scp.split(' ').includes('access_as_user')) {
      res.set('WWW-Authenticate', `${challenge}, error="insufficient_scope"`)
        .status(403).json({ error: 'The access_as_user delegated scope is required' });
      return;
    }

    req.oauthPrincipal = `${payload.tid}:${payload.oid}`;
    next();
  };
}
