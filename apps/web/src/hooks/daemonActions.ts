import { SilanApiError, type SilanDaemonClient } from "@/api/silanClient";
import type {
  MemoryScope,
  RuntimeModelSettings,
  UpdateMemoryPayload,
} from "@/api/silanTypes";
import {
  buildDaemonNoteEditOps,
  mapDaemonBot,
  mapDaemonNote,
  mapDaemonSpace,
} from "@/hooks/daemonMappers";
import { interpretShredOutcome, slugifyIdentifier } from "@/hooks/storeDefaults";
import { redactAllSecrets } from "@/lib/promptHelpers";
import type {
  ActionOutcome,
  BotRecord,
  MemoryConflict,
  NoteBlock,
  SessionThreadSummary,
  SpaceCommitment,
  SpaceItem,
  SpaceNote,
} from "@/types/domain";

/**
 * Stateless daemon write actions extracted from `useSilanStore` so every hook file stays <= 600 LOC.
 */

export async function runLoginSession(
  client: SilanDaemonClient,
  token: string,
  refresh: () => Promise<boolean>,
): Promise<ActionOutcome> {
  const clean = token.trim();
  if (!clean) return { ok: false, message: "请输入宿主访问令牌" };
  try {
    const res = await client.loginSession(clean);
    if (!res.authenticated) return { ok: false, message: "令牌校验未通过" };
    const ok = await refresh();
    return ok
      ? { ok: true, message: "已建立安全会话" }
      : { ok: false, message: "会话已建立，但初始化同步失败，请重试" };
  } catch (err) {
    if (err instanceof SilanApiError) {
      if (err.status === 401) return { ok: false, message: "令牌无效，请核对本机 daemon.token" };
      if (err.status === 429) return { ok: false, message: "登录尝试过于频繁，请稍后再试" };
      if (err.status === 403) return { ok: false, message: "来源域名未被宿主允许（Origin 校验失败）" };
      return { ok: false, message: `登录失败（${err.status} ${err.code}）` };
    }
    return { ok: false, message: err instanceof Error ? err.message : "连接宿主失败" };
  }
}

export async function runUpdateNoteBlocks(
  client: SilanDaemonClient,
  spaceId: string,
  noteId: string,
  existing: SpaceNote | undefined,
  blocks: NoteBlock[],
  expectedBaseRevision: number | undefined,
  refresh: () => Promise<boolean>,
): Promise<ActionOutcome<{ revision: number }>> {
  const sample = blocks.map((b) => `${b.heading ?? ""}\n${b.body}`).join("\n");
  if (redactAllSecrets(sample).redactedCount > 0) {
    return { ok: false, message: "检测到疑似明文凭据，已阻止写入动态笔记" };
  }
  if (!existing) return { ok: false, message: "目标动态笔记不存在" };
  const ops = buildDaemonNoteEditOps(existing.blocks, blocks);
  if (ops.length === 0) {
    return { ok: true, message: "无内容变更", data: { revision: existing.revision } };
  }
  try {
    const res = await client.editNote(spaceId, noteId, {
      baseRevision: expectedBaseRevision ?? existing.revision,
      operations: ops,
    });
    await refresh();
    return { ok: true, message: "动态笔记修订已保存", data: { revision: res.note.revision } };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "动态笔记保存失败" };
  }
}

export async function runCreateSpaceNote(
  client: SilanDaemonClient,
  spaceId: string,
  title: string,
  initialBody: string,
  onOptimisticNote: (note: SpaceNote) => void,
  refresh: () => Promise<boolean>,
): Promise<ActionOutcome<SpaceNote>> {
  if (redactAllSecrets(`${title}\n${initialBody}`).redactedCount > 0) {
    return { ok: false, message: "检测到疑似明文凭据，已阻止创建动态笔记" };
  }
  try {
    const res = await client.createNote(spaceId, {
      title,
      blocks: [{ kind: "paragraph", content: initialBody }],
    });
    const mapped = mapDaemonNote(res.note);
    onOptimisticNote(mapped);
    await refresh();
    return { ok: true, message: "已新建动态笔记", data: mapped };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "新建动态笔记失败" };
  }
}

export async function runDeleteSpaceNote(
  client: SilanDaemonClient,
  spaceId: string,
  noteId: string,
  refresh: () => Promise<boolean>,
): Promise<ActionOutcome> {
  try {
    const res = await client.deleteNote(spaceId, noteId);
    await refresh();
    return { ok: true, message: `已删除动态笔记（清理 ${res.deletedBlocks} 个区块）` };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "删除动态笔记失败" };
  }
}

