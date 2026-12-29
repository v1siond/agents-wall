import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, afterEach, describe, test } from 'node:test';
import { HIDDEN } from '../sessions.js';
import { readTickets } from '../tickets.js';
import { ticketText } from './invented.js';

describe('the tickets', () => {
  let root, folder, pages;

  const ticket = (name, given) => {
    const file = path.join(folder, name);
    fs.writeFileSync(file, ticketText(given));
    return file;
  };
  const find = title => readTickets([folder], [pages])(title);

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wall-')));
    [folder, pages] = ['beds', 'pages'].map(name => path.join(root, name));
    [folder, pages].forEach(place => fs.mkdirSync(place));
    fs.writeFileSync(path.join(pages, 'roadmap.html'), 'the roadmap');
  });
  afterEach(() => fs.rmSync(root, {recursive: true}));

  test('a thread gets the ticket that has its title, with its state and what it opens', () => {
    const file = ticket('dig.md', {entry: 'Dig bed 4', state: 'ready for review', roadmap: `${pages}/roadmap.html`, 'pull request': 'https://code.example/garden/beds/pull/4'});
    assert.deepEqual(find('Dig bed 4'), {name: 'Dig bed 4', state: 'ready for review',
      opens: {ticket: file, roadmap: `${pages}/roadmap.html`, pull: 'https://code.example/garden/beds/pull/4'}});
    assert.equal(find('Dig bed 5'), null);
  });

  test('the line of the thread leads to the ticket when the entry has another name', () => {
    ticket('dig.md', {entry: 'The fourth bed', thread: 'Dig bed 4'});
    assert.equal(find('Dig bed 4').name, 'The fourth bed');
    assert.equal(find('The fourth bed'), null);
  });

  test('a ticket with no roadmap and no pull request opens only itself', () => {
    for (const none of ['none', '', 'None']) {
      const file = ticket('dig.md', {entry: 'Dig', roadmap: none, 'pull request': none});
      assert.deepEqual(find('Dig').opens, {ticket: file, roadmap: '', pull: ''}, none);
    }
  });

  test('we only take the five words as a state', () => {
    for (const state of ['not started', 'in progress', 'ready for review', 'ready to deploy', 'completed']) {
      ticket('dig.md', {entry: 'Dig', state});
      assert.equal(find('Dig').state, state);
    }
    ticket('dig.md', {entry: 'Dig', state: 'password: hunter2x'});
    assert.equal(find('Dig').state, '');
  });

  test('a file that is no ticket is left out, and so is a folder that is missing', () => {
    fs.writeFileSync(path.join(folder, 'README.md'), 'One file per entry. The line thread: is the title.\nentry: only this line\n');
    ticket('dig.md', {entry: 'Dig'});
    assert.equal(find('only this line'), null);
    assert.equal(readTickets([path.join(root, 'nowhere'), folder], [pages])('Dig').name, 'Dig');
    assert.equal(readTickets([], [])('Dig'), null);
  });

  test("a ticket that can't be read leaves the others where they are", () => {
    fs.chmodSync(ticket('closed.md', {entry: 'Closed'}), 0);
    ticket('dig.md', {entry: 'Dig'});
    assert.deepEqual([find('Closed'), find('Dig').name], [null, 'Dig']);
  });

  test('a long broken line in a ticket takes no time to read', () => {
    fs.writeFileSync(path.join(folder, 'dig.md'), `${ticketText({entry: 'Dig'})}a${' '.repeat(60000)}b\n`);
    const before = performance.now();
    assert.equal(find('Dig').name, 'Dig');
    assert.ok(performance.now() - before < 500);
  });

  test('a value keeps its own colons, and a line with spaces around it is still a field', () => {
    fs.writeFileSync(path.join(folder, 'dig.md'), 'entry : Dig: the fourth bed  \r\nthread:Dig: the fourth bed\r\nstate:  Completed\r\n');
    assert.deepEqual([find('Dig: the fourth bed').name, find('Dig: the fourth bed').state], ['Dig: the fourth bed', 'completed']);
  });

  test('a page and a file that is too long are no tickets', () => {
    ticket('page.html', {entry: 'Page'});
    ticket('long.md', {entry: 'Long', note: 'x'.repeat(64 << 10)});
    ticket('dig.md', {entry: 'Dig'});
    assert.deepEqual([find('Page'), find('Long'), find('Dig').name], [null, null, 'Dig']);
  });

  test('two spaces in a title count as one', () => {
    ticket('dig.md', {entry: 'Dig', thread: 'Dig  bed 4'});
    assert.equal(find('Dig bed  4').name, 'Dig');
  });

  test('a key in the name of a ticket is hidden', () => {
    ticket('dig.md', {entry: 'password: hunter2x', thread: 'Dig'});
    assert.equal(find('Dig').name, HIDDEN);
  });

  test('a roadmap opens only when it is a page inside the listed folders', () => {
    const outside = path.join(root, 'outside.html');
    fs.writeFileSync(outside, 'x');
    fs.symlinkSync(outside, path.join(pages, 'link.html'));
    ['run.exe', 'token.html'].forEach(name => fs.writeFileSync(path.join(pages, name), 'x'));
    for (const roadmap of [outside, `${pages}/../outside.html`, `${pages}/link.html`, `${pages}/run.exe`, `${pages}/token.html`, `${pages}/gone.html`,
      pages, 'roadmap.html', '--flag', 'https://other.example/']) {
      ticket('dig.md', {entry: 'Dig', roadmap});
      assert.equal(find('Dig').opens.roadmap, '', roadmap);
    }
    ticket('dig.md', {entry: 'Dig', roadmap: `${folder}/dig.md`});
    assert.equal(find('Dig').opens.roadmap, `${folder}/dig.md`);
  });

  test('a ticket that is a link to a file outside is never read', () => {
    const outside = path.join(root, 'outside.md');
    fs.writeFileSync(outside, ticketText({entry: 'Dig'}));
    fs.symlinkSync(outside, path.join(folder, 'dig.md'));
    assert.equal(find('Dig'), null);
    fs.copyFileSync(outside, path.join(folder, 'copy.md'));
    assert.equal(find('Dig').name, 'Dig');
  });

  test('a pull request opens only by a plain address', () => {
    for (const address of ['http://code.example/pull/4', 'javascript:alert(1)', 'https://code.example/pull/4?a=b&c', 'https://ana@code.example/pull/4', '/etc/hosts']) {
      ticket('dig.md', {entry: 'Dig', 'pull request': address});
      assert.equal(find('Dig').opens.pull, '', address);
    }
  });

  test('when two tickets have the same thread, the one written last counts', () => {
    fs.utimesSync(ticket('a.md', {entry: 'New', thread: 'Dig'}), 200, 200);
    fs.utimesSync(ticket('b.md', {entry: 'Old', thread: 'Dig'}), 100, 100);
    assert.equal(find('Dig').name, 'New');
  });
});
