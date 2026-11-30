import { type EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useState } from "react";
import { environmentCatalog } from "../../connection/catalog";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { useAtomCommand } from "../../state/use-atom-command";
import { DeviceOfflineCard } from "../../components/cloud/SilanConnectErrorCard";
import { Empty, EmptyHeader, EmptyTitle } from "../../components/ui/empty";
import type { Selection } from "./types";

export function SilanStatus({
  status,
  environmentId,
  onSelectEnvironment,
}: {
  readonly status: Exclude<Selection["status"], "ready">;
  readonly environmentId?: EnvironmentId | null;
  readonly onSelectEnvironment?: (id: EnvironmentId) => void;
}) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const retryNow = useAtomCommand(environmentCatalog.retryNow, { reportFailure: false });
  const [reconnecting, setReconnecting] = useState(false);

  if (status === "offline") {
    const targetEnvironment =
      environmentId != null
        ? environments.find((env) => env.environmentId === environmentId)
        : undefined;
    const machineName = targetEnvironment?.label ?? gt("This computer");
    const canBackToLocal =
      primaryEnvironmentId !== null &&
      environmentId != null &&
      environmentId !== primaryEnvironmentId &&
      onSelectEnvironment !== undefined;
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <DeviceOfflineCard
          className="w-full max-w-[360px]"
          machineName={machineName}
          reconnecting={reconnecting}
          {...(canBackToLocal
            ? { onBackToLocal: () => onSelectEnvironment(primaryEnvironmentId) }
            : {})}
          {...(environmentId != null
            ? {
                onReconnectNow: () => {
                  setReconnecting(true);
                  void retryNow(environmentId).finally(() => setReconnecting(false));
                },
              }
            : {})}
        />
      </div>
    );
  }

  const message = {
    loading: gt("Connecting to Silan…"),
    unsupported: gt("This computer does not support Silan conversations."),
    "access-denied": gt("Silan conversations are available to the computer owner."),
    "select-environment": gt("Choose a computer for Silan."),
  }[status];
  return (
    <Empty className="flex-1">
      <EmptyHeader>
        <EmptyTitle>{message}</EmptyTitle>
      </EmptyHeader>
    </Empty>
  );
}
