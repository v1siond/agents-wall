// This program serves the wall, a page on this machine that shows every agent at work.
//
//     node wall.js serve
//     node wall.js serve --port 8790
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream';
import { setImmediate as breath } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import * as linked from './linked.js';
import * as pictures from './pictures.js';
import * as roadmaps from './roadmaps.js';
import * as sessions from './sessions.js';
import * as threads from './threads.js';
import * as tickets from './tickets.js';
import * as windows from './windows.js';

const HERE = import.meta.dirname;
const PORT = 8790;
const LOOK_EVERY_MS = 4000;
const PAGE_EVERY_SECONDS = 10;
const WORKING_WITHIN_SECONDS = 120;
export const OPEN_KEPT_SECONDS = 60;
const RANGE = /^bytes=(\d+)-(\d*)$/;
const LINE_ENDS = /\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/;
const POLICY = "default-src 'none'; img-src 'self'; media-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'";
// A roadmap has its own scripts. The sandbox takes it out of the wall's own site, so they can't read the wall or open anything through it.
const ROADMAP_POLICY = "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox; default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'";
// A page that a roadmap links to has its pictures, styles, scripts and fonts beside it, so it may also load those from the wall.
const LINKED_POLICY = "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox; default-src 'none'; img-src 'self' data:; media-src 'self' data:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'";
const ROADMAP = '/roadmap/';
// An address may begin with a word. What follows it has to be a path of the wall, never the name of another site.
const WITH_WORD = /^\/~([0-9a-f]{32})(\/[\w.%-].*)$/;

const seconds = () => Date.now() / 1000;

// These are the folders the wall reads. They're different on every machine, so we keep them in settings.json, which git ignores.
export function readSettings(file) {
  try {
    const given = JSON.parse(fs.readFileSync(file, 'utf8'));
    const {tickets: ticketFolders = [], pages = [], roadmaps: roadmapFolders = [], project_roadmaps: ownRoadmaps = {}, linked_files: linkedFiles = ''} = given; // a wall with no tickets doesn't need to name them
    return {sessions: folder(given.sessions), chatTool: folder(given.chat_tool), pictures: foldersOf(given.pictures, 'pictures'),
      tickets: foldersOf(ticketFolders, 'tickets'), pages: foldersOf(pages, 'pages'), roadmaps: foldersOf(roadmapFolders, 'roadmaps'),
      projectRoadmaps: pagesOf(ownRoadmaps, 'project_roadmaps'), linkedFiles: folder(linkedFiles)};
  } catch (error) {
    throw new Error(`We can't read the folders from ${file} (${error.message}). The README shows what to write in it.`);
  }
}

function foldersOf(given, name) {
  if (!Array.isArray(given)) throw new TypeError(`${name} must be a list of folders`);
  return given.map(folder);
}

function pagesOf(given, name) {
  if (Object.prototype.toString.call(given) !== '[object Object]') throw new TypeError(`${name} must give each project its page`);
  return Object.fromEntries(Object.entries(given).map(([project, page]) => [project, folder(page)]));
}

function folder(name) {
  if (typeof name !== 'string') throw new TypeError('every folder must be written as text');
  return name.replace(/^~(?=\/|$)/, os.homedir()).replace(/\$(?:\{(\w+)\}|(\w+))/g, (whole, a, b) => process.env[a ?? b] ?? whole);
}

// Holds what we know about every agent. One loop keeps it up to date, so the page gets its answer without waiting for us to read a file.
export class Wall {
  constructor(settings, names) {
    Object.assign(this, {sessionFiles: settings.sessions, chatTool: settings.chatTool, tickets: settings.tickets, pages: settings.pages, roadmaps: settings.roadmaps,
      projectRoadmaps: settings.projectRoadmaps ?? {}, linkedFiles: settings.linkedFiles ?? '', names});
    this.find = pictures.findIn(settings.pictures);
    this.started = Math.floor(seconds());
    this.environment = fs.readFileSync(path.join(this.chatTool, 'environment-id'), 'utf8').trim();
    this.agents = new Map();
    this.streams = new Map();
    this.cards = new Map();
    this.opened = new Map();
    this.changed = this.unread = 0;
    this.trouble = '';
    this.known = {found: new Map(), bySession: new Map(), folders: new Map()};
    this.wake = () => {};
  }

