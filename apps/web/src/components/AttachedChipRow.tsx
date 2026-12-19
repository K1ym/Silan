import { ShieldCheck, X } from "@/ui/icons";
import type { AttachedChip } from "@/types/domain";

export type { AttachedChip };

export function AttachedChipRow({
  chips,
  secretHintCount,
  onRemoveChip,
}: {
  chips: AttachedChip[];
  secretHintCount: number;
  onRemoveChip: (chip: AttachedChip) => void;
}) {
  if (chips.length === 0 && secretHintCount <= 0) return null;

  return (
    <div className="mb-2 flex flex-wrap items-center gap-1.5">
      {chips.map((chip) => (
        <span
          key={chip.id}
          className="anim-pop-in inline-flex h-6 items-center gap-1.5 rounded-badge bg-surface pr-1 pl-2 text-meta text-ink-2 shadow-hairline"
        >
          {chip.secret && <ShieldCheck size={12.5} weight="duotone" className="text-green" />}
          <span className="max-w-48 truncate">{chip.label}</span>
          <button
            type="button"
            aria-label={`移除 ${chip.label}`}
            onClick={() => onRemoveChip(chip)}
            className="flex size-5 items-center justify-center rounded-badge text-ink-3 hover:bg-hover hover:text-ink max-sm:size-7"
          >
            <X size={11} />
          </button>
        </span>
      ))}
      {secretHintCount > 0 && (
        <span role="status" className="text-meta text-ink-3">
          已拦截明文凭据并替换为占位符（绝不落盘或外发）
        </span>
      )}
    </div>
  );
}
