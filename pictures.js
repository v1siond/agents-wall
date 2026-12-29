// Decides which files the page can show, and makes their small copies.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isSecretPath } from './sessions.js';

export const KINDS = {'.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.mp4': 'video/mp4'};
const FILM = '.mp4';
const FIRST_BYTES = {ffd8ff: 'jpeg', '89504e470d0a1a0a': 'png', 47494638: 'gif'};
const SMALL_WIDTH = 640;
const SMALL_KEPT_MS = 3 * 24 * 3600 * 1000;
const STILL_WITHIN_MS = 60000;
const AT_ONCE = 3; // the agents need the processors more than the wall does

// We throw this when the page can't show the file.
export class Refused extends Error {}

// The owner's own words and approvals never show, whichever way a file of that name is asked for.
const isOwners = file => /^(?:owner-words.*|(?:decided|approved)\.md)$/is.test(path.basename(file));
// A file of any kind can open here, so we also close a name that only holds a secret word, such as clientSecret.json or prod.env.local. "key" alone
// means a key pose, so it needs a word beside it that makes it a real one.
// Windows gives a long name a second, short one, such as PASSWO~1.JS. It hides the real name from this check, so it stays closed.
const HOLDS_SECRET = new RegExp([/\.env|(?:^|[^a-z0-9])env(?:rc)?\d*(?:[^a-z0-9]|$)/, /secret|token|credential|password|passwd/, /\.(?:key|pem|p8|p12|pfx|jks|keystore|ppk|gpg|kdbx)(?![a-z]|[^a-z0-9]?pose)/, /^[^.]{1,6}~\d+(?:\.[^.]{0,3})?$/,
  /(?:account|signing|encryption|deploy|priv|master|server|client|licen[cs]e|recovery|private|access|api|ssh)[^a-z0-9]*keys?(?![a-z])/, /keyfile/,
  /(?:^|[^a-z0-9])id_dsa/, /^\.(?:npmrc|netrc|pgpass|htpasswd)$/].map(one => one.source).join('|'));
const holdsSecret = file => file.toLowerCase().split('/').some(name => HOLDS_SECRET.test(name));
const isHidden = file => isSecretPath(file) || holdsSecret(file) || isOwners(file);

const kindOf = file => path.extname(file).toLowerCase();

function realPath(file) {
  try {
    return fs.realpathSync(file);
  } catch {
    const above = path.dirname(file);
    return above === file ? file : path.join(realPath(above), path.basename(file));
  }
}

// A missing file is refused whatever its folders are, so we look only once. Trying each folder of a very long path would hold the wall.
function placeOnDisk(file) {
  try {
    return fs.realpathSync(file);
  } catch {
    throw new Refused("We can't find this file.");
  }
}