  async keepCurrent() {
    for (;;) {
      const woken = new Promise(wake => { this.wake = wake; });
      await this.lookSafely();
      let timer;
      await Promise.race([woken, new Promise(done => { timer = setTimeout(done, LOOK_EVERY_MS); })]);
      clearTimeout(timer);
    }
  }

  // The loop has to survive any error, or the page would keep showing old cards as if they were new.
  async lookSafely() {
    try {
      await this.look();
    } catch (error) {
      this.unread = 0;
      this.trouble = `Our last look at the agents failed, so what you see may be old. The error was ${error.name}, ${error.message}`;
    }
  }

  async look() {
    this.trouble = '';
    this.readChatTool();
    const agents = this.agents = this.listAgents(), wanted = this.wanted(agents);
    if (!agents.size) this.trouble ||= 'We found no agent. In settings.json, sessions has to be the folder above the projects, and it may still be the folder of only one.';
    for (const [count, key] of wanted.entries()) {
      this.unread = wanted.length - count;
      await breath(); // so we can answer the page between one file and the next
      try {
        this.readCard(key, agents.get(key));
      } catch (error) { // one file we can't read must not stop the cards after it
        this.trouble = `We can't read the thread of ${agents.get(key).name} right now: ${error.message}.`;
      }
    }
    this.unread = 0;
    // We stop sending a thread once it's closed. We keep its stream, so opening it again is quick.
    this.cards = new Map(wanted.filter(key => this.cards.has(key)).map(key => [key, this.cards.get(key)]));
  }

  readChatTool() {
    try {
      this.known = threads.readThreads(path.join(this.chatTool, 'statev2.sqlite'));
    } catch (error) {
      if (error.code !== 'ERR_SQLITE_ERROR') throw error;
      this.trouble = "We can't read the records of the chat app right now, so names and states may be old.";
    }
  }

  // We list one agent per thread, for every project. A thread that was started again has several files. We follow the newest one.
  listAgents() {
    const {found, bySession} = this.known, names = readNames(this.names), agents = new Map();
    for (const file of sessionFiles(this.sessionFiles)) {
      const stem = path.basename(file, '.jsonl'), key = bySession.get(stem) ?? stem, project = this.projectOf(file, key);
      if (!project) continue; // a session outside every project of the chat app
      const active = fs.statSync(file, {throwIfNoEntry: false})?.mtimeMs / 1000;
      if (Number.isNaN(active) || agents.get(key)?.active >= active) continue; // it was removed after we listed the folder, or it's an older file
      agents.set(key, {id: key, path: file, project, active, thread: found.get(key), hand: names.get(key) || names.get(stem)});
    }
    const all = [...agents.values()];
    const owners = all.filter(agent => !agent.thread).map(agent => [agent.id, ownerOf(agent.path, bySession)]);
    const above = new Map([...owners, ...threads.placed(found, agents.keys())]);
    const ticketOf = tickets.readTickets(this.tickets, this.pages);
    const states = threads.withWaiting(new Map([...owners, ...threads.parentOf(found)]), new Map(all.map(agent => [agent.id, stateOf(agent)])));
    for (const agent of all) {
      const parent = agents.get(above.get(agent.id));
      agent.parent = parent?.project === agent.project ? parent.id : null; // the card of another project is not on this one's page
      agent.state = states.get(agent.id);
      agent.name = agent.hand || this.nameOf(agent);
      agent.ticket = agent.thread ? ticketOf(agent.thread.title) : null;
      agent.link = agent.thread ? threads.link(this.environment, agent.id) : '';
    }
    for (const agent of all) agent.row = topOf(agents, agent);
    return agents;
  }

