import { randomUUID } from 'node:crypto';
import express from 'express';
import cors from 'cors';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { configureHttpAuth } from './auth.js';

const asyncRoute = (handler) => (req, res, next) => {
  Promise.resolve(handler(req, res)).catch(next);
};

export function createHttpApp(createServer, env = process.env, authOptions = {}) {
  const app = express();
  app.use(cors({
    exposedHeaders: ['WWW-Authenticate', 'Mcp-Session-Id', 'Mcp-Protocol-Version'],
  }));
  app.get('/health', (_req, res) => res.json({ status: 'ok' }));
  const authenticate = configureHttpAuth(app, env, authOptions);
  app.use(['/sse', '/mcp', '/messages'], authenticate);
  app.use(express.json());

  const sseSessions = new Map();
  const streamSessions = new Map();

  function getSession(sessions, id, req, res) {
    const session = sessions.get(id);
    if (!session) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }
    if (session.principal !== req.oauthPrincipal) {
      res.status(403).json({ error: 'Session belongs to a different user' });
      return;
    }
    return session.transport;
  }

  app.get('/sse', asyncRoute(async (req, res) => {
    const transport = new SSEServerTransport('/messages', res);
    const server = createServer();
    server.onclose = () => sseSessions.delete(transport.sessionId);
    sseSessions.set(transport.sessionId, { transport, principal: req.oauthPrincipal });
    await server.connect(transport);
  }));

  app.post('/messages', asyncRoute(async (req, res) => {
    const transport = getSession(sseSessions, req.query.sessionId, req, res);
    if (transport) await transport.handlePostMessage(req, res, req.body);
  }));

  app.post(['/mcp', '/sse'], asyncRoute(async (req, res) => {
    req.headers.accept = 'application/json, text/event-stream';
    // Newer SDK adapters read rawHeaders instead of Express's normalized headers.
    let hasAccept = false;
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      if (req.rawHeaders[i].toLowerCase() === 'accept') {
        req.rawHeaders[i + 1] = req.headers.accept;
        hasAccept = true;
      }
    }
    if (!hasAccept) req.rawHeaders.push('Accept', req.headers.accept);
    const sessionId = req.headers['mcp-session-id'];
    let transport;
    if (sessionId) {
      transport = getSession(streamSessions, sessionId, req, res);
      if (!transport) return;
    } else {
      transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (id) => {
          streamSessions.set(id, { transport, principal: req.oauthPrincipal });
        },
      });
      const server = createServer();
      server.onclose = () => {
        if (transport.sessionId) streamSessions.delete(transport.sessionId);
      };
      await server.connect(transport);
    }
    await transport.handleRequest(req, res, req.body);
  }));

  app.get('/mcp', asyncRoute(async (req, res) => {
    const transport = getSession(streamSessions, req.headers['mcp-session-id'], req, res);
    if (transport) await transport.handleRequest(req, res);
  }));

  app.delete(['/mcp', '/sse'], asyncRoute(async (req, res) => {
    const sessionId = req.headers['mcp-session-id'];
    if (sessionId) {
      const transport = getSession(streamSessions, sessionId, req, res);
      if (!transport) return;
      await transport.close();
      streamSessions.delete(sessionId);
    }
    res.status(200).json({ message: 'Session terminated' });
  }));

  app.use((err, _req, res, next) => {
    console.error('MCP HTTP request failed:', err.type ?? err.name);
    if (res.headersSent) return next(err);
    if (err.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'Invalid JSON request body' });
      return;
    }
    if (err.type === 'entity.too.large') {
      res.status(413).json({ error: 'Request body too large' });
      return;
    }
    res.status(500).json({ error: 'MCP HTTP request failed' });
  });
  return app;
}
