import { sameValue } from "../core/workspace-history.ts";
import type { NotePage, WorkspaceMutation } from "../core/types.ts";

export function pageChanges(
  pageId: string,
  before: NotePage | undefined,
  after: NotePage | undefined,
): WorkspaceMutation[] {
  if (before === after) return [];
  const path = ["pages", pageId];
  if (!after) return [{ type: "delete", path }];
  if (!before) return [{ type: "set", path, value: after }];

  const { block_tree: oldTree, ...oldFields } = before;
  const { block_tree: tree, ...fields } = after;
  const changes = (base: string[], old: object, next: object): WorkspaceMutation[] => {
    const previous = new Map(Object.entries(old));
    const values = new Map(Object.entries(next));
    return [...new Set([...previous.keys(), ...values.keys()])].flatMap(
      (key): WorkspaceMutation[] => {
        const value: unknown = values.get(key);
        if (sameValue(previous.get(key), value)) return [];
        const path = [...base, key];
        return value === undefined ? [{ type: "delete", path }] : [{ type: "set", path, value }];
      },
    );
  };
  return [
    ...changes(path, oldFields, fields),
    ...changes([...path, "block_tree", "by_id"], oldTree.by_id, tree.by_id),
  ];
}
