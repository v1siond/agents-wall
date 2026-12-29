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
  return page ? pictures.allowed(page, pictures.realRoots(folders), PAGE_KINDS) : '';
}

// Gives the file of a picture or a film that a page links to, or nothing when the cards may not show it either. `shown` has the
// folders of the cards. Those files are too many to list at every request, so here only the check of the cards decides.
export const drawingOf = (folders, name, shown) => pictures.allowed(placeOf(folders, name), shown);

// Gives the path behind the name of a file, and says whether a path is beside the roadmaps and so has a name.
export const placeOf = (folders, name) => path.join(sharedFolder(folders), name);
export const isBeside = (folders, file) => !path.relative(sharedFolder(folders), file).startsWith('..');

// Gives the name of the page that opens first, or nothing when there's none. That's the project's own page when it has one that we
// may serve, and the central page when it doesn't. Their places come from the settings, so we don't need to list the folders for them.
// The wall asks this at every look.
export function firstPage(folders, own = '') {
  if (!folders.length) return '';
  const roots = pictures.realRoots(folders), page = [own, path.join(folders[0], FIRST)].map(place => pictures.allowed(place, roots, PAGE_KINDS)).find(Boolean);
  if (!page) return '';
  // The settings can lead to a page by a link. Its name comes from the listed folder that really has it.
  const listed = roots.findIndex(root => !path.relative(root, page).startsWith('..'));
  return path.relative(sharedFolder(folders), path.join(folders[listed], path.relative(roots[listed], page)));
}

function sharedFolder(folders) {
  const [first = [], ...others] = folders.map(folder => path.resolve(folder).split(path.sep));
  const end = first.findIndex((part, place) => others.some(other => other[place] !== part));
  return first.slice(0, end < 0 ? first.length : end).join(path.sep) || path.sep;
}

// We go through the folders one by one. A folder that is a link could lead round in a circle, so we don't go into it. A folder we can't
// read is empty for us, and the pages beside it stay.
function pagesIn(folder) {
  try {
    return fs.readdirSync(folder, {withFileTypes: true})
      .flatMap(entry => (entry.isDirectory() ? pagesIn(path.join(folder, entry.name)) : [path.join(folder, entry.name)]));
  } catch {
    return []; // it isn't there yet, or it's closed
  }
}
