import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {mkdir, mkdtemp, readFile, stat, utimes, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const serverPath = new URL('../plugin/mcp/server.mjs', import.meta.url).pathname;

async function stubFigmaClone(respond) {
  const requests = [], plugins = [];
  const http = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push({method: req.method, url: req.url, auth: req.headers.authorization, ifMatch: req.headers['if-match'], type: req.headers['content-type'], body: body ? JSON.parse(body) : null});
    plugins.push(req.headers['x-ceylon-plugin']);
    const [status, payload, headers] = respond(req);
    const html = typeof payload === 'string' && req.url.endsWith('/html');
    res.writeHead(status, {'Content-Type': html ? 'text/html; charset=utf-8' : 'application/json', ...headers}).end(html ? payload : JSON.stringify(payload));
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  return {requests, plugins, url: `http://127.0.0.1:${http.address().port}`, close: () => http.close()};
}

// Every server gets its own HOME so the developer's real ~/.config/ceylon is never read.
async function startMCP(env, home) {
  home ??= await mkdtemp(join(tmpdir(), 'figma-home-'));
  const base = {...process.env, HOME: home};
  for (const name of ['CEYLON_URL', 'CEYLON_TOKEN', 'RESVISA_URL', 'RESVISA_TOKEN', 'ARACHNE_URL', 'ARACHNE_TOKEN', 'SALON_URL', 'SALON_TOKEN']) delete base[name];
  const child = spawn(process.execPath, [serverPath], {env: {...base, ...env}, stdio: ['pipe', 'pipe', 'inherit']});
  const pending = new Map();
  createInterface({input: child.stdout}).on('line', line => {
    const message = JSON.parse(line);
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  });
  let next = 1;
  const request = (method, params) => new Promise(resolve => {
    const id = next++;
    pending.set(id, resolve);
    child.stdin.write(JSON.stringify({jsonrpc: '2.0', id, method, params}) + '\n');
  });
  const notify = method => child.stdin.write(JSON.stringify({jsonrpc: '2.0', method}) + '\n');
  const call = async (name, args) => (await request('tools/call', {name, arguments: args})).result;
  return {request, notify, call, home, close: () => child.kill()};
}

async function writeConfig(home, config) {
  await mkdir(join(home, '.config', 'ceylon'), {recursive: true});
  await writeFile(join(home, '.config', 'ceylon', 'config.json'), JSON.stringify(config));
}

test('the MCP server lists its tools and publishes a screen with the bearer token', async t => {
  const stub = await stubFigmaClone(req => [200, req.method === 'PUT'
    ? {board: 'checkout', screenId: 'login', title: 'Login', width: 390, height: 844, version: 3, author: 'kangmin'}
    : []]);
  const mcp = await startMCP({CEYLON_URL: stub.url + '/', CEYLON_TOKEN: 'secret-token'});
  t.after(() => { mcp.close(); stub.close(); });

  const init = await mcp.request('initialize', {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'test', version: '0'}});
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.equal(init.result.serverInfo.name, 'ceylon');
  mcp.notify('notifications/initialized');
  assert.deepEqual((await mcp.request('ping')).result, {});

  const list = await mcp.request('tools/list', {});
  assert.deepEqual(list.result.tools.map(tool => tool.name), ['publish_screen', 'move_screen', 'delete_screen', 'publish_drawing', 'read_screen', 'list_boards', 'get_board', 'save_config']);

  const dir = await mkdtemp(join(tmpdir(), 'figma-mcp-'));
  const file = join(dir, 'login.html');
  await writeFile(file, '<!doctype html><h1>Login</h1>');
  const published = await mcp.request('tools/call', {name: 'publish_screen', arguments: {board: 'checkout', screen: 'login', title: 'Login', path: file, boardTitle: 'Checkout', width: 390, height: 844}});
  assert.equal(published.result.isError, undefined);
  assert.match(published.result.content[0].text, new RegExp(`Board: ${stub.url}/\\?board=checkout`));
  assert.match(published.result.content[0].text, /v3/);
  assert.deepEqual(stub.requests.at(-1), {
    method: 'PUT', url: '/api/boards/checkout/screens/login', auth: 'Bearer secret-token', ifMatch: undefined, type: 'application/json',
    body: {title: 'Login', html: '<!doctype html><h1>Login</h1>', boardTitle: 'Checkout', width: 390, height: 844},
  });

  const empty = await mcp.request('tools/call', {name: 'list_boards', arguments: {}});
  assert.match(empty.result.content[0].text, /No boards yet/);
});

