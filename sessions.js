// Reads the session files of the agents, to find what each one wrote and which pictures it named.
//
// A session file can grow to gigabytes, so we read it from the end and then follow it from the last place we read. An entry's
// id is the byte where its line starts, which never changes.
import fs from 'node:fs';

const CHUNK = 1 << 20;
const HEAD_BYTES = 4 << 20;
const CARD_BYTES = 24 << 20;
export const CARD_ENTRIES = 14;
const EVENTS_KEPT = 40;
const ENTRY_PICTURES = 6;
const MADE_WITHIN_SECONDS = 300;
const REFS_PER_COMMAND = 12;
const MOVES_PER_COMMAND = 50;
const LONGEST_NAME = 140;
const LONGEST_LINE = 20000;

// JavaScript's own \w, \b, \d and \s only know the English letters. A password can come next to a word in any language. So we
// write the patterns the short way and widen them here. A name in angle brackets stands for one of the PARTS.
const LETTER = '\\p{L}\\p{N}_';
const SPACE = '\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
const INSIDE = {'\\w': LETTER, '\\d': '\\p{Nd}', '\\s': SPACE};
const OUTSIDE = {'\\w': `[${LETTER}]`, '\\d': '\\p{Nd}', '\\s': `[${SPACE}]`, '\\S': `[^${SPACE}]`, '.': '[^\\n]',
  '\\b': `(?:(?<=[${LETTER}])(?![${LETTER}])|(?<![${LETTER}])(?=[${LETTER}]))`};
