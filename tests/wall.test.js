import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { HIDDEN, Stream } from '../sessions.js';
import * as wall from '../wall.js';
import * as windows from '../windows.js';
import { Place, comparable, inventedWall } from './invented.js';

const LINK = 't3code:' + '//threads/env/t%3Apainter';

function folder(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wall-')));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  return root;
}

function begin(t, make = root => new Place(root)) {
  const place = make(folder(t));
  t.after(() => place.database.close());
  const made = new wall.Wall({sessions: place.sessions, chatTool: place.tool, pictures: [place.art], tickets: [place.tickets], pages: [place.pages], roadmaps: ['all', 'garden/plans', 'not-there-yet'].map(name => path.join(place.pages, name))}, place.names);
  const look = async (...opened) => {
    made.openRows(opened);
    await made.lookSafely();
    return made.snapshot(0, made.started);
  };
  return {place, made, look};
}

const byId = found => Object.fromEntries(found.agents.map(agent => [agent.id, agent]));
const each = (found, pick) => Object.fromEntries(found.agents.map(agent => [agent.id, pick(agent)]));
const cardsOf = found => Object.keys(found.cards).sort();

describe('looking at every agent', () => {
  test('we list every agent and only send the threads of those at work', async t => {
    const {place, look} = begin(t);
    place.agent('manager');
    place.agent('director', {parent: 'manager'});
    place.agent('painter', {parent: 'director', status: 'running'});
    place.agent('old', {parent: 'manager'});
    const found = await look();
    assert.deepEqual(each(found, one => [one.state, one.row, one.parent]), {
      't:manager': ['waiting', 't:manager', null], 't:director': ['waiting', 't:director', null],
      't:painter': ['working', 't:director', 't:director'], 't:old': ['done', 't:old', null]});
    assert.deepEqual(cardsOf(found), ['t:director', 't:manager', 't:painter']);
    assert.equal(byId(found)['t:painter'].opens, true);
    assert.ok(!JSON.stringify(found).includes('t3code:'), 'if the page has the link, the browser asks first');
  });

  test("a thread we open shows what it wrote before, and we drop it once it's closed", async t => {
    const {place, made, look} = begin(t);
    place.agent('old');
    assert.deepEqual(cardsOf(await look()), []);
    assert.equal((await look('t:old')).cards['t:old'].entries[0].text, 'hello');
    made.opened.set('t:old', Date.now() / 1000 - wall.OPEN_KEPT_SECONDS - 1);
    assert.deepEqual(cardsOf(await look()), []);
    assert.deepEqual(cardsOf(await look('t:old')), ['t:old']);
  });

  test('the page only gets what changed since it last asked', async t => {
    const {place, made, look} = begin(t);
    place.agent('one', {status: 'running'});
    place.agent('two', {status: 'running'});
    const seen = (await look()).changed;
    place.session('two', {text: 'a longer text than before'});
    await look();
    assert.deepEqual(cardsOf(made.snapshot(seen, made.started)), ['t:two']);
    assert.deepEqual(cardsOf(made.snapshot(seen, 5)), ['t:one', 't:two']);
  });

  test("an agent the chat app doesn't know counts as working if it wrote in the last two minutes", async t => {
    const {place, look} = begin(t);
    place.session('fresh', {age: 60});
    place.session('quiet', {age: 180});
    place.session('fresh/subagents/agent-a1', {age: 180});
    const found = await look(), agents = byId(found);
    assert.deepEqual(each(found, one => one.state), {fresh: 'working', quiet: 'done', 'agent-a1': 'done'});
    assert.equal(agents.fresh.opens, false);
    assert.deepEqual([agents['agent-a1'].parent, agents.fresh.name], ['fresh', 'Task of fresh']);
  });

  test("an agent the chat app doesn't know is waiting while its helper works", async t => {
    const {place, look} = begin(t);
    place.session('parent', {age: 600});
    place.session('parent/subagents/agent-a1', {age: 10});
    assert.equal(byId(await look()).parent.state, 'waiting');
  });

  test('the name we gave by hand wins, and a bad byte in the file does no harm', async t => {
    const {place, look} = begin(t);
    place.agent('one');
    fs.writeFileSync(place.names, Buffer.from('# note\nt:one\tAnimaci\u00f3n\n', 'latin1'));
    assert.ok(byId(await look())['t:one'].name.startsWith('Animaci'));
  });

  test('we hide a key in a title or in a task', async t => {
    const {place, made, look} = begin(t);
    place.agent('password: hunter2x');
    place.session('lone');
    const stream = new Stream(place.file('lone'), made.find);
    stream.title = 'password: hunter2x';
    made.streams.set('lone', stream);
    assert.deepEqual([...new Set((await look()).agents.map(one => one.name))], [HIDDEN]);
  });

  test("we say which card we can't read and go on with the others", async t => {
    const {place, made, look} = begin(t), read = made.readCard.bind(made), now = Date.now() / 1000;
    place.agent('one', {status: 'running'});
    place.agent('two', {status: 'running'});
    made.readCard = (key, agent) => {
      if (key === 't:two') throw new Error('Permission denied');
      read(key, agent);
    };
    fs.utimesSync(place.file('one'), now, now);
    fs.utimesSync(place.file('two'), now + 1, now + 1);
    const found = await look();
    assert.deepEqual(cardsOf(found), ['t:one']);
    assert.match(found.trouble, /The two/);
  });

  test("the other agents stay on the wall when we can't read a file", async t => {
    const {place, look} = begin(t);
    place.agent('one', {status: 'running'});
    place.session('closed');
    fs.chmodSync(place.file('closed'), 0);
    fs.symlinkSync(path.join(place.root, 'nowhere'), place.file('gone'));
    const found = await look();
    assert.deepEqual(Object.keys(byId(found)).sort(), ['closed', 't:one']);
    assert.ok(found.cards['t:one']);
  });

  test('the other agents stay on the wall when a session has an odd shape', async t => {
    const {place, look} = begin(t), now = Date.now() / 1000;
    place.agent('one', {status: 'running', text: 'half an emoji \ud83d'});
    place.write('null', [{type: 'user', message: {content: null}}], now);
    place.write('plain', [{type: 'user', message: {content: ['text']}}], now);
    place.write('number', [{type: 'custom-title', customTitle: 5}], now);
    const found = await look();
    assert.deepEqual(Object.keys(byId(found)).sort(), ['null', 'number', 'plain', 't:one']);
    assert.ok(found.cards['t:one']);
    assert.equal(JSON.parse(wall.asJson(found)).cards['t:one'].entries[0].text, 'half an emoji ?');
  });

  test('the page can still read the answer when the model is a number', async t => {
    const {place, look} = begin(t), file = place.file('two');
    place.agent('one', {status: 'running'});
    place.agent('two', {status: 'running'});
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"model":"m"', '"model":NaN'));
    const {cards} = JSON.parse(wall.asJson(await look()));
    assert.deepEqual([cards['t:two'].model, cards['t:two'].entries[0].text, Object.keys(cards).sort()], ['', 'hello', ['t:one', 't:two']]);
  });

  test('we say what failed, and the next look works again', async t => {
    const {place, made, look} = begin(t), good = made.listAgents;
    place.agent('one', {status: 'running'});
    made.listAgents = () => { throw new RangeError('broken'); };
    assert.match((await look()).trouble, /RangeError/);
    made.listAgents = good;
    const found = await look();
    assert.deepEqual([found.trouble, cardsOf(found)], ['', ['t:one']]);
  });

  // The first program gave the id of each model. We changed those to the names a person says, and nothing else in its answer.
  test('the answer is the same one the first program of the wall gave for the same agents, card for card', async t => {
    const {place, look} = begin(t, inventedWall);
    await look();
    const found = JSON.parse(wall.asJson(await look('t:idler', 'loose')).toString().replaceAll(place.root, '<root>'));
    const known = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'known-answer.json'), 'utf8'));
    assert.deepEqual(comparable(found), known);
  });
});

