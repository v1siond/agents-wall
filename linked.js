// Opens the files that the roadmap pages link to. Another agent writes the list of them, so we take it as data. We read it again at
// every request, so a new link works at once, and we check where each file really is right before it opens.
import fs from 'node:fs';
import path from 'node:path';
import * as pictures from './pictures.js';

const PAGE_KINDS = {'.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8'};
// What a page is made of. These open when they're beside a listed page. An image of the kind svg can hold a script, so it's no picture of the cards.
const PART_KINDS = {...pictures.KINDS, '.webm': 'video/webm', '.svg': 'image/svg+xml', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.ttf': 'font/ttf', '.otf': 'font/otf', '.woff': 'font/woff', '.woff2': 'font/woff2'};
const TEXT_KINDS = Object.fromEntries(['.md', '.txt', '.csv', '.tsv', '.json', '.yaml', '.yml', '.log', '.py', '.sh', '.srt'].map(kind => [kind, 'text/plain; charset=utf-8']));
const KINDS = {...TEXT_KINDS, ...PART_KINDS, ...PAGE_KINDS};
const DOWNLOAD = 'application/octet-stream'; // the browser keeps a kind it can't show

export const kindOf = file => KINDS[path.extname(file).toLowerCase()] ?? DOWNLOAD;

// Everything else could hold a script, or be read as one. A browser won't play a film that's alone in a sandbox.
export const isOnlySeen = kind => kind.startsWith('video/') || Object.values(pictures.KINDS).includes(kind);

export const isPage = kind => Object.values(PAGE_KINDS).includes(kind);
export const isScript = kind => kind.startsWith('text/javascript');

// A page in the sandbox has no site of its own, so a browser only gives it a font or a module script that says anyone may use it.
export const needsLeave = kind => isScript(kind) || kind.startsWith('font/');

// Gives the real file when it's on the list, or when it's a part of a listed page. Both the path that was asked for and the place it
// leads to have to be allowed, so a link in one of those folders can't open anything else.
export function linkedFile(listFile, file) {
  const listed = new Set(readList(listFile)), real = pictures.allowed(file, ['/'], null);
  if (listed.has(file) && listed.has(real)) return real;
  return Object.hasOwn(PART_KINDS, path.extname(real).toLowerCase()) && [...listed].some(page => isPartOf(page, file, real)) ? real : '';
}

function isPartOf(page, file, real) {
  const folder = path.dirname(page) + path.sep;
  return file.startsWith(folder) && real.startsWith(folder) && pictures.allowed(page, ['/'], PAGE_KINDS) === page;
}

// A list that isn't there or is damaged has no files. The maker may be writing it right now.
function readList(listFile) {
  try {
    const list = JSON.parse(fs.readFileSync(listFile, 'utf8'));
    return Array.isArray(list) ? list.filter(file => typeof file === 'string') : [];
  } catch (error) {
    if (error.code || error instanceof SyntaxError) return [];
    throw error;
  }
}
