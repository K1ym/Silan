import { defineRule, type ESTree } from "@oxlint/plugins";
import * as Option from "effect/Option";

import { getPropertyName, isIdentifier, unwrapExpression } from "../utils.ts";

const MOUNT_WORD = /\bmount\b/;
const ATOM_MAKER_METHODS = new Set(["make", "readable", "writable"]);
const STATE_ATOM_NAME = /^(?:stateAtom|[a-z][A-Za-z0-9]*StateAtom)$/;

type FunctionNode = ESTree.Function | ESTree.ArrowFunctionExpression;

interface AtomGetterFrame {
  readonly kind: "atom";
  readonly getName: string;
  readonly stateAliases: Map<string, string>;
  readonly mountNodes: Array<ESTree.CallExpression>;
  readonly stateReads: Array<{ readonly node: ESTree.CallExpression; readonly name: string }>;
}

type Frame = AtomGetterFrame | { readonly kind: "isolated" } | { readonly kind: "passthrough" };

function getStaticPropertyName(member: ESTree.MemberExpression): Option.Option<string> {
  if (member.computed && member.property.type !== "Literal") return Option.none();
  return getPropertyName(member.property);
}

function isAtomFactoryCall(node: ESTree.CallExpression): boolean {
  const callee = unwrapExpression(node.callee);
  if (Option.isNone(callee) || callee.value.type !== "MemberExpression") return false;
  const property = getStaticPropertyName(callee.value);
  if (Option.isNone(property)) return false;
  if (property.value === "atom") return true;
  return (
    isIdentifier(unwrapExpression(callee.value.object), "Atom") &&
    ATOM_MAKER_METHODS.has(property.value)
  );
}

function patternBindsName(pattern: ESTree.Node, name: string): boolean {
  if (pattern.type === "Identifier") return pattern.name === name;
  if (pattern.type === "AssignmentPattern") return patternBindsName(pattern.left, name);
  if (pattern.type === "RestElement") return patternBindsName(pattern.argument, name);
  if (pattern.type === "ArrayPattern") {
    return pattern.elements.some((element) => element !== null && patternBindsName(element, name));
  }
  if (pattern.type === "ObjectPattern") {
    return pattern.properties.some((property) =>
      property.type === "RestElement"
        ? patternBindsName(property.argument, name)
        : patternBindsName(property.value, name),
    );
  }
  return false;
}

function extractStateAtomName(
  node: unknown,
  stateAliases: ReadonlyMap<string, string>,
): Option.Option<string> {
  const unwrapped = unwrapExpression(node);
  if (Option.isNone(unwrapped)) return Option.none();
  const expr = unwrapped.value;
  if (expr.type === "CallExpression") {
    return extractStateAtomName(expr.callee, stateAliases);
  }
  if (expr.type === "Identifier") {
    if (STATE_ATOM_NAME.test(expr.name)) return Option.some(expr.name);
    const aliased = stateAliases.get(expr.name);
    return aliased !== undefined ? Option.some(aliased) : Option.none();
  }
  if (expr.type === "MemberExpression") {
    const property = getStaticPropertyName(expr);
    if (Option.isSome(property)) {
      if (STATE_ATOM_NAME.test(property.value)) return property;
      if (property.value === "pipe") return extractStateAtomName(expr.object, stateAliases);
    }
  }
  return Option.none();
}

function activeAtomFrame(frames: ReadonlyArray<Frame>): AtomGetterFrame | undefined {
  for (let i = frames.length - 1; i >= 0; i -= 1) {
    const frame = frames[i];
    if (!frame) continue;
    if (frame.kind === "atom") return frame;
    if (frame.kind === "isolated") return undefined;
  }
  return undefined;
}

