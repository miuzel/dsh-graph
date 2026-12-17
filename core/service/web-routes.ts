/** Standalone UI adapter. Authentication/Origin are enforced by server.ts before entry.
 * Never accept a workspace, actor, or graph root from the browser. All mutations use core ops.
 */
import * as ops from "../ops.ts";
import { decisionCenter } from "../decisions.ts";
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { listToolDescriptors } from "./mcp.ts";
import { join } from "node:path";

export const WEB_ACTOR = "human:web";
const actor = WEB_ACTOR;
export function webGraphRoute(root: string, method: string, url: URL, body: any = {}): unknown {
  const path = url.pathname.slice("/api/dsh-graph".length);
  const q = url.searchParams;
  const archived = q.get("includeArchived") === "1" || q.get("includeArchived") === "true";
  const goal = body.goal;
  if (method === "GET") {
    switch (path) {
      case "": return ops.boardPayload(root, { includeArchived: archived, lazy: q.get("lazy") === "1" || q.get("lazy") === "true" });
      case "/goal": return ops.goalDetail(root, q.get("id") ?? "");
      case "/version-detail": return { ok: true, ...ops.versionDetail(root, q.get("slug") ?? "") };
      case "/version-goals": return { ok: true, goals: ops.versionGoals(root, q.get("slug") ?? "", { includeArchived: archived }) };
      case "/backlog-goals": return { ok: true, goals: ops.backlogGoals(root, { includeArchived: archived }) };
      case "/attachments": { const attachments = ops.listAttachments(root); return { attachments, infos: attachments.map(n => ops.attachmentInfo(root, n)) }; }
      case "/shared-cards": return { cards: ops.sharedCards(root) };
      case "/decisions": return decisionCenter(root);
      case "/card": {
        const id = q.get("id");
        const detail = q.get("goal") ? ops.goalDetail(root, q.get("goal")!) : null;
        const cards = detail ? detail.cards as any[] : ops.sharedCards(root);
        const card = cards.find((c: any) => c.id === id);
        if (!card) throw new ops.GraphError("卡片不存在");
        return { ok: true, card };
      }
      case "/relations": return { ok: true, ...ops.goalRelationViews(root, q.get("goal") ?? "") };
      case "/settings": return { ...ops.readProjectConfig(root), configFile: join(root, "project.yaml"), trim_supported: false };
      case "/help/catalog": {
        const prompts = readdirSync(fileURLToPath(new URL("../../prompts/", import.meta.url)))
          .filter(name => /^[a-z0-9-]+\.(zh|en)\.md$/.test(name)).map(name => ({ name, base: name.replace(/\.(zh|en)\.md$/, ""),
            lang: name.endsWith(".en.md") ? "en" : "zh", title: name, category: "standalone" }));
        return { tools: listToolDescriptors({ writeMode: true }).map(t => ({ ...t, short: t.name, category: "standalone" })),
          categories: [{ key: "standalone", label: "MCP" }], prompts, prompt_categories: [{ key: "standalone", label: "Templates" }], prompt_language: "zh", taxonomy_problems: [] };
      }
      case "/spawn-options": return { providers: [], models: [], standalone: true };
      case "/worktrees": return { worktrees: ops.listWorktrees(root, q.get("goal") || undefined) };
      case "/order": {
        try { return JSON.parse(readFileSync(join(root, "order.json"), "utf8")); } catch { return {}; }
      }
      case "/memory/list": {
        const query = (q.get("query") ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean);
        const scope = q.get("scope");
        const entries = ops.readMemory(root).filter(e => (!scope || (e.scope ?? "on_demand") === scope)
          && query.every(t => `${e.text} ${e.id} ${e.source_goal ?? ""}`.toLowerCase().includes(t)))
          .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
        const page = Math.max(1, Number(q.get("page")) || 1);
        const size = Math.min(100, Math.max(1, Number(q.get("page_size")) || 20));
        return { ok: true, memory: entries.slice((page - 1) * size, page * size), total: entries.length,
          page, page_size: size, total_pages: Math.ceil(entries.length / size) || 1, tools_enabled: ops.isMemoryToolsEnabled(root) };
      }
    }
  }
  if (method !== "POST") throw new ops.GraphError("不支持的 Web 路由或方法");
  // Explicit allowlist: DSH spawn/control APIs never enter this dispatcher.
  switch (path) {
    case "/create-goal": return { ok: true, goal: ops.createGoal(root, { title: body.title, version: body.version, description: body.description, type: body.type, actor }) };
    case "/create-version": return { ok: true, ...ops.createVersion(root, { slug: body.slug, name: body.name, actor }) };
    case "/rename-version": return { ok: true, ...ops.renameVersion(root, { slug: body.slug, newSlug: body.newSlug, newName: body.newName, actor }) };
    case "/delete-version": return { ok: true, ...ops.deleteVersion(root, { slug: body.slug, actor }) };
    case "/release-version": return ops.releaseVersion(root, { slug: body.slug, actor });
    case "/set-version-status": ops.setVersionStatus(root, { slug: body.slug, status: body.status, confirmed: body.confirmed === true, actor }); break;
    case "/set-description": ops.setGoalDescription(root, goal, body.description, actor); break;
    case "/set-directive": ops.setGoalDirective(root, goal, body.directive, actor); break;
    case "/add-comment": ops.appendGoalComment(root, goal, body.text, actor); break;
    case "/rename-goal": return { ok: true, ...ops.renameGoal(root, goal, { title: body.title, actor }) };
    case "/set-goal-type": return { ok: true, ...ops.setGoalType(root, goal, { type: body.type, actor }) };
    case "/set-goal-tags": return { ok: true, ...ops.setGoalTags(root, goal, { tags: body.tags, base_tags: body.base_tags, force: body.force === true, actor }) };
    case "/set-goal-budget": return { ok: true, ...ops.setGoalBudget(root, goal, { budget_seconds: body.budget_seconds, actor }) };
    case "/set-criteria": return { ok: true, ...ops.updateCriteria(root, goal, { items: body.items, base_items: body.base_items, force: body.force === true, actor }) };
    case "/transition": ops.transition(root, goal, body.to, { reason: body.reason, force: body.force === true, actor }); break;
    case "/move-goal": ops.moveGoal(root, goal, { to: body.to, version: body.version, actor }); break;
    case "/archive": ops.archiveGoal(root, goal, { actor }); break;
    case "/unarchive": ops.unarchiveGoal(root, goal, { actor }); break;
    case "/postpone": ops.postponeGoal(root, goal, { reason: body.reason, actor }); break;
    case "/delete": ops.deleteGoal(root, goal, { actor }); break;
    // The user clicked Accept in the authenticated browser; no MCP credential can reach this branch.
    case "/accept": return ops.resolveAccept(root, goal, { actor, verdict: "accept", force: body.force === true, reason: body.reason });
    case "/resolve-accept": return ops.resolveAccept(root, goal, { actor, verdict: body.verdict, objection: body.objection, force: body.force === true, reason: body.reason });
    case "/store-attachment": { const name = ops.storeAttachment(root, { name: body.name, content: body.content, base64: body.base64, actor }); return { ok: true, name, ref: ops.formatAttachmentRef(name), digest: ops.attachmentInfo(root, name).digest }; }
    case "/delete-attachment": ops.deleteAttachment(root, body.name, { actor }); break;
    case "/record-handoff": return { ok: true, handoff: ops.recordAttemptHandoff(root, goal, { source_attempts: body.source_attempts, failures: body.failures, constraints: body.constraints, baseline: body.baseline, verification: body.verification, confirmed_by: actor, actor }) };
    case "/worktrees/clean": return ops.cleanWorktree(root, body.id, actor, body.confirm === true);
    case "/add-card": return { ok: true, card: ops.addCard(root, goal, { title: body.title, kind: body.kind, scope: body.scope, actor }) };
    case "/create-shared-card": return { ok: true, card: ops.createSharedCard(root, { title: body.title, kind: body.kind, actor }) };
    case "/attach-shared-card": ops.addSharedCardRef(root, goal, body.card, actor); break;
    case "/unreference-shared-card": ops.removeSharedCardRef(root, goal, body.card, actor); break;
    case "/delete-shared-card": ops.deleteSharedCard(root, body.card, { actor }); break;
    case "/convert-card-to-shared": ops.convertOwnedToShared(root, goal, body.card, { actor }); break;
    case "/convert-card-to-owned": ops.convertSharedToOwned(root, goal, body.card, { actor }); break;
    case "/delete-card": ops.deleteCard(root, goal, body.card, { actor }); break;
    case "/relations": return { ok: true, ...(body.action === "remove" ? ops.removeRelation : ops.addRelation)(root, { from: goal, goal: body.target, type: body.type, base_relations: body.base_relations, force: body.force === true, actor }) };
    case "/settings": {
      const { workspace: _ws, root: _root, actor: _actor, ...patch } = body;
      ops.writeProjectConfig(root, patch, actor); return { ok: true, config: ops.readProjectConfig(root), trim_supported: false };
    }
    case "/memory/add": return { ok: true, ...ops.addMemory(root, { kind: body.kind ?? "project", scope: body.scope ?? "on_demand", text: body.text, importance: body.importance, actor }) };
    case "/memory/delete": return { ok: true, ...ops.removeMemory(root, { old: body.id || body.old, reason: body.reason ?? "用户在 Web 管理界面删除", actor }) };
    case "/memory/toggle-tools": ops.setMemoryToolsEnabled(root, body.enabled === true, actor); return { ok: true, tools_enabled: body.enabled === true };
    case "/refresh-results": return { ok: true, pending: false, ...ops.refreshGoalResults(root, goal, { actor, content: body.content, source: body.source }) };
    case "/order": {
      const { workspace: _ws, root: _root, ...order } = body;
      writeFileSync(join(root, "order.json"), JSON.stringify(order, null, 2), "utf8"); break;
    }
    default: throw new ops.GraphError("此功能需要 DSH 宿主，或 Web 路由不存在");
  }
  return { ok: true };
}
