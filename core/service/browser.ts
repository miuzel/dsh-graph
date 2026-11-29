import { spawn } from 'node:child_process';
import { release } from 'node:os';
import { issueBrowserLink, readBrowserEndpoint, browserWorkspaceId, BrowserServiceUnavailableError } from './bootstrap.ts';

export function browserCommand(url: string, platform = process.platform, wsl = /microsoft/i.test(release())): [string, string[]] {
  // URL is generated locally, never interpolated into a shell script.
  if (platform === 'win32' || (platform === 'linux' && wsl)) return ['cmd.exe', ['/d', '/c', 'start', '', url]];
  if (platform === 'darwin') return ['open', [url]];
  return ['xdg-open', [url]];
}

export async function openBoard(stateDir: string, graphRoot?: string): Promise<void> {
  const endpoint = readBrowserEndpoint(stateDir);
  const { probeWorkspaceWebService, canonicalizeForStateHash } = await import('./stdio-mcp.ts');
  if ((graphRoot && endpoint.workspace !== browserWorkspaceId(canonicalizeForStateHash(graphRoot))) ||
      !(await probeWorkspaceWebService(Number(new URL(endpoint.origin).port), 1500, endpoint))) {
    throw new BrowserServiceUnavailableError();
  }
  const url = issueBrowserLink(stateDir, Date.now(), endpoint);
  const [command, args] = browserCommand(url);
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'ignore', windowsHide: true });
    child.once('error', () => reject(new Error('无法打开系统浏览器；请检查本机浏览器启动程序')));
    child.once('exit', (code) => code === 0 ? resolve() : reject(new Error('系统浏览器启动失败')));
  });
}