test('a server expecting a newer plugin gets the user told how to update', async t => {
  let latest = '0.8.0';
  const stub = await stubFigmaClone(() => [200, [], {'X-Ceylon-Plugin-Latest': latest}]);
  const mcp = await startMCP({CEYLON_URL: stub.url, CEYLON_TOKEN: 'secret-token'});
  t.after(() => { mcp.close(); stub.close(); });
  const {version} = (await mcp.request('initialize', {protocolVersion: '2025-06-18'})).result.serverInfo;

  const current = await mcp.call('list_boards', {});
  assert.equal(stub.plugins[0], version, 'every request names the plugin version');
  assert.doesNotMatch(current.content[0].text, /plugin update/);

  latest = '99.0.0';
  const stale = await mcp.call('list_boards', {});
  assert.match(stale.content[0].text, /99\.0\.0로 업데이트해 주세요.*claude plugin marketplace update team-poem && claude plugin update ceylon@team-poem/);
});

test('tool failures come back as readable tool errors', async t => {
  const stub = await stubFigmaClone(() => [401, {error: 'invalid agent token'}]);
  const mcp = await startMCP({CEYLON_URL: stub.url, CEYLON_TOKEN: 'wrong'});
  t.after(() => { mcp.close(); stub.close(); });

  const denied = await mcp.request('tools/call', {name: 'publish_screen', arguments: {board: 'b', screen: 's', title: 'T', html: '<p>'}});
  assert.equal(denied.result.isError, true);
  assert.match(denied.result.content[0].text, /HTTP 401 invalid agent token\. The token \(env CEYLON_TOKEN\) was not accepted\. Run the ceylon setup skill \(\/ceylon:setup\)/);

  const badSlug = await mcp.request('tools/call', {name: 'publish_screen', arguments: {board: 'Bad Board', screen: 's', title: 'T', html: '<p>'}});
  assert.match(badSlug.result.content[0].text, /board must be a lowercase slug/);
  const both = await mcp.request('tools/call', {name: 'publish_screen', arguments: {board: 'b', screen: 's', title: 'T'}});
  assert.match(both.result.content[0].text, /exactly one of html or path/);
  assert.equal(stub.requests.length, 1, 'validation failures never reach the server');

  assert.equal((await mcp.request('tools/call', {name: 'nope', arguments: {}})).error.code, -32602);
  assert.equal((await mcp.request('resources/list', {})).error.code, -32601);
});

