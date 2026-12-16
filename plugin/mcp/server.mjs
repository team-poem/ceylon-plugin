#!/usr/bin/env node
// Zero-dependency stdio MCP server that publishes HTML screens to arachne boards.
import {chmod, mkdir, readFile, rename, writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {createInterface} from 'node:readline';

const SERVER_INFO = {name: 'arachne', version: '0.5.0'};
const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const SLUG = '^[a-z0-9][a-z0-9-]{0,63}$';
const DEFAULT_URL = 'https://arachne.168.107.37.12.sslip.io';
const CONFIG_PATH = join(homedir(), '.config', 'arachne', 'config.json');
// Read-only fallbacks for tokens saved under the platform's earlier names.
const LEGACY_CONFIG_PATHS = ['resvisa', 'ceylon', 'salon'].map(name => join(homedir(), '.config', name, 'config.json'));
const LEGACY_DEFAULT_URLS = ['https://resvisa.168.107.37.12.sslip.io', 'https://ceylon.168.107.37.12.sslip.io', 'https://salon.168.107.37.12.sslip.io'];
const SETUP_HINT = 'Run the arachne setup skill (/arachne:setup) to save a valid token.';

// Read on every call so a token saved mid-session takes effect without a restart.
// Each field resolves on its own: environment variable, then config file, then default.
async function loadConfig() {
  let file = {}, filePath = CONFIG_PATH;
  for (const path of [CONFIG_PATH, ...LEGACY_CONFIG_PATHS]) {
    try {
      file = JSON.parse(await readFile(path, 'utf8'));
      filePath = path;
      if (path !== CONFIG_PATH && LEGACY_DEFAULT_URLS.includes(file?.url)) delete file.url;
      break;
    } catch (error) {
      if (error.code !== 'ENOENT') throw new ToolError(`Could not read ${path}: ${error.message}. Fix or delete it, then ${SETUP_HINT}`);
    }
  }
  if (typeof file !== 'object' || file === null || Array.isArray(file)) throw new ToolError(`${filePath} must hold a JSON object like {"token": "..."}. Fix or delete it, then ${SETUP_HINT}`);
  const pick = (envNames, key, fallback) => {
    const envName = envNames.find(name => process.env[name]);
    if (envName) return [process.env[envName], `env ${envName}`];
    if (typeof file[key] === 'string' && file[key]) return [file[key], filePath];
    return [fallback, fallback ? 'default' : 'none'];
  };
  const [url, urlSource] = pick(['ARACHNE_URL', 'RESVISA_URL', 'CEYLON_URL', 'SALON_URL'], 'url', DEFAULT_URL);
  const [token, tokenSource] = pick(['ARACHNE_TOKEN', 'RESVISA_TOKEN', 'CEYLON_TOKEN', 'SALON_TOKEN'], 'token', '');
  return {url: url.replace(/\/+$/, ''), urlSource, token, tokenSource, file};
}

const tools = [
  {
    name: 'publish_screen',
    description: 'Publish or replace one self-contained HTML screen on a arachne board. Teammates see it live on the board canvas. Re-publishing the same board/screen id replaces it in place. Returns the board URL to give the user.',
    inputSchema: {
      type: 'object',
      properties: {
        board: {type: 'string', pattern: SLUG, description: 'Stable board id for this unit of work, e.g. "checkout-redesign".'},
        screen: {type: 'string', pattern: SLUG, description: 'Stable screen id within the board, e.g. "login". Reuse it to update the screen.'},
        title: {type: 'string', description: 'Human title shown above the frame.'},
        html: {type: 'string', description: 'Full self-contained HTML document (inline CSS/JS). Provide html or path.'},
        path: {type: 'string', description: 'Local HTML file to read instead of html. Absolute paths are safest.'},
        boardTitle: {type: 'string', description: 'Optional board title; sets or renames the board.'},
        width: {type: 'integer', minimum: 100, maximum: 8000, description: 'Frame width in px (default 1440).'},
        height: {type: 'integer', minimum: 100, maximum: 8000, description: 'Frame height in px (default 1024).'},
      },
      required: ['board', 'screen', 'title'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_boards',
    description: 'List arachne boards, newest first, with screen counts and authors.',
    inputSchema: {type: 'object', properties: {}, additionalProperties: false},
  },
  {
    name: 'get_board',
    description: 'Show one arachne board and its screens (ids, titles, sizes, versions).',
    inputSchema: {type: 'object', properties: {board: {type: 'string', pattern: SLUG}}, required: ['board'], additionalProperties: false},
  },
  {
    name: 'save_config',
    description: `Check a arachne publish token against the server and, if it is accepted, save it to ${CONFIG_PATH} (mode 600) so every later session can publish. Nothing is saved when the server rejects the token.`,
    inputSchema: {
      type: 'object',
      properties: {
        token: {type: 'string', minLength: 1, description: 'The personal token the user created on the arachne site at /tokens.html after signing in with Google.'},
        url: {type: 'string', description: `arachne base URL. Omit for the team server (${DEFAULT_URL}).`},
      },
      required: ['token'],
      additionalProperties: false,
    },
  },
];

class ToolError extends Error {}

const boardURL = (config, board) => `${config.url}/board.html?b=${encodeURIComponent(board)}`;

async function api(config, method, path, body) {
  const headers = {Accept: 'application/json'};
  if (config.token) headers.Authorization = `Bearer ${config.token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let response;
  try {
    response = await fetch(config.url + path, {method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30000)});
  } catch (error) {
    throw new ToolError(`Could not reach arachne at ${config.url} (URL from ${config.urlSource}): ${error.cause?.code ?? error.message}. Check the URL and that the server is running.`);
  }
  const text = await response.text();
  if (!response.ok) {
    let detail = text.trim();
    try { detail = JSON.parse(text).error ?? detail; } catch {}
    const credential = config.token ? `The token (${config.tokenSource}) was not accepted.` : 'No publish token is configured.';
    const hint = response.status === 401 ? ` ${credential} ${SETUP_HINT}`
      : response.status === 403 ? ` This token's owner does not have edit access to that board. Publish to a new board ID, which becomes theirs, or ask the board's owner to share it with them as 편집 (edit).`
      : response.status === 404 && method === 'GET' ? " The board does not exist or is not shared with this token's owner."
      : response.status === 413 ? ' HTML must be at most 2 MiB: inline fewer or smaller assets, or split the screen.' : '';
    throw new ToolError(`arachne ${method} ${path} failed: HTTP ${response.status} ${detail}.${hint}`);
  }
  return text ? JSON.parse(text) : null;
}

const id = (value, name) => {
  if (typeof value !== 'string' || !new RegExp(SLUG).test(value)) throw new ToolError(`${name} must be a lowercase slug matching ${SLUG}, got ${JSON.stringify(value)}.`);
  return value;
};

const handlers = {
  async publish_screen(args, config) {
    const board = id(args.board, 'board'), screen = id(args.screen, 'screen');
    if ((args.html === undefined) === (args.path === undefined)) throw new ToolError('Provide exactly one of html or path.');
    let html = args.html;
    if (args.path !== undefined) {
      const file = resolve(String(args.path));
      try { html = await readFile(file, 'utf8'); } catch (error) { throw new ToolError(`Could not read ${file}: ${error.code ?? error.message}.`); }
    }
    const body = {title: args.title, html};
    for (const key of ['boardTitle', 'width', 'height']) if (args[key] !== undefined) body[key] = args[key];
    const meta = await api(config, 'PUT', `/api/boards/${board}/screens/${screen}`, body);
    const url = boardURL(config, board);
    return `Published "${meta.title}" as ${board}/${screen} v${meta.version} (${meta.width}x${meta.height}, author ${meta.author}).\nBoard: ${url}\nThis screen: ${url}&s=${encodeURIComponent(screen)}`;
  },
  async list_boards(args, config) {
    const boards = await api(config, 'GET', '/api/boards');
    const header = `arachne ${config.url}, token from ${config.tokenSource}${config.token ? ' (accepted)' : ': publishing will fail until setup'}.`;
    if (!boards.length) return `${header}\nNo boards yet.`;
    return [header, ...boards.map(b => `- ${b.id} "${b.title}": ${b.screenCount} screen(s), updated ${b.updatedAt} by ${b.authors.join(', ')}\n  ${boardURL(config, b.id)}`)].join('\n');
  },
  async get_board(args, config) {
    const board = await api(config, 'GET', `/api/boards/${id(args.board, 'board')}`);
    const lines = board.screens.map(s => `- ${s.screenId} "${s.title}" ${s.width}x${s.height} v${s.version} by ${s.author} at ${s.updatedAt}`);
    return `Board ${board.id} "${board.title}"\n${boardURL(config, board.id)}\n${lines.join('\n')}`;
  },
  async save_config(args, config) {
    const token = typeof args.token === 'string' ? args.token.trim() : '';
    if (!token) throw new ToolError('token is required.');
    const saved = {...config.file, token};
    if (args.url !== undefined) saved.url = String(args.url).replace(/\/+$/, '');
    const url = config.urlSource.startsWith('env') ? config.url : (saved.url || DEFAULT_URL);
    const boards = await api({...config, url, token, tokenSource: 'entered for setup'}, 'GET', '/api/boards');
    await mkdir(dirname(CONFIG_PATH), {recursive: true, mode: 0o700});
    const temp = `${CONFIG_PATH}.${process.pid}.tmp`;
    await writeFile(temp, JSON.stringify(saved, null, 2) + '\n', {mode: 0o600});
    await chmod(temp, 0o600);
    await rename(temp, CONFIG_PATH);
    const shadowed = config.tokenSource.startsWith('env') ? ` Warning: ${config.tokenSource.slice(4)} is set in this environment and overrides the saved token; unset it to use the file.` : '';
    return `Token accepted by ${url} and saved to ${CONFIG_PATH} (mode 600). ${boards.length} board(s) visible.${shadowed}`;
  },
};

async function handle(message) {
  switch (message.method) {
    case 'initialize': {
      const requested = message.params?.protocolVersion;
      return {protocolVersion: PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0], capabilities: {tools: {listChanged: false}}, serverInfo: SERVER_INFO,
        instructions: 'Publish every web screen you create or change with publish_screen, using stable board and screen ids, then share the returned board URL.'};
    }
    case 'ping': return {};
    case 'tools/list': return {tools};
    case 'tools/call': {
      const handler = Object.hasOwn(handlers, message.params?.name) ? handlers[message.params.name] : null;
      if (!handler) throw Object.assign(new Error(`Unknown tool: ${message.params?.name}`), {code: -32602});
      try {
        return {content: [{type: 'text', text: await handler(message.params.arguments ?? {}, await loadConfig())}]};
      } catch (error) {
        if (!(error instanceof ToolError)) throw error;
        return {content: [{type: 'text', text: error.message}], isError: true};
      }
    }
    default: throw Object.assign(new Error(`Method not found: ${message.method}`), {code: -32601});
  }
}

const send = message => process.stdout.write(JSON.stringify({jsonrpc: '2.0', ...message}) + '\n');

createInterface({input: process.stdin}).on('line', async line => {
  if (!line.trim()) return;
  let message;
  try { message = JSON.parse(line); } catch { send({id: null, error: {code: -32700, message: 'Parse error'}}); return; }
  const isRequest = message.id !== undefined && message.id !== null;
  if (!isRequest) return; // notifications (notifications/initialized, cancelled) need no reply
  try {
    send({id: message.id, result: await handle(message)});
  } catch (error) {
    send({id: message.id, error: {code: error.code ?? -32603, message: error.message}});
  }
});
