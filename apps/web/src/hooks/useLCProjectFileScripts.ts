import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import {
  LINECAMP_PROJECT_FILE_NAME,
  type LCProjectFile,
  type LCProjectFileScript,
} from "@linecamp/contracts/lcProjectFile";
import { parseLCProjectFile } from "@linecamp/shared/lcProjectFile";

import { useProjectFileQuery } from "~/components/files/projectFilesQueryState";

const NO_SCRIPTS: ReadonlyArray<LCProjectFileScript> = [];

export interface LCProjectFileState {
  status: "loading" | "missing" | "invalid" | "valid";
  file: LCProjectFile | null;
  scripts: ReadonlyArray<LCProjectFileScript>;
  refresh: () => void;
}

export function useLCProjectFileState(
  environmentId: EnvironmentId,
  cwd: string | null,
): LCProjectFileState {
  const query = useProjectFileQuery(
    environmentId,
    cwd ?? "",
    LINECAMP_PROJECT_FILE_NAME,
    cwd !== null,
  );
  const contents = query.data && !query.data.truncated ? query.data.contents : null;
  const isPending = query.isPending;
  const refresh = query.refresh;
  if (contents === null) {
    return {
      status: isPending ? "loading" : "missing",
      file: null,
      scripts: NO_SCRIPTS,
      refresh,
    } as const;
  }
  const file = parseLCProjectFile(contents);
  if (file === null) {
    return { status: "invalid", file: null, scripts: NO_SCRIPTS, refresh } as const;
  }
  return { status: "valid", file, scripts: file.scripts ?? NO_SCRIPTS, refresh } as const;
}
