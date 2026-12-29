import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import * as pictures from '../pictures.js';
import * as sessions from '../sessions.js';

const HIDDEN = sessions.HIDDEN;
const two = number => String(number).padStart(2, '0');
const stamp = second => `2026-01-02T01:${two(Math.floor(second / 60))}:${two(second % 60)}.000Z`;
const at = second => sessions.epoch(stamp(second).slice(0, 19));

const assistant = (block, second = 0, model = 'maker-model-5-6', cwd = '/work') => ({
  parentUuid: null, cwd, message: {model, role: 'assistant', content: [block]}, type: 'assistant', timestamp: stamp(second)});
const said = (text, second = 0, model) => assistant({type: 'text', text}, second, model);
const called = (name, given, second = 0, cwd = '/work') =>
  assistant({type: 'tool_use', id: 't1', name, input: given}, second, undefined, cwd);
const result = (text, second = 0) => ({parentUuid: null, type: 'user', timestamp: stamp(second),
  message: {role: 'user', content: [{type: 'tool_result', tool_use_id: 't1', content: text}]}});
const task = text => ({parentUuid: null, type: 'user', message: {role: 'user', content: text}, timestamp: stamp(0)});
const title = text => ({type: 'custom-title', customTitle: text, sessionId: 's'});
const packed = event => Buffer.from(JSON.stringify(event));
const read = event => sessions.readLine(packed(event), 40);

function place(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wall-')));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const file = path.join(root, 'session.jsonl');
  const lines = events => events.map(event => packed(event) + '\n').join('');
  return {
    root, file,
    write: (...events) => fs.writeFileSync(file, lines(events)),
    append: (...events) => fs.appendFileSync(file, lines(events)),
    picture(name) {
      const made = path.join(root, name);
      fs.mkdirSync(path.dirname(made), {recursive: true});
      fs.writeFileSync(made, 'picture');
      return made;
    },
    stream() {
      const stream = new sessions.Stream(file, pictures.findIn([root]));
      stream.refresh();
      return stream;
    },
  };
}

describe('one line of a session file', () => {
  test('what the agent says comes with its time, its model and its place', () => {
    const event = read(said('The roof is drawn.', 5));
    assert.deepEqual([event.text, event.time, event.model, event.offset], ['The roof is drawn.', at(5), 'maker-model-5-6', 40]);
  });

  test('we take the time of a result and none of its content', () => {
    const event = read(result('the content of a file /art/a.png', 7));
    assert.deepEqual([event.time, event.text, event.refs], [at(7), '', []]);
  });

  test("a message to another agent counts as the agent's own words", () => {
    assert.equal(read(called('mcp__t3-code__t3_thread_send', {message: 'The shot is ready', threadId: 'x'})).text, 'The shot is ready');
  });

  test('we hide a key in what the agent says and in its messages', () => {
    for (const event of [said('Done.\npassword: hunter2hunter2'),
      called('mcp__t3-code__t3_thread_send', {message: 'Done.\npassword: hunter2hunter2'})]) {
      assert.equal(read(event).text, `Done.\n${HIDDEN}`);
    }
  });

  test('we never show a command as text', () => {
    assert.equal(read(called('Bash', {command: 'cat notes.txt'})).text, '');
  });

  test("we leave out thinking and the program's own notices", () => {
    assert.equal(read(assistant({type: 'thinking', thinking: 'hm'})).text, '');
    assert.equal(read(said('API Error', 0, '<synthetic>')).text, '');
  });

  test('a picture the agent read keeps its whole name', () => {
    assert.deepEqual(read(called('Read', {file_path: '/art/row 4 (b).png'})).refs, [['/art/row 4 (b).png']]);
  });

  test('we skip a damaged line', () => {
    assert.equal(sessions.readLine(Buffer.from('{"type":"assistant","mess'), 0), null);
    assert.ok(read(said('whole')));
  });
});

