/**
 * LOCAL emulation of "API Gateway HTTP API -> Lambda". It is NOT an AWS deployment and creates no cloud resources.
 * It feeds the very same Lambda handler (`makeApi`) an API-Gateway-v2-shaped event, so routing, validation, error handling
 * and the decision engine are exercised exactly as they would be behind the real gateway.
 */
import { createServer } from 'node:http';
import type { IncomingMessage, Server } from 'node:http';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { makeApi } from './api';
import type { GroundConfig } from './service';
import type { Store } from './store';

export function toEvent(req: IncomingMessage): APIGatewayProxyEventV2 {
  const u = new URL(req.url ?? '/', 'http://localhost');
  return {
    version: '2.0', routeKey: '$default', rawPath: u.pathname, rawQueryString: u.search.slice(1),
    queryStringParameters: Object.fromEntries(u.searchParams), headers: {}, isBase64Encoded: false,
    requestContext: { http: { method: req.method ?? 'GET', path: u.pathname } },
  } as unknown as APIGatewayProxyEventV2;
}

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,OPTIONS', 'access-control-max-age': '3600' };

export function createLocalApiServer(store: Store, grounds: GroundConfig[], now: () => number = Date.now): Server {
  const handler = makeApi(store, grounds, now);
  return createServer(async (req, res) => {
    if (req.method === 'OPTIONS') { res.writeHead(204, CORS).end(); return; }
    const r = (await handler(toEvent(req))) as { statusCode: number; headers: Record<string, string>; body: string };
    res.writeHead(r.statusCode, { ...r.headers, ...CORS }).end(r.body);
  });
}
