import { currentIndex } from "./previewSearchResults";
import { lazy, Suspense, useRef, useState } from "react";
import { useGT } from "gt-react";
import { deleteDelimitedTrack, replaceDelimitedCell } from "@t3tools/shared/delimitedPreview";
import { FileSurfaceLoading } from "./fileSurfaceChrome";

const LargeTextViewer = lazy(() => import("./LargeTextViewer"));

interface Draft {
  row: number;
  column: number;
  source: string;
  delimiter: "," | ";" | "\t";
  initial: string;
}

export function DelimitedTablePreview(props: {
  readonly name: string;
  readonly text: string;
  readonly truncated: boolean;
  readonly delimiter: "," | "\t";
  readonly onCommitCell?: ((source: string, next: string) => boolean) | undefined;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState<Draft | null>(null);
  const draftValue = useRef("");
  const [failed, setFailed] = useState(false);
  const [edits, setEdits] = useState<{
    columnCount: number | undefined;
    deletedRows: number[];
    deletedColumns: number[];
    base: string;
    text: string;
    sizeBytes: number;
    rows: Map<number, Map<number, string>>;
  } | null>(null);
  // Keep the worker indexed by original coordinates across local edits and deletions.
  const current = edits?.text === props.text ? edits : null;
  const save = () => {
    if (!draft) return true;
    const value = draftValue.current;
    if (draft.initial !== value) {
      const next = replaceDelimitedCell(
        draft.source,
        draft.delimiter,
        currentIndex(draft.row, current?.deletedRows ?? []),
        currentIndex(draft.column, current?.deletedColumns ?? []),
        value,
        { detectCsv: false },
      );
      if (
        draft.source !== props.text ||
        next === null ||
        !props.onCommitCell?.(draft.source, next)
      ) {
        setFailed(true);
        return false;
      }
      const rows = new Map(current?.rows);
      rows.set(draft.row, new Map(rows.get(draft.row)).set(draft.column, value));
      setEdits({
        base: current?.base ?? props.text,
        text: next,
        sizeBytes: new Blob([next]).size,
        rows,
        columnCount: current?.columnCount,
        deletedRows: current?.deletedRows ?? [],
        deletedColumns: current?.deletedColumns ?? [],
      });
    }
    setDraft(null);
    setFailed(false);
    return true;
  };

  const focusEditor = (node: HTMLTextAreaElement | null) => {
    if (node) {
      node.value = draftValue.current;
      node.focus({ preventScroll: true });
    }
  };

  const renderCell = (
    row: number,
    column: number,
    value: string,
    delimiter: Draft["delimiter"],
  ) => {
    const active = draft?.row === row && draft.column === column;
    const label = gt("Edit cell ({row}, {column})", {
      row: currentIndex(row, current?.deletedRows ?? []) + 1,
      column: currentIndex(column, current?.deletedColumns ?? []) + 1,
    });
    const start = () => {
      if (active || (failed && draft)) return;
      draftValue.current = value;
      setDraft({ row, column, initial: value, source: props.text, delimiter });
    };
    return (
      <div className="grid min-h-full w-full">
        <button
          type="button"
          aria-label={label}
          className="col-start-1 row-start-1 flex w-full cursor-text items-start px-3 py-1.5 text-start wrap-anywhere [white-space:inherit] hover:bg-accent/40 focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-ring"
          aria-description={value}
          aria-hidden={active || undefined}
          tabIndex={active ? -1 : 0}
          onClick={start}
          onFocus={(event) => {
            if (
              event.relatedTarget instanceof HTMLTextAreaElement &&
              !event.currentTarget.parentElement?.contains(event.relatedTarget)
            )
              start();
          }}
        >
          {value}
        </button>
        {active ? (
          <textarea
            ref={focusEditor}
            aria-label={label}
            aria-invalid={failed || undefined}
            rows={1}
            className="relative col-start-1 row-start-1 max-h-60 w-full min-w-0 resize-none field-sizing-content bg-background px-3 py-1.5 text-start outline-2 -outline-offset-2 outline-ring"
            defaultValue={draft.initial}
            onChange={(event) => {
              draftValue.current = event.currentTarget.value;
            }}
            onBlur={(event) => {
              if (event.relatedTarget !== event.currentTarget.previousElementSibling) save();
            }}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              const cancel = event.key === "Escape";
              if (!cancel && (event.key !== "Enter" || event.shiftKey)) return;
              event.preventDefault();
              if (cancel || save()) {
                setDraft(null);
                setFailed(false);
                const button = event.currentTarget.previousElementSibling;
                if (button instanceof HTMLButtonElement) button.focus({ preventScroll: true });
              }
            }}
          />
        ) : null}
      </div>
    );
  };

  return (
    <Suspense fallback={<FileSurfaceLoading />}>
      <LargeTextViewer
        key={current?.base ?? props.text}
        name={props.name}
        text={current?.base ?? props.text}
        truncated={props.truncated}
        delimiter={props.delimiter}
        edits={current}
        editingCell={draft !== null}
        onDelete={
          props.onCommitCell && !props.truncated && !draft
            ? (axis, index, delimiter) => {
                const rows = current?.deletedRows ?? [];
                const columns = current?.deletedColumns ?? [];
                const deleted = axis === "row" ? rows : columns;
                const next = deleteDelimitedTrack(
                  props.text,
                  delimiter,
                  axis,
                  currentIndex(index, deleted),
                  { detectCsv: false },
                );
                if (next === null || !props.onCommitCell?.(props.text, next.text)) {
                  setFailed(true);
                  return false;
                }
                const updated = [...deleted, index].sort((a, b) => a - b);
                setEdits({
                  base: current?.base ?? props.text,
                  text: next.text,
                  columnCount: next.columns,
                  sizeBytes: new Blob([next.text]).size,
                  rows: current?.rows ?? new Map(),
                  deletedRows: axis === "row" ? updated : rows,
                  deletedColumns: axis === "column" ? updated : columns,
                });
                setFailed(false);
                return true;
              }
            : undefined
        }
        renderCell={props.onCommitCell && !props.truncated ? renderCell : undefined}
      />
      {failed ? (
        <p role="alert" className="px-3 py-1 text-xs text-destructive">
          {gt("This cell could not be updated. Reopen it and try again.")}
        </p>
      ) : null}
    </Suspense>
  );
}
