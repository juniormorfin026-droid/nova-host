/**
 * Blender Web Studio remote MCP server for Cloudflare Workers.
 *
 * The public Worker handles MCP over Streamable HTTP. A singleton Durable
 * Object holds the authenticated browser WebSocket and relays allow-listed
 * scene commands to the currently open Studio tab.
 *
 * Runtime dependencies: none. Node.js is not needed on the user's device.
 */

const SERVER_INFO = { name: 'blender-web-studio-mcp', version: '2.0.0' };
const CURRENT_PROTOCOL = '2026-07-28';
const LEGACY_PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26'];
const ALL_PROTOCOLS = [CURRENT_PROTOCOL, ...LEGACY_PROTOCOLS];
const COMMAND_TIMEOUT_MS = 25000;
const MAX_REQUEST_BYTES = 1024 * 1024;

const TOOLS = [
  {
    name: 'studio_get_status',
    title: 'Get Studio Status',
    description: 'Read the open Blender Web Studio status, active object, render engine, viewport mode, current frame and object count. Read-only.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
  },
  {
    name: 'studio_list_objects',
    title: 'List Scene Objects',
    description: 'List objects in the currently open Studio scene, including IDs, types, transforms, visibility and material properties. Read-only.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
  },
  {
    name: 'studio_select_object',
    title: 'Select Scene Object',
    description: 'Select an existing scene object by its numeric object ID.',
    inputSchema: { type: 'object', properties: { object_id: { type: 'integer', minimum: 1 } }, required: ['object_id'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
  },
  {
    name: 'studio_create_object',
    title: 'Create Scene Object',
    description: 'Create a primitive mesh in the open Studio. Supported types: CUBE, SPHERE, ICOSPHERE, PLANE, CYLINDER, CONE, TORUS, GRID, CIRCLE.',
    inputSchema: { type: 'object', properties: { type: { type: 'string', enum: ['CUBE', 'SPHERE', 'ICOSPHERE', 'PLANE', 'CYLINDER', 'CONE', 'TORUS', 'GRID', 'CIRCLE'] }, name: { type: 'string', minLength: 1, maxLength: 80 } }, required: ['type'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
  },
  {
    name: 'studio_transform_object',
    title: 'Transform Scene Object',
    description: 'Set an object location, rotation in degrees and/or scale. Omitted values remain unchanged. Use IDs from studio_list_objects.',
    inputSchema: { type: 'object', properties: { object_id: { type: 'integer', minimum: 1 }, location: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 }, rotation_degrees: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 }, scale: { type: 'array', items: { type: 'number', exclusiveMinimum: 0 }, minItems: 3, maxItems: 3 } }, required: ['object_id'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
  },
  {
    name: 'studio_set_material',
    title: 'Set Object Material',
    description: 'Set an object base color (#RRGGBB) and/or metallic, roughness or emission values from 0 to 1.',
    inputSchema: { type: 'object', properties: { object_id: { type: 'integer', minimum: 1 }, color: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' }, metallic: { type: 'number', minimum: 0, maximum: 1 }, roughness: { type: 'number', minimum: 0, maximum: 1 }, emission: { type: 'number', minimum: 0, maximum: 1 } }, required: ['object_id'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
  },
  {
    name: 'studio_rename_object',
    title: 'Rename Scene Object',
    description: 'Rename an existing object by numeric object ID.',
    inputSchema: { type: 'object', properties: { object_id: { type: 'integer', minimum: 1 }, name: { type: 'string', minLength: 1, maxLength: 80 } }, required: ['object_id', 'name'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
  },
  {
    name: 'studio_set_visibility',
    title: 'Set Object Visibility',
    description: 'Show or hide an existing object in the Studio viewport.',
    inputSchema: { type: 'object', properties: { object_id: { type: 'integer', minimum: 1 }, visible: { type: 'boolean' } }, required: ['object_id', 'visible'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
  },
  {
    name: 'studio_set_frame',
    title: 'Set Timeline Frame',
    description: 'Move the Studio timeline to a frame from 1 through 250.',
    inputSchema: { type: 'object', properties: { frame: { type: 'integer', minimum: 1, maximum: 250 } }, required: ['frame'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
  },
  {
    name: 'studio_set_viewport_mode',
    title: 'Set Viewport Shading',
    description: 'Set viewport shading to SOLID, WIRE, MATERIAL or RENDERED.',
    inputSchema: { type: 'object', properties: { mode: { type: 'string', enum: ['SOLID', 'WIRE', 'MATERIAL', 'RENDERED'] } }, required: ['mode'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
  },
  {
    name: 'studio_duplicate_object',
    title: 'Duplicate Scene Object',
    description: 'Duplicate an existing object by numeric object ID.',
    inputSchema: { type: 'object', properties: { object_id: { type: 'integer', minimum: 1 } }, required: ['object_id'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
  }
];

const TOOL_ACTIONS = Object.freeze({
  studio_get_status: 'get_status',
  studio_list_objects: 'list_objects',
  studio_select_object: 'select_object',
  studio_create_object: 'create_object',
  studio_transform_object: 'transform_object',
  studio_set_material: 'set_material',
  studio_rename_object: 'rename_object',
  studio_set_visibility: 'set_visibility',
  studio_set_frame: 'set_frame',
  studio_set_viewport_mode: 'set_viewport_mode',
  studio_duplicate_object: 'duplicate_object'
});

function jsonResponse(payload, status = 200, headers = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers }
  });
}

function rpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function rpcError(id, code, message, data) {
  const error = { code, message };
  if (data !== undefined) error.data = data;
  return { jsonrpc: '2.0', id, error };
}

function safeEqual(a, b) {
  const left = new TextEncoder().encode(String(a ?? ''));
  const right = new TextEncoder().encode(String(b ?? ''));
  if (!left.length || left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left[i] ^ right[i];
  return diff === 0;
}

function validateArgs(name, raw) {
  const args = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const fail = (message) => { throw new Error(message); };
  const only = (allowed) => {
    for (const key of Object.keys(args)) if (!allowed.includes(key)) fail(`Unsupported argument: ${key}`);
  };
  const objectId = () => {
    if (!Number.isSafeInteger(args.object_id) || args.object_id < 1) fail('object_id must be a positive integer.');
  };
  const vec = (key, positive = false) => {
    if (args[key] === undefined) return;
    if (!Array.isArray(args[key]) || args[key].length !== 3 || !args[key].every(Number.isFinite)) fail(`${key} must contain exactly three finite numbers.`);
    if (positive && args[key].some((n) => n <= 0 || n > 10000)) fail('Scale values must be greater than zero and no larger than 10000.');
  };

  switch (name) {
    case 'studio_get_status':
    case 'studio_list_objects':
      only([]); return {};
    case 'studio_select_object':
    case 'studio_duplicate_object':
      only(['object_id']); objectId(); return { object_id: args.object_id };
    case 'studio_create_object': {
      only(['type', 'name']);
      const types = ['CUBE', 'SPHERE', 'ICOSPHERE', 'PLANE', 'CYLINDER', 'CONE', 'TORUS', 'GRID', 'CIRCLE'];
      if (!types.includes(args.type)) fail(`type must be one of: ${types.join(', ')}.`);
      const result = { type: args.type };
      if (args.name !== undefined) {
        if (typeof args.name !== 'string' || !args.name.trim() || args.name.trim().length > 80) fail('name must be 1 to 80 characters.');
        result.name = args.name.trim();
      }
      return result;
    }
    case 'studio_transform_object': {
      only(['object_id', 'location', 'rotation_degrees', 'scale']); objectId();
      vec('location'); vec('rotation_degrees'); vec('scale', true);
      if (!['location', 'rotation_degrees', 'scale'].some((key) => args[key] !== undefined)) fail('Provide location, rotation_degrees, or scale.');
      const result = { object_id: args.object_id };
      for (const key of ['location', 'rotation_degrees', 'scale']) if (args[key] !== undefined) result[key] = args[key].map(Number);
      return result;
    }
    case 'studio_set_material': {
      only(['object_id', 'color', 'metallic', 'roughness', 'emission']); objectId();
      const keys = ['color', 'metallic', 'roughness', 'emission'];
      if (!keys.some((key) => args[key] !== undefined)) fail('Provide color, metallic, roughness, or emission.');
      const result = { object_id: args.object_id };
      if (args.color !== undefined) {
        if (typeof args.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(args.color)) fail('color must look like #cc3344.');
        result.color = args.color;
      }
      for (const key of ['metallic', 'roughness', 'emission']) if (args[key] !== undefined) {
        if (typeof args[key] !== 'number' || !Number.isFinite(args[key]) || args[key] < 0 || args[key] > 1) fail(`${key} must be from 0 to 1.`);
        result[key] = args[key];
      }
      return result;
    }
    case 'studio_rename_object': {
      only(['object_id', 'name']); objectId();
      if (typeof args.name !== 'string' || !args.name.trim() || args.name.trim().length > 80) fail('name must be 1 to 80 characters.');
      return { object_id: args.object_id, name: args.name.trim() };
    }
    case 'studio_set_visibility':
      only(['object_id', 'visible']); objectId();
      if (typeof args.visible !== 'boolean') fail('visible must be true or false.');
      return { object_id: args.object_id, visible: args.visible };
    case 'studio_set_frame':
      only(['frame']);
      if (!Number.isInteger(args.frame) || args.frame < 1 || args.frame > 250) fail('frame must be an integer from 1 to 250.');
      return { frame: args.frame };
    case 'studio_set_viewport_mode':
      only(['mode']);
      if (!['SOLID', 'WIRE', 'MATERIAL', 'RENDERED'].includes(args.mode)) fail('mode must be SOLID, WIRE, MATERIAL, or RENDERED.');
      return { mode: args.mode };
    default:
      fail(`Unknown Studio tool: ${name}`);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!['/mcp', '/studio', '/healthz'].includes(url.pathname)) {
      return jsonResponse({ error: 'Not found' }, 404);
    }
    if (!env.STUDIO_ROOM) return jsonResponse({ error: 'Durable Object binding STUDIO_ROOM is missing.' }, 500);
    const id = env.STUDIO_ROOM.idFromName('blender-web-studio-primary');
    return env.STUDIO_ROOM.get(id).fetch(request);
  }
};

export class StudioRoom {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.pending = new Map();
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/studio') return this.handleStudioSocket(request);
    if (url.pathname === '/healthz') {
      return jsonResponse({
        ok: true,
        service: SERVER_INFO.name,
        transport: 'Streamable HTTP',
        mcpEndpoint: '/mcp',
        studioConnected: this.getStudioSocket() !== null
      });
    }
    if (url.pathname === '/mcp') return this.handleMcp(request);
    return jsonResponse({ error: 'Not found' }, 404);
  }

  async handleStudioSocket(request) {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('WebSocket upgrade required.', { status: 426, headers: { 'Upgrade': 'websocket' } });
    }
    if (!this.env.STUDIO_PAIR_TOKEN || this.env.STUDIO_PAIR_TOKEN.length < 32) {
      return new Response('Server setup incomplete: add STUDIO_PAIR_TOKEN as a Worker secret.', { status: 503 });
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server, ['studio']);
    server.serializeAttachment({ authenticated: false, connectedAt: Date.now() });
    return new Response(null, { status: 101, webSocket: client });
  }

  getStudioSocket() {
    const sockets = this.ctx.getWebSockets('studio');
    for (let i = sockets.length - 1; i >= 0; i--) {
      const ws = sockets[i];
      try {
        const auth = ws.deserializeAttachment();
        if (auth?.authenticated && ws.readyState === 1) return ws;
      } catch { /* ignore a stale socket */ }
    }
    return null;
  }

  webSocketMessage(ws, rawMessage) {
    let message;
    try {
      const raw = typeof rawMessage === 'string' ? rawMessage : new TextDecoder().decode(rawMessage);
      message = JSON.parse(raw);
    } catch {
      try { ws.close(1003, 'JSON messages only'); } catch {}
      return;
    }

    let attachment = {};
    try { attachment = ws.deserializeAttachment() || {}; } catch {}

    if (!attachment.authenticated) {
      if (message?.type !== 'auth' || !safeEqual(message.token, this.env.STUDIO_PAIR_TOKEN)) {
        try { ws.close(1008, 'Invalid Studio pairing key'); } catch {}
        return;
      }
      for (const oldSocket of this.ctx.getWebSockets('studio')) {
        if (oldSocket !== ws) {
          try { oldSocket.close(1000, 'A new Studio tab connected'); } catch {}
        }
      }
      ws.serializeAttachment({ authenticated: true, connectedAt: Date.now() });
      try { ws.send(JSON.stringify({ type: 'auth_ok', message: 'Blender Web Studio connected.' })); } catch {}
      return;
    }

    if (message?.type === 'result' && typeof message.id === 'string') {
      const task = this.pending.get(message.id);
      if (!task) return;
      clearTimeout(task.timer);
      this.pending.delete(message.id);
      if (message.ok) task.resolve(message.data);
      else task.reject(new Error(String(message.error || 'Studio action failed.')));
    }
  }

  webSocketClose(ws) {
    // A replacement Studio tab may already be connected. Only fail pending
    // commands when the last authenticated tab has actually gone away.
    if (this.getStudioSocket()) return;
    for (const [id, task] of this.pending) {
      clearTimeout(task.timer);
      task.reject(new Error('The Blender Web Studio tab disconnected during a command.'));
      this.pending.delete(id);
    }
  }

  async sendStudioCommand(action, args = {}) {
    const studio = this.getStudioSocket();
    if (!studio) throw new Error('Blender Web Studio is not connected. Open the GitHub Pages Studio tab, open MCP settings, and connect it to this Worker.');
    const id = crypto.randomUUID();
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Studio did not answer ${action} within ${COMMAND_TIMEOUT_MS / 1000} seconds.`));
      }, COMMAND_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      try {
        studio.send(JSON.stringify({ type: 'command', id, action, args }));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  async handleMcp(request) {
    if (request.method !== 'POST') {
      return jsonResponse({ error: 'MCP uses POST requests. Connect with an MCP client to /mcp.' }, 405, { Allow: 'POST' });
    }
    const match = /^Bearer\s+(.+)$/i.exec(request.headers.get('Authorization') || '');
    if (!this.env.MCP_BEARER_TOKEN || !safeEqual(match?.[1], this.env.MCP_BEARER_TOKEN)) {
      return jsonResponse({ error: 'Unauthorized. Use the MCP_BEARER_TOKEN as a Bearer API key.' }, 401, { 'WWW-Authenticate': 'Bearer' });
    }

    const raw = await request.text();
    if (raw.length > MAX_REQUEST_BYTES) return jsonResponse({ error: 'Request is too large.' }, 413);
    let body;
    try { body = JSON.parse(raw); }
    catch { return jsonResponse(rpcError(null, -32700, 'Parse error.'), 400); }

    if (Array.isArray(body)) return jsonResponse(rpcError(null, -32600, 'JSON-RPC batch requests are not supported.'), 400);
    if (!body || body.jsonrpc !== '2.0' || typeof body.method !== 'string' || !Object.prototype.hasOwnProperty.call(body, 'id') && !body.method.startsWith('notifications/')) {
      return jsonResponse(rpcError(body?.id ?? null, -32600, 'Invalid JSON-RPC request.'), 400);
    }

    const id = body.id;
    const method = body.method;
    const params = body.params && typeof body.params === 'object' ? body.params : {};
    const modernVersion = params?._meta?.['io.modelcontextprotocol/protocolVersion'] || request.headers.get('MCP-Protocol-Version');
    const modern = modernVersion === CURRENT_PROTOCOL;
    const responseHeaders = modern ? { 'MCP-Protocol-Version': CURRENT_PROTOCOL } : {};

    if (modern) {
      const routedMethod = request.headers.get('Mcp-Method');
      const routedName = request.headers.get('Mcp-Name');
      if (routedMethod && routedMethod !== method) {
        return jsonResponse(rpcError(id, -32600, 'Mcp-Method header does not match the JSON-RPC method.'), 400, responseHeaders);
      }
      if (method === 'tools/call' && routedName && routedName !== params.name) {
        return jsonResponse(rpcError(id, -32600, 'Mcp-Name header does not match params.name.'), 400, responseHeaders);
      }
    }

    if (modernVersion && !ALL_PROTOCOLS.includes(modernVersion)) {
      return jsonResponse(rpcError(id, -32000, 'Unsupported protocol version.', { supportedVersions: ALL_PROTOCOLS }), 400, responseHeaders);
    }

    if (method.startsWith('notifications/')) return new Response(null, { status: 202, headers: responseHeaders });
    if (method === 'ping') return jsonResponse(rpcResult(id, modern ? { resultType: 'complete' } : {}), 200, responseHeaders);

    if (method === 'server/discover') {
      return jsonResponse(rpcResult(id, {
        resultType: 'complete',
        supportedVersions: ALL_PROTOCOLS,
        capabilities: { tools: { listChanged: false } },
        _meta: { 'io.modelcontextprotocol/serverInfo': SERVER_INFO },
        instructions: 'These tools control the currently connected Blender Web Studio browser tab. Keep that tab open and connected. Read the scene before editing; tool calls can change the open project. There is no arbitrary code execution, filesystem access, or delete-object tool.',
        ttlMs: 3600000,
        cacheScope: 'private'
      }), 200, responseHeaders);
    }

    if (method === 'initialize') {
      const requested = params.protocolVersion;
      const negotiated = LEGACY_PROTOCOLS.includes(requested) ? requested : '2025-11-25';
      return jsonResponse(rpcResult(id, {
        protocolVersion: negotiated,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: 'Controls the currently connected Blender Web Studio tab. Scene-changing calls modify the open project. No arbitrary code execution or file access is exposed.'
      }));
    }

    if (method === 'tools/list') {
      const result = modern
        ? { resultType: 'complete', tools: TOOLS, ttlMs: 300000, cacheScope: 'private' }
        : { tools: TOOLS };
      return jsonResponse(rpcResult(id, result), 200, responseHeaders);
    }

    if (method === 'tools/call') {
      const toolName = params.name;
      if (typeof toolName !== 'string' || !TOOL_ACTIONS[toolName]) {
        return jsonResponse(rpcError(id, -32602, `Unknown tool: ${String(toolName)}`), 200, responseHeaders);
      }
      let args;
      try { args = validateArgs(toolName, params.arguments || {}); }
      catch (error) { return this.toolErrorResponse(id, error.message, modern, responseHeaders); }
      try {
        const value = await this.sendStudioCommand(TOOL_ACTIONS[toolName], args);
        const result = {
          content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
          structuredContent: value,
          isError: false
        };
        if (modern) result.resultType = 'complete';
        return jsonResponse(rpcResult(id, result), 200, responseHeaders);
      } catch (error) {
        return this.toolErrorResponse(id, error?.message || 'Studio command failed.', modern, responseHeaders);
      }
    }

    return jsonResponse(rpcError(id, -32601, `Method not found: ${method}`), 200, responseHeaders);
  }

  toolErrorResponse(id, message, modern, headers = {}) {
    const result = { content: [{ type: 'text', text: String(message) }], isError: true };
    if (modern) result.resultType = 'complete';
    return jsonResponse(rpcResult(id, result), 200, headers);
  }
}
