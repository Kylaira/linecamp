/** Where this project lives. Change this one line to publish it somewhere else. */
export const PROJECT_REPOSITORY = "kylaira/linecamp";
export const PROJECT_URL = `https://github.com/${PROJECT_REPOSITORY}`;
export const PROJECT_NEW_ISSUE_URL = `${PROJECT_URL}/issues/new`;
export const PROJECT_RELEASES_URL = `${PROJECT_URL}/releases`;

/** A page under `docs/` on the default branch. */
export const projectDocUrl = (path: string) => `${PROJECT_URL}/blob/main/docs/${path}`;

/** A file on the default branch, as plain text. */
export const projectRawUrl = (path: string) =>
  `https://raw.githubusercontent.com/${PROJECT_REPOSITORY}/main/${path}`;

/** Installs or updates the packaged Linux server. */
export const PROJECT_INSTALL_COMMAND = `curl -fsSL ${projectRawUrl("scripts/install.sh")} | sh`;
