import { resolveFilesystemReadAccess } from "@linecamp/client-runtime/state/filesystem";
import { isScratchProject } from "@linecamp/client-runtime/state/projects";
import type { EnvironmentProject } from "@linecamp/client-runtime/state/shell";
import type { ProjectReadFileResult } from "@linecamp/contracts/project";
import { DEFAULT_SERVER_SETTINGS } from "@linecamp/contracts/settings";
import { LINECAMP_PROJECT_FILE_NAME } from "@linecamp/contracts/lcProjectFile";
import { resolveNewThreadEnvMode, resolveProjectSettings } from "@linecamp/shared/projectSettings";
import { parseLCProjectFile } from "@linecamp/shared/lcProjectFile";

import { useMessages } from "gt-react-native";

import { useEnvironmentServerConfig } from "../../state/entities";
import { useEnvironmentConnection } from "../../state/presentation";
import { useProjectHasThreads } from "../../state/project-has-threads";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { environmentSession } from "../../state/session";

/**
 * A project's new-task defaults: server settings merged with its linecamp.json, from shared atoms. The
 * new-task flow and the home pending-drafts list both read the default workspace mode here, so a
 * draft that never picked one shows what it sends. Without `load`, nothing is requested yet.
 */
export function useNewTaskProjectDefaults(project: EnvironmentProject | null, load = true) {
  const m = useMessages();
  const serverConfig = useEnvironmentServerConfig(project?.environmentId ?? null);
  const isScratch =
    project !== null && isScratchProject(project, serverConfig?.scratchWorkspaceRoot);
  const hasWorkspace = project !== null && project.workspaceRoot !== "";
  const fileAccessSession = useEnvironmentQuery(
    hasWorkspace && load ? environmentSession.sessionStateAtom(project.environmentId) : null,
  );
  const fileEnvironment = useEnvironmentConnection(project?.environmentId ?? null);
  const fileAccess = resolveFilesystemReadAccess(
    {
      isCatalogReady: fileEnvironment.isReady,
      connection: fileEnvironment.connection,
      session: fileAccessSession.data,
      sessionError: fileAccessSession.error,
    },
    m,
  );
  const fileAccessPending = hasWorkspace && fileAccess.isPending;
  const lcProjectFileQuery = useEnvironmentQuery(
    fileAccess.canReadFiles && hasWorkspace
      ? projectEnvironment.readFile({
          environmentId: project.environmentId,
          input: {
            cwd: project.workspaceRoot,
            relativePath: LINECAMP_PROJECT_FILE_NAME,
            allowMissing: true,
          },
        })
      : null,
  );
  const lcProjectFileData = lcProjectFileQuery.data as ProjectReadFileResult | null;
  const lcProjectFile =
    lcProjectFileData === null || lcProjectFileData.exists === false || lcProjectFileData.truncated
      ? null
      : parseLCProjectFile(lcProjectFileData.contents);
  const projectSettings = resolveProjectSettings(
    serverConfig?.settings ?? DEFAULT_SERVER_SETTINGS,
    project?.id ?? null,
    project,
    lcProjectFile,
  );
  const projectHasThreads = useProjectHasThreads(project);
  const defaultWorkspaceMode = isScratch
    ? "local"
    : resolveNewThreadEnvMode({
        projectId: project?.id ?? null,
        projectSettings,
        workspaceRoot: project?.workspaceRoot ?? null,
        newProjectsRoot: serverConfig?.newProjectsRoot,
        projectHasThreads,
      });
  // While linecamp.json loads, the environment default is provisional; linecamp.json may replace it.
  const defaultWorkspaceModeSettled =
    projectSettings.sources.defaultThreadEnvMode !== "environment" ||
    (!lcProjectFileQuery.isPending && !fileAccessPending);
  const retryFailedProjectFile = () => {
    if (lcProjectFileQuery.error !== null && !lcProjectFileQuery.isPending) {
      lcProjectFileQuery.refresh();
    }
  };
  return {
    serverConfig,
    isScratch,
    projectSettings,
    defaultWorkspaceMode,
    defaultWorkspaceModeSettled,
    retryFailedProjectFile,
  };
}