test('a board without edit access says so instead of blaming the token', async t => {
  const stub = await stubFigmaClone(() => [403, {error: 'you do not have edit access to board plan'}]);
  const mcp = await startMCP({CEYLON_URL: stub.url, CEYLON_TOKEN: 'mine'});
  t.after(() => { mcp.close(); stub.close(); });
  const denied = await mcp.call('publish_screen', {board: 'plan', screen: 's', title: 'T', html: '<p>'});
  assert.equal(denied.isError, true);
  assert.match(denied.content[0].text, /HTTP 403 you do not have edit access to board plan\. This token's owner does not have edit access to it\. Publish to a new ID/);
  assert.doesNotMatch(denied.content[0].text, /setup/);
});

test('each setting comes from the environment first, then the config file', async t => {
  const fromFile = await stubFigmaClone(() => [200, []]);
  const fromEnv = await stubFigmaClone(() => [200, []]);
  t.after(() => { fromFile.close(); fromEnv.close(); });
  const home = await mkdtemp(join(tmpdir(), 'figma-home-'));
  await writeConfig(home, {url: fromFile.url, token: 'file-token'});

  const fileOnly = await startMCP({}, home);
  t.after(() => fileOnly.close());
  assert.match((await fileOnly.call('list_boards', {})).content[0].text, /token from .*config\.json \(accepted\)/);
  assert.equal(fromFile.requests.at(-1).auth, 'Bearer file-token');

  const envURL = await startMCP({CEYLON_URL: fromEnv.url}, home);
  t.after(() => envURL.close());
  await envURL.call('list_boards', {});
  assert.equal(fromEnv.requests.at(-1).auth, 'Bearer file-token', 'the token still comes from the file');

  const envBoth = await startMCP({CEYLON_URL: fromEnv.url, CEYLON_TOKEN: 'env-token'}, home);
  t.after(() => envBoth.close());
  await envBoth.call('list_boards', {});
  assert.equal(fromEnv.requests.at(-1).auth, 'Bearer env-token');
  assert.equal(fromFile.requests.length, 1);
});

for (const legacyName of ['resvisa', 'arachne', 'salon']) {
  test(`a setup saved under the ${legacyName} name keeps working until the token is saved again`, async t => {
    const stub = await stubFigmaClone(() => [200, []]);
    t.after(() => stub.close());
    const home = await mkdtemp(join(tmpdir(), 'figma-home-'));
    await mkdir(join(home, '.config', legacyName), {recursive: true});
    await writeFile(join(home, '.config', legacyName, 'config.json'), JSON.stringify({url: `https://${legacyName}.168.107.37.12.sslip.io`, token: 'old-token'}));

    const legacy = await startMCP({CEYLON_URL: stub.url}, home);
    t.after(() => legacy.close());
    assert.match((await legacy.call('list_boards', {})).content[0].text, new RegExp(`token from .*${legacyName}/config\\.json \\(accepted\\)`));
    assert.equal(stub.requests.at(-1).auth, 'Bearer old-token');
    assert.match((await legacy.call('save_config', {token: 'old-token'})).content[0].text, /saved to .*ceylon\/config\.json/);
    assert.deepEqual(JSON.parse(await readFile(join(home, '.config', 'ceylon', 'config.json'), 'utf8')), {token: 'old-token'}, 'the old default host is not carried over');

    const env = legacyName.toUpperCase();
    const legacyEnv = await startMCP({[`${env}_URL`]: stub.url, [`${env}_TOKEN`]: 'env-token'});
    t.after(() => legacyEnv.close());
    await legacyEnv.call('list_boards', {});
    assert.equal(stub.requests.at(-1).auth, 'Bearer env-token');
  });
}

test('a leftover ceylon config from the first Ceylon era does not shadow a newer arachne one', async t => {
  const stub = await stubFigmaClone(() => [200, []]);
  t.after(() => stub.close());
  const home = await mkdtemp(join(tmpdir(), 'figma-home-'));
  for (const [name, token, when] of [['ceylon', 'first-era-token', new Date('2026-11-01')], ['arachne', 'current-token', new Date('2026-12-20')]]) {
    const path = join(home, '.config', name, 'config.json');
    await mkdir(join(home, '.config', name), {recursive: true});
    await writeFile(path, JSON.stringify({token}));
    await utimes(path, when, when);
  }
  const mcp = await startMCP({CEYLON_URL: stub.url}, home);
  t.after(() => mcp.close());
  await mcp.call('list_boards', {});
  assert.equal(stub.requests.at(-1).auth, 'Bearer current-token');
});

test('without env or config the server targets the team server with no token', async t => {
  const mcp = await startMCP({});
  t.after(() => mcp.close());
  const tool = (await mcp.request('tools/list', {})).result.tools.find(tool => tool.name === 'save_config');
  assert.match(tool.inputSchema.properties.url.description, /https:\/\/ceylon\.168\.107\.37\.12\.sslip\.io/);
  await writeConfig(mcp.home, 'oops');
  assert.match((await mcp.call('list_boards', {})).content[0].text, /must hold a JSON object/);
});

test('save_config stores only a token the server accepts, mode 600, used without a restart', async t => {
  const boards = [{id: 'b', title: 'B', screenCount: 1, updatedAt: 'now', authors: ['kangmin']}];
  const stub = await stubFigmaClone(req => [undefined, 'Bearer good'].includes(req.headers.authorization) ? [200, boards] : [401, {error: 'invalid agent token'}]);
  const mcp = await startMCP({CEYLON_URL: stub.url});
  t.after(() => { mcp.close(); stub.close(); });
  const configPath = join(mcp.home, '.config', 'ceylon', 'config.json');

  const rejected = await mcp.call('save_config', {token: 'bad'});
  assert.equal(rejected.isError, true);
  assert.match(rejected.content[0].text, /HTTP 401 invalid agent token\. The token \(entered for setup\) was not accepted\./);
  await assert.rejects(stat(configPath), {code: 'ENOENT'});

  assert.match((await mcp.call('list_boards', {})).content[0].text, /token from none: publishing will fail until setup/);

  const saved = await mcp.call('save_config', {token: ' good\n'});
  assert.equal(saved.isError, undefined);
  assert.match(saved.content[0].text, /saved to .*config\.json \(mode 600\)\. 1 board\(s\) visible/);
  assert.equal((await stat(configPath)).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(await readFile(configPath, 'utf8')), {token: 'good'});

  assert.match((await mcp.call('list_boards', {})).content[0].text, /token from .*config\.json \(accepted\)\.\n- b "B"/);
  assert.equal(stub.requests.at(-1).auth, 'Bearer good');
});

test('the Claude and Codex manifests and the server agree on name and version', async t => {
  const read = async path => JSON.parse(await readFile(new URL(`../plugin/${path}`, import.meta.url), 'utf8'));
  const claude = await read('.claude-plugin/plugin.json');
  const codex = await read('.codex-plugin/plugin.json');
  assert.deepEqual([codex.name, codex.version], [claude.name, claude.version]);
  const mcp = await startMCP({});
  t.after(() => mcp.close());
  const init = await mcp.request('initialize', {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'test', version: '0'}});
  assert.equal(init.result.serverInfo.version, claude.version);
});

