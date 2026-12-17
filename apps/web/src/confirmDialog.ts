import type { ConfirmDialogOptions, ConfirmDialogVariant } from "@t3tools/contracts";

import { useThreadPopoutStore } from "./threadPopoutStore";

export type ConfirmDialogChoiceResult = "cancel" | "confirm" | "secondary";

export interface ChoiceConfirmDialogOptions extends ConfirmDialogOptions {
  readonly confirmLabel?: string;
  readonly secondaryLabel?: string;
  /** Runs when the secondary button is clicked without closing the dialog. */
  readonly onSecondaryAction?: () => void;
  readonly signal?: AbortSignal;
}

export type ConfirmDialogState =
  | { readonly status: "idle" }
  | {
      readonly status: "confirming";
      readonly message: string;
      readonly variant: ConfirmDialogVariant;
      readonly initialFocus: ConfirmDialogOptions["initialFocus"];
      readonly confirmLabel?: string;
      readonly secondaryLabel?: string;
      readonly onSecondaryAction?: () => void;
    }
  | {
      readonly status: "closing";
      readonly message: string;
      readonly variant: ConfirmDialogVariant;
      readonly initialFocus: ConfirmDialogOptions["initialFocus"];
      readonly confirmLabel?: string;
      readonly secondaryLabel?: string;
      readonly onSecondaryAction?: () => void;
    };

type PendingConfirmation = {
  readonly message: string;
  readonly variant: ConfirmDialogVariant;
  readonly initialFocus: ConfirmDialogOptions["initialFocus"];
  readonly confirmLabel?: string;
  readonly secondaryLabel?: string;
  readonly onSecondaryAction?: () => void;
  readonly resolveChoice: (choice: ConfirmDialogChoiceResult | undefined) => void;
  cleanupAbort?: (() => void) | undefined;
};

