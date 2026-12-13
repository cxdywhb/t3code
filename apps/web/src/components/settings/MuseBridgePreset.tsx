import { T, useGT } from "gt-react";

import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";

export interface MuseBridgePresetConfig {
  readonly profile: string;
  readonly consult: boolean;
  readonly sharedThread: boolean;
}

export function buildMuseBridgeCommandArgs(options: MuseBridgePresetConfig): ReadonlyArray<string> {
  const args: Array<string> = [];
  const profile = options.profile.trim();
  if (profile.length > 0 && profile !== "default") {
    args.push("--profile", profile);
  }
  if (options.consult) {
    args.push("--consult");
  }
  if (!options.sharedThread) {
    args.push("--separate-thread");
  }
  return args;
}

export function parseMuseBridgeCommandArgs(commandArgs: unknown): MuseBridgePresetConfig {
  const args = Array.isArray(commandArgs)
    ? commandArgs.filter((arg): arg is string => typeof arg === "string")
    : [];
  let profile = "";
  let consult = false;
  let sharedThread = true;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--consult") {
      consult = true;
    } else if (arg === "--separate-thread") {
      sharedThread = false;
    } else if (arg === "--profile" && index + 1 < args.length) {
      profile = args[index + 1] ?? "";
      index += 1;
    }
  }
  return { profile, consult, sharedThread };
}

export function MuseBrandIcon({ className }: { readonly className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={cn("size-5 shrink-0 text-primary", className)}
    >
      <path
        d="M3.4 11.4C4.9 9.1 6.4 6.6 7.5 5.4C7.9 4.9 8.4 5.2 8.2 6.0C7.5 9.6 6.5 14.8 6.1 17.6C6.0 18.4 6.6 18.6 7.1 17.8C8.9 14.5 10.9 10.0 12.4 6.8C12.8 6.0 13.4 6.2 13.2 7.1C12.6 10.4 11.9 14.6 11.6 17.7C11.5 18.5 12.1 18.7 12.6 17.9C14.1 15.3 15.8 11.7 17.2 9.2C17.6 8.5 18.2 8.8 18.0 9.6C17.5 12.3 16.9 15.4 16.8 17.6C16.7 18.5 17.5 18.8 18.2 17.9C19.2 16.6 20.0 15.2 20.8 13.7"
        stroke="currentColor"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function MuseBridgePresetCard({
  selected,
  disabled,
  onSelect,
}: {
  readonly selected: boolean;
  readonly disabled: boolean;
  readonly onSelect: () => void;
}) {
  const gt = useGT();
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onSelect}
      aria-pressed={selected}
      data-testid="add-provider-muse-preset"
      className={cn(
        "relative flex cursor-pointer items-center gap-3 rounded-lg bg-card px-3 py-3 text-left text-muted-foreground outline-none ring-1 ring-black/5 hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60 dark:bg-white/3 dark:ring-white/5 dark:hover:bg-white/5",
        selected &&
          "bg-primary/8 text-foreground ring-2 ring-inset ring-primary hover:bg-primary/8 dark:bg-primary/15 dark:ring-primary dark:hover:bg-primary/15",
      )}
    >
      <MuseBrandIcon className="size-4" />
      <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{gt`Muse`}</span>
      <Badge variant="info" size="sm">
        {gt`Browser`}
      </Badge>
    </button>
  );
}

export function MuseBridgePresetOptions({
  value,
  onChange,
  idPrefix = "add-provider-muse",
  disabled = false,
}: {
  readonly value: MuseBridgePresetConfig;
  readonly onChange: (next: MuseBridgePresetConfig) => void;
  readonly idPrefix?: string;
  readonly disabled?: boolean;
}) {
  const gt = useGT();
  const profileId = `${idPrefix}-profile`;
  const sharedThreadId = `${idPrefix}-shared-thread`;
  const consultId = `${idPrefix}-consult`;
  return (
    <>
      <SettingsRow
        title={
          <label htmlFor={sharedThreadId}>
            <T>Shared main conversation</T>
          </label>
        }
        description={
          <span id={`${sharedThreadId}-description`}>
            <T>
              Keep all threads in one shared Muse conversation instead of creating a new side chat
              per thread.
            </T>
          </span>
        }
        control={
          <Switch
            id={sharedThreadId}
            aria-describedby={`${sharedThreadId}-description`}
            checked={value.sharedThread}
            disabled={disabled}
            onCheckedChange={(checked) => onChange({ ...value, sharedThread: checked })}
            aria-label={gt`Shared main conversation`}
          />
        }
      />
      <SettingsRow
        title={
          <label htmlFor={profileId}>
            <T>Browser profile</T>
          </label>
        }
        description={
          <span id={`${profileId}-description`}>
            <T>Optional persistent browser profile ID or name. Leave blank for default.</T>
          </span>
        }
        control={
          <Input
            id={profileId}
            aria-describedby={`${profileId}-description`}
            size="sm"
            className="w-full @min-[32rem]/settings-row:w-56"
            placeholder="default"
            disabled={disabled}
            value={value.profile}
            onChange={(event) => onChange({ ...value, profile: event.target.value })}
          />
        }
      />
      <SettingsRow
        title={
          <label htmlFor={consultId}>
            <T>Agent consultation mode</T>
          </label>
        }
        description={
          <span id={`${consultId}-description`}>
            <T>Allow coding agents in the same project to send questions to this Muse instance.</T>
          </span>
        }
        control={
          <Switch
            id={consultId}
            aria-describedby={`${consultId}-description`}
            checked={value.consult}
            disabled={disabled}
            onCheckedChange={(checked) => onChange({ ...value, consult: checked })}
            aria-label={gt`Agent consultation mode`}
          />
        }
      />
    </>
  );
}
