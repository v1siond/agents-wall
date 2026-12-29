// Finds the pages of the roadmaps in the listed folders. The pages lead to each other by relative links, so the name of a page is its
// place under the folder that all the listed ones are in. The first folder has the page that opens first.
import fs from 'node:fs';
import path from 'node:path';
import * as pictures from './pictures.js';

const FIRST = 'index.html';
const PAGE_KINDS = {'.html': 'page'};

// Gives the file of a page by its name, or nothing when no listed folder has it. We list the pages and only compare the name with
// them, so a name that comes from the browser is never used as a path. Then we check where the file really is, links included.
export function pageOf(folders, name) {
  const above = sharedFolder(folders), page = folders.flatMap(pagesIn).find(file => path.relative(above, file) === name);
  return page ? allowed(page, pictures.realRoots(folders), PAGE_KINDS) : '';
}

// Gives the file of a picture or a film that a page links to, or nothing when the cards may not show it either. `shown` has the
// folders of the cards. Those files are too many to list at every request, so here only the check of the cards decides.
export const drawingOf = (folders, name, shown) => allowed(path.join(sharedFolder(folders), name), shown);

function allowed(file, roots, kinds) {
  try {
    return pictures.servable(file, roots, kinds);
  } catch (error) {
    if (error instanceof pictures.Refused || error.code) return '';
    throw error;
  }
}

// Gives the name of the page that opens first, or nothing when there's none. That's the project's own page when it has one that we
// may serve, and the central page when it doesn't.
export function firstPage(folders, own = '') {
  if (!folders.length) return '';
  const names = [own, path.join(folders[0], FIRST)].map(page => path.relative(sharedFolder(folders), page));
  return names.find(name => pageOf(folders, name)) ?? '';
}

function sharedFolder(folders) {
  const [first = [], ...others] = folders.map(folder => path.resolve(folder).split(path.sep));
  const end = first.findIndex((part, place) => others.some(other => other[place] !== part));
  return first.slice(0, end < 0 ? first.length : end).join(path.sep) || path.sep;
}

function pagesIn(folder) {
  try {
    return fs.readdirSync(folder, {recursive: true}).map(name => path.join(folder, name));
  } catch {
    return []; // the folder isn't there yet
  }
}
