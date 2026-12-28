// Hands a thread's link to Windows, which gives it to the chat app. A page that did it would make its browser ask first.
import { spawn } from 'node:child_process';

const CMD = '/mnt/c/Windows/System32/cmd.exe';
const SAFE_LINK = /^t3code:\/\/threads\/[\w.%-]+\/[\w.%-]+$/; // no mark that the shell of Windows reads as its own
const ANSWER_WITHIN_MS = 15000;

// What Windows answered when it could not open the link, or nothing when it took it.
export async function handOver(link, program = CMD) {
  if (!SAFE_LINK.test(link)) throw new Error('The link is not one of a thread.');
  return new Promise(resolve => {
    const said = [];
    const asked = spawn(program, ['/d', '/c', 'start', '', link], {cwd: '/mnt/c/Windows', stdio: ['ignore', 'pipe', 'pipe'], timeout: ANSWER_WITHIN_MS});
    asked.stdout.on('data', piece => said.push(piece));
    asked.stderr.on('data', piece => said.push(piece));
    asked.on('error', error => resolve(`Windows did not answer: ${error.message}`));
    asked.on('close', (number, stopped) => {
      if (stopped) return resolve('Windows did not answer in time.');
      if (number === 0) return resolve('');
      resolve(Buffer.concat(said).toString().trim() || `Windows answered with the number ${number}.`);
    });
  });
}