describe('the pictures a command names', () => {
  test('we look for a relative name in the folder the command went to', () => {
    const refs = sessions.pictureRefs('cd /art && node draw.js --out film/12.png', '/work');
    assert.deepEqual(refs[0].slice(0, 2), ['/art/film/12.png', '/work/film/12.png']);
  });

  test('we fill in the variables', () => {
    const refs = sessions.pictureRefs('W=/art/mends; montage "$W/a.png" ${W}/b.jpg', '/work');
    assert.deepEqual(refs.map(ref => ref[0]), ['/art/mends/b.jpg', '/art/mends/a.png']);
  });

  test("we leave out a name with a part we don't know", () => {
    assert.deepEqual(sessions.pictureRefs('ls $X/a.png film/*.png film/{n}.png b.png', '/work'), [['/work/b.png']]);
  });
});

describe('what never shows', () => {
  const allHidden = lines => lines.forEach(line => assert.equal(sessions.hideSecrets(line), HIDDEN, line));

  test('we hide a line with a key and keep the others', () => {
    for (const secret of [
    "sk-test-key03-abcdefghijklmnop", "ghp_a1B2a1B2a1B2a1B2a1B2a1B2a1B2a1B2a1B2", "password: hunter2hunter2",
    "Authorization: Bearer abcdefgh12345678", "postgres://ana:hunter2@localhost/db",
    "the value is aB3aB3aB3aB3aB3aB3aB3aB3aB3aB3aB3aB3", "AKIAABCDEFGHIJKLMNOP",
  ]) {
      assert.equal(sessions.hideSecrets(`before\nuse ${secret} here\nand after`), `before\n${HIDDEN}\nand after`, secret);
    }
  });

  test('we hide the common ways to write a password', () => {
    allHidden([
    "AWS_SECRET_ACCESS_KEY=ab/cd+ef/gh12", "SECRET_KEY=abcd1234efgh", "**Password:** hunter2hunter2", "API_KEY_PROD=abcd1234",
    "PRIVATE_KEY=abcd1234", "DB_PASS=abcd12", "passphrase: open the door", "Authorization: Basic ZW9uOmh1bnRlcg==",
    "shpat_abcdef123456", "glsa_abcdef123456", "hf_abcdefghijklmnop", "the password is hunter2", "| Password | hunter2 |",
    "the token 1a2b3c4d5e6f1a2b3c4d5e6f1a2b3c4d5e6f1a2b", "password: abc12", "`token`: `abcd1234`",
    "API key: 0123456789abcdef0123456789abcdef", "private key: aB3dE6gH9jK2mN5pQ8sT1vW4",
    "The API key is 0123456789abcdef0123456789abcdef", "access key aB3dE6gH9jK2mN5pQ8sT1vW4", "password hunter2x",
    "mysql --password hunter2x", "STRIPE_KEY=abcd1234efgh", "pass: hunter2x", "ENCRYPTION_KEY=abcd1234efgh",
    "the token is abc123def456", "the secret is hunter2x", "The password is: hunter2x", "The password is: `hunter2x`",
    "**The password is:** hunter2x", "The token is: abc123def456", "key: 0123456789abcdef0123456789abcdef",
    "The key is abcd1234efgh5678", "the password is 12345678", "password 12345678", "The password for ana is hunter2x",
    "password = '12345678'", "use hunter2x9 as the password", "The password is open sesame", "PIN: 4821", "The pin is 4821",
    "The login is admin:hunter2x", "The code is ABCD1234WXYZ", "pairing code: ABCD-1234", "t3-thread://password:hunter2222",
    "Passphrase was blue horse", "k3j4h5g6f7d8s9a0q1w2e3r4", "password hunterhunter1", "secret = 'open'",
    "The token for GitLab is abc123def4567", "the key for Shopify is 0123456789abcdef0123456789abcdef",
    "0123456789abcdef0123456789abcdef", "key = 01234567890123456789012345678901", "key-0123456789abcdef0123456789abcdef",
    "The passcode is 482193", "contrase\u00f1a: hunter2x", "curl -u ana:hunter2x http://127.0.0.1/",
    "Password (staging): hunter2x",
  ]);
  });

  test('we hide a line that names a secret, whatever comes after', () => {
    allHidden([
    "password plumtree", "{\"password\": \"pw1\"}", "plumtree is the password", "I changed the password to plumtree",
    "db_pw=plumtree88", "the 2FA code is 482915", "code: 482915", "login: ana / plumtree", "creds: ana / plumtree",
    "the token is plumtree", "Cookie: session=8f2c91ab77", "the license key is 8F2C-91AB-77DE-0134",
    "seed phrase: plum tree orchard", "mot de passe: prunier", "mysql -u root -pplumtree88", "PIN for the card: 482",
    "curl --user ana:plumtree https://site.example", "https://plumtree88token@github.com/ana/site.git",
    "mysql://ana:plum/tree@db/ana", "SG.Qm7Zx2LpVt9RbKd4WnYs81.fGh3JkL5mNpQ7rSt", "Qm7Zx2LpVt9RbKd4WnYs81",
    "R8vK-2mQ9-xT4b-N7wL-1cY6-zH3j", "https://site.example/f?sig=Qm7Zx2LpVt9%2BRbKd4",
    "\uff50\uff41\uff53\uff53\uff57\uff4f\uff52\uff44: plumtree", "pass\u200bword: plumtree", "p a s s w o r d : plumtree",
    "[Painter](t3-thread://v2/11111111-aaaa-4bbb-8ccc-222222222222/sk-test-key03-Qm7Zx2LpVt9RbKd4WnYs)",
    "[Painter](t3-thread://v2/11111111-aaaa-4bbb-8ccc-222222222222/password%3Dplumtree88)",
    "[Painter](t3-thread://v2/11111111-aaaa-4bbb-8ccc-222222222222/R8vK2mQ9xT4bN7wL1cY6zH3jF5dS0aGp)",
    "[Painter](t3-thread://v2/11111111-aaaa-4bbb-8ccc-222222222222/thread%3AAKIAQ7ZXN4RTPL2WVB8K)",
    "[Painter](t3-thread://v2/11111111-aaaa-4bbb-8ccc-222222222222/admin:plumtree88)", "{\"pass\":\"plumtree\"}", "a".repeat(600),
  ]);
  });

  test('we hide a value below the word that names it', () => {
    for (const text of [
    "Password:\n```\nplumtree88\n```", "Password:\n\nplumtree88", "| user | password |\n|---|---|\n| ana | plumtree88 |",
    "\"password\":\n  \"plumtree88\"", "The password is\nplumtree88",
    "-----BEGIN PGP PRIVATE KEY BLOCK-----\nplumtree88\n-----END PGP PRIVATE KEY BLOCK-----",
    "---- BEGIN SSH2 ENCRYPTED PRIVATE KEY ----\nplumtree88\n---- END SSH2 ENCRYPTED PRIVATE KEY ----",
  ]) {
      const shown = sessions.hideSecrets(text + '\n\nThe roof is drawn');
      assert.ok(!shown.includes('plumtree88'), text);
      assert.ok(shown.endsWith('\n\nThe roof is drawn'), text);
    }
  });

  test('in a link only the whole id of a thread gets through', () => {
    const start = '[P](t3-thread://v2/56565656-aaaa-4bbb-8ccc-787878787878/';
    const helper = 'thread:subagent:a1b2c3d4e5f607182';
    const launched = 'thread%3Adelegated-task%3Acommand%253Amcp%253A33333333-aaaa-4bbb-8ccc-444444444444'
      + '%253Adelegate-task%253A55555555-aaaa-4bbb-8ccc-666666666666';
    for (const known of [helper, launched]) {
      for (const end of ['', ' is done', ', and rests.']) {
        assert.equal(sessions.hideSecrets(`${start}${known})${end}`), `${start}${known})${end}`);
      }
      for (const more of [':quartzotter88', '/quartzotter88', '?p=quartzotter88', '#quartzotter88', '-quartzotter88', '@quartzotter88', '&quartzotter88']) {
        assert.equal(sessions.hideSecrets(`${start}${known}${more})`), HIDDEN, more);
      }
    }
    for (const bad of [
    "thread:quartzotter88", "thread:subagent:quartzotter88", "thread:subagent:a1b2c3d4e5f60718293a4b",
    "thread:command:quartzotter", "mcp:quartzotter88:delegate-task:55555555-aaaa-4bbb-8ccc-666666666666",
  ]) {
      assert.equal(sessions.hideSecrets(`${start}${bad})`), HIDDEN, bad);
    }
  });

  test('we hide an everyday word that has a value beside it', () => {
    allHidden([
    "ASIAQ7ZXN4RTPL2WVB8K", "sbp_9f8e7d6c5b4a39281706f5e4d3c2b1a0c3d2e1f0", "sntryu_9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c",
    "NRAK-Q7ZXN4RTPL2WVB8KH3MD6YC9SJF", "HRKU-90909090-aaaa-4bbb-8ccc-121212121212", "SSHPASS=quartzotter88", "KEY=quartz88",
    "APP_PIN=4821", "masterKey: quartzotter88", "appKey: 'quartzotter88'", "userPass = quartzotter88", "PASS_PHRASE=quartz otter",
    "ana:quartzotter88@db.example:5432/ana", "{\"key\":\"quartz88\"}", "{\"pin\":\"48\"}", "The pass is quartzotter88",
    "pass quartzotter88", "The passkey is quartzotter88", "The pass code is quartz", "pass-word: quartz",
    "The key is quartz-otter-88", "key (staging): Vb7Kq2Zx9L", "The key we got from Stripe is Vb7Kq2Zx9L",
    "The Stripe key is quartzotter", "Keys: Vb7Kq2Zx9L and Hf6Jg4Ks0P", "Key: ab12-cd34-ef56-gh78", "The code I got is 482915",
    "The door code for the studio is 4821", "one-time code: 48 29 15", "unlock code: quartz", "sign in with ana / quartzotter88",
    "Signed in as ana with quartzotter88", "PIN: 48 21", "The PIN is four eight two one", "The 2 tokens: quartz88 and otter99",
    "Kennwort: quartz", "DJANGO_SALT=quartz88", "JWT_SIGNING=quartzotter88", "https://site.example/in?access=quartzotter88",
    "https://site.example/a?t=quartzotter88", "localhost:5432:ana:ana:quartzotter88", "app code: abcd efgh ijkl mnop",
    "pin code: 48-21", "The final pass: quartzotter88", "usuario: ana / quartzotter88", "The totp seed is Q7ZXN4RTPL2WVB3K",
    "senha: quartz", "\u043f\u0430\u0440\u043e\u043b\u044c: quartz", "The wifi is quartzotter88",
  ]);
  });

  test('we hide a value that is alone below a line about a secret', () => {
    for (const text of [
    "Key:\nquartz88", "The Stripe key:\n```\nquartz88\n```", "PIN:\n4821", "The PIN is\n4821", "The code is:\n482915",
    "Login\nquartz88", "| site | key |\n|---|---|\n| shop | quartz88 |", "## Credentials\n\nana\nquartz88",
    "The password is on the next line.\nquartz88", "Password:\n\n```\n\nquartz88\n```", "Credentials:\n\nuser: ana\n\nquartz88",
  ]) {
      const shown = sessions.hideSecrets(text + '\n\nThe roof is drawn');
      assert.doesNotMatch(shown, /quartz88|4821|482915/, text);
      assert.ok(shown.endsWith('\n\nThe roof is drawn'), text);
    }
  });

  test('we hide the whole block below a line that ends before its value', () => {
    assert.equal(sessions.hideSecrets('Passphrase:\nblue horse in the barn\nand a hill\n\nThe roof is drawn'), `${HIDDEN}\n${HIDDEN}\n${HIDDEN}\n\nThe roof is drawn`);
  });

  test("a very long word doesn't slow us down", () => {
    const start = process.cpuUsage();
    for (const word of ['x '.repeat(100000), ('.'.repeat(499) + ' ').repeat(400), 'so ' + '`'.repeat(100000), 'cd a;'.repeat(40000),
      'a'.repeat(60) + ' is long', 'key ' + '1'.repeat(60) + 'x', 'key a' + '-'.repeat(60), 'a.'.repeat(100000), '.'.repeat(200000), '_key'.repeat(50000), 'token'.repeat(40000), 'a'.repeat(60000), 'a_'.repeat(30000),
      'a1'.repeat(30000), '/a'.repeat(30000), 'token_'.repeat(4000), 'key'.repeat(20000), 'password'.repeat(4000)]) {
      sessions.hideSecrets(word);
      sessions.namedInText(word);
      sessions.pictureRefs(word, '/work');
    }
    assert.ok(process.cpuUsage(start).user < 5e6);
  });

  test('we hide a private key whole', () => {
    const shown = sessions.hideSecrets('a\n-----BEGIN RSA PRIVATE KEY-----\nabc\ndef\n-----END RSA PRIVATE KEY-----\nb');
    assert.ok(!shown.includes('abc'));
    assert.ok(shown.startsWith('a\n') && shown.endsWith('\nb'));
  });

  test('we hide a line that names a secret path', () => {
    assert.ok(!sessions.hideSecrets('the file /app/.env says DB=1').includes('DB=1'));
  });

  test('the ordinary work stays easy to read', () => {
    for (const line of [
    "Commit 1a2b3c4d5e6f1a2b3c4d5e6f1a2b3c4d5e6f1a2b is on the branch", "The clean keys lie in /art/garden/rough-keys/12.png",
    "Second pass: the roof is drawn again", "Third pass: 12 of 84 frames", "The token was not needed",
    "The password was not opened", "The code is in wall.py and the tests pass", "The code is ready for shot 7",
    "The password is hidden now", "The secret was never read", "Pin 12 of the rig moves", "The key is section_2_frame_18",
    "Fixed in one pass: 1a2b3c4", "The clean keys are in commit 1a2b3c4d5e6f1a2b3c4d5e6f1a2b3c4d5e6f1a2b",
    "See 2026-01-02-0304-garden-picture-1B-blue-lines.png",
    "The [garden](t3-thread://v2/11111111-aaaa-4bbb-8ccc-222222222222/thread:delegated-task:command%3Amcp%3A33333333-aaaa-4bbb-8ccc-444444444444%3Adelegate-task%3A55555555-aaaa-4bbb-8ccc-666666666666) is drawn",
    "The [helper](t3-thread://v2/11111111-aaaa-4bbb-8ccc-222222222222/thread%3Adelegated-task%3Acommand%253Amcp%253A77777777-aaaa-4bbb-8ccc-888888888888%253Adelegate-task%253A99999999-aaaa-4bbb-8ccc-000000000000) paints",
    "Key frames: 12, 24 and 36", "The key: frame 79", "The keys lie in round-three/the-garden/0461.png",
    "Key 0452 is clean, and key 0461 waits", "The key is frame 79, drawn from picture 4",
    "No secret or password was opened, and shot2 is done", "No key or token was read", "The key poses: 4 of 12 are clean",
    "The run used 482,915 tokens.", "I didn't open any password, key or token.", "No secret, .env file or token was read.",
    "The basic structure holds.", "Draw scene_12_section_03_key_07.png again", "primary_key = thread_id",
    "Scene12-Shot04-final.png is on the wall.", "The join is Take2_Scene3.mp4, 14 seconds long.",
    "Scene12KeyPose07.png has the new roof.", "I did not open any password or key.", "I opened no password, key or token.",
    "I haven't opened any password.", "No password was opened or printed.", "Colour pass: done on 12 of 84 frames.",
    "Shadow pass: 40 frames left.", "The pin on the ankle holds until frame 240.", "Pin the doorer at 1280 px and wider.",
    "The client code is in assets/app.js.", "The API code is in lib/site/router.ex.", "The login test passes.",
    "The design tokens are in theme.css.", "Tokens so far: 120k in, 8k out.",
    "The API key is missing, so the upload waits for you.", "Key 12 lands on shot4 at frame79",
    "The pass file pass-a1b2c3d4e5f607182 is gone", "The key pose of scene12 is k07", "Pass: 41 of 41.", "Tokens used: 1,204,331",
    "The [reader](t3-thread://v2/11111111-aaaa-4bbb-8ccc-222222222222/thread%3Asubagent%3Aa0000000000000001) is done",
    "It used 120000 tokens and thread 12121212-aaaa-4bbb-8ccc-343434343434",
  ]) {
      assert.equal(sessions.hideSecrets(line), line);
    }
  });

  test('which paths are secret', () => {
    for (const name of [
    "/a/.env", "/a/.envrc", "/a/.env.local/x.png", "/a/prod.env", "/a/secrets/x.png", "/a/server.pem", "/a/my-token.png",
    "/a/.ssh/id_rsa",
  ]) {
      assert.ok(sessions.isSecretPath(name), name);
    }
    for (const name of [
    "id_rsa.png", "my.id_ed25519.jpg", ".ssh/a.png", "server.pem.png", "private_key.png", "api-key.jpg", "secret.png",
    ".gnupg/a.png",
  ]) {
      assert.ok(sessions.isSecretPath('/a/' + name), name);
    }
    for (const name of [
    "rough-keys/environment.png", "key_pose_3.png", "keys/k01.png", "monkey.png", "scene2/key-frames.mp4",
  ]) {
      assert.ok(!sessions.isSecretPath('/a/' + name), name);
    }
  });

  test('we hide a password in another alphabet', () => {
    allHidden(['Моя парольная фраза, пароль: кварц', 'password é8ñandú9', 'contraseña：ciruelo', 'the PİN is 4821', 'the key ıs Vb7Kq2Zx9L']);
  });
});

