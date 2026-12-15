import { type RuntimeMode } from "@t3tools/contracts";
import { type ReactNode, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

import { act, render } from "../../../test/render";
import { OwnerWindowContext } from "../../lib/ownerWindow";
import { ComposerContextPermissions } from "../ComposerContextPermissions";
import { Menu, MenuPopup, MenuTrigger } from "../ui/menu";
import { PortalContainerContext } from "../ui/portal-container";
import {
  focusRequestedPermission,
  markOpenToPermissions,
  useComposerMenuProps,
} from "./composerEventScope";
import { ComposerPermissionsSection } from "./ComposerFooterControls";
import { resolveRuntimeModeOption, runtimeModeOptions } from "./runtimeModeConfig";
import { ComposerPickerFooter } from "./ComposerModelEffort";

import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { ComposerHandleContext, type ComposerHandleRef } from "../../composerHandleContext";

// The real composer menu focus rule (useComposerMenuProps), with a stub composer handle.
function withComposer(children: ReactNode) {
  const handle = { focusAtEnd: vi.fn() };
  const ref = { current: handle } as unknown as ComposerHandleRef;
  return { handle, ui: <ComposerHandleContext value={ref}>{children}</ComposerHandleContext> };
}

const options = runtimeModeOptions.map((mode) => resolveRuntimeModeOption(mode));

it.each([300, 360])("keeps all permission card labels visible at %spx", async (width) => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(width, viewport.height);
  await using _restoreViewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const labels = ["需审批", "编辑免审", "自动", "完全访问"];
  await using screen = await render(
    <div className="pt-36">
      <ComposerPickerFooter
        traits={null}
        runtimeMode="full-access"
        runtimeModeOptions={options.map((option, index) => ({ ...option, label: labels[index]! }))}
        onRuntimeModeChange={() => {}}
      />
    </div>,
    { router: false },
  );
  await screen.getByRole("button", { name: "Permissions: 完全访问" }).click();
  for (const label of labels) {
    const radio = page.getByRole("menuitemradio", { name: label });
    await expect.element(radio).toBeVisible();
    const text = radio.element().querySelector("span")!;
    expect(text.scrollWidth).toBeLessThanOrEqual(text.clientWidth);
    expect(text.clientHeight).toBeLessThan(24);
  }
});

// Mirrors the overflow menu, which holds the Permissions section.
function OverflowMenu() {
  const [mode, setMode] = useState<RuntimeMode>("full-access");
  const composerMenuProps = useComposerMenuProps();
  const triggerRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Menu onOpenChangeComplete={(open) => focusRequestedPermission(open, triggerRef.current)}>
        <MenuTrigger ref={triggerRef}>More</MenuTrigger>
        <MenuPopup {...composerMenuProps}>
          <ComposerPermissionsSection
            runtimeMode={mode}
            runtimeModeOptions={options}
            onRuntimeModeChange={setMode}
          />
        </MenuPopup>
      </Menu>
      <p role="status">{mode}</p>
    </>
  );
}

it("reaches Permissions with arrow keys, previews, and picks with Enter", async () => {
  await using screen = await render(<OverflowMenu />, { router: false }); // no routes involved
  const trigger = screen.getByRole("button", { name: "More" });
  await userEvent.tab();
  await expect.element(trigger).toHaveFocus();
  await userEvent.keyboard("{ArrowDown}");
  const supervised = page.getByRole("menuitemradio", { name: "Supervised" });
  await expect.element(supervised).toHaveFocus();
  await expect.element(supervised).toHaveTextContent("Supervised");
  await expect
    .element(supervised)
    .toHaveAccessibleDescription("Ask before commands and file changes.");

  await userEvent.keyboard("{ArrowRight}");
  const permissions = page.getByRole("group", { name: "Permissions" });
  const indicator = permissions
    .element()
    .querySelector<HTMLElement>("[data-composer-segment-indicator]");
  expect(indicator?.style.transform).toContain("100%");
  await expect
    .element(page.getByRole("menuitemradio", { name: "Full access" }))
    .toHaveAttribute("aria-checked", "true");
  await expect
    .element(page.getByRole("menuitemradio", { name: "Auto-accept edits" }))
    .toHaveFocus();
  await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
  await expect.element(page.getByRole("menuitemradio", { name: "Supervised" })).toHaveFocus();

  await userEvent.keyboard("{ArrowDown}{Enter}");
  await expect.element(screen.getByRole("status")).toHaveTextContent("auto-accept-edits");
  await expect
    .element(page.getByRole("menuitemradio", { name: "Supervised" }))
    .not.toBeInTheDocument();
  await expect.element(trigger).toHaveFocus();
});

