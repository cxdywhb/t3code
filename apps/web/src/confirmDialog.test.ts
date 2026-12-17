import { mSource } from "gt-react";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { resolveConfirmDialogCopy } from "./components/ConfirmDialogHost";
import {
  confirmDialogsFor,
  requestChoiceConfirmDialog,
  requestConfirmDialog,
  resetConfirmDialogForTests,
} from "./confirmDialog";

const main = confirmDialogsFor(globalThis.window);

function requireConfirmation(confirmation: Promise<boolean> | undefined): Promise<boolean> {
  if (!confirmation) {
    throw new Error("Expected a registered confirmation host.");
  }
  return confirmation;
}

describe("confirm dialog coordinator", () => {
  beforeEach(() => {
    resetConfirmDialogForTests();
  });

  it("serializes concurrent confirmations", async () => {
    const unregister = main.subscribe(() => {});
    const first = requireConfirmation(
      requestConfirmDialog("Delete the project?", { initialFocus: "confirm" }),
    );
    const second = requireConfirmation(requestConfirmDialog("Delete the worktree too?"));

    const firstQuestion = main.read();
    main.respond(firstQuestion, false);
    await expect(first).resolves.toBe(false);
    expect(main.read()).toEqual({
      status: "closing",
      message: "Delete the project?",
      variant: "default",
      initialFocus: "confirm",
    });

    main.completeClose(main.read());
    main.respond(firstQuestion, true);
    expect(main.read()).toEqual({
      status: "confirming",
      message: "Delete the worktree too?",
      variant: "default",
    });

    main.respond(main.read(), true);
    await expect(second).resolves.toBe(true);
    main.completeClose(main.read());
    expect(main.read()).toEqual({ status: "idle" });
    unregister();
  });

  it("supports secondary choices, aborts active and queued requests, and resolves undefined on host unmount", async () => {
    const unregister = main.subscribe(() => {});
    const activeAbort = new AbortController();
    const queuedAbort = new AbortController();

    const first = requestChoiceConfirmDialog("Allow tool?", {
      confirmLabel: "Allow once",
      secondaryLabel: "Always allow this session",
      signal: activeAbort.signal,
    });
    const second = requestChoiceConfirmDialog("Allow second tool?", {
      confirmLabel: "Allow once",
      secondaryLabel: "Always allow this session",
      signal: queuedAbort.signal,
    });
    const third = requestChoiceConfirmDialog("Allow third tool?", {
      confirmLabel: "Allow once",
      secondaryLabel: "Always allow this session",
    });

    expect(main.read()).toEqual({
      status: "confirming",
      message: "Allow tool?",
      variant: "default",
      initialFocus: undefined,
      confirmLabel: "Allow once",
      secondaryLabel: "Always allow this session",
    });

    queuedAbort.abort();
    await expect(second).resolves.toBeUndefined();

    activeAbort.abort();
    await expect(first).resolves.toBeUndefined();
    expect(main.read()).toMatchObject({ status: "closing", message: "Allow tool?" });

    main.completeClose(main.read());
    expect(main.read()).toMatchObject({
      status: "confirming",
      message: "Allow third tool?",
    });

    main.respond(main.read(), "secondary");
    await expect(third).resolves.toBe("secondary");
    main.completeClose(main.read());

    const unmounted = requestChoiceConfirmDialog("Allow fourth tool?", {
      confirmLabel: "Allow once",
      secondaryLabel: "Always allow this session",
    });
    unregister();
    await expect(unmounted).resolves.toBeUndefined();
  });

  it("passes non-closing secondary actions through to the dialog state", async () => {
    const unregister = main.subscribe(() => {});
    const onSecondaryAction = () => {};
    const confirmation = requestChoiceConfirmDialog("Install update?", {
      secondaryLabel: "Open local folder",
      onSecondaryAction,
    });

    expect(main.read()).toEqual({
      status: "confirming",
      message: "Install update?",
      variant: "default",
      initialFocus: undefined,
      secondaryLabel: "Open local folder",
      onSecondaryAction,
    });

    main.respond(main.read(), true);
    main.completeClose(main.read());
    unregister();
    await expect(confirmation).resolves.toBe("confirm");
  });

  it("cancels every unanswered request in a closed window and leaves main alone", async () => {
    const view = {} as Window;
    const popout = confirmDialogsFor(view);
    const closeMain = main.subscribe(() => {});
    const closePopout = popout.subscribe(() => {});
    const keep = requireConfirmation(requestConfirmDialog("Continue?"));
    const first = requireConfirmation(requestConfirmDialog("Close terminal?", undefined, view));
    const second = requireConfirmation(requestConfirmDialog("Delete worktree?", undefined, view));
    closePopout();
    await expect(Promise.all([first, second])).resolves.toEqual([false, false]);
    expect(main.read()).toMatchObject({ status: "confirming", message: "Continue?" });
    main.respond(main.read(), true);
    await expect(keep).resolves.toBe(true);
    closeMain();
  });
});

describe("resolveConfirmDialogCopy", () => {
  it("does not split mid-URL on query-string question marks", () => {
    expect(resolveConfirmDialogCopy("Open https://example.com?foo=bar", mSource)).toEqual({
      title: "Confirm action",
      description: "Open https://example.com?foo=bar",
    });

    expect(
      resolveConfirmDialogCopy(
        "Open https://example.com?foo=bar? This opens in your browser.",
        mSource,
      ),
    ).toEqual({
      title: "Open https://example.com?foo=bar?",
      description: "This opens in your browser.",
    });

    expect(resolveConfirmDialogCopy("削除しますか？この操作は取り消せません。", mSource)).toEqual({
      title: "削除しますか？",
      description: "この操作は取り消せません。",
    });
  });
});
