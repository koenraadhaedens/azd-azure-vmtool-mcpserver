import assert from 'node:assert/strict';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createHttpApp } from './http.js';

const tenant = '11111111-1111-4111-8111-111111111111';
const audience = '22222222-2222-4222-8222-222222222222';
const user = '33333333-3333-4333-8333-333333333333';
const otherUser = '44444444-4444-4444-8444-444444444444';
const issuer = `https://login.microsoftonline.com/${tenant}/v2.0`;
const env = {
  MCP_AUTH_MODE: 'oauth',
  OAUTH_TENANT_ID: tenant,
  OAUTH_CLIENT_ID: audience,
  MCP_PUBLIC_URL: 'https://vm-mcp.example.com',
};
let privateKey;
let keySet;
let baseUrl;
const listeners = [];

function createServer() {
  const server = new Server({ name: 'auth-test', version: '1.0.0' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [] }));
  return server;
}

async function listen(app) {
  const listener = app.listen(0, '127.0.0.1');
  listeners.push(listener);
  await once(listener, 'listening');
  return `http://127.0.0.1:${listener.address().port}`;
}

async function token(claims = {}, key = privateKey) {
  return new SignJWT({
    tid: tenant, oid: user, ver: '2.0', scp: 'access_as_user',
    iss: issuer, aud: audience, sub: 'test-subject',
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 600,
    ...claims,
  }).setProtectedHeader({ alg: 'RS256', kid: 'test-key' }).sign(key);
}

function rpc(method, params, id = 1) {
  return JSON.stringify({ jsonrpc: '2.0', id, method, params });
}

async function post(accessToken, body, sessionId, path = '/mcp') {
  return fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
    },
    body,
  });
}

async function initialize(accessToken, path = '/mcp') {
  const response = await post(accessToken, rpc('initialize', {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'test', version: '1.0.0' },
  }), undefined, path);
  assert.equal(response.status, 200, await response.text());
  const id = response.headers.get('mcp-session-id');
  assert.ok(id);
  return id;
}

async function terminate(accessToken, id, path = '/mcp') {
  return fetch(`${baseUrl}${path}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${accessToken}`, 'Mcp-Session-Id': id },
  });
}

before(async () => {
  const keys = await generateKeyPair('RS256');
  privateKey = keys.privateKey;
  const jwk = await exportJWK(keys.publicKey);
  keySet = createLocalJWKSet({ keys: [{ ...jwk, kid: 'test-key', alg: 'RS256' }] });
  baseUrl = await listen(createHttpApp(createServer, env, { keySet }));
});

after(async () => {
  await Promise.all(listeners.map((listener) => new Promise((resolve, reject) => {
    listener.close((err) => err ? reject(err) : resolve());
    listener.closeAllConnections();
  })));
});

test('OAuth metadata is public and advertises the canonical resource, tenant, and scope', async () => {
  for (const suffix of ['', '/mcp', '/sse']) {
    const response = await fetch(`${baseUrl}/.well-known/oauth-protected-resource${suffix}`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      resource: `${env.MCP_PUBLIC_URL}/mcp`,
      authorization_servers: [issuer],
      scopes_supported: [`api://${audience}/access_as_user`],
      bearer_methods_supported: ['header'],
    });
  }
  const health = await fetch(`${baseUrl}/health`);
  assert.deepEqual(await health.json(), { status: 'ok' });
});

test('all HTTP transport routes require bearer tokens and expose the discovery challenge', async () => {
  for (const [method, path] of [
    ['POST', '/mcp'], ['GET', '/mcp'], ['DELETE', '/mcp'],
    ['POST', '/sse'], ['GET', '/sse'], ['DELETE', '/sse'], ['POST', '/messages'],
  ]) {
    const response = await fetch(`${baseUrl}${path}`, { method });
    assert.equal(response.status, 401, `${method} ${path}`);
    assert.match(response.headers.get('www-authenticate'), /resource_metadata="https:\/\/vm-mcp\.example\.com\/\.well-known\/oauth-protected-resource"/);
  }
});

test('OAuth cannot be bypassed with an API key', async () => {
  const url = await listen(createHttpApp(createServer, { ...env, MCP_API_KEY: 'legacy-key' }, { keySet }));
  const response = await fetch(`${url}/mcp`, { method: 'POST', headers: { 'x-api-key': 'legacy-key' } });
  assert.equal(response.status, 401);
});

test('CORS preflight works without authentication and exposes auth/session response headers', async () => {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://client.example.com',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'authorization,mcp-session-id',
    },
  });
  assert.equal(response.status, 204);
  assert.match(response.headers.get('access-control-allow-headers'), /authorization/);
  const challenge = await post(null, '{}');
  assert.match(challenge.headers.get('access-control-expose-headers'), /WWW-Authenticate/);
  assert.match(challenge.headers.get('access-control-expose-headers'), /Mcp-Session-Id/);
});

test('invalid signatures, expiry, issuer, audience, tenant, and token versions are rejected', async () => {
  const otherKeys = await generateKeyPair('RS256');
  const invalidTokens = [
    'not-a-jwt',
    await token({}, otherKeys.privateKey),
    await token({ exp: Math.floor(Date.now() / 1000) - 60 }),
    await token({ nbf: Math.floor(Date.now() / 1000) + 600 }),
    await token({ iss: 'https://attacker.example.com' }),
    await token({ aud: 'https://management.azure.com/' }),
    await token({ tid: otherUser }),
    await token({ ver: '1.0' }),
    await token({ oid: '' }),
    await token({ exp: undefined }),
  ];
  for (const invalid of invalidTokens) {
    const response = await post(invalid, '{}');
    assert.equal(response.status, 401);
    assert.match(response.headers.get('www-authenticate'), /error="invalid_token"/);
  }
});