describe('one project at a time', () => {
  function twoProjects(t) {
    const begun = begin(t), {place} = begun, now = Date.now() / 1000;
    place.project('bakery');
    place.agent('planner', {status: 'completed'});
    place.agent('digger', {parent: 'planner', status: 'running'});
    place.agent('baker', {status: 'running', project: 'bakery'});
    fs.utimesSync(place.file('digger'), now + 5, now + 5);
    return {...begun, of: project => begun.made.snapshot(0, begun.made.started, project)};
  }
  const ids = found => found.agents.map(agent => agent.id).sort();

  test('each project shows its own agents and cards', async t => {
    const {look, of} = twoProjects(t);
    await look();
    assert.deepEqual([of('garden').project, ids(of('garden')), cardsOf(of('garden'))], ['garden', ['t:digger', 't:planner'], ['t:digger', 't:planner']]);
    assert.deepEqual([of('bakery').project, ids(of('bakery')), cardsOf(of('bakery'))], ['bakery', ['t:baker'], ['t:baker']]);
  });

  test('every project is listed by name with its count of agents at work, the quiet ones too', async t => {
    const {place, look, of} = twoProjects(t);
    place.project('attic');
    place.agent('sweeper', {project: 'attic', folder: '-work-e-attic'}); // its folder is read last, so only the sorting puts it first
    await look();
    const row = [{name: 'attic', atWork: 0}, {name: 'bakery', atWork: 1}, {name: 'garden', atWork: 2}];
    assert.deepEqual([of('garden').projects, of('bakery').projects], [row, row]);
  });

  test('with no project asked the one that wrote last is shown, and an unknown one shows no agent', async t => {
    const {look, of} = twoProjects(t);
    await look();
    assert.equal(of('').project, 'garden');
    const unknown = of('cellar');
    assert.deepEqual([unknown.project, unknown.agents, unknown.cards, unknown.projects.length], ['', [], {}, 2]);
  });

  test('two projects with the same title stay two, and the later one gets a number', async t => {
    const {place, look, of} = twoProjects(t);
    place.project('allotment', 'garden', '2026-01-03');
    place.project('orchard', 'garden (2)', '2026-01-04');
    place.agent('raker', {project: 'allotment'});
    place.agent('picker', {project: 'orchard'});
    await look();
    assert.deepEqual(of('garden').projects.map(one => one.name), ['bakery', 'garden', 'garden (2)', 'garden (3)']);
    assert.deepEqual([ids(of('garden')), ids(of('garden (2)')), ids(of('garden (3)'))], [['t:digger', 't:planner'], ['t:picker'], ['t:raker']]);
  });

  test('two projects whose titles are hidden stay two', async t => {
    const {place, look, of} = twoProjects(t);
    place.project('a', 'password: hunter2x');
    place.project('b', 'password: hunter3x');
    place.agent('one', {project: 'a'});
    place.agent('two', {project: 'b'});
    await look();
    assert.deepEqual([ids(of(HIDDEN)), ids(of(`${HIDDEN} (2)`))], [['t:one'], ['t:two']]);
  });

  test('when the settings still have the folder of one project, the page gets a sentence about it', async t => {
    const {place, made, look} = begin(t);
    place.agent('painter');
    assert.equal((await look()).trouble, '');
    made.sessionFiles = path.join(place.sessions, '-work-d-garden');
    const found = await look();
    assert.deepEqual(found.agents, []);
    assert.match(found.trouble, /settings\.json, sessions has to be the folder above/);
  });

  test('a thread stays in its project wherever its session lies, and its helpers with it', async t => {
    const {place, look, of} = twoProjects(t);
    place.agent('roamer', {project: 'bakery', folder: '-somewhere-else'});
    place.session('roamer/subagents/agent-a1', {folder: '-somewhere-else'});
    await look();
    assert.deepEqual(ids(of('bakery')), ['agent-a1', 't:baker', 't:roamer']);
  });

  test('a session with no thread is in the project of its folder, and in none when no project has that folder', async t => {
    const {place, made, look, of} = twoProjects(t);
    place.session('loose', {folder: '-work-d-bakery'});
    place.session('stray', {folder: '-somewhere-else'});
    await look();
    assert.deepEqual(ids(of('bakery')), ['loose', 't:baker']);
    assert.equal(made.agents.has('stray'), false);
  });

  test('a thread started from another project has a row of its own', async t => {
    const {place, look, of} = twoProjects(t);
    place.agent('miller', {parent: 'digger', status: 'running', project: 'bakery'});
    await look();
    const {row, parent} = byId(of('bakery'))['t:miller'];
    assert.deepEqual([row, parent], ['t:miller', null]);
    assert.equal(byId(of('garden'))['t:digger'].row, 't:digger');
  });
});

describe('the model of a card', () => {
  test('a card has the model its agent runs on, by a name a person would say', async t => {
    const {place, look} = begin(t);
    const models = {digger: 'maker-spade-5-6', sower: 'maker-seed-5', baker: 'maker-oven-4-1-20260102', miller: 'maker-stone-5-20260102', raker: 'maker-rake-5-6[1m]', picker: 'gpx-5.5-fruit', carter: 'cart'};
    Object.entries(models).forEach(([name, model]) => place.agent(name, {status: 'running', model}));
    const {cards} = await look();
    assert.deepEqual(Object.fromEntries(Object.entries(cards).map(([id, card]) => [id.slice(2), card.model])),
      {digger: 'Spade 5.6', sower: 'Seed 5', baker: 'Oven 4.1', miller: 'Stone 5', raker: 'Rake 5.6', picker: 'Gpx 5.5 fruit', carter: 'Cart'});
  });

  test('the model is the one of the last answer, and it is empty when the thread gives none', async t => {
    const {place, look} = begin(t), now = Date.now() / 1000;
    const answer = (model, text) => ({type: 'assistant', timestamp: new Date(now * 1000).toISOString(), message: {model, content: [{type: 'text', text}]}});
    place.agent('digger', {status: 'running'});
    place.agent('sower', {status: 'running'});
    place.write('digger', [answer('maker-spade-5-5', 'one'), answer('maker-spade-5-6', 'two')], now);
    place.write('sower', [{type: 'user', timestamp: new Date(now * 1000).toISOString(), message: {content: 'Sow.'}}], now);
    const {cards} = await look();
    assert.deepEqual([cards['t:digger'].model, cards['t:sower'].model], ['Spade 5.6', '']);
  });

  test('the model changes on the card when a new answer comes from another one', async t => {
    const {place, look} = begin(t), timestamp = new Date().toISOString();
    place.agent('digger', {status: 'running', model: 'maker-spade-5-5'});
    assert.equal((await look()).cards['t:digger'].model, 'Spade 5.5');
    const [file] = fs.globSync(path.join(place.root, '**', 'digger.jsonl'));
    fs.appendFileSync(file, JSON.stringify({type: 'assistant', timestamp, message: {model: 'maker-seed-5-6', content: [{type: 'text', text: 'two'}]}}) + '\n');
    assert.equal((await look()).cards['t:digger'].model, 'Seed 5.6');
  });

  test('a model that looks like a key is hidden on the card', async t => {
    const {place, look} = begin(t);
    const models = {digger: 'password: hunter2x', sower: '/work/.env', baker: 'provider/token=hunter2x/maker-spade-5-6', miller: '['.repeat(30000)};
    Object.entries(models).forEach(([name, model]) => place.agent(name, {status: 'running', model}));
    const {cards} = await look();
    Object.keys(models).forEach(name => assert.equal(cards[`t:${name}`].model, HIDDEN, name));
  });

  test('a model that comes through a provider has the same name', async t => {
    const {place, look} = begin(t);
    const models = {digger: 'us.maker.spade-5-6-v1:0', sower: 'provider/maker/spade-5.6', baker: 'arn:garden:123456789012:profile/us.maker.spade-5-6-20260102-v1:0'};
    Object.entries(models).forEach(([name, model]) => place.agent(name, {status: 'running', model}));
    const {cards} = await look();
    Object.keys(models).forEach(name => assert.equal(cards[`t:${name}`].model, 'Spade 5.6', name));
  });

  test("a line with a time that can't be a time doesn't empty the card", async t => {
    const {place, look} = begin(t), now = Date.now() / 1000;
    place.agent('digger', {status: 'running'});
    place.write('digger', [{type: 'assistant', timestamp: new Date().toISOString(), message: {model: 'maker-spade-5-6', content: [{type: 'text', text: 'one'}]}},
      {type: 'user', timestamp: '2026-13-45T99:00:00Z', message: {content: 'x'}}], now);
    const {model, entries} = (await look()).cards['t:digger'];
    assert.deepEqual([model, entries.length], ['Spade 5.6', 1]);
  });
});