const idleState: ConfirmDialogState = { status: "idle" };
function createConfirmDialogQueue() {
  let state: ConfirmDialogState = idleState;
  let activeConfirmation: PendingConfirmation | null = null;
  let queuedConfirmations: PendingConfirmation[] = [];
  const listeners = new Set<() => void>();

  function buildDialogState(
    status: "confirming" | "closing",
    source: Pick<
      PendingConfirmation,
      | "message"
      | "variant"
      | "initialFocus"
      | "confirmLabel"
      | "secondaryLabel"
      | "onSecondaryAction"
    >,
  ): ConfirmDialogState {
    return {
      status,
      message: source.message,
      variant: source.variant,
      initialFocus: source.initialFocus,
      ...(source.confirmLabel === undefined ? {} : { confirmLabel: source.confirmLabel }),
      ...(source.secondaryLabel === undefined ? {} : { secondaryLabel: source.secondaryLabel }),
      ...(source.onSecondaryAction === undefined
        ? {}
        : { onSecondaryAction: source.onSecondaryAction }),
    };
  }

  function publish(next: ConfirmDialogState): void {
    state = next;
    for (const listener of listeners) {
      listener();
    }
  }

  function resolvePendingConfirmations(): void {
    if (activeConfirmation) {
      activeConfirmation.cleanupAbort?.();
      activeConfirmation.cleanupAbort = undefined;
      activeConfirmation.resolveChoice(undefined);
    }
    for (const confirmation of queuedConfirmations) {
      confirmation.cleanupAbort?.();
      confirmation.cleanupAbort = undefined;
      confirmation.resolveChoice(undefined);
    }
    activeConfirmation = null;
    queuedConfirmations = [];
  }

  function readConfirmDialogState(): ConfirmDialogState {
    return state;
  }

  /**
   * Only themed hosts subscribe, so a subscriber is a mounted host. When the last
   * one leaves, pending confirmations resolve as cancelled.
   */
  function subscribeConfirmDialogHost(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      if (!listeners.delete(listener) || listeners.size > 0) return;
      resolvePendingConfirmations();
      publish(idleState);
    };
  }

  function enqueueChoiceConfirmation(
    message: string,
    options: {
      readonly variant: ConfirmDialogVariant;
      readonly initialFocus: ConfirmDialogOptions["initialFocus"];
      readonly confirmLabel?: string;
      readonly secondaryLabel?: string;
      readonly onSecondaryAction?: () => void;
      readonly signal?: AbortSignal;
    },
  ): Promise<ConfirmDialogChoiceResult | undefined> {
    if (options.signal?.aborted) {
      return Promise.resolve(undefined);
    }

    return new Promise<ConfirmDialogChoiceResult | undefined>((resolveChoice) => {
      const pending: PendingConfirmation = {
        message,
        variant: options.variant,
        initialFocus: options.initialFocus,
        ...(options.confirmLabel === undefined ? {} : { confirmLabel: options.confirmLabel }),
        ...(options.secondaryLabel === undefined ? {} : { secondaryLabel: options.secondaryLabel }),
        ...(options.onSecondaryAction === undefined
          ? {}
          : { onSecondaryAction: options.onSecondaryAction }),
        resolveChoice,
      };

      if (options.signal) {
        const signal = options.signal;
        const onAbort = () => {
          pending.cleanupAbort = undefined;
          if (activeConfirmation === pending) {
            activeConfirmation = null;
            pending.resolveChoice(undefined);
            if (state.status === "confirming") {
              publish(buildDialogState("closing", state));
            }
            return;
          }
          const queuedIndex = queuedConfirmations.indexOf(pending);
          if (queuedIndex >= 0) {
            queuedConfirmations.splice(queuedIndex, 1);
            pending.resolveChoice(undefined);
          }
        };
        signal.addEventListener("abort", onAbort, { once: true });
        pending.cleanupAbort = () => signal.removeEventListener("abort", onAbort);
      }

      if (activeConfirmation || state.status === "closing") {
        queuedConfirmations.push(pending);
        return;
      }

      activeConfirmation = pending;
      publish(buildDialogState("confirming", pending));
    });
  }

  /** Undefined means no themed host is available. */
  function requestConfirmDialog(
    message: string,
    options?: ConfirmDialogOptions,
  ): Promise<boolean> | undefined {
    if (listeners.size === 0) return undefined;

    return enqueueChoiceConfirmation(message, {
      variant: options?.variant ?? "default",
      initialFocus: options?.initialFocus,
    }).then((choice) => choice === "confirm");
  }

  /** Undefined means no themed host is available. */
  function requestChoiceConfirmDialog(
    message: string,
    options: ChoiceConfirmDialogOptions,
  ): Promise<ConfirmDialogChoiceResult | undefined> | undefined {
    if (listeners.size === 0) return undefined;

    return enqueueChoiceConfirmation(message, {
      variant: options.variant ?? "default",
      initialFocus: options.initialFocus,
      ...(options.confirmLabel === undefined ? {} : { confirmLabel: options.confirmLabel }),
      ...(options.secondaryLabel === undefined ? {} : { secondaryLabel: options.secondaryLabel }),
      ...(options.onSecondaryAction === undefined
        ? {}
        : { onSecondaryAction: options.onSecondaryAction }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
  }

  function respondToConfirmDialogChoice(choice: ConfirmDialogChoiceResult): void {
    if (state.status !== "confirming" || !activeConfirmation) return;

    const confirmation = activeConfirmation;
    activeConfirmation = null;
    confirmation.cleanupAbort?.();
    confirmation.cleanupAbort = undefined;
    confirmation.resolveChoice(choice);
    publish(buildDialogState("closing", state));
  }

  function completeConfirmDialogClose(): void {
    if (state.status !== "closing") return;

    const next = queuedConfirmations.shift();
    if (!next) {
      publish(idleState);
      return;
    }

    activeConfirmation = next;
    publish(buildDialogState("confirming", next));
  }

  function resetConfirmDialogForTests(): void {
    listeners.clear();
    resolvePendingConfirmations();
    publish(idleState);
  }

  return {
    read: readConfirmDialogState,
    subscribe: subscribeConfirmDialogHost,
    request: requestConfirmDialog,
    requestChoice: requestChoiceConfirmDialog,
    respond(shown: ConfirmDialogState, confirmed: boolean | "secondary") {
      if (shown !== state) return;
      respondToConfirmDialogChoice(
        confirmed === "secondary" ? confirmed : confirmed ? "confirm" : "cancel",
      );
    },
    completeClose(shown: ConfirmDialogState) {
      if (shown === state) completeConfirmDialogClose();
    },
    reset: resetConfirmDialogForTests,
  };
}

export function requestChoiceConfirmDialog(
  message: string,
  options: ChoiceConfirmDialogOptions,
  view = workingWindow(),
) {
  if (view?.closed) return undefined;
  return confirmDialogsFor(view).requestChoice(message, options);
}

const mainQueue = createConfirmDialogQueue();
const popoutQueues = new WeakMap<Window, typeof mainQueue>();

/** Each window mounts its own host. Unmounting cancels its active and queued questions. */
export function confirmDialogsFor(view: Window) {
  if (view === globalThis.window) return mainQueue;
  let queue = popoutQueues.get(view);
  if (!queue) {
    queue = createConfirmDialogQueue();
    popoutQueues.set(view, queue);
  }
  return queue;
}

function workingWindow() {
  const { popouts, workingKey } = useThreadPopoutStore.getState();
  return popouts.find((popout) => popout.key === workingKey)?.window ?? globalThis.window;
}

/** Undefined means no themed host is available. */
export function requestConfirmDialog(
  message: string,
  options?: ConfirmDialogOptions,
  view = workingWindow(),
): Promise<boolean> | undefined {
  if (view?.closed) return undefined;
  return confirmDialogsFor(view).request(message, options);
}

export function isConfirmDialogActive(): boolean {
  return confirmDialogsFor(workingWindow()).read().status !== "idle";
}

export const resetConfirmDialogForTests = mainQueue.reset;