// Mirrors the model picker: a composer popover with a permissions menu.
function PickerWithPermissions() {
  const [mode, setMode] = useState<RuntimeMode>("full-access");
  const composerMenuProps = useComposerMenuProps();
  return (
    <>
      <p>Timeline</p>
      <Popover>
        <PopoverTrigger>Model</PopoverTrigger>
        <PopoverPopup {...composerMenuProps}>
          <ComposerPickerFooter
            traits={null}
            runtimeMode={mode}
            runtimeModeOptions={options}
            onRuntimeModeChange={setMode}
          />
        </PopoverPopup>
      </Popover>
    </>
  );
}

it("on a touch tablet, tapping outside the model picker leaves the editor unfocused", async () => {
  const realMatchMedia = window.matchMedia.bind(window);
  using _touch = vi
    .spyOn(window, "matchMedia")
    .mockImplementation((query) => realMatchMedia(query === "(pointer: coarse)" ? "all" : query));
  const { handle, ui } = withComposer(<PickerWithPermissions />);
  await using screen = await render(ui, { router: false }); // no routes involved
  await userEvent.click(screen.getByRole("button", { name: "Model" }));
  const fullAccess = page.getByRole("button", { name: "Permissions: Full access" });
  await expect.element(fullAccess).toBeInTheDocument();
  await userEvent.click(screen.getByText("Timeline"));
  await expect.element(fullAccess).not.toBeInTheDocument();
  // Focusing the editor after a tap opens the on-screen keyboard on Android tablets.
  expect(handle.focusAtEnd).not.toHaveBeenCalled();
});

function ContextPermissions() {
  const [mode, setMode] = useState<RuntimeMode>("full-access");
  return (
    <ComposerContextPermissions
      environmentId={null}
      runtimeMode={mode}
      supportedRuntimeModes={["approval-required", "full-access"]}
      instanceId={undefined}
      cwd={null}
      onRuntimeModeChange={setMode}
    />
  );
}

it("opens permissions directly from the context strip and applies a supported mode", async () => {
  await using screen = await render(<ContextPermissions />, { router: false }); // no routes involved
  await userEvent.click(screen.getByRole("button", { name: "Permissions: Full access" }));
  await expect
    .element(page.getByRole("menuitemradio", { name: "Full access" }))
    .toHaveAttribute("aria-checked", "true");
  await expect
    .element(page.getByRole("menuitemradio", { name: "Auto", exact: true }))
    .not.toBeInTheDocument();
  await userEvent.click(page.getByRole("menuitemradio", { name: "Supervised" }));
  const trigger = screen.getByRole("button", { name: "Permissions: Supervised" });
  await expect.element(trigger).toBeVisible();
  await expect
    .element(page.getByRole("menuitemradio", { name: "Supervised" }))
    .not.toBeInTheDocument();
  await userEvent.click(trigger);
  await expect
    .element(page.getByRole("menuitemradio", { name: "Supervised" }))
    .toHaveAttribute("aria-checked", "true");
  await userEvent.keyboard("{Escape}");
  await expect.element(trigger).toHaveFocus();
});

it("focuses the checked permission and navigates with Left and Right arrows in a thread pop-out", async () => {
  const popoutWindow = window.open("about:blank", "", "popup,width=480,height=320");
  if (popoutWindow === null) throw new Error("expected pop-out window to open");
  using _popout = { [Symbol.dispose]: () => popoutWindow.close() };
  await using _screen = await render(
    createPortal(
      <OwnerWindowContext value={popoutWindow}>
        <PortalContainerContext value={popoutWindow.document.body}>
          <OverflowMenu />
        </PortalContainerContext>
      </OwnerWindowContext>,
      popoutWindow.document.body,
    ),
    { router: false },
  );

  const trigger = popoutWindow.document.querySelector<HTMLButtonElement>("button");
  if (trigger === null) throw new Error("expected pop-out menu trigger");
  markOpenToPermissions(trigger);
  await act(async () => {
    trigger.click();
  });

  await vi.waitFor(() => {
    expect(popoutWindow.document.activeElement?.getAttribute("aria-label")).toBe("Full access");
  });

  const press = (key: string) =>
    act(async () => {
      const PopoutKeyboardEvent = (popoutWindow as typeof window).KeyboardEvent;
      popoutWindow.document.activeElement?.dispatchEvent(
        new PopoutKeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
      );
    });

  await press("ArrowLeft");
  expect(popoutWindow.document.activeElement?.getAttribute("aria-label")).toBe("Auto");

  await press("ArrowRight");
  expect(popoutWindow.document.activeElement?.getAttribute("aria-label")).toBe("Full access");
});
