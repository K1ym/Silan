import { OperationError, type ServiceContext } from "@terminus-ai/sdk/service";
import app from "../../schema";
import { createBlock, createPage, exportMarkdown, findPages, importMarkdown, refuse } from "../model/operations";
import { Slice } from "./slice";

/* Notes' server: what agents do in a person's Notes with no Notes window
   open (schema.ts `runs: "server"`, `from: ["agents"]`). Each operation
   reads the part of the person's Notes it works on (./slice.ts), runs as
   the window would (src/model/operations.ts), and writes what it changed —
   keeping each page it changes in its history first, since no window's
   undo saw the change. A refusal is the operation's own, its code what
   agents branch on. */

/** Runs `operation` on the person's Notes, its refusals answered as
 *  refusals rather than as the server failing. */
async function inNotes<T>(ctx: ServiceContext, options: { write?: boolean }, operation: (slice: Slice) => Promise<T>): Promise<T> {
  try {
    return await operation(await Slice.open(ctx, options));
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && !(error instanceof OperationError)) throw new OperationError(code, (error as Error).message);
    throw error;
  }
}

/** A page to write in: its paragraphs, the pages they link to, and its
 *  history, which keeps it as it was. */
async function writingIn(slice: Slice, pageId: string): Promise<void> {
  await slice.readBody(pageId);
  await slice.readHistory(pageId);
}

export default app.server({
  findPages: (input, ctx) => inNotes(ctx, {}, async (slice) => {
    await slice.readAllPages();
    return findPages(slice, input);
  }),

  exportMarkdown: (input, ctx) => inNotes(ctx, {}, async (slice) => {
    await slice.readBody(input.page_id);
    if (input.version_id !== undefined) await slice.readHistory(input.page_id);
    return exportMarkdown(slice, input);
  }),

  createPage: (input, ctx) => inNotes(ctx, { write: true }, async (slice) => {
    if (input.parent_id === undefined) {
      if (ctx.spaceId) refuse("bad_request", "In a shared space, a page goes inside one of its pages: give parent_id.");
      await slice.readRoots();
    } else {
      await writingIn(slice, input.parent_id);
      // A link to the page goes at the end of a document's words.
      if (slice.state.pages[input.parent_id]?.kind === "document") slice.checkpoint(input.parent_id);
    }
    const made = createPage(slice, input);
    await slice.save();
    return made;
  }),

  createBlock: (input, ctx) => inNotes(ctx, { write: true }, async (slice) => {
    await writingIn(slice, input.page_id);
    // The pages its words name, as the window would find them.
    const named = [input.target_page_id, ...(input.content ?? []).map((run) => run.mention?.page_id)];
    await slice.readPages(named.filter((id): id is string => Boolean(id)));
    slice.checkpoint(input.page_id);
    const made = createBlock(slice, input);
    await slice.save();
    return made;
  }),

  importMarkdown: (input, ctx) => inNotes(ctx, { write: true }, async (slice) => {
    await writingIn(slice, input.page_id);
    slice.checkpoint(input.page_id);
    const made = importMarkdown(slice, input);
    await slice.save();
    return made;
  }),
});
