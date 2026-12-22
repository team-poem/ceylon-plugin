import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {mkdir, mkdtemp, readFile, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const serverPath = new URL('../plugin/mcp/server.mjs', import.meta.url).pathname;

async function stubFigmaClone(respond) {
  const requests = [];
  const http = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push({method: req.method, url: req.url, auth: req.headers.authorization, ifMatch: req.headers['if-match'], type: req.headers['content-type'], body: body ? JSON.parse(body) : null});
    const [status, payload] = respond(req);
    res.writeHead(status, {'Content-Type': 'application/json'}).end(JSON.stringify(payload));
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  return {requests, url: `http://127.0.0.1:${http.address().port}`, close: () => http.close()};
}

// Every server gets its own HOME so the developer's real ~/.config/arachne is never read.
async function startMCP(env, home) {
  home ??= await mkdtemp(join(tmpdir(), 'figma-home-'));
  const base = {...process.env, HOME: home};
  for (const name of ['ARACHNE_URL', 'ARACHNE_TOKEN', 'RESVISA_URL', 'RESVISA_TOKEN', 'CEYLON_URL', 'CEYLON_TOKEN', 'SALON_URL', 'SALON_TOKEN']) delete base[name];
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
  await mkdir(join(home, '.config', 'arachne'), {recursive: true});
  await writeFile(join(home, '.config', 'arachne', 'config.json'), JSON.stringify(config));
}

test('the MCP server lists its tools and publishes a screen with the bearer token', async t => {
  const stub = await stubFigmaClone(req => [200, req.method === 'PUT'
    ? {board: 'checkout', screenId: 'login', title: 'Login', width: 390, height: 844, version: 3, author: 'kangmin'}
    : []]);
  const mcp = await startMCP({ARACHNE_URL: stub.url + '/', ARACHNE_TOKEN: 'secret-token'});
  t.after(() => { mcp.close(); stub.close(); });

  const init = await mcp.request('initialize', {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'test', version: '0'}});
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.equal(init.result.serverInfo.name, 'arachne');
  mcp.notify('notifications/initialized');
  assert.deepEqual((await mcp.request('ping')).result, {});

  const list = await mcp.request('tools/list', {});
  assert.deepEqual(list.result.tools.map(tool => tool.name), ['publish_screen', 'publish_drawing', 'list_boards', 'get_board', 'save_config']);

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

test('tool failures come back as readable tool errors', async t => {
  const stub = await stubFigmaClone(() => [401, {error: 'invalid agent token'}]);
  const mcp = await startMCP({ARACHNE_URL: stub.url, ARACHNE_TOKEN: 'wrong'});
  t.after(() => { mcp.close(); stub.close(); });

  const denied = await mcp.request('tools/call', {name: 'publish_screen', arguments: {board: 'b', screen: 's', title: 'T', html: '<p>'}});
  assert.equal(denied.result.isError, true);
  assert.match(denied.result.content[0].text, /HTTP 401 invalid agent token\. The token \(env ARACHNE_TOKEN\) was not accepted\. Run the arachne setup skill \(\/arachne:setup\)/);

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
  const mcp = await startMCP({ARACHNE_URL: stub.url, ARACHNE_TOKEN: 'mine'});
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

  const envURL = await startMCP({ARACHNE_URL: fromEnv.url}, home);
  t.after(() => envURL.close());
  await envURL.call('list_boards', {});
  assert.equal(fromEnv.requests.at(-1).auth, 'Bearer file-token', 'the token still comes from the file');

  const envBoth = await startMCP({ARACHNE_URL: fromEnv.url, ARACHNE_TOKEN: 'env-token'}, home);
  t.after(() => envBoth.close());
  await envBoth.call('list_boards', {});
  assert.equal(fromEnv.requests.at(-1).auth, 'Bearer env-token');
  assert.equal(fromFile.requests.length, 1);
});

for (const legacyName of ['resvisa', 'ceylon', 'salon']) {
  test(`a setup saved under the ${legacyName} name keeps working until the token is saved again`, async t => {
    const stub = await stubFigmaClone(() => [200, []]);
    t.after(() => stub.close());
    const home = await mkdtemp(join(tmpdir(), 'figma-home-'));
    await mkdir(join(home, '.config', legacyName), {recursive: true});
    await writeFile(join(home, '.config', legacyName, 'config.json'), JSON.stringify({url: `https://${legacyName}.168.107.37.12.sslip.io`, token: 'old-token'}));

    const legacy = await startMCP({ARACHNE_URL: stub.url}, home);
    t.after(() => legacy.close());
    assert.match((await legacy.call('list_boards', {})).content[0].text, new RegExp(`token from .*${legacyName}/config\\.json \\(accepted\\)`));
    assert.equal(stub.requests.at(-1).auth, 'Bearer old-token');
    assert.match((await legacy.call('save_config', {token: 'old-token'})).content[0].text, /saved to .*arachne\/config\.json/);
    assert.deepEqual(JSON.parse(await readFile(join(home, '.config', 'arachne', 'config.json'), 'utf8')), {token: 'old-token'}, 'the old default host is not carried over');

    const env = legacyName.toUpperCase();
    const legacyEnv = await startMCP({[`${env}_URL`]: stub.url, [`${env}_TOKEN`]: 'env-token'});
    t.after(() => legacyEnv.close());
    await legacyEnv.call('list_boards', {});
    assert.equal(stub.requests.at(-1).auth, 'Bearer env-token');
  });
}

test('without env or config the server targets the team server with no token', async t => {
  const mcp = await startMCP({});
  t.after(() => mcp.close());
  const tool = (await mcp.request('tools/list', {})).result.tools.find(tool => tool.name === 'save_config');
  assert.match(tool.inputSchema.properties.url.description, /https:\/\/arachne\.168\.107\.37\.12\.sslip\.io/);
  await writeConfig(mcp.home, 'oops');
  assert.match((await mcp.call('list_boards', {})).content[0].text, /must hold a JSON object/);
});

test('save_config stores only a token the server accepts, mode 600, used without a restart', async t => {
  const boards = [{id: 'b', title: 'B', screenCount: 1, updatedAt: 'now', authors: ['kangmin']}];
  const stub = await stubFigmaClone(req => [undefined, 'Bearer good'].includes(req.headers.authorization) ? [200, boards] : [401, {error: 'invalid agent token'}]);
  const mcp = await startMCP({ARACHNE_URL: stub.url});
  t.after(() => { mcp.close(); stub.close(); });
  const configPath = join(mcp.home, '.config', 'arachne', 'config.json');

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
// an embeddable arachne cannot show and a deleted element. Made with lz-string's compressToBase64.
const compressedScene = 'N4IgLgngDgpiBcIYA8DGBDANgSwCYCd0B3EAGhADcZ8BnbAewDsEAmcmTGAWxkbBoQBtUHgTgAjGXDQ4iMCjBT5yRYkASo4FVGgAQFi2RgHMtgXg3ApTtTkCAAzkI18kTxgAFggAcNkM5jYDz1SxWAL6kIrhi2JLkkLARXOgGcOQAZticAJLhiMlRIJbwnnbwACyejrguCOKe3r7+VcGhIKKIyLkxskhcAEYwuLjo3ZwW9iBFZU6u8OLktX6q4iFhYrjtMmL4MKhg6IbD5PmFo+WV07M+81Xk2DQAIhww8llg+ACuMEEAuuToUFAAyjt5AhQC5uJ0BvgANZSCjYGBEABC6FQUIM+Hor0YuAAwvRMPR8GIAMTiFgAZmKAFYAGwgEIgVKcATwYBBIJAA==';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPj/HwADAgH/eL9GtQAAAABJRU5ErkJggg==', 'base64');

test('publish_drawing reads an Obsidian drawing with its vault image and replaces it by revision', async t => {
  let revision = 0;
  const stub = await stubFigmaClone(req => {
    if (req.method === 'GET') return revision ? [200, {id: 'petra', title: 'Plan', revision}] : [404, {error: 'drawing not found'}];
    revision++;
    return [200, {id: 'petra', title: 'Plan', revision}];
  });
  const mcp = await startMCP({ARACHNE_URL: stub.url, ARACHNE_TOKEN: 'secret-token'});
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
  assert.match(first.content[0].text, /1 element\(s\) arachne cannot show were left out/);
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
  const mcp = await startMCP({ARACHNE_URL: stub.url, ARACHNE_TOKEN: 'secret-token'});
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
