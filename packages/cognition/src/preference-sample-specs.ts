import type { PreferenceDimension } from "../../contracts/src/v03-cognition.ts";

export interface PreferenceDimensionVariant {
  level: string;
  label: string;
  summary: string;
  render: (topic: string, corePoint: string) => string;
}

export interface PreferenceDimensionSpec {
  defaultFixedValue: string;
  variants: readonly PreferenceDimensionVariant[];
}

export const DEFAULT_CORE_POINT: Readonly<Record<"zh" | "en", string>> = {
  zh: "核心判断成立，当前最稳妥的做法是先核对关键数字与前提，再推进下一步安排。",
  en: "The core constraint holds, and the highest-leverage move is to confirm the key assumption before finalizing the next step.",
};

export const DIMENSION_SPECS_BY_LOCALE: Readonly<Record<"zh" | "en", Readonly<Record<PreferenceDimension, PreferenceDimensionSpec>>>> = {
  en: {
    density: {
      defaultFixedValue: "balanced",
      variants: [
        {
          level: "concise",
          label: "A · Concise (High Signal)",
          summary: "Compact 1-2 line takeaway with zero filler.",
          render: (topic, core) => `${topic}: ${core} Next step: double-check the key figure before finalizing.`,
        },
        {
          level: "balanced",
          label: "B · Balanced (Core + Context)",
          summary: "Clear takeaway plus brief rationale and immediate next action.",
          render: (topic, core) =>
            `${topic} — ${core} Because budget and time are tight, confirm the primary number first, then proceed with the lowest-risk option.`,
        },
        {
          level: "detailed",
          label: "C · Detailed (Full Reasoning)",
          summary: "Explicit framing, assumptions, trade-offs, and concrete check steps.",
          render: (topic, core) =>
            `${topic}\nCurrent assessment: ${core}\nWhy it matters: skipping a quick check risks rework later, while keeping the plan focused protects your schedule and budget.\nNext steps: verify the baseline numbers, test one change at a time, and keep a brief note of the result.`,
        },
      ],
    },
    directness: {
      defaultFixedValue: "clear",
      variants: [
        {
          level: "blunt",
          label: "A · Direct (Conclusion First)",
          summary: "States conclusions and trade-offs plainly without hedging.",
          render: (topic, core) => `Bottom line on ${topic}: ${core} Drop the weaker option now and focus strictly on what works.`,
        },
        {
          level: "diplomatic",
          label: "B · Diplomatic (Measured)",
          summary: "Frames trade-offs constructively while keeping the recommendation clear.",
          render: (topic, core) =>
            `Regarding ${topic}, ${core} It may help to prioritize the stronger option first while keeping the alternative noted for reference.`,
        },
        {
          level: "exploratory",
          label: "C · Exploratory (Question-Led)",
          summary: "Surfaces open assumptions and invites joint checking before deciding.",
          render: (topic, core) =>
            `For ${topic}, our working view is: ${core} What new information or feedback would make us choose a different plan?`,
        },
      ],
    },
    tone: {
      defaultFixedValue: "neutral_pragmatic",
      variants: [
        {
          level: "analytical",
          label: "A · Analytical (Crisp & Objective)",
          summary: "Clear, evidence-anchored register focused on facts and comparisons.",
          render: (topic, core) => `Summary [${topic}]: ${core} Available facts point to confirming the baseline figures before committing.`,
        },
        {
          level: "warm",
          label: "B · Warm (Collaborative Partner)",
          summary: "Supportive, calm everyday tone without fluff.",
          render: (topic, core) => `Here is where things stand on ${topic}: ${core} Let's check the key number together and take the cleanest next step.`,
        },
        {
          level: "formal",
          label: "C · Formal (Polished Brief)",
          summary: "Structured, polished phrasing suitable for client or external communication.",
          render: (topic, core) => `Briefing Note — ${topic}: ${core} Recommended action is to confirm baseline terms prior to final confirmation.`,
        },
      ],
    },
    structure: {
      defaultFixedValue: "short_paragraph",
      variants: [
        {
          level: "bullets",
          label: "A · Bulleted Checklist",
          summary: "Scannable bullet points separating takeaway, constraint, and action.",
          render: (topic, core) => `- Topic: ${topic}\n- Takeaway: ${core}\n- Next step: Confirm key details before finalizing.`,
        },
        {
          level: "narrative",
          label: "B · Connected Prose",
          summary: "Smooth single-paragraph flow with no list formatting.",
          render: (topic, core) =>
            `On ${topic}, ${core} To avoid unnecessary back-and-forth, the cleanest move is to confirm the key details first and then move forward.`,
        },
        {
          level: "decision_matrix",
          label: "C · Compact Table",
          summary: "Structured table comparing topic, takeaway, and next step at a glance.",
          render: (topic, core) =>
            `| Item | Current View |\n| --- | --- |\n| Topic | ${topic} |\n| Takeaway | ${core} |\n| Next step | Confirm key details first |`,
        },
      ],
    },
  },
  zh: {
    density: {
      defaultFixedValue: "balanced",
      variants: [
        {
          level: "concise",
          label: "A · 精炼版（直奔重点）",
          summary: "一两句话讲清结论与行动，不铺垫废话。",
          render: (topic, core) => `关于「${topic}」：${core} 下一步先核对核心数字，确认无误再拍板。`,
        },
        {
          level: "balanced",
          label: "B · 适中版（结论+理由）",
          summary: "先给清晰建议，再补充简要原因和可执行的下一步。",
          render: (topic, core) =>
            `关于「${topic}」——${core} 考虑到时间与预算都较紧，建议先核实最关键的数据与沟通口径，再选择风险最低的方案推进。`,
        },
        {
          level: "detailed",
          label: "C · 详尽版（完整拆解）",
          summary: "完整列出当前判断、利弊权衡、注意事项与核对步骤。",
          render: (topic, core) =>
            `主题：${topic}\n当前判断：${core}\n原因与权衡：跳过核对容易导致返工或额外支出，而把范围收窄能兼顾节奏与质量。\n执行建议：先核对基准数据与客户/协作者预期，每次只调整一个变量，并记录最终结果方便复盘。`,
        },
      ],
    },
    directness: {
      defaultFixedValue: "clear",
      variants: [
        {
          level: "blunt",
          label: "A · 直白版（结论先行）",
          summary: "直接指出重点与风险，不绕弯子。",
          render: (topic, core) => `「${topic}」的直接结论：${core} 建议立刻舍弃低效备选，把精力集中在更稳妥的方案上。`,
        },
        {
          level: "diplomatic",
          label: "B · 温和版（顾及平衡）",
          summary: "兼顾多方感受，以商量与权衡的口吻给出清晰建议。",
          render: (topic, core) =>
            `在「${topic}」这件事上，${core} 我们可以先优先推进更有把握的方向，同时把备选方案留档备用，方便随时调整。`,
        },
        {
          level: "exploratory",
          label: "C · 探讨版（启发验证）",
          summary: "提出当前假设并邀请一起检验，适合仍在构思阶段的沟通。",
          render: (topic, core) =>
            `针对「${topic}」，目前我们的初步想法是：${core} 在正式决定前，有没有哪些现实条件或新反馈会让我们调整方向？`,
        },
      ],
    },
    tone: {
      defaultFixedValue: "neutral_pragmatic",
      variants: [
        {
          level: "analytical",
          label: "A · 客观分析风（理性清晰）",
          summary: "重事实、少情绪，适合预算核算、对比方案与信息梳理。",
          render: (topic, core) => `分析摘要【${topic}】：${core} 结合现有信息，建议在正式执行前先完成基础数据与条件复核。`,
        },
        {
          level: "warm",
          label: "B · 亲切伙伴风（自然顺手）",
          summary: "平和、有支持感的日常交流语气，适合写作润色与生活规划。",
          render: (topic, core) => `我们一起看下「${topic}」目前的进展：${core} 先把最关键的数字和细节对一遍，接下来推进会轻松很多。`,
        },
        {
          level: "formal",
          label: "C · 正式得体风（对外沟通）",
          summary: "措辞严谨礼貌，适合发给客户、合作方或正式汇报。",
          render: (topic, core) => `【工作简报 · ${topic}】${core} 建议在正式确认前完成关键条款与数据核验，以确保后续安排稳妥落地。`,
        },
      ],
    },
    structure: {
      defaultFixedValue: "short_paragraph",
      variants: [
        {
          level: "bullets",
          label: "A · 清单分点式",
          summary: "用条理分明的要点呈现主题、结论与下一步，一眼扫清重点。",
          render: (topic, core) => `- 事项：${topic}\n- 结论：${core}\n- 下一步：先确认关键细节再正式定稿。`,
        },
        {
          level: "narrative",
          label: "B · 连贯短段式",
          summary: "自然流畅的完整段落，不使用列表符号，适合邮件与文章沟通。",
          render: (topic, core) =>
            `关于「${topic}」，${core} 为了减少后续反复沟通，建议我们先核对最核心的条件和数字，确认后再按计划推进。`,
        },
        {
          level: "decision_matrix",
          label: "C · 紧凑表格式",
          summary: "用简明表格把事项、判断与行动并列呈现，方便横向核对。",
          render: (topic, core) =>
            `| 维度 | 当前说明 |\n| --- | --- |\n| 事项 | ${topic} |\n| 结论 | ${core} |\n| 下一步 | 先核对关键细节再确认 |`,
        },
      ],
    },
  },
};
