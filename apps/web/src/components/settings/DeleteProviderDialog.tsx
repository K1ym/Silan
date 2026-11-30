import type { ProviderDriverKind } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { formatRuntimeBytes, providerCredentialsPathHint } from "./providerManagement.logic";

export interface DeleteProviderDialogProps {
  readonly open: boolean;
  readonly driverKind: ProviderDriverKind;
  readonly displayName: string;
  readonly accentColor?: string | undefined;
  readonly acpRegistryAgentId?: string | undefined;
  readonly acpRegistryIconUrl?: string | undefined;
  readonly hasManagedRuntime: boolean;
  readonly managedRuntimeBytes?: number | null | undefined;
  readonly isDeleting?: boolean | undefined;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: (options: { readonly deleteManagedRuntime: boolean }) => void;
}

export function DeleteProviderDialog({
  open,
  driverKind,
  displayName,
  accentColor,
  acpRegistryAgentId,
  acpRegistryIconUrl,
  hasManagedRuntime,
  managedRuntimeBytes,
  isDeleting = false,
  onOpenChange,
  onConfirm,
}: DeleteProviderDialogProps) {
  const gt = useGT();
  const [deleteRuntime, setDeleteRuntime] = useState(hasManagedRuntime);
  const formattedBytes = formatRuntimeBytes(managedRuntimeBytes);
  const credentialsHint = providerCredentialsPathHint(driverKind);

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!isDeleting) onOpenChange(nextOpen);
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2.5 text-base font-medium">
              <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg border border-border bg-(--silan-side-panel)">
                <ProviderInstanceIcon
                  driverKind={driverKind}
                  displayName={displayName}
                  accentColor={accentColor}
                  acpRegistryAgentId={acpRegistryAgentId}
                  acpRegistryIconUrl={acpRegistryIconUrl}
                  iconClassName="size-4"
                />
              </span>
              <span className="min-w-0 truncate">
                {gt("Delete {provider}?", { provider: displayName })}
              </span>
            </span>
          </DialogTitle>
          <DialogDescription className="sr-only">
            {gt("Confirm removing {provider} from Silan.", { provider: displayName })}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="space-y-3 text-sm">
            {hasManagedRuntime ? (
              <>
                <p className="leading-relaxed text-foreground">
                  <T>
                    This removes <Var>{displayName}</Var> from Silan&apos;s provider list. You can
                    add it back anytime from Add provider.
                  </T>
                </p>

                <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border bg-silan-mist px-3 py-2.5">
                  <span className="mt-0.5 shrink-0">
                    <Checkbox
                      checked={deleteRuntime}
                      disabled={isDeleting}
                      onCheckedChange={(checked) => setDeleteRuntime(Boolean(checked))}
                      aria-label={gt("Also delete runtime files downloaded by Silan")}
                    />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-foreground">
                      <T>Also delete runtime files downloaded by Silan</T>
                    </span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">
                      {formattedBytes ? (
                        <T>
                          Frees about <Var>{formattedBytes}</Var> of disk space (Silan-managed
                          files)
                        </T>
                      ) : (
                        <T>Removes runtime files stored in Silan&apos;s managed directory</T>
                      )}
                    </span>
                  </span>
                </label>

                <p className="text-xs leading-relaxed text-muted-foreground">
                  {credentialsHint ? (
                    <T>
                      Your account sign-in state (such as{" "}
                      <code className="font-mono text-foreground/85">
                        <Var>{credentialsHint}</Var>
                      </code>
                      ) will not be deleted.
                    </T>
                  ) : (
                    <T>Your account sign-in state will not be deleted.</T>
                  )}
                </p>
              </>
            ) : (
              <>
                <p className="leading-relaxed text-foreground">
                  <T>
                    This only removes <Var>{displayName}</Var> from Silan&apos;s list and will not
                    automatically add it back. You can still add it manually from Add provider
                    later.
                  </T>
                </p>

                <p className="text-xs leading-relaxed text-muted-foreground">
                  {credentialsHint ? (
                    <T>
                      Installed programs on this device and your sign-in state (
                      <code className="font-mono text-foreground/85">
                        <Var>{credentialsHint}</Var>
                      </code>
                      ) will not be affected.
                    </T>
                  ) : (
                    <T>
                      Installed programs on this device and your account sign-in state will not be
                      affected.
                    </T>
                  )}
                </p>
              </>
            )}
          </div>
        </DialogPanel>

        <DialogFooter>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isDeleting}
            onClick={() => onOpenChange(false)}
          >
            <T>Cancel</T>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="destructive"
            disabled={isDeleting}
            onClick={() => onConfirm({ deleteManagedRuntime: hasManagedRuntime && deleteRuntime })}
          >
            {isDeleting ? <T>Deleting…</T> : <T>Delete</T>}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