// Obsidian Excalidraw's compressed-json for a scene with Korean text, an emoji, a pasted image,
// an embeddable ceylon cannot show and a deleted element. Made with lz-string's compressToBase64.
const compressedScene = 'N4IgLgngDgpiBcIYA8DGBDANgSwCYCd0B3EAGhADcZ8BnbAewDsEAmcmTGAWxkbBoQBtUHgTgAjGXDQ4iMCjBT5yRYkASo4FVGgAQFi2RgHMtgXg3ApTtTkCAAzkI18kTxgAFggAcNkM5jYDz1SxWAL6kIrhi2JLkkLARXOgGcOQAZticAJLhiMlRIJbwnnbwACyejrguCOKe3r7+VcGhIKKIyLkxskhcAEYwuLjo3ZwW9iBFZU6u8OLktX6q4iFhYrjtMmL4MKhg6IbD5PmFo+WV07M+81Xk2DQAIhww8llg+ACuMEEAuuToUFAAyjt5AhQC5uJ0BvgANZSCjYGBEABC6FQUIM+Hor0YuAAwvRMPR8GIAMTiFgAZmKAFYAGwgEIgVKcATwYBBIJAA==';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPj/HwADAgH/eL9GtQAAAABJRU5ErkJggg==', 'base64');