// Gives the real file behind a path. We refuse it unless it's inside the roots and of one of the kinds, which are pictures and films
// when none are given. With `null` any kind will do.
export function servable(file, roots, kinds = KINDS) {
  if (!file.startsWith('/') || file.includes('\0')) throw new Refused('We need the full path of the file.');
  const real = placeOnDisk(file);
  if ((kinds && !Object.hasOwn(kinds, kindOf(real))) || isHidden(file) || isHidden(real)) throw new Refused('We only show pictures and films.');
  if (!roots.some(root => real.startsWith(root.replace(/\/*$/, '/')))) throw new Refused('This file is outside the folders of the work.');
  if (!fs.statSync(real, {throwIfNoEntry: false})?.isFile()) throw new Refused("We can't find this file.");
  return real;
}

// Gives the real file, or nothing when it's missing, outside the folders or of another kind.
export function allowed(file, roots, kinds) {
  try {
    return servable(file, roots, kinds);
  } catch (error) {
    if (error instanceof Refused || error.code) return '';
    throw error;
  }
}

// Makes a lookup that takes the places where a picture could be and gives the first one we can show.
export function findIn(roots) {
  const realRoots = roots.map(realPath);
  return candidates => {
    for (const candidate of candidates) {
      try {
        const real = servable(candidate, realRoots);
        return {path: real, version: Math.floor(fs.statSync(real).mtimeMs / 1000), film: kindOf(real) === FILM};
      } catch (error) {
        if (!(error instanceof Refused) && !error.code) throw error;
      }
    }
    return null;
  };
}

export const realRoots = roots => roots.map(realPath);

// Says what the file is from its first bytes. A drawing with a picture's name could lead to a file outside the folders.
function kindInside(source) {
  const start = Buffer.alloc(12), handle = fs.openSync(source);
  try {
    fs.readSync(handle, start, 0, 12, 0);
  } finally {
    fs.closeSync(handle);
  }
  if (start.toString('latin1', 0, 4) === 'RIFF' && start.toString('latin1', 8) === 'WEBP') return 'webp';
  return Object.entries(FIRST_BYTES).find(([mark]) => start.toString('hex').startsWith(mark))?.[1] ?? '';
}

// We send the picture in by standard input because ImageMagick reads brackets and percent signs in a file name as instructions.
export async function pictureStill(source) {
  const kind = kindInside(source);
  if (!kind) return Buffer.alloc(0);
  const handle = fs.openSync(source);
  try {
    return await outputOf('convert', ['-limit', 'thread', '1', '-define', `jpeg:size=${SMALL_WIDTH * 2}x`, `${kind}:-[0]`, '-auto-orient',
      '-resize', `${SMALL_WIDTH}x>`, '-background', 'white', '-flatten', '-quality', '85', 'jpg:-'], handle);
  } finally {
    fs.closeSync(handle);
  }
}

// We read the file as an mp4 only, because a playlist with that name could lead to a film outside the folders.
export const filmStill = source => outputOf('ffmpeg', ['-v', 'error', '-threads', '1', '-f', 'mp4', '-i', `file:${source}`, '-frames:v', '1',
  '-vf', `scale='min(${SMALL_WIDTH},iw)':-2`, '-f', 'mjpeg', '-'], 'ignore');

// Gives what the program printed, or nothing when it failed.
function outputOf(program, given, input) {
  return new Promise(resolve => {
    const printed = [], run = spawn(program, given, {stdio: [input, 'pipe', 'ignore'], timeout: STILL_WITHIN_MS});
    run.stdout.on('data', piece => printed.push(piece));
    run.on('error', () => resolve(Buffer.alloc(0)));
    run.on('close', number => resolve(number === 0 ? Buffer.concat(printed) : Buffer.alloc(0)));
  });
}

const line = {free: AT_ONCE, waiting: []};
async function inLine(work) {
  if (!line.free) await new Promise(turn => line.waiting.push(turn));
  else line.free -= 1;
  try {
    return await work();
  } finally {
    const next = line.waiting.shift();
    if (next) next();
    else line.free += 1;
  }
}

// Makes a small still copy, once for each version of the picture or the film.
let drafts = 0;
export async function smallCopy(source, folder) {
  const key = createHash('sha1').update(`${source}:${fs.statSync(source, {bigint: true}).mtimeNs}`).digest('hex');
  const copy = path.join(folder, `${key}.jpg`);
  if (fs.existsSync(copy)) return copy;
  const still = await inLine(() => (kindOf(source) === FILM ? filmStill(source) : pictureStill(source)));
  if (!still.length) throw new Refused("We can't read this picture yet.");
  fs.mkdirSync(folder, {recursive: true});
  const draft = path.join(folder, `.${key}.${drafts += 1}`);
  fs.writeFileSync(draft, still);
  fs.renameSync(draft, copy);
  return copy;
}

export function dropOldCopies(folder) {
  if (!fs.existsSync(folder)) return;
  for (const name of fs.readdirSync(folder).filter(one => one.endsWith('.jpg'))) {
    const copy = path.join(folder, name);
    if (fs.statSync(copy).mtimeMs < Date.now() - SMALL_KEPT_MS) fs.unlinkSync(copy);
  }
}
