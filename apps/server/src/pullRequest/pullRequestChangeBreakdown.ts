import type { PullRequestChangeBreakdown } from "@linecamp/contracts/pullRequest";
import { summarizeChangedFiles } from "@linecamp/shared/changedFileKind";
import type { ProviderFileStats } from "@linecamp/source-control-core/server/PullRequestProvider";

export function toChangeBreakdown(stats: ProviderFileStats): PullRequestChangeBreakdown {
  if (stats.truncated) return null;
  return summarizeChangedFiles(stats.files);
}
