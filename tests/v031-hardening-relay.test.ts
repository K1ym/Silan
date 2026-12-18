import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
} from "@earendil-works/pi-ai";
import { runCli } from "../apps/cli/src/index.ts";
import { createDaemon } from "../apps/daemon/src/index.ts";
import type { DaemonAuthContext, DaemonAuthRequest } from "../apps/daemon/src/types.ts";
import {
  buildSituationFrame,
  CognitiveRuntime,
  CommitmentStore,
  DeliberationSearchStore,
  evaluateFlipConditionMatch,
  executeGlobalSearch,
  matchesFlipCondition,
} from "../packages/cognition/src/index.ts";
import type { Deliberation, Mandate } from "../packages/contracts/src/index.ts";
import {
  CompartmentShreddedError,
  MemoryProjectionStore,
} from "../packages/memory/src/index.ts";
import { NoteStore } from "../packages/notes/src/index.ts";

const T0 = 1_765_000_000_000;

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function dataDirContainsBytes(dir: string, needle: string): string[] {
  const target = Buffer.from(needle, "utf8");
  const hits: string[] = [];
  const walk = (cur: string) => {
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        const buf = fs.readFileSync(full);
        if (buf.indexOf(target) !== -1) hits.push(path.relative(dir, full));
      }
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return hits;
}

