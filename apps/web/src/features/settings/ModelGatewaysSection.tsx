import { useEffect, useMemo, useState } from "react";
import { Cpu, Plug, Plus, Trash } from "@/ui/icons";
import type {
  ModelGatewayConfig,
  ProviderProbeOverview,
  RuntimeModelSettings,
  RuntimeModelSettingsResponse,
} from "@/api/silanTypes";
import { redactAllSecrets } from "@/lib/promptHelpers";
import type { ActionOutcome } from "@/types/domain";
import { Button } from "@/ui/Button";
import { Input } from "@/ui/Input";
import { Switch } from "@/ui/Switch";
import { cn } from "@/lib/cn";

const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/**
 * Runtime Multi-Gateway Model Settings (`GET/PUT /api/settings/model`):
 * - Hot-switches default provider & model without restarting the daemon.
 * - Supports local keyless Ollama (`secretName: null`) and multiple OpenAI-compatible gateways.
 */
export function ModelGatewaysSection({
  daemonReady,
  modelSettings,
  providerOverview,
  sectionError,
  onSaveModelSettings,
  onNotify,
}: {
  daemonReady: boolean;
  modelSettings: RuntimeModelSettingsResponse | null;
  providerOverview: ProviderProbeOverview | null;
  sectionError?: string;
  onSaveModelSettings: (settings: RuntimeModelSettings) => Promise<ActionOutcome>;
  onNotify: (msg: string) => void;
}) {
  const persisted = modelSettings?.settings;
  const [defaultProvider, setDefaultProvider] = useState(persisted?.defaultProvider ?? "");
  const [defaultModelId, setDefaultModelId] = useState(persisted?.defaultModelId ?? "");
  const [savingDefault, setSavingDefault] = useState(false);

  const [addOpen, setAddOpen] = useState(false);
  const [gwProviderId, setGwProviderId] = useState("");
  const [gwLabel, setGwLabel] = useState("");
  const [gwBaseUrl, setGwBaseUrl] = useState("");
  const [gwSecretName, setGwSecretName] = useState("");
  const [gwModelsRaw, setGwModelsRaw] = useState("");
  const [gwCtxWin, setGwCtxWin] = useState("128000");
  const [gwMaxTok, setGwMaxTok] = useState("16384");
  const [gwReasoning, setGwReasoning] = useState(false);
  const [gwBusy, setGwBusy] = useState(false);

  useEffect(() => {
    setDefaultProvider(persisted?.defaultProvider ?? "");
    setDefaultModelId(persisted?.defaultModelId ?? "");
  }, [persisted?.defaultProvider, persisted?.defaultModelId]);

  const gateways = persisted?.customGateways ?? [];
  const activeDefault = modelSettings?.activeDefaultModel ?? providerOverview?.activeDefaultModel ?? null;

  const providerOptions = useMemo(() => {
    const names = new Set<string>();
    for (const p of providerOverview?.providers ?? []) names.add(p.provider);
    for (const gw of gateways) if (gw.enabled) names.add(gw.providerId);
    return [...names];
  }, [gateways, providerOverview?.providers]);

  const commitSettings = async (next: RuntimeModelSettings) => {
    const res = await onSaveModelSettings(next);
    onNotify(res.message);
    return res.ok;
  };

  const handleSaveDefault = async () => {
    if (!daemonReady || savingDefault) return;
    const p = defaultProvider.trim();
    const m = defaultModelId.trim();
    if ((p.length > 0) !== (m.length > 0)) {
      onNotify("默认厂商与默认模型编号须同时填写或同时留空");
      return;
    }
    setSavingDefault(true);
    await commitSettings({
      defaultProvider: p || null,
      defaultModelId: m || null,
      customGateways: gateways,
    });
    setSavingDefault(false);
  };

  const handleToggleGateway = async (id: string, enabled: boolean) => {
    if (!daemonReady) return;
    const nextGateways = gateways.map((g) => (g.id === id ? { ...g, enabled } : g));
    await commitSettings({
      defaultProvider: persisted?.defaultProvider ?? null,
      defaultModelId: persisted?.defaultModelId ?? null,
      customGateways: nextGateways,
    });
  };

  const handleDeleteGateway = async (id: string) => {
    if (!daemonReady) return;
    const target = gateways.find((g) => g.id === id);
    const nextGateways = gateways.filter((g) => g.id !== id);
    const clearDefault = target && persisted?.defaultProvider === target.providerId;
    await commitSettings({
      defaultProvider: clearDefault ? null : (persisted?.defaultProvider ?? null),
      defaultModelId: clearDefault ? null : (persisted?.defaultModelId ?? null),
      customGateways: nextGateways,
    });
  };

  const handleAddGateway = async () => {
    if (!daemonReady || gwBusy) return;
    const providerId = gwProviderId.trim().toLowerCase();
    const label = gwLabel.trim();
    const baseUrl = gwBaseUrl.trim();
    const secretName = gwSecretName.trim() || null;
    const modelIds = gwModelsRaw
      .split(/[,\n]/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (!PROVIDER_ID_RE.test(providerId)) {
      onNotify("providerId 须为小写字母/数字开头，仅含 a-z 0-9 . _ -");
      return;
    }
    if (!label || !baseUrl || modelIds.length === 0) {
      onNotify("请填写网关名称、Base URL 与至少一个模型 ID");
      return;
    }
    const sample = `${providerId}\n${label}\n${baseUrl}\n${secretName ?? ""}\n${gwModelsRaw}`;
    if (redactAllSecrets(sample).redactedCount > 0) {
      onNotify("检测到疑似明文密钥，密钥栏请仅填密钥库中的名称（如 MY_GATEWAY_KEY）或留空用于无密钥本地模型");
      return;
    }

    const contextWindow = Math.max(1_000, Math.min(10_000_000, Number.parseInt(gwCtxWin, 10) || 128_000));
    const maxTokens = Math.max(16, Math.min(200_000, Number.parseInt(gwMaxTok, 10) || 16_384));

    const nextEntry: ModelGatewayConfig = {
      id: `gw-${providerId}-${Date.now().toString(36).slice(-4)}`,
      providerId,
      label,
      baseUrl,
      secretName,
      enabled: true,
      models: modelIds.map((id) => ({
        id,
        contextWindow,
        maxTokens,
        reasoning: gwReasoning,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      })),
    };

    setGwBusy(true);
    const ok = await commitSettings({
      defaultProvider: persisted?.defaultProvider ?? null,
      defaultModelId: persisted?.defaultModelId ?? null,
      customGateways: [...gateways, nextEntry],
    });
    setGwBusy(false);
    if (ok) {
      setGwProviderId("");
      setGwLabel("");
      setGwBaseUrl("");
      setGwSecretName("");
      setGwModelsRaw("");
      setGwReasoning(false);
      setAddOpen(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      {sectionError && (
        <div className="rounded-card border border-line-danger bg-red-tint px-4 py-2.5 text-meta text-ink">
          读取运行时模型配置失败（{sectionError}）。
        </div>
      )}

      {/* Default Model Hot-Switch Card */}
      <div className="mat-card-subtle rounded-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-ui font-medium text-ink">
            <Cpu size={14.5} className="text-ink-3" />
            <span>默认对话模型（免重启热切换）</span>
          </div>
          <span className="font-mono text-micro text-ink-3">
            {activeDefault
              ? `当前生效：${activeDefault.provider} / ${activeDefault.modelId}`
              : "未指定默认模型"}
          </span>
        </div>

        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-micro text-ink-3" htmlFor="silan-default-provider">
              默认 Provider
            </label>
            <Input
              id="silan-default-provider"
              uiSize="sm"
              tone="surface"
              mono
              list="silan-provider-list"
              disabled={!daemonReady}
              value={defaultProvider}
              onChange={(e) => setDefaultProvider(e.target.value)}
              placeholder="如 openai / anthropic / ollama-local"
            />
            <datalist id="silan-provider-list">
              {providerOptions.map((p) => (
                <option key={p} value={p} />
              ))}
            </datalist>
          </div>
          <div>
            <label className="mb-1 block text-micro text-ink-3" htmlFor="silan-default-model">
              默认模型 ID
            </label>
            <Input
              id="silan-default-model"
              uiSize="sm"
              tone="surface"
              mono
              disabled={!daemonReady}
              value={defaultModelId}
              onChange={(e) => setDefaultModelId(e.target.value)}
              placeholder="如 gpt-5 / qwen2.5:14b"
            />
          </div>
        </div>

        <div className="mt-3 flex items-center justify-end gap-2">
          {(defaultProvider || defaultModelId) && (
            <Button
              variant="ghost"
              size="sm"
              disabled={!daemonReady || savingDefault}
              onClick={() => {
                setDefaultProvider("");
                setDefaultModelId("");
                void commitSettings({
                  defaultProvider: null,
                  defaultModelId: null,
                  customGateways: gateways,
                });
              }}
            >
              清空恢复默认
            </Button>
          )}
          <Button
            variant="primary"
            size="sm"
            disabled={!daemonReady || savingDefault}
            onClick={() => void handleSaveDefault()}
          >
            {savingDefault ? "热更新中…" : "应用默认模型"}
          </Button>
        </div>
      </div>

      {/* Custom OpenAI-Compatible & Local Keyless Ollama Gateways */}
      <div className="mat-card-subtle rounded-card">
        <div className="flex items-center justify-between gap-2 border-b border-line-soft px-4 py-3">
          <div className="flex items-center gap-2 text-ui font-medium text-ink">
            <Plug size={14.5} className="text-ink-3" />
            <span>自定义 OpenAI 兼容网关 / 本地 Ollama ({gateways.length})</span>
          </div>
          <Button
            variant="secondary"
            size="sm"
            disabled={!daemonReady}
            onClick={() => setAddOpen((v) => !v)}
          >
            <Plus size={12.5} />
            <span>{addOpen ? "收起表单" : "新增网关"}</span>
          </Button>
        </div>

        {addOpen && (
          <div className="border-b border-line-soft bg-page px-4 py-3.5">
            <div className="grid gap-2.5 sm:grid-cols-2">
              <Input
                uiSize="sm"
                tone="surface"
                mono
                value={gwProviderId}
                onChange={(e) => setGwProviderId(e.target.value)}
                placeholder="providerId，如 ollama-local"
                aria-label="网关 providerId"
              />
              <Input
                uiSize="sm"
                tone="surface"
                value={gwLabel}
                onChange={(e) => setGwLabel(e.target.value)}
                placeholder="显示名称，如 本地 Ollama"
                aria-label="网关显示名称"
              />
              <Input
                uiSize="sm"
                tone="surface"
                mono
                value={gwBaseUrl}
                onChange={(e) => setGwBaseUrl(e.target.value)}
                placeholder="Base URL，如 http://127.0.0.1:11434/v1"
                aria-label="网关 Base URL"
                className="sm:col-span-2"
              />
              <Input
                uiSize="sm"
                tone="surface"
                mono
                value={gwModelsRaw}
                onChange={(e) => setGwModelsRaw(e.target.value)}
                placeholder="模型列表（逗号分隔），如 qwen2.5:14b, llama3.3"
                aria-label="网关模型列表"
                className="sm:col-span-2"
              />
              <Input
                uiSize="sm"
                tone="surface"
                mono
                value={gwSecretName}
                onChange={(e) => setGwSecretName(e.target.value)}
                placeholder="密钥库名称（本地 Ollama 可留空）"
                aria-label="密钥库引用名"
              />
              <div className="grid grid-cols-2 gap-2">
                <Input
                  uiSize="sm"
                  tone="surface"
                  mono
                  value={gwCtxWin}
                  onChange={(e) => setGwCtxWin(e.target.value)}
                  placeholder="上下文 128000"
                  aria-label="上下文窗口"
                />
                <Input
                  uiSize="sm"
                  tone="surface"
                  mono
                  value={gwMaxTok}
                  onChange={(e) => setGwMaxTok(e.target.value)}
                  placeholder="上限 16384"
                  aria-label="最大输出 Token"
                />
              </div>
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-2 text-meta text-ink-2">
                <Switch
                  checked={gwReasoning}
                  onChange={setGwReasoning}
                  label="标记为推理模型"
                />
                <span>支持深度推理（Reasoning）</span>
              </label>
              <Button
                variant="primary"
                size="sm"
                disabled={gwBusy}
                onClick={() => void handleAddGateway()}
              >
                {gwBusy ? "校验保存中…" : "保存并热挂载"}
              </Button>
            </div>
          </div>
        )}

        {gateways.length === 0 ? (
          <div className="px-4 py-6 text-center text-meta text-ink-3">
            尚未添加自定义网关。支持免密钥挂载本地 Ollama 或任意 OpenAI-Compatible 服务。
          </div>
        ) : (
          <div className="divide-y divide-line-soft">
            {gateways.map((gw) => (
              <div key={gw.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-ui font-medium text-ink">{gw.label}</span>
                    <span className="rounded-badge bg-inset px-1.5 py-0.5 font-mono text-micro text-ink-2">
                      {gw.providerId}
                    </span>
                    <span
                      className={cn(
                        "rounded-badge px-1.5 py-0.5 text-micro",
                        gw.secretName === null
                          ? "bg-green-tint text-green"
                          : "bg-inset text-ink-3",
                      )}
                    >
                      {gw.secretName === null ? "无密钥直连" : `密钥：${gw.secretName}`}
                    </span>
                  </div>
                  <div className="mt-0.5 truncate font-mono text-micro text-ink-3">{gw.baseUrl}</div>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {gw.models.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        title="点击设为默认模型"
                        onClick={() => {
                          setDefaultProvider(gw.providerId);
                          setDefaultModelId(m.id);
                        }}
                        className="rounded-badge bg-page px-1.5 py-0.5 font-mono text-micro text-ink-2 shadow-hairline transition-colors hover:bg-hover hover:text-ink"
                      >
                        {m.id}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Switch
                    checked={gw.enabled}
                    onChange={(v) => void handleToggleGateway(gw.id, v)}
                    label={`启停网关 ${gw.label}`}
                  />
                  <button
                    type="button"
                    aria-label={`移除网关 ${gw.label}`}
                    onClick={() => void handleDeleteGateway(gw.id)}
                    className="flex size-7.5 items-center justify-center rounded-control text-ink-3 transition-colors hover:bg-hover hover:text-red"
                  >
                    <Trash size={14} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
