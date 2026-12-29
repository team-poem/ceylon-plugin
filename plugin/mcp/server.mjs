#!/usr/bin/env node
// Zero-dependency stdio MCP server that publishes HTML screens and Excalidraw drawings to ceylon.
import {DrawingError, readDrawing} from './drawing.mjs';
import {chmod, mkdir, readFile, rename, stat, writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {dirname, isAbsolute, join, resolve} from 'node:path';
import {createInterface} from 'node:readline';

const SERVER_INFO = {name: 'ceylon', version: '0.10.0'};
const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const SLUG = '^[a-z0-9][a-z0-9-]{0,63}$';
const DEFAULT_URL = 'https://ceylon.168.107.37.12.sslip.io';
const CONFIG_PATH = join(homedir(), '.config', 'ceylon', 'config.json');
// Read-only fallbacks for tokens saved under the platform's earlier names.
const LEGACY_CONFIG_PATHS = ['resvisa', 'arachne', 'salon'].map(name => join(homedir(), '.config', name, 'config.json'));
const LEGACY_DEFAULT_URLS = ['https://resvisa.168.107.37.12.sslip.io', 'https://arachne.168.107.37.12.sslip.io', 'https://salon.168.107.37.12.sslip.io'];
const SETUP_HINT = 'Run the ceylon setup skill (/ceylon:setup) to save a valid token.';

// Read on every call so a token saved mid-session takes effect without a restart.
// Each field resolves on its own: environment variable, then config file, then default.
async function loadConfig() {
  // The newest file wins: a teammate may still hold a ~/.config/ceylon from the first
  // Ceylon era next to the arachne one they use now.
  let file = {}, filePath = CONFIG_PATH, newest = -1;
  for (const path of [CONFIG_PATH, ...LEGACY_CONFIG_PATHS]) {
    try {
      const {mtimeMs} = await stat(path);
      if (mtimeMs <= newest) continue;
      file = JSON.parse(await readFile(path, 'utf8'));
      filePath = path, newest = mtimeMs;
    } catch (error) {
      if (error.code !== 'ENOENT') throw new ToolError(`Could not read ${path}: ${error.message}. Fix or delete it, then ${SETUP_HINT}`);
    }
  }
  if (LEGACY_DEFAULT_URLS.includes(file?.url)) delete file.url;
  if (typeof file !== 'object' || file === null || Array.isArray(file)) throw new ToolError(`${filePath} must hold a JSON object like {"token": "..."}. Fix or delete it, then ${SETUP_HINT}`);
  const pick = (envNames, key, fallback) => {
    const envName = envNames.find(name => process.env[name]);
    if (envName) return [process.env[envName], `env ${envName}`];
    if (typeof file[key] === 'string' && file[key]) return [file[key], filePath];
    return [fallback, fallback ? 'default' : 'none'];
  };
  const [url, urlSource] = pick(['CEYLON_URL', 'RESVISA_URL', 'ARACHNE_URL', 'SALON_URL'], 'url', DEFAULT_URL);
  const [token, tokenSource] = pick(['CEYLON_TOKEN', 'RESVISA_TOKEN', 'ARACHNE_TOKEN', 'SALON_TOKEN'], 'token', '');
  return {url: url.replace(/\/+$/, ''), urlSource, token, tokenSource, file};
}

// Where a screen goes on its board. The server owns order and numbers (01, 03, 03-1).
const PLACE = {
  type: 'object',
  description: 'Where the screen goes: exactly one of {"after": screenId}, {"before": screenId}, {"row": "new"} or {"at": "end"}. Required for a new screen id; on an existing id it moves the screen.',
  properties: {
    after: {type: 'string', pattern: SLUG, description: 'Put it right after this screen, in its row.'},
    before: {type: 'string', pattern: SLUG, description: 'Put it right before this screen, in its row.'},
    row: {type: 'string', enum: ['new'], description: 'Start a new row below every screen.'},
    at: {type: 'string', enum: ['end'], description: 'After the last screen of the last row.'},
  },
  additionalProperties: false,
  minProperties: 1,
  maxProperties: 1,
};
const SUB = {type: 'boolean', description: 'true for a sub-screen numbered under the main screen before it, like 03-1; false for a main screen.'};

const tools = [
  {
    name: 'publish_screen',
    description: 'Publish or replace one self-contained HTML screen on a ceylon board. Teammates see it live on the board canvas. Re-publishing the same board/screen id replaces it in place. A new screen id needs place; check get_board first and reuse an id to change a screen that exists. Numbers come from position and sub, so never type one into the title. Returns the board URL to give the user.',
    inputSchema: {
      type: 'object',
      properties: {
        board: {type: 'string', pattern: SLUG, description: 'Stable board id for this unit of work, e.g. "checkout-redesign".'},
        screen: {type: 'string', pattern: SLUG, description: 'Stable screen id within the board, e.g. "login". Reuse it to update the screen.'},
        title: {type: 'string', description: 'Human title shown above the frame, without a number: the board shows "03-1 · title" from the screen\'s place.'},
        html: {type: 'string', description: 'Full self-contained HTML document (inline CSS/JS). Provide html or path.'},
        path: {type: 'string', description: 'Local HTML file to read instead of html. Absolute paths are safest.'},
        boardTitle: {type: 'string', description: 'Optional board title; sets or renames the board.'},
        width: {type: 'integer', minimum: 100, maximum: 8000, description: 'Frame width in px (default 1440).'},
        height: {type: 'integer', minimum: 100, maximum: 8000, description: 'Frame height in px (default 1024).'},
        place: PLACE,
        sub: SUB,
      },
      required: ['board', 'screen', 'title'],
      additionalProperties: false,
    },
  },
  {
    name: 'move_screen',
    description: 'Reorder, re-mark or rename a screen that is on the board, without its HTML: "03-3이랑 03-2 순서 바꿔", "맨 마지막에 둬", "이건 03의 하위 화면". The server moves the frame on the canvas and renumbers every screen. Returns the board order.',
    inputSchema: {
      type: 'object',
      properties: {
        board: {type: 'string', pattern: SLUG},
        screen: {type: 'string', pattern: SLUG},
        place: PLACE,
        sub: SUB,
        title: {type: 'string', description: 'New title, without a number.'},
      },
      required: ['board', 'screen'],
      additionalProperties: false,
    },
  },
  {
    name: 'delete_screen',
    description: 'Delete a screen from a board. The frames after it close the gap and the numbers after it drop by one. Returns the board order.',
    inputSchema: {
      type: 'object',
      properties: {board: {type: 'string', pattern: SLUG}, screen: {type: 'string', pattern: SLUG}},
      required: ['board', 'screen'],
      additionalProperties: false,
    },
  },
  {
    name: 'publish_drawing',
    description: 'Publish or replace an Excalidraw drawing on ceylon from a local .excalidraw, .excalidraw.md (Obsidian) or .excalidraw.json file. Open viewers update live. Re-publishing the same drawing id after the file changes replaces it in place. Images pasted in Obsidian are found in the drawing\'s vault. Returns the drawing URL to give the user.',
    inputSchema: {
      type: 'object',
      properties: {
        drawing: {type: 'string', pattern: SLUG, description: 'Stable drawing id, e.g. "petra-brainstorm". Reuse it to update the drawing.'},
        path: {type: 'string', description: 'Local drawing file. Absolute paths are safest.'},
        title: {type: 'string', description: 'Optional title; defaults to the file name without its extension.'},
      },
      required: ['drawing', 'path'],
      additionalProperties: false,
    },
  },
  {
    name: 'read_screen',
    description: 'Download the live HTML of a screen that is on a board into a local file, to change an existing screen: "9번 화면 버튼 고쳐", "이 문서 바뀐 거 반영해". Edit that file, then publish it with publish_screen by path under the same screen id and title. Refuses to replace a local file that holds different, unpublished HTML unless overwrite is true. Returns the file path and the screen\'s number, title, size and version.',
    inputSchema: {
      type: 'object',
      properties: {
        board: {type: 'string', pattern: SLUG},
        screen: {type: 'string', pattern: SLUG, description: 'Screen id; get_board lists "number screenId title" to find it from a number like 17.'},
        path: {type: 'string', description: 'Absolute path of the local file to write, normally <your working directory>/.ceylon/<board>/<screen>.html, the file the mode skill edits.'},
        overwrite: {type: 'boolean', description: 'Replace a local file whose HTML differs from the board. Only when the user agrees to drop those local edits.'},
      },
      required: ['board', 'screen', 'path'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_boards',
    description: 'List ceylon boards, newest first, with screen counts and authors.',
    inputSchema: {type: 'object', properties: {}, additionalProperties: false},
  },
  {
    name: 'get_board',
    description: 'Show one ceylon board and its screens in board order, one per line as "number screenId title", with size and version.',
    inputSchema: {type: 'object', properties: {board: {type: 'string', pattern: SLUG}}, required: ['board'], additionalProperties: false},
  },
  {
    name: 'save_config',
    description: `Check a ceylon publish token against the server and, if it is accepted, save it to ${CONFIG_PATH} (mode 600) so every later session can publish. Nothing is saved when the server rejects the token.`,
    inputSchema: {
      type: 'object',
      properties: {
        token: {type: 'string', minLength: 1, description: 'The personal token the user created on the ceylon site at /tokens.html after signing in with Google.'},
        url: {type: 'string', description: `ceylon base URL. Omit for the team server (${DEFAULT_URL}).`},
      },
      required: ['token'],
      additionalProperties: false,
    },
  },
];

class ToolError extends Error {}

const UPDATE_COMMAND = 'claude plugin marketplace update team-poem && claude plugin update ceylon@team-poem';
let newerPlugin = '';

const olderThan = (a, b) => {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < y.length; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0);
  return false;
};

const updateNotice = text => !newerPlugin || text.includes(UPDATE_COMMAND) ? text
  : `${text}\n\nThis ceylon plugin (${SERVER_INFO.version}) is out of date; the server expects ${newerPlugin}. Tell the user, in their language: "ceylon 플러그인을 ${newerPlugin}로 업데이트해 주세요. 터미널에서 \`${UPDATE_COMMAND}\` 를 실행하고 Claude Code를 다시 시작하면 됩니다."`;

const boardURL = (config, board) => `${config.url}/?board=${encodeURIComponent(board)}`;

async function api(config, method, path, body, extra = {}, raw = false) {
  const headers = {Accept: raw ? 'text/html' : 'application/json', 'X-Ceylon-Plugin': SERVER_INFO.version, ...extra};
  if (config.token) headers.Authorization = `Bearer ${config.token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let response;
  try {
    response = await fetch(config.url + path, {method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30000)});
  } catch (error) {
    throw new ToolError(`Could not reach ceylon at ${config.url} (URL from ${config.urlSource}): ${error.cause?.code ?? error.message}. Check the URL and that the server is running.`);
  }
  const latest = response.headers.get('X-Ceylon-Plugin-Latest');
  if (latest && olderThan(SERVER_INFO.version, latest)) newerPlugin = latest;
  const text = await response.text();
  if (!response.ok) {
    let detail = text.trim();
    try { detail = JSON.parse(text).error ?? detail; } catch {}
    const credential = config.token ? `The token (${config.tokenSource}) was not accepted.` : 'No publish token is configured.';
    const hint = response.status === 401 ? ` ${credential} ${SETUP_HINT}`
      : response.status === 403 ? ` This token's owner does not have edit access to it. Publish to a new ID, which becomes theirs, or ask its owner to share it with them as 편집 (edit).`
      : response.status === 404 && method === 'GET' ? " It does not exist or is not shared with this token's owner."
      : response.status === 413 ? ' The upload is too large: HTML must be at most 2 MiB, a drawing with its images 16 MiB.'
      : response.status === 400 && /unknown field "(place|sub)"/.test(detail) ? ' This ceylon server is older than screen placement; publish without place and sub.'
      : response.status === 405 || (response.status === 404 && method === 'PATCH') ? ' This ceylon server is older than move_screen.' : '';
    throw Object.assign(new ToolError(`ceylon ${method} ${path} failed: HTTP ${response.status} ${detail}.${hint}`), {status: response.status});
  }
  if (raw) return text;
  return text ? JSON.parse(text) : null;
}

// One screen per line in board order, "number screenId title" first, so an
// agent finds "17번" and the id to republish or move.
const screenLines = board => board.screens.length
  ? board.screens.map(s => `${s.number ?? '-'} ${s.screenId} ${s.title}  (${s.width}x${s.height} v${s.version} by ${s.author} at ${s.updatedAt})`).join('\n')
  : 'No screens yet.';
const order = async (config, board) => `Screens in order (number screenId title):\n${screenLines(await api(config, 'GET', `/api/boards/${board}`))}`;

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
    for (const key of ['boardTitle', 'width', 'height', 'place', 'sub']) if (args[key] !== undefined) body[key] = args[key];
    const meta = await api(config, 'PUT', `/api/boards/${board}/screens/${screen}`, body);
    const url = boardURL(config, board);
    const number = meta.number ? `${meta.number} ` : '';
    return `Published ${number}"${meta.title}" as ${board}/${screen} v${meta.version} (${meta.width}x${meta.height}, author ${meta.author}).\nBoard: ${url}\nThis screen: ${url}&s=${encodeURIComponent(screen)}`;
  },
  async move_screen(args, config) {
    const board = id(args.board, 'board'), screen = id(args.screen, 'screen');
    const body = {};
    for (const key of ['place', 'sub', 'title']) if (args[key] !== undefined) body[key] = args[key];
    if (!Object.keys(body).length) throw new ToolError('Give at least one of place, sub or title.');
    const meta = await api(config, 'PATCH', `/api/boards/${board}/screens/${screen}`, body);
    return `Moved ${board}/${screen}: now ${meta.number} "${meta.title}".\n${await order(config, board)}`;
  },
  async delete_screen(args, config) {
    const board = id(args.board, 'board'), screen = id(args.screen, 'screen');
    await api(config, 'DELETE', `/api/boards/${board}/screens/${screen}`);
    const rest = await order(config, board).catch(error => error.status === 404 ? 'The board is empty now and was removed.' : Promise.reject(error));
    return `Deleted ${board}/${screen}.\n${rest}`;
  },
  async publish_drawing(args, config) {
    const drawing = id(args.drawing, 'drawing');
    let read;
    try { read = await readDrawing(resolve(String(args.path ?? ''))); } catch (error) {
      if (error instanceof DrawingError) throw new ToolError(error.message);
      throw error;
    }
    const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim() : read.title;
    const path = `/api/drawings/${drawing}`;
    const current = await api(config, 'GET', path).catch(error => {
      if (error.status === 404) return {revision: 0};
      throw error;
    });
    const saved = await api(config, 'PUT', path, {title, scene: read.scene}, {'If-Match': `"${current.revision}"`});
    const notes = [
      read.missing.length && `Images not found, shown empty: ${read.missing.join(', ')}.`,
      read.omitted && `${read.omitted} element(s) ceylon cannot show were left out.`,
    ].filter(Boolean);
    return [`Published "${saved.title}" as drawing ${drawing} v${saved.revision} (${read.scene.elements.length} elements, ${Object.keys(read.scene.files).length} image(s)).`,
      `Drawing: ${config.url}/drawing.html?drawing=${encodeURIComponent(drawing)}`, ...notes].join('\n');
  },
  async read_screen(args, config) {
    const board = id(args.board, 'board'), screen = id(args.screen, 'screen');
    const info = await api(config, 'GET', `/api/boards/${board}`);
    const meta = info.screens.find(s => s.screenId === screen);
    if (!meta) throw new ToolError(`Board ${board} has no screen ${screen}.\n${screenLines(info).split('\n').map(line => line.replace(/  \(.*$/, '')).join('\n')}`);
    const html = await api(config, 'GET', `/api/boards/${board}/screens/${screen}/html`, undefined, {}, true);
    if (typeof args.path !== 'string' || !isAbsolute(args.path)) throw new ToolError(`path must be an absolute file path such as <working directory>/.ceylon/${board}/${screen}.html, got ${JSON.stringify(args.path)}.`);
    const file = resolve(args.path);
    const local = await readFile(file, 'utf8').catch(error => error.code === 'ENOENT' ? null : Promise.reject(new ToolError(`Could not read ${file}: ${error.code ?? error.message}.`)));
    const same = local === html;
    if (local !== null && !same && args.overwrite !== true) throw new ToolError(`${file} already holds HTML that differs from ${board}/${screen} v${meta.version} on the board, likely edits not yet published. Publish that file first, read into another path, or pass overwrite: true once the user agrees to drop those edits.`);
    if (!same) {
      await mkdir(dirname(file), {recursive: true});
      await writeFile(file, html);
    }
    return [`${same ? 'Already up to date' : 'Saved'}: ${meta.number ?? '-'} "${meta.title}" (${board}/${screen} v${meta.version}, ${meta.width}x${meta.height}) at ${file}`,
      `Edit only what the user asked, then publish_screen with board "${board}", screen "${screen}", title "${meta.title}", path "${file}", width ${meta.width}, and height ${meta.height} or more if the content grew.`].join('\n');
  },
  async list_boards(args, config) {
    const boards = await api(config, 'GET', '/api/boards');
    const header = `ceylon ${config.url}, token from ${config.tokenSource}${config.token ? ' (accepted)' : ': publishing will fail until setup'}.`;
    if (!boards.length) return `${header}\nNo boards yet.`;
    return [header, ...boards.map(b => `- ${b.id} "${b.title}": ${b.screenCount} screen(s), updated ${b.updatedAt} by ${b.authors.join(', ')}\n  ${boardURL(config, b.id)}`)].join('\n');
  },
  async get_board(args, config) {
    const board = await api(config, 'GET', `/api/boards/${id(args.board, 'board')}`);
    return `Board ${board.id} "${board.title}"\n${boardURL(config, board.id)}\n${screenLines(board)}`;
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
        instructions: 'Publish every web screen you create or change with publish_screen, and every Excalidraw drawing with publish_drawing, using stable ids, then share the returned URL.'};
    }
    case 'ping': return {};
    case 'tools/list': return {tools};
    case 'tools/call': {
      const handler = Object.hasOwn(handlers, message.params?.name) ? handlers[message.params.name] : null;
      if (!handler) throw Object.assign(new Error(`Unknown tool: ${message.params?.name}`), {code: -32602});
      try {
        return {content: [{type: 'text', text: updateNotice(await handler(message.params.arguments ?? {}, await loadConfig()))}]};
      } catch (error) {
        if (!(error instanceof ToolError)) throw error;
        return {content: [{type: 'text', text: updateNotice(error.message)}], isError: true};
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
