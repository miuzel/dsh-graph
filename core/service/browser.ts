import { spawn } from 'node:child_process';
import { release } from 'node:os';
import { issueBrowserLink } from './bootstrap.ts';

export function browserCommand(url: string, platform = process.platform, wsl = /microsoft/i.test(release())): [string, string[]] {
  // URL is generated locally, never interpolated into a shell script.
  if (platform === 'win32' || (platform === 'linux' && wsl)) return ['cmd.exe', ['/d', '/c', 'start', '', url]];
  if (platform === 'darwin') return ['open', [url]];
  return ['xdg-open', [url]];
}

export async function openBoard(stateDir: string): Promise<void> {
  const url = issueBrowserLink(stateDir);
  const [command, args] = browserCommand(url);
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'ignore', windowsHide: true });
    child.once('error', () => reject(new Error('无法打开系统浏览器；请检查本机浏览器启动程序')));
    child.once('exit', (code) => code === 0 ? resolve() : reject(new Error('系统浏览器启动失败')));
  });
}
