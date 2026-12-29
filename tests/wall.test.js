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
  const made = new wall.Wall({sessions: place.sessions, chatTool: place.tool, pictures: [place.art]}, place.names);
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

describe('a look at every agent', () => {
  test('every agent is listed and only those at work carry their thread', async t => {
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
    assert.ok(!JSON.stringify(found).includes('t3code:'), 'a page that holds the link makes the browser ask first');
  });

  test('an opened thread carries its past and is dropped once closed', async t => {
    const {place, made, look} = begin(t);
    place.agent('old');
    assert.deepEqual(cardsOf(await look()), []);
    assert.equal((await look('t:old')).cards['t:old'].entries[0].text, 'hello');
    made.opened.set('t:old', Date.now() / 1000 - wall.OPEN_KEPT_SECONDS - 1);
    assert.deepEqual(cardsOf(await look()), []);
    assert.deepEqual(cardsOf(await look('t:old')), ['t:old']);
  });

  test('the page gets only what changed since it asked', async t => {
    const {place, made, look} = begin(t);
    place.agent('one', {status: 'running'});
    place.agent('two', {status: 'running'});
    const seen = (await look()).changed;
    place.session('two', {text: 'a longer text than before'});
    await look();
    assert.deepEqual(cardsOf(made.snapshot(seen, made.started)), ['t:two']);
    assert.deepEqual(cardsOf(made.snapshot(seen, 5)), ['t:one', 't:two']);
  });

  test('an agent the chat tool does not know works when it wrote in two minutes', async t => {
    const {place, look} = begin(t);
    place.session('fresh', {age: 60});
    place.session('quiet', {age: 180});
    place.session('fresh/subagents/agent-a1', {age: 180});
    const found = await look(), agents = byId(found);
    assert.deepEqual(each(found, one => one.state), {fresh: 'working', quiet: 'done', 'agent-a1': 'done'});
    assert.equal(agents.fresh.opens, false);
    assert.deepEqual([agents['agent-a1'].parent, agents.fresh.name], ['fresh', 'Task of fresh']);
  });

  test('an unknown agent with a working helper waits', async t => {
    const {place, look} = begin(t);
    place.session('parent', {age: 600});
    place.session('parent/subagents/agent-a1', {age: 10});
    assert.equal(byId(await look()).parent.state, 'waiting');
  });

  test('a name by hand wins and a bad byte in the file does no harm', async t => {
    const {place, look} = begin(t);
    place.agent('one');
    fs.writeFileSync(place.names, Buffer.from('# note\nt:one\tAnimaci\u00f3n\n', 'latin1'));
    assert.ok(byId(await look())['t:one'].name.startsWith('Animaci'));
  });

  test('a key in a title or a task is hidden', async t => {
    const {place, made, look} = begin(t);
    place.agent('password: hunter2x');
    place.session('lone');
    const stream = new Stream(place.file('lone'), made.find);
    stream.title = 'password: hunter2x';
    made.streams.set('lone', stream);
    assert.deepEqual([...new Set((await look()).agents.map(one => one.name))], [HIDDEN]);
  });

  test("a card that can't be read is told and the others go on", async t => {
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

  test("files that can't be read leave the other agents on the wall", async t => {
    const {place, look} = begin(t);
    place.agent('one', {status: 'running'});
    place.session('closed');
    fs.chmodSync(place.file('closed'), 0);
    fs.symlinkSync(path.join(place.root, 'nowhere'), place.file('gone'));
    const found = await look();
    assert.deepEqual(Object.keys(byId(found)).sort(), ['closed', 't:one']);
    assert.ok(found.cards['t:one']);
  });

  test('a session of an odd shape leaves the other agents on the wall', async t => {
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

  test('a model that is a number leaves the answer readable', async t => {
    const {place, look} = begin(t), file = place.file('two');
    place.agent('one', {status: 'running'});
    place.agent('two', {status: 'running'});
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"model":"m"', '"model":NaN'));
    const {cards} = JSON.parse(wall.asJson(await look()));
    assert.deepEqual([cards['t:two'].model, cards['t:two'].entries[0].text, Object.keys(cards).sort()], ['', 'hello', ['t:one', 't:two']]);
  });

  test('a fault is told and the next look goes on', async t => {
    const {place, made, look} = begin(t), good = made.listAgents;
    place.agent('one', {status: 'running'});
    made.listAgents = () => { throw new RangeError('broken'); };
    assert.match((await look()).trouble, /RangeError/);
    made.listAgents = good;
    const found = await look();
    assert.deepEqual([found.trouble, cardsOf(found)], ['', ['t:one']]);
  });

  test('the answer is the one the first program of the wall gave for the same agents, card for card', async t => {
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
    place.agent('sweeper', {project: 'attic'});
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

describe('the settings', () => {
  const read = (t, text) => {
    const file = path.join(folder(t), 'settings.json');
    if (text !== null) fs.writeFileSync(file, text);
    return wall.readSettings(file);
  };

  test('the folders come from the file with the home folder filled in', t => {
    process.env.WALL_ART = '/art';
    t.after(() => { delete process.env.WALL_ART; });
    assert.deepEqual(read(t, '{"sessions": "~/sessions", "chat_tool": "$HOME/tool", "pictures": ["$WALL_ART/a", "/b"]}'),
      {sessions: `${os.homedir()}/sessions`, chatTool: `${os.homedir()}/tool`, pictures: ['/art/a', '/b']});
  });

  test('a file that is missing or lacks a folder is told in words', t => {
    for (const text of [null, '{', '[]', '{"sessions": "/a", "chat_tool": "/b"}', '{"sessions": 1, "chat_tool": "/b", "pictures": []}',
      '{"sessions": "/a", "chat_tool": "/b", "pictures": "/c"}']) {
      assert.throws(() => read(t, text), /settings\.json/, String(text));
    }
  });
});

describe('the server', () => {
  async function serve(t, answer = '') {
    const {place, made, look} = begin(t), handed = [];
    const server = wall.makeServer(made, [place.art], async link => { handed.push(link); return answer; });
    await new Promise(ready => server.listen(0, '127.0.0.1', ready));
    t.after(() => { server.closeAllConnections(); server.close(); });
    const {port} = server.address();
    fs.writeFileSync(path.join(place.art, 'film.mp4'), '0123456789');
    const send = (method, address, headers = {}) => new Promise((resolve, reject) => {
      http.request({host: '127.0.0.1', port, method, path: address, headers, agent: false}, async reply => {
        resolve({status: reply.statusCode, body: Buffer.concat(await reply.toArray()).toString(), headers: reply.headers});
      }).on('error', reject).end();
    });
    return {place, look, handed, port, get: (address, headers) => send('GET', address, headers),
      post: (address, origin = `http://127.0.0.1:${port}`) => send('POST', address, {Origin: origin})};
  }

  test('a click hands the own link of the thread to Windows', async t => {
    const {place, look, handed, post} = await serve(t);
    place.agent('painter', {status: 'running'});
    await look();
    assert.equal((await post('/open?id=t%3Apainter')).status, 200);
    assert.deepEqual(handed, [LINK]);
  });

  test('only a thread on the wall is opened and only for our own page', async t => {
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

  test('what Windows answers reaches the page', async t => {
    const {place, look, post} = await serve(t, 'The system cannot find the file specified.');
    place.agent('painter', {status: 'running'});
    await look();
    const {status, body} = await post('/open?id=t%3Apainter');
    assert.deepEqual([status, body], [502, 'The system cannot find the file specified.\n']);
  });

  test('a link with a mark of the shell never reaches Windows', async () => {
    const handOver = link => windows.handOver(link, '/no/such/program'); // so a broken check opens nothing on the screen
    for (const end of ['a&calc', 'a"b', 'a b', 'a%20b\n', 'a|b', 'a^b']) {
      await assert.rejects(handOver(LINK.replace('t%3Apainter', end)), /not one of a thread/, end);
    }
    await assert.rejects(handOver('http://x/env/a'), /not one of a thread/);
    await assert.rejects(handOver('t3code:' + '//pair/env/a'), /not one of a thread/);
  });

  test('only the own names of this machine are answered', async t => {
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

  test('a film is given whole or in part', async t => {
    const {place, get} = await serve(t), film = `/file?path=${place.art}/film.mp4`;
    const whole = await get(film), part = await get(film, {Range: 'bytes=2-4'});
    assert.deepEqual([whole.status, whole.body], [200, '0123456789']);
    assert.deepEqual([part.status, part.body, part.headers['content-range']], [206, '234', 'bytes 2-4/10']);
    assert.equal((await get(film, {Range: 'bytes=7-'})).body, '789');
    assert.equal((await get(film, {Range: 'bytes=10-'})).status, 416);
  });

  test('a file outside is refused', async t => {
    const {place, get} = await serve(t);
    fs.writeFileSync(path.join(place.root, 'a.png'), 'x');
    assert.equal((await get(`/file?path=${place.root}/a.png`)).status, 403);
    assert.equal((await get(`/small?path=${place.art}/../a.png`)).status, 403);
  });
});