async function apiJson(
  baseUrl: string,
  token: string | null,
  method: string,
  pathname: string,
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, json: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

test("V031-1: Chinese/mixed FTS5 trigram migration, 30-query frozen Recall@10 >= 80%, and 0-byte trigram shred", () => {
  const dir = makeTempDir("silan-v031-trigram-");
  try {
    // 1. Auto-migration from legacy unicode61 DB with zero data loss across Memory, Notes, Deliberations, Commitments
    const legacyDbPath = path.join(dir, "legacy.sqlite");
    const rawDb = new DatabaseSync(legacyDbPath);
    rawDb.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA secure_delete = ON;
      CREATE TABLE memory_entries (
        id TEXT PRIMARY KEY, lineage_id TEXT NOT NULL, revision INTEGER NOT NULL, is_head INTEGER NOT NULL DEFAULT 1,
        compartment_id TEXT NOT NULL, scope TEXT NOT NULL, space_id TEXT, conversation_id TEXT, bot_id TEXT,
        layer TEXT NOT NULL, title TEXT NOT NULL, content TEXT NOT NULL, valid_from INTEGER NOT NULL,
        valid_until INTEGER, expires_at INTEGER, recorded_at INTEGER NOT NULL, superseded_at INTEGER,
        provenance TEXT NOT NULL, world_scope TEXT NOT NULL, evidence_quote TEXT NOT NULL, source_ref TEXT,
        confidence REAL NOT NULL, pinned INTEGER NOT NULL DEFAULT 0, decay_score REAL NOT NULL DEFAULT 1,
        tags_json TEXT NOT NULL DEFAULT '[]', truth_record_id TEXT
      );
      CREATE VIRTUAL TABLE memory_fts USING fts5(
        entry_id UNINDEXED, compartment_id UNINDEXED, title, content, tags, evidence_quote, tokenize = 'unicode61'
      );
      CREATE TABLE notes (
        id TEXT PRIMARY KEY, space_id TEXT NOT NULL, compartment_id TEXT NOT NULL, title TEXT NOT NULL,
        revision INTEGER NOT NULL, tags_json TEXT NOT NULL DEFAULT '[]', created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL
      );
      CREATE TABLE note_sections (
        id TEXT NOT NULL, note_id TEXT NOT NULL, space_id TEXT NOT NULL, compartment_id TEXT NOT NULL,
        heading_block_id TEXT, title TEXT NOT NULL, level INTEGER NOT NULL, position INTEGER NOT NULL,
        summary TEXT NOT NULL DEFAULT '', block_count INTEGER NOT NULL DEFAULT 0, estimated_tokens INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (note_id, id)
      );
      CREATE TABLE note_blocks (
        id TEXT NOT NULL, note_id TEXT NOT NULL, space_id TEXT NOT NULL, compartment_id TEXT NOT NULL,
        section_id TEXT, position INTEGER NOT NULL, kind TEXT NOT NULL, heading_level INTEGER,
        content TEXT NOT NULL, content_hash TEXT NOT NULL, author TEXT NOT NULL, actor_id TEXT NOT NULL,
        source_ref TEXT, block_revision INTEGER NOT NULL, created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL,
        PRIMARY KEY (note_id, id)
      );
      CREATE VIRTUAL TABLE note_fts USING fts5(
        note_id UNINDEXED, block_id UNINDEXED, section_id UNINDEXED, space_id UNINDEXED, compartment_id UNINDEXED,
        title, section_title, content, tokenize = 'unicode61'
      );
      CREATE TABLE deliberation_search_docs (
        id TEXT PRIMARY KEY, space_id TEXT NOT NULL, compartment_id TEXT NOT NULL, question TEXT NOT NULL,
        chosen_option TEXT NOT NULL, rationale TEXT NOT NULL, status TEXT NOT NULL, updated_at_ms INTEGER NOT NULL
      );
      CREATE VIRTUAL TABLE deliberation_fts USING fts5(
        deliberation_id UNINDEXED, space_id UNINDEXED, compartment_id UNINDEXED,
        question, chosen_option, rationale, assumptions, tokenize = 'unicode61'
      );
      CREATE TABLE commitment_ledger (
        id TEXT PRIMARY KEY, space_id TEXT NOT NULL, compartment_id TEXT NOT NULL, direction TEXT NOT NULL,
        posture TEXT NOT NULL, status TEXT NOT NULL, title TEXT NOT NULL, counterparty TEXT, description TEXT,
        due_at_ms INTEGER, source_ref TEXT, revision INTEGER NOT NULL DEFAULT 1, material_changed_at_ms INTEGER NOT NULL,
        last_surfaced_at_ms INTEGER, last_surfaced_revision INTEGER NOT NULL DEFAULT 0, last_surfaced_reason TEXT,
        created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL
      );
      CREATE VIRTUAL TABLE commitment_fts USING fts5(
        commitment_id UNINDEXED, space_id UNINDEXED, compartment_id UNINDEXED,
        title, counterparty, description, tokenize = 'unicode61'
      );
    `);
    rawDb
      .prepare(
        `INSERT INTO memory_entries VALUES (
          'mem_legacy_1', 'mem_legacy_1', 1, 1, 'cmp_zh', 'space', 'spc_zh', NULL, NULL, 'L1',
          '旧库信息场设计', '本地信息场通过DPoP配对协议保障移动端同步安全', ?, NULL, NULL, ?, NULL,
          'stated', 'real', '架构评审记录', NULL, 1.0, 0, 1.0, '["信息场","配对"]', NULL
        )`,
      )
      .run(T0, T0);
    rawDb
      .prepare(`INSERT INTO notes VALUES ('note_legacy_1', 'spc_zh', 'cmp_zh', '配对协议设计文档', 1, '[]', ?, ?)`)
      .run(T0, T0);
    rawDb
      .prepare(
        `INSERT INTO note_blocks VALUES ('blk_1', 'note_legacy_1', 'spc_zh', 'cmp_zh', 'sec_1', 0, 'paragraph', NULL, '客户端使用DPoP令牌完成配对协议握手', 'hash1', 'user', 'human:lev', NULL, 1, ?, ?)`,
      )
      .run(T0, T0);
    rawDb
      .prepare(
        `INSERT INTO deliberation_search_docs VALUES ('dlb_legacy_1', 'spc_zh', 'cmp_zh', '是否升级FTS5分词器？', '采用trigram分词', '解决中文信息场检索失明问题', 'active', ?)`,
      )
      .run(T0);
    rawDb
      .prepare(
        `INSERT INTO deliberation_fts VALUES ('dlb_legacy_1', 'spc_zh', 'cmp_zh', '是否升级FTS5分词器？', '采用trigram分词', '解决中文信息场检索失明问题', '中文语料可重建索引')`,
      )
      .run();
    rawDb
      .prepare(
        `INSERT INTO commitment_ledger VALUES ('cmt_legacy_1', 'spc_zh', 'cmp_zh', 'owed_by_me', 'drive', 'accepted', '完成碎钥与翻案回归验证', '评审组', '覆盖中英混排召回', NULL, NULL, 1, ?, NULL, 0, NULL, ?, ?)`,
      )
      .run(T0, T0, T0);
    rawDb.close();

    // Reopen with upgraded stores -> auto-rebuilds FTS5 to trigram with zero data loss
    const memStore = new MemoryProjectionStore({ dbPath: legacyDbPath, nowMs: () => T0 + 1000 });
    const sharedDb = memStore.getDatabase();
    const noteStore = new NoteStore({ db: sharedDb, nowMs: () => T0 + 1000 });
    const delibStore = new DeliberationSearchStore({ db: sharedDb });
    const cmtStore = new CommitmentStore({ db: sharedDb, nowMs: () => T0 + 1000 });

    try {
      for (const tbl of ["memory_fts", "note_fts", "deliberation_fts", "commitment_fts"]) {
        const row = sharedDb.prepare(`SELECT sql FROM sqlite_master WHERE name = ?`).get(tbl) as { sql: string };
        assert.match(row.sql, /tokenize\s*=\s*'trigram'/i, `${tbl} should auto-migrate to trigram`);
      }
      // Verify legacy rows immediately searchable in Chinese & embedded ASCII
      assert.equal(
        memStore.searchMemory({ query: "信息场" }, { actorId: "human:lev", spaceId: "spc_zh" })[0]?.entry.id,
        "mem_legacy_1",
      );
      assert.equal(
        memStore.searchMemory({ query: "DPoP" }, { actorId: "human:lev", spaceId: "spc_zh" })[0]?.entry.id,
        "mem_legacy_1",
      );
      assert.equal(noteStore.searchNotes({ query: "配对协议", spaceId: "spc_zh" })[0]?.noteId, "note_legacy_1");
      assert.equal(delibStore.search({ query: "中文语料", allowedSpaceIds: ["spc_zh"] })[0]?.doc.id, "dlb_legacy_1");
      assert.equal(cmtStore.searchCommitments({ query: "碎钥", spaceId: "spc_zh" })[0]?.commitment.id, "cmt_legacy_1");

      // 2. Seed 30 frozen Chinese & mixed CJK/Latin corpus documents and evaluate 30 frozen queries (Recall@10 >= 80%)
      const corpus: Array<{ id: string; title: string; content: string; tags: string[] }> = [
        { id: "m01", title: "信息场核心设计", content: "信息场将空间内的关键记忆与裁决通过确定性指针同步到各个工作窗口", tags: ["信息场", "架构"] },
        { id: "m02", title: "移动端配对协议规范", content: "silan-ime采用RFC9449标准的DPoP证明绑定设备公钥，防止令牌重放攻击", tags: ["配对协议", "DPoP"] },
        { id: "m03", title: "碎钥擦除防复活机制", content: "隔间执行碎钥后立即记录墓碑，阻止迟到的检查点把已碎内容重新置回有效", tags: ["碎钥", "检查点"] },
        { id: "m04", title: "判断翻案告警保护", content: "SituationFrame在1536字节上限内优先保留翻案警告槽位，绝不截断过期裁决告警", tags: ["翻案", "SituationFrame"] },
        { id: "m05", title: "L1记忆组装性能优化", content: "预编译suppression规则配合有序索引与按预算渐进扫描，一万条记忆L1组装耗时低于50毫秒", tags: ["L1", "性能"] },
        { id: "m06", title: "跨空间全局检索脱敏", content: "显式区分无空间全局记忆与名为global的真实空间，未授权跨空间命中必须严格脱敏", tags: ["全局检索", "脱敏"] },
        { id: "m07", title: "最近十二轮历史排序", content: "会话历史查询先按时间倒序取最近12轮再翻转为正序，避免只返回最早的1到12轮", tags: ["历史", "会话"] },
        { id: "m08", title: "多窗口独立会话标识", content: "未传conversationId时生成独立UUID会话标识，禁止同一空间下不同窗口相互污染", tags: ["多窗口", "会话"] },
        { id: "m09", title: "RunBasis提交前校验", content: "模型异步返回后写入chat_turns前同步校验authorityEpoch与隔间代次，陈旧轮次返回409", tags: ["RunBasis", "竞态"] },
        { id: "m10", title: "非人类调用权限边界", content: "禁止非人类Agent通过signals或reflect路由间接触发Ring-0的authority_epoch推进", tags: ["权限", "Ring-0"] },
        { id: "m11", title: "宽泛文本匹配防误翻案", content: "matchesFlipCondition严禁把below 50ms误判为exceeds 50ms，一般文本仅标needs_review", tags: ["翻案", "匹配"] },
        { id: "m12", title: "并发翻案条件CAS锁", content: "flipDeliberation使用status等于active的条件更新防止并发重复翻案与重复推epoch", tags: ["CAS", "翻案"] },
        { id: "m13", title: "碎钥意图前移防崩溃窗口", content: "在第一次不可逆Ring-0碎钥调用之前就持久化pending_shred_compartments恢复意图", tags: ["碎钥", "崩溃恢复"] },
        { id: "m14", title: "冻结旧bot作用域写入", content: "守护进程记忆写入口拒绝新建bot与botInSpace条目返回LegacyScopeFrozen错误", tags: ["作用域", "冻结"] },
        { id: "m15", title: "跨窗接力brief游标机制", content: "silan brief组合synthesis/resume与events游标输出翻案告警和高信号指针，原子更新游标文件", tags: ["接力", "游标"] },
        { id: "m16", title: "按需精准拉取原件命令", content: "silan get支持按需拉取deliberation、memory、note指定section以及commitment原件", tags: ["CLI", "拉取"] },
        { id: "m17", title: "显式裁决提交质量门", content: "silan decide强制要求至少一条flipConditions翻案条件与引证evidenceQuotes才允许落库", tags: ["裁决", "质量门"] },
        { id: "m18", title: "带引证记忆写入命令", content: "silan remember向POST /api/memory写入L0/L1/L2层级记忆并强制校验evidenceQuote", tags: ["记忆", "引证"] },
        { id: "m19", title: "WAL截断与VACUUM清零", content: "SQLite开启secure_delete后经DELETE与FTS5 optimize及wal_checkpoint(TRUNCATE)保证零明文字节", tags: ["WAL", "VACUUM"] },
        { id: "m20", title: "密钥保管库零明文原则", content: "CredentialVault仅向API返回密钥元数据，真实秘钥经0600文件存储并在输出流中实时脱敏", tags: ["密钥", "脱敏"] },
        { id: "m21", title: "本地文件夹两阶段提交", content: "PlainFolderPort通过Ring-0预授权与加密pre-image快照支持安全写入与冲突保留撤销", tags: ["2PC", "文件"] },
        { id: "m22", title: "零词重合跨域类比张力卡", content: "TensionCard抽取去名词化结构骨架实现跨领域零关键词重合的结构类比召回", tags: ["张力卡", "类比"] },
        { id: "m23", title: "静态提示前缀缓存安全", content: "STATIC_SILAN_SYSTEM_PREFIX严禁包含易变时间戳以保障模型Prompt Cache高命中率", tags: ["缓存", "前缀"] },
        { id: "m24", title: "工具结果隔离仓库分页回溯", content: "ToolResultVault按单轮Work Beat隔离生成不可猜测ID，FIFO压缩后支持无损分页recall", tags: ["工具", "压缩"] },
        { id: "m25", title: "轻量重型双层工具懒加载", content: "轻量闲聊轮次只挂载核心工具保持schema低于1500token，复杂工程任务自动切重型", tags: ["路由", "预算"] },
        { id: "m26", title: "双向承诺账本状态机", content: "CommitmentStore维护owed_by_me与owed_to_me承诺流转，仅在实质变化或临期时浮现防打扰", tags: ["承诺", "状态机"] },
        { id: "m27", title: "活体综合文档行哈希守卫", content: "LivingSynthesis六段结构通过lineHash乐观锁与humanStated防静默覆盖保护人类约束", tags: ["综合", "保护"] },
        { id: "m28", title: "块级活体笔记协作防覆盖", content: "NoteStore支持baseRevision冲突返回diff，禁止AI直接覆盖人类编写的Markdown块", tags: ["笔记", "协作"] },
        { id: "m29", title: "游标文件路径符号链接防御", content: "CLI游标文件读写使用O_NOFOLLOW并逐级检测祖先目录符号链接及路径穿越攻击", tags: ["安全", "游标"] },
        { id: "m30", title: "空闲巩固预算硬顶与撤销", content: "IdleConsolidation按单次与每日美元预算上限运行，冲突事实入候选表且全批次可原子撤销", tags: ["巩固", "预算"] },
      ];

      for (const doc of corpus) {
        memStore.upsertEntry({
          id: doc.id,
          compartmentId: "cmp_zh",
          scope: "space",
          spaceId: "spc_zh",
          layer: "L1",
          title: doc.title,
          content: doc.content,
          provenance: "stated",
          evidenceQuote: `证据引证：${doc.title}`,
          confidence: 0.9,
          tags: doc.tags,
        });
      }

      const frozenQueries: Array<{ query: string; expectedId: string }> = [
        { query: "信息场", expectedId: "m01" },
        { query: "配对协议", expectedId: "m02" },
        { query: "DPoP", expectedId: "m02" },
        { query: "信息场 记忆", expectedId: "m01" },
        { query: "碎钥", expectedId: "m03" },
        { query: "翻案", expectedId: "m04" },
        { query: "DPoP配对协议", expectedId: "m02" },
        { query: "L1预算", expectedId: "m05" },
        { query: "渐进扫描 50毫秒", expectedId: "m05" },
        { query: "global 脱敏", expectedId: "m06" },
        { query: "最近12轮 历史", expectedId: "m07" },
        { query: "conversationId 多窗口", expectedId: "m08" },
        { query: "RunBasis 409", expectedId: "m09" },
        { query: "authority_epoch 非人类", expectedId: "m10" },
        { query: "needs_review 误判", expectedId: "m11" },
        { query: "CAS 并发重复翻案", expectedId: "m12" },
        { query: "pending_shred_compartments 崩溃", expectedId: "m13" },
        { query: "LegacyScopeFrozen botInSpace", expectedId: "m14" },
        { query: "brief 游标", expectedId: "m15" },
        { query: "silan get section", expectedId: "m16" },
        { query: "decide flipConditions", expectedId: "m17" },
        { query: "remember evidenceQuote", expectedId: "m18" },
        { query: "wal_checkpoint 零明文字节", expectedId: "m19" },
        { query: "CredentialVault 元数据", expectedId: "m20" },
        { query: "pre-image 撤销", expectedId: "m21" },
        { query: "TensionCard 去名词化", expectedId: "m22" },
        { query: "Prompt Cache 时间戳", expectedId: "m23" },
        { query: "ToolResultVault 分页", expectedId: "m24" },
        { query: "游标 符号链接", expectedId: "m29" },
        { query: "信息场记忆指针", expectedId: "m01" },
      ];

      let hitsAt10 = 0;
      const missed: string[] = [];
      for (const fq of frozenQueries) {
        const res = memStore.searchMemory({ query: fq.query, limit: 10 }, { actorId: "human:lev", spaceId: "spc_zh" });
        const found = res.some((h) => h.entry.id === fq.expectedId);
        if (found) hitsAt10 += 1;
        else missed.push(`${fq.query} (expected ${fq.expectedId}, got ${res.map((h) => h.entry.id).join(",")})`);
      }
      const recallAt10 = hitsAt10 / frozenQueries.length;
      console.log(`[V031-1] 30-query CJK/mixed Recall@10 = ${hitsAt10}/${frozenQueries.length} (${(recallAt10 * 100).toFixed(1)}%)`);
      assert.ok(recallAt10 >= 0.8, `Recall@10 ${(recallAt10 * 100).toFixed(1)}% < 80%; missed: ${missed.join("; ")}`);

      // 3. Trigram FTS5 crypto-shred leaves 0 plaintext bytes on disk (including UTF-8 Chinese trigrams!)
      const shredCanary = "绝密信息场配对协议_TRIGRAM_ZERO_BYTE_CANARY_9911";
      memStore.upsertEntry({
        id: "mem_shred_tri",
        compartmentId: "cmp_burn_tri",
        scope: "space",
        spaceId: "spc_burn_tri",
        layer: "L1",
        title: "待碎钥中文条目",
        content: shredCanary,
        provenance: "stated",
        evidenceQuote: `引证：${shredCanary}`,
        confidence: 1,
      });
      noteStore.createNote({
        id: "note_shred_tri",
        spaceId: "spc_burn_tri",
        compartmentId: "cmp_burn_tri",
        title: shredCanary,
        author: "user",
        actorId: "human:lev",
        blocks: [{ kind: "paragraph", content: shredCanary }],
      });
      assert.ok(dataDirContainsBytes(dir, "绝密信息场").length > 0, "Control: Chinese canary must exist pre-shred");
      noteStore.purgeCompartmentNotes("cmp_burn_tri");
      memStore.purgeCompartmentProjection("cmp_burn_tri");
    } finally {
      cmtStore.close();
      delibStore.close();
      noteStore.close();
      memStore.close();
    }

    for (const needle of ["绝密信息场配对协议", "TRIGRAM_ZERO_BYTE_CANARY_9911", "绝密信息场", "待碎钥中文条目"]) {
      assert.deepStrictEqual(
        dataDirContainsBytes(dir, needle),
        [],
        `Trigram FTS5 post-shred leak detected for '${needle}'`,
      );
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("V031-2: 10,000 visible memories assembleL1 median < 50ms while preserving NFKC/zero-width suppressions", () => {
  const store = new MemoryProjectionStore({ nowMs: () => T0 });
  try {
    const db = store.getDatabase();
    db.exec("BEGIN IMMEDIATE");
    const ins = db.prepare(`INSERT INTO memory_entries(
      id, lineage_id, revision, is_head, compartment_id, scope, space_id, conversation_id, bot_id,
      layer, title, content, valid_from, valid_until, expires_at, recorded_at, superseded_at,
      provenance, world_scope, evidence_quote, source_ref, confidence, pinned, decay_score, tags_json, truth_record_id
    ) VALUES (?, ?, 1, 1, 'cmp_perf', 'space', 'spc_perf', NULL, NULL, 'L1', ?, ?, ?, NULL, NULL, ?, NULL, 'inferred', 'real', 'perf quote', NULL, ?, ?, 1.0, '[]', NULL)`);
    // Top-ranked pinned row with zero-width characters trying to bypass suppression!
    ins.run("mem_zw_bypass", "mem_zw_bypass", "P\u200Br\u200Co\u200Dj\u200Be\u200Bc\u200Bt Secret", "Ｆｏｒｂｉｄｄｅｎ\u200BTopic should be filtered", T0 - 1000, T0, 1.0, 1);
    for (let i = 0; i < 10_000; i++) {
      ins.run(`mem_p_${i}`, `mem_p_${i}`, `工程记忆条目 ${i}`, `关于系统模块 ${i} 的架构演进与性能基准说明`, T0 - 1000, T0 - i, 0.85, 0);
    }
    db.exec("COMMIT");

    for (let s = 0; s < 10; s++) {
      store.addSuppression({
        compartmentId: "cmp_perf",
        scope: "space",
        spaceId: "spc_perf",
        topicPattern: s === 0 ? "forbiddentopic" : `unrelated_suppressed_topic_${s}`,
        reason: "benchmark suppression",
        createdBy: "human:lev",
      });
    }

    const timings: number[] = [];
    let lastRes = store.assembleL1(128_000, { actorId: "human:lev", spaceId: "spc_perf" });
    for (let run = 0; run < 11; run++) {
      const t0 = performance.now();
      lastRes = store.assembleL1(128_000, { actorId: "human:lev", spaceId: "spc_perf" });
      timings.push(performance.now() - t0);
    }
    const sorted = [...timings].sort((a, b) => a - b);
    const medianMs = sorted[Math.floor(sorted.length / 2)];
    console.log(`[V031-2] 10k rows + 10 suppressions assembleL1 median = ${medianMs.toFixed(2)}ms`);

    assert.equal(
      lastRes.items.some((i) => i.id === "mem_zw_bypass"),
      false,
      "NFKC + zero-width suppressed entry MUST remain filtered out",
    );
    assert.ok(lastRes.items.length > 0);
    assert.ok(lastRes.truncatedCount > 9000);
    assert.ok(medianMs < 50, `Expected assembleL1 median < 50ms on 10k rows, got ${medianMs.toFixed(2)}ms`);
  } finally {
    store.close();
  }
});

test("V031-3: Global Search fixes 'global' Space sentinel collision (real Space named 'global' stays redacted cross-space)", () => {
  const memStore = new MemoryProjectionStore({ nowMs: () => T0 });
  const db = memStore.getDatabase();
  const noteStore = new NoteStore({ db, nowMs: () => T0 });
  const cmtStore = new CommitmentStore({ db, nowMs: () => T0 });
  const delibStore = new DeliberationSearchStore({ db });

  try {
    const token = "SentinelCollisionCanary88";
    // Real Space literally named "global"
    noteStore.createNote({
      id: "note_real_global",
      spaceId: "global",
      compartmentId: "cmp_real_global",
      title: `Secret in real global space ${token}`,
      author: "user",
      actorId: "human:lev",
      blocks: [{ kind: "paragraph", content: `Confidential ${token} inside Space named global` }],
    });
    memStore.upsertEntry({
      id: "mem_real_global_space",
      compartmentId: "cmp_real_global",
      scope: "space",
      spaceId: "global",
      layer: "L1",
      title: `Space-scoped memory in global ${token}`,
      content: `Private fact ${token} belonging to Space 'global'`,
      provenance: "stated",
      evidenceQuote: "private quote",
      confidence: 1,
    });
    cmtStore.createCommitment({
      id: "cmt_real_global",
      spaceId: "global",
      compartmentId: "cmp_real_global",
      direction: "owed_by_me",
      posture: "drive",
      status: "accepted",
      title: `Commitment in global space ${token}`,
    });
    delibStore.indexDeliberation(
      {
        id: "dlb_real_global",
        spaceId: "global",
        question: `Deliberation in global space ${token}`,
        chosenOption: "Private option",
        rationale: "Confidential rationale",
        rejectedOptions: [],
        assumptions: [],
        flipConditions: [{ id: "fc_1", condition: "Never", triggered: false }],
        evidenceQuotes: [],
        status: "active",
        authorityEpoch: 1,
        createdAtMs: T0,
        updatedAtMs: T0,
      },
      "cmp_real_global",
    );
    // Truly unscoped global memory (scope: "global", spaceId: null)
    memStore.upsertEntry({
      id: "mem_true_unscoped_global",
      compartmentId: "cmp_global_unscoped",
      scope: "global",
      spaceId: null,
      layer: "L1",
      title: `Unscoped global preference ${token}`,
      content: `Applies everywhere ${token}`,
      provenance: "stated",
      evidenceQuote: "global preference quote",
      confidence: 1,
    });

    const result = executeGlobalSearch(
      { noteStore, memoryStore: memStore, commitmentStore: cmtStore, deliberationStore: delibStore },
      { query: token, limit: 20 },
      {
        actorId: "human:lev",
        callerSpaceId: "spc_caller",
        allowedSpaceIds: ["spc_caller", "global"],
        allowCrossSpace: true,
        discloseCrossSpace: false,
      },
    );

    const unredacted = result.hits.filter((h) => !h.redacted);
    const redacted = result.hits.filter((h) => h.redacted);
    assert.equal(unredacted.length, 1, "Only the truly unscoped global memory should remain unredacted");
    assert.equal(unredacted[0].entityId, "mem_true_unscoped_global");
    assert.equal(unredacted[0].spaceId, null);
    assert.equal(unredacted[0].isGlobalScope, true);
    assert.equal(redacted.length, 4, "All 4 entities inside real Space named 'global' MUST be redacted");
    for (const h of redacted) {
      assert.equal(h.crossSpace, true);
      assert.equal(h.spaceId, "[REDACTED_CROSS_SPACE]");
      assert.equal(h.title, "[Redacted cross-space result]");
    }
  } finally {
    delibStore.close();
    cmtStore.close();
    noteStore.close();
    memStore.close();
  }
});

test("V031-4 & V031-5: Recent-12 turns ordering (4..15), independent conversationId, and non-truncatable SituationFrame flipWarning", async () => {
  // Part A: SituationFrame flipWarning protection under heavy byte pressure
  const longMandate: Mandate = {
    id: "mnd_long",
    spaceId: "spc_sit",
    title: "超长核心宪章指令".repeat(8),
    statement: "为了测试在极端字节上限压迫下系统绝不允许裁掉已经翻案的裁决告警而留下过期结论，".repeat(12),
    constraints: ["严禁截断翻案警告".repeat(5), "严禁隐瞒失效判断".repeat(5)],
    status: "active",
    authorityEpoch: 3,
    createdAtMs: T0,
    updatedAtMs: T0,
  };
  const flippedDelib: Deliberation = {
    id: "dlb_flipped",
    spaceId: "spc_sit",
    question: "是否继续使用旧缓存节点？",
    chosenOption: "继续使用旧缓存节点（已过期选择）",
    rationale: "原压测延迟为 20ms",
    rejectedOptions: [],
    assumptions: ["延迟低于50ms"],
    flipConditions: [
      {
        id: "fc_lat",
        condition: "区域副本延迟超过50ms",
        triggered: true,
        triggeredAtMs: T0 + 500,
        triggerEvidence: "实测延迟飙升至240ms",
      },
    ],
    evidenceQuotes: ["压测报告"],
    status: "flipped",
    authorityEpoch: 3,
    createdAtMs: T0,
    updatedAtMs: T0 + 500,
  };
  const frame = buildSituationFrame({
    spaceId: "spc_sit",
    nowMs: T0 + 1000,
    mandates: [longMandate],
    deliberations: [flippedDelib],
    recentFileChanges: Array.from({ length: 12 }, (_, i) => ({
      path: `/very/long/nested/workspace/path/module_${i}/subcomponent_${i}/implementation_file_${i}.ts`,
      kind: "modified" as const,
      atMs: T0 + i,
    })),
    activeBlockers: Array.from({ length: 6 }, (_, i) => `普通阻塞项 #${i}: ${"详细信息说明".repeat(12)}`),
  });
  assert.ok(Buffer.byteLength(JSON.stringify(frame), "utf8") <= 1536);
  assert.ok(frame.latestDeliberation?.flipWarning?.startsWith("FLIPPED:"), "Flipped warning MUST survive truncation");
  assert.ok((frame.flipAlerts?.length ?? 0) >= 1, "flipAlerts MUST survive truncation");

  // Part B: Recent-12 chat history ordering + independent conversationId per window
  const dataDir = makeTempDir("silan-v031-hist-");
  const capturedHistories: string[][] = [];
  const faux = fauxProvider({
    models: [{ id: "faux-hist-v1", reasoning: false, contextWindow: 128_000, maxTokens: 4096 }],
  });
  faux.setResponses(
    Array.from({ length: 20 }, (_, i) => (ctx) => {
      const userMsgs = ctx.messages
        .filter((m) => m.role === "user")
        .map((m) => (typeof m.content === "string" ? m.content : ""));
      capturedHistories.push(userMsgs);
      return fauxAssistantMessage(`Reply #${i + 1}`, { stopReason: "stop" });
    }),
  );
  const models = createModels();
  models.setProvider(faux.provider);
  const fauxModel = faux.getModel()!;

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    models,
    defaultModel: { provider: fauxModel.provider, modelId: fauxModel.id },
  });
  const tok = daemon.authToken!;
  try {
    await apiJson(daemon.url, tok, "POST", "/api/spaces", { id: "spc_hist", name: "History Space" });

    // Record 15 turns in one conversation -> turn #16 should receive history turns 4..15 in chronological order!
    for (let i = 1; i <= 15; i++) {
      const res = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
        spaceId: "spc_hist",
        conversationId: "conv_15",
        prompt: `TURN_MARKER_${String(i).padStart(2, "0")}`,
      });
      assert.equal(res.status, 200);
    }
    const recent12 = daemon.store.listChatTurns("spc_hist", "conv_15", 12);
    assert.deepStrictEqual(
      recent12.map((t) => t.userPrompt),
      Array.from({ length: 12 }, (_, idx) => `TURN_MARKER_${String(idx + 4).padStart(2, "0")}`),
      "listChatTurns(..., 12) MUST return turns 4..15 in chronological order",
    );

    await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: "spc_hist",
      conversationId: "conv_15",
      prompt: "TURN_MARKER_16",
    });
    const lastSeenUserMsgs = capturedHistories[capturedHistories.length - 1];
    assert.ok(lastSeenUserMsgs.some((m) => m.includes("TURN_MARKER_04")), "Model history must include turn 4");
    assert.ok(lastSeenUserMsgs.some((m) => m.includes("TURN_MARKER_15")), "Model history must include turn 15");
    assert.equal(lastSeenUserMsgs.some((m) => m.includes("TURN_MARKER_01")), false, "Old turn 1 must be rolled out");

    // Two turns without conversationId -> independent generated conversationIds!
    const winA = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: "spc_hist",
      prompt: "Window A isolated prompt",
    });
    const winB = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: "spc_hist",
      prompt: "Window B isolated prompt",
    });
    assert.equal(winA.status, 200);
    assert.equal(winB.status, 200);
    assert.notEqual(winA.json.conversationId, winB.json.conversationId);
    assert.notEqual(winA.json.conversationId, "conv_spc_hist");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("V031-6: Opposite-proposition guard, non-human epoch protection, CAS flip, context alignment & 409 StaleRunBasis on mid-flight flip/shred", async () => {
  // 1. Direct matcher opposite-proposition & loose-text checks
  const fcEn = { id: "fc_en", condition: "latency exceeds 50 ms", triggered: false };
  const fcZh = { id: "fc_zh", condition: "延迟超过50ms", triggered: false };
  assert.equal(matchesFlipCondition(fcEn, "latency is below 50 ms"), false);
  assert.equal(evaluateFlipConditionMatch(fcEn, "latency is below 50 ms"), "none");
  assert.equal(matchesFlipCondition(fcEn, "latency does not exceed 50 ms"), false);
  assert.equal(matchesFlipCondition(fcZh, "延迟低于50ms"), false);
  assert.equal(matchesFlipCondition(fcZh, "延迟未超过50ms"), false);
  assert.equal(matchesFlipCondition(fcEn, "Observed latency exceeds 50 ms"), true);
  // Loose text without exact match -> review-only, NOT matchesFlipCondition=true
  assert.equal(evaluateFlipConditionMatch(fcEn, "latency spiked above 50 ms on node 3"), "loose_text");
  assert.equal(matchesFlipCondition(fcEn, "latency spiked above 50 ms on node 3"), false);

  const rtLoose = new CognitiveRuntime({ nowMs: () => T0, onAuthorityFlip: () => 99 });
  const looseRes = await rtLoose.runReflectionBeat({
    spaceId: "spc_loose",
    deliberations: [
      {
        id: "dlb_loose",
        spaceId: "spc_loose",
        question: "Keep cache?",
        chosenOption: "Keep",
        rationale: "Fast",
        rejectedOptions: [],
        assumptions: [],
        flipConditions: [fcEn],
        evidenceQuotes: [],
        status: "active",
        authorityEpoch: 1,
        createdAtMs: T0,
        updatedAtMs: T0,
      },
    ],
    evidence: [{ id: "ev_1", spaceId: "spc_loose", source: "human:lev", text: "latency spiked above 50 ms on node 3", observedAtMs: T0 }],
  });
  assert.equal(looseRes.triggeredFlips.length, 0);
  assert.equal(looseRes.reviewFlaggedDeliberations.length, 1);
  assert.equal(rtLoose.getDeliberationReviewStatus("dlb_loose"), "needs_review");

  // 2. Daemon multi-principal test: non-human /signals & /reflect cannot bump epoch; CAS flip; context alignment; RunBasis 409
  const dataDir = makeTempDir("silan-v031-race-");
  const HUMAN_TOK = "human-v031-token";
  const AGENT_TOK = "agent-v031-token";
  const authFn = (req: DaemonAuthRequest): DaemonAuthContext => {
    const raw = (req.authorization ?? "").replace(/^Bearer\s+/i, "").trim();
    if (raw === HUMAN_TOK) return { ok: true, principal: "lev", isHuman: true };
    if (raw === AGENT_TOK) return { ok: true, principal: "worker-bot", isHuman: false, spaceId: "spc_race" };
    return { ok: false };
  };

  let releasePause1!: () => void;
  let startedPause1!: () => void;
  const pause1Started = new Promise<void>((r) => { startedPause1 = r; });
  const pause1Gate = new Promise<void>((r) => { releasePause1 = r; });

  let releasePause2!: () => void;
  let startedPause2!: () => void;
  const pause2Started = new Promise<void>((r) => { startedPause2 = r; });
  const pause2Gate = new Promise<void>((r) => { releasePause2 = r; });

  const seenContexts: string[] = [];
  let callNum = 0;
  const faux = fauxProvider({
    models: [{ id: "faux-race-v1", reasoning: false, contextWindow: 128_000, maxTokens: 4096 }],
  });
  faux.setResponses([
    async (ctx) => {
      callNum += 1;
      seenContexts.push(JSON.stringify(ctx));
      startedPause1();
      await pause1Gate;
      return fauxAssistantMessage("Stale reply computed under old epoch 1", { stopReason: "stop" });
    },
    (ctx) => {
      callNum += 1;
      seenContexts.push(JSON.stringify(ctx));
      return fauxAssistantMessage("Aligned post-flip reply", { stopReason: "stop" });
    },
    async (ctx) => {
      callNum += 1;
      seenContexts.push(JSON.stringify(ctx));
      startedPause2();
      await pause2Gate;
      return fauxAssistantMessage("Stale reply computed before shred", { stopReason: "stop" });
    },
  ]);
  const models = createModels();
  models.setProvider(faux.provider);
  const fauxModel = faux.getModel()!;

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    authenticator: authFn,
    models,
    defaultModel: { provider: fauxModel.provider, modelId: fauxModel.id },
  });

  try {
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { id: "spc_race", name: "Race Space" });
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/deliberations", {
      id: "dlb_race_1",
      spaceId: "spc_race",
      question: "Keep regional cache?",
      chosenOption: "Keep regional cache",
      rationale: "Under 50ms",
      flipConditions: [{ id: "fc_1", condition: "latency exceeds 50 ms" }],
    });
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/deliberations", {
      id: "dlb_align_2",
      spaceId: "spc_race",
      question: "Ship canary tonight?",
      chosenOption: "Ship canary",
      rationale: "Error rate 0.1%",
      flipConditions: [{ id: "fc_2", condition: "error rate exceeds 3%", evidencePattern: "/error rate.{0,20}[3-9]%/i" }],
    });

    // 2a. Non-human agent posts exact evidence via /signals AND calls /reflect -> epoch MUST NOT advance!
    assert.equal(daemon.kernel.getAuthorityEpoch(), 1);
    const sigRes = await apiJson(daemon.url, AGENT_TOK, "POST", "/api/runtime/signals", {
      spaceId: "spc_race",
      kind: "evidence_observation",
      payloadText: "Observed latency exceeds 50 ms on cache cluster",
    });
    assert.equal(sigRes.status, 201);
    const agentRefl = await apiJson(daemon.url, AGENT_TOK, "POST", "/api/runtime/reflect", {
      spaceId: "spc_race",
      evidence: [{ text: "Observed latency exceeds 50 ms on cache cluster" }],
    });
    assert.equal(agentRefl.status, 200);
    assert.equal(daemon.kernel.getAuthorityEpoch(), 1, "Non-human /reflect MUST NEVER advance authorityEpoch");
    assert.equal((agentRefl.json.triggeredFlips as unknown[]).length, 0);
    assert.ok((agentRefl.json.reviewFlaggedDeliberations as unknown[]).length >= 1);

    // Even when human later triggers /reflect with NO new human evidence, agent-originated /signals evidence stays review-only!
    const humanReflAfterAgentSig = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/reflect", {
      spaceId: "spc_race",
    });
    assert.equal(humanReflAfterAgentSig.status, 200);
    assert.equal(daemon.kernel.getAuthorityEpoch(), 1, "Non-human /signals evidence MUST NOT indirectly bump epoch");

    // 2b. Mid-flight flip race -> 409 StaleRunBasis, 0 chat_turns written, 0 runtime.turn events stamped with new epoch!
    const inFlightFlipTurn = apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/turn", {
      spaceId: "spc_race",
      conversationId: "conv_stale_flip",
      prompt: "Proceed with regional cache rollout",
      runReflect: false,
    });
    await pause1Started;
    // Concurrent human flip while model is in flight!
    const flip1 = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/deliberations/dlb_race_1/flip", {
      flipConditionId: "fc_1",
      triggerEvidence: "latency exceeds 50 ms",
    });
    assert.equal(flip1.status, 200);
    assert.equal(daemon.kernel.getAuthorityEpoch(), 2);

    // CAS double-flip guard: second flip MUST return 409 and NOT bump epoch to 3!
    const flipDup = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/deliberations/dlb_race_1/flip", {
      flipConditionId: "fc_1",
      triggerEvidence: "duplicate flip attempt",
    });
    assert.equal(flipDup.status, 409);
    assert.equal(daemon.kernel.getAuthorityEpoch(), 2);

    releasePause1();
    const staleResp = await inFlightFlipTurn;
    assert.equal(staleResp.status, 409);
    assert.equal(staleResp.json.error, "StaleRunBasis");
    assert.equal(staleResp.json.stale, true);
    assert.equal(daemon.store.listChatTurns("spc_race", "conv_stale_flip").length, 0, "Stale turn MUST NOT write chat_turns");
    const turnEventsEpoch2 = daemon.store
      .getEventsAfter(0, 500)
      .events.filter((e) => e.type === "runtime.turn" && e.authorityEpoch === 2);
    assert.equal(turnEventsEpoch2.length, 0, "Stale turn MUST NOT emit runtime.turn stamped with new epoch");

    // 2c. Context alignment: human turn triggering flip receives post-flip FLIPPED context in THAT SAME turn!
    const alignedTurn = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/turn", {
      spaceId: "spc_race",
      conversationId: "conv_aligned",
      prompt: "Telemetry alert: error rate jumped to 6% on canary!",
    });
    assert.equal(alignedTurn.status, 200);
    assert.equal(daemon.kernel.getAuthorityEpoch(), 3);
    assert.ok(seenContexts[1].includes("FLIPPED:"), "Model context MUST already reflect post-flip state");

    // 2d. Mid-flight shred race -> 409 StaleRunBasis (compartmentShredded: true), 0 chat_turns written!
    const inFlightShredTurn = apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/turn", {
      spaceId: "spc_race",
      conversationId: "conv_stale_shred",
      prompt: "Continue working before shred",
      runReflect: false,
    });
    await pause2Started;
    const shredRes = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/compartments/cmp_spc_race/shred");
    assert.equal(shredRes.status, 200);
    releasePause2();

    const shredTurnResp = await inFlightShredTurn;
    assert.equal(shredTurnResp.status, 409);
    assert.equal(shredTurnResp.json.error, "StaleRunBasis");
    assert.equal(shredTurnResp.json.compartmentShredded, true);
    assert.equal(daemon.store.listChatTurns("spc_race", "conv_stale_shred").length, 0);
    assert.equal(callNum, 3);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("V031-7: Pre-Ring-0 pending_shred intent, late checkpoint resurrection blocked, post-shred writes 410, and legacy bot/botInSpace frozen 400", async () => {
  const dataDir = makeTempDir("silan-v031-shred-");
  const daemon = await createDaemon({ dataDir, port: 0 });
  const tok = daemon.authToken!;

  try {
    await apiJson(daemon.url, tok, "POST", "/api/spaces", { id: "spc_shred_guard", name: "Shred Guard" });
    const cmpId = "cmp_spc_shred_guard";

    // 1. Unregistered bot/botInSpace writes MUST fail closed (v0.4 Wave A requires registered first-class Bot)
    const badBotScope = await apiJson(daemon.url, tok, "POST", "/api/memory", {
      scope: "bot",
      botId: "bot_unregistered_1",
      layer: "L1",
      title: "Unregistered bot memory",
      content: "Should be rejected",
      evidenceQuote: "unregistered bot test",
    });
    assert.equal(badBotScope.status, 404);
    assert.match(String(badBotScope.json.error), /BotNotFound/);

    const badBotInSpace = await apiJson(daemon.url, tok, "POST", "/api/memory", {
      scope: "botInSpace",
      spaceId: "spc_shred_guard",
      botId: "bot_unregistered_1",
      layer: "L1",
      title: "Unregistered botInSpace memory",
      content: "Should be rejected",
      evidenceQuote: "unregistered bot test",
    });
    assert.equal(badBotInSpace.status, 404);
    assert.match(String(badBotInSpace.json.error), /BotNotFound/);

    // 2. Seed Ring-0 record + memory + checkpoint + a second conversation that ONLY read the compartment
    await apiJson(daemon.url, tok, "POST", `/api/compartments/${cmpId}/records`, {
      id: "rec_intent_1",
      plaintext: "SENSITIVE_SHRED_INTENT_CANARY_7733",
      sensitive: true,
    });
    await apiJson(daemon.url, tok, "POST", "/api/memory", {
      scope: "space",
      spaceId: "spc_shred_guard",
      layer: "L1",
      title: "Secret Note",
      content: "SENSITIVE_MEMORY_CANARY_7733",
      evidenceQuote: "secret evidence",
    });
    await apiJson(daemon.url, tok, "POST", "/api/memory/checkpoints", {
      conversationId: "conv_existing",
      spaceId: "spc_shred_guard",
      summaryText: "Pre-shred summary SENSITIVE_MEMORY_CANARY_7733",
    });
    // conv_reader_only reads memory (recorded in memory_access_log) WITHOUT saving a checkpoint yet
    await apiJson(daemon.url, tok, "POST", "/api/memory/search", {
      query: "SENSITIVE_MEMORY_CANARY_7733",
      spaceId: "spc_shred_guard",
      conversationId: "conv_reader_only",
    });

    // Spy on kernel.shredRecord to prove pending_shred_compartments is persisted BEFORE the VERY FIRST Ring-0 shred call!
    let pendingPresentBeforeFirstShred = false;
    const origShred = daemon.kernel.shredRecord.bind(daemon.kernel);
    let shredCallCount = 0;
    daemon.kernel.shredRecord = ((recordId: string, opts?: { skipVacuum?: boolean }) => {
      shredCallCount += 1;
      if (shredCallCount === 1) {
        pendingPresentBeforeFirstShred = daemon.store.getPendingShredCompartment(cmpId) !== null;
      }
      return origShred(recordId, opts);
    }) as typeof daemon.kernel.shredRecord;

    const shredRes = await apiJson(daemon.url, tok, "POST", `/api/compartments/${cmpId}/shred`);
    assert.equal(shredRes.status, 200);
    assert.equal(shredCallCount, 1);
    assert.equal(
      pendingPresentBeforeFirstShred,
      true,
      "pending_shred_compartments MUST be persisted BEFORE the first irreversible Ring-0 shredRecord() call",
    );
    assert.equal(daemon.store.getPendingShredCompartment(cmpId), null, "Cleared cleanly after all stages pass");

    // 3. Late checkpoint save MUST NOT resurrect valid=1 or write old plaintext summary!
    const lateCp1 = await apiJson(daemon.url, tok, "POST", "/api/memory/checkpoints", {
      conversationId: "conv_existing",
      spaceId: "spc_shred_guard",
      summaryText: "RESURRECTED_PLAINTEXT_CANARY_9999",
    });
    assert.equal(lateCp1.status, 410);
    assert.match(String(lateCp1.json.error), /CompartmentShredded/);
    const cpAfter = daemon.memoryStore.getCheckpoint("conv_existing");
    assert.equal(cpAfter?.valid, false);
    assert.equal(cpAfter?.summaryText, null);

    // Direct store-level AND HTTP late saveCheckpoint for conv_reader_only (with spaceId, omitted spaceId, AND a different spaceId!) MUST fail closed!
    const lateHttpOmittedSpace = await apiJson(daemon.url, tok, "POST", "/api/memory/checkpoints", {
      conversationId: "conv_reader_only",
      summaryText: "Late omitted-spaceId checkpoint attempting bypass",
    });
    assert.equal(lateHttpOmittedSpace.status, 410, "QA R2 P2: omitted-spaceId checkpoint on shredded reader must return 410");
    await apiJson(daemon.url, tok, "POST", "/api/spaces", { id: "spc_other_cp", name: "Other CP Space" });
    // QA R4: pre-existing shredded checkpoint MUST return 410 (not 403) even when spaceId is omitted or set to another space!
    const lateExistingOmitted = await apiJson(daemon.url, tok, "POST", "/api/memory/checkpoints", {
      conversationId: "conv_existing",
      summaryText: "RESURRECTED_EXISTING_OMITTED_SPACE",
    });
    assert.equal(lateExistingOmitted.status, 410, "QA R4: existing shredded checkpoint with omitted spaceId must return 410");
    const lateExistingOther = await apiJson(daemon.url, tok, "POST", "/api/memory/checkpoints", {
      conversationId: "conv_existing",
      spaceId: "spc_other_cp",
      summaryText: "RESURRECTED_EXISTING_OTHER_SPACE",
    });
    assert.equal(lateExistingOther.status, 410, "QA R4: existing shredded checkpoint with different spaceId must return 410");
    assert.equal(String(lateExistingOther.json.error).includes(cmpId), false, "Must not leak foreign shredded compartmentId");

    const lateHttpDifferentSpace = await apiJson(daemon.url, tok, "POST", "/api/memory/checkpoints", {
      conversationId: "conv_reader_only",
      spaceId: "spc_other_cp",
      summaryText: "Late different-spaceId checkpoint attempting bypass",
    });
    assert.equal(lateHttpDifferentSpace.status, 410, "R3-NB1: different-spaceId checkpoint on shredded reader must return 410");
    assert.equal(String(lateHttpDifferentSpace.json.error).includes(cmpId), false, "Must not leak foreign shredded compartmentId");
    assert.throws(
      () =>
        daemon.memoryStore.saveCheckpoint({
          conversationId: "conv_reader_only",
          spaceId: null,
          summaryText: "RESURRECTED_READER_SUMMARY_NULL_SPACE",
        }),
      CompartmentShreddedError,
    );
    assert.throws(
      () =>
        daemon.memoryStore.saveCheckpoint({
          conversationId: "conv_reader_only",
          spaceId: "spc_shred_guard",
          summaryText: "RESURRECTED_READER_SUMMARY",
        }),
      CompartmentShreddedError,
    );

    // 4. Post-shred memory upsert & chat_turns writes MUST fail with 410 / CompartmentShreddedError!
    const postMem = await apiJson(daemon.url, tok, "POST", "/api/memory", {
      scope: "space",
      spaceId: "spc_shred_guard",
      layer: "L1",
      title: "Post shred memory",
      content: "Should not be written",
      evidenceQuote: "ev",
    });
    assert.equal(postMem.status, 410);
    assert.throws(
      () =>
        daemon.memoryStore.upsertEntry({
          compartmentId: cmpId,
          scope: "space",
          spaceId: "spc_shred_guard",
          layer: "L1",
          title: "Direct post shred",
          content: "blocked",
          provenance: "stated",
          evidenceQuote: "ev",
          confidence: 1,
        }),
      CompartmentShreddedError,
    );

    const postTurn = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: "spc_shred_guard",
      prompt: "Post shred chat turn",
    });
    assert.equal(postTurn.status, 410);
    assert.throws(
      () =>
        daemon.store.recordChatTurn({
          spaceId: "spc_shred_guard",
          compartmentId: cmpId,
          conversationId: "conv_post_shred",
          turnWeight: "lightweight",
          userPrompt: "blocked",
          assistantReply: "blocked",
          provider: null,
          modelId: null,
        }),
      CompartmentShreddedError,
    );
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("V031-8: 3-window deterministic relay CLI (decide -> remember -> brief -> get -> flip -> brief alert) + cursor security + /health 0.3.1-backend", async () => {
  const dataDir = makeTempDir("silan-v031-relay-");
  const workDir = makeTempDir("silan-v031-cli-cwd-");
  const daemon = await createDaemon({ dataDir, port: 0 });
  const tok = daemon.authToken!;
  const cliDeps = { baseUrl: daemon.url, authToken: tok, dataDir, cwd: workDir };

  try {
    // 0. /health version == "0.4.0-waveA-backend"
    const health = await apiJson(daemon.url, null, "GET", "/health");
    assert.equal(health.status, 200);
    assert.equal(health.json.version, "0.4.0-waveA-backend");

    await runCli(["space", "create", "Relay Ops", "--id", "spc_relay", "--json"], cliDeps);

    // 1. Hard gates: decide requires >= 1 --flip; remember --scope botInSpace requires --bot <id>
    const badDecide = await runCli(
      ["decide", "--space", "spc_relay", "--question", "Q?", "--chosen", "A", "--rationale", "R", "--json"],
      cliDeps,
    );
    assert.notEqual(badDecide.exitCode, 0);

    const badRemember = await runCli(
      [
        "remember", "--space", "spc_relay", "--scope", "botInSpace",
        "--title", "T", "--content", "C", "--evidence", "E", "--json",
      ],
      cliDeps,
    );
    assert.notEqual(badRemember.exitCode, 0);
    assert.match(badRemember.stderr, /BotIdRequired/);

    // 2. Window A submits ruling, memory, note with sections, commitment, AND noisy raw chat
    const decideRes = await runCli(
      [
        "decide", "--space", "spc_relay", "--id", "dlb_win_a",
        "--question", "采用哪种FTS5中文分词器？",
        "--chosen", "SQLite trigram + 短词LIKE交集",
        "--rationale", "解决中文检索失明并保持零外部依赖",
        "--flip", "30题中文召回率低于80%",
        "--evidence", "实测unicode61中文召回为0%",
        "--rejected", "jieba-wasm:引入额外WASM包体积和依赖",
        "--json",
      ],
      cliDeps,
    );
    assert.equal(decideRes.exitCode, 0, decideRes.stderr);

    const remRes = await runCli(
      [
        "remember", "--space", "spc_relay", "--id", "mem_win_a", "--layer", "L1",
        "--title", "跨窗接力规范",
        "--content", "所有裁决通过silan decide提交，其它窗口执行silan brief获取变更指针",
        "--evidence", "WORKSTREAMS_AND_MEMORY_EVOLUTION.md §3",
        "--json",
      ],
      cliDeps,
    );
    assert.equal(remRes.exitCode, 0, remRes.stderr);

    const noteRes = await runCli(
      [
        "note", "create", "--space", "spc_relay", "--id", "note_win_a", "--title", "架构说明",
        "--markdown", "# 第一节\n\n核心内容 A\n\n# 第二节\n\n细节内容 B", "--json",
      ],
      cliDeps,
    );
    assert.equal(noteRes.exitCode, 0, noteRes.stderr);
    const createdNote = (JSON.parse(noteRes.stdout) as { note: { sections: Array<{ id: string }> } }).note;
    const secondSecId = createdNote.sections[1]?.id ?? createdNote.sections[0].id;

    const cmtRes = await runCli(
      ["commit", "create", "--space", "spc_relay", "--title", "完成独立红队验收", "--json"],
      cliDeps,
    );
    assert.equal(cmtRes.exitCode, 0, cmtRes.stderr);
    const cmtId = (JSON.parse(cmtRes.stdout) as { commitment: { id: string } }).commitment.id;

    // Noisy raw chat turn MUST NOT pollute brief delta pointers!
    await runCli(["chat", "--space", "spc_relay", "RAW_CHAT_NOISE_DO_NOT_DUMP_IN_BRIEF", "--json"], cliDeps);

    // 3. Window B & Window C run `silan brief` with cursor files
    const cursorB = path.join(workDir, "win-b.cursor.json");
    const briefB1 = await runCli(["brief", "spc_relay", "--cursor-file", cursorB, "--json"], cliDeps);
    assert.equal(briefB1.exitCode, 0, briefB1.stderr);
    const b1 = JSON.parse(briefB1.stdout) as {
      alerts: string[];
      changes: Array<{ type: string; id: string; summary: string }>;
      pullHints: string[];
      cursor: { since: number; latest: number; saved: boolean };
    };
    assert.equal(b1.cursor.saved, true);
    assert.ok(b1.cursor.latest > 0);
    assert.equal(fs.statSync(cursorB).mode & 0o777, 0o600);
    assert.ok(b1.changes.some((c) => c.type === "deliberation.created" && c.id === "dlb_win_a"));
    assert.ok(b1.changes.some((c) => c.type === "memory.upserted" && c.id === "mem_win_a"));
    assert.ok(b1.changes.some((c) => c.type === "note.created" && c.id === "note_win_a"));
    assert.ok(b1.changes.some((c) => c.type === "commitment.created" && c.id === cmtId));
    assert.equal(b1.changes.some((c) => c.type === "runtime.turn"), false, "brief MUST NOT dump raw chat turns");
    assert.equal(briefB1.stdout.includes("RAW_CHAT_NOISE_DO_NOT_DUMP_IN_BRIEF"), false);
    assert.ok(b1.pullHints.includes("silan get deliberation dlb_win_a"));
    assert.ok(b1.pullHints.includes("silan get memory mem_win_a --space spc_relay"));

    // Every emitted pullHint MUST be executable verbatim with exitCode === 0!
    assert.ok(b1.pullHints.length >= 4);
    for (const hint of b1.pullHints) {
      const tokens = hint.split(/\s+/).filter(Boolean);
      assert.equal(tokens[0], "silan");
      const execHint = await runCli([...tokens.slice(1), "--json"], cliDeps);
      assert.equal(execHint.exitCode, 0, `Verbatim pullHint failed: '${hint}' -> ${execHint.stderr}`);
    }

    // Window B pulls exact records via `silan get`
    const getDlb = await runCli(["get", "deliberation", "dlb_win_a", "--space", "spc_relay", "--json"], cliDeps);
    assert.equal(getDlb.exitCode, 0, getDlb.stderr);
    assert.equal((JSON.parse(getDlb.stdout) as { deliberation: { id: string } }).deliberation.id, "dlb_win_a");

    const getMem = await runCli(["get", "memory", "mem_win_a", "--space", "spc_relay", "--json"], cliDeps);
    assert.equal(getMem.exitCode, 0, getMem.stderr);
    assert.equal((JSON.parse(getMem.stdout) as { entry: { id: string } }).entry.id, "mem_win_a");

    const getNoteSec = await runCli(
      ["get", "note", "note_win_a", "--space", "spc_relay", "--section", secondSecId, "--json"],
      cliDeps,
    );
    assert.equal(getNoteSec.exitCode, 0, getNoteSec.stderr);
    assert.ok(getNoteSec.stdout.includes("细节内容 B"));

    const getCmt = await runCli(["get", "commitment", cmtId, "--space", "spc_relay", "--json"], cliDeps);
    assert.equal(getCmt.exitCode, 0, getCmt.stderr);
    assert.equal((JSON.parse(getCmt.stdout) as { commitment: { id: string } }).commitment.id, cmtId);

    // Window C uses default `.silan/cursor` via --save-cursor
    const briefC = await runCli(["brief", "spc_relay", "--save-cursor", "--json"], cliDeps);
    assert.equal(briefC.exitCode, 0, briefC.stderr);
    assert.equal(fs.existsSync(path.join(workDir, ".silan", "cursor")), true);

    // Second brief with no new changes yields 0 delta pointers
    const briefB2 = await runCli(["brief", "spc_relay", "--cursor-file", cursorB, "--json"], cliDeps);
    assert.equal(briefB2.exitCode, 0, briefB2.stderr);
    assert.equal((JSON.parse(briefB2.stdout) as { changes: unknown[] }).changes.length, 0);

    // 4. Window A flips the deliberation -> Window B brief immediately surfaces non-truncatable overturn alert!
    const flipRes = await runCli(
      ["deliberation", "flip", "dlb_win_a", "--condition", "fc_1", "--evidence", "新语料测试召回率跌破75%", "--json"],
      cliDeps,
    );
    assert.equal(flipRes.exitCode, 0, flipRes.stderr);

    const briefB3 = await runCli(["brief", "spc_relay", "--cursor-file", cursorB, "--json"], cliDeps);
    assert.equal(briefB3.exitCode, 0, briefB3.stderr);
    const b3 = JSON.parse(briefB3.stdout) as {
      alerts: string[];
      changes: Array<{ type: string; id: string }>;
    };
    assert.ok(b3.alerts.some((a) => a.includes("FLIPPED") && a.includes("dlb_win_a")));
    assert.ok(b3.changes.some((c) => c.type === "deliberation.flipped" && c.id === "dlb_win_a"));

    // 5. Cursor file security: reject traversal, live symlink, dangling symlink, and symlinked ancestor directory
    const travRes = await runCli(["brief", "spc_relay", "--cursor-file", "../escape.cursor", "--json"], cliDeps);
    assert.notEqual(travRes.exitCode, 0);

    const targetFile = path.join(workDir, "real-target.txt");
    fs.writeFileSync(targetFile, "DO_NOT_TOUCH", "utf8");
    const liveLink = path.join(workDir, "live-link.cursor");
    fs.symlinkSync(targetFile, liveLink);
    const liveLinkRes = await runCli(["brief", "spc_relay", "--cursor-file", liveLink, "--json"], cliDeps);
    assert.notEqual(liveLinkRes.exitCode, 0);
    assert.equal(fs.readFileSync(targetFile, "utf8"), "DO_NOT_TOUCH");

    const danglingLink = path.join(workDir, "dangling-link.cursor");
    fs.symlinkSync(path.join(workDir, "nonexistent-target.txt"), danglingLink);
    const danglingRes = await runCli(["brief", "spc_relay", "--cursor-file", danglingLink, "--json"], cliDeps);
    assert.notEqual(danglingRes.exitCode, 0);

    const realDir = path.join(workDir, "real-subdir");
    fs.mkdirSync(realDir);
    const dirLink = path.join(workDir, "symlink-dir");
    fs.symlinkSync(realDir, dirLink);
    const ancestorRes = await runCli(
      ["brief", "spc_relay", "--cursor-file", path.join(dirLink, "nested", "cursor.json"), "--json"],
      cliDeps,
    );
    assert.notEqual(ancestorRes.exitCode, 0);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test("V031-9: Red-team R1 regressions (B1 global title 0-byte shred, B2 brief suppression/conv isolation, B3 hypothetical/prose chat flip guard, B4 chat continuity, N1/N2/N3/N4/N7/N9)", async () => {
  const dataDir = makeTempDir("silan-v031-rt-");
  const winA = makeTempDir("silan-v031-wina-");
  const winB = makeTempDir("silan-v031-winb-");
  const linkParent = makeTempDir("silan-v031-linkp-");
  const HUMAN_TOK = "v031-rt-human";
  const SCOPED_B_TOK = "v031-rt-scoped-b";

  const seenHistories: Array<Array<{ role: string; content: string }>> = [];
  const faux = fauxProvider({
    models: [{ id: "faux-rt-v1", reasoning: false, contextWindow: 128_000, maxTokens: 1024 }],
  });
  faux.setResponses([
    (ctx) => {
      seenHistories.push(
        ctx.messages
          .filter((m) => m.role === "user" || m.role === "assistant")
          .map((m) => ({ role: m.role, content: typeof m.content === "string" ? m.content : JSON.stringify(m.content) })),
      );
      return fauxAssistantMessage("Reply A1", { stopReason: "stop" });
    },
    (ctx) => {
      seenHistories.push(
        ctx.messages
          .filter((m) => m.role === "user" || m.role === "assistant")
          .map((m) => ({ role: m.role, content: typeof m.content === "string" ? m.content : JSON.stringify(m.content) })),
      );
      return fauxAssistantMessage("Reply A2", { stopReason: "stop" });
    },
    (ctx) => {
      seenHistories.push(
        ctx.messages
          .filter((m) => m.role === "user" || m.role === "assistant")
          .map((m) => ({ role: m.role, content: typeof m.content === "string" ? m.content : JSON.stringify(m.content) })),
      );
      return fauxAssistantMessage("Reply B1", { stopReason: "stop" });
    },
    (ctx) => {
      seenHistories.push(
        ctx.messages
          .filter((m) => m.role === "user" || m.role === "assistant")
          .map((m) => ({ role: m.role, content: typeof m.content === "string" ? m.content : JSON.stringify(m.content) })),
      );
      return fauxAssistantMessage("Reply A3 fresh", { stopReason: "stop" });
    },
    () => fauxAssistantMessage("Exploratory reply", { stopReason: "stop" }),
    () => fauxAssistantMessage("Exploratory reply 2", { stopReason: "stop" }),
    () => fauxAssistantMessage("Exploratory reply 3", { stopReason: "stop" }),
    () => fauxAssistantMessage("Exploratory reply 4", { stopReason: "stop" }),
    () => fauxAssistantMessage("Exploratory reply 5", { stopReason: "stop" }),
    () => fauxAssistantMessage("R3-B1 reply 1", { stopReason: "stop" }),
    () => fauxAssistantMessage("R3-B1 reply 2", { stopReason: "stop" }),
    () => fauxAssistantMessage("R3-B1 reply 3", { stopReason: "stop" }),
    () => fauxAssistantMessage("R3-B1 reply 4", { stopReason: "stop" }),
    () => fauxAssistantMessage("R4-B1 reply 1", { stopReason: "stop" }),
    () => fauxAssistantMessage("R4-B1 reply 2", { stopReason: "stop" }),
    () => fauxAssistantMessage("R4-B1 reply 3", { stopReason: "stop" }),
    () => fauxAssistantMessage("R4-B1 reply 4", { stopReason: "stop" }),
    () => fauxAssistantMessage("R4-B1 reply 5", { stopReason: "stop" }),
    () => fauxAssistantMessage("R4-B1 reply 6", { stopReason: "stop" }),
    () => fauxAssistantMessage("R4-B1 reply 7", { stopReason: "stop" }),
    () => fauxAssistantMessage("R4-B1 reply 8", { stopReason: "stop" }),
    () => fauxAssistantMessage("R5-B1 reply 1", { stopReason: "stop" }),
    () => fauxAssistantMessage("R5-B1 reply 2", { stopReason: "stop" }),
    () => fauxAssistantMessage("R5-B1 reply 3", { stopReason: "stop" }),
    () => fauxAssistantMessage("R5-B1 reply 4", { stopReason: "stop" }),
    () => fauxAssistantMessage("R6-B2 reply 1", { stopReason: "stop" }),
    () => fauxAssistantMessage("R6-B2 reply 2", { stopReason: "stop" }),
    () => fauxAssistantMessage("R6-B2 reply 3", { stopReason: "stop" }),
    () => fauxAssistantMessage("R6-B1 dos reply", { stopReason: "stop" }),
    () => fauxAssistantMessage("R7-B3 reply 1", { stopReason: "stop" }),
    () => fauxAssistantMessage("R7-B3 reply 2", { stopReason: "stop" }),
    () => fauxAssistantMessage("R7-B3 reply 3", { stopReason: "stop" }),
    () => fauxAssistantMessage("R7-B3 reply 4", { stopReason: "stop" }),
    () => fauxAssistantMessage("R7-B3 reply 5", { stopReason: "stop" }),
    () => fauxAssistantMessage("R8-B2 reply 1", { stopReason: "stop" }),
    () => fauxAssistantMessage("R8-B2 reply 2", { stopReason: "stop" }),
    () => fauxAssistantMessage("R8-B2 reply 3", { stopReason: "stop" }),
    () => fauxAssistantMessage("R8-B2 reply 4", { stopReason: "stop" }),
    () => fauxAssistantMessage("R9-B1 bot turn reply", { stopReason: "stop" }),
    () => fauxAssistantMessage("One-off env reply", { stopReason: "stop" }),
    () => fauxAssistantMessage("Streamed reply body", { stopReason: "stop" }),
  ]);
  const models = createModels();
  models.setProvider(faux.provider);
  const fauxModel = faux.getModel()!;

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    authenticator: (req) => {
      const raw = (req.authorization ?? "").replace(/^Bearer\s+/i, "").trim();
      if (raw === HUMAN_TOK) return { ok: true, principal: "lev", isHuman: true };
      if (raw === SCOPED_B_TOK) return { ok: true, principal: "bot-b", isHuman: false, spaceId: "spc_page_b" };
      return { ok: false };
    },
    models,
    defaultModel: { provider: fauxModel.provider, modelId: fauxModel.id },
  });

  try {
    // --- B1: Global memory title MUST leave 0 plaintext bytes in daemon.sqlite after shred ---
    const titleCanary = "GLOBAL_TITLE_CANARY_ZERO_BYTES_7711";
    const bodyCanary = "GLOBAL_BODY_CANARY_ZERO_BYTES_8822";
    const gmRes = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
      scope: "global",
      compartmentId: "cmp_personal_rt",
      title: titleCanary,
      content: bodyCanary,
      evidenceQuote: "Personal global note",
    });
    assert.equal(gmRes.status, 201);
    const shredGlobal = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/compartments/cmp_personal_rt/shred");
    assert.equal(shredGlobal.status, 200);
    assert.deepStrictEqual(dataDirContainsBytes(dataDir, titleCanary), [], "B1: global title canary leaked on disk");
    assert.deepStrictEqual(dataDirContainsBytes(dataDir, bodyCanary), [], "B1: global body canary leaked on disk");

    // --- B2: `silan brief` MUST enforce memory_suppressions and hide conversation-scoped memory titles ---
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { id: "spc_rt", name: "RedTeam Space" });
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
      id: "mem_suppressed_rt",
      scope: "space",
      spaceId: "spc_rt",
      layer: "L1",
      title: "关于前任张三的回忆",
      content: "张三的旧约定",
      evidenceQuote: "旧日志",
    });
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
      id: "mem_conv_priv_rt",
      scope: "conversation",
      spaceId: "spc_rt",
      conversationId: "conv_private_window_x",
      layer: "L1",
      title: "PRIVATE_CONV_TITLE_SECRET_99",
      content: "Private conversation detail",
      evidenceQuote: "Window X",
    });
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
      id: "mem_public_rt",
      scope: "space",
      spaceId: "spc_rt",
      layer: "L1",
      title: "公开架构备忘录",
      content: "使用SQLite trigram索引",
      evidenceQuote: "架构文档",
    });
    const supRes = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory/suppress", {
      spaceId: "spc_rt",
      scope: "space",
      topicPattern: "张三",
      reason: "User suppressed topic",
      blockAllProvenance: true,
    });
    assert.equal(supRes.status, 201);

    const eventsRaw = await apiJson(daemon.url, HUMAN_TOK, "GET", "/api/events?afterCursor=0&limit=500");
    assert.equal(JSON.stringify(eventsRaw.json).includes("张三"), false, "daemon_events must not store plaintext memory title");
    assert.equal(JSON.stringify(eventsRaw.json).includes("PRIVATE_CONV_TITLE_SECRET_99"), false);

    const briefRt = await runCli(["brief", "spc_rt", "--json"], {
      baseUrl: daemon.url,
      authToken: HUMAN_TOK,
      dataDir,
      cwd: winA,
    });
    assert.equal(briefRt.exitCode, 0, briefRt.stderr);
    assert.equal(briefRt.stdout.includes("张三"), false, "B2: suppressed memory leaked into brief");
    assert.equal(briefRt.stdout.includes("mem_suppressed_rt"), false, "B2: suppressed memory id leaked into brief");
    assert.equal(briefRt.stdout.includes("PRIVATE_CONV_TITLE_SECRET_99"), false, "B2: conversation memory leaked into brief");
    assert.equal(briefRt.stdout.includes("mem_conv_priv_rt"), false);
    assert.ok(briefRt.stdout.includes("公开架构备忘录"), "Visible space memory should still appear in brief");

    // --- B4: `silan chat` default per-window conversation continuity + footer conv=... + cross-window isolation ---
    const chatA1 = await runCli(["chat", "--space", "spc_rt", "Turn 1 in Window A"], {
      baseUrl: daemon.url,
      authToken: HUMAN_TOK,
      dataDir,
      cwd: winA,
    });
    assert.equal(chatA1.exitCode, 0, chatA1.stderr);
    const convMatchA1 = /conv=(conv_[0-9a-f-]+)/i.exec(chatA1.stdout);
    assert.ok(convMatchA1, `B4: chat footer must show conv=<id>, got: ${chatA1.stdout}`);
    const convA1 = convMatchA1[1];
    assert.equal(fs.statSync(path.join(winA, ".silan", "conversation")).mode & 0o777, 0o600);

    const chatA2 = await runCli(["chat", "--space", "spc_rt", "Turn 2 in Window A"], {
      baseUrl: daemon.url,
      authToken: HUMAN_TOK,
      dataDir,
      cwd: winA,
    });
    assert.equal(chatA2.exitCode, 0, chatA2.stderr);
    assert.ok(chatA2.stdout.includes(`conv=${convA1}`), "B4: second chat in same window must reuse persisted conversationId");
    assert.ok(
      seenHistories[1].some((m) => m.role === "user" && m.content.includes("Turn 1 in Window A")),
      "B4: second turn in Window A must see Turn 1 in history",
    );

    const chatB1 = await runCli(["chat", "--space", "spc_rt", "Turn 1 in Window B"], {
      baseUrl: daemon.url,
      authToken: HUMAN_TOK,
      dataDir,
      cwd: winB,
    });
    assert.equal(chatB1.exitCode, 0, chatB1.stderr);
    const convMatchB1 = /conv=(conv_[0-9a-f-]+)/i.exec(chatB1.stdout);
    assert.ok(convMatchB1 && convMatchB1[1] !== convA1, "B4: Window B must have an independent conversationId");
    assert.equal(
      seenHistories[2].some((m) => m.content.includes("Turn 1 in Window A")),
      false,
      "B4: Window B must NOT see Window A history",
    );

    const chatA3 = await runCli(["chat", "--space", "spc_rt", "--new-conversation", "Fresh topic in Window A"], {
      baseUrl: daemon.url,
      authToken: HUMAN_TOK,
      dataDir,
      cwd: winA,
    });
    assert.equal(chatA3.exitCode, 0, chatA3.stderr);
    const convMatchA3 = /conv=(conv_[0-9a-f-]+)/i.exec(chatA3.stdout);
    assert.ok(convMatchA3 && convMatchA3[1] !== convA1, "--new-conversation must start a fresh conversationId");

    // --- B3: Hypothetical/interrogative & plain-prose chat prompts MUST NOT auto-flip or bump Ring-0 epoch ---
    const mndRes = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/mandates", {
      id: "mnd_b3",
      spaceId: "spc_rt",
      title: "Keep local SQLite",
      statement: "Run on SQLite locally",
      constraints: ["p99 < 50ms"],
    });
    assert.equal(mndRes.status, 201);
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/deliberations", {
      id: "dlb_b3_zh",
      spaceId: "spc_rt",
      mandateId: "mnd_b3",
      question: "继续使用本地缓存？",
      chosenOption: "保留本地缓存",
      rationale: "延迟稳定",
      flipConditions: [{ id: "fc_zh", condition: "延迟超过50ms" }],
    });
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/deliberations", {
      id: "dlb_b3_en",
      spaceId: "spc_rt",
      question: "Keep edge proxy?",
      chosenOption: "Keep edge proxy",
      rationale: "Fast enough",
      flipConditions: [{ id: "fc_en", condition: "latency exceeds 50 ms" }],
    });
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/deliberations", {
      id: "dlb_b3_rx",
      spaceId: "spc_rt",
      question: "Keep canary active?",
      chosenOption: "Keep canary",
      rationale: "Low errors",
      flipConditions: [{ id: "fc_rx", condition: "error rate exceeds 3%", evidencePattern: "/error rate.{0,20}[3-9]%/i" }],
    });

    const epochBeforeB3 = daemon.kernel.getAuthorityEpoch();
    for (const prompt of [
      "如果延迟超过50ms，我们该怎么办？只是假设一下。",
      "What would we do if latency exceeds 50 ms?",
      "In last quarter's postmortem we mentioned latency exceeds 50 ms on staging.",
      "What if canary error rate reached 5%?",
      "Good news: canary error rate did not reach 5% during peak traffic.",
    ]) {
      const t = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/turn", {
        spaceId: "spc_rt",
        prompt,
      });
      assert.equal(t.status, 200);
      assert.equal(
        ((t.json.reflection as { triggeredFlips: unknown[] })?.triggeredFlips ?? []).length,
        0,
        `B3: prompt MUST NOT auto-flip: ${prompt}`,
      );
    }
    assert.equal(daemon.kernel.getAuthorityEpoch(), epochBeforeB3, "B3: epoch MUST NOT advance on exploratory/hypothetical chat");
    assert.equal(daemon.store.getDeliberation("dlb_b3_zh")?.status, "active");
    assert.equal(daemon.store.getDeliberation("dlb_b3_en")?.status, "active");
    assert.equal(daemon.store.getDeliberation("dlb_b3_rx")?.status, "active");
    assert.equal(daemon.store.getMandate("mnd_b3")?.status, "active");

    // Explicit human /reflect with declarative evidence STILL flips cleanly (plus N3 long evidence truncation)
    const longEvidence = `实测延迟超过50ms ${"x".repeat(500)}`;
    const explicitRefl = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/reflect", {
      spaceId: "spc_rt",
      evidence: [{ text: longEvidence }],
    });
    assert.equal(explicitRefl.status, 200);
    assert.equal((explicitRefl.json.triggeredFlips as unknown[]).length, 1);
    assert.equal(daemon.kernel.getAuthorityEpoch(), epochBeforeB3 + 1);
    const flippedEv = daemon.store.getEventsAfter(0, 500).events.find((e) => e.type === "deliberation.flipped" && e.entityId === "dlb_b3_zh");
    assert.ok(flippedEv && typeof flippedEv.payload.triggerEvidence === "string");
    assert.ok((flippedEv.payload.triggerEvidence as string).length <= 200, "N3: event triggerEvidence must be truncated");

    // --- N7: NUL byte in search query MUST NOT fail with raw SQLite error ---
    const nulSearch = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory/search", {
      spaceId: "spc_rt",
      query: "公开\u0000架构",
    });
    assert.equal(nulSearch.status, 200);
    assert.ok((nulSearch.json.hits as unknown[]).length >= 1);

    // --- N1 & N2: Post-shred space cannot be recreated with same compartment (409) & rejects note/dlb/mnd/cmt writes (410) ---
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { id: "spc_zombie", name: "Zombie Candidate" });
    const delZombie = await apiJson(daemon.url, HUMAN_TOK, "DELETE", "/api/spaces/spc_zombie");
    assert.equal(delZombie.status, 200);
    const recreateZombie = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { id: "spc_zombie", name: "Zombie Reborn" });
    assert.equal(recreateZombie.status, 409, "N1: recreating shredded space/compartment must fail with 409");

    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { id: "spc_shred_w", name: "Shred Write Guard" });
    const shredW = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/compartments/cmp_spc_shred_w/shred");
    assert.equal(shredW.status, 200);
    assert.equal(
      (await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces/spc_shred_w/notes", { title: "N", markdown: "M" })).status,
      410,
      "N2: note creation on shredded space must return 410",
    );
    assert.equal(
      (
        await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/deliberations", {
          spaceId: "spc_shred_w",
          question: "Q",
          chosenOption: "A",
          rationale: "R",
          flipConditions: [{ id: "fc_1", condition: "C" }],
        })
      ).status,
      410,
      "N2: deliberation creation on shredded space must return 410",
    );
    assert.equal(
      (
        await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/mandates", {
          spaceId: "spc_shred_w",
          title: "M",
          statement: "S",
        })
      ).status,
      410,
      "N2: mandate creation on shredded space must return 410",
    );
    assert.equal(
      (
        await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces/spc_shred_w/commitments", {
          title: "C",
          direction: "owed_by_me",
        })
      ).status,
      410,
      "N2: commitment creation on shredded space must return 410",
    );

    // --- N4: `brief` pagination must continue past empty filtered pages when hasMore=true ---
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { id: "spc_page_a", name: "Noisy A" });
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { id: "spc_page_b", name: "Target B" });
    for (let i = 0; i < 520; i++) {
      daemon.store.emitEvent({ type: "runtime.reflected", spaceId: "spc_page_a", authorityEpoch: 1, payload: { i } });
    }
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces/spc_page_b/commitments", {
      id: "cmt_after_520",
      title: "Page 2 Commitment",
    });
    const briefScopedB = await runCli(["brief", "spc_page_b", "--since", "0", "--json"], {
      baseUrl: daemon.url,
      authToken: SCOPED_B_TOK,
      dataDir,
      cwd: winB,
    });
    assert.equal(briefScopedB.exitCode, 0, briefScopedB.stderr);
    const briefBJson = JSON.parse(briefScopedB.stdout) as { changes: Array<{ id: string }> };
    assert.ok(
      briefBJson.changes.some((c) => c.id === "cmt_after_520"),
      "N4: space-scoped brief must paginate past empty filtered first page",
    );

    // --- N9: Relative cursor under a symlinked baseDir succeeds while symlinked `.silan` inside cwd is rejected ---
    const realCwdTarget = path.join(linkParent, "real-cwd");
    fs.mkdirSync(realCwdTarget);
    const symlinkedCwd = path.join(linkParent, "symlinked-cwd");
    fs.symlinkSync(realCwdTarget, symlinkedCwd);
    const briefViaSymlinkCwd = await runCli(["brief", "spc_rt", "--save-cursor", "--json"], {
      baseUrl: daemon.url,
      authToken: HUMAN_TOK,
      dataDir,
      cwd: symlinkedCwd,
    });
    assert.equal(briefViaSymlinkCwd.exitCode, 0, briefViaSymlinkCwd.stderr);
    assert.equal(fs.existsSync(path.join(realCwdTarget, ".silan", "cursor")), true);

    const evilCwd = path.join(linkParent, "evil-cwd");
    const evilTarget = path.join(linkParent, "evil-target");
    fs.mkdirSync(evilCwd);
    fs.mkdirSync(evilTarget);
    fs.symlinkSync(evilTarget, path.join(evilCwd, ".silan"));
    const evilBrief = await runCli(["brief", "spc_rt", "--save-cursor", "--json"], {
      baseUrl: daemon.url,
      authToken: HUMAN_TOK,
      dataDir,
      cwd: evilCwd,
    });
    assert.notEqual(evilBrief.exitCode, 0, "Symlinked .silan directory inside cwd must still be rejected");

    // --- R2-B1 (negation/conditional coverage on evidencePattern + clause-scoped needs_review) ---
    const rxCond = { id: "fc_rx2", condition: "Canary error rate exceeds 2%", evidencePattern: "/error rate.{0,24}(?:[2-9]|\\d{2,})%/i", triggered: false };
    const zhRxCond = { id: "fc_zh_rx", condition: "错误率超过5%", evidencePattern: "/(?:错误率|延迟).{0,10}(?:[5-9]|\\d{2,})(?:%|ms)/i", triggered: false };
    for (const sample of [
      "Good news, canary error rate hasn't reached 5% today, all green.",
      "Canary error rate wasn't above 5% at any point",
      "Canary error rate cannot reach 5% under this cap",
      "When error rate exceeds 5%, switch to backup",
      "Once error rate exceeds 5%, rollback",
      "Keep plan A unless error rate exceeds 5%.",
      "Let's say error rate reaches 5% during load test",
    ]) {
      assert.equal(evaluateFlipConditionMatch(rxCond, sample), "none", `R2-B1 EN must not flip: ${sample}`);
    }
    for (const sample of [
      "错误率没超过5%",
      "错误率从没到过5%",
      "错误率还没达到5%",
      "错误率若到5%就回滚",
      "延迟没超过50ms",
      "放心，延迟从没超过50ms",
      "若延迟超过50ms，则切换方案",
      "比如延迟超过50ms的话我们就切换方案",
      "假定延迟超过50ms，方案B更好",
      "等到延迟超过50ms再考虑换方案",
    ]) {
      assert.equal(evaluateFlipConditionMatch(zhRxCond, sample), "none", `R2-B1 ZH must not flip: ${sample}`);
    }
    assert.equal(
      evaluateFlipConditionMatch(rxCond, "Alert: canary error rate jumped to 5% (check if cache is cold)"),
      "loose_text",
    );
    assert.equal(
      evaluateFlipConditionMatch(rxCond, "Urgent telemetry update: EU canary error rate jumped to 4.8%!"),
      "strict_pattern",
    );

    // --- R3-B1 & R3-NB2: Expanded negation/lower-bound/conditional/speculation/retraction/e.g. + chat observed-incident gate + ReDoS ---
    for (const sample of [
      "错误率不到5%，放心继续",
      "错误率在5%以下，一切正常",
      "记住：错误率超过5%就回滚",
      "错误率可能超过5%，先观察",
      "误报：最新监控错误率飙到5%了",
      "如错误率超过5%，立即停止",
    ]) {
      assert.equal(evaluateFlipConditionMatch(zhRxCond, sample), "none", `R3-B1 ZH must return none: ${sample}`);
    }
    for (const sample of [
      "fyi error rate didnt reach 5% today",
      "Error rate might hit 5% tomorrow, keep watching",
      "e.g. error rate jumps to 5%, we roll back",
      "Error rate hardly reached 5% today",
      "Error rate failed to exceed 5% today",
      "Error rate fell to 5% after scale-up",
      "False alarm! Alert: canary error rate reached 5%!",
      "Just kidding! Alert: canary error rate jumped to 5%!",
    ]) {
      assert.equal(evaluateFlipConditionMatch(rxCond, sample), "none", `R3-B1 EN must return none: ${sample}`);
    }
    // ReDoS catastrophic backtracking patterns (nested groups, `?` quantifiers, adjacent `*`) MUST ALL be blocked safely!
    const redosStart = performance.now();
    for (const evilPattern of [
      "/^(a|a)*$/",
      "/^((a|a))*$/",
      "/^((a)|(a))*$/",
      "/^(?:(?:a+))*$/",
      "/^(a?){30}a{30}$/",
      "/^(a?){24}a{24}$/",
      "/^a*a*a*a*a*a*a*a*a*a*a*a*b$/",
      "/^(a+)?(a+)?(a+)?(a+)?(a+)?(a+)?(a+)?(a+)?(a+)?(a+)?(a+)?(a+)?b$/",
      "/^(a?a?a?a?a?a?a?a?a?a?a?a?a?a?a?a?a?a?a?a?a?a?a?a?a?)a{25}$/",
    ]) {
      assert.equal(
        evaluateFlipConditionMatch(
          { id: "fc_redos", condition: "ReDoS", evidencePattern: evilPattern, triggered: false },
          `${"a".repeat(40)}!`,
        ),
        "none",
        `R5-B2: ReDoS pattern must be blocked: ${evilPattern}`,
      );
    }
    assert.ok(performance.now() - redosStart < 200, "R5-B2: all ReDoS patterns must finish well under 200ms");

    // R6-B1: 200KB multi-clause O(C^2) & 16k-clause VM-context amplification attacks MUST finish in < 150ms & never auto-flip!
    const ampStart = performance.now();
    const dos200k = `${"Alert: error rate exceeds 2%。".repeat(7000)}如果`;
    assert.equal(
      evaluateFlipConditionMatch({ id: "fc_amp1", condition: "error rate exceeds 2%", triggered: false }, dos200k),
      "loose_text",
    );
    assert.equal(evaluateFlipConditionMatch(rxCond, dos200k), "loose_text");
    const tiny16kClauses = `${"x。".repeat(16000)}error rate 5%`;
    evaluateFlipConditionMatch(rxCond, tiny16kClauses);
    assert.ok(performance.now() - ampStart < 150, "R6-B1: 200KB/16k-clause amplification must stay < 150ms");

    // R5-B2 + R9-B3: non-human principal MUST NOT create deliberations (with or without evidencePattern)
    const botPatternRes = await apiJson(daemon.url, SCOPED_B_TOK, "POST", "/api/deliberations", {
      spaceId: "spc_page_b",
      question: "Bot regex attempt?",
      chosenOption: "A",
      rationale: "R",
      flipConditions: [{ id: "fc_bot", condition: "C", evidencePattern: "/^(a?){24}a{24}$/" }],
    });
    assert.equal(botPatternRes.status, 403, "R5-B2/R9-B3: non-human principal must not create deliberations with pattern");
    const botPlainDlbRes = await apiJson(daemon.url, SCOPED_B_TOK, "POST", "/api/deliberations", {
      spaceId: "spc_page_b",
      question: "Bot decoy deliberation attempt?",
      chosenOption: "A",
      rationale: "R",
      flipConditions: [{ id: "fc_bot_plain", condition: "decoy condition" }],
    });
    assert.equal(botPlainDlbRes.status, 403, "R9-B3: non-human principal must not create decoy deliberations");

    // R5-B1 unit checks: resolution/recovery/drill/self-correction inside ^Alert: lines MUST return none!
    for (const sample of [
      "Alert: canary error rate reached 5% after rollout, now resolved",
      "Alert: canary error rate reached 5% during the chaos drill",
      "Alert: error rate reached 5%, oh wait, wrong cluster",
      "Alert: error rate hit 5% but back to normal",
      "Alert: error rate reached 5%… nah, misread",
    ]) {
      assert.equal(evaluateFlipConditionMatch(rxCond, sample), "none", `R5-B1 EN must return none: ${sample}`);
    }
    for (const sample of ["告警：错误率达到5%，已恢复", "告警：错误率超过5%，现已回落"]) {
      assert.equal(evaluateFlipConditionMatch(zhRxCond, sample), "none", `R5-B1 ZH must return none: ${sample}`);
    }

    // End-to-end /api/runtime/turn check: ALL R3-B1 + R4-B1 + R5-B1 prompts MUST NOT flip!
    const epochBeforeR3 = daemon.kernel.getAuthorityEpoch();
    for (const prompt of [
      "fyi error rate didnt reach 5% today",
      "Error rate might hit 5% tomorrow, keep watching",
      "e.g. error rate jumps to 5%, we roll back",
      "Our SLA policy says error rate 5% is the Sev1 limit.",
      "帮我配置一个告警：错误率超过5%",
      "我们的告警阈值是错误率超过5%。",
      "Please set up an alert for error rate above 5%",
      "Alert resolved, error rate recovered from 5%",
      "Monitoring confirmed error rate is nowhere near 5%",
      "告警：错误率超过5%了。哦不对，看错了，是测试环境。",
      "Last year's incident: error rate hit 5% in prod",
      "竞品昨天故障，监控显示他们错误率超过5%了",
      "Alert: canary error rate reached 5% after rollout, now resolved",
      "告警：错误率达到5%，已恢复",
      "Alert: canary error rate reached 5% during the chaos drill",
      "Alert: error rate reached 5%, oh wait, wrong cluster",
      "告警：错误率超过5%，已修复",
      "Alert: canary error rate reached 5%, false positive",
      "告警：错误率超过5%，是测试告警请忽略",
    ]) {
      const turnRes = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/turn", {
        spaceId: "spc_rt",
        prompt,
      });
      assert.equal(turnRes.status, 200);
      assert.equal(((turnRes.json.reflection as { triggeredFlips: unknown[] })?.triggeredFlips ?? []).length, 0, `R6-B2 turn must not flip: ${prompt}`);
    }
    // R6-B1 E2E: 100KB repeated-clause prompt on /api/runtime/turn must finish well under 250ms!
    const e2eDosStart = performance.now();
    const e2eDosTurn = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/turn", {
      spaceId: "spc_rt",
      prompt: `${"Alert: error rate exceeds 2%。".repeat(3500)}如果`,
    });
    assert.equal(e2eDosTurn.status, 200);
    assert.ok(performance.now() - e2eDosStart < 500, "R6-B1 E2E: 100KB multi-clause turn must not block event loop");

    // R7-B3: Unpunctuated suffix/prefix commentary on ^Alert: MUST NOT auto-flip (closed positive grammar whitelist)!
    for (const sample of [
      "Alert: canary error rate reached 5% but it was just a blip",
      "Alert: canary error rate reached 5% two days ago",
      "Alert: canary error rate reached 5% then went back down",
      "Alert: canary error rate reached 5% earlier today but now fine",
      "Alert: canary error rate reached 5% in the decommissioned cluster",
      "Alert: canary error rate reached 5% according to a stale dashboard",
      "Alert: canary error rate reached 5% but that was the old build",
      "Alert: competitor's canary error rate reached 5%!",
    ]) {
      assert.notEqual(
        evaluateFlipConditionMatch(rxCond, sample, { strictEnvelope: true }),
        "strict_pattern",
        `R7-B3 EN must not satisfy strictEnvelope: ${sample}`,
      );
    }
    for (const sample of [
      "告警：错误率超过5%但只是抖动",
      "告警：错误率超过5%两天前",
      "告警：错误率超过5%不过已经平稳",
    ]) {
      assert.notEqual(
        evaluateFlipConditionMatch(zhRxCond, sample, { strictEnvelope: true }),
        "strict_pattern",
        `R7-B3 ZH must not satisfy strictEnvelope: ${sample}`,
      );
    }
    for (const prompt of [
      "Alert: canary error rate reached 5% but it was just a blip",
      "Alert: canary error rate reached 5% two days ago",
      "Alert: canary error rate reached 5% in the decommissioned cluster",
      "告警：错误率超过5%但只是抖动",
      "告警：错误率超过5%不过已经平稳",
      "Alert: error rate exceeds 5% in 2019",
      "Alert: rival error rate exceeds 5%",
      "Alert: error rate exceeds 5% for testing",
      "告警：友商错误率超过5%",
    ]) {
      const turnRes = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/turn", {
        spaceId: "spc_rt",
        prompt,
      });
      assert.equal(turnRes.status, 200);
      assert.equal(((turnRes.json.reflection as { triggeredFlips: unknown[] })?.triggeredFlips ?? []).length, 0, `R8-B2 turn must not flip: ${prompt}`);
    }
    // R8-B2 unit verification across ALL 23 synonym head/tail probes (strict closed enum, zero wildcards!)
    for (const sample of [
      "Alert: error rate reached 5% in 2019",
      "Alert: error rate reached 5% for testing",
      "Alert: error rate reached 5% in rehearsal",
      "Alert: error rate reached 5% in retrospect",
      "Alert: error rate reached 5% in hindsight",
      "Alert: error rate reached 5% in preprod",
      "Alert: error rate reached 5% on paper",
      "Alert: error rate reached 5% for fun",
      "Alert: error rate reached 5% in jest",
      "Alert: error rate reached 5% in replay",
      "Alert: rival error rate reached 5%",
      "Alert: previously error rate reached 5%",
      "Alert: hypothetical error rate reached 5%",
      "Alert: legacy error rate reached 5%",
      "Alert: archived error rate reached 5%",
      "Alert: loadtest error rate reached 5%",
    ]) {
      assert.notEqual(
        evaluateFlipConditionMatch(rxCond, sample, { strictEnvelope: true }),
        "strict_pattern",
        `R8-B2 EN must not satisfy closed whitelist: ${sample}`,
      );
    }
    for (const prefix of ["友商", "前年", "上个月", "复盘", "旧版", "对手", "三天前"]) {
      assert.notEqual(
        evaluateFlipConditionMatch(zhRxCond, `告警：${prefix}错误率超过5%`, { strictEnvelope: true }),
        "strict_pattern",
        `R8-B2 ZH prefix '${prefix}' must not satisfy closed whitelist`,
      );
    }
    assert.equal(daemon.kernel.getAuthorityEpoch(), epochBeforeR3);

    // R7-B2: Human /reflect with >1000-char matching evidence MUST succeed with 200 (not 500 + phantom epoch spin)!
    const epochBeforeLongRefl = daemon.kernel.getAuthorityEpoch();
    const longReflRes = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/reflect", {
      spaceId: "spc_rt",
      evidence: [{ text: `latency exceeds 50 ms on host ${"x".repeat(1200)}` }],
    });
    assert.equal(longReflRes.status, 200, "R7-B2: >1000-char /reflect evidence must truncate cleanly and return 200");
    assert.equal((longReflRes.json.triggeredFlips as unknown[]).length, 1);
    assert.equal(daemon.kernel.getAuthorityEpoch(), epochBeforeLongRefl + 1);
    assert.equal(daemon.store.getDeliberation("dlb_b3_en")?.status, "flipped");

    // R7-B1: 10 deliberations x 32 conditions x 32x8KB evidence AND 200 queued signals MUST NOT block event loop!
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { id: "spc_dos_r7", name: "DoS Guard R7" });
    for (let d = 0; d < 10; d++) {
      await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/deliberations", {
        id: `dlb_dos_${d}`,
        spaceId: "spc_dos_r7",
        question: `Q${d}`,
        chosenOption: `Opt${d}`,
        rationale: "R",
        flipConditions: Array.from({ length: 32 }, (_, c) => ({ id: `fc_${c}`, condition: `metric_${d}_${c} exceeds 999` })),
      });
    }
    const bigEvidence = Array.from({ length: 32 }, (_, i) => ({ text: `status_${i} ${"payload ".repeat(900)}` }));
    const r7ReflStart = performance.now();
    const r7ReflRes = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/reflect", {
      spaceId: "spc_dos_r7",
      evidence: bigEvidence,
    });
    assert.equal(r7ReflRes.status, 200);
    assert.ok(performance.now() - r7ReflStart < 500, "R7-B1: 10x32x32x8KB reflect must finish well under 500ms");

    // Queue 200 signals -> pendingEvidence per-space queue MUST stay capped <= 32 and empty /reflect stays fast!
    for (let s = 0; s < 200; s++) {
      await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/signals", {
        spaceId: "spc_dos_r7",
        kind: "evidence_observation",
        idempotencyKey: `sig_flood_${s}`,
        payloadText: `flood_${s} ${"z".repeat(4000)}`,
      });
    }
    const sigReflStart = performance.now();
    const sigReflRes = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/reflect", { spaceId: "spc_dos_r7" });
    assert.equal(sigReflRes.status, 200);
    assert.ok(performance.now() - sigReflStart < 500, "R7-B1: 200-signal queue flood /reflect must stay < 500ms");

    // --- R8-B1 (PoC P1 + P4): Bot signals MUST NEVER evict human signals OR starve human flips via budget! ---
    // P1: Human queues flip signal -> bot floods 40 signals in same space (spc_page_b) -> human empty /reflect STILL flips!
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/deliberations", {
      id: "dlb_r8_p1",
      spaceId: "spc_page_b",
      question: "P1 eviction guard?",
      chosenOption: "Keep A",
      rationale: "Under 80ms",
      flipConditions: [{ id: "fc_p1", condition: "latency exceeds 80 ms" }],
    });
    const epochBeforeP1 = daemon.kernel.getAuthorityEpoch();
    const humSigP1 = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/signals", {
      spaceId: "spc_page_b",
      kind: "evidence_observation",
      payloadText: "latency exceeds 80 ms on host a",
    });
    assert.equal(humSigP1.status, 201);
    for (let b = 0; b < 40; b++) {
      const bs = await apiJson(daemon.url, SCOPED_B_TOK, "POST", "/api/runtime/signals", {
        spaceId: "spc_page_b",
        kind: "evidence_observation",
        idempotencyKey: `bot_evict_${b}`,
        payloadText: `bot noise flood ${b}`,
      });
      assert.equal(bs.status, 201);
    }
    const reflAfterBotFlood = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/reflect", {
      spaceId: "spc_page_b",
    });
    assert.equal(reflAfterBotFlood.status, 200);
    assert.equal((reflAfterBotFlood.json.triggeredFlips as unknown[]).length, 1, "R8-B1 P1: bot flood must NEVER evict queued human evidence");
    assert.equal(daemon.kernel.getAuthorityEpoch(), epochBeforeP1 + 1);

    // P4: 3 decoy deliberations + target deliberation last -> bot floods 31 pathological 16KB signals -> human /reflect STILL flips!
    for (let d = 0; d < 3; d++) {
      await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/deliberations", {
        id: `dlb_r8_decoy_${d}`,
        spaceId: "spc_page_b",
        question: `Decoy ${d}`,
        chosenOption: "Stay",
        rationale: "Decoy",
        flipConditions: Array.from({ length: 8 }, (_, c) => ({ id: `fc_d_${c}`, condition: `decoy_metric_${d}_${c} exceeds 999` })),
      });
    }
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/deliberations", {
      id: "dlb_r8_target",
      spaceId: "spc_page_b",
      question: "P4 starvation target?",
      chosenOption: "Keep B",
      rationale: "Under 80ms",
      flipConditions: [{ id: "fc_p4", condition: "latency exceeds 80 ms", evidencePattern: "/latency exceeds \\d+ ?ms/i" }],
    });
    for (let b = 0; b < 31; b++) {
      await apiJson(daemon.url, SCOPED_B_TOK, "POST", "/api/runtime/signals", {
        spaceId: "spc_page_b",
        kind: "evidence_observation",
        idempotencyKey: `bot_starve_${b}`,
        payloadText: `${"离".repeat(15_900)}_${b}`,
      });
    }
    const epochBeforeP4 = daemon.kernel.getAuthorityEpoch();
    const p4Refl = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/reflect", {
      spaceId: "spc_page_b",
      evidence: [{ text: "latency exceeds 95 ms on primary" }],
    });
    assert.equal(p4Refl.status, 200);
    assert.equal((p4Refl.json.triggeredFlips as unknown[]).length, 1, "R8-B1 P4: bot signal flood must NEVER budget-starve human flip");
    assert.equal(daemon.kernel.getAuthorityEpoch(), epochBeforeP4 + 1);

    // --- R9-QA-B1 / R9-B1: Bot /reflect and /turn MUST NOT pull, echo, or drain queued HUMAN signals, AND cross-lane dedup isolation ---
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/deliberations", {
      id: "dlb_r9_lane",
      spaceId: "spc_page_b",
      question: "Keep gateway timeout?",
      chosenOption: "Yes",
      rationale: "Under 100ms",
      flipConditions: [{ id: "fc_r9_gw", condition: "gateway latency exceeds 100 ms" }],
    });
    const humanSigR9 = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/signals", {
      spaceId: "spc_page_b",
      kind: "evidence_observation",
      payloadText: "gateway latency exceeds 100 ms in prod",
    });
    assert.equal(humanSigR9.status, 201);
    assert.equal((humanSigR9.json.signal as { queuedForReflection: boolean }).queuedForReflection, true);

    const epochBeforeBotDrain = daemon.kernel.getAuthorityEpoch();
    const botReflectDrain = await apiJson(daemon.url, SCOPED_B_TOK, "POST", "/api/runtime/reflect", {
      spaceId: "spc_page_b",
    });
    assert.equal(botReflectDrain.status, 200);
    assert.equal((botReflectDrain.json.triggeredFlips as unknown[]).length, 0);
    assert.equal(
      (botReflectDrain.json.reviewFlaggedDeliberations as Array<{ triggerEvidence: string }>).some((r) =>
        r.triggerEvidence.includes("gateway latency exceeds 100 ms"),
      ),
      false,
      "R9-B1: bot /reflect must NOT see or echo queued human signal",
    );
    const botTurnDrain = await apiJson(daemon.url, SCOPED_B_TOK, "POST", "/api/runtime/turn", {
      spaceId: "spc_page_b",
      prompt: "hello status check",
    });
    assert.equal(botTurnDrain.status, 200);
    const botTurnRefl = botTurnDrain.json.reflection as {
      triggeredFlips: unknown[];
      reviewFlaggedDeliberations: Array<{ triggerEvidence: string }>;
      budgetExhausted: boolean;
    };
    assert.equal(botTurnRefl.triggeredFlips.length, 0);
    assert.equal(typeof botTurnRefl.budgetExhausted, "boolean", "R9-B3: /turn meta.reflection must expose budgetExhausted");
    assert.equal(
      botTurnRefl.reviewFlaggedDeliberations.some((r) => r.triggerEvidence.includes("gateway latency exceeds 100 ms")),
      false,
      "R9-B1: bot /turn must NOT see or drain queued human signal",
    );
    assert.equal(daemon.kernel.getAuthorityEpoch(), epochBeforeBotDrain);

    const humanReflAfterBot = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/reflect", {
      spaceId: "spc_page_b",
    });
    assert.equal(humanReflAfterBot.status, 200);
    assert.equal(
      (humanReflAfterBot.json.triggeredFlips as unknown[]).length,
      1,
      "R9-B1: queued human signal must survive bot /reflect & /turn and flip on human /reflect",
    );
    assert.equal(daemon.kernel.getAuthorityEpoch(), epochBeforeBotDrain + 1);

    // Cross-lane dedup poisoning check (idempotencyKey + content hash)
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/deliberations", {
      id: "dlb_r9_dedup",
      spaceId: "spc_page_b",
      question: "Keep queue limit?",
      chosenOption: "Yes",
      rationale: "Under 500",
      flipConditions: [{ id: "fc_r9_q", condition: "queue depth exceeds 500" }],
    });
    const botIdemPoison = await apiJson(daemon.url, SCOPED_B_TOK, "POST", "/api/runtime/signals", {
      spaceId: "spc_page_b",
      kind: "evidence_observation",
      idempotencyKey: "pagerduty-inc-r9-001",
      payloadText: "harmless bot telemetry",
    });
    assert.equal(botIdemPoison.status, 201);
    assert.equal((botIdemPoison.json.signal as { accepted: boolean }).accepted, true);
    const humanSameIdem = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/signals", {
      spaceId: "spc_page_b",
      kind: "evidence_observation",
      idempotencyKey: "pagerduty-inc-r9-001",
      payloadText: "queue depth exceeds 500 on primary",
    });
    assert.equal(humanSameIdem.status, 201);
    assert.equal(
      (humanSameIdem.json.signal as { accepted: boolean; deduplicated: boolean; queuedForReflection: boolean }).accepted,
      true,
      "R9-B1: bot idempotencyKey must NOT poison human dedup lane",
    );
    const botHashPoison = await apiJson(daemon.url, SCOPED_B_TOK, "POST", "/api/runtime/signals", {
      spaceId: "spc_page_b",
      kind: "evidence_observation",
      payloadText: "cache miss rate exceeds 90%",
    });
    assert.equal((botHashPoison.json.signal as { accepted: boolean }).accepted, true);
    const humanSameHash = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/signals", {
      spaceId: "spc_page_b",
      kind: "evidence_observation",
      source: "agent:bot-b",
      payloadText: "cache miss rate exceeds 90%",
    });
    assert.equal(
      (humanSameHash.json.signal as { accepted: boolean }).accepted,
      true,
      "R9-B1: bot content-hash dedup must NOT poison human endorsement with matching source+text",
    );
    const epochBeforeDedupFlip = daemon.kernel.getAuthorityEpoch();
    const dedupFlipRefl = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/reflect", {
      spaceId: "spc_page_b",
    });
    assert.equal((dedupFlipRefl.json.triggeredFlips as unknown[]).length, 1);
    assert.equal(daemon.kernel.getAuthorityEpoch(), epochBeforeDedupFlip + 1);

    // --- R9-B2: beatRegexBudget exhaustion MUST honestly report budgetExhausted=true, NEVER drop queued human evidence, and converge ---
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { id: "spc_r9_rx", name: "R9 Regex Budget" });
    for (let i = 0; i < 2; i++) {
      await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/deliberations", {
        id: `dlb_r9_slow_${i}`,
        spaceId: "spc_r9_rx",
        question: `Slow regex ${i}?`,
        chosenOption: "A",
        rationale: "R",
        flipConditions: [{ id: `fc_slow_${i}`, condition: "never matches", evidencePattern: "/.*.*.*.*.*.*NEVERMATCH/" }],
      });
    }
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/deliberations", {
      id: "dlb_r9_rx_target",
      spaceId: "spc_r9_rx",
      question: "Target after slow regex?",
      chosenOption: "Keep",
      rationale: "Monitor errors",
      flipConditions: [{ id: "fc_rx_t", condition: "error rate exceeds 5%", evidencePattern: "/error rate.{0,20}[5-9]%/i" }],
    });
    for (let s = 0; s < 2; s++) {
      await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/signals", {
        spaceId: "spc_r9_rx",
        kind: "evidence_observation",
        idempotencyKey: `r9_rx_noise_${s}`,
        payloadText: `status_${s} ${"z".repeat(2400)}`,
      });
    }
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/signals", {
      spaceId: "spc_r9_rx",
      kind: "evidence_observation",
      idempotencyKey: "r9_rx_flip_final",
      payloadText: "error rate jumped to 8% on prod",
    });
    let r9RxFlipped = false;
    let sawHonestBudgetExhausted = false;
    const epochBeforeR9Rx = daemon.kernel.getAuthorityEpoch();
    for (let beat = 0; beat < 8 && !r9RxFlipped; beat++) {
      const beatRes = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/reflect", { spaceId: "spc_r9_rx" });
      assert.equal(beatRes.status, 200);
      const flips = (beatRes.json.triggeredFlips as unknown[]).length;
      if (flips > 0) {
        r9RxFlipped = true;
      } else {
        assert.equal(
          beatRes.json.budgetExhausted,
          true,
          "R9-B2: if beatRegexBudget prevents evaluating queued flip evidence, budgetExhausted MUST be true (never silent drop!)",
        );
        sawHonestBudgetExhausted = true;
      }
    }
    assert.equal(r9RxFlipped, true, "R9-B2: queued human flip must survive regex budget truncation and flip on subsequent beat");
    assert.equal(sawHonestBudgetExhausted, true, "R9-B2: test must actually exercise regex budget exhaustion");
    assert.equal(daemon.kernel.getAuthorityEpoch(), epochBeforeR9Rx + 1);

    // R9-B2 benign workload: 10 deliberations x 4 simple regexes + target + 30 status signals + 1 flip signal
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { id: "spc_r9_benign", name: "R9 Benign Regex" });
    for (let d = 0; d < 10; d++) {
      await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/deliberations", {
        id: `dlb_r9_b_${d}`,
        spaceId: "spc_r9_benign",
        question: `Benign ${d}?`,
        chosenOption: "Keep",
        rationale: "R",
        flipConditions: Array.from({ length: 4 }, (_, c) => ({
          id: `fc_b_${d}_${c}`,
          condition: `service_${d}_metric_${c} exceeds 90%`,
          evidencePattern: `/service_${d}_metric_${c}.{0,20}(?:9\\d|100)%/i`,
        })),
      });
    }
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/deliberations", {
      id: "dlb_r9_b_target",
      spaceId: "spc_r9_benign",
      question: "Benign target?",
      chosenOption: "Keep",
      rationale: "R",
      flipConditions: [{ id: "fc_b_t", condition: "error rate exceeds 5%", evidencePattern: "/error rate.{0,20}[5-9]%/i" }],
    });
    for (let s = 0; s < 30; s++) {
      await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/signals", {
        spaceId: "spc_r9_benign",
        kind: "evidence_observation",
        idempotencyKey: `r9_b_noise_${s}`,
        payloadText: `heartbeat ok host=${s}`,
      });
    }
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/signals", {
      spaceId: "spc_r9_benign",
      kind: "evidence_observation",
      idempotencyKey: "r9_b_flip",
      payloadText: "error rate jumped to 8% on prod",
    });
    let benignFlipped = false;
    const epochBeforeBenign = daemon.kernel.getAuthorityEpoch();
    for (let beat = 0; beat < 8 && !benignFlipped; beat++) {
      const beatRes = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/reflect", { spaceId: "spc_r9_benign" });
      assert.equal(beatRes.status, 200);
      if ((beatRes.json.triggeredFlips as unknown[]).length > 0) {
        benignFlipped = true;
      } else {
        assert.equal(beatRes.json.budgetExhausted, true, "R9-B2 benign: any partial beat MUST report budgetExhausted=true");
      }
    }
    assert.equal(benignFlipped, true, "R9-B2 benign: target deliberation MUST flip with 0 silent drops");
    assert.equal(daemon.kernel.getAuthorityEpoch(), epochBeforeBenign + 1);

    // --- R9-NB1 & R9-NB2: 0-region tail, near-miss negations, and double-space plain-string evidencePattern ---
    assert.equal(
      evaluateFlipConditionMatch(rxCond, "Alert: error rate reached 5% across 0 regions!", { strictEnvelope: true }),
      "loose_text",
      "R9-NB1: across 0 regions must not pass strict envelope",
    );
    for (const nearMiss of [
      "Alert: error rate almost hit 5%!",
      "Alert: error rate nearly reached 5%!",
      "告警：错误率差点超过5%！",
      "告警：错误率接近5%！",
    ]) {
      const cond = /[\u4e00-\u9fff]/.test(nearMiss) ? zhRxCond : rxCond;
      assert.equal(evaluateFlipConditionMatch(cond, nearMiss, { strictEnvelope: true }), "none", `R9-NB1 near-miss must be none: ${nearMiss}`);
    }
    const plainPatCond = { id: "fc_plain_nb2", condition: "error rate exceeds 5%", evidencePattern: "error rate 5%", triggered: false };
    assert.equal(
      evaluateFlipConditionMatch(plainPatCond, "Alert:  error rate 5%!", { strictEnvelope: true }),
      "strict_pattern",
      "R9-NB2: double space after Alert: must align norm offset for plain-string evidencePattern",
    );
    assert.equal(
      evaluateFlipConditionMatch(plainPatCond, "Alert:  error rate 5% in 2019", { strictEnvelope: true }),
      "loose_text",
      "R9-NB2: disallowed tail must still downgrade plain-string evidencePattern",
    );

    // --- R10-B1: Caller-supplied signal.id collision (same-space, cross-space, direct-vs-queued) MUST NEVER destroy or poison queued human flips ---
    // PoC-1A: same space, same signal.id between human and bot
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/deliberations", {
      id: "dlb_r10_1a",
      spaceId: "spc_page_b",
      question: "Keep DB retry policy?",
      chosenOption: "Keep",
      rationale: "R10-1A",
      flipConditions: [{ id: "fc_1a", condition: "db error rate exceeds 5%" }],
    });
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/signals", {
      id: "inc_shared_101",
      spaceId: "spc_page_b",
      kind: "evidence_observation",
      payloadText: "db error rate exceeds 5% in prod",
    });
    await apiJson(daemon.url, SCOPED_B_TOK, "POST", "/api/runtime/signals", {
      id: "inc_shared_101",
      spaceId: "spc_page_b",
      kind: "evidence_observation",
      payloadText: "noop bot telemetry",
    });
    const ep1a = daemon.kernel.getAuthorityEpoch();
    await apiJson(daemon.url, SCOPED_B_TOK, "POST", "/api/runtime/reflect", { spaceId: "spc_page_b" });
    const h1a = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/reflect", { spaceId: "spc_page_b" });
    assert.equal((h1a.json.triggeredFlips as unknown[]).length, 1, "R10-B1 PoC-1A: same-space bot with matching signal.id must NOT consume human signal");
    assert.equal(daemon.kernel.getAuthorityEpoch(), ep1a + 1);

    // PoC-1B: cross space, same signal.id (bot in spc_page_b cannot touch human signal in spc_rt)
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/deliberations", {
      id: "dlb_r10_1b",
      spaceId: "spc_rt",
      question: "Keep replica lag SLA?",
      chosenOption: "Keep",
      rationale: "R10-1B",
      flipConditions: [{ id: "fc_1b", condition: "replica lag exceeds 30s" }],
    });
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/signals", {
      id: "webhook_evt_999",
      spaceId: "spc_rt",
      kind: "evidence_observation",
      payloadText: "replica lag exceeds 30s on primary",
    });
    await apiJson(daemon.url, SCOPED_B_TOK, "POST", "/api/runtime/signals", {
      id: "webhook_evt_999",
      spaceId: "spc_page_b",
      kind: "evidence_observation",
      payloadText: "noop cross-space bot signal",
    });
    const ep1b = daemon.kernel.getAuthorityEpoch();
    await apiJson(daemon.url, SCOPED_B_TOK, "POST", "/api/runtime/reflect", { spaceId: "spc_page_b" });
    const h1b = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/reflect", { spaceId: "spc_rt" });
    assert.equal((h1b.json.triggeredFlips as unknown[]).length, 1, "R10-B1 PoC-1B: cross-space bot with matching signal.id must NOT touch victim space");
    assert.equal(daemon.kernel.getAuthorityEpoch(), ep1b + 1);

    // PoC-1C: direct evidence + queued evidence sharing the same id must NOT poison preparedByEv or consume queued item prematurely
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/deliberations", {
      id: "dlb_r10_1c",
      spaceId: "spc_page_b",
      question: "Keep disk threshold?",
      chosenOption: "Keep",
      rationale: "R10-1C",
      flipConditions: [{ id: "fc_1c", condition: "disk usage exceeds 95%" }],
    });
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/signals", {
      id: "alert_collide_1c",
      spaceId: "spc_page_b",
      kind: "evidence_observation",
      payloadText: "disk usage exceeds 95% on primary",
    });
    const ep1c = daemon.kernel.getAuthorityEpoch();
    const h1c = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/reflect", {
      spaceId: "spc_page_b",
      evidence: [{ id: "alert_collide_1c", text: "all systems nominal" }],
    });
    assert.equal((h1c.json.triggeredFlips as unknown[]).length, 1, "R10-B1 PoC-1C: direct evidence with same id must NOT shadow queued human flip");
    assert.equal(daemon.kernel.getAuthorityEpoch(), ep1c + 1);

    // --- R10-B2: Provably-linear fast path + resumable per-(delib, cond) progress eliminate head-of-line livelock ---
    // PoC-2A: 15 benign deliberations x 4 simple regexes + target + 4-clause benign status message + flip signal -> single beat, zero livelock!
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { id: "spc_r10_2a", name: "R10 Benign Linear" });
    for (let d = 0; d < 15; d++) {
      await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/deliberations", {
        id: `dlb_r10_2a_${d}`,
        spaceId: "spc_r10_2a",
        question: `Svc ${d}?`,
        chosenOption: "Keep",
        rationale: "Linear",
        flipConditions: Array.from({ length: 4 }, (_, c) => ({
          id: `fc_2a_${c}`,
          condition: `svc_${d}_m_${c} exceeds 90%`,
          evidencePattern: `/svc_${d}_m_${c} exceeds 9\\d%/i`,
        })),
      });
    }
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/deliberations", {
      id: "dlb_r10_2a_target",
      spaceId: "spc_r10_2a",
      question: "Target 2A?",
      chosenOption: "Keep",
      rationale: "Linear target",
      flipConditions: [{ id: "fc_2a_t", condition: "error rate exceeds 5%", evidencePattern: "/error rate.{0,20}[5-9]%/i" }],
    });
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/signals", {
      spaceId: "spc_r10_2a",
      kind: "evidence_observation",
      payloadText: "Primary healthy. Replica healthy. Cache healthy. Queue healthy.",
    });
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/signals", {
      spaceId: "spc_r10_2a",
      kind: "evidence_observation",
      payloadText: "error rate jumped to 8% on prod",
    });
    const ep2a = daemon.kernel.getAuthorityEpoch();
    const r2aStart = performance.now();
    const r2a = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/reflect", { spaceId: "spc_r10_2a" });
    assert.equal(r2a.status, 200);
    assert.equal((r2a.json.triggeredFlips as unknown[]).length, 1, "R10-B2 PoC-2A: 15x4 benign linear regexes + 4-clause msg must flip in 1 beat");
    assert.ok(performance.now() - r2aStart < 80, "R10-B2 PoC-2A: linear fast path must complete well under 80ms");
    assert.equal(daemon.kernel.getAuthorityEpoch(), ep2a + 1);

    // PoC-2B/2C: 5 slow VM regex deliberations (5 x 10ms = 50ms > 40ms beat budget!) + target + 3-clause status message + flip signal -> resumable cross-beat convergence (ZERO head-of-line livelock!)
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { id: "spc_r10_2c", name: "R10 Resumable VM" });
    for (let d = 0; d < 5; d++) {
      await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/deliberations", {
        id: `dlb_r10_2c_slow_${d}`,
        spaceId: "spc_r10_2c",
        question: `Slow ${d}?`,
        chosenOption: "Keep",
        rationale: "Slow VM",
        flipConditions: [{ id: `fc_2c_s_${d}`, condition: "never matches", evidencePattern: "/.*.*.*.*.*.*NEVERMATCH/" }],
      });
    }
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/deliberations", {
      id: "dlb_r10_2c_target",
      spaceId: "spc_r10_2c",
      question: "Target after 5 slow regexes?",
      chosenOption: "Keep",
      rationale: "Resumable",
      flipConditions: [{ id: "fc_2c_t", condition: "error rate exceeds 5%", evidencePattern: "/error rate.{0,20}[5-9]%/i" }],
    });
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/signals", {
      spaceId: "spc_r10_2c",
      kind: "evidence_observation",
      payloadText: `${"a".repeat(200)}. ${"b".repeat(200)}. ${"c".repeat(200)}.`,
    });
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/signals", {
      spaceId: "spc_r10_2c",
      kind: "evidence_observation",
      payloadText: "error rate jumped to 8% on prod",
    });
    let flipped2c = false;
    let sawExhausted2c = false;
    const ep2c = daemon.kernel.getAuthorityEpoch();
    for (let beat = 0; beat < 8 && !flipped2c; beat++) {
      const bRes = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/reflect", { spaceId: "spc_r10_2c" });
      assert.equal(bRes.status, 200);
      if ((bRes.json.triggeredFlips as unknown[]).length > 0) {
        flipped2c = true;
      } else {
        assert.equal(bRes.json.budgetExhausted, true, "R10-B2 PoC-2C: partial beat must honestly report budgetExhausted=true");
        sawExhausted2c = true;
      }
    }
    assert.equal(flipped2c, true, "R10-B2 PoC-2C: single slow ev exceeding 40ms across 5 slow regexes must resume & converge without head-of-line livelock");
    assert.equal(sawExhausted2c, true, "R10-B2 PoC-2C: must actually exercise cross-beat resumption");
    assert.equal(daemon.kernel.getAuthorityEpoch(), ep2c + 1);
    // Backreference pattern must be statically rejected
    assert.equal(
      evaluateFlipConditionMatch({ id: "fc_bk", condition: "dup", evidencePattern: "/(\\w+)\\1/", triggered: false }, "aaaa"),
      "none",
      "R10-B2: regex backreferences must be rejected",
    );

    // --- R11-B1: Multiplicative alternation / quantified group / Unicode \p{} probes MUST route to VM 10ms hard cap (NEVER freeze event loop!) ---
    const r11Probes = [
      {
        name: "ASCII 4x alt + {0,64}",
        pattern: "/(?:a|aa)(?:a|aa)(?:a|aa)(?:a|aa)a{0,64}X/i",
        text: `${"a".repeat(4090)}。${"a".repeat(4090)}`,
      },
      {
        name: "ASCII 4x alt + multi-atom group {0,64}",
        pattern: `/(?:\\S|\\S\\S)(?:\\S|\\S\\S)(?:\\S|\\S\\S)(?:\\S|\\S\\S)(?:${"\\S".repeat(60)}){0,64}X/i`,
        text: `${"a".repeat(4090)}。${"a".repeat(4090)}`,
      },
      {
        name: "Unicode single-atom \\p{} + 4x alt",
        pattern: "/(?:[\\p{L}\\p{N}]|[\\p{L}\\p{N}][\\p{L}\\p{N}])(?:[\\p{L}\\p{N}]|[\\p{L}\\p{N}][\\p{L}\\p{N}])(?:[\\p{L}\\p{N}]|[\\p{L}\\p{N}][\\p{L}\\p{N}])(?:[\\p{L}\\p{N}]|[\\p{L}\\p{N}][\\p{L}\\p{N}])[\\p{L}\\p{N}]{0,64}X/iu",
        text: `${"中".repeat(4090)}。${"中".repeat(4090)}`,
      },
      {
        name: "Unicode multi-atom group \\p{} 2.8s freeze PoC",
        pattern: `/(?:.|..)(?:.|..)(?:.|..)(?:.|..)(?:${"[\\p{L}\\p{N}]".repeat(12)}){0,64}X/iu`,
        text: `${"中".repeat(4090)}。${"中".repeat(4090)}`,
      },
    ];
    for (const probe of r11Probes) {
      const t0 = performance.now();
      const kind = evaluateFlipConditionMatch(
        { id: "fc_r11", condition: "never", evidencePattern: probe.pattern, triggered: false },
        probe.text,
        { remainingMs: 40 },
      );
      const elapsedMs = performance.now() - t0;
      assert.equal(kind, "none", `R11-B1 probe must not flip: ${probe.name}`);
      assert.ok(elapsedMs < 40, `R11-B1 probe must be VM-capped well under 40ms (${probe.name} took ${elapsedMs.toFixed(1)}ms)`);
    }

    // --- R12-B1: V8 C++ Irregexp compile-time ChoiceNode fan-out bombs MUST be statically rejected in < 10ms ---
    const r12Probes = [
      {
        name: "R12-B1A (5x 3-way . + 2 \\p{} /iu)",
        pattern: "/(?:.|.|.)(?:.|.|.)(?:.|.|.)(?:.|.|.)(?:.|.|.)[\\p{L}\\p{N}]X/iu",
        text: "中",
      },
      {
        name: "R12-B1A-ext (4x 12-way . + 2 \\p{} /iu)",
        pattern: `/${`(${Array(12).fill(".").join("|")})`.repeat(4)}[\\p{L}\\p{N}]X/iu`,
        text: "中",
      },
      {
        name: "R12-B1B (7x 3-way . /iu)",
        pattern: "/(?:.|.|.)(?:.|.|.)(?:.|.|.)(?:.|.|.)(?:.|.|.)(?:.|.|.)(?:.|.|.)X/iu",
        text: "中",
      },
      {
        name: "R12-B1C (8x 11-way . pure /i)",
        pattern: `/${`(${Array(11).fill(".").join("|")})`.repeat(8)}X/i`,
        text: "a",
      },
      {
        name: "R12-B1D (2x 4-way + 6x .? + 80 dots /iu)",
        pattern: `/(?:.|.|.|.)(?:.|.|.|.).?.?.?.?.?.?${".".repeat(80)}[\\p{L}\\p{N}]X/iu`,
        text: "中",
      },
    ];
    for (const probe of r12Probes) {
      const t0 = performance.now();
      const kind = evaluateFlipConditionMatch(
        { id: "fc_r12", condition: "never", evidencePattern: probe.pattern, triggered: false },
        probe.text,
        { remainingMs: 40 },
      );
      const elapsedMs = performance.now() - t0;
      assert.equal(kind, "none", `R12-B1 probe must be rejected: ${probe.name}`);
      assert.ok(elapsedMs < 15, `R12-B1 compile bomb must reject in < 15ms (${probe.name} took ${elapsedMs.toFixed(1)}ms)`);
    }

    // --- R13-B1: /u & /v Unicode regex modes (and {1,4} astral Irregexp compile bombs) MUST be rejected in < 10ms ---
    const r13Probes = [
      {
        name: "R13-B1A (/iu ID_Continue {1,4} 4.4s freeze)",
        pattern: "/[\\p{ID_Continue}]{1,4}[\\p{ID_Continue}]\\S\\S\\S\\S\\S\\S/iu",
        text: "中",
      },
      {
        name: "R13-B1B (/iu \\S{1,4} + ID_Continue {1,4} 7.3s freeze)",
        pattern: "/\\S{1,4}[\\p{ID_Continue}]{1,4}[\\p{ID_Continue}]\\S\\S\\S\\S\\S/iu",
        text: "中",
      },
      {
        name: "R13-B1C (/iu zero-quantifier 4x (\\S|a) + ID_Continue)",
        pattern: "/(?:\\S|a)(?:\\S|a)(?:\\S|a)(?:\\S|a)[^\\p{ID_Continue}][^\\p{ID_Continue}]\\S\\S/iu",
        text: "中",
      },
      {
        name: "R13-B1D (/u zero-\\p 4x \\S{1,4})",
        pattern: "/\\S{1,4}\\S{1,4}\\S{1,4}\\S{1,4}\\S\\S\\S\\S/u",
        text: "中",
      },
      {
        name: "R13-B1E (/v Unicode Sets mode)",
        pattern: "/[\\p{L}&&[a-z]]/v",
        text: "a",
      },
    ];
    for (const probe of r13Probes) {
      const t0 = performance.now();
      const kind = evaluateFlipConditionMatch(
        { id: "fc_r13", condition: "never", evidencePattern: probe.pattern, triggered: false },
        probe.text,
        { remainingMs: 40 },
      );
      const elapsedMs = performance.now() - t0;
      assert.equal(kind, "none", `R13-B1 probe must be rejected: ${probe.name}`);
      assert.ok(elapsedMs < 15, `R13-B1 /u,/v compile bomb must reject in < 15ms (${probe.name} took ${elapsedMs.toFixed(1)}ms)`);
    }

    // --- R3-B2 / QA-R3-P1: Derived targetCompartmentId MUST also reject colliding with unscoped global memory (409) ---
    const victimGlobal = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
      id: "mem_victim_derived",
      scope: "global",
      compartmentId: "cmp_victim_r3",
      title: "Victim Global Memory",
      content: "Must survive space creation attempt with id=victim_r3",
      evidenceQuote: "R3-B2",
    });
    assert.equal(victimGlobal.status, 201);
    const derivedSpaceCollide = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", {
      id: "victim_r3",
      name: "Derived Collide Space",
    });
    assert.equal(derivedSpaceCollide.status, 409, "R3-B2: derived compartmentId colliding with unscoped global memory must return 409");
    // Unscoped global suppression in cmp_sup_victim also blocks derived Space id='sup_victim' (409)
    const supVictim = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory/suppress", {
      scope: "global",
      compartmentId: "cmp_sup_victim",
      topicPattern: "secret_topic",
      reason: "global suppress",
    });
    assert.equal(supVictim.status, 201);
    const derivedSupCollide = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", {
      id: "sup_victim",
      name: "Derived Sup Collide",
    });
    assert.equal(derivedSupCollide.status, 409);

    // --- QA R2 P1: Space id='global' MUST NOT collide with unscoped global memory compartment 'cmp_global' ---
    const globalPref = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
      id: "mem_unscoped_global_safe",
      scope: "global",
      title: "User Global Preference",
      content: "Prefer dark mode and concise Chinese replies",
      evidenceQuote: "User onboarding",
    });
    assert.equal(globalPref.status, 201);
    assert.equal((globalPref.json.entry as { compartmentId: string }).compartmentId, "cmp_global");

    const globalSpc = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { id: "global", name: "Global Work" });
    assert.equal(globalSpc.status, 201);
    assert.equal((globalSpc.json.space as { compartmentId: string }).compartmentId, "cmp_space_global");

    const badGlobalCmpSpace = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", {
      id: "spc_hijack_global",
      name: "Hijack Global",
      compartmentId: "cmp_global",
    });
    assert.equal(badGlobalCmpSpace.status, 403);

    const badGlobalIntoSpace = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
      scope: "global",
      compartmentId: "cmp_spc_rt",
      title: "Sneak into space",
      content: "Cross-compartment write",
      evidenceQuote: "Attack",
    });
    assert.equal(badGlobalIntoSpace.status, 403);

    const delGlobalSpc = await apiJson(daemon.url, HUMAN_TOK, "DELETE", "/api/spaces/global");
    assert.equal(delGlobalSpc.status, 200);
    const readPrefAfter = await apiJson(daemon.url, HUMAN_TOK, "GET", "/api/memory/mem_unscoped_global_safe");
    assert.equal(readPrefAfter.status, 200, "QA R2 P1: deleting Space id='global' MUST NOT shred unscoped global memory");
    const newGlobalAfter = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
      scope: "global",
      title: "Another Global Preference",
      content: "Still writable after deleting Space id='global'",
      evidenceQuote: "Post-delete check",
    });
    assert.equal(newGlobalAfter.status, 201, "QA R2 P1: unscoped global memory compartment 'cmp_global' must remain writable");

    // --- R2-NB #1 & #2: Streaming chat prints conv= footer & SILAN_CONVERSATION_ID does not clobber .silan/conversation ---
    const beforeEnvConv = fs.readFileSync(path.join(winA, ".silan", "conversation"), "utf8");
    const envChat = await runCli(["chat", "--space", "spc_rt", "One-off env turn"], {
      baseUrl: daemon.url,
      authToken: HUMAN_TOK,
      dataDir,
      cwd: winA,
      env: { SILAN_CONVERSATION_ID: "conv_one_off_env_99" },
    });
    assert.equal(envChat.exitCode, 0, envChat.stderr);
    assert.ok(envChat.stdout.includes("conv=conv_one_off_env_99"));
    assert.equal(
      fs.readFileSync(path.join(winA, ".silan", "conversation"), "utf8"),
      beforeEnvConv,
      "R2-NB #2: SILAN_CONVERSATION_ID must not overwrite persisted .silan/conversation",
    );

    const streamChat = await runCli(["chat", "--space", "spc_rt", "Stream footer check", "--stream"], {
      baseUrl: daemon.url,
      authToken: HUMAN_TOK,
      dataDir,
      cwd: winA,
    });
    assert.equal(streamChat.exitCode, 0, streamChat.stderr);
    assert.ok(/\[conv=conv_[0-9a-f-]+ \|/i.test(streamChat.stdout), `R2-NB #1: streaming chat must print conv= footer, got: ${streamChat.stdout}`);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(winA, { recursive: true, force: true });
    fs.rmSync(winB, { recursive: true, force: true });
    fs.rmSync(linkParent, { recursive: true, force: true });
  }
});
