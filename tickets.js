// Finds the ticket of a thread. The owners keep one small text file per ticket in the listed folders, one line per field.
// Only this file knows that form, so when the tickets move somewhere else, this is the only file to change.
import fs from 'node:fs';
import path from 'node:path';
import * as pictures from './pictures.js';
import { hideSecrets } from './sessions.js';

const STATES = new Set(['not started', 'in progress', 'ready for review', 'ready to deploy', 'completed']);
const TICKET_KINDS = {'.md': 'text', '.txt': 'text'};
const PAGE_KINDS = {...TICKET_KINDS, '.html': 'page', '.htm': 'page', '.pdf': 'page'}; // a web page can run its own scripts in the browser, so list only folders you trust
const LONGEST_TICKET = 64 << 10;
export const ADDRESS = /^https:\/\/[\w.-]+(?:\/[\w.~-]+)+$/;

// Reads every ticket and gives a function that takes the title of a thread and gives its ticket, or null when it has none.
// `opens` has the real places, so it stays on the server. Only a file inside the folders or the pages can be one of them.
export function readTickets(folders, pages) {
  const ticketRoots = pictures.realRoots(folders), roots = [...ticketRoots, ...pictures.realRoots(pages)];
  const files = folders.flatMap(filesIn).map(file => allowed(file, ticketRoots, TICKET_KINDS)).filter(Boolean);
  const read = files.map(file => readTicket(file, roots)).filter(Boolean).sort((a, b) => a.written - b.written);
  const byThread = new Map(read.map(({thread, ticket}) => [thread, ticket])); // when two have the same thread, the one written last counts
  return title => byThread.get(plain(title)) ?? null;
}

// A page can change between our last look and the click, so we check it again right before it opens.
export const openable = (page, folders) => (ADDRESS.test(page) ? page : allowed(page, pictures.realRoots(folders), PAGE_KINDS));

function filesIn(folder) {
  try {
    return fs.readdirSync(folder).map(name => path.join(folder, name));
  } catch {
    return []; // the folder isn't there yet
  }
}

function readTicket(file, roots) {
  const {size, mtimeMs} = fs.statSync(file, {throwIfNoEntry: false}) ?? {size: Infinity}; // it can go away while we read the others
  if (size > LONGEST_TICKET) return null;
  const fields = fieldsOf(file);
  if (!fields.entry || !fields.thread) return null;
  const state = (fields.state ?? '').toLowerCase(), pull = fields['pull request'] ?? '';
  return {thread: plain(fields.thread), written: mtimeMs, ticket: {name: hideSecrets(fields.entry), state: STATES.has(state) ? state : '',
    opens: {ticket: file, roadmap: allowed(fields.roadmap ?? '', roots, PAGE_KINDS), pull: ADDRESS.test(pull) ? pull : ''}}};
}

// Gives the fields by their names. A file we can't read has none, so one closed ticket doesn't stop the wall.
function fieldsOf(file) {
  try {
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(line => line.includes(':'));
    return Object.fromEntries(lines.map(line => [line.slice(0, line.indexOf(':')).trim(), line.slice(line.indexOf(':') + 1).trim()]));
  } catch (error) {
    if (error.code) return {};
    throw error;
  }
}

const plain = title => title.trim().replace(/\s+/g, ' ');

// Gives the real file, or nothing when it's missing, outside the folders or of another kind.
function allowed(file, roots, kinds) {
  try {
    return pictures.servable(file, roots, kinds);
  } catch (error) {
    if (error instanceof pictures.Refused || error.code) return '';
    throw error;
  }
}