  // A thread knows its project. A session without one belongs to the thread that started it, or to the project of its folder.
  projectOf(file, key) {
    const {found, bySession, folders} = this.known;
    const thread = found.get(key) ?? found.get(ownerOf(file, bySession));
    return thread ? thread.project : folders.get(path.relative(this.sessionFiles, file).split(path.sep)[0]);
  }

  // `what` is the ticket itself, its roadmap or its pull request.
  pageOf(key, what) {
    const opens = this.agents.get(key)?.ticket?.opens ?? {};
    return Object.hasOwn(opens, what) ? tickets.openable(opens[what], [...this.tickets, ...this.pages]) : '';
  }

  linkOf(key) { return this.agents.get(key)?.link ?? ''; }

  nameOf(agent) {
    if (agent.thread) return sessions.hideSecrets(agent.thread.title);
    const stream = this.streamOf(agent);
    try {
      if (!stream.name) stream.readHead();
    } catch { // one file we can't read must not take the other agents off the wall
      return "An agent whose file we can't read";
    }
    return stream.name || 'An agent without a name';
  }

  streamOf(agent) {
    if (this.streams.get(agent.id)?.path !== agent.path) this.streams.set(agent.id, new sessions.Stream(agent.path, this.find));
    return this.streams.get(agent.id);
  }

  // Gives the agents at work and everyone in the rows that are open. We read the ones at work first, starting with the newest.
  wanted(agents) {
    const oldest = seconds() - OPEN_KEPT_SECONDS;
    this.opened = new Map([...this.opened].filter(([, at]) => at > oldest));
    return [...agents.values()].filter(agent => isCurrent(agent) || this.opened.has(agent.row))
      .sort((a, b) => isCurrent(b) - isCurrent(a) || b.active - a.active).map(agent => agent.id);
  }

  readCard(key, agent) {
    const stream = this.streamOf(agent);
    if (!stream.refresh() && this.cards.has(key)) return;
    this.changed += 1;
    this.cards.set(key, {changed: this.changed, model: sessions.modelName(stream.model), wrote: stream.active, entries: stream.entries});
  }

  openRows(rows) {
    const known = rows.filter(row => this.agents.has(row)), isNew = known.some(row => !this.opened.has(row));
    known.forEach(row => this.opened.set(row, seconds()));
    if (isNew) this.wake();
  }

  // The project comes from the browser, so we only look it up among the names in the settings.
  roadmapOf(project) {
    return roadmaps.firstPage(this.roadmaps, Object.hasOwn(this.projectRoadmaps, project) ? this.projectRoadmaps[project] : '');
  }

  // Gives every project with its count, then a short entry for every agent of one project and the content of its cards that changed
  // since the page last asked.
  snapshot(since, started, asked = '') {
    const from = started === this.started ? since : 0;
    const all = [...this.agents.values()], project = chosenProject(all, asked);
    const agents = all.filter(agent => agent.project === project).map(({id, name, parent, row, state, link, active, thread, ticket}) =>
      ({id, name, parent, row, state, ticket: shortTicket(ticket), opens: Boolean(link), active: Math.floor(active), started: thread ? thread.started : ''}));
    const cards = Object.fromEntries([...this.cards].filter(([id, card]) => card.changed > from && this.agents.get(id)?.project === project));
    return {now: Math.floor(seconds()), started: this.started, changed: this.changed, unread: this.unread, trouble: this.trouble,
      every: PAGE_EVERY_SECONDS, project, roadmap: Boolean(this.roadmapOf(project)), projects: projectsOf(all), agents, cards};
  }
}

// The page only learns which of the pages there are. Where they are stays here.
const shortTicket = ticket => ticket && {name: ticket.name, state: ticket.state, roadmap: Boolean(ticket.opens.roadmap), pull: Boolean(ticket.opens.pull)};