test('publish_drawing reads an Obsidian drawing with its vault image and replaces it by revision', async t => {
  let revision = 0;
  const stub = await stubFigmaClone(req => {
    if (req.method === 'GET') return revision ? [200, {id: 'petra', title: 'Plan', revision}] : [404, {error: 'drawing not found'}];
    revision++;
    return [200, {id: 'petra', title: 'Plan', revision}];
  });
  const mcp = await startMCP({CEYLON_URL: stub.url, CEYLON_TOKEN: 'secret-token'});
  t.after(() => { mcp.close(); stub.close(); });
  // The image sits in the outer vault, past a nested .obsidian folder, as in a real vault.
  const vault = await mkdtemp(join(tmpdir(), 'vault-'));
  await mkdir(join(vault, '.obsidian'));
  await mkdir(join(vault, 'notes', '.obsidian'), {recursive: true});
  await writeFile(join(vault, 'Pasted Image 1.png'), png);
  const file = join(vault, 'notes', 'Plan.excalidraw.md');
  await writeFile(file, `---\nexcalidraw-plugin: parsed\n---\n# Excalidraw Data\n## Embedded Files\nf1: [[Pasted Image 1.png]]\n\n%%\n## Drawing\n\`\`\`compressed-json\n${compressedScene.match(/.{1,64}/g).join('\n')}\n\`\`\`\n%%\n`);

  const first = await mcp.call('publish_drawing', {drawing: 'petra', path: file});
  assert.equal(first.isError, undefined, first.content[0].text);
  assert.match(first.content[0].text, /drawing petra v1 \(2 elements, 1 image\(s\)\)/);
  assert.ok(first.content[0].text.includes(`${stub.url}/drawing.html?drawing=petra`));
  assert.match(first.content[0].text, /1 element\(s\) ceylon cannot show were left out/);
  const [get, put] = stub.requests;
  assert.deepEqual([get.method, get.url, put.method, put.url, put.auth], ['GET', '/api/drawings/petra', 'PUT', '/api/drawings/petra', 'Bearer secret-token']);
  assert.equal(put.ifMatch, '"0"');
  assert.equal(put.body.title, 'Plan');
  assert.deepEqual(put.body.scene.elements.map(e => e.id), ['t1', 'i1']);
  assert.equal(put.body.scene.elements[0].text, '안녕 drawing 💥');
  assert.deepEqual(put.body.scene.appState, {theme: 'dark', viewBackgroundColor: '#123456'});
  assert.equal(put.body.scene.files.f1.dataURL, 'data:image/png;base64,' + png.toString('base64'));

  const again = await mcp.call('publish_drawing', {drawing: 'petra', path: file, title: 'Renamed'});
  assert.match(again.content[0].text, /v2/);
  assert.equal(stub.requests[3].ifMatch, '"1"');
  assert.equal(stub.requests[3].body.title, 'Renamed');
});

test('publish_drawing names the images it could not find and rejects files that are not drawings', async t => {
  const stub = await stubFigmaClone(req => req.method === 'GET' ? [404, {error: 'drawing not found'}] : [200, {id: 'd', title: 'Lost', revision: 1}]);
  const mcp = await startMCP({CEYLON_URL: stub.url, CEYLON_TOKEN: 'secret-token'});
  t.after(() => { mcp.close(); stub.close(); });
  const dir = await mkdtemp(join(tmpdir(), 'drawing-'));
  const scene = {type: 'excalidraw', elements: [{id: 'i1', type: 'image', fileId: 'f1', x: 0, y: 0, width: 1, height: 1}]};
  await writeFile(join(dir, 'Lost.excalidraw.md'), '## Embedded Files\nf1: [[gone.png]]\n\n## Drawing\n```json\n' + JSON.stringify(scene) + '\n```\n');
  const lost = await mcp.call('publish_drawing', {drawing: 'd', path: join(dir, 'Lost.excalidraw.md')});
  assert.match(lost.content[0].text, /Images not found, shown empty: gone\.png\./);

  await writeFile(join(dir, 'page.html'), '<p>');
  const html = await mcp.call('publish_drawing', {drawing: 'd', path: join(dir, 'page.html')});
  assert.equal(html.isError, true);
  assert.match(html.content[0].text, /is not an Excalidraw drawing/);
  assert.equal(stub.requests.length, 2, 'a file that is not a drawing never reaches the server');
});

