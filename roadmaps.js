// Finds the pages of a project's roadmap. A roadmap is a folder with an index.html, and it can have more pages in the folders under it.
import fs from 'node:fs';
import path from 'node:path';
import * as pictures from './pictures.js';

const FIRST = 'index.html';
const PAGE_KINDS = {'.html': 'page'};

// Gives the file of a page by its name inside the folder, or nothing when the roadmap doesn't have it. We list the pages first and
// only compare the name with that list, so a name that comes from the browser is never used as a path.
export function pageOf(folder, name) {
  const known = folder ? pagesIn(folder) : [];
  if (!known.includes(name || FIRST)) return '';
  try {
    return pictures.servable(path.join(folder, name || FIRST), pictures.realRoots([folder]), PAGE_KINDS);
  } catch (error) {
    if (error instanceof pictures.Refused || error.code) return '';
    throw error;
  }
}

function pagesIn(folder) {
  try {
    return fs.readdirSync(folder, {recursive: true});
  } catch {
    return []; // the folder isn't there yet
  }
}