test('we take the first sentence without the note of the chat app', () => {
  assert.equal(sessions.firstSentence('[T3 Code: the agent in T3 thread "a.b" sent this message, not the user.]\n\nDraw the roof. Then stop.'),
    'Draw the roof');
});

describe('reading a file', () => {
  test('the lines come from the end, each with its place', t => {
    const {file, write} = place(t);
    write(said('one'), said('two'.repeat(900000)), said('three'));
    const lines = [...sessions.linesBack(file, sessions.wholeEnd(file))];
    assert.deepEqual(lines.map(([, line]) => line.length), ['three', 'two'.repeat(900000), 'one'].map(text => packed(said(text)).length));
    const raw = fs.readFileSync(file);
    assert.ok(lines.every(([start, line]) => raw.subarray(start, start + line.length).equals(line)));
  });

  test('we leave a last line that is half written for later', t => {
    const {file} = place(t);
    fs.writeFileSync(file, packed(said('one')) + '\n' + packed(said('two')));
    assert.equal(sessions.wholeEnd(file), packed(said('one')).length + 1);
    assert.deepEqual([...sessions.linesForward(file, 0)].map(([, line]) => String(line)), [String(packed(said('one')))]);
  });
});

describe('the end of a thread', () => {
  const texts = stream => stream.entries.map(entry => entry.text);
  const shown = stream => stream.entries.map(entry => [entry.text, entry.pictures.map(one => one.path)]);

  test('the end of the thread shows in the order it was written', t => {
    const {write, stream} = place(t), count = sessions.CARD_ENTRIES + 3;
    write(task('Draw.'), ...Array.from({length: count}, (_, n) => said(`text ${n}`, n)), result('done', 40));
    const found = stream();
    assert.deepEqual(texts(found), Array.from({length: count - 3}, (_, n) => `text ${n + 3}`));
    assert.deepEqual([found.active, found.model], [at(40), 'maker-model-5-6']);
  });

  test('words and pictures come together, in order', t => {
    const {root, picture, write, stream} = place(t);
    const first = picture('1.png'), second = picture('2.png'), film = picture('film.mp4');
    write(said('I look at the roof.', 1), called('Read', {file_path: first}, 2), said('Now the door.', 3),
      called('Bash', {command: 'convert 1.png 2.png; play film.mp4; ls none.png'}, 4, root),
      called('Read', {file_path: path.join(root, 'gone.png')}, 5));
    assert.deepEqual(shown(stream()), [['I look at the roof.', []], ['', [first]], ['Now the door.', []], ['', [first, second, film]]]);
  });

  test('a title wins over the task, and the newest title wins over the others', t => {
    const {write, stream} = place(t);
    write(task('Draw the roof. Stop.'), said('a'));
    assert.equal(stream().name, 'Draw the roof');
    write(title('Old'), task('Draw the roof. Stop.'), title('Roof of the barn'), said('a'));
    assert.equal(stream().name, 'Roof of the barn');
  });

  test('new lines show up as they come in', t => {
    const {write, append, stream} = place(t);
    write(task('Draw.'), said('one', 1));
    const found = stream();
    append(said('two', 70), title('Renamed'));
    assert.equal(found.refresh(), true);
    assert.deepEqual(texts(found), ['one', 'two']);
    assert.deepEqual([found.active, found.name], [at(70), 'Renamed']);
    assert.equal(found.refresh(), false);
  });

  test("we read a file again when it's written again from the start", t => {
    const {write, stream} = place(t);
    write(task('Draw.'), said('one '.repeat(50)));
    const found = stream();
    write(said('new'));
    found.refresh();
    assert.deepEqual(texts(found), ['new']);
  });

  test('a picture named before it was made shows once it exists', t => {
    const {root, picture, write, append, stream} = place(t);
    write(called('Bash', {command: 'convert in out/late.png'}, 1, root));
    const found = stream();
    assert.deepEqual(found.entries, []);
    const late = picture('out/late.png');
    append(result('ok', 5));
    found.refresh();
    assert.deepEqual(shown(found), [['', [late]]]);
  });
});

