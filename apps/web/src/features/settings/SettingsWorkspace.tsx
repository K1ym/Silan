import { useEffect, useState, type ReactNode } from "react";
import { ArrowsClockwise, CheckCircle, HardDrive, SignOut, SlidersHorizontal } from "@/ui/icons";
import { silanClient } from "@/api/silanClient";
import type {
  DaemonConnectionStatus,
  PrivacyAuditResponse,
  ProviderProbeOverview,
  RuntimeModelSettings,
  RuntimeModelSettingsResponse,
  SpendSummaryResponse,
} from "@/api/silanTypes";
import type { DaemonSectionErrors } from "@/hooks/daemonHydrate";
import { BackupDownloadSection } from "@/features/settings/BackupDownloadSection";
import { ModelGatewaysSection } from "@/features/settings/ModelGatewaysSection";
import { PrivacyConsoleSection } from "@/features/settings/PrivacyConsoleSection";
import { DevicesAndImeSection, VaultSection } from "@/features/settings/SettingsSecuritySections";
import type {
  ActionOutcome,
  AuthSessionInfo,
  DaemonSyncState,
  PairedDeviceRecord,
  SpaceItem,
  VaultKeyRecord,
} from "@/types/domain";
import { Button } from "@/ui/Button";
import { Input } from "@/ui/Input";
import { Switch } from "@/ui/Switch";
import { SilanUiIcon } from "@/ui/SilanUiIcon";
import { cn } from "@/lib/cn";

type SettingsTab = "general" | "models" | "vault" | "devices" | "privacy" | "backup";

const CATEGORIES: { id: SettingsTab; label: string; renderIcon: (active: boolean) => ReactNode }[] = [
  { id: "general", label: "通用与外观", renderIcon: (a) => <SlidersHorizontal size={15} weight={a ? "duotone" : "regular"} className={a ? "text-accent-ink" : "text-ink-3"} /> },
  { id: "models", label: "模型路由与花费", renderIcon: (a) => <SilanUiIcon name="model-routing" size={15.5} active={a} /> },
  { id: "vault", label: "密钥库", renderIcon: (a) => <SilanUiIcon name="secret-vault" size={15.5} active={a} /> },
  { id: "devices", label: "多端设备", renderIcon: (a) => <SilanUiIcon name="devices" size={15.5} active={a} /> },
  { id: "privacy", label: "隐私与权限", renderIcon: (a) => <SilanUiIcon name="privacy" size={15.5} active={a} /> },
  { id: "backup", label: "备份与开放导出", renderIcon: (a) => <HardDrive size={15} weight={a ? "duotone" : "regular"} className={a ? "text-accent-ink" : "text-ink-3"} /> },
];