describe('the ticket of a card', () => {
  test('a card has its ticket and says what it opens, and never where that is', async t => {
    const {place, look} = begin(t), roadmap = path.join(place.pages, 'roadmap.html');
    fs.writeFileSync(roadmap, 'the roadmap');
    place.agent('digger', {status: 'running'});
    place.agent('sower', {status: 'running'});
    place.agent('baker', {status: 'running'});
    place.session('loose');
    place.ticket('dig', {entry: 'The digger', state: 'ready for review', roadmap});
    place.ticket('bake', {entry: 'The baker', 'pull request': 'https://code.example/garden/pull/4'});
    const found = await look();
    assert.deepEqual(each(found, one => one.ticket), {
      't:digger': {name: 'The digger', state: 'ready for review', roadmap: true, pull: false},
      't:baker': {name: 'The baker', state: 'in progress', roadmap: false, pull: true}, 't:sower': null, loose: null});
    assert.ok(!JSON.stringify(found).includes(place.root));
  });

  test('a ticket that changes shows at the next look', async t => {
    const {place, look} = begin(t);
    place.agent('digger', {status: 'running'});
    assert.equal(byId(await look())['t:digger'].ticket, null);
    place.ticket('dig', {entry: 'The digger'});
    assert.equal(byId(await look())['t:digger'].ticket.state, 'in progress');
    place.ticket('dig', {entry: 'The digger', state: 'completed'});
    assert.equal(byId(await look())['t:digger'].ticket.state, 'completed');
  });
});

describe('the settings', () => {
  const read = (t, text) => {
    const file = path.join(folder(t), 'settings.json');
    if (text !== null) fs.writeFileSync(file, text);
    return wall.readSettings(file);
  };

  test('the folders come from the file, with the home folder filled in', t => {
    process.env.WALL_ART = '/art';
    t.after(() => { delete process.env.WALL_ART; });
    assert.deepEqual(read(t, '{"sessions": "~/sessions", "chat_tool": "$HOME/tool", "pictures": ["$WALL_ART/a", "/b"]}'),
      {sessions: `${os.homedir()}/sessions`, chatTool: `${os.homedir()}/tool`, pictures: ['/art/a', '/b'], tickets: [], pages: [], roadmaps: [], projectRoadmaps: {}, linkedFiles: ''});
    const {tickets, pages} = read(t, '{"sessions": "/a", "chat_tool": "/b", "pictures": [], "tickets": ["$WALL_ART/tickets"], "pages": ["~/pages"]}');
    assert.deepEqual([tickets, pages], [['/art/tickets'], [`${os.homedir()}/pages`]]);
    assert.deepEqual(read(t, '{"sessions": "/a", "chat_tool": "/b", "pictures": [], "roadmaps": ["$WALL_ART/roadmap"]}').roadmaps, ['/art/roadmap']);
    assert.equal(read(t, '{"sessions": "/a", "chat_tool": "/b", "pictures": [], "linked_files": "$WALL_ART/linked.json"}').linkedFiles, '/art/linked.json');
    assert.deepEqual(read(t, '{"sessions": "/a", "chat_tool": "/b", "pictures": [], "project_roadmaps": {"garden": "$WALL_ART/garden/index.html"}}').projectRoadmaps, {garden: '/art/garden/index.html'});
  });

  test("we say it in words when the file is missing or a folder isn't in it", t => {
    for (const text of [null, '{', '[]', '{"sessions": "/a", "chat_tool": "/b"}', '{"sessions": 1, "chat_tool": "/b", "pictures": []}',
      '{"sessions": "/a", "chat_tool": "/b", "pictures": "/c"}',
      '{"sessions": "/a", "chat_tool": "/b", "pictures": [], "tickets": "/c"}', '{"sessions": "/a", "chat_tool": "/b", "pictures": [], "pages": [1]}',
      '{"sessions": "/a", "chat_tool": "/b", "pictures": [], "roadmaps": "/c"}', '{"sessions": "/a", "chat_tool": "/b", "pictures": [], "roadmaps": [1]}',
      '{"sessions": "/a", "chat_tool": "/b", "pictures": [], "linked_files": ["/c"]}',
      ...['["/c"]', '"/c"', 'null', '{"garden": 1}'].map(given => `{"sessions": "/a", "chat_tool": "/b", "pictures": [], "project_roadmaps": ${given}}`)]) {
      assert.throws(() => read(t, text), /settings\.json/, String(text));
    }
  });
});