// Each project has a folder of its own, with a file per session and a folder per session that started helpers.
function sessionFiles(top) {
  return namesIn(top).flatMap(name => {
    const project = path.join(top, name), inside = namesIn(project);
    const helpers = inside.filter(one => !one.endsWith('.jsonl')).map(one => path.join(project, one, 'subagents'));
    return [...inside.map(one => path.join(project, one)), ...helpers.flatMap(place => namesIn(place).map(one => path.join(place, one)))]
      .filter(file => file.endsWith('.jsonl'));
  });
}

function namesIn(folder) {
  try {
    return fs.readdirSync(folder);
  } catch {
    return []; // a plain file, or a session that started no helper
  }
}

// A helper's file is in a folder named after the session that started it.
function ownerOf(file, bySession) {
  const [owner, inside] = file.split('/').slice(-3);
  return inside === 'subagents' ? bySession.get(owner) ?? owner : null;
}

function stateOf(agent) {
  if (agent.thread) return agent.thread.state;
  return seconds() - agent.active < WORKING_WITHIN_SECONDS ? 'working' : 'done';
}

const isCurrent = agent => agent.state === 'working' || agent.state === 'waiting';

// The project asked for, or the one whose agent wrote last when none is asked. A name we don't know gives none.
function chosenProject(agents, asked) {
  if (asked) return agents.some(agent => agent.project === asked) ? asked : '';
  return agents.reduce((newest, agent) => (agent.active > newest.active ? agent : newest), {project: '', active: 0}).project;
}

function projectsOf(agents) {
  const counts = new Map();
  for (const agent of agents) counts.set(agent.project, (counts.get(agent.project) ?? 0) + isCurrent(agent));
  return [...counts].map(([name, atWork]) => ({name, atWork})).sort((a, b) => a.name.localeCompare(b.name));
}

function topOf(agents, agent) {
  const seen = new Set();
  let top = agent;
  while (top.parent && !seen.has(top.id)) {
    seen.add(top.id);
    top = agents.get(top.parent);
  }
  return top.id;
}

// Reads the names we gave by hand. Each line has the id of a thread or a session, then a tab, then the name.
function readNames(file) {
  if (!fs.existsSync(file)) return new Map();
  return new Map(fs.readFileSync(file, 'utf8').split(LINE_ENDS).filter(line => !line.startsWith('#') && line.includes('\t'))
    .map(line => [line.slice(0, line.indexOf('\t')).trim(), line.slice(line.indexOf('\t') + 1).trim()]));
}

// An agent can write half an emoji, and an answer can't carry one, so we send a question mark in its place.
export const asJson = found => Buffer.from(JSON.stringify(found, (_, value) => (typeof value === 'string' ? value.replace(/\p{Surrogate}/gu, '?') : value)));

const number = (asked, name) => (/^\d+$/.test(asked.get(name) ?? '') ? Number(asked.get(name)) : 0);

// Gives an address in plain words, or nothing when it's badly written.
function wordsOf(address) {
  try {
    return decodeURIComponent(address);
  } catch {
    return '';
  }
}

