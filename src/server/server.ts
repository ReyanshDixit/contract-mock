import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { ConflictError } from '../store/memoryStore.js';
import { isObject } from '../parser/documents.js';
import type {
  CompiledSpec,
  ContractViolation,
  IResourceStore,
  RouteDefinition,
  ValidationErrorDetail,
} from '../types/index.js';
import { createRouter, type MatchedRoute } from './router.js';
import { generateMock, resolveSchema } from './mockGenerator.js';
import {
  collectionOptions,
  inbound,
  InvalidInput,
  jsonSchema,
  PayloadTooLarge,
  readBody,
  validate,
} from './validation.js';

export interface RequestReport {
  method: string;
  path: string;
  status: number;
  durationMs: number;
  violation?: ContractViolation;
}
export interface ServerOptions {
  readonly cors?: boolean;
  readonly strict?: boolean;
  readonly onRequestComplete?: (report: RequestReport) => void;
  readonly onError?: (error: Error) => void;
  readonly fallback?: boolean;
}

function send(res: ServerResponse, status: number, payload?: unknown) {
  const json = status === 204 ? undefined : JSON.stringify(payload);
  res.statusCode = status;
  if (json !== undefined) res.setHeader('Content-Type', 'application/json');
  return res.end(json);
}

function success(method: string, route: RouteDefinition): number {
  const preferred = method === 'POST' ? 201 : method === 'DELETE' ? 204 : 200;
  if (route.responses[String(preferred)]) return preferred;
  const exact = Object.keys(route.responses).find((key) => /^2\d\d$/.test(key));
  return exact ? Number(exact) : preferred;
}

function responseFor(route: RouteDefinition, status: number) {
  return (
    route.responses[String(status)] ??
    route.responses[String(Math.floor(status / 100)) + 'XX'] ??
    route.responses.default
  );
}

type Result = { status: number; payload?: unknown; mock?: boolean };

async function execute(
  spec: CompiledSpec,
  store: IResourceStore,
  match: MatchedRoute,
  method: string,
  query: Map<string, unknown>,
  body: unknown,
  fallback: boolean,
): Promise<Result> {
  const { template, params, route, methods } = match;
  const status = success(method, route);
  const end = template.slice(template.lastIndexOf('/') + 1);
  const key = /^\{([^{}]+)\}$/.exec(end)?.[1];
  const id = key === undefined ? undefined : params[key];
  const collection = id === undefined ? template : template.slice(0, template.lastIndexOf('/'));
  // Scope nested collections by their parent IDs and keep the simple /users key as users.
  const type = collection
    .slice(1)
    .replace(/\{([^{}]+)\}/g, (_, name: string) => encodeURIComponent(params[name] ?? ''));
  const missing = { status: 404 };
  const mock = { status, mock: true };

  if (method === 'GET') {
    if (id !== undefined) {
      const record = await store.read(type, id);
      if (record) return { status, payload: record };
      const crud =
        methods.some((m) => ['PUT', 'PATCH', 'DELETE'].includes(m)) ||
        spec.operations['POST ' + collection] ||
        route.responses['404'];
      return !crud && fallback ? mock : missing;
    }

    const schema = jsonSchema(responseFor(route, status)?.content ?? {});
    const shape = resolveSchema(schema?.schema);
    const envelope = isObject(shape.properties) && Object.hasOwn(shape.properties, 'items');
    const collectionRoute =
      methods.includes('POST') || match.hasItemRoute || shape.type === 'array' || envelope;
    if (!collectionRoute) return fallback ? mock : missing;
    const options = collectionOptions(query);
    const page = await store.readCollection(type, options);
    // A filter miss or empty page is real state, never a request for fabricated rows.
    const unfiltered = !options.filter && options.limit !== 0 && !options.offset;
    if (fallback && schema && page.total === 0 && unfiltered && !envelope) return mock;
    return { status, payload: envelope ? page : page.items };
  }
  if (method === 'DELETE' && id !== undefined)
    return (await store.delete(type, id)) ? { status: 204 } : missing;
  if (method === 'POST' && id === undefined) {
    if (!isObject(body)) throw new InvalidInput('body', '$', 'must be object');
    if ('id' in body && typeof body.id !== 'string')
      throw new InvalidInput('body', 'id', 'must be string');
    return { status, payload: await store.create(type, body) };
  }
  if ((method === 'PUT' || method === 'PATCH') && id !== undefined) {
    if (!isObject(body)) throw new InvalidInput('body', '$', 'must be object');
    const record =
      method === 'PUT' ? await store.update(type, id, body) : await store.patch(type, id, body);
    return record ? { status, payload: record } : missing;
  }
  return fallback ? mock : missing;
}

