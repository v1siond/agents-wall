// We made up these agents for the tests, with their tables, their session files and a whole place to look at.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const TABLES = `
  create table projection_projects (project_id text, title text, workspace_root text, deleted_at text, created_at text);
  create table orchestration_v2_projection_threads (thread_id text, project_id text, title text, created_at text, payload_json text);
  create table orchestration_v2_projection_provider_threads (thread_id text, updated_at text, payload_json text);
  create table orchestration_v2_projection_subagents (subagent_id text, child_thread_id text, status text);
  create table orchestration_v2_projection_runs (thread_id text, ordinal integer, status text);`;

// A ticket as the owners write it, one line per field.
export const ticketText = ({entry, thread = entry, state = 'in progress', roadmap = 'none', ...rest}) =>
  Object.entries({entry, owner: 'the gardener', thread, state, changed: '2 Jan 10:00', 'shows the work': 'none', roadmap, 'pull request': 'none', note: 'the soil is wet', ...rest})
    .map(([field, value]) => `${field}: ${value}\n`).join('');

export class Place {
  constructor(root) {
    this.root = root;
    this.sessions = path.join(root, 'sessions');
    this.tool = path.join(root, 'tool');
    this.art = path.join(root, 'art');
    this.tickets = path.join(root, 'tickets');
    this.pages = path.join(root, 'pages');
    this.names = path.join(root, 'names.tsv');
    [this.sessions, this.tool, this.art, this.tickets, this.pages].forEach(folder => fs.mkdirSync(folder));
    fs.writeFileSync(path.join(this.tool, 'environment-id'), 'env\n');
    this.database = new DatabaseSync(path.join(this.tool, 'statev2.sqlite'));
    this.database.exec(TABLES);
    this.project('garden');
  }

  // Two projects can have the same title, so `name` is what tells them apart here.
  project(name, title = name, created = '2026-01-02') {
    this.database.prepare('insert into projection_projects values (?, ?, ?, null, ?)').run(`p:${name}`, title, `/work.d/${name}`, created);
  }

  agent(name, {parent = null, status = 'completed', text = 'hello', project = 'garden', folder, model} = {}) {
    const add = (table, ...row) => this.database.prepare(`insert into orchestration_v2_projection_${table} values (${row.map(() => '?')})`).run(...row);
    add('threads', `t:${name}`, `p:${project}`, `The ${name}`, '2026-01-02', JSON.stringify({creationSource: 'mcp', lineage: {parentThreadId: parent && `t:${parent}`}}));
    add('provider_threads', `t:${name}`, '1', JSON.stringify({nativeThreadRef: {nativeId: name}}));
    add('runs', `t:${name}`, 1, status);
    this.session(name, {text, model, folder: folder ?? `-work-d-${project}`});
  }

  session(name, {text = 'hello', age = 0, folder, model = 'm'} = {}) {
    const when = Math.floor(Date.now() / 1000) - age, timestamp = new Date(when * 1000).toISOString();
    this.write(name, [{type: 'user', timestamp, message: {content: `Task of ${name}. Go.`}},
      {message: {model, content: [{type: 'text', text}]}, type: 'assistant', timestamp}], when, folder);
  }

  ticket(name, given) {
    fs.writeFileSync(path.join(this.tickets, `${name}.md`), ticketText(given));
  }

  write(name, lines, when, folder) {
    const file = this.file(name, folder);
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, lines.map(line => (typeof line === 'string' ? line : JSON.stringify(line)) + '\n').join(''));
    fs.utimesSync(file, when, when);
  }

  file(name, folder = '-work-d-garden') { return path.join(this.sessions, folder, `${name}.jsonl`); }
}

// Eleven agents with every kind of line, all at fixed times, so two servers that work the same way give the same answer.
export function inventedWall(root) {
  const place = new Place(root), start = Date.UTC(2026, 0, 2, 10) / 1000, stamp = second => new Date((start + second) * 1000).toISOString();
  const words = (text, second, model = 'maker-model-5-6') =>
    ({type: 'assistant', cwd: place.art, timestamp: stamp(second), message: {model, content: [{type: 'text', text}]}});
  const call = (name, input, second) =>
    ({type: 'assistant', cwd: place.art, timestamp: stamp(second), message: {model: 'maker-model-5-6', content: [{type: 'tool_use', name, input}]}});
  const user = (content, second) => ({type: 'user', timestamp: stamp(second), message: {content}});
  for (const name of ['a.png', 'b.jpg', 'film.mp4', 'row 4 (b).png', 'secrets/c.png', 'my-token.png']) {
    const file = path.join(place.art, name);
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, 'picture');
    fs.utimesSync(file, start, start);
  }
  const tree = {gardener: [null, 'completed'], planner: ['gardener', 'completed'], digger: ['planner', 'running'], sower: ['planner', 'running'],
    checker: ['sower', 'running'], painter: ['gardener', 'running'], idler: ['gardener', 'failed'], stopper: ['painter', 'interrupted']};
  Object.entries(tree).forEach(([name, [parent, status]]) => place.agent(name, {parent, status}));
  place.agent('password: hunter2x', {status: 'running'});
  const lines = {
    gardener: [user('Plan the garden. Then stop.', 0), words('The beds lie north to south.', 1), words('Password: hunter2x\nThe gate is blue.', 2)],
    planner: [user([{type: 'text', text: 'Draw the beds.'}], 0), {type: 'custom-title', customTitle: 'Beds'}, words(`See ${place.art}/a.png and the plan.`, 3),
      call('t3', {}, 4), call('mcp__t3-code__delegate_task', {task: 'Dig bed 4.\nThe key: \nquartz88'}, 5)],
    digger: [words('one', 1, 5), words('half an emoji \ud83d and a whole one \u{1f331}', 2), '{"type":"assistant","mess', '[1,2]', '"x"',
      `{"type":"assistant","timestamp":"${stamp(3)}","message":{"model":NaN,"content":[{"type":"text","text":"NaN stays a word"}]}}`,
      {type: 'assistant', timestamp: stamp(4), message: {content: []}}, {type: 'assistant', timestamp: 5, message: {model: 'm', content: []}},
      {type: 'custom-title', customTitle: 5}, {type: 'agent-name', agentName: 'Digger'}, words('  spaces around \u00a0', 6)],
    sower: [user('Sow.', 0), call('Bash', {command: 'cd . && convert a.png b.jpg; play film.mp4; ls none.png secrets/c.png my-token.png'}, 1),
      call('Read', {file_path: `${place.art}/row 4 (b).png`}, 2), call('Read', {file_path: `${place.art}/notes.txt`}, 3),
      ...Array.from({length: 20}, (_, n) => words(`Seed ${n} lies in bed ${n % 4}.`, 10 + n)), user([{type: 'tool_result', content: 'secret things'}], 60)],
    checker: [words('```\ncode\n```\n| key |\n|---|\n| quartz88 |\n\nAll good.', 1), words('Contraseña：ciruelo\nпароль: кварц\nÉ8ñandú is a bird', 2),
      words('[P](t3-thread://v2/56565656-aaaa-4bbb-8ccc-787878787878/thread:subagent:a1b2c3d4e5f607182) is done', 3), words('x'.repeat(700), 4)],
    painter: [words('', 1), {...call('Bash', {command: 'W=$HOME/art; ls "$W/a.png" *.png'}, 2), cwd: null}, words('Red, then blue.', 3, '<synthetic>')],
    idler: [], stopper: ['', 'nothing here'],
  };
  Object.entries(lines).forEach(([name, given], count) => place.write(name, given, start + 100 + count));
  place.write('password: hunter2x', [words('Fine.', 1)], start + 200);
  place.write('loose', [user('Sweep the path. Now.', 0), words('Swept.', 1)], start + 300);
  place.write('loose/subagents/agent-a1', [user('Hold the broom', 0), words('Held.', 1)], start + 301);
  fs.writeFileSync(place.names, '# a note\nt:sower\tThe one who sows\nloose\t\n');
  return place;
}

// Gives the answer without anything that depends on the hour, on the order of a folder or on the length of its name.
export function comparable({trouble, unread, every, agents, cards}) {
  // The first program knew no tickets.
  const plainAgents = agents.map(({ticket, ...agent}) => agent).sort((a, b) => (a.id < b.id ? -1 : 1));
  const plainCards = Object.fromEntries(Object.entries(cards).sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([id, {model, wrote, entries}]) => [id, {model, wrote, entries: entries.map(({id: place, ...entry}) => entry)}]));
  return {trouble, unread, every, agents: plainAgents, cards: plainCards};
}