export async function runAddDeliberation(
  client: SilanDaemonClient,
  spaceId: string,
  input: { chosen: string; rejected?: string; flipCondition: string },
  refresh: () => Promise<boolean>,
): Promise<ActionOutcome> {
  const combined = `${input.chosen}\n${input.rejected ?? ""}\n${input.flipCondition}`;
  if (redactAllSecrets(combined).redactedCount > 0) {
    return { ok: false, message: "检测到疑似明文凭据，已拦截裁决落盘" };
  }
  try {
    await client.submitDeliberation({
      spaceId,
      question: input.chosen.slice(0, 120),
      chosenOption: input.chosen,
      rationale: input.rejected || "由工作区显式落盘裁决",
      flipConditions: [{ id: `fc-${Date.now()}`, condition: input.flipCondition }],
    });
    await refresh();
    return { ok: true, message: "已落盘空间裁决" };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "裁决落盘失败" };
  }
}

export async function runCreateSpace(
  client: SilanDaemonClient,
  input: { name: string; description?: string; mountedFolder?: string },
  refresh: () => Promise<boolean>,
): Promise<ActionOutcome<SpaceItem>> {
  const name = input.name.trim();
  if (!name) return { ok: false, message: "空间名称不能为空" };
  if (redactAllSecrets(`${name}\n${input.description ?? ""}\n${input.mountedFolder ?? ""}`).redactedCount > 0) {
    return { ok: false, message: "检测到疑似明文凭据，已阻止创建空间" };
  }
  const slug = slugifyIdentifier(name, "space");
  try {
    const res = await client.createSpace({
      id: `${slug}-${Date.now().toString(36).slice(-4)}`,
      name,
      description: input.description?.trim() || undefined,
      mountedFolders: input.mountedFolder?.trim() ? [input.mountedFolder.trim()] : undefined,
    });
    await refresh();
    return { ok: true, message: `已创建空间「${res.space.name}」`, data: mapDaemonSpace(res.space) };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "创建空间失败" };
  }
}

export async function runCreateBot(
  client: SilanDaemonClient,
  input: { name: string; specialty: string; personaPrompt?: string },
  refresh: () => Promise<boolean>,
): Promise<ActionOutcome<BotRecord>> {
  const name = input.name.trim();
  const specialty = input.specialty.trim();
  const prompt = input.personaPrompt?.trim() || specialty || `你是专职伙伴「${name}」。`;
  if (!name) return { ok: false, message: "Bot 名称不能为空" };
  if (redactAllSecrets(`${name}\n${specialty}\n${prompt}`).redactedCount > 0) {
    return { ok: false, message: "检测到疑似明文凭据，已阻止创建 Bot" };
  }
  const handle = slugifyIdentifier(name, "helper").replace(/-/g, "");
  try {
    const res = await client.createBot({
      id: `bot-${Date.now().toString(36)}`,
      name,
      handle,
      description: specialty || undefined,
      personaPrompt: prompt,
    });
    await refresh();
    return {
      ok: true,
      message: `已创建「${res.bot.name}」，可直接 1v1 对话或用 @${res.bot.handle} 召唤`,
      data: mapDaemonBot(res.bot, {}),
    };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "创建 Bot 失败" };
  }
}

export async function runToggleBotSpaceMount(
  client: SilanDaemonClient,
  botId: string,
  spaceId: string,
  currentlyMounted: boolean,
  refresh: () => Promise<boolean>,
): Promise<ActionOutcome> {
  if (botId === "bot-silan") return { ok: false, message: "主脑默认覆盖全部活跃空间" };
  try {
    if (currentlyMounted) await client.detachSpaceBot(spaceId, botId);
    else await client.attachSpaceBot(spaceId, { botId });
    await refresh();
    return { ok: true, message: currentlyMounted ? "已从空间卸载 Bot" : "已挂载 Bot 至空间" };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "空间挂载变更失败" };
  }
}

export async function runSetMemoryStatus(
  client: SilanDaemonClient,
  id: string,
  next: "active" | "archived",
  refresh: () => Promise<boolean>,
): Promise<ActionOutcome> {
  try {
    if (next === "archived") await client.archiveMemory(id, "用户归档降权");
    else await client.wakeMemory(id, "用户按需唤醒");
    await refresh();
    return {
      ok: true,
      message: next === "archived" ? "已归档降权记忆（随时可唤醒）" : "已唤醒记忆并恢复召回权重",
    };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "记忆状态更新失败" };
  }
}

export async function runUpdateMemoryEntry(
  client: SilanDaemonClient,
  memoryId: string,
  patch: UpdateMemoryPayload,
  refresh: () => Promise<boolean>,
): Promise<ActionOutcome> {
  const sample = [patch.title ?? "", patch.content ?? "", patch.evidenceQuote ?? ""].join("\n");
  if (redactAllSecrets(sample).redactedCount > 0) {
    return { ok: false, message: "检测到疑似明文凭据，已阻止修改白盒记忆" };
  }
  try {
    const res = await client.updateMemory(memoryId, patch);
    await refresh();
    return {
      ok: true,
      message: `记忆已更新至新版本${res.entry.revision ? ` v${res.entry.revision}` : ""}`,
    };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "更新记忆失败" };
  }
}

export async function runDeleteMemoryEntry(
  client: SilanDaemonClient,
  memoryId: string,
  refresh: () => Promise<boolean>,
): Promise<ActionOutcome> {
  try {
    const res = await client.deleteMemory(memoryId);
    await refresh();
    return { ok: true, message: `已删除该记忆谱系（共 ${res.deletedRevisions} 个修订版本）` };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "删除记忆失败" };
  }
}

