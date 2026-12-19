import { useState } from "react";
import { DownloadSimple, ShieldWarning } from "@/ui/icons";
import type { PrivacyAuditResponse } from "@/api/silanTypes";
import { formatRelativeTime } from "@/hooks/daemonMappers";
import { Button } from "@/ui/Button";
import { Input } from "@/ui/Input";
import { SilanUiIcon } from "@/ui/SilanUiIcon";

export function PrivacyConsoleSection({
  daemonConnected,
  pairedDeviceCount,
  audit,
  auditError,
  onShredCompartment,
  onNotify,
}: {
  daemonConnected: boolean;
  pairedDeviceCount: number;
  audit: PrivacyAuditResponse | null;
  auditError?: string;
  onShredCompartment: (compartmentId: string) => Promise<{ ok: boolean; message: string }>;
  onNotify: (msg: string) => void;
}) {
  const [confirmTarget, setConfirmTarget] = useState<{ id: string; label: string } | null>(null);
  const [typedConfirm, setTypedConfirm] = useState("");
  const [shredding, setShredding] = useState(false);

  const spaceCompartments = audit?.compartments ?? [];
  const botCompartments = audit?.botCompartments ?? [];
  const totalCompartments = spaceCompartments.length + botCompartments.length;

  const logs = (audit?.memoryAccessLog ?? []).slice(0, 12).map((l) => ({
    id: l.id,
    actor: l.actorId,
    action: `${l.operation} (${l.layer} · ${l.resultCount} 条${l.crossSpace ? " · 跨舱" : ""})`,
    space: l.targetSpaceId ?? l.callerSpaceId ?? "全局",
    time: formatRelativeTime(l.timestampMs),
  }));

  const executeShred = async () => {
    if (!confirmTarget || typedConfirm.trim() !== confirmTarget.id) return;
    setShredding(true);
    const res = await onShredCompartment(confirmTarget.id);
    setShredding(false);
    setConfirmTarget(null);
    setTypedConfirm("");
    onNotify(res.message);
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-title font-medium text-ink">隐私边界与访问审计</h2>
          <p className="mt-1 text-ui text-ink-3">
            清楚掌握哪个窗口、设备或 Bot 读过哪条记忆；不可逆涉密物理碎钥仅在此处显式开放。
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            if (daemonConnected && audit) {
              const blob = new Blob([JSON.stringify(audit, null, 2)], { type: "application/json" });
              const url = URL.createObjectURL(blob);
              const a = document.createElement("a");
              a.href = url;
              a.download = `silan-privacy-audit-${Date.now()}.json`;
              a.click();
              URL.revokeObjectURL(url);
              onNotify("已导出当前宿主的隐私访问审计 JSON");
            } else {
              onNotify("本地宿主未就绪，暂无法导出隐私审计日志");
            }
          }}
        >
          <DownloadSimple size={13} />
          <span>导出审计</span>
        </Button>
      </div>

      {auditError && (
        <div className="flex items-start gap-2.5 rounded-card border border-line-danger bg-red-tint px-4 py-3 text-ui text-ink">
          <ShieldWarning size={15.5} className="mt-0.5 shrink-0 text-red" />
          <span>隐私审计接口读取失败（{auditError}），以下隔离舱与审计状态当前不可验证。</span>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-3">
        {[
          {
            label: "受保护隔离舱",
            value: auditError
              ? "读取失败"
              : daemonConnected && audit
                ? `${totalCompartments} 个隔离舱`
                : "待同步",
          },
          {
            label: "已配对外部设备",
            value: `${pairedDeviceCount} 台（窄权限）`,
          },
          {
            label: "审计链与纪元",
            value: auditError
              ? "读取失败"
              : daemonConnected && audit
                ? `${audit.ring0ChainValid ? "完整" : "异常"} · Epoch ${audit.authorityEpoch}`
                : "待同步",
          },
        ].map((s) => (
          <div key={s.label} className="mat-card-subtle rounded-card p-3.5">
            <div className="text-meta text-ink-3">{s.label}</div>
            <div className="mt-1 text-read font-medium text-ink tabular-nums">{s.value}</div>
          </div>
        ))}
      </div>

      <div>
        <div className="mb-2 text-meta font-medium text-ink-3">最近跨舱与记忆访问记录</div>
        <div className="mat-card-subtle divide-y divide-line-soft rounded-card">
          {logs.map((log) => (
            <div key={log.id} className="flex items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <div className="truncate text-ui text-ink">
                  <span className="font-medium">{log.actor}</span> · {log.action}
                </div>
                <div className="mt-0.5 text-meta text-ink-3">{log.space}</div>
              </div>
              <span className="shrink-0 text-meta text-ink-3 tabular-nums">{log.time}</span>
            </div>
          ))}
          {logs.length === 0 && (
            <div className="px-4 py-5 text-center text-meta text-ink-3">
              {auditError
                ? `隐私访问日志读取失败（${auditError}）`
                : "当前宿主暂无跨舱或记忆访问记录"}
            </div>
          )}
        </div>
      </div>

      {/* Dedicated Irreversible Physical Crypto-Shredding Valve (Strictly inside Privacy Console) */}
      <div className="rounded-card border border-line-danger bg-red-tint p-4">
        <div className="flex items-start gap-2.5">
          <SilanUiIcon name="forget" size={16} className="mt-0.5 shrink-0 text-red" />
          <div className="min-w-0 flex-1">
            <div className="text-ui font-medium text-ink">彻底遗忘 · 涉密隔离舱不可逆碎钥</div>
            <p className="mt-1 text-meta leading-relaxed text-ink-2">
              日常整理请使用空间 / Bot / 记忆页面的可逆「归档降权」。仅在清理 NDA 涉密或敏感数据时，在此销毁对应隔离舱的加密密钥与全部投影（执行后永久不可恢复）。
            </p>
          </div>
        </div>

        {daemonConnected && totalCompartments > 0 ? (
          <div className="mt-3.5 divide-y divide-line-soft rounded-popover border border-line bg-surface">
            {[
              ...spaceCompartments.map((c) => ({
                id: c.compartmentId,
                label: `空间 · ${c.spaceName}`,
                state: c.lifecycleState === "archived" ? "已归档" : "活跃",
                holds: c.activeLegalHolds,
              })),
              ...botCompartments.map((b) => ({
                id: b.compartmentId,
                label: `Bot · ${b.botName} (@${b.handle})`,
                state: b.lifecycleState === "archived" ? "已归档" : "活跃",
                holds: b.activeLegalHolds,
              })),
            ].map((item) => (
              <div
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-ui text-ink">
                    <span className="truncate font-medium">{item.label}</span>
                    <span className="rounded-badge bg-inset px-1.5 py-0.5 text-micro text-ink-3">
                      {item.state}
                    </span>
                  </div>
                  <div className="mt-0.5 font-mono text-micro text-ink-3">{item.id}</div>
                </div>
                <button
                  type="button"
                  disabled={item.holds > 0}
                  onClick={() => {
                    setConfirmTarget({ id: item.id, label: item.label });
                    setTypedConfirm("");
                  }}
                  className="inline-flex h-7 items-center gap-1 rounded-control border border-line-danger px-2.5 text-meta font-medium text-red transition-colors hover:bg-red-tint disabled:opacity-40"
                >
                  <SilanUiIcon name="forget" size={13} />
                  <span>{item.holds > 0 ? "存在冻结保全" : "彻底遗忘"}</span>
                </button>
              </div>
            ))}
          </div>
        ) : (
          <div className="mt-3 rounded-popover border border-line-soft bg-surface px-3.5 py-2.5 text-meta text-ink-3">
            连接本机 Silan 宿主后，可在此逐舱查验并触发不可逆加密碎钥销毁。
          </div>
        )}

        {confirmTarget && (
          <div className="mt-3 rounded-popover border border-line-danger bg-surface p-3.5 shadow-card">
            <div className="text-ui font-medium text-red">
              二次确认：永久销毁「{confirmTarget.label}」
            </div>
            <p className="mt-1 text-meta text-ink-2">
              请输入隔离舱编号 <code className="font-mono text-ink">{confirmTarget.id}</code> 以确认不可逆物理碎钥：
            </p>
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <Input
                uiSize="sm"
                tone="page"
                mono
                value={typedConfirm}
                onChange={(e) => setTypedConfirm(e.target.value)}
                placeholder={confirmTarget.id}
                aria-label="输入隔离舱编号确认碎钥"
                className="min-w-[200px] flex-1 focus:border-red"
              />
              <Button variant="ghost" size="sm" onClick={() => setConfirmTarget(null)}>
                取消
              </Button>
              <button
                type="button"
                disabled={shredding || typedConfirm.trim() !== confirmTarget.id}
                onClick={() => void executeShred()}
                className="inline-flex h-8 items-center rounded-control bg-red-solid px-3 text-meta font-medium text-on-danger transition-opacity disabled:opacity-40"
              >
                {shredding ? "销毁中…" : "确认不可逆销毁"}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