// Screen order belongs to the server. The session that motivated this lost
// hours to new ids appended at the end, "between 03 and 04" landing last,
// reorders that needed a person to drag, and numbers typed into titles.
test('publish_screen places a new screen and marks a sub-screen', async t => {
  const stub = await stubFigmaClone(() => [200, {board: 'rubi', screenId: 'config-a', title: '구성인증 상세', number: '03-1', width: 1440, height: 1024, version: 1, author: 'kangmin'}]);
  const mcp = await startMCP({CEYLON_URL: stub.url, CEYLON_TOKEN: 't'});
  t.after(() => { mcp.close(); stub.close(); });
  const result = await mcp.call('publish_screen', {board: 'rubi', screen: 'config-a', title: '구성인증 상세', html: '<h1>a</h1>', sub: true, place: {after: 'config'}});
  assert.equal(result.isError, undefined, result.content[0].text);
  assert.deepEqual(stub.requests.at(-1).body, {title: '구성인증 상세', html: '<h1>a</h1>', place: {after: 'config'}, sub: true});
  assert.match(result.content[0].text, /^Published 03-1 "구성인증 상세"/);
});

test('the server\'s refusal reaches the model word for word', async t => {
  const refusal = 'screen "config-v2" is new on board "rubi", so it needs a place.\nScreens in order (number screenId title):\n01 config 구성인증';
  const taken = 'screen 01 "config" already has the title "구성인증". 고치는 거면 그 id로 다시 올리세요';
  const stub = await stubFigmaClone(req => req.url.endsWith('config-v2') ? [400, {error: refusal}] : [409, {error: taken}]);
  const mcp = await startMCP({CEYLON_URL: stub.url, CEYLON_TOKEN: 't'});
  t.after(() => { mcp.close(); stub.close(); });
  const missing = await mcp.call('publish_screen', {board: 'rubi', screen: 'config-v2', title: '구성인증 수정', html: 'x'});
  assert.equal(missing.isError, true);
  assert.ok(missing.content[0].text.includes(refusal), missing.content[0].text);
  const duplicate = await mcp.call('publish_screen', {board: 'rubi', screen: 'config-2', title: '구성인증', html: 'x', place: {at: 'end'}});
  assert.ok(duplicate.content[0].text.includes(taken), duplicate.content[0].text);
});

test('move_screen reorders with PATCH and delete_screen deletes, no HTML and no canvas', async t => {
  const board = {id: 'rubi', title: 'Rubi', screens: [{number: '03', screenId: 'config', title: 'A'}, {number: '03-1', screenId: 'config-c', title: 'C'}]};
  const stub = await stubFigmaClone(req => req.method === 'DELETE' ? [204, null] : req.method === 'GET' ? [200, board] : [200, {board: 'rubi', screenId: 'config-c', title: 'C', number: '03-1', version: 4}]);
  const mcp = await startMCP({CEYLON_URL: stub.url, CEYLON_TOKEN: 't'});
  t.after(() => { mcp.close(); stub.close(); });
  const moved = await mcp.call('move_screen', {board: 'rubi', screen: 'config-c', place: {before: 'config-b'}});
  assert.equal(moved.isError, undefined, moved.content[0].text);
  assert.deepEqual(stub.requests.find(r => r.method === 'PATCH'), {method: 'PATCH', url: '/api/boards/rubi/screens/config-c', auth: 'Bearer t', ifMatch: undefined, type: 'application/json', body: {place: {before: 'config-b'}}});
  assert.match(moved.content[0].text, /now 03-1 "C"[\s\S]*\n03-1 config-c C/, 'answers with the new board order');
  const empty = await mcp.call('move_screen', {board: 'rubi', screen: 'config-c'});
  assert.equal(empty.isError, true);
  const deleted = await mcp.call('delete_screen', {board: 'rubi', screen: 'config-b'});
  assert.equal(deleted.isError, undefined, deleted.content[0].text);
  assert.ok(stub.requests.some(r => r.method === 'DELETE' && r.url === '/api/boards/rubi/screens/config-b'));
});

