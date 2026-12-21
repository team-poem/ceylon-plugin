// Reads an Excalidraw drawing from disk into the {title, scene} body arachne's PUT /api/drawings/{id} takes.
// Mirrors arachne's web/drawing-import.mjs, which the 그림 가져오기 button runs, so both paths share one result.
import {readdir, readFile, stat} from 'node:fs/promises';
import {basename, dirname, join} from 'node:path';

const drawingSuffix = /(?:\.excalidraw(?:\.md|\.json)?|\.md|\.json)$/i;
const maxBytes = 16 * 1024 * 1024;

export class DrawingError extends Error {}
const invalid = file => new DrawingError(`${file} is not an Excalidraw drawing (.excalidraw, .excalidraw.md or .excalidraw.json).`);
const tooLarge = () => new DrawingError('A drawing and its images must total at most 16 MiB.');

// LZString.decompressFromBase64, which Obsidian Excalidraw uses for compressed-json, with an output cap.
function decompress(block, file) {
  const input = block.replace(/\s/g, '');
  if (!/^[A-Za-z0-9+/]+={0,3}$/.test(input)) throw invalid(file);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let offset = 0, remaining = 0, chunk;
  const read = width => {
    let value = 0;
    for (let i = 0; i < width; i++) {
      if (!remaining) {
        chunk = alphabet.indexOf(input[offset++] ?? '');
        if (chunk < 0) throw invalid(file);
        remaining = 6;
      }
      value |= ((chunk >> --remaining) & 1) << i;
    }
    return value;
  };
  const dictionary = ['', '', ''];
  let bits = 3, enlargeIn = 4;
  const grow = () => {
    if (--enlargeIn === 0) enlargeIn = 2 ** bits++;
  };
  const first = read(2);
  if (first > 1) throw invalid(file);
  let w = String.fromCharCode(read(first ? 16 : 8));
  dictionary.push(w);
  const out = [w];
  let total = w.length;
  while (true) {
    let code = read(bits);
    if (code === 2) return out.join('');
    if (code < 2) {
      dictionary.push(String.fromCharCode(read(code ? 16 : 8)));
      code = dictionary.length - 1;
      grow();
    }
    const entry = code < dictionary.length ? dictionary[code] : code === dictionary.length ? w + w[0] : null;
    if (entry === null) throw invalid(file);
    total += entry.length;
    if (total > maxBytes) throw tooLarge();
    out.push(entry);
    dictionary.push(w + entry[0]);
    grow();
    w = entry;
  }
}

function readScene(text, file) {
  const drawing = /^#{1,2}[ \t]+Drawing[ \t]*\n\s*```(compressed-json|json)[ \t]*\n([\s\S]*?)^```[ \t]*$/m.exec(text);
  const raw = drawing?.[1] === 'compressed-json' ? decompress(drawing[2], file) : drawing?.[2] ?? text;
  try {
    return JSON.parse(raw);
  } catch {
    throw invalid(file);
  }
}

const shapes = new Set(['rectangle', 'ellipse', 'diamond', 'line', 'arrow', 'freedraw', 'text', 'image', 'frame', 'magicframe']);
const fields = new Set(`id type x y width height angle strokeColor backgroundColor fillStyle strokeWidth
  strokeStyle roughness opacity groupIds frameId index roundness seed version versionNonce boundElements updated
  locked text fontSize fontFamily textAlign verticalAlign containerId originalText autoResize lineHeight
  points startBinding endBinding startArrowhead endArrowhead elbowed moveMidPointsWithElement status fileId
  scale crop polygon lastCommittedPoint fixedSegments startIsSpecial endIsSpecial pressures simulatePressure name`.split(/\s+/));

function displaySettings(state) {
  const color = state?.viewBackgroundColor;
  const hex = typeof color === 'string' && /^#(?:[a-f0-9]{3,4}|[a-f0-9]{6}|[a-f0-9]{8})$/i.test(color);
  const settings = {
    theme: state?.theme === 'dark' ? 'dark' : 'light',
    viewBackgroundColor: hex || color === 'transparent' ? color : '#ffffff',
  };
  for (const key of ['gridSize', 'gridStep']) {
    if (Number.isInteger(state?.[key]) && state[key] > 0 && state[key] <= 1000) settings[key] = state[key];
  }
  if (typeof state?.gridModeEnabled === 'boolean') settings.gridModeEnabled = state.gridModeEnabled;
  return settings;
}

const validID = id => typeof id === 'string' && /^[\w-]{1,128}$/.test(id) && !(id in Object.prototype);
const coordinate = value => Number.isFinite(value) && Math.abs(value) <= 1e7;
const point = value => Array.isArray(value) && value.length === 2 && value.every(coordinate);

function validElement(item) {
  if (!validID(item.id) || ![item.x, item.y, item.width, item.height].every(coordinate)) return false;
  if (item.type === 'image' && !validID(item.fileId)) return false;
  if (item.type === 'text' && typeof item.text !== 'string') return false;
  if (['line', 'arrow', 'freedraw'].includes(item.type)) return Array.isArray(item.points) && item.points.length > 0 && item.points.every(point);
  return true;
}

