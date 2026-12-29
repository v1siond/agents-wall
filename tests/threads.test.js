import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, afterEach, describe, test } from 'node:test';
import { HIDDEN } from '../sessions.js';
import * as threads from '../threads.js';
import { TABLES } from './invented.js';

const plain = map => Object.fromEntries(map);

describe('the records of the chat app', () => {
  let root, file, database;

  const add = (name, parent, source) => database.prepare('insert into orchestration_v2_projection_threads values (?, ?, ?, ?, ?)')
    .run(`thread:${name}`, 'p1', `The ${name}`, '2026-01-02T16:18:00.000Z',
      JSON.stringify({creationSource: source, lineage: {parentThreadId: parent && `thread:${parent}`}}));
  const runOf = (name, ordinal, status) =>
    database.prepare('insert into orchestration_v2_projection_runs values (?, ?, ?)').run(`thread:${name}`, ordinal, status);

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'wall-'));
    file = path.join(root, 'state.sqlite');
    database = new DatabaseSync(file);
    database.exec(TABLES);
    add('manager', null, 'web');
    add('director', 'manager', 'mcp');
    add("manager's reader", 'manager', 'provider');
    add('painter', 'director', 'mcp');
    add('reviewer', 'painter', 'provider');
  });
  afterEach(() => { database.close(); fs.rmSync(root, {recursive: true}); });

  test('we find a session and a helper by their own ids', () => {
    database.prepare('insert into orchestration_v2_projection_provider_threads values (?, ?, ?)')
      .run('thread:painter', '2', JSON.stringify({nativeThreadRef: {nativeId: 'session1'}}));
    database.exec("insert into orchestration_v2_projection_subagents values ('node:provider:someAgent:native-item:task%3Aa0000001', 'thread:reviewer', 'completed')");
    const {found, bySession} = threads.readThreads(file);
    assert.deepEqual(plain(bySession), {session1: 'thread:painter', 'agent-a0000001': 'thread:reviewer'});
    assert.deepEqual([found.get('thread:painter').title, found.get('thread:painter').parent], ['The painter', 'thread:director']);
  });

  test('a thread carries the title of its project and a project is found by its session folder', () => {
    database.exec("insert into projection_projects values ('p1', 'garden', '/work.d/my_garden', null, '2026-01-02')");
    const {found, folders} = threads.readThreads(file);
    assert.equal(found.get('thread:painter').project, 'garden');
    assert.deepEqual(plain(folders), {'-work-d-my-garden': 'garden'});
  });

  test('a project removed from the chat app has no name and no folder', () => {
    database.exec("insert into projection_projects values ('p1', 'garden', '/work/garden', '2026-01-03', '2026-01-02')");
    const {found, folders} = threads.readThreads(file);
    assert.deepEqual([found.get('thread:painter').project, folders], ['', new Map()]);
  });

  test('a key in the title of a project is hidden', () => {
    database.exec("insert into projection_projects values ('p1', 'password: hunter2x', '/work/garden', null, '2026-01-02')");
    assert.equal(threads.readThreads(file).found.get('thread:painter').project, HIDDEN);
  });

  test('the manager and each thread it launched have their own row, and helpers go under their parent', () => {
    const {found} = threads.readThreads(file);
    assert.deepEqual(plain(threads.placed(found, found.keys())), {
      'thread:manager': null, 'thread:director': null, "thread:manager's reader": 'thread:manager',
      'thread:painter': 'thread:director', 'thread:reviewer': 'thread:painter'});
  });

  test('a helper whose parent has no card goes under the next one up', () => {
    const {found} = threads.readThreads(file);
    assert.deepEqual(plain(threads.placed(found, ['thread:director', 'thread:reviewer'])),
      {'thread:director': null, 'thread:reviewer': 'thread:director'});
    assert.deepEqual(plain(threads.placed(found, ['thread:reviewer'])), {'thread:reviewer': null});
  });

  test('the last turn gives the state', () => {
    runOf('painter', 1, 'completed');
    runOf('painter', 2, 'running');
    runOf('director', 1, 'running');
    runOf('director', 2, 'interrupted');
    database.exec("insert into orchestration_v2_projection_subagents values ('node:x', 'thread:reviewer', 'running')");
    const {found} = threads.readThreads(file);
    assert.deepEqual(Object.fromEntries([...found].map(([id, thread]) => [id.split(':')[1], thread.state])),
      {painter: 'working', director: 'stopped', reviewer: 'working', manager: 'idle', "manager's reader": 'idle'});
  });

  test('an agent waits while its helper works, and the others keep their state', () => {
    const {found} = threads.readThreads(file);
    const states = new Map([...found.keys()].map(id => [id, id === 'thread:reviewer' ? 'working' : 'done']));
    assert.deepEqual(plain(threads.withWaiting(threads.parentOf(found), states)), {
      'thread:reviewer': 'working', 'thread:painter': 'waiting', 'thread:director': 'waiting',
      'thread:manager': 'waiting', "thread:manager's reader": 'done'});
  });
});

test('the link keeps the marks that are in the id', () => {
  assert.equal(threads.link('env', 'thread:delegated-task:command%3Amcp'), 't3code://threads/env/thread%3Adelegated-task%3Acommand%253Amcp');
  assert.equal(threads.link('env', "one's (a)*!"), 't3code://threads/env/one%27s%20%28a%29%2A%21');
});
