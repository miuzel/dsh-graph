// Bundle local React/ReactDOM and the thin host shim; never fetch browser dependencies at runtime.
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { runInNewContext } from 'node:vm';
const repo = resolve(import.meta.dirname, '..');
const require = createRequire(join(process.env.DSH_GRAPH_BUILD_DEPS || repo, 'package.json'));
const { build } = require('esbuild');
const dist = resolve(repo, process.env.DIST_DIR || 'dist');
mkdirSync(join(dist, 'lib'), { recursive: true });
await build({ entryPoints: [join(repo, 'core/service/standalone-runtime.mjs')], bundle: true,
  outfile: join(dist, 'lib/standalone.js'), platform: 'browser', format: 'iife', minify: true,
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [{ name: 'local-react', setup(b) {
    b.onResolve({ filter: /^(react|react-dom)(\/.*)?$/ }, args => ({ path: require.resolve(args.path) }));
  } }],
});
const constants = readFileSync(join(repo, 'dsh-graph-host/lib/client/constants.js'), 'utf8');
const match = constants.match(/const HOVER_CSS = (`[\s\S]*?`);/);
if (!match || match[1].includes('${')) throw new Error('Expected static plugin HOVER_CSS');
// Reuse the exact plugin CSS as a same-origin stylesheet (CSP forbids inline style elements).
writeFileSync(join(dist, 'lib/client.css'), runInNewContext(match[1]));