function buildMessage(stateAtomName: string): string {
  return (
    `Do not both read \`${stateAtomName}\` via \`get(...)\` and call \`get.mount(...)\` in the same atom getter. ` +
    `Updating \`${stateAtomName}\` while a mounted query or stream atom settles synchronously re-runs this atom ` +
    `and can trigger an infinite re-entrancy loop (unmounting and re-entering the mounted atom). ` +
    `Extract \`get.mount(...)\` into a dedicated keeper/sync atom that only reads capability/access gates and returns a boolean, ` +
    `then read that sync atom alongside \`get(${stateAtomName}(...))\` in this reader atom.`
  );
}

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow reading stateAtom (or *StateAtom) via get(...) and calling get.mount(...) in the same atom getter.",
    },
    schema: [],
  },
  create(context) {
    if (!MOUNT_WORD.test(context.sourceCode.text)) return {};

    const atomGetters = new WeakMap<ESTree.Node, string>();
    const isolatedAtomBodies = new WeakSet<ESTree.Node>();
    const frames: Array<Frame> = [];

    const enterFunction = (node: FunctionNode) => {
      const getName = atomGetters.get(node);
      if (getName !== undefined) {
        frames.push({
          kind: "atom",
          getName,
          stateAliases: new Map(),
          mountNodes: [],
          stateReads: [],
        });
        return;
      }
      if (isolatedAtomBodies.has(node)) {
        frames.push({ kind: "isolated" });
        return;
      }
      const current = activeAtomFrame(frames);
      if (current && node.params.some((param) => patternBindsName(param, current.getName))) {
        frames.push({ kind: "isolated" });
        return;
      }
      frames.push({ kind: "passthrough" });
    };

    const exitFunction = () => {
      const frame = frames.pop();
      if (frame?.kind !== "atom") return;
      const firstMount = frame.mountNodes[0];
      const firstStateRead = frame.stateReads[0];
      if (!firstMount || !firstStateRead) return;
      context.report({
        node: firstMount,
        message: buildMessage(firstStateRead.name),
      });
    };

    return {
      CallExpression(node) {
        if (isAtomFactoryCall(node) && node.arguments.length >= 1) {
          const firstArg = unwrapExpression(node.arguments[0]);
          if (
            Option.isSome(firstArg) &&
            (firstArg.value.type === "ArrowFunctionExpression" ||
              firstArg.value.type === "FunctionExpression")
          ) {
            const firstParam = firstArg.value.params[0];
            if (firstParam?.type === "Identifier") {
              atomGetters.set(firstArg.value, firstParam.name);
            } else {
              isolatedAtomBodies.add(firstArg.value);
            }
          }
        }

        const frame = activeAtomFrame(frames);
        if (!frame) return;

        const callee = unwrapExpression(node.callee);
        if (Option.isNone(callee)) return;

        if (
          callee.value.type === "MemberExpression" &&
          isIdentifier(unwrapExpression(callee.value.object), frame.getName) &&
          Option.exists(getStaticPropertyName(callee.value), (name) => name === "mount")
        ) {
          frame.mountNodes.push(node);
          return;
        }

        if (
          callee.value.type === "Identifier" &&
          callee.value.name === frame.getName &&
          node.arguments.length >= 1
        ) {
          const stateName = extractStateAtomName(node.arguments[0], frame.stateAliases);
          if (Option.isSome(stateName)) {
            frame.stateReads.push({ node, name: stateName.value });
          }
        }
      },
      VariableDeclarator(node) {
        const frame = activeAtomFrame(frames);
        if (!frame || node.id.type !== "Identifier" || node.init === null) return;
        const aliased = extractStateAtomName(node.init, frame.stateAliases);
        if (Option.isSome(aliased)) {
          frame.stateAliases.set(node.id.name, aliased.value);
        }
      },
      ArrowFunctionExpression: enterFunction,
      "ArrowFunctionExpression:exit": exitFunction,
      FunctionExpression: enterFunction,
      "FunctionExpression:exit": exitFunction,
      FunctionDeclaration: enterFunction,
      "FunctionDeclaration:exit": exitFunction,
    };
  },
});
