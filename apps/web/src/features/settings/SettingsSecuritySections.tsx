import { useEffect, useState } from "react";
import { ArrowsClockwise, Copy, DeviceMobile, Key, Lock, Plus, X } from "@/ui/icons";
import { silanClient } from "@/api/silanClient";
import { Button } from "@/ui/Button";
import { Input } from "@/ui/Input";
import { redactAllSecrets } from "@/lib/promptHelpers";
import type { PairedDeviceRecord, SpaceItem, VaultKeyRecord } from "@/types/domain";

export function VaultSection({
  daemonReady,
  spaces,
  keys,
  onRefreshDaemon,
  onNotify,
}: {
  daemonReady: boolean;
  spaces: SpaceItem[];
  keys: VaultKeyRecord[];
  onRefreshDaemon: () => Promise<boolean>;
  onNotify: (msg: string) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [label, setLabel] = useState("");
  const [rawSecret, setRawSecret] = useState("");
  const [selectedSpaceId, setSelectedSpaceId] = useState<string>("");
  const [saving, setSaving] = useState(false);

  useEffect(() => () => setRawSecret(""), []);

  const closeFormCleanly = () => {
    setLabel("");
    setRawSecret("");
    setSelectedSpaceId("");
    setAdding(false);
  };

  const saveKey = async () => {
    if (!daemonReady) {
      onNotify("本地宿主未就绪，无法写入凭据安全箱");
      return;
    }
    const cleanLabel = label.trim();
    const v = rawSecret.trim();
    if (!cleanLabel || v.length < 8) {
      onNotify("请填写凭据名称并粘贴完整密钥");
      return;
    }
    if (redactAllSecrets(cleanLabel).redactedCount > 0) {
      setLabel("");
      onNotify("检测到疑似凭据原文粘贴进了名称栏，已拦截并清空");
      return;
    }
    const normalizedName = cleanLabel.toUpperCase().replace(/\s+/g, "_");
    setRawSecret("");
    setSaving(true);
    try {
      await silanClient.storeSecret({
        name: normalizedName,
        value: v,
        kind: "api_key",
        spaceId: selectedSpaceId || null,
      });
      closeFormCleanly();
      await onRefreshDaemon();
      onNotify(`已写入本机安全箱（不回传明文）：${normalizedName}`);
    } catch (err) {
      setRawSecret("");
      onNotify(`写入安全箱失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally {
      setSaving(false);
    }
  };

  const activeSpaces = spaces.filter((s) => s.lifecycleState !== "archived");

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-title font-medium text-ink">凭据安全箱</h2>
          <p className="mt-1 text-ui text-ink-3">
            API Key 与空间令牌直接写入本地宿主安全箱，对话层与前端永不保留或回显原文。
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          disabled={!daemonReady}
          onClick={() => (adding ? closeFormCleanly() : setAdding(true))}
        >
          <Plus size={13.5} />
          <span>{adding ? "收起表单" : "录入凭据"}</span>
        </Button>
      </div>

      {adding && (
        <div
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
            if (e.key === "Escape") {
              e.preventDefault();
              closeFormCleanly();
            }
          }}
          className="mat-card rounded-card p-4"
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-meta font-medium text-ink">凭据名称</label>
              <Input
                uiSize="sm"
                tone="field"
                mono
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="例：OPENAI_API_KEY"
              />
            </div>
            <div>
              <label className="mb-1 block text-meta font-medium text-ink">授权作用域</label>
              <select
                value={selectedSpaceId}
                onChange={(e) => setSelectedSpaceId(e.target.value)}
                className="h-8 w-full rounded-control border border-line bg-field px-2 text-ui text-ink outline-none focus:border-line-strong"
              >
                <option value="">全局安全箱（模型路由）</option>
                {activeSpaces.map((sp) => (
                  <option key={sp.id} value={sp.id}>
                    仅限空间：{sp.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="mt-3">
            <label className="mb-1 block text-meta font-medium text-ink">
              密钥原文（提交后立即清零表单，由本地宿主加密托管）
            </label>
            <Input
              uiSize="sm"
              tone="field"
              mono
              type="password"
              value={rawSecret}
              onChange={(e) => setRawSecret(e.target.value)}
              placeholder="sk-… / AIza… / ghp_…"
              autoComplete="off"
            />
          </div>

          <div className="mt-3.5 flex items-center justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={closeFormCleanly}>
              取消
            </Button>
            <Button variant="primary" size="sm" disabled={saving} onClick={() => void saveKey()}>
              {saving ? "写入中…" : "存入安全箱"}
            </Button>
          </div>
        </div>
      )}

      <div className="mat-card-subtle divide-y divide-line-soft rounded-card">
        {keys.map((k) => (
          <div key={k.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
            <div className="flex min-w-0 items-start gap-3">
              <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-control bg-surface text-ink-3 shadow-hairline">
                <Key size={14.5} />
              </span>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="truncate font-mono text-ui text-ink">{k.name}</span>
                  <span className="rounded-badge bg-inset px-1.5 py-0.5 font-mono text-micro text-ink-3">
                    {k.masked}
                  </span>
                </div>
                <div className="mt-0.5 text-meta text-ink-3">
                  {k.provider} · {k.scope} · {k.updatedAt}
                </div>
              </div>
            </div>

            <button
              type="button"
              disabled={!daemonReady}
              onClick={() => {
                void silanClient
                  .revokeSecret(k.id, k.spaceId ?? null)
                  .then(() => onRefreshDaemon())
                  .then(() => onNotify(`已在宿主安全箱吊销 ${k.name}`))
                  .catch((err) =>
                    onNotify(`吊销失败：${err instanceof Error ? err.message : "未知错误"}`),
                  );
              }}
              className="rounded-control px-2.5 py-1 text-meta text-red transition-colors hover:bg-red-tint disabled:opacity-40"
            >
              吊销
            </button>
          </div>
        ))}
        {keys.length === 0 && (
          <div className="px-4 py-6 text-center text-ui text-ink-3">
            安全箱中暂无已登记凭据
          </div>
        )}
      </div>
    </div>
  );
}

export function DevicesAndImeSection({
  daemonReady,
  spaces,
  devices,
  onRefreshDaemon,
  onNotify,
}: {
  daemonReady: boolean;
  spaces: SpaceItem[];
  devices: PairedDeviceRecord[];
  onRefreshDaemon: () => Promise<boolean>;
  onNotify: (msg: string) => void;
}) {
  const [pairOpen, setPairOpen] = useState(false);
  const [selectedSpaceId, setSelectedSpaceId] = useState<string>("");
  const [deviceLabel, setDeviceLabel] = useState("silan-ime");
  const [livePairUrl, setLivePairUrl] = useState<string | null>(null);
  const [issuing, setIssuing] = useState(false);

  const activeSpaces = spaces.filter((s) => s.lifecycleState !== "archived");

  const issuePairingToken = async () => {
    if (!daemonReady) {
      onNotify("本地宿主未就绪，无法签发配对令牌");
      return;
    }
    const targetSpace = selectedSpaceId || activeSpaces[0]?.id;
    if (!targetSpace) {
      onNotify("请先创建至少一个空间后再签发 silan-ime 授权令牌");
      return;
    }
    setIssuing(true);
    try {
      const grant = await silanClient.createImePairingToken({
        origin: window.location.origin,
        allowedSpaceIds: [targetSpace],
        deviceLabel: deviceLabel.trim() || "silan-ime",
      });
      setLivePairUrl(grant.pairUrl);
      onNotify("已签发一次性配对链接（60 秒有效）");
    } catch (err) {
      onNotify(`配对令牌签发失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally {
      setIssuing(false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-title font-medium text-ink">设备与 silan-ime 配对</h2>
          <p className="mt-1 text-ui text-ink-3">
            输入法仅授予最小空间窄权限，永不触碰本地文件、终端或凭据安全箱。
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          disabled={!daemonReady}
          onClick={() => {
            setPairOpen((v) => !v);
            setLivePairUrl(null);
          }}
        >
          {pairOpen ? <X size={13.5} /> : <Plus size={13.5} />}
          <span>{pairOpen ? "收起" : "签发配对令牌"}</span>
        </Button>
      </div>

      {pairOpen && (
        <div className="mat-card rounded-card p-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-meta font-medium text-ink">设备名称</label>
              <Input
                uiSize="sm"
                tone="field"
                value={deviceLabel}
                onChange={(e) => setDeviceLabel(e.target.value)}
                placeholder="例：我的平板 / 随身手机"
              />
            </div>
            <div>
              <label className="mb-1 block text-meta font-medium text-ink">授权空间</label>
              <select
                value={selectedSpaceId || activeSpaces[0]?.id || ""}
                onChange={(e) => setSelectedSpaceId(e.target.value)}
                className="h-8 w-full rounded-control border border-line bg-field px-2 text-ui text-ink outline-none focus:border-line-strong"
              >
                {activeSpaces.map((sp) => (
                  <option key={sp.id} value={sp.id}>
                    {sp.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="mt-3 flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1 text-meta text-ink-3">
              <Lock size={12} />
              硬件绑定 DPoP · 单次 60 秒有效
            </span>
            <Button variant="primary" size="sm" disabled={issuing} onClick={() => void issuePairingToken()}>
              <ArrowsClockwise size={12.5} className={issuing ? "animate-spin" : ""} />
              <span>{livePairUrl ? "重新签发" : "生成配对链接"}</span>
            </Button>
          </div>

          {livePairUrl && (
            <div className="mt-3 flex items-center justify-between gap-2 rounded-row border border-line bg-page px-3 py-2">
              <span className="min-w-0 flex-1 truncate font-mono text-meta text-ink">
                {livePairUrl}
              </span>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard
                    ?.writeText(livePairUrl)
                    .then(() => onNotify("已复制一次性配对链接"))
                    .catch(() => onNotify("复制失败，请手动选中复制"));
                }}
                className="inline-flex shrink-0 items-center gap-1 rounded-control px-2 py-1 text-meta text-ink-2 hover:bg-hover hover:text-ink"
              >
                <Copy size={12.5} />
                <span>复制</span>
              </button>
            </div>
          )}
        </div>
      )}

      <div className="mat-card-subtle divide-y divide-line-soft rounded-card">
        {devices.map((dev) => (
          <div key={dev.id} className="flex items-center justify-between gap-3 px-4 py-3.5">
            <div className="flex min-w-0 items-start gap-3">
              <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-control bg-surface text-ink-3 shadow-hairline">
                <DeviceMobile size={15} />
              </span>
              <div className="min-w-0">
                <div className="truncate text-ui font-medium text-ink">{dev.name}</div>
                <div className="mt-0.5 text-meta text-ink-3">{dev.scope}</div>
                <div className="mt-0.5 text-micro text-ink-4">{dev.active}</div>
              </div>
            </div>
            <button
              type="button"
              disabled={!daemonReady}
              onClick={() => {
                void silanClient
                  .revokeDevice(dev.id)
                  .then(() => onRefreshDaemon())
                  .then(() => onNotify(`已在宿主吊销设备「${dev.name}」并推进撤权纪元`))
                  .catch((err) =>
                    onNotify(`设备吊销失败：${err instanceof Error ? err.message : "未知错误"}`),
                  );
              }}
              className="shrink-0 rounded-control px-2.5 py-1 text-meta text-red transition-colors hover:bg-red-tint disabled:opacity-40"
            >
              立即吊销
            </button>
          </div>
        ))}
        {devices.length === 0 && (
          <div className="px-4 py-6 text-center text-ui text-ink-3">暂无已配对设备</div>
        )}
      </div>
    </div>
  );
}