test('get_board lists screens in board order as number screenId title', async t => {
  const screens = [['01', 'start', '시작'], ['02', 'config', '구성인증'], ['02-1', 'config-a', '구성인증 상세']]
    .map(([number, screenId, title]) => ({number, screenId, title, width: 1440, height: 1024, version: 1, author: 'k', updatedAt: 'now'}));
  const stub = await stubFigmaClone(() => [200, {id: 'rubi', title: 'Rubi', screens}]);
  const mcp = await startMCP({CEYLON_URL: stub.url, CEYLON_TOKEN: 't'});
  t.after(() => { mcp.close(); stub.close(); });
  const text = (await mcp.call('get_board', {board: 'rubi'})).content[0].text;
  const lines = text.split('\n').filter(line => /^\d/.test(line));
  assert.deepEqual(lines.map(line => line.split('  ')[0]), ['01 start 시작', '02 config 구성인증', '02-1 config-a 구성인증 상세']);
});

test('read_screen saves the live HTML for editing and will not drop unpublished local edits', async t => {
  const live = '<!doctype html><h1>판정 확인</h1>';
  const board = {id: 'rubi', title: 'Rubi', screens: [{number: '57', screenId: 'st-verdict', title: '판정 확인', width: 1440, height: 1261, version: 2, author: 'k', updatedAt: 'now'}]};
  const stub = await stubFigmaClone(req => req.url.endsWith('/html') ? [200, live] : [200, board]);
  const mcp = await startMCP({CEYLON_URL: stub.url, CEYLON_TOKEN: 't'});
  t.after(() => { mcp.close(); stub.close(); });
  const file = join(await mkdtemp(join(tmpdir(), 'figma-read-')), '.ceylon', 'rubi', 'st-verdict.html');

  const saved = await mcp.call('read_screen', {board: 'rubi', screen: 'st-verdict', path: file});
  assert.equal(saved.isError, undefined, saved.content[0].text);
  assert.equal(await readFile(file, 'utf8'), live);
  assert.match(saved.content[0].text, /57 "판정 확인" \(rubi\/st-verdict v2, 1440x1261\)/);
  assert.match(saved.content[0].text, /screen "st-verdict", title "판정 확인"/, 'tells the agent how to republish in place');
  assert.equal(stub.requests.find(r => r.url.endsWith('/html')).auth, 'Bearer t');

  assert.match((await mcp.call('read_screen', {board: 'rubi', screen: 'st-verdict', path: file})).content[0].text, /^Already up to date/);

  await writeFile(file, live + '<p>local edit</p>');
  const refused = await mcp.call('read_screen', {board: 'rubi', screen: 'st-verdict', path: file});
  assert.equal(refused.isError, true);
  assert.equal(await readFile(file, 'utf8'), live + '<p>local edit</p>', 'local edits survive');
  await mcp.call('read_screen', {board: 'rubi', screen: 'st-verdict', path: file, overwrite: true});
  assert.equal(await readFile(file, 'utf8'), live);

  const relative = await mcp.call('read_screen', {board: 'rubi', screen: 'st-verdict', path: '.ceylon/rubi/st-verdict.html'});
  assert.equal(relative.isError, true);
  const unknown = await mcp.call('read_screen', {board: 'rubi', screen: 'nope', path: file});
  assert.equal(unknown.isError, true);
  assert.match(unknown.content[0].text, /no screen nope[\s\S]*57 st-verdict 판정 확인/, 'lists the screens to pick from');
});