export function SettingsWorkspace({
  dark,
  reducedTransparency,
  daemonState,
  daemonError,
  daemonStatus,
  daemonVersion,
  authSession = null,
  spaces,
  privacyAudit,
  spendSummary = null,
  providerOverview = null,
  modelSettings = null,
  sectionErrors = {},
  vaultKeys,
  pairedDevices,
  onSaveModelSettings,
  onShredCompartment,
  onRefreshDaemon,
  onLogout,
  onToggleDark,
  onToggleReducedTransparency,
  onNotify,
}: {
  dark: boolean;
  reducedTransparency: boolean;
  daemonState: DaemonSyncState;
  daemonError: string | null;
  daemonStatus: DaemonConnectionStatus;
  daemonVersion: string | null;
  authSession?: AuthSessionInfo | null;
  spaces: SpaceItem[];
  privacyAudit: PrivacyAuditResponse | null;
  spendSummary?: SpendSummaryResponse | null;
  providerOverview?: ProviderProbeOverview | null;
  modelSettings?: RuntimeModelSettingsResponse | null;
  sectionErrors?: DaemonSectionErrors;
  vaultKeys: VaultKeyRecord[];
  pairedDevices: PairedDeviceRecord[];
  onSaveModelSettings?: (settings: RuntimeModelSettings) => Promise<ActionOutcome>;
  onShredCompartment: (compartmentId: string) => Promise<ActionOutcome>;
  onRefreshDaemon: () => Promise<boolean>;
  onLogout?: () => Promise<ActionOutcome>;
  onToggleDark: () => void;
  onToggleReducedTransparency: (reduced: boolean) => void;
  onNotify: (msg: string) => void;
}) {
  const [tab, setTab] = useState<SettingsTab>("general");
  const daemonReady = daemonState === "ready";
  const activeSpend = spendSummary ?? privacyAudit?.spend ?? null;
  const liveDailyLimit = activeSpend?.budget?.dailyLimitUsd;
  const liveDailySpent = activeSpend?.dailySpentUsd ?? 0;
  const [dailyCap, setDailyCap] = useState(
    liveDailyLimit !== undefined ? liveDailyLimit.toFixed(2) : "",
  );
  const [probing, setProbing] = useState(false);

  const effectiveCap = liveDailyLimit ?? 0;
  const spendPct =
    effectiveCap > 0 ? Math.min(100, Math.max(0, (liveDailySpent / effectiveCap) * 100)) : 0;

  useEffect(() => {
    if (liveDailyLimit !== undefined) {
      setDailyCap(liveDailyLimit.toFixed(2));
    }
  }, [liveDailyLimit]);

  const runProbe = async () => {
    if (!daemonReady) {
      onNotify("本地宿主未就绪，无法执行模型探测");
      return;
    }
    setProbing(true);
    try {
      const res = await silanClient.probeProviders();
      await onRefreshDaemon();
      const configured = (res.providers ?? []).filter((p) => p.configured).map((p) => p.provider);
      onNotify(
        configured.length > 0
          ? `探测完成：已发现可用通道 ${configured.join(" / ")}`
          : "探测完成：当前未配置可用模型通道，可新增无密钥本地 Ollama 或录入 API Key",
      );
    } catch (err) {
      onNotify(`探针调用失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally {
      setProbing(false);
    }
  };

  const providers = providerOverview?.providers ?? [];

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden bg-page">
      <nav
        aria-label="设置分类"
        className="hidden w-[204px] shrink-0 flex-col gap-0.5 border-r border-line-soft bg-canvas p-3 md:flex"
      >
        <div className="mb-2 px-2.5 pt-1 text-meta font-medium text-ink-3">设置与偏好</div>
        {CATEGORIES.map((cat) => {
          const active = tab === cat.id;
          return (
            <button
              key={cat.id}
              type="button"
              onClick={() => setTab(cat.id)}
              className={cn(
                "flex h-8.5 items-center gap-2.5 rounded-row px-2.5 text-left text-ui transition-colors duration-micro",
                active ? "bg-hover-2 font-medium text-ink" : "text-ink-2 hover:bg-hover hover:text-ink",
              )}
            >
              {cat.renderIcon(active)}
              <span>{cat.label}</span>
            </button>
          );
        })}
      </nav>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-7 md:px-10 md:py-9">
        <div className="mask-fade-r mb-6 flex gap-1.5 overflow-x-auto pb-1 pr-8 [scrollbar-width:none] md:hidden">
          {CATEGORIES.map((cat) => (
            <button
              key={cat.id}
              type="button"
              onClick={() => setTab(cat.id)}
              className={cn(
                "shrink-0 rounded-full px-3 py-1 text-meta transition-colors",
                tab === cat.id ? "bg-ink font-medium text-surface" : "bg-inset text-ink-2",
              )}
            >
              {cat.label}
            </button>
          ))}
        </div>

        <div key={tab} className="anim-fade-up mx-auto w-full max-w-[660px]">
          {tab === "general" && (
            <div className="flex flex-col gap-6">
              <div>
                <h2 className="text-title font-medium text-ink">通用与外观</h2>
                <p className="mt-1 text-ui text-ink-3">
                  纯中性瓷白 / 黑曜界面偏好、液态玻璃透明度与本地宿主安全会话。
                </p>
              </div>

              <div className="mat-card-subtle divide-y divide-line-soft rounded-card">
                <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
                  <div>
                    <div className="flex items-center gap-2 text-ui font-medium text-ink">
                      <span
                        className={cn("size-1.5 rounded-full", daemonReady ? "bg-green" : "bg-red")}
                      />
                      <span>
                        {daemonReady
                          ? "已连接本地 Silan 宿主"
                          : daemonState === "connecting"
                            ? "正在连接本地宿主…"
                            : "本地宿主未就绪"}
                      </span>
                    </div>
                    <div className="mt-0.5 font-mono text-meta text-ink-3">
                      {daemonReady
                        ? `${daemonVersion ?? "web-live"} · 身份 ${authSession?.principal ?? "human"} · 实时通道 ${daemonStatus === "connected" ? "在线" : "重连中"}`
                        : daemonError ?? "请确认本机 Silan 宿主已启动"}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        void onRefreshDaemon().then((ok) =>
                          onNotify(ok ? "已同步最新宿主状态" : "连接本地宿主失败"),
                        );
                      }}
                    >
                      <ArrowsClockwise size={12.5} />
                      <span>同步宿主</span>
                    </Button>
                    {daemonReady && onLogout && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          void onLogout().then((r) => onNotify(r.message));
                        }}
                      >
                        <SignOut size={13} />
                        <span>退出登录</span>
                      </Button>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-4 px-4 py-3.5">
                  <div>
                    <div className="text-ui font-medium text-ink">深色黑曜外观</div>
                    <div className="mt-0.5 text-meta text-ink-3">
                      纯中性 #0E0E0F 暗色画布，零暖黄偏色，适合长时间阅读。
                    </div>
                  </div>
                  <Switch checked={dark} onChange={onToggleDark} label="切换深色外观" />
                </div>

                <div className="flex items-center justify-between gap-4 px-4 py-3.5">
                  <div>
                    <div className="text-ui font-medium text-ink">降低界面透明（纯实心模式）</div>
                    <div className="mt-0.5 text-meta text-ink-3">
                      关闭窄轨与浮动面板的液态玻璃模糊效果，提升低功耗设备帧率与高对比度。
                    </div>
                  </div>
                  <Switch
                    checked={reducedTransparency}
                    onChange={(v) => {
                      onToggleReducedTransparency(v);
                      onNotify(v ? "已切换纯实心低透明模式" : "已恢复克制液态玻璃质感");
                    }}
                    label="切换降低界面透明"
                  />
                </div>
              </div>
            </div>
          )}

          {tab === "models" && (
            <div className="flex flex-col gap-6">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="text-title font-medium text-ink">模型路由、多网关与 UTC 预算</h2>
                  <p className="mt-1 text-ui text-ink-3">
                    热切换默认模型、接入本地 Ollama / OpenAI 兼容网关，并监控 Ring-0 每日花费守恒上限。
                  </p>
                </div>
                <Button variant="secondary" size="sm" disabled={!daemonReady} onClick={() => void runProbe()}>
                  <ArrowsClockwise size={13} className={probing ? "animate-spin" : ""} />
                  <span>{probing ? "探测中…" : "重新探测"}</span>
                </Button>
              </div>

              {onSaveModelSettings && (
                <ModelGatewaysSection
                  daemonReady={daemonReady}
                  modelSettings={modelSettings}
                  providerOverview={providerOverview}
                  sectionError={sectionErrors.modelSettings}
                  onSaveModelSettings={onSaveModelSettings}
                  onNotify={onNotify}
                />
              )}

              <div className="mat-card-subtle divide-y divide-line-soft rounded-card">
                <div className="px-4 py-3.5">
                  <div className="mb-2 flex items-center justify-between text-ui font-medium text-ink">
                    <span>已探测模型厂商</span>
                    <span className="font-mono text-meta text-ink-3">
                      {sectionErrors.providers
                        ? `探测失败 (${sectionErrors.providers})`
                        : providerOverview?.anyConfigured
                          ? `${providerOverview.configuredProviders?.length ?? 0} 路已就绪`
                          : "尚未配置可用通道"}
                    </span>
                  </div>
                  {sectionErrors.providers ? (
                    <p className="text-meta text-red">
                      模型通道探针读取失败（{sectionErrors.providers}），当前状态未知。
                    </p>
                  ) : providers.length === 0 ? (
                    <p className="text-meta text-ink-3">暂未获取到探针列表，点击右上角「重新探测」。</p>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {providers.map((p) => (
                        <span
                          key={p.provider}
                          className={cn(
                            "inline-flex items-center gap-1 rounded-badge px-2 py-0.5 font-mono text-micro",
                            p.configured
                              ? "bg-green-tint text-green"
                              : "bg-inset text-ink-3",
                          )}
                        >
                          {p.configured && <CheckCircle size={12} weight="duotone" />}
                          <span>{p.provider}</span>
                          {p.source === "keyless" && <span>· 无密钥</span>}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
                  <div>
                    <div className="text-ui font-medium text-ink">UTC 今日花费与日预算红线</div>
                    <div className="mt-1.5 flex items-center gap-3">
                      <div
                        role="progressbar"
                        aria-label="今日预算使用进度"
                        aria-valuenow={Math.round(spendPct)}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        className="h-1.5 w-40 overflow-hidden rounded-full bg-line"
                      >
                        <div
                          className="h-full rounded-full bg-control-active transition-[width] duration-sheet"
                          style={{ width: `${spendPct}%` }}
                        />
                      </div>
                      <span className="font-mono text-meta text-ink-2 tabular-nums">
                        {liveDailyLimit !== undefined
                          ? `$${liveDailySpent.toFixed(2)} / $${dailyCap}`
                          : "等待宿主同步"}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="text-meta text-ink-3">日限额 $</span>
                    <Input
                      uiSize="xs"
                      tone="surface"
                      mono
                      value={dailyCap}
                      disabled={!daemonReady}
                      onChange={(e) => setDailyCap(e.target.value)}
                      onBlur={() => {
                        if (!daemonReady) return;
                        const num = Number(dailyCap);
                        if (!Number.isFinite(num) || num <= 0) {
                          onNotify("请输入有效的正数每日预算上限");
                          if (liveDailyLimit !== undefined) setDailyCap(liveDailyLimit.toFixed(2));
                          return;
                        }
                        void (async () => {
                          try {
                            const latestSpend = await silanClient.getSpendSummary();
                            const currentPerTask = latestSpend.budget?.perTaskLimitUsd;
                            if (
                              typeof currentPerTask !== "number" ||
                              !Number.isFinite(currentPerTask) ||
                              currentPerTask <= 0
                            ) {
                              onNotify("未获取到最新的单任务花费上限，已取消写入以避免覆盖既有配置");
                              return;
                            }
                            await silanClient.setSpendBudget(num, currentPerTask);
                            await onRefreshDaemon();
                            onNotify(`宿主每日花费熔断上限已写入为 $${num.toFixed(2)}`);
                          } catch (err) {
                            onNotify(
                              `预算写入失败：${err instanceof Error ? err.message : "未知错误"}`,
                            );
                          }
                        })();
                      }}
                      aria-label="每日预算上限"
                      className="w-16 text-right focus:border-ink"
                    />
                  </div>
                </div>
              </div>
            </div>
          )}

          {tab === "vault" && (
            <VaultSection
              daemonReady={daemonReady}
              spaces={spaces}
              keys={vaultKeys}
              onRefreshDaemon={onRefreshDaemon}
              onNotify={onNotify}
            />
          )}

          {tab === "devices" && (
            <DevicesAndImeSection
              daemonReady={daemonReady}
              spaces={spaces}
              devices={pairedDevices}
              onRefreshDaemon={onRefreshDaemon}
              onNotify={onNotify}
            />
          )}

          {tab === "privacy" && (
            <PrivacyConsoleSection
              daemonConnected={daemonReady}
              pairedDeviceCount={pairedDevices.length}
              audit={privacyAudit}
              auditError={sectionErrors.privacy}
              onShredCompartment={onShredCompartment}
              onNotify={onNotify}
            />
          )}

          {tab === "backup" && (
            <BackupDownloadSection daemonReady={daemonReady} onNotify={onNotify} />
          )}
        </div>
      </div>
    </div>
  );
}
