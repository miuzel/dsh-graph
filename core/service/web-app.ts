/** Thin standalone shell. All board UI/style is the built plugin, served locally. */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
const INDEX_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer"><title>goal-graph 本地看板</title>
<link rel="stylesheet" href="/app.css"><link rel="stylesheet" href="/lib/client.css"></head>
<body><header><strong>goal-graph</strong> <span>本地人工看板 · DSH 对话与子代理派发不可用</span> <button id="lock" type="button">锁定</button></header>
<section id="login"><h2>本地人工登录</h2><p>使用服务状态目录 web-login/token 中的独立 Web 凭据。MCP token 仅能换取只读会话，不能写入或审批。</p>
<form id="login-form" autocomplete="off"><input id="token" type="password" autocomplete="off" aria-label="本地 Web 凭据" required><button type="submit">登录</button></form><p id="login-error" role="alert"></p></section>
<main id="app" hidden></main><script src="/lib/standalone.js" defer></script><script src="/lib/client.js" defer></script></body></html>`;
const APP_CSS = `:root{color-scheme:dark;--dsw-alias-bg-base:#17181c;--dsw-alias-bg-layer-1:#22242b;--dsw-alias-bg-layer-2:#2b2e36;--dsw-alias-label-primary:#e7e8ee;--dsw-alias-border-l2:#4c505d}*{box-sizing:border-box}body{margin:0;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:14px/1.5 system-ui,sans-serif}header{padding:10px 14px;border-bottom:1px solid #4c505d;display:flex;align-items:center;gap:18px}header span{opacity:.7;font-size:12px}button,input{font:inherit}button{cursor:pointer}#login{max-width:540px;margin:40px auto;padding:20px}#login input{padding:8px;width:70%}#login-error{color:#ff9292}#app{min-height:calc(100vh - 44px)}[hidden]{display:none!important}@media(prefers-color-scheme:light){:root{color-scheme:light;--dsw-alias-bg-base:#fafafa;--dsw-alias-bg-layer-1:#fff;--dsw-alias-bg-layer-2:#f1f2f5;--dsw-alias-bg-layer-3:#e9ebf0;--dsw-alias-label-primary:#24262d;--dsw-alias-border-l2:#c4c8d0}}`;
export const STATIC_ROUTES: Readonly<Record<string, { contentType: string; body: string }>> = Object.freeze({
  "/": { contentType: "text/html; charset=utf-8", body: INDEX_HTML },
  "/app.css": { contentType: "text/css; charset=utf-8", body: APP_CSS },
  "/favicon.ico": { contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path fill="#4c8dff" d="M1 1h4v14H1zm5 0h4v10H6zm5 0h4v6h-4z"/></svg>' },
});
export function standaloneCsp(body: string | Buffer, diagram = false, nonce = ""): string {
  const hashes = (tag: string) => diagram ? [...String(body).matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "gi"))]
    .map(m => `'sha256-${createHash("sha256").update(m[1]).digest("base64")}'`).join(" ") : "";
  const attrs = diagram ? [...String(body).matchAll(/\bstyle\s*=\s*(["'])(.*?)\1/gi)].map(m => {
    const value = m[2].replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    return `'sha256-${createHash("sha256").update(value).digest("base64")}'`;
  }) : [];
  const attrPolicy = diagram ? `style-src-attr 'unsafe-hashes' ${[...new Set(attrs)].join(" ")};` : "";
  return `default-src 'self'; img-src 'self' data:; font-src 'self' data:; style-src 'self' ${hashes("style")} ${nonce ? `'nonce-${nonce}'` : ""}; ${attrPolicy} script-src 'self' ${hashes("script")}; connect-src 'self'; form-action 'none'; frame-ancestors ${diagram ? "'self'" : "'none'"}; base-uri 'none'`;
}
/** Exact assets or a contained diagrams/prompts path; never expose credentials or project files. */
export function standaloneAsset(path: string): { contentType: string; body: Buffer; nonce?: string } | null {
  let rel: string;
  if (path === "/app.js") rel = "lib/standalone.js";
  else if (["/lib/client.js", "/lib/client.css", "/lib/standalone.js"].includes(path)) rel = path.slice(1);
  else if (path.startsWith("/api/dsh-graph/diagram/")) rel = "diagrams/" + path.slice("/api/dsh-graph/diagram/".length);
  else if (path.startsWith("/diagrams/")) rel = path.slice(1);
  else if (path.startsWith("/api/dsh-graph/help/asset/")) rel = "prompts/" + path.slice("/api/dsh-graph/help/asset/".length);
  else return null;
  if (!/^[a-zA-Z0-9_./-]+$/.test(rel) || rel.split("/").some(p => p === "." || p === ".." || !p)) return null;
  const base = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  const root = existsSync(join(base, "lib/client.js")) ? base : join(base, "dist");
  const file = join(root, rel);
  if (!existsSync(file)) return null;
  if (!realpathSync(file).startsWith(realpathSync(root) + sep)) return null;
  const ext = rel.split(".").pop();
  const types: Record<string, string> = { js: "text/javascript", css: "text/css", html: "text/html", md: "text/plain", json: "application/json", png: "image/png" };
  if (!ext || !types[ext]) return null;
  let body = readFileSync(file);
  let nonce: string | undefined;
  if (rel.startsWith("diagrams/") && ext === "html") {
    // The packaged viewer creates a data-dependent stylesheet at runtime. Give only those
    // style elements a fresh response nonce; scripts still require exact content hashes.
    nonce = randomBytes(18).toString("base64");
    const shim = `<script>(()=>{const create=document.createElement.bind(document);document.createElement=(name,...args)=>{const element=create(name,...args);if(String(name).toLowerCase()==='style')element.nonce='${nonce}';return element;};})();</script>`;
    body = Buffer.from(body.toString("utf8").replace(/<head>/i, "<head>" + shim));
  }
  return { contentType: types[ext] + (ext === "png" ? "" : "; charset=utf-8"), body, nonce };
}