function snapshot(spec: CompiledSpec) {
  const routes = Object.keys(spec.operations).map((key) => {
    const split = key.indexOf(' ');
    return { method: key.slice(0, split), path: key.slice(split + 1) };
  });
  return {
    spec,
    route: createRouter(spec),
    routes,
    hasFavicon: routes.some((r) => r.path === '/favicon.ico'),
  };
}

function preflight(req: IncomingMessage, res: ServerResponse) {
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS');
  const requested = req.headers['access-control-request-headers'];
  res.setHeader('Access-Control-Allow-Headers', requested || 'Content-Type, Authorization');
  res.setHeader('Vary', 'Access-Control-Request-Headers');
  req.resume();
  return send(res, 204);
}

export function createMockServer(
  initialSpec: CompiledSpec,
  store: IResourceStore,
  options: ServerOptions = {},
) {
  let active = snapshot(initialSpec);
  const cors = options.cors ?? true;
  let listeningSince = performance.now();
  const strict = options.strict ?? true;
  const fallback = options.fallback ?? true;
  async function handle(req: IncomingMessage, res: ServerResponse) {
    // Keep the same matcher and validators even if a reload occurs during an await.
    const { spec, route, routes, hasFavicon } = active;
    const method = req.method ?? 'GET';
    const url = req.url ?? '/';
    const boundary = url.indexOf('?');
    const path = boundary < 0 ? url : url.slice(0, boundary);
    if (cors) res.setHeader('Access-Control-Allow-Origin', '*');
    if (method === 'GET' && path === '/favicon.ico' && !hasFavicon) {
      req.resume();
      return send(res, 204);
    }
    const started = performance.now();
    let template = path;
    let failure: ContractViolation | undefined;
    res.once('close', () => {
      options.onRequestComplete?.({
        method,
        path: template,
        status: res.writableFinished ? res.statusCode : 499,
        durationMs: performance.now() - started,
        ...(failure ? { violation: failure } : {}),
      });
    });
    function violation(
      direction: ContractViolation['direction'],
      details: ValidationErrorDetail[],
    ) {
      const error: ContractViolation = {
        error: 'CONTRACT_VIOLATION',
        direction,
        path,
        method,
        details,
      };
      failure = error;
      return send(res, direction === 'inbound' ? 400 : 500, error);
    }
    try {
      if (cors && method === 'OPTIONS' && req.headers['access-control-request-method']) {
        return preflight(req, res);
      }
      if (method === 'GET' && path === '/__health') {
        req.resume();
        return send(res, 200, {
          status: 'ok',
          routes: routes.length,
          strict,
          uptimeSeconds: Math.floor((performance.now() - listeningSince) / 1000),
        });
      }
      if (method === 'GET' && path === '/' && !spec.operations['GET /']) {
        req.resume();
        return send(res, 200, { status: 'ok', routes });
      }
      // 1. Resolve the most specific path before inspecting its methods or body.
      const match = route(method, path);
      if ('template' in match) template = match.template;
      if ('status' in match) {
        if (cors && method === 'OPTIONS') return preflight(req, res);
        if (match.status === 405) res.setHeader('Allow', match.allow);
        req.resume();
        return send(res, match.status, {
          error: match.status === 404 ? 'NOT_FOUND' : 'METHOD_NOT_ALLOWED',
        });
      }
      // 2. Parse only bounded, complete UTF-8 JSON.
      const body = ['POST', 'PUT', 'PATCH'].includes(method) ? await readBody(req) : undefined;
      // Validate inputs and decode declared query scalars.
      const query = new URLSearchParams(boundary < 0 ? '' : url.slice(boundary + 1));
      const { details, decoded } = inbound(req, match, query, body, strict);
      if (details.length) return violation('inbound', details);
      // 4. Execute state operations before considering a synthetic response.
      let result: Result;
      try {
        result = await execute(spec, store, match, method, decoded, body, fallback);
      } catch (error) {
        if (!(error instanceof ConflictError)) throw error;
        result = { status: 409 };
      }
      // 5. Use the selected status to generate fallback or declared error content.
      const { status } = result;
      if (status === 204) return send(res, 204);
      const contract = responseFor(match.route, status);
      const schema = jsonSchema(contract?.content ?? {});
      if (strict && !contract && status < 400)
        return violation('outbound', [
          { location: 'body', field: '$', message: 'No declared success response' },
        ]);
      if (strict && contract && !schema && Object.keys(contract.content).length) {
        return violation('outbound', [
          { location: 'body', field: '$', message: 'No JSON response media type' },
        ]);
      }
      let payload = result.payload;
      if (result.mock || status >= 400) {
        if (schema) payload = generateMock(schema);
        else if (status >= 400) payload = { error: status === 409 ? 'CONFLICT' : 'NOT_FOUND' };
      }
      // 6. Never send a failing payload to the client.
      if (strict && schema) {
        const issues = validate(schema.validate, payload, 'body', '$');
        if (issues.length) return violation('outbound', issues);
      }
      // 7. Serialize only after validation.
      return send(res, status, contract && !schema ? undefined : payload);
    } catch (error) {
      if (res.destroyed || (req.destroyed && !req.complete)) return res;
      if (error instanceof InvalidInput) return violation('inbound', error.details);
      if (error instanceof URIError)
        return violation('inbound', [
          { location: 'path', field: '$', message: 'Invalid path encoding' },
        ]);
      if (error instanceof PayloadTooLarge) {
        res.setHeader('Connection', 'close');
        return send(res, 413, { error: 'PAYLOAD_TOO_LARGE' });
      }
      return send(res, 500, { error: 'INTERNAL_SERVER_ERROR' });
    }
  }
  const server = createServer((req, res) => {
    // Transport failures belong to this client, not the whole listener.
    req.on('error', () => res.destroy());
    res.on('error', () => req.destroy());
    void handle(req, res).catch((error: unknown) => {
      res.destroy();
      options.onError?.(error instanceof Error ? error : new Error(String(error)));
    });
  });
  const onServerError = (error: Error) => {
    if (options.onError) options.onError(error);
    else server.close();
  };
  return {
    replaceSpec(next: CompiledSpec) {
      active = snapshot(next);
    },
    async listen(port: number, host = '127.0.0.1') {
      server.listen(port, host);
      await once(server, 'listening');
      listeningSince = performance.now();
      server.on('error', onServerError);
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected a TCP address');
      return address;
    },
    address: () => server.address(),
    async close() {
      if (!server.listening) return;
      // Give active requests a bounded drain period, including incomplete uploads.
      const deadline = setTimeout(() => {
        server.closeAllConnections();
      }, 1500);
      deadline.unref();
      try {
        await new Promise<void>((resolve, reject) => {
          server.close((error) => {
            if (error) reject(error);
            else resolve();
          });
        });
      } finally {
        clearTimeout(deadline);
        server.off('error', onServerError);
      }
    },
  };
}
