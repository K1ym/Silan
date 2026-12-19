import { useEffect, useRef, useState, type FormEvent } from "react";
import { Lock, WarningCircle } from "@/ui/icons";
import { Button } from "@/ui/Button";
import { Input } from "@/ui/Input";
import { SilanLogo } from "@/ui/SilanLogo";
import type { ActionOutcome } from "@/types/domain";

/**
 * Zero-Token Browser Session Gate (`POST /api/auth/session`):
 * - Exchanges a daemon access token once over HTTPS/loopback JSON POST for an
 *   `HttpOnly; SameSite=Strict` `silan_session` Cookie.
 * - Never stores the raw token in localStorage/sessionStorage and clears input state immediately.
 */
export function AuthGateScreen({
  daemonVersion,
  onLogin,
}: {
  daemonVersion: string | null;
  onLogin: (token: string) => Promise<ActionOutcome>;
}) {
  const [tokenInput, setTokenInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    return () => {
      setTokenInput("");
    };
  }, []);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const raw = tokenInput.trim();
    if (!raw || busy) return;
    setBusy(true);
    setErrorMsg(null);
    setTokenInput("");
    const res = await onLogin(raw);
    setBusy(false);
    if (!res.ok) {
      setErrorMsg(res.message);
      window.requestAnimationFrame(() => inputRef.current?.focus());
    }
  };

  return (
    <div className="flex h-full w-full items-center justify-center bg-page px-5 py-10 text-ink">
      <div className="anim-fade-up mat-sheet w-full max-w-[408px] rounded-sheet p-6 shadow-raised">
        <div className="flex flex-col items-center text-center">
          <div className="mat-glass-rail flex size-12 items-center justify-center rounded-drawer">
            <SilanLogo size={30} variant="cobalt" />
          </div>
          <h1 className="mt-4 font-display text-heading font-title tracking-display leading-heading text-ink">
            解锁 Silan 工作台
          </h1>
          <p className="mt-1.5 text-ui leading-relaxed text-ink-3">
            输入本机 Silan 宿主令牌以建立 HttpOnly 安全会话，浏览器端不留存任何明文密钥。
          </p>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-6 flex flex-col gap-3">
          <label className="flex flex-col gap-1.5">
            <span className="flex items-center gap-1.5 text-meta font-medium text-ink-2">
              <Lock size={13} className="text-ink-3" />
              <span>宿主访问令牌</span>
            </span>
            <Input
              ref={inputRef}
              type="password"
              tone="page"
              mono
              autoComplete="current-password"
              value={tokenInput}
              disabled={busy}
              onChange={(e) => {
                setTokenInput(e.target.value);
                if (errorMsg) setErrorMsg(null);
              }}
              placeholder="粘贴 silan daemon.token"
              aria-label="宿主访问令牌"
            />
          </label>

          {errorMsg && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-control border border-line-danger bg-red-tint px-3 py-2 text-meta text-ink"
            >
              <WarningCircle size={14} className="mt-0.5 shrink-0 text-red" />
              <span>{errorMsg}</span>
            </div>
          )}

          <Button
            type="submit"
            variant="primary"
            size="md"
            disabled={!tokenInput.trim() || busy}
            className="mt-1 w-full justify-center"
          >
            {busy ? "校验会话中…" : "建立安全会话"}
          </Button>
        </form>

        <div className="mt-5 border-t border-line-soft pt-3.5 text-center font-mono text-micro text-ink-4">
          {daemonVersion ? `Silan Daemon ${daemonVersion}` : "Silan Local-First Agent OS"} · SameSite=Strict Cookie
        </div>
      </div>
    </div>
  );
}