describe('the pictures the page can show', () => {
  test('we give a picture inside the folders and refuse the rest', t => {
    const {root, picture} = place(t), art = path.join(root, 'art'), inside = picture('art/a.png'), outside = picture('b.png');
    assert.equal(pictures.servable(inside, [art]), inside);
    fs.symlinkSync(outside, path.join(art, 'link.png'));
    for (const name of [outside, `${art}/link.png`, `${art}/../b.png`, picture('art/.env'), picture('art/x.env'), picture('art/notes.txt'),
      picture('art/secrets/a.png'), picture('art-two/a.png'), `${art}/none.png`, 'art/a.png', '/a\0.png']) {
      assert.throws(() => pictures.servable(name, [art]), pictures.Refused, name);
    }
  });

  test('only a real picture gets a small copy', async t => {
    const {root} = place(t), outside = path.join(root, 'outside.png'), drawing = path.join(root, 'drawing.png');
    execFileSync('convert', ['-size', '40x40', 'xc:red', outside]);
    fs.writeFileSync(drawing, '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" '
      + `width="40" height="40"><image width="40" height="40" xlink:href="${outside}"/></svg>`);
    assert.equal((await pictures.pictureStill(drawing)).length, 0);
    for (const kind of ['png', 'jpg', 'gif', 'webp']) {
      const source = path.join(root, `real.${kind}`);
      execFileSync('convert', [outside, source]);
      assert.equal((await pictures.pictureStill(source)).subarray(0, 2).toString('hex'), 'ffd8', kind);
    }
  });

  test("a playlist with a film's name shows nothing, and a film shows its first frame", async t => {
    const {root} = place(t), film = path.join(root, 'film.mp4'), playlist = path.join(root, 'list.mp4');
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=64x48:d=0.2', film]);
    fs.writeFileSync(playlist, 'ffconcat version 1.0\nfile film.mp4\n');
    assert.equal((await pictures.filmStill(film)).subarray(0, 2).toString('hex'), 'ffd8');
    assert.equal((await pictures.filmStill(playlist)).length, 0);
  });
});

describe('the name of a model', () => {
  test('a name made of brackets takes no time to read', () => {
    const start = process.cpuUsage();
    for (let count = 0; count < 20; count += 1) sessions.modelName('[ '.repeat(9000));
    assert.ok(process.cpuUsage(start).user < 1e6);
  });
});