function imageType(bytes) {
  const head = bytes.subarray(0, 16).toString('latin1');
  if (head.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (head.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (/^GIF8[79]a/.test(head)) return 'image/gif';
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') return 'image/webp';
}

const raster = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/;

function inlineImage(file) {
  const match = typeof file?.dataURL === 'string' && raster.exec(file.dataURL);
  if (!match || match[2].length % 4 !== 0) return;
  if (imageType(Buffer.from(match[2].slice(0, 24), 'base64')) !== match[1]) return;
  return {mimeType: match[1], dataURL: file.dataURL, created: Number.isSafeInteger(file.created) ? file.created : 0};
}

// Obsidian lists pasted images as `<fileId>: [[Pasted Image ….png]]` under "## Embedded Files".
function embeddedNames(markdown) {
  const names = new Map();
  const section = markdown.split(/^#{1,2}[ \t]+Embedded Files[ \t]*$/m, 2)[1]?.split(/^#|^%%/m, 1)[0];
  for (const [, id, target] of (section ?? '').matchAll(/^([\w-]+):[ \t]*!?\[\[([^\]\n]+)\]\]/gm)) {
    names.set(id, target.split(/[|#]/)[0].split('/').at(-1).trim().normalize());
  }
  return names;
}

// Obsidian resolves [[name]] anywhere in its vault, a folder holding .obsidian. Vaults can nest, so
// search the drawing's folder, then each enclosing vault from the nearest out.
async function searchRoots(dir) {
  const roots = [dir];
  for (let at = dir; ; at = dirname(at)) {
    if (await stat(join(at, '.obsidian')).then(s => s.isDirectory(), () => false)) roots.push(at);
    if (dirname(at) === at) return roots;
  }
}

async function findFiles(root, wanted) {
  const found = new Map();
  const walk = async dir => {
    for (const entry of await readdir(dir, {withFileTypes: true}).catch(() => [])) {
      if (entry.name.startsWith('.')) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (wanted.has(entry.name.normalize())) found.set(entry.name.normalize(), found.has(entry.name.normalize()) ? null : path);
    }
  };
  await walk(root);
  return found;
}

export async function readDrawing(file) {
  if (!drawingSuffix.test(file)) throw invalid(file);
  let text;
  try {
    if ((await stat(file)).size > maxBytes) throw tooLarge();
    text = (await readFile(file, 'utf8')).replace(/\r\n?/g, '\n');
  } catch (error) {
    if (error instanceof DrawingError) throw error;
    throw new DrawingError(`Could not read ${file}: ${error.code ?? error.message}.`);
  }
  const raw = readScene(text, file);
  if (raw?.type !== 'excalidraw' || !Array.isArray(raw.elements)) throw invalid(file);
  if (raw.elements.length > 10000) throw new DrawingError('A drawing may hold at most 10,000 elements.');

  const elements = [], ids = new Set();
  let omitted = 0;
  for (const item of raw.elements) {
    if (!item || typeof item.type !== 'string') throw invalid(file);
    if (item.isDeleted) continue;
    if (!shapes.has(item.type) || !validElement(item) || ids.has(item.id)) {
      omitted++;
      continue;
    }
    ids.add(item.id);
    elements.push(Object.fromEntries(Object.entries(item).filter(([key]) => fields.has(key))));
  }

  const files = {}, missing = [];
  let bytes = Buffer.byteLength(JSON.stringify(elements));
  const needed = [...new Set(elements.filter(e => e.type === 'image').map(e => e.fileId))];
  const names = embeddedNames(text);
  const unresolved = needed.filter(id => !inlineImage(raw.files?.[id]));
  const located = new Map();
  for (const root of await searchRoots(dirname(file))) {
    const wanted = new Set(unresolved.map(id => names.get(id)).filter(name => name && !located.has(name)));
    if (!wanted.size) break;
    for (const [name, path] of await findFiles(root, wanted)) located.set(name, path);
  }
  for (const id of needed) {
    let image = inlineImage(raw.files?.[id]);
    if (!image) {
      const path = located.get(names.get(id));
      const data = path && await readFile(path);
      const mimeType = data && imageType(data);
      if (mimeType) image = {mimeType, dataURL: `data:${mimeType};base64,${data.toString('base64')}`, created: Math.round((await stat(path)).mtimeMs)};
    }
    if (!image) {
      missing.push(names.get(id) ?? id);
      continue;
    }
    bytes += image.dataURL.length;
    if (bytes > maxBytes) throw tooLarge();
    files[id] = {id, ...image};
  }
  return {
    title: basename(file).replace(drawingSuffix, '').trim() || 'Excalidraw',
    scene: {type: 'excalidraw', version: 2, elements, appState: displaySettings(raw.appState), files},
    omitted,
    missing,
  };
}