test('ID tokens, application tokens, and wrong delegated scopes cannot authorize tools', async () => {
  for (const claims of [
    { scp: undefined },
    { scp: undefined, roles: ['access_as_user'] },
    { scp: 'openid profile' },
    { scp: 'prefix_access_as_user' },
  ]) {
    const response = await post(await token(claims), '{}');
    assert.equal(response.status, 403);
    assert.match(response.headers.get('www-authenticate'), /error="insufficient_scope"/);
  }
});

test('signing-key retrieval failures are surfaced as service failures, not token rejection', async () => {
  const url = await listen(createHttpApp(createServer, env, {
    keySet: async () => { throw new Error('Signing-key endpoint unavailable'); },
  }));
  const response = await fetch(`${url}/mcp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await token()}` },
  });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: 'OAuth token validation unavailable' });
});

test('authenticated malformed JSON remains a client error', async () => {
  const response = await post(await token(), '{invalid');
  assert.equal(response.status, 400);
});

test('valid tokens can initialize and list tools on both Streamable HTTP endpoints', async () => {
  const accessToken = await token({ scp: 'other_scope access_as_user' });
  for (const path of ['/mcp', '/sse']) {
    const id = await initialize(accessToken, path);
    const initialized = await post(accessToken, JSON.stringify({
      jsonrpc: '2.0', method: 'notifications/initialized',
    }), id, path);
    assert.equal(initialized.status, 202);
    const tools = await post(accessToken, rpc('tools/list', {}, 2), id, path);
    assert.equal(tools.status, 200);
    const text = await tools.text();
    const data = text.split('\n').find((line) => line.startsWith('data: '));
    assert.ok(data, text);
    assert.deepEqual(JSON.parse(data.slice(6)).result, { tools: [] });
    const terminated = await terminate(accessToken, id, path);
    assert.equal(terminated.status, 200);
  }
});

test('session requests are reauthenticated and bound to the creating user', async () => {
  const ownerToken = await token();
  const strangerToken = await token({ oid: otherUser, sub: 'other-subject' });
  const id = await initialize(ownerToken);
  assert.equal((await post(null, rpc('tools/list', {}), id)).status, 401);
  assert.equal((await post(await token({ exp: 1 }), rpc('tools/list', {}), id)).status, 401);
  assert.equal((await post(strangerToken, rpc('tools/list', {}), id)).status, 403);
  assert.equal((await fetch(`${baseUrl}/mcp`, {
    headers: { Authorization: `Bearer ${strangerToken}`, 'Mcp-Session-Id': id },
  })).status, 403);
  assert.equal((await terminate(strangerToken, id)).status, 403);
  assert.equal((await terminate(await token(), id)).status, 200);
  assert.equal((await post(ownerToken, rpc('tools/list', {}), id)).status, 404);
  assert.equal((await terminate(ownerToken, id)).status, 404);
});

test('legacy SSE message sessions are also bound to the creating user', async () => {
  const ownerToken = await token();
  const controller = new AbortController();
  const response = await fetch(`${baseUrl}/sse`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
    signal: controller.signal,
  });
  try {
    assert.equal(response.status, 200);
    const reader = response.body.getReader();
    const { value } = await reader.read();
    const text = new TextDecoder().decode(value);
    const endpoint = text.split('\n').find((line) => line.startsWith('data: ')).slice(6);
    const stranger = await fetch(`${baseUrl}${endpoint}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${await token({ oid: otherUser })}`, 'Content-Type': 'application/json' },
      body: rpc('tools/list', {}),
    });
    assert.equal(stranger.status, 403);
    const owner = await fetch(`${baseUrl}${endpoint}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ownerToken}`, 'Content-Type': 'application/json' },
      body: rpc('initialize', {
        protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' },
      }),
    });
    assert.equal(owner.status, 202);
  } finally {
    controller.abort();
  }
});

test('API-key mode remains the default and supports MCP initialization', async () => {
  const url = await listen(createHttpApp(createServer, { MCP_API_KEY: 'test-api-key' }));
  assert.equal((await fetch(`${url}/sse`)).status, 401);
  assert.equal((await fetch(`${url}/mcp`, { headers: { 'x-api-key': 'wrong-key' } })).status, 401);
  const response = await fetch(`${url}/sse`, {
    method: 'POST',
    headers: { 'x-api-key': 'test-api-key', 'Content-Type': 'application/json' },
    body: rpc('initialize', {
      protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' },
    }),
  });
  assert.equal(response.status, 200, await response.text());
  const id = response.headers.get('mcp-session-id');
  assert.ok(id);
  const closed = await fetch(`${url}/sse`, {
    method: 'DELETE',
    headers: { 'x-api-key': 'test-api-key', 'Mcp-Session-Id': id },
  });
  assert.equal(closed.status, 200);
});

test('invalid authentication configuration fails closed at startup', () => {
  for (const invalid of [
    {},
    { MCP_AUTH_MODE: 'none' },
    { ...env, OAUTH_TENANT_ID: 'common' },
    { ...env, OAUTH_CLIENT_ID: '' },
    { ...env, MCP_PUBLIC_URL: undefined },
    { ...env, MCP_PUBLIC_URL: 'http://vm-mcp.example.com' },
    { ...env, MCP_PUBLIC_URL: 'https://vm-mcp.example.com/mcp' },
    { ...env, MCP_PUBLIC_URL: 'https://user:password@vm-mcp.example.com' },
  ]) {
    assert.throws(() => createHttpApp(createServer, invalid, { keySet }));
  }
});