export function makeServer(wall, folders, handOver = windows.handOver, openPage = windows.openPage) {
  const roots = pictures.realRoots(folders);
  const askedFile = asked => pictures.servable(asked.get('path') ?? '', roots);

  // Another website can ask for a script too, and nothing in the request says who asks. So a listed page is sent on to an address with a
  // word that only the wall knows. The files beside the page are asked for with the same word, and only then may a script be used.
  const word = randomBytes(16).toString('hex');

  // `onward` is the same address with the word in front, or nothing when the request had it.
  const giveLinked = (file, reply, range, onward, missing) => {
    const found = linked.linkedFile(wall.linkedFiles, file);
    if (!found) return refuse(reply, 404, missing);
    const kind = linked.kindOf(found);
    if (onward && linked.isPage(kind)) return sendOn(reply, onward);
    if (onward && linked.isScript(kind)) reply.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    if (!onward && linked.needsLeave(kind)) reply.setHeader('Access-Control-Allow-Origin', '*');
    giveFile(found, reply, RANGE.exec(range ?? ''), kind, 'no-store', linked.isOnlySeen(kind) ? POLICY : LINKED_POLICY);
  };
  // A link that climbs out of the roadmaps loses its dots at the top of the site, so it asks for a full path on the disk. The check of the
  // cards decides here too, and then the list. A file that's beside the roadmaps has a name there, so it doesn't open by its full path.
  const byFullPath = (address, reply, range, onward) => {
    const file = wordsOf(address), drawing = pictures.allowed(file, roots);
    if (drawing) return giveFile(drawing, reply, RANGE.exec(range ?? ''));
    giveLinked(roadmaps.isBeside(wall.roadmaps, file) ? '' : file, reply, range, onward, "There's no page at this address.");
  };

  const pages = {
    '/': (asked, reply) => answer(reply, 200, fs.readFileSync(path.join(HERE, 'wall.html')), 'text/html; charset=utf-8'),
    '/cards.json': (asked, reply) => {
      wall.openRows(asked.getAll('open'));
      answer(reply, 200, asJson(wall.snapshot(number(asked, 'since'), number(asked, 'started'), asked.get('project') ?? '')), 'application/json; charset=utf-8');
    },
    '/small': async (asked, reply) => {
      const copy = await pictures.smallCopy(askedFile(asked), path.join(HERE, 'small'));
      answer(reply, 200, fs.readFileSync(copy), 'image/jpeg', 'max-age=86400');
    },
    '/roadmap': (asked, reply) => {
      const first = wall.roadmapOf(asked.get('project') ?? '');
      if (!first) return refuse(reply, 404, "There's no roadmap page yet.");
      sendOn(reply, ROADMAP + first.split('/').map(encodeURIComponent).join('/'));
    },
    [ROADMAP]: (asked, reply, range, onward, address) => {
      // A film is asked for in many parts, so we look for it before we list the pages.
      const name = wordsOf(address.slice(ROADMAP.length)), drawing = roadmaps.drawingOf(wall.roadmaps, name, roots);
      if (drawing) return giveFile(drawing, reply, RANGE.exec(range ?? ''));
      const page = roadmaps.pageOf(wall.roadmaps, name), file = roadmaps.placeOf(wall.roadmaps, name);
      // A page that's on the list too may load what's beside it, so it goes out as a listed one.
      if (page && !linked.linkedFile(wall.linkedFiles, file)) return answer(reply, 200, fs.readFileSync(page), 'text/html; charset=utf-8', 'no-store', ROADMAP_POLICY);
      giveLinked(roadmaps.isBeside(wall.roadmaps, file) ? file : '', reply, range, onward, "The wall doesn't open this file. It only opens the roadmap's own pages, the files they link to, and the pictures and films the cards may show.");
    },
    '/file': (asked, reply, range) => giveFile(askedFile(asked), reply, RANGE.exec(range ?? '')),
  };
  const opening = async (reply, page, giveTo, missing) => {
    if (!page) return refuse(reply, 403, missing);
    const fault = await giveTo(page);
    if (fault) return refuse(reply, 502, fault);
    answer(reply, 200, Buffer.from('It is opening.\n'), 'text/plain; charset=utf-8');
  };
  // The request only names an agent of the wall, and one word for a page of its ticket. The link, the path and the address are
  // ours, so no text from the request reaches Windows.
  const actions = {
    '/open': (asked, reply) => opening(reply, wall.linkOf(asked.get('id') ?? ''), handOver, "We don't have that thread on the wall."),
    '/ticket': (asked, reply) => opening(reply, wall.pageOf(asked.get('id') ?? '', asked.get('what') ?? ''), openPage, "The ticket of this card doesn't have that page."),
  };
  const methods = {GET: pages, POST: actions};

  const server = http.createServer(async (request, reply) => {
    const {port} = server.address(), own = [`127.0.0.1:${port}`, `localhost:${port}`], routes = methods[request.method];
    if (!routes) return refuse(reply, 501, "The wall doesn't take this kind of request.");
    // A browser tells us which page is asking, so another site can't open threads through the wall.
    if (routes === actions && !own.some(name => request.headers.origin === `http://${name}`)) return refuse(reply, 403, "Only the wall's own page can ask for this.");
    // Another site could point its own name at this machine and read the wall, so we only answer to our own names.
    if (!own.includes(request.headers.host)) return refuse(reply, 403, 'This page only opens on this machine.');
    const [, given, rest] = WITH_WORD.exec(request.url) ?? [], hasWord = given === word;
    if (given && !hasWord) return sendOn(reply, rest); // the wall started again since, so the page gets the new word
    const [, address, query] = /^([^?#]*)\??([^#]*)/.exec(hasWord ? rest : request.url), onward = hasWord ? '' : `/~${word}${request.url}`;
    // With the word only the roadmaps and the files answer, never the wall's own page or its cards.
    const route = [address.startsWith(ROADMAP) && ROADMAP, !hasWord && address].find(Boolean) ?? '';
    try {
      if (!Object.hasOwn(routes, route)) return byFullPath(routes === pages ? address : '', reply, request.headers.range, onward);
      await routes[route](new URLSearchParams(query), reply, request.headers.range, onward, address);
    } catch (error) {
      if (reply.headersSent) return reply.destroy();
      if (error instanceof pictures.Refused) return refuse(reply, 403, error.message);
      refuse(reply, 500, "Something failed in the wall, so we couldn't answer this.");
    }
  });
  return server;
}

function giveFile(source, reply, part, kind = pictures.KINDS[path.extname(source).toLowerCase()], keep = 'max-age=60', policy = POLICY) {
  const {size} = fs.statSync(source), first = part ? Number(part[1]) : 0;
  const last = part?.[2] ? Math.min(Number(part[2]), size - 1) : size - 1;
  if (!size && !part) return answer(reply, 200, Buffer.alloc(0), kind, keep, policy);
  if (first > last) return refuse(reply, 416, 'The file ends before the part you asked for.');
  if (part) reply.setHeader('Content-Range', `bytes ${first}-${last}/${size}`);
  reply.setHeader('Accept-Ranges', 'bytes');
  reply.writeHead(part ? 206 : 200, headers(kind, last - first + 1, keep, policy));
  pipeline(fs.createReadStream(source, {start: first, end: last}), reply, () => {}); // the page may leave before the file is sent whole
}

const headers = (kind, length, keep, policy = POLICY) => ({'Content-Type': kind, 'Content-Length': length, 'Cache-Control': keep, 'Content-Security-Policy': policy,
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer'});

function answer(reply, code, body, kind, keep = 'no-store', policy = POLICY) {
  reply.writeHead(code, headers(kind, body.length, keep, policy));
  reply.end(body);
}

function sendOn(reply, address) {
  reply.writeHead(302, {...headers('text/plain; charset=utf-8', 0, 'no-store'), Location: address});
  reply.end();
}

const refuse = (reply, code, reason) => answer(reply, code, Buffer.from(reason + '\n'), 'text/plain; charset=utf-8');

// The wall shows what the agents say, so no other machine may reach it.
export const listen = (server, port, ready) => server.listen(port, '127.0.0.1', ready);

function serve(port) {
  const settings = readSettings(path.join(HERE, 'settings.json'));
  pictures.dropOldCopies(path.join(HERE, 'small'));
  const wall = new Wall(settings, path.join(HERE, 'names.tsv'));
  listen(makeServer(wall, settings.pictures), port, () => {
    console.log(`The wall is at http://127.0.0.1:${port}/`);
    wall.keepCurrent();
  });
}

function main() {
  const {values, positionals} = parseArgs({allowPositionals: true, options: {port: {type: 'string', default: String(PORT)}}});
  if (positionals.join() !== 'serve') throw new Error('Start the wall with: node wall.js serve');
  serve(Number(values.port));
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
