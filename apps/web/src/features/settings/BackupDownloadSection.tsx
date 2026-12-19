import { useEffect, useState } from "react";
import { CheckCircle, DownloadSimple, Lock } from "@/ui/icons";
import { silanClient } from "@/api/silanClient";
import { Button } from "@/ui/Button";
import { Input } from "@/ui/Input";
import { Switch } from "@/ui/Switch";

/**
 * Browser Encrypted Backup Download (`POST /api/backup/download`):
 * - Streams an encrypted `.slnbk` snapshot directly to browser download.
 * - Immediately wipes the passphrase from component state after submission or unmount.
 */
export function BackupDownloadSection({
  daemonReady,
  onNotify,
}: {
  daemonReady: boolean;
  onNotify: (msg: string) => void;
}) {
  const [passphrase, setPassphrase] = useState("");
  const [confirmPassphrase, setConfirmPassphrase] = useState("");
  const [includeSecrets, setIncludeSecrets] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [lastSha, setLastSha] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      setPassphrase("");
      setConfirmPassphrase("");
    };
  }, []);

  const handleDownload = async () => {
    if (!daemonReady || downloading) return;
    if (passphrase.length < 8) {
      onNotify("加密备份口令至少需要 8 个字符");
      return;
    }
    if (passphrase !== confirmPassphrase) {
      onNotify("两次输入的加密口令不一致");
      return;
    }

    const secretCopy = passphrase;
    setPassphrase("");
    setConfirmPassphrase("");
    setDownloading(true);
    try {
      const res = await silanClient.downloadEncryptedBackup({
        passphrase: secretCopy,
        includeSecrets,
        confirmIncludeSecrets: includeSecrets,
      });
      const url = URL.createObjectURL(res.blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = res.filename;
      a.click();
      URL.revokeObjectURL(url);
      setLastSha(res.sha256);
      onNotify(`已生成加密备份 ${res.filename}（${(res.blob.size / 1024).toFixed(1)} KB）`);
    } catch (err) {
      onNotify(`加密备份下载失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h2 className="text-title font-medium text-ink">加密备份与开放导出</h2>
        <p className="mt-1 text-ui text-ink-3">
          全部记忆、动态笔记、空间裁决与对话历史均归你本地所有，可随时流式下载加密 `.slnbk` 快照或通过 CLI 无损导出。
        </p>
      </div>

      <div className="mat-card-subtle rounded-card p-4">
        <div className="flex items-center gap-2 text-ui font-medium text-ink">
          <Lock size={14.5} className="text-ink-3" />
          <span>一键下载加密快照（.slnbk）</span>
        </div>
        <p className="mt-1 text-meta leading-relaxed text-ink-3">
          备份口令仅用于本机宿主实时加密归档，不会落盘也不写入事件日志；下载完成后口令立即从界面清零。
        </p>

        <div className="mt-3.5 grid gap-2.5 sm:grid-cols-2">
          <Input
            type="password"
            uiSize="sm"
            tone="surface"
            autoComplete="new-password"
            disabled={!daemonReady || downloading}
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
            placeholder="设置归档口令（至少 8 位）"
            aria-label="备份加密口令"
          />
          <Input
            type="password"
            uiSize="sm"
            tone="surface"
            autoComplete="new-password"
            disabled={!daemonReady || downloading}
            value={confirmPassphrase}
            onChange={(e) => setConfirmPassphrase(e.target.value)}
            placeholder="再次确认归档口令"
            aria-label="确认备份加密口令"
          />
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <label className="flex items-center gap-2 text-meta text-ink-2">
            <Switch
              checked={includeSecrets}
              onChange={setIncludeSecrets}
              label="备份中包含密钥库密文"
            />
            <span>一并加密打包密钥库（默认不包含）</span>
          </label>

          <Button
            variant="primary"
            size="sm"
            disabled={!daemonReady || downloading || passphrase.length < 8}
            onClick={() => void handleDownload()}
          >
            <DownloadSimple size={13} />
            <span>{downloading ? "加密打包中…" : "下载加密备份"}</span>
          </Button>
        </div>

        {lastSha && (
          <div className="mt-3 flex items-center gap-1.5 rounded-control bg-green-tint px-3 py-2 font-mono text-micro text-green">
            <CheckCircle size={13} weight="duotone" className="shrink-0" />
            <span className="truncate">最近备份校验 SHA-256：{lastSha}</span>
          </div>
        )}
      </div>

      <div className="mat-card rounded-card p-4">
        <div className="text-ui font-medium text-ink">命令行开放导出与换机恢复</div>
        <p className="mt-1 text-meta leading-relaxed text-ink-3">
          如需导出人类可读的纯 Markdown + JSON 开放格式，或将 `.slnbk` 恢复到新设备，可在终端执行：
        </p>
        <div className="mt-3 flex flex-col gap-1.5 font-mono text-meta text-ink">
          <code className="rounded-control bg-page px-2.5 py-1.5 shadow-hairline">
            silan export open-format --out ./silan-export/
          </code>
          <code className="rounded-control bg-page px-2.5 py-1.5 shadow-hairline">
            silan backup restore --archive ./silan-backup.slnbk --target ./restored-data
          </code>
        </div>
      </div>
    </div>
  );
}