export async function runRecordMemory(
  client: SilanDaemonClient,
  params: { scope: MemoryScope; scopeLabel: string; quote: string; spaceId?: string | null; botId?: string | null },
  refresh: () => Promise<boolean>,
): Promise<ActionOutcome> {
  const clean = params.quote.trim();
  if (!clean) return { ok: false, message: "记忆内容为空" };
  if (redactAllSecrets(clean).redactedCount > 0) {
    return { ok: false, message: "检测到疑似明文凭据，已阻止写入白盒记忆" };
  }
  if ((params.scope === "bot" || params.scope === "botInSpace") && !params.botId) {
    return { ok: false, message: "缺少已注册 Bot 标识，已阻止跨舱写入" };
  }
  try {
    await client.upsertMemory({
      scope: params.scope,
      spaceId: params.scope === "global" || params.scope === "bot" ? null : (params.spaceId ?? null),
      botId: params.scope === "bot" || params.scope === "botInSpace" ? (params.botId ?? null) : null,
      layer: "L0",
      title: clean.slice(0, 28),
      content: clean,
      evidenceQuote: `对话流手动记入 · ${params.scopeLabel}`,
    });
    await refresh();
    return { ok: true, message: "已记入白盒记忆并保留原句出处（可随时归档）" };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "写入白盒记忆失败" };
  }
}

export async function runToggleCommitment(
  client: SilanDaemonClient,
  cur: SpaceCommitment | undefined,
  refresh: () => Promise<boolean>,
): Promise<ActionOutcome> {
  if (!cur) return { ok: false, message: "未找到该承诺条目" };
  try {
    await client.updateCommitment(cur.id, { status: cur.done ? "accepted" : "fulfilled" });
    await refresh();
    return { ok: true, message: cur.done ? "已恢复为进行中" : "已标记完成" };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "承诺状态更新失败" };
  }
}

export async function runResolveConflict(
  client: SilanDaemonClient,
  conflict: MemoryConflict,
  action: "adopt" | "ignore",
  refresh: () => Promise<boolean>,
): Promise<ActionOutcome> {
  try {
    await client.resolveMemoryConflict(conflict.id, action === "ignore" ? "dismissed" : "resolved");
    await refresh();
    return { ok: true, message: action === "ignore" ? "已忽略该冲突" : "已裁决该记忆冲突" };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "冲突处理失败" };
  }
}

export async function runShredCompartment(
  client: SilanDaemonClient,
  compartmentId: string,
  refresh: () => Promise<boolean>,
): Promise<ActionOutcome> {
  try {
    const res = await client.shredCompartment(compartmentId);
    await refresh();
    return interpretShredOutcome(res);
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "物理碎钥执行失败" };
  }
}

export async function runEffectDecision(
  client: SilanDaemonClient,
  effectId: string,
  action: "authorize" | "cancel",
  refresh: () => Promise<boolean>,
): Promise<ActionOutcome> {
  try {
    if (action === "authorize") {
      const res = await client.authorizeEffect(effectId);
      await refresh();
      return {
        ok: true,
        message: `效果 ${effectId} 已授权（当前状态：${String(res.effect?.state ?? "Authorized")}）`,
      };
    }
    const res = await client.cancelEffect(effectId);
    await refresh();
    return { ok: true, message: `效果 ${effectId} 已撤销（终态：${res.state}）` };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "效果处理失败" };
  }
}

export async function runSaveModelSettings(
  client: SilanDaemonClient,
  settings: RuntimeModelSettings,
  refresh: () => Promise<boolean>,
): Promise<ActionOutcome> {
  try {
    await client.updateModelSettings(settings);
    await refresh();
    return { ok: true, message: "运行时模型配置已热更新，无需重启宿主" };
  } catch (err) {
    if (err instanceof SilanApiError) return { ok: false, message: `${err.code}：${err.message}` };
    return { ok: false, message: err instanceof Error ? err.message : "保存模型配置失败" };
  }
}

export async function runDeleteConversation(
  client: SilanDaemonClient,
  thread: SessionThreadSummary,
  refresh: () => Promise<boolean>,
): Promise<ActionOutcome> {
  if (!thread.conversationId) return { ok: true, message: "已移除本地会话" };
  try {
    if (thread.scopeKind === "space" && thread.spaceId) {
      const res = await client.deleteSpaceConversation(thread.spaceId, thread.conversationId);
      await refresh();
      return { ok: true, message: `已删除空间对话（清理 ${res.deletedTurns} 轮记录）` };
    }
    if (thread.scopeKind === "bot" && thread.botId) {
      const res = await client.deleteBotConversation(thread.botId, thread.conversationId);
      await refresh();
      return { ok: true, message: `已删除 Bot 1v1 对话（清理 ${res.deletedTurns} 轮记录）` };
    }
    return { ok: true, message: "已移除会话" };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "删除对话历史失败" };
  }
}
