// Gives the link of a thread to Windows, and Windows gives it to the chat app. If the page did it, the browser would ask first.
// It also opens a file or an address in the browser on Windows, because a page can't open a file by itself.
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const CMD = '/mnt/c/Windows/System32/cmd.exe';
const SAFE_LINK = /^t3code:\/\/threads\/[\w.%-]+\/[\w.%-]+$/; // it lets no mark through that the Windows shell reads as its own
const BROWSER = '/mnt/c/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe';
const ADDRESS = /^https:\/\/[\w.\/~-]+$/;
const ANSWER_WITHIN_MS = 15000;

// Gives what Windows answered when it couldn't open the link, or nothing when it took it.
export async function handOver(link, program = CMD) {
  if (!SAFE_LINK.test(link)) throw new Error("This isn't the link of a thread.");
  return new Promise(resolve => {
    const said = [];
    const asked = spawn(program, ['/d', '/c', 'start', '', link], {cwd: '/mnt/c/Windows', stdio: ['ignore', 'pipe', 'pipe'], timeout: ANSWER_WITHIN_MS});
    asked.stdout.on('data', piece => said.push(piece));
    asked.stderr.on('data', piece => said.push(piece));
    asked.on('error', error => resolve(`Windows didn't answer: ${error.message}`));
    asked.on('close', (number, stopped) => {
      if (stopped) return resolve("Windows didn't answer in time.");
      if (number === 0) return resolve('');
      resolve(Buffer.concat(said).toString().trim() || `Windows answered with the number ${number}.`);
    });
  });
}

// Opens a file or an address in a new window of the browser. We start the browser without a shell, so a name is never read as a
// command. Gives why it didn't open, or nothing once the browser has started.
export async function openPage(page, program = BROWSER) {
  if (!ADDRESS.test(page) && !page.startsWith('/')) throw new Error("This isn't a page.");
  try {
    const shown = ADDRESS.test(page) ? page : await windowsName(page);
    await started(spawn(program, ['--new-window', shown], {cwd: '/mnt/c/Windows', stdio: 'ignore', detached: true}));
    return '';
  } catch (error) {
    return `The browser didn't open: ${error.message}`;
  }
}

const windowsName = async file => (await promisify(execFile)('wslpath', ['-w', file], {timeout: ANSWER_WITHIN_MS})).stdout.trimEnd();

const started = browser => new Promise((resolve, reject) => {
  browser.on('error', reject);
  browser.on('spawn', () => { browser.unref(); resolve(); }); // the browser stays open, so we don't wait for its end
});
