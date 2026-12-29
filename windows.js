// Gives the link of a thread to Windows, and Windows gives it to the chat app. If the page did it, the browser would ask first.
import { spawn } from 'node:child_process';

const CMD = '/mnt/c/Windows/System32/cmd.exe';
const SAFE_LINK = /^t3code:\/\/threads\/[\w.%-]+\/[\w.%-]+$/; // it lets no mark through that the Windows shell reads as its own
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
