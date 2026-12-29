// Reads the title, the project, the parent and the state of each thread from the chat app's own records. We only read them and never write to them.
import { DatabaseSync } from 'node:sqlite';
import { hideSecrets } from './sessions.js';

const HELPER_MARK = 'native-item:task%3A';
const STATES = {completed: 'done', cancelled: 'stopped', interrupted: 'stopped', rolled_back: 'stopped', failed: 'failed',
  queued: 'working', preparing: 'working', starting: 'working', running: 'working', waiting: 'working'};

const PROJECTS = `select project_id as id, title, workspace_root as root from projection_projects where deleted_at is null
  order by created_at, project_id`;
const THREADS = `select thread_id as id, project_id as project, title, json_extract(payload_json, '$.lineage.parentThreadId') as parent,
  json_extract(payload_json, '$.creationSource') as source, created_at as started from orchestration_v2_projection_threads`;
const SESSIONS = `select json_extract(payload_json, '$.nativeThreadRef.nativeId') as session, thread_id as thread
  from orchestration_v2_projection_provider_threads order by updated_at`;
// A helper's own id is inside the key of its row, so we never read the large record beside it.
const HELPERS = `select subagent_id as key, child_thread_id as thread, status from orchestration_v2_projection_subagents
  where child_thread_id is not null`;
const LAST_RUNS = 'select thread_id as thread, status, max(ordinal) from orchestration_v2_projection_runs group by thread_id';

// Gives every thread by its id, the thread of each session file by the file's name, and the project of each folder of session files.
export function readThreads(database) {
  const reader = new DatabaseSync(database, {readOnly: true, timeout: 5000});
  try {
    const rows = query => reader.prepare(query).all();
    const projects = ownNames(rows(PROJECTS).map(({id, title, root}) => ({id, title: hideSecrets(title), folder: folderOf(root)})));
    const titles = new Map(projects.map(({id, title}) => [id, title])), folders = new Map(projects.map(({folder, title}) => [folder, title]));
    const found = new Map(rows(THREADS).map(({id, project, ...thread}) => [id, {...thread, project: titles.get(project) ?? '', state: 'idle'}]));
    const bySession = new Map(rows(SESSIONS).filter(row => row.session).map(row => [row.session, row.thread]));
    for (const {key, thread, status} of rows(HELPERS)) {
      setState(found, thread, status);
      if (key.includes(HELPER_MARK)) bySession.set('agent-' + key.slice(key.indexOf(HELPER_MARK) + HELPER_MARK.length), thread);
    }
    for (const {thread, status} of rows(LAST_RUNS)) setState(found, thread, status); // when a thread has turns of its own, the last one gives its state
    return {found, bySession, folders};
  } finally {
    reader.close();
  }
}

// The session files of a project lie in a folder named after its path, with a dash for every other mark.
const folderOf = root => root.replace(/[^A-Za-z0-9]/g, '-');

// The page and the address know a project by its name, so when several have the same one, each after the first gets a number.
function ownNames(projects) {
  const taken = new Set(projects.map(({title}) => title)), used = new Set();
  return projects.map(project => {
    let {title} = project;
    for (let count = 2; used.has(title) || (title !== project.title && taken.has(title)); count += 1) title = `${project.title} (${count})`;
    used.add(title);
    return {...project, title};
  });
}

function setState(found, id, status) {
  if (found.has(id)) found.get(id).state = STATES[status] ?? 'idle';
}

export const parentOf = found => new Map([...found].map(([id, thread]) => [id, thread.parent]));

// Gives the threads above this one, the nearest first. We stop if a thread turns out to be above itself.
export function* parents(above, id) {
  const seen = new Set([id]);
  let up = above.get(id);
  while (above.has(up) && !seen.has(up)) {
    yield up;
    seen.add(up);
    up = above.get(up);
  }
}

// Gives the states again, but an agent that isn't working and has a helper at work is now waiting.
export function withWaiting(above, states) {
  const waiting = new Set([...states].filter(([, state]) => state === 'working').flatMap(([id]) => [...parents(above, id)]));
  return new Map([...states].map(([id, state]) => [id, waiting.has(id) && state !== 'working' ? 'waiting' : state]));
}

// A thread nobody started has its own row. So does each thread it launched. A reader it called for one answer is its helper.
function hasOwnRow(found, id) {
  const {parent, source} = found.get(id);
  return !found.has(parent) || (source === 'mcp' && !found.has(found.get(parent).parent));
}

// Gives the card that each card goes under, or null for the first card of a row.
export function placed(found, ids) {
  const known = new Set(ids), up = parentOf(found);
  return new Map([...known].filter(id => found.has(id)).map(id => [id, cardAbove(found, up, known, id)]));
}

function cardAbove(found, up, known, id) {
  if (hasOwnRow(found, id)) return null;
  for (const above of parents(up, id)) {
    if (known.has(above)) return above;
    if (hasOwnRow(found, above)) return null;
  }
  return null;
}

// Gives the address of a thread in the chat app. We don't use the app's http address, because it asks a browser to pair.
export const link = (environment, id) => `t3code://threads/${quoted(environment)}/${quoted(id)}`;
const quoted = text => encodeURIComponent(text).replace(/[!'()*]/g, mark => '%' + mark.charCodeAt(0).toString(16).toUpperCase());
