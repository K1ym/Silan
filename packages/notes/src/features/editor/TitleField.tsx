/* oxlint-disable react/no-array-index-key -- Repeated runs can have identical text and marks and keep their position within the title. */
import type { InlineContent } from "../../core/types.ts";
import { NAME_GRAMMAR, RichField, type RichFieldProps } from "./RichField.tsx";

export function TitleField(props: Omit<RichFieldProps, "grammar">) {
  return <RichField grammar={NAME_GRAMMAR} {...props} />;
}

/** A name drawn at rest — in a table's or a list's row, on a card: its words,
 *  the linked ones marked as links (`data-href`), which the place opens on a
 *  click through `linkedWordsAt`. */
export function NameWords({ content }: { content: InlineContent }) {
  return (
    <>
      {content.map((run, index) =>
        run.marks?.link ? (
          <span key={index} className="name-link" data-href={run.marks.link}>
            {run.text}
          </span>
        ) : (
          run.text
        ),
      )}
    </>
  );
}

/** The link of the linked words a click landed on, if it landed on some. */
export function linkedWordsAt(target: EventTarget | null): string | null {
  return (
    (target as Element | null)?.closest?.<HTMLElement>(".name-link[data-href]")?.dataset.href ??
    null
  );
}