const MIXED = /(?=\w{0,80}\d)(?=\w{0,80}[A-Za-z])/;
const THINGS = /(?:(?:passwords?|keys?|tokens?|secrets?|credentials?|\.env files?)(?:,\s|\sor\s|\sand\s|,\sor\s)?){1,6}/;
const DONE_TO = /(?:opened|read|shown|printed|used|needed|found|stored|touched|missing)(?:\sor\s(?:opened|read|shown|printed|used|stored))?/;
const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/;
const PARTS = {MIXED, THINGS, DONE_TO, UUID, MARKS: /["'*`|=:\s-]{0,20}/, COMMIT: /[0-9a-f]{7,40}\b/, MARK: /(?::|%(?:25){0,3}3A)/,
  PHRASE_END: /(?=\s*(?:[.,;]|$|and\b|but\b))/};

function widened(source) {
  let inside = false;
  return source.replace(/\\[^]|[[\].]/g, mark => {
    if (mark === '[') inside = true;
    if (mark === ']') inside = false;
    return (inside ? INSIDE : OUTSIDE)[mark] ?? mark;
  });
}

// Joins several patterns into one that finds any of them.
function anyOf(flags, ...patterns) {
  const source = patterns.map(one => one.source).join('|').replace(/<([A-Z_]+)>/g, (_, name) => PARTS[name].source);
  return new RegExp(widened(source), flags + 'u');
}
const whole = (flags, ...patterns) => new RegExp(`^(?:${anyOf(flags, ...patterns).source})$`, flags + 'u');

export const HIDDEN = '[A line is hidden here, because it looks like it holds a key]';
const KEY_BLOCK = anyOf('gi', /-{4,5} ?BEGIN [^\n-]{0,40}PRIVATE KEY[^\n-]{0,20}-{4,5}[^]*?(?:-{4,5} ?END [^\n-]{0,40}PRIVATE KEY[^\n-]{0,20}-{4,5}|$)/);
const KEY_SHAPES = anyOf('i',
  /\b(?:sk|pk|rk)[-_][\w-]{12,}|\bgh[a-z]_\w{16,}|\bgithub_pat_|\bglpat-|\bxox[a-z]-|\bA[KS]IA[A-Z0-9]{12,}|\bsbp_\w{8,}|\bsntry[a-z]_|\bbkua_/,
  /\bNRAK-|\bHRKU-|\bpat-[a-z]{2,3}\d-|\bAIza[\w-]{20,}|\beyJ[\w-]{8,}\.[\w-]|\b(?:[0-9a-f]{32}|[0-9a-f]{48,})\b|\b(?:shp[a-z]{2}|glsa|hf)_\w{8,}/,
  /\bSG\.[\w-]{10,}|\bdop_v1_|\bsq0[a-z]{3}-|\brubygems_|\bdckr_pat_|\b1\/\/0|\bya29\.|\blin_api_|\/api\/webhooks\/|hooks\.slack\.com/,
  /PuTTY-User-Key|\bssh-(?:rsa|ed25519)\b|:\/\/[^\s@]{0,300}[^\s@/]@|\b\w{1,30}:[^\s@/:]{4,60}@[\w-]/,
  /[?&](?:sig|signature|key|code|auth|access|t)=[^\s&]{6}|:\d{2,5}:\w+:\w+:\S|\s-u\s?[^\s:]{1,80}:\S|--user[\s=]|\bsudo\s+-S/,
  /\b(?:mysql\w*|sshpass|psql)\b[^\n]{0,80}\s-p/);
// There's no end to the ways of writing a secret, so we hide any line that names one, whatever comes after it. We only take out
// the phrases in NO_SECRET first. They're complete, so nothing can stand between their words.
const SECRET_WORD = anyOf('i',
  /p\s?a\s?s\s?s[\s*_-]{0,3}w\s?o\s?r\s?d|passwd|pass[\s_-]?(?:phrase|code|key)\b|passwort|kennwort|\bsenha\b|\bпароль/,
  /\bsign(?:ed)?[ -]in\b[^\n]{0,40}\d|(?:\b\w{0,20}(?:_|DB|SSH|SMTP))pass\s?=|\w[a-z]Pass\b|\buser\w{0,10}\s?:[^\n]{0,40}\/|\bPIN\b\s?(?:is\b|:|=)|_PIN\b/,
  /["'](?:key|pin)["']\s?:|contrase[nñ]a|mot de passe|\bclave\b|pwd|secret|credential|\bcreds?\b|token|\botp\b|\b[2m]fa\b|cookie|\bsession_?id\b/,
  /(?:\b|_)auth(?:orization)?\b|\bbearer\b|\busername\b|\busuario\b|\b[th]otp\b|\bsalt\s?=|\bpin code\b|\bapp code\s?:|\bpass["'`\s]{0,3}[=:]/,
  /(?:\b|_)pw\b|\w_pass\b|\/\s?pass\s|\bpin\b(?![^\n]{0,40}(?:frame|px|shot))[^\n]{0,40}\d{3}|\blog[ -]?in\b(?!\s(?:page|screen|form|button)\b)/,
  /_key["'`\s]{0,3}[=:]/,
  /(?:api|access|private|encryption|licen[cs]e|signing|client|ssh|recovery|backup|seed|pairing|verification|security|activation)[\s_-]?(?:key|phrase)/,
  /(?:recovery|backup|pairing|verification|security|activation|one-time|unlock)[\s_-]?code|(?:t3-thread:\/\/v\d|t3code:\/\/threads)\/\S/);
const UPPER_KEY = anyOf('',
  /\b[A-Z]{2,}(?:_[A-Z]+)+=["']?(?=[a-z-]{0,40}\d)(?=\d{0,40}[a-z])[\w-]{6,}|\b(?:[a-z]+Key|KEY)\s?[:=]/,
  /\b(?!The|This|That|Each|Every|No|A|Next|Last|First|New|One)[A-Z][a-z]+ key (?:is|was)\b|[A-Z0-9]_KEYS?(?![a-z])/,
  /\bBasic\s+(?=[\w+/]{0,80}(?:[a-z][A-Z]|\d))[\w+/]{8,}/);
// We say "key" and "code" all day in this work, so they only count when something right beside them looks like a real one.
const BESIDE_KEY = anyOf('i',
  /\bkey\b(?:\s+(?:for|of|to)\s+\w{1,30})?<MARKS>(?:(?:is|was)\b<MARKS>)?(?!<COMMIT>)(?:<MIXED>[A-Za-z0-9]{10,}|\d{16,})/,
  /\bcode\b<MARKS>(?:(?:is|was)\b<MARKS>)?(?!<COMMIT>[^\d])(?:\d{4,}\b|(?=[\w-]{0,40}\d)(?-i:[A-Z0-9-]{6,})\b)/);
const NO_SECRET = anyOf('gi',
  /\b\d[\d.,]{0,15}\s?(?:k|m|million|thousand)?\s?tokens?\b(?!\s?[:,=]\s?\w*\d)|\btoken (?:count|usage|budget|limit)\b|\b(?:primary|foreign)_key\b/,
  /\b(?:login|auth) (?:tests?|page|screen|form)\b|\bdesign tokens\b|\btokens so far: \d+k? in, \d+k? out\b|\bpass:\s\d{1,4} of \d{1,4}\b/,
  /\btokens(?: used)?:\s\d[\d,.]{0,15}(?![^\s,.])/,
  /\b(?:first|second|third|fourth|fifth|last|final|next|one|each|this|clean|line|paint|colou?r|shadow|light|ink|\d{1,3}\w{0,2})\spass\b(?!\s?[:=]\s?(?![0-9a-f]{7,40}\s*$)[\w-]*\d[\w-]*\s*$)/,
  /\bno\s<THINGS>\s(?:was|were|is)\s<DONE_TO>\b<PHRASE_END>|(?:n't|\bnot)\s(?:open(?:ed)?|read|print(?:ed)?|show|use[dn]?|need)\sany\s<THINGS><PHRASE_END>/,
  /\b(?:opened|read|used|printed)\sno\s<THINGS><PHRASE_END>/,
  /\bthe\s(?:API\s)?<THINGS>\s(?:was|were|is)\s(?:(?:not|never)\s<DONE_TO>|(?:hidden|masked|missing)(?:\snow)?)\b<PHRASE_END>/);
const AWAITS_VALUE = anyOf('i', /(?:[:=|{(,`]|\b(?:is|was)|passwords?|tokens?|secrets?|keys?)["'*`\s]*$/);
// The ids the chat app gives its threads are long and mixed, the same as a key. We read anything else inside a link as words.
const THREAD_LINK = anyOf('g', /\b(?:t3-thread:\/\/v\d|t3code:\/\/threads)\/<UUID>\/(?:<UUID>|thread<MARK>subagent<MARK>[0-9a-f]{17}|thread<MARK>delegated-task<MARK>command<MARK>mcp<MARK><UUID><MARK>delegate-task<MARK><UUID>)(?=[\s)\]>"'`,;]|\.?(?:\s|$))/);
// In a repeated group, each run of letters or digits has to end before the next one begins, or the pattern tries every way
// there is to cut one long word. We say "key", "pass", "pin" and "code" all day about drawings, so we hide a line with one of
// them when it also has a word of letters and digits that isn't a name from the work or a file.
const EVERYDAY = anyOf('i', /\b(?:keys?|pass|pins?|codes?|tokens|wi-?fi)\b/);
const VALUE_WORD = whole('i', /(?=[a-z-]{0,60}\d)(?=[\d-]{0,60}[a-z])[a-z0-9-]{6,}|(?=[a-z]+-[a-z]+-\d)[\w-]+/);
const WORK_WORD = whole('i', /[0-9a-f]{7,40}/,
  /(?:(?:shot|scene|frame|key|pose|take|pass|picture|row|section|part|step|round|draft|test|line|page|version|v|k|s|f|p|clean|rough|final|first|last|the|of|and|to|in|on|a|b|c)?[-_]?\d*(?!\d)[-_]?){1,8}/,
  /\d+(?:x\d+|px|fps|kb|mb|gb|ms|k|s|th|nd|rd|st)|\d{4}-.*|[a-z]+-\d|[a-z]+-[a-z]+-\d-\d|pass-(?:a[0-9a-f]{16}|<UUID>)/);
const CODE_NUMBER = anyOf('i', /\bcode\b[^\n]{0,40}?(?:\b(?:is|was)|:)\s?\d(?:\s?\d){3,9}\b(?!\s?(?:lines|px|files|tests|frames|bytes))/);
const WORK_PICTURE = anyOf('g', /\b(?:[A-Z]?[a-z]+(?![a-z])\d{0,4}(?!\d)[-_]?){1,12}\.(?:jpe?g|png|webp|gif|mp4)\b/);
const ASKS_VALUE = anyOf('i', /(?:\b(?:keys?|pin|codes?)\s?(?:is|was)?\s?:?|\|\s?(?:key|pin|code)\s?\|)\s*$/);
const ONE_WORD = whole('', /\s*(?:[-*>]\s)?(?:\S{1,200}|\w{1,20}:\s\S{1,200})\s*/);
const TABLE_OR_FENCE = anyOf('', /^\s*(?:\||```)/);
const LONG_WORD = /[A-Za-z0-9]{16,}|[A-Za-z0-9+/]{40,}/g;
const DASHED_WORD = /[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)+/g;
const SMALL_KEY = anyOf('', /\b(?![0-9a-f]{40}\b)(?=[a-z]{0,60}\d)(?=\d{0,60}[a-z])[a-z0-9]{24,}\b/);
const UNSEEN = /[\u00ad\u200b-\u200f\u2060\ufeff]/g;
const TOO_LONG = anyOf('', /\S{500,}/); // no name or address in our work is this long, and we can't read through one in time
const NO_NAME = anyOf('g', /\S{500,}|\.{4,}/);
const WORD_ENDS = anyOf('', /[\s"'`<>|;,()\[\]]+/);
const VALUE_ENDS = anyOf('', /[\s"'`<>|;,()\[\]=:*]+/);
const EDGES = anyOf('g', /^\s+|\s+$/);
const SECRET_NAMES = new Set(['secret', 'secrets', 'token', 'tokens', 'credential', 'credentials', 'rsa', 'ed25519', 'ecdsa', 'ssh', 'gnupg',
  'pem', 'pfx', 'keystore']);
const KEY_FILE = /(?:private|api|ssh|access|secret)[^a-z0-9]?keys?(?![a-z])/u; // "key" alone means a key pose
const SECRET_ENDINGS = ['.env', '.pem', '.key', '.p12', '.pfx', '.jks', '.keystore'];

const PICTURE_WORD = anyOf('gi', /[^\s'"`<>|;,()\[\]=]{1,400}\.(?:jpe?g|png|webp|gif|mp4)\b/);
const PICTURE_FILE = whole('i', /.+\.(?:jpe?g|png|webp|gif|mp4)/);
const ASSIGNED = anyOf('g', /(?:^|[\s;&|(])([A-Za-z_]\w*)\s*=\s*(?:(?:pathlib\.)?Path\()?f?(["']?)([^\s"';&|()]+)\2/);
const WENT_TO = anyOf('g', /(?:^|[\s;&|(])cd\s+(["']?)([^\s"';&|()]+)\1/);
const VARIABLE = anyOf('g', /\$?\{(\w+)\}|\$(\w+)/);
const UNKNOWN_PART = /[$*?{}]/;

const TIME = '"timestamp":"';
const STAMP = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)$/;
const TOOL_NOTE = anyOf('', /^\s*\[T3 Code:[^]*?\]\s*/);
const SENTENCE_END = anyOf('', /[.!?:](?=\s|$)|\n/);
const NOT_A_NUMBER = /"(?:[^"\\]|\\.)*"|-?\b(?:NaN|Infinity)\b/g;

// What goes into these tools is something the agent wrote to somebody.
const MESSAGES = {
  'mcp__t3-code__t3_thread_send': ['message', 'Message to another agent'],
  'mcp__t3-code__send_to_user': ['message', 'Message to the owner'],
  'mcp__t3-code__delegate_task': ['task', 'Task for another agent'],
  SendMessage: ['message', 'Message to another agent'],
  Agent: ['prompt', 'Task for a helper'],
};

export function epoch(stamp) {
  const [year, month, day, hour, minute, second] = (STAMP.exec(stamp) ?? []).slice(1).map(Number);
  const time = Date.UTC(year, month - 1, day, hour, minute, second);
  if (!(new Date(time).toJSON()?.startsWith(stamp))) throw new Error(`This isn't a time: ${stamp}`);
  return time / 1000;
}

const trimmed = text => text.replace(EDGES, '');
const lastOf = (text, count) => Array.from(text.slice(-2 * count)).slice(-count).join('');
const joined = (place, name) => (name.startsWith('/') ? name : place.endsWith('/') ? place + name : `${place}/${name}`);

// What never shows

export const isSecretPath = file => file.toLowerCase().split('/').some(isSecretName);

function isSecretName(name) {
  if (name.startsWith('.env') || SECRET_ENDINGS.some(ending => name.endsWith(ending))) return true;
  return KEY_FILE.test(name) || name.split(/[^a-z0-9]+/).some(part => SECRET_NAMES.has(part));
}

function looksSecret(given) {
  if (given.length > LONGEST_LINE || TOO_LONG.test(given)) return true;
  const plain = given.normalize('NFKC').replace(UNSEEN, '').replace(/[İı]/g, 'i').replace(THREAD_LINK, '');
  const line = unquoted(unquoted(plain)).replace(WORK_PICTURE, '').replace(NO_SECRET, '');
  if ([KEY_SHAPES, SECRET_WORD, UPPER_KEY, BESIDE_KEY, CODE_NUMBER, SMALL_KEY].some(form => form.test(line))) return true;
  if (EVERYDAY.test(line) && line.split(VALUE_ENDS).some(isValue)) return true;
  if (line.split(WORD_ENDS).some(word => /[/.]/.test(word) && isSecretPath(word.replace(/[.:]+$/, '')))) return true;
  return (line.match(LONG_WORD) ?? []).some(isMixed)
    || (line.match(DASHED_WORD) ?? []).some(word => word.split(/[-_]/).filter(isMixed).length > 1);
}

const unquoted = text => text.replace(/(?:%[0-9a-f]{2})+/gi, run => Buffer.from(run.replaceAll('%', ''), 'hex').toString());

const isValue = word => VALUE_WORD.test(word) && !WORK_WORD.test(word);

// A long word with capitals, small letters and digits is a key. A name or a commit only has one or two of the three.
const isMixed = word => /[A-Z]/.test(word) && /[a-z]/.test(word) && /[0-9]/.test(word);

// When a line names a secret, the value can be below it. If the line ends before the value, we hide the next block too. After
// any such line we also hide the lines that are a single word, a table or a fence.
export function hideSecrets(text) {
  let waiting = false, inside = false, below = false;
  return text.replace(KEY_BLOCK, HIDDEN).split('\n').map(line => {
    if (!trimmed(line)) {
      waiting = waiting && !inside;
      inside = false;
      return line;
    }
    const secret = looksSecret(line);
    inside ||= waiting;
    const alone = below && (TABLE_OR_FENCE.test(line) || (line.length < 300 && ONE_WORD.test(line)));
    const hidden = secret || waiting || alone;
    waiting ||= secret && AWAITS_VALUE.test(lastOf(line, 60));
    below = hidden || ASKS_VALUE.test(lastOf(line, 60));
    return hidden ? HIDDEN : line;
  }).join('\n');
}

export function firstSentence(task) {
  const plain = trimmed(task.replace(TOOL_NOTE, '')), end = plain.search(SENTENCE_END);
  return Array.from(trimmed(end < 0 ? plain : plain.slice(0, end))).slice(0, LONGEST_NAME).join('');
}

// Which pictures an agent named

const pictureWords = text => [...new Set((text.match(PICTURE_WORD) ?? []).reverse())];

// Gives the pictures a shell command names, the last one first, each with the places where it could be.
export function pictureRefs(given, cwd) {
  const command = given.replace(NO_NAME, ''), known = new Map();
  for (const [, name, , value] of command.matchAll(ASSIGNED)) known.set(name, filled(value, known));
  const moves = [...command.matchAll(WENT_TO)].slice(0, MOVES_PER_COMMAND), went = [cwd];
  for (const [, , target] of moves) went.unshift(joined(went[0], filled(target, known)));
  const places = [...new Set([...went, ...[...known.values()].filter(value => value.startsWith('/'))])].filter(place => !UNKNOWN_PART.test(place));
  const names = [...new Set(pictureWords(command).map(word => filled(word, known)))].filter(name => !UNKNOWN_PART.test(name));
  return names.slice(0, REFS_PER_COMMAND).map(name => [...new Set(places.map(place => joined(place, name)))]);
}

const filled = (word, known) => word.replace(VARIABLE, (found, a, b) => known.get(a ?? b) ?? found);

export const namedInText = text => pictureWords(text.replace(NO_NAME, '')).filter(word => word.startsWith('/')).map(word => [word]);

// One line

const newEvent = (offset, given = {}) => ({offset, time: 0, text: '', label: '', model: '', title: '', agentName: '', refs: [], ...given});

// Gives the event of a line, or null when the line says nothing about the agent. We check the bytes first because most lines
// are copies of requests, megabytes long.
export function readLine(line, offset) {
  const fromUser = line.includes('"type":"user"');
  if (!fromUser && !['"type":"assistant"', '"type":"custom-title"', '"type":"agent-name"'].some(mark => line.includes(mark))) return null;
  try {
    if (fromUser) {
      const stamp = lastStamp(line);
      return stamp && newEvent(offset, {time: epoch(stamp)});
    }
    const raw = parsed(line);
    return Object.hasOwn(READERS, raw.type) ? READERS[raw.type](raw, offset) : null;
  } catch { // the line is damaged or has another shape
    return null;
  }
}

function lastStamp(line) {
  for (let place = line.lastIndexOf(TIME); place >= 0; place = place && line.lastIndexOf(TIME, place - 1)) {
    const stamp = line.toString('latin1', place + TIME.length, place + TIME.length + 19);
    if (STAMP.test(stamp)) return stamp;
    if (!place) return null;
  }
  return null;
}

// Some lines have NaN, which isn't JSON. We read it as nothing, so the words beside it still show.
function parsed(line) {
  const text = new TextDecoder('utf-8', {fatal: true}).decode(line);
  try {
    return JSON.parse(text);
  } catch (error) {
    if (!/NaN|Infinity/.test(text)) throw error;
    return JSON.parse(text.replace(NOT_A_NUMBER, found => (found.startsWith('"') ? found : 'null')));
  }
}

function needed(from, name, kind = 'string') {
  if (typeof from?.[name] !== kind || from[name] === null) throw new TypeError(`${name} is missing`);
  return from[name];
}

function readAssistant(raw, offset) {
  const {message} = raw, event = newEvent(offset, {time: epoch(needed(raw, 'timestamp').slice(0, 19))});
  if (!Object.hasOwn(message, 'model')) throw new TypeError('model is missing');
  if (message.model === '<synthetic>') return event;
  if (typeof message.model === 'string') event.model = message.model;
  for (const block of needed(message, 'content', 'object')) {
    if (!block.type) throw new TypeError('type is missing');
    BLOCKS[block.type]?.(event, block, raw.cwd || '/'); // we skip thinking and any other block, because the agent didn't write it to be read
  }
  event.text = hideSecrets(trimmed(event.text));
  return event;
}

function addText(event, text) {
  event.text += text + '\n';
  event.refs.push(...namedInText(text));
}

const CALLS = {
  Bash(event, given, cwd) {
    event.label = 'Worked on';
    event.refs.push(...pictureRefs(needed(given, 'command'), cwd));
  },
  Read(event, given) {
    event.label = 'Looked at';
    if (PICTURE_FILE.test(needed(given, 'file_path'))) event.refs.push([given.file_path]);
  },
};

function addCall(event, block, cwd) {
  const name = needed(block, 'name'), given = needed(block, 'input', 'object');
  if (Object.hasOwn(CALLS, name)) return CALLS[name](event, given, cwd);
  if (!Object.hasOwn(MESSAGES, name)) return;
  const [key, label] = MESSAGES[name];
  event.label = label;
  addText(event, needed(given, key));
}

const BLOCKS = {__proto__: null, text: (event, block) => addText(event, needed(block, 'text')), tool_use: addCall};
const READERS = {
  assistant: readAssistant,
  'custom-title': (raw, offset) => newEvent(offset, {title: String(raw.customTitle ?? '')}),
  'agent-name': (raw, offset) => newEvent(offset, {agentName: String(raw.agentName ?? '')}),
};

// Reading the file, from its end or from a place

function* opened(file, read) {
  const handle = fs.openSync(file);
  try {
    yield* read(handle);
  } finally {
    fs.closeSync(handle);
  }
}

function pieceAt(handle, place, size) {
  const piece = Buffer.allocUnsafe(size);
  return piece.subarray(0, fs.readSync(handle, piece, 0, size, place));
}

// Gives whole lines, the last one first, each with the byte where it starts. `end` is the start of a line or the end of the file.
export const linesBack = (file, end) => opened(file, function* read(handle) {
  let later = []; // the pieces of a line whose start we haven't read yet, in their order
  for (let place = end; place > 0;) {
    const size = Math.min(CHUNK, place);
    place -= size;
    const piece = pieceAt(handle, place, size);
    let stop = piece.length;
    for (let cut = piece.lastIndexOf(10); cut >= 0; cut = cut ? piece.lastIndexOf(10, cut - 1) : -1) {
      const line = Buffer.concat([piece.subarray(cut + 1, stop), ...later]);
      later = [];
      stop = cut;
      if (line.length) yield [place + cut + 1, line];
    }
    later.unshift(piece.subarray(0, stop));
  }
  const line = Buffer.concat(later);
  if (line.length) yield [0, line];
});

// Gives whole lines from a place on. If a line is still being written, we leave it for the next time.
export const linesForward = (file, start) => opened(file, function* read(handle) {
  let begun = [], lineStart = start;
  for (let place = start; ;) {
    const piece = pieceAt(handle, place, CHUNK);
    if (!piece.length) return;
    place += piece.length;
    let from = 0;
    for (let cut = piece.indexOf(10); cut >= 0; cut = piece.indexOf(10, from)) {
      const line = Buffer.concat([...begun, piece.subarray(from, cut)]);
      begun = [];
      yield [lineStart, line];
      lineStart += line.length + 1;
      from = cut + 1;
    }
    begun.push(piece.subarray(from));
  }
});

// Gives the place right after the last whole line.
export function wholeEnd(file) {
  const [end] = opened(file, function* read(handle) {
    for (let place = fs.fstatSync(handle).size; place > 0;) {
      const size = Math.min(CHUNK, place);
      place -= size;
      const found = pieceAt(handle, place, size).lastIndexOf(10);
      if (found >= 0) return yield place + found + 1;
    }
    yield 0;
  });
  return end;
}

// Gives the name of a model the way a person says it, without its provider, its maker, its date or the size of its memory.
export function modelName(id) {
  if (hideSecrets(id) !== id) return HIDDEN;
  const own = id.slice(id.lastIndexOf('/') + 1).replace(/^(?:[a-z]+\.)+(?=[a-z])/, '').replace(/-v\d+:\d+$/, '');
  const plain = own.replace(/^[a-z]+-(?=[a-z])/, '').replace(/-\d{6,8}(?!\d)|\[[^[\]]*\]$/g, '');
  return plain.replace(/-(\d{1,2})(?:-(\d{1,2}))?(?!\d)/, (_, whole, part) => ` ${whole}${part ? '.' + part : ''}`).replaceAll('-', ' ').replace(/^./, first => first.toUpperCase());
}

// The end of an agent's thread

// Holds the newest entries of one session file. We keep them up to date by reading only what was added.
export class Stream {
  constructor(file, find) {
    this.path = file;
    this.find = find;
    this.clear();
  }

  clear() {
    this.readTo = this.active = 0;
    this.model = this.title = this.agentName = this.task = '';
    this.kept = []; // the oldest first, each event with its entry if it has one to show
  }

  get name() { return hideSecrets(this.title || this.agentName || this.task); }

  get entries() { return this.kept.map(({entry}) => entry).filter(Boolean).slice(-CARD_ENTRIES); }

  // Reads what's new and says whether there was anything.
  refresh() {
    const {size} = fs.statSync(this.path);
    if (size === this.readTo) return false;
    if (size < this.readTo) this.clear();
    if (this.readTo) return this.follow();
    this.readHead();
    this.readBack();
    return true;
  }

  // The task we gave the agent and its first title are at the start of the file.
  readHead() {
    for (const [offset, line] of linesForward(this.path, 0)) {
      if (this.task || offset > HEAD_BYTES) return;
      if (line.includes('"type":"user"')) this.task = firstSentence(taskText(line));
      else this.addNames(readLine(line, offset));
    }
  }

  readBack() {
    const end = this.readTo = wholeEnd(this.path), found = [];
    let newestTitle = '', shown = 0;
    for (const [offset, line] of linesBack(this.path, end)) {
      const event = readLine(line, offset);
      if (event) {
        newestTitle ||= event.title;
        this.active ||= event.time;
        this.model ||= event.model;
        const kept = this.withEntry(event);
        found.push(...kept);
        shown += kept.filter(({entry}) => entry).length;
      }
      if (shown >= CARD_ENTRIES || end - offset > CARD_BYTES) break;
    }
    this.title = newestTitle || this.title;
    this.kept = found.reverse().slice(-EVENTS_KEPT);
  }

  follow() {
    const before = this.readTo;
    for (const [offset, line] of linesForward(this.path, this.readTo)) {
      this.readTo = offset + line.length + 1;
      const event = readLine(line, offset);
      if (!event) continue;
      this.addNames(event);
      this.active = Math.max(this.active, event.time);
      this.model = event.model || this.model;
      this.kept.push(...this.withEntry(event));
    }
    this.kept = this.kept.slice(-EVENTS_KEPT).map(one => this.lookedUpAgain(one));
    return this.readTo > before;
  }

  addNames(event) {
    this.title = event?.title || this.title;
    this.agentName = event?.agentName || this.agentName;
  }

  withEntry(event) { return event.text || event.refs.length ? [{event, entry: entryOf(event, this.find)}] : []; }

  // A command names a picture before the picture exists, so at every change we look again for the pictures of the last few minutes.
  lookedUpAgain({event, entry}) {
    if (!event.refs.length || this.active - event.time > MADE_WITHIN_SECONDS) return {event, entry};
    return {event, entry: entryOf(event, this.find)};
  }
}

// Gives the words and pictures of an event, or null when it has no words and none of its pictures exist.
function entryOf(event, find) {
  const found = new Map();
  for (const ref of event.refs) { // the last one named comes first
    const picture = find(ref);
    if (picture && !found.has(picture.path)) found.set(picture.path, picture);
    if (found.size === ENTRY_PICTURES) break;
  }
  if (!event.text && !found.size) return null;
  return {id: event.offset, time: event.time, label: event.label, text: event.text, pictures: [...found.values()].reverse()};
}

function taskText(line) {
  let raw;
  try {
    raw = parsed(line);
  } catch {
    return '';
  }
  const content = raw?.message?.content;
  if (raw?.isMeta || !content) return '';
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter(block => block?.type === 'text').map(block => block.text ?? '').join(' ');
}
