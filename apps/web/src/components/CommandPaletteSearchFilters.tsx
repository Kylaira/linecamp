import {
  hasThreadSearchFilters,
  NO_THREAD_SEARCH_FILTERS,
  THREAD_SEARCH_DAYS,
  threadDriver,
  type ThreadSearchFilterChoice,
} from "@linecamp/client-runtime/state/thread-search-filters";
import { PROVIDER_DISPLAY_NAMES } from "@linecamp/contracts/model";
import type { ProviderDriverKind } from "@linecamp/contracts/providerInstance";
import { ArchiveIcon, ChevronDownIcon, XIcon } from "lucide-react";
import { msg, T, useGT, useMessages } from "gt-react";

import { useProjects, usePaletteThreadShells } from "../state/entities";
import { useDriverByProviderInstance, useSetUpDrivers } from "./CommandPaletteThreadItems";
import { Button } from "./ui/button";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "./ui/menu";

const ANY = "";

const KINDS = [
  { value: "messages", label: msg("Messages") },
  { value: "commands", label: msg("Commands and tools") },
  { value: "files", label: msg("Changed files") },
] as const;

const DAYS = {
  1: msg("Last 24 hours"),
  7: msg("Last 7 days"),
  30: msg("Last 30 days"),
  90: msg("Last 90 days"),
} satisfies Record<(typeof THREAD_SEARCH_DAYS)[number], string>;

// Typing goes on in the search field once a filter is picked.
const focusSearchField = () =>
  document.querySelector<HTMLInputElement>('[data-testid="command-palette"] input') ?? true;

function FilterMenu(props: {
  readonly name: string;
  readonly any: string;
  readonly value: string | null;
  readonly options: ReadonlyArray<{ readonly value: string; readonly label: string }>;
  readonly onChange: (value: string | null) => void;
}) {
  const chosen = props.options.find((option) => option.value === props.value);
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            size="xs"
            variant={chosen === undefined ? "ghost" : "secondary"}
            aria-label={`${props.name}: ${chosen?.label ?? props.any}`}
          />
        }
      >
        <span className="max-w-40 truncate">{chosen?.label ?? props.name}</span>
        <ChevronDownIcon />
      </MenuTrigger>
      <MenuPopup align="start" finalFocus={focusSearchField}>
        <MenuRadioGroup
          value={props.value ?? ANY}
          onValueChange={(value: string) => props.onChange(value === ANY ? null : value)}
        >
          <MenuRadioItem value={ANY} closeOnClick>
            {props.any}
          </MenuRadioItem>
          {props.options.map((option) => (
            <MenuRadioItem key={option.value} value={option.value} closeOnClick>
              {option.label}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

/** Narrows a thread search by what it looks in, agent, time and project. */
export function CommandPaletteSearchFilters(props: {
  readonly value: ThreadSearchFilterChoice;
  readonly onChange: (value: ThreadSearchFilterChoice) => void;
}) {
  const { value, onChange } = props;
  const gt = useGT();
  const m = useMessages();
  const threads = usePaletteThreadShells();
  const projects = useProjects();
  const driverByInstance = useDriverByProviderInstance();
  const setUpDrivers = useSetUpDrivers();
  // Older settled threads are not loaded here, so agents without a recent thread count too.
  const drivers = [
    ...new Set([
      ...setUpDrivers,
      ...threads.map((thread) => threadDriver(thread, driverByInstance)),
    ]),
  ]
    .map((driver) => ({
      value: driver,
      label: PROVIDER_DISPLAY_NAMES[driver as ProviderDriverKind] ?? driver,
    }))
    .toSorted((left, right) => left.label.localeCompare(right.label));
  const projectTitles = [...new Set(projects.map((project) => project.title))]
    .toSorted((left, right) => left.localeCompare(right))
    .map((title) => ({ value: title, label: title }));
  return (
    <div
      role="group"
      aria-label={gt`Search filters`}
      className="flex flex-wrap items-center gap-1 border-b px-3 py-1.5"
    >
      <FilterMenu
        name={gt`Search in`}
        any={gt`Everything`}
        value={value.kind}
        options={KINDS.map((kind) => ({ value: kind.value, label: m(kind.label) }))}
        onChange={(kind) => onChange({ ...value, kind: kind as ThreadSearchFilterChoice["kind"] })}
      />
      <FilterMenu
        name={gt`Agent`}
        any={gt`Any agent`}
        value={value.driver}
        options={drivers}
        onChange={(driver) => onChange({ ...value, driver })}
      />
      <FilterMenu
        name={gt({ context: "search filter for when something happened" })`Date`}
        any={gt`Any time`}
        value={value.days === null ? null : String(value.days)}
        options={THREAD_SEARCH_DAYS.map((days) => ({ value: String(days), label: m(DAYS[days]) }))}
        onChange={(days) =>
          onChange({
            ...value,
            days: THREAD_SEARCH_DAYS.find((option) => String(option) === days) ?? null,
          })
        }
      />
      <FilterMenu
        name={gt`Project`}
        any={gt`Any project`}
        value={value.project}
        options={projectTitles}
        onChange={(project) => onChange({ ...value, project })}
      />
      <Button
        size="xs"
        variant={value.archived ? "secondary" : "ghost"}
        aria-pressed={value.archived}
        onClick={() => onChange({ ...value, archived: !value.archived })}
      >
        <ArchiveIcon />
        <T>Include archived</T>
      </Button>
      {hasThreadSearchFilters(value) ? (
        <Button size="xs" variant="ghost" onClick={() => onChange(NO_THREAD_SEARCH_FILTERS)}>
          <XIcon />
          <T>Clear</T>
        </Button>
      ) : null}
    </div>
  );
}