describe('the server', () => {
  async function serve(t, answer = '') {
    const {place, made, look} = begin(t), handed = [], shown = [];
    const server = wall.makeServer(made, [place.art], async link => { handed.push(link); return answer; }, async page => { shown.push(page); return answer; });
    await new Promise(ready => wall.listen(server, 0, ready));
    t.after(() => { server.closeAllConnections(); server.close(); });
    const {port, address} = server.address();
    fs.writeFileSync(path.join(place.art, 'film.mp4'), '0123456789');
    const send = (method, address, headers = {}) => new Promise((resolve, reject) => {
      http.request({host: '127.0.0.1', port, method, path: address, headers, agent: false}, async reply => {
        resolve({status: reply.statusCode, body: Buffer.concat(await reply.toArray()).toString(), headers: reply.headers});
      }).on('error', reject).end();
    });
    return {place, made, look, handed, shown, port, address, get: (address, headers) => send('GET', address, headers),
      post: (address, origin = `http://127.0.0.1:${port}`) => send('POST', address, {Origin: origin})};
  }

  test('a click gives Windows the link of that thread', async t => {
    const {place, look, handed, post} = await serve(t);
    place.agent('painter', {status: 'running'});
    await look();
    assert.equal((await post('/open?id=t%3Apainter')).status, 200);
    assert.deepEqual(handed, [LINK]);
  });

  test('we only open a thread that is on the wall, and only for our own page', async t => {
    const {place, look, handed, get, post} = await serve(t);
    place.agent('painter', {status: 'running'});
    place.session('loose');
    await look();
    for (const address of ['/open', '/open?id=t%3Aother', '/open?id=loose', '/open?id=calc.exe', '/open?id=t%3Apainter%26calc',
      `/open?id=${encodeURIComponent(LINK)}`]) {
      assert.equal((await post(address)).status, 403, address);
    }
    assert.equal((await post('/open?id=t%3Apainter', 'https://other.example')).status, 403);
    assert.equal((await get('/open?id=t%3Apainter')).status, 404);
    assert.equal((await post('/cards.json')).status, 404);
    assert.deepEqual(handed, []);
  });

  test('the page gets what Windows answered', async t => {
    const {place, look, post} = await serve(t, 'The system cannot find the file specified.');
    place.agent('painter', {status: 'running'});
    await look();
    const {status, body} = await post('/open?id=t%3Apainter');
    assert.deepEqual([status, body], [502, 'The system cannot find the file specified.\n']);
  });

  test('a link with a mark the shell reads as its own never reaches Windows', async () => {
    const handOver = link => windows.handOver(link, '/no/such/program'); // so nothing opens on the screen if the check is broken
    for (const end of ['a&calc', 'a"b', 'a b', 'a%20b\n', 'a|b', 'a^b']) {
      await assert.rejects(handOver(LINK.replace('t%3Apainter', end)), /isn't the link of a thread/, end);
    }
    await assert.rejects(handOver('http://x/env/a'), /isn't the link of a thread/);
    await assert.rejects(handOver('t3code:' + '//pair/env/a'), /isn't the link of a thread/);
  });

  test('a click opens the ticket, its roadmap and its pull request by what the ticket says', async t => {
    const {place, look, shown, handed, post} = await serve(t), roadmap = path.join(place.pages, 'roadmap.html'), pull = 'https://code.example/garden/pull/4';
    fs.writeFileSync(roadmap, 'the roadmap');
    place.agent('digger', {status: 'running'});
    place.ticket('dig', {entry: 'The digger', roadmap, 'pull request': pull});
    await look();
    for (const what of ['ticket', 'roadmap', 'pull']) assert.equal((await post(`/ticket?id=t%3Adigger&what=${what}`)).status, 200, what);
    assert.deepEqual([shown, handed], [[path.join(place.tickets, 'dig.md'), roadmap, pull], []]);
  });

  test('a roadmap that became a link to a file outside since our last look stays closed', async t => {
    const {place, look, shown, post} = await serve(t), roadmap = path.join(place.pages, 'roadmap.html'), outside = path.join(place.root, 'outside.html');
    [roadmap, outside].forEach(file => fs.writeFileSync(file, 'x'));
    place.agent('digger', {status: 'running'});
    place.ticket('dig', {entry: 'The digger', roadmap});
    await look();
    fs.rmSync(roadmap);
    fs.symlinkSync(outside, roadmap);
    assert.equal((await post('/ticket?id=t%3Adigger&what=roadmap')).status, 403);
    assert.deepEqual(shown, []);
  });

  test('the page can only name a card and one of the three things', async t => {
    const {place, look, shown, get, post} = await serve(t);
    place.agent('digger', {status: 'running'});
    place.agent('sower', {status: 'running'});
    place.ticket('dig', {entry: 'The digger'});
    await look();
    for (const address of ['/ticket', '/ticket?id=t%3Adigger', '/ticket?id=t%3Asower&what=ticket', '/ticket?id=t%3Aother&what=ticket', '/ticket?id=t%3Adigger&what=roadmap',
      '/ticket?id=t%3Adigger&what=constructor', `/ticket?id=t%3Adigger&what=${place.tickets}/dig.md`, `/ticket?path=${place.tickets}/dig.md`]) {
      assert.equal((await post(address)).status, 403, address);
    }
    assert.equal((await post('/ticket?id=t%3Adigger&what=ticket', 'https://other.example')).status, 403);
    assert.equal((await get('/ticket?id=t%3Adigger&what=ticket')).status, 404);
    assert.deepEqual(shown, []);
  });

  // The roadmap of everything is in one folder and the garden's is in another, and they lead to each other by their links.
  async function withRoadmap(t) {
    const served = await serve(t), {place} = served;
    const page = (name, text) => {
      fs.mkdirSync(path.dirname(path.join(place.pages, name)), {recursive: true});
      fs.writeFileSync(path.join(place.pages, name), text);
    };
    page('all/index.html', '<a href="../garden/plans/index.html">The garden</a>');
    page('garden/plans/index.html', '<a href="the beds/index.html">The beds</a>');
    page('garden/plans/the beds/index.html', '<a href="../../../all/index.html">All</a>');
    return {...served, page};
  }

  test('the roadmap opens on the first page, and every link leads on as it is written', async t => {
    const {get} = await withRoadmap(t), sent = await get('/roadmap'), visited = [];
    assert.equal(sent.status, 302);
    let address = sent.headers.location;
    for (let step = 0; step < 4; step += 1) {
      const {status, body, headers} = await get(address);
      assert.deepEqual([status, headers['content-type']], [200, 'text/html; charset=utf-8'], address);
      visited.push(address);
      address = new URL(/href="([^"]+)"/.exec(body)[1], `http://wall${address}`).pathname;
    }
    assert.deepEqual(visited, ['/roadmap/all/index.html', '/roadmap/garden/plans/index.html', '/roadmap/garden/plans/the%20beds/index.html', '/roadmap/all/index.html']);
  });

  test("the first page opens when its folder has signs in its name that an address can't hold", async t => {
    const {place, made, get, page} = await withRoadmap(t);
    page('every café #1/index.html', 'open');
    made.roadmaps = ['every café #1', 'all'].map(name => path.join(place.pages, name));
    assert.equal((await get((await get('/roadmap')).headers.location)).body, 'open');
  });

  test('the first page opens when a listed folder is a link, and when the folders only share the root of the disk', async t => {
    const {place, made, get} = await withRoadmap(t), listed = path.join(place.pages, 'listed'), all = path.join(place.pages, 'all');
    fs.symlinkSync(all, listed);
    for (const [folders, address] of [[[listed], '/roadmap/index.html'], [[all, '/not-there-either'], `/roadmap${all}/index.html`]]) {
      made.roadmaps = folders;
      const {location} = (await get('/roadmap')).headers;
      assert.equal(location, address);
      assert.equal((await get(location)).status, 200);
    }
  });

  test('the roadmap of a project opens first when it has one, and the central page opens for every other project', async t => {
    const {place, made, get} = await withRoadmap(t), leads = async project => (await get(`/roadmap${project}`)).headers.location;
    made.projectRoadmaps = {garden: path.join(place.pages, 'garden/plans/index.html'), 'the bakery & co': path.join(place.pages, 'garden/plans/the beds/index.html'),
      mill: path.join(place.pages, 'garden/plans/not-there-yet.html')};
    assert.equal(await leads('?project=garden'), '/roadmap/garden/plans/index.html');
    assert.equal(await leads('?project=the%20bakery%20%26%20co'), '/roadmap/garden/plans/the%20beds/index.html');
    for (const project of ['', '?project=', '?project=mill', '?project=farm', '?project=constructor', '?project=__proto__']) assert.equal(await leads(project), '/roadmap/all/index.html', project);
  });

  test("a project's roadmap passes the same check as every other page", async t => {
    const {place, made, get, page} = await withRoadmap(t), outside = path.join(place.root, 'outside.html'), link = path.join(place.pages, 'garden/plans/link.html');
    fs.writeFileSync(outside, 'outside');
    fs.symlinkSync(outside, link);
    page('garden/index.html', 'in a folder that is not listed');
    page('garden/plans/token.html', 'a secret name');
    for (const own of [outside, link, path.join(place.pages, 'garden/index.html'), path.join(place.pages, 'garden/plans/token.html'), path.join(place.pages, 'garden/plans')]) {
      made.projectRoadmaps = {garden: own};
      assert.equal((await get('/roadmap?project=garden')).headers.location, '/roadmap/all/index.html', own);
    }
    const own = path.join(place.pages, 'garden/plans/index.html');
    assert.equal((await get(`/roadmap?project=${encodeURIComponent(own)}`)).headers.location, '/roadmap/all/index.html');
    made.projectRoadmaps = {garden: own};
    assert.equal((await get('/roadmap?project=garden')).headers.location, '/roadmap/garden/plans/index.html');
  });

  test('the page knows about a roadmap of its project when there is no central page', async t => {
    const {place, made, get} = await withRoadmap(t), has = project => made.snapshot(0, made.started, project).roadmap;
    place.project('bakery');
    place.agent('digger', {status: 'running'});
    place.agent('baker', {status: 'running', project: 'bakery'});
    await made.lookSafely();
    fs.rmSync(path.join(place.pages, 'all'), {recursive: true});
    made.projectRoadmaps = {garden: path.join(place.pages, 'garden/plans/index.html')};
    assert.deepEqual([has('garden'), has('bakery')], [true, false]);
    assert.deepEqual([(await get('/roadmap?project=garden')).status, (await get('/roadmap?project=bakery')).status], [302, 404]);
  });

  // The films are in the folder of the drawings, and the roadmap's folder leads there by a link.
  async function withFilms(t) {
    const served = await withRoadmap(t), {place} = served;
    fs.mkdirSync(path.join(place.art, 'films'));
    fs.symlinkSync(path.join(place.art, 'films'), path.join(place.pages, 'the films'));
    const art = (name, text) => fs.writeFileSync(path.join(place.art, 'films', name), text);
    art('dig.mp4', '0123456789');
    art('bed 4.PNG', 'a drawing');
    return {...served, art};
  }

  test("a roadmap's film and drawing open when they are in a folder the cards may show", async t => {
    const {get} = await withFilms(t), film = await get('/roadmap/the%20films/dig.mp4'), drawing = await get('/roadmap/the%20films/bed%204.PNG');
    assert.deepEqual([film.status, film.headers['content-type'], film.headers['accept-ranges'], film.body], [200, 'video/mp4', 'bytes', '0123456789']);
    assert.deepEqual([drawing.status, drawing.headers['content-type'], drawing.body], [200, 'image/png', 'a drawing']);
  });

  test("a roadmap's film gives the part the browser asks for, so it can be played from any place", async t => {
    const {get} = await withFilms(t), part = async Range => {
      const {status, headers, body} = await get('/roadmap/the%20films/dig.mp4', {Range});
      return [status, headers['content-range'], body];
    };
    assert.deepEqual(await part('bytes=2-5'), [206, 'bytes 2-5/10', '2345']);
    assert.deepEqual(await part('bytes=7-'), [206, 'bytes 7-9/10', '789']);
    assert.deepEqual(await part('bytes=2-999'), [206, 'bytes 2-9/10', '23456789']);
    for (const beyond of ['bytes=20-', 'bytes=10-', 'bytes=5-2']) assert.equal((await part(beyond))[0], 416, beyond);
    for (const other of ['bytes=-3', 'bytes=0-1,4-5', 'bytes=x']) assert.deepEqual(await part(other), [200, undefined, '0123456789'], other);
  });

  test('nothing else opens beside a film, and no film opens from a folder the cards may not show', async t => {
    const {place, get, page, art} = await withFilms(t), outside = path.join(place.root, 'outside.mp4');
    ['notes.md', 'table.csv', 'page.html', 'plain'].forEach(name => art(name, 'closed'));
    fs.mkdirSync(path.join(place.art, 'films', 'secrets'));
    art('secrets/dig.mp4', 'closed');
    fs.writeFileSync(outside, 'closed');
    fs.symlinkSync(outside, path.join(place.art, 'films', 'link.mp4'));
    fs.symlinkSync(path.join(place.art, 'films', 'notes.md'), path.join(place.art, 'films', 'notes.mp4'));
    fs.symlinkSync(path.join(place.art, 'films', 'secrets', 'dig.mp4'), path.join(place.art, 'films', 'plain.mp4'));
    fs.symlinkSync(path.join(place.art, 'films', 'dig.mp4'), path.join(place.art, 'films', 'token.mp4'));
    page('garden/plans/own.mp4', 'closed');
    for (const name of ['the%20films/notes.md', 'the%20films/table.csv', 'the%20films/page.html', 'the%20films/plain', 'the%20films', 'the%20films/', 'the%20films/secrets/dig.mp4', 'the%20films/link.mp4', 'the%20films/notes.mp4', 'the%20films/plain.mp4', 'the%20films/token.mp4',
      'the%20films/gone.mp4', 'garden/plans/own.mp4', '..%2foutside.mp4', encodeURIComponent(outside), 'the%20films/dig.mp4%00']) {
      const {status, body} = await get(`/roadmap/${name}`);
      assert.equal(status, 404, name);
      assert.ok(!body.includes('closed'), name);
    }
    assert.equal((await get('/roadmap/the%20films/dig.mp4')).status, 200);
  });

  // The maker of the roadmap writes a list of the files its pages link to. Some are beside the roadmaps, and `far` is outside.
  async function withLinks(t) {
    const served = await withRoadmap(t), {place, made, page} = served, far = path.join(place.root, 'far'), list = path.join(place.pages, 'linked.json');
    made.linkedFiles = list;
    const write = (file, text = 'closed') => {
      fs.mkdirSync(path.dirname(file), {recursive: true});
      fs.writeFileSync(file, text);
    };
    const name = (...files) => fs.writeFileSync(list, JSON.stringify(files));
    const status = async address => (await get(address)).status;
    // A listed page is sent on to an address with a word that only the wall knows, and a browser follows.
    const get = async (address, headers) => {
      const first = await served.get(address, headers);
      return first.status === 302 ? served.get(first.headers.location, headers) : first;
    };
    return {...served, get, plainly: served.get, far, name, write, status, list, near: file => path.join(place.pages, file)};
  }

  test('a listed file opens whatever its kind, by its place beside the roadmaps or by its full path when it is outside', async t => {
    const {get, post, far, near, name, write} = await withLinks(t), given = {'posts/one.html': 'text/html; charset=utf-8', 'posts/plan 1.md': 'text/plain; charset=utf-8', 'posts/beds.csv': 'text/plain; charset=utf-8',
      'posts/bed.png': 'image/png', 'posts/dig.mp4': 'video/mp4', 'posts/seeds.zip': 'application/octet-stream'};
    Object.keys(given).forEach(file => { write(near(file), `near ${file}`); write(path.join(far, file), `far ${file}`); });
    name(...Object.keys(given).flatMap(file => [near(file), path.join(far, file)]));
    for (const [file, kind] of Object.entries(given)) {
      const beside = await get(`/roadmap/${encodeURI(file)}`), outside = await get(encodeURI(path.join(far, file)));
      assert.deepEqual([beside.status, beside.headers['content-type'], beside.body], [200, kind, `near ${file}`]);
      assert.deepEqual([outside.status, outside.headers['content-type'], outside.body], [200, kind, `far ${file}`]);
    }
    assert.equal((await post(path.join(far, 'posts/beds.csv'))).status, 404);
    write(near('posts/one.html'), '');
    const empty = await get('/roadmap/posts/one.html');
    assert.deepEqual([empty.status, empty.body], [200, '']);
    const part = await get(path.join(far, 'posts/dig.mp4'), {Range: 'bytes=0-2'});
    assert.deepEqual([part.status, part.body], [206, 'far']);
  });

  test('a link that is new on the list works at once, and one that left it is closed again', async t => {
    const {get, near, name, write, status, list} = await withLinks(t);
    write(near('look.css'));
    ['one.md', 'two.md'].forEach(file => write(near(file)));
    name(near('one.md'));
    assert.deepEqual([await status('/roadmap/one.md'), await status('/roadmap/two.md')], [200, 404]);
    assert.equal((await get('/roadmap/one.md')).headers['cache-control'], 'no-store'); // or the browser would keep it open after it left the list
    name(near('two.md'));
    assert.deepEqual([await status('/roadmap/one.md'), await status('/roadmap/two.md')], [404, 200]);
    for (const broken of ['["' + near('two.md'), '{}', 'null', '"/"', '[1, null, {}, ["/"]]']) {
      fs.writeFileSync(list, broken);
      assert.deepEqual([await status('/roadmap/two.md'), await status('/roadmap/look.css')], [404, 404], broken);
    }
    fs.rmSync(list);
    assert.equal(await status('/roadmap/two.md'), 404);
    assert.equal(await status('/roadmap/all/index.html'), 200);
  });

  test('only what a page is made of opens beside it, in its folder and the folders under it', async t => {
    const {get, far, near, name, write, status} = await withLinks(t), made = {'look.css': 'text/css; charset=utf-8', 'grow.js': 'text/javascript; charset=utf-8', 'art/bed.png': 'image/png', 'art/bed.svg': 'image/svg+xml', 'art/dig.webm': 'video/webm', 'fonts/hand.ttf': 'font/ttf', 'fonts/hand.woff2': 'font/woff2'};
    for (const file of [...Object.keys(made), 'notes.md', 'beds.csv', 'other.html', 'plain', 'data.json', 'seeds.zip', 'paper.pdf']) { write(near(`post/${file}`)); write(path.join(far, 'post', file)); }
    [near('post/index.html'), path.join(far, 'post/index.html'), near('look.css'), near('post-two/look.css'), near('sheet/list.md'), near('sheet/bed.png')].forEach(file => write(file));
    name(near('post/index.html'), path.join(far, 'post/index.html'), near('sheet/list.md'));
    for (const start of ['/roadmap', far]) {
      for (const [file, kind] of Object.entries(made)) {
        const found = await get(`${start}/post/${file}`);
        assert.deepEqual([found.status, found.headers['content-type']], [200, kind], file);
      }
      for (const file of ['notes.md', 'beds.csv', 'other.html', 'plain', 'data.json', 'seeds.zip', 'paper.pdf', '']) assert.equal(await status(`${start}/post/${file}`), 404, file);
    }
    for (const file of ['look.css', 'post-two/look.css', 'sheet/bed.png']) assert.equal(await status(`/roadmap/${file}`), 404, file);
    fs.symlinkSync(near('post'), near('way'));
    assert.equal(await status('/roadmap/way/look.css'), 404);
    write(near('led/look.css'));
    fs.symlinkSync(near('post/index.html'), near('led/index.html'));
    name(near('led/index.html'));
    assert.equal(await status('/roadmap/led/look.css'), 404);
    name(near('post/index.html'), near('led/index.html'));
    assert.equal(await status('/roadmap/post/look.css'), 200);
    fs.rmSync(near('post/index.html'));
    assert.equal(await status('/roadmap/post/look.css'), 404);
  });

  test('a link never leads out of the list, whichever way it is written', async t => {
    const {far, near, name, write, status} = await withLinks(t), closed = path.join(far, 'closed.md');
    [closed, path.join(far, 'open.md'), path.join(far, 'bed.png'), near('post/index.html'), near('post/real.md')].forEach(file => write(file));
    fs.symlinkSync(closed, near('post/note.md'));
    fs.symlinkSync(path.join(far, 'bed.png'), near('post/bed.png'));
    fs.symlinkSync(far, near('post/folder'));
    fs.symlinkSync(near('post/real.md'), near('post/way.md'));
    name(near('post/index.html'), near('post/note.md'), near('post/real.md'), near('post/way.md'), near('post/folder/closed.md'), far, path.join(far, 'open.md'), `${near('post')}/../post/index.html`);
    assert.deepEqual([await status('/roadmap/post/real.md'), await status('/roadmap/post/way.md')], [200, 200]);
    for (const address of ['/roadmap/post/note.md', '/roadmap/post/bed.png', '/roadmap/post/folder/closed.md', '/roadmap/post/folder/bed.png', closed, far, `${far}/`, `/roadmap/..%2ffar%2fclosed.md`,
      near('post/real.md'), `/roadmap/${encodeURIComponent(near('post/real.md'))}`, '/roadmap/post/real.md%00', `${far}/%00`, `/roadmap/..%2ffar%2fopen.md`, `${far}/../far/open.md`, '//etc/passwd', '/etc/passwd']) {
      assert.equal(await status(address), 404, address);
    }
    assert.equal(await status(path.join(far, 'open.md')), 200);
  });

  test('a file that never shows stays closed, listed or not', async t => {
    const {place, get, far, near, name, write, status} = await withLinks(t);
    const files = ['.env', '.envrc', 'prod.env', 'secrets/plan.md', 'token.md', 'api-key.txt', 'garden.pem', 'prod.env.local', 'my.envrc', 'env/plan.md', 'prod.env2', 'site.envelope.txt', 'env2/plan.md', 'clientSecret.json', 'authToken.txt', 'secrets2/plan.md', 'server.key.bak', 'site.pem.bak', 'garden.gpg', 'service-account-key.json', 'deploy_key.txt', 'passwords.txt', 'myPassword.md', 'etc-passwd', 'post/passwords.js', 'id_dsa', '.npmrc', 'post/grow.token.js', 'owner-words.md', 'Owner-Words-2.html', 'decided.md', 'approved.md', 'post/Decided.md', 'post/owner-words-bed.png', 'post/secrets/bed.png'];
    [...files, 'post/index.html', 'post/undecided.md', 'post/key pose.md', 'post/environment.md', 'secrets/post/index.html', 'secrets/post/look.css'].forEach(file => { write(near(file)); write(path.join(far, file)); });
    fs.symlinkSync(near('decided.md'), near('post/fine.md'));
    fs.symlinkSync(near('post/undecided.md'), near('post/token.md'));
    name(near('post/token.md'), ...[...files, 'post/index.html', 'post/undecided.md', 'post/key pose.md', 'post/environment.md', 'post/fine.md', 'secrets/post/index.html'].flatMap(file => [near(file), path.join(far, file)]));
    for (const start of ['/roadmap', far]) {
      for (const file of [...files, 'secrets/post/index.html', 'secrets/post/look.css']) assert.equal(await status(`${start}/${file}`), 404, `${start} ${file}`);
      for (const open of ['undecided.md', 'key%20pose.md', 'environment.md']) assert.equal(await status(`${start}/post/${open}`), 200, open);
    }
    assert.deepEqual([await status('/roadmap/post/fine.md'), await status('/roadmap/post/token.md')], [404, 404]);
    write(path.join(place.art, 'owner-words.png'));
    assert.equal((await get(`/file?path=${place.art}/owner-words.png`)).status, 403);
  });

  test('a key file stays closed when something follows its ending, and a key pose still opens', async t => {
    const {far, near, name, write, status} = await withLinks(t);
    const closed = ['garden.key~', 'garden.key-old', 'garden.pem2', 'store.p12~', 'store.p12_old', 'store.jks-old', 'my_id_dsa', 'garden.p8', 'garden.kdbx', 'keyfile.txt', 'privkey.txt', 'api__key.txt', 'api - key.txt'];
    const open = ['garden.key pose.md', 'garden.key-pose.md', 'garden.keynote', 'monkey.md'], files = [...closed, ...open].flatMap(file => [near(file), path.join(far, file)]);
    files.forEach(file => write(file));
    name(...files);
    const found = async (start, names) => Promise.all(names.map(async file => [file, await status(`${start}/${encodeURIComponent(file)}`)]));
    for (const start of ['/roadmap', far]) {
      assert.deepEqual(await found(start, closed), closed.map(file => [file, 404]));
      assert.deepEqual(await found(start, open), open.map(file => [file, 200]));
    }
  });

  test('the short name that Windows gives a long one stays closed, because it hides the real name', async t => {
    const {place, get, far, near, name, write, status} = await withLinks(t);
    const closed = ['PASSWO~1.JS', 'OWNER-~1.PNG', 'passw~12.js', 'PRIVAT~1/grow.js'], open = ['grow.js', 'gardens~1.js', 'grow~.js'];
    ['index.html', ...closed, ...open].forEach(file => { write(near(`post/${file}`)); write(path.join(far, 'post', file)); });
    write(near('DECIDE~1.MD'));
    name(near('post/index.html'), path.join(far, 'post/index.html'), near('DECIDE~1.MD'));
    const found = async (start, names) => Promise.all(names.map(async file => [file, await status(`${start}/post/${file}`)]));
    for (const start of ['/roadmap', far]) {
      assert.deepEqual(await found(start, closed), closed.map(file => [file, 404]));
      assert.deepEqual(await found(start, open), open.map(file => [file, 200]));
    }
    assert.equal(await status('/roadmap/DECIDE~1.MD'), 404);
    write(path.join(place.art, 'OWNER-~1.PNG'));
    assert.equal((await get(`/file?path=${place.art}/OWNER-~1.PNG`)).status, 403);
  });

  test("a listed page runs apart from the wall, with its own pictures and fonts, and an image with a script does too", async t => {
    const {get, near, name, write} = await withLinks(t);
    ['post/index.html', 'post/bed.svg', 'post/hand.ttf', 'post/plan.md'].forEach(file => write(near(file)));
    name(near('post/index.html'), near('post/plan.md'));
    for (const file of ['index.html', 'bed.svg', 'plan.md']) {
      const policy = (await get(`/roadmap/post/${file}`)).headers['content-security-policy'];
      assert.match(policy, /^sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox; default-src 'none'; img-src 'self' data:/, file);
      assert.ok(!policy.includes('allow-same-origin') && !policy.includes('connect-src'), file);
    }
    // A browser won't play a film that is alone in the sandbox, and a film or a photo can't hold a script.
    ['post/dig.mp4', 'post/dig.webm', 'post/bed.png'].forEach(file => write(near(file)));
    for (const file of ['dig.mp4', 'dig.webm', 'bed.png']) assert.ok(!(await get(`/roadmap/post/${file}`)).headers['content-security-policy'].includes('sandbox'), file);
  });

  test("a page's own scripts and fonts load, and another website can't use them", async t => {
    const {plainly, far, near, name, write} = await withLinks(t), files = ['index.html', 'grow.js', 'grow.mjs', 'hand.ttf', 'plan.md', 'bed.png'];
    files.forEach(file => { write(near(`post/${file}`)); write(path.join(far, 'post', file)); });
    name(near('post/index.html'), path.join(far, 'post/index.html'), near('garden/plans/index.html'), near('post/grow.js'), near('post/plan.md'));
    const rules = async address => { const {status, headers} = await plainly(address); return [status, headers['access-control-allow-origin'], headers['cross-origin-resource-policy']]; };
    for (const start of ['/roadmap/post', `${far}/post`]) {
      const {status, headers: {location}} = await plainly(`${start}/index.html`), beside = file => new URL(file, `http://wall${location}`).pathname;
      assert.equal(status, 302);
      assert.match(location, /^\/~[0-9a-f]{32}\//);
      assert.ok(location.endsWith(`${start}/index.html`));
      assert.equal((await plainly(location)).body, 'closed');
      for (const file of ['grow.js', 'grow.mjs', 'hand.ttf']) assert.deepEqual(await rules(beside(file)), [200, '*', undefined], file);
      assert.deepEqual(await rules(beside('bed.png')), [200, undefined, undefined]);
      // Without the word, a browser gives a script to nobody, and a font only by itself.
      for (const file of ['grow.js', 'grow.mjs']) assert.deepEqual(await rules(`${start}/${file}`), [200, undefined, 'same-origin'], file);
      assert.deepEqual(await rules(`${start}/hand.ttf`), [200, undefined, undefined]);
    }
    assert.match((await plainly('/roadmap/garden/plans/index.html')).headers.location, /^\/~[0-9a-f]{32}\/roadmap\/garden\/plans\/index\.html$/);
    assert.deepEqual(await rules('/roadmap/post/plan.md'), [200, undefined, undefined]);
  });

  test('the word changes each time the wall starts', async t => {
    const words = [];
    for (let start = 0; start < 2; start += 1) {
      const {plainly, near, name, write} = await withLinks(t);
      write(near('post/index.html'));
      name(near('post/index.html'));
      words.push((await plainly('/roadmap/post/index.html')).headers.location.slice(0, 34));
    }
    assert.notEqual(words[0], words[1]);
  });

  test('an address with an old word leads to the page all the same, and never to another website', async t => {
    const {get, plainly, post, near, name, write, status} = await withLinks(t), old = `/~${'0'.repeat(32)}`;
    write(near('post/index.html'), 'open');
    write(near('post/grow.js'));
    name(near('post/index.html'));
    assert.equal((await plainly(`${old}/roadmap/post/index.html?tab=2`)).headers.location, '/roadmap/post/index.html?tab=2');
    assert.match((await plainly('/roadmap/post/index.html?tab=2')).headers.location, /^\/~[0-9a-f]{32}\/roadmap\/post\/index\.html\?tab=2$/);
    assert.equal((await plainly(`${old}/roadmap/post/grow.js`)).headers['access-control-allow-origin'], undefined);
    for (const address of [`${old}//far.example/`, `${old}/\\far.example/`, old, `${old}/`, '/~/roadmap/post/index.html']) {
      const {status: answer, headers} = await plainly(address);
      assert.ok(answer === 404 || headers.location === '/', address);
    }
    const {location} = (await plainly('/roadmap/post/index.html')).headers, word = location.slice(0, 34);
    assert.equal((await post(`${word}/open?id=t:digger`)).status, 404);
    assert.equal(await status(`${word}/roadmap/post/gone.js`), 404);
    assert.equal((await plainly(`${word}/roadmap/all/index.html`)).status, 200);
    assert.notEqual((await get(`${word}/cards.json`)).status, 200);
  });

  test("a link that climbs out of the roadmaps asks for a film by its full path, and the cards' check decides", async t => {
    const {place, get, post, art} = await withFilms(t), outside = path.join(place.root, 'outside.mp4'), films = path.join(place.art, 'films');
    fs.writeFileSync(outside, 'closed');
    ['notes.md', 'page.html'].forEach(name => art(name, 'closed'));
    fs.symlinkSync(outside, path.join(films, 'link.mp4'));
    const film = await get(path.join(films, 'dig.mp4'), {Range: 'bytes=2-5'}), drawing = await get(`${films}/bed%204.PNG`);
    assert.deepEqual([film.status, film.headers['content-type'], film.body, drawing.status, drawing.body], [206, 'video/mp4', '2345', 200, 'a drawing']);
    for (const file of [outside, films, ...['notes.md', 'page.html', 'link.mp4', 'gone.mp4', 'dig.mp4%00', '%E0%A4%A'].map(name => `${films}/${name}`)]) assert.equal((await get(file)).status, 404, file);
    assert.equal((await post(path.join(films, 'dig.mp4'))).status, 404);
  });

  test('an address with thousands of folders costs no more than any other', async t => {
    const {place, get} = await withFilms(t), looks = t.mock.method(fs, 'realpathSync'), long = 'a/'.repeat(3000) + 'x.mp4';
    for (const address of [`/roadmap/${long}`, `/${long}`, `/file?path=${place.art}/${long}`]) {
      const before = looks.mock.callCount();
      assert.ok([403, 404].includes((await get(address)).status));
      assert.ok(looks.mock.callCount() - before < 10, address.slice(0, 20));
    }
  });

  test('a film is found without going through the folders of the roadmaps', async t => {
    const {get} = await withFilms(t), listing = t.mock.method(fs, 'readdirSync');
    assert.equal((await get('/roadmap/the%20films/dig.mp4')).status, 200);
    assert.equal(listing.mock.callCount(), 0);
  });

  test('the roadmap of a project opens at its real place when the settings lead there by a link', async t => {
    const {place, made, get} = await withRoadmap(t), way = name => path.join(place.root, name), leads = async () => {
      const {location} = (await get('/roadmap?project=garden')).headers;
      return [location, (await get(location)).status];
    };
    fs.symlinkSync(path.join(place.pages, 'garden/plans'), way('plans of the garden'));
    fs.symlinkSync(path.join(place.pages, 'garden/plans/the beds'), path.join(place.pages, 'garden/plans/way'));
    made.projectRoadmaps = {garden: path.join(way('plans of the garden'), 'index.html')};
    assert.deepEqual(await leads(), ['/roadmap/garden/plans/index.html', 200]);
    made.projectRoadmaps = {garden: path.join(place.pages, 'garden/plans/way/index.html')};
    assert.deepEqual(await leads(), ['/roadmap/garden/plans/the%20beds/index.html', 200]);
    fs.mkdirSync(way('far beds'));
    fs.writeFileSync(path.join(way('far beds'), 'index.html'), 'far');
    fs.symlinkSync(way('far beds'), path.join(place.pages, 'near beds'));
    made.roadmaps = ['all', 'near beds'].map(name => path.join(place.pages, name));
    made.projectRoadmaps = {garden: path.join(way('far beds'), 'index.html')};
    assert.deepEqual(await leads(), ['/roadmap/near%20beds/index.html', 200]);
    fs.symlinkSync(place.pages, way('pages by a link'));
    made.roadmaps = ['all', 'garden/plans'].map(name => path.join(way('pages by a link'), name));
    made.projectRoadmaps = {garden: path.join(place.pages, 'garden/plans/index.html')};
    assert.deepEqual(await leads(), ['/roadmap/garden/plans/index.html', 200]);
  });

  test('a listed page in a folder of the roadmaps may load what is beside it too', async t => {
    const {get, near, name} = await withLinks(t), policy = async page => (await get(`/roadmap/${page}`)).headers['content-security-policy'];
    name(near('garden/plans/index.html'));
    assert.match(await policy('garden/plans/index.html'), /^sandbox [^;]*; default-src 'none'; img-src 'self' data:/);
    assert.match(await policy('all/index.html'), /^sandbox [^;]*; default-src 'none'; img-src data:/);
  });

  test('a page is given as it is now, and nothing in it is changed', async t => {
    const {place, get, page} = await withRoadmap(t), text = '<script>const a = "é";</script>\npassword: hunter2x\n';
    page('all/index.html', text);
    assert.equal((await get('/roadmap/all/index.html')).body, text);
    assert.equal(fs.readFileSync(path.join(place.pages, 'all/index.html'), 'utf8'), text);
  });

  test('a roadmap runs apart from the wall, so its scripts can open nothing', async t => {
    const {get} = await withRoadmap(t), policy = (await get('/roadmap/all/index.html')).headers['content-security-policy'];
    assert.match(policy, /^sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox; default-src 'none';/);
    assert.ok(!policy.includes('allow-same-origin') && !policy.includes('connect-src'));
  });

  test('the page knows when there is a roadmap, and the address says so in words when there is none', async t => {
    const {place, made, get} = await withRoadmap(t), has = () => made.snapshot(0, made.started).roadmap;
    assert.equal(has(), true);
    fs.rmSync(path.join(place.pages, 'all'), {recursive: true});
    assert.equal(has(), false);
    const {status, body} = await get('/roadmap');
    assert.deepEqual([status, body], [404, "There's no roadmap page yet.\n"]);
    made.roadmaps = [];
    assert.deepEqual([has(), (await get('/roadmap')).status], [false, 404]);
  });

  test('only a page the server found in the listed folders is served, and no link leads out of them', async t => {
    const {place, get, page} = await withRoadmap(t), outside = path.join(place.root, 'outside.html'), closed = path.join(place.root, 'closed');
    fs.writeFileSync(outside, 'outside');
    fs.mkdirSync(closed);
    fs.writeFileSync(path.join(closed, 'index.html'), 'outside');
    fs.symlinkSync(outside, path.join(place.pages, 'all', 'link.html'));
    fs.symlinkSync(closed, path.join(place.pages, 'all', 'folder'));
    fs.symlinkSync(path.join(place.root, 'gone.html'), path.join(place.pages, 'all', 'link to nothing.html'));
    fs.symlinkSync(path.join(place.pages, 'all', 'circle.html'), path.join(place.pages, 'all', 'circle.html'));
    ['garden/index.html', 'all/notes.txt', 'all/token.html'].forEach(name => page(name, 'outside'));
    for (const name of ['../outside.html', '%2e%2e/outside.html', '..%2foutside.html', encodeURIComponent(outside), 'garden/index.html', 'all/link.html', 'all/link%20to%20nothing.html', 'all/circle.html', 'all/folder/index.html', 'all/notes.txt',
      'all/token.html', 'all', 'all/', '', 'garden/plans/%2e%2e/index.html', 'garden/plans/the%20beds/%2e%2e/index.html', 'all/gone.html', '%E0%A4%A']) {
      const {status, body} = await get(`/roadmap/${name}`);
      assert.equal(status, 404, name);
      assert.ok(!body.includes('outside'), name);
    }
  });

  test('we never walk into a folder that is a link, because it could lead round in a circle', async t => {
    const {place, get} = await withRoadmap(t), all = path.join(place.pages, 'all');
    fs.symlinkSync(all, path.join(all, 'round'));
    assert.equal((await get('/roadmap/all/index.html')).status, 200);
    assert.equal((await get('/roadmap/all/round/index.html')).status, 404);
  });

  test("a folder we can't read leaves the pages beside it where they are", async t => {
    const {place, get} = await withRoadmap(t), closed = path.join(place.pages, 'garden', 'plans', 'closed');
    fs.mkdirSync(closed, {mode: 0});
    const {status} = await get('/roadmap/garden/plans/index.html');
    fs.chmodSync(closed, 0o755); // before we check, so the folder of the test can always be removed
    assert.equal(status, 200);
  });

  test('the wall looks for its first page without going through the folders', async t => {
    const {made} = await withRoadmap(t), listing = t.mock.method(fs, 'readdirSync');
    assert.equal(made.snapshot(0, made.started).roadmap, true);
    assert.equal(listing.mock.callCount(), 0);
  });

  test('the wall only listens on this machine', async t => {
    assert.equal((await serve(t)).address, '127.0.0.1');
  });

  test('a page that became a link to a file outside is refused at once', async t => {
    const {place, get} = await withRoadmap(t), page = path.join(place.pages, 'all', 'index.html'), outside = path.join(place.root, 'outside.html');
    assert.equal((await get('/roadmap/all/index.html')).status, 200);
    fs.writeFileSync(outside, 'outside');
    fs.rmSync(page);
    fs.symlinkSync(outside, page);
    assert.equal((await get('/roadmap/all/index.html')).status, 404);
  });

  test('a page goes to the browser as one word of its own, whatever its name', async t => {
    const root = folder(t), program = path.join(root, 'browser'), said = path.join(root, 'said'), page = path.join(root, 'the road & map.html');
    fs.writeFileSync(program, `#!/bin/sh\nprintf '%s\\n' "$@" > '${said}.new'\nmv '${said}.new' '${said}'\n`, {mode: 0o755});
    fs.writeFileSync(page, 'x');
    const opened = async target => {
      fs.rmSync(said, {force: true});
      assert.equal(await windows.openPage(target, program), '');
      while (!fs.existsSync(said)) await new Promise(done => setTimeout(done, 10));
      return fs.readFileSync(said, 'utf8').trimEnd().split('\n');
    };
    assert.deepEqual(await opened('https://code.example/garden/pull/4'), ['--new-window', 'https://code.example/garden/pull/4']);
    const [flag, name, ...more] = await opened(page);
    assert.deepEqual([flag, more, name.startsWith('\\\\'), name.endsWith('\\the road & map.html')], ['--new-window', [], true, true]);
  });

  test('a browser that is missing is told, and what is no page never reaches it', async () => {
    assert.match(await windows.openPage('https://code.example/pull/4', '/no/such/program'), /didn't open/);
    for (const target of ['--flag', 'http://code.example/', 'https://code.example/a?b&c', 'https://code.example/', 'calc.exe']) {
      await assert.rejects(windows.openPage(target, '/no/such/program'), /isn't a page/, target);
    }
  });

  test("we only answer to this machine's own names", async t => {
    const {get} = await serve(t);
    assert.equal((await get('/cards.json')).status, 200);
    assert.equal((await get('/cards.json', {Host: 'other.example'})).status, 403);
  });

  test('the address says which project is answered', async t => {
    const {place, look, get} = await serve(t);
    place.project('the bakery');
    place.agent('painter', {status: 'running'});
    place.agent('baker', {status: 'running', project: 'the bakery'});
    await look();
    const named = async address => JSON.parse((await get(address)).body).agents.map(agent => agent.id);
    assert.deepEqual(await named('/cards.json?project=garden'), ['t:painter']);
    assert.deepEqual(await named('/cards.json?project=the%20bakery'), ['t:baker']);
    assert.equal((await get('/?project=garden')).status, 200);
  });

  test('we can send a film whole or in part', async t => {
    const {place, get} = await serve(t), film = `/file?path=${place.art}/film.mp4`;
    const whole = await get(film), part = await get(film, {Range: 'bytes=2-4'});
    assert.deepEqual([whole.status, whole.body], [200, '0123456789']);
    assert.deepEqual([part.status, part.body, part.headers['content-range']], [206, '234', 'bytes 2-4/10']);
    assert.equal((await get(film, {Range: 'bytes=7-'})).body, '789');
    assert.equal((await get(film, {Range: 'bytes=10-'})).status, 416);
  });

  test('we refuse a file outside the folders', async t => {
    const {place, get} = await serve(t);
    fs.writeFileSync(path.join(place.root, 'a.png'), 'x');
    assert.equal((await get(`/file?path=${place.root}/a.png`)).status, 403);
    assert.equal((await get(`/small?path=${place.art}/../a.png`)).status, 403);
  });
});
