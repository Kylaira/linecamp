import { AgentFeedbackKind, AgentFeedbackTrace } from "@linecamp/contracts/agentFeedback";
import { resolveLCMcpToolId } from "@linecamp/shared/lcMcpToolPresentation";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

// Code points, as the scrubber caps them, so a valid input stays a valid report after redaction.
const FeedbackText = Schema.String.check(Schema.isMaxCodePoints(300));

/** Turns the outline of a requested report covers at least. */
export const FEEDBACK_TRACE_TURNS = 5;

const reportFields = {
  kind: AgentFeedbackKind,
  subject: Schema.String.annotate({
    description: "LineCamp tool name, `linecamp` command, or `general`.",
  }),
  expected: FeedbackText,
  actual: FeedbackText,
  workaround: FeedbackText.annotate({ description: "What you did instead, or empty." }),
  // Annotate before the default: an annotation after it never reaches the JSON schema.
  userRequested: Schema.Boolean.annotate({ description: "The user asked for this report." }).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(false)),
  ),
};

export const FeedbackInput = Schema.Struct({
  ...reportFields,
  turns: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))
    .annotate({
      description: "How many recent turns, counting this one, the problem spans.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(1))),
});

export const FeedbackTrace = AgentFeedbackTrace;
export type FeedbackTrace = AgentFeedbackTrace;

const storedFields = {
  id: Schema.String,
  threadId: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  source: Schema.Literals(["mcp", "cli"]),
  sent: Schema.Boolean,
};

export const FeedbackReport = Schema.Struct({
  ...reportFields,
  ...storedFields,
  trace: Schema.NullOr(FeedbackTrace),
});

export const automaticFeedbackNote = (sent: boolean) =>
  sent
    ? "Queued metadata for delivery, including kind and subject. The report text (expected, actual, workaround), threadId, id and createdAt stayed local. No conversation was sent."
    : "Saved locally. Nothing was sent.";

/** The local report and delivery status for automatic feedback. */
export const FeedbackSubmitResult = Schema.Struct({
  ...reportFields,
  ...storedFields,
  note: Schema.optionalKey(Schema.String),
  trace: Schema.NullOr(FeedbackTrace.mapFields(Struct.omit(["entries"]))),
});

export const FEEDBACK_AWAITING_APPROVAL_NOTE =
  "The user sees this report in a card and chooses there whether to send it and whether to include the conversation. Nothing is sent until they do, and you will not learn their choice. Do not wait for it or send it another way. Call again only if the user asks to change it; that shows a new card.";

/** Telemetry can resume before the user answers, so this does not promise either outcome. */
export const FEEDBACK_AWAITING_APPROVAL_TELEMETRY_OFF_NOTE = `${FEEDBACK_AWAITING_APPROVAL_NOTE} Telemetry is off or paused right now. If it still is when they choose Send, the report stays on this machine and does not reach the LineCamp team.`;

/** What `lc_feedback` answers for a requested report: shown to the user, not yet sent. */
export const FeedbackAwaitingApproval = Schema.Struct({
  status: Schema.Literal("awaiting_approval"),
  note: Schema.String,
});
export type FeedbackAwaitingApproval = typeof FeedbackAwaitingApproval.Type;

export const FEEDBACK_OFF_MESSAGE =
  "Agent feedback is off. Turn it on in LineCamp under Settings > Maintenance, then try again.";

export class FeedbackOffError extends Schema.TaggedError<FeedbackOffError>()(
  "FeedbackOffError",
  {},
) {
  override get message() {
    return FEEDBACK_OFF_MESSAGE;
  }
}

export type FeedbackSource = "mcp" | "cli";

// Requested reports count when their card is shown, unprompted ones when stored.
export const MAX_REPORTS_PER_TURN = 3;
// Reports from no turn, such as `linecamp feedback`, have no turn to count in.
export const MAX_REPORTS_OUTSIDE_TURNS_PER_HOUR = 10;

// One machine sends a problem (a subject and the failed call it follows) once in this long, so a
// day's reports of a problem count machines. Repeats are kept here and not sent.
export const REPEAT_REPORT_WINDOW_HOURS = 24;

export class FeedbackLimitError extends Schema.TaggedError<FeedbackLimitError>()(
  "FeedbackLimitError",
  { scope: Schema.Literals(["turn", "hour", "cards"]) },
) {
  override get message() {
    switch (this.scope) {
      case "turn":
        return `This turn already sent ${MAX_REPORTS_PER_TURN} agent feedback reports; nothing was sent.`;
      case "cards":
        return `This turn already showed the user ${MAX_REPORTS_PER_TURN} agent feedback reports to approve; nothing was shown.`;
      case "hour":
        return `This machine already sent ${MAX_REPORTS_OUTSIDE_TURNS_PER_HOUR} agent feedback reports outside a turn in the last hour; nothing was sent.`;
    }
  }
}

export class FeedbackNotRequestedError extends Schema.TaggedError<FeedbackNotRequestedError>()(
  "FeedbackNotRequestedError",
  { source: Schema.Literals(["mcp", "cli"]) },
) {
  override get message() {
    return this.source === "cli"
      ? "Agent feedback is set to When I ask: ask your agent in a thread to send it, so you can approve what is sent."
      : "Agent feedback is set to When I ask: send a report only when the user asks for one.";
  }
}

export class FeedbackStorageError extends Schema.TaggedError<FeedbackStorageError>()(
  "FeedbackStorageError",
  { cause: Schema.Defect() },
) {
  override get message() {
    return "Could not save agent feedback.";
  }
}

/** The MCP client label `linecamp feedback` signs in with, so its reports count as `cli`. */
export const FEEDBACK_CLI_CLIENT_LABEL = "linecamp feedback cli";

/** Listed `linecamp` command paths a report may name. */
const LINECAMP_CLI_COMMANDS: ReadonlyArray<string> = [
  "linecamp",
  "linecamp help",
  "linecamp serve",
  "linecamp app",
  "linecamp pair",
  "linecamp auth",
  "linecamp auth connect-device",
  "linecamp auth connect-device approve",
  "linecamp auth connect-device list",
  "linecamp auth connect-device revoke",
  "linecamp auth coordinator",
  "linecamp auth coordinator reverse",
  "linecamp auth coordinator status",
  "linecamp auth owner",
  "linecamp auth owner recover",
  "linecamp auth pairing",
  "linecamp auth pairing create",
  "linecamp auth pairing list",
  "linecamp auth pairing revoke",
  "linecamp auth session",
  "linecamp auth session issue",
  "linecamp auth session list",
  "linecamp auth session revoke",
  "linecamp environment",
  "linecamp environment name",
  "linecamp environment link",
  "linecamp environment list",
  "linecamp environment unlink",
  "linecamp mcp",
  "linecamp mcp url",
  "linecamp browser",
  "linecamp browser open",
  "linecamp browser setup",
  "linecamp project",
  "linecamp project add",
  "linecamp project remove",
  "linecamp project rename",
  "linecamp thread",
  "linecamp thread list",
  "linecamp thread start",
  "linecamp thread send",
  "linecamp thread show",
  "linecamp thread configure",
  "linecamp thread settle",
  "linecamp thread unsettle",
  "linecamp usage",
  "linecamp usage limits",
  "linecamp usage tokens",
  "linecamp usage cost",
  "linecamp feedback",
  "linecamp feedback list",
  "linecamp workflow",
  "linecamp workflow start",
  "linecamp workflow list",
  "linecamp workflow show",
  "linecamp workflow resume",
  "linecamp workflow cancel",
  "linecamp workflow signal",
  "linecamp workflow withdraw",
  "linecamp workflow questions",
  "linecamp workflow hooks",
  "linecamp workflow store",
  "linecamp workflow store list",
  "linecamp workflow store set",
  "linecamp workflow store delete",
  "linecamp up",
  "linecamp status",
  "linecamp service",
  "linecamp service install",
  "linecamp service restart",
  "linecamp service uninstall",
  "linecamp service upgrade",
  "linecamp service status",
  "linecamp service protect",
  "linecamp update",
  "linecamp install",
  "linecamp uninstall",
  "linecamp theme",
  "linecamp theme set",
  "linecamp theme clear",
  "linecamp theme show",
  "linecamp trace",
  "linecamp trace summary",
  "linecamp doctor",
  "linecamp policy",
  "linecamp policy show",
  "linecamp policy check",
  "linecamp policy templates",
  "linecamp policy settings",
  "linecamp policy sign",
  "linecamp triage",
  "linecamp connect",
  "linecamp connect link",
  "linecamp connect login",
  "linecamp connect logout",
  "linecamp connect publish",
  "linecamp connect request",
  "linecamp connect request status",
  "linecamp connect request cancel",
  "linecamp connect status",
  "linecamp connect unlink",
];

export type FeedbackInput = typeof FeedbackInput.Type;
export type FeedbackReport = typeof FeedbackReport.Type;

// The shared resolver knows the presented tools; the prefix covers the rest, such as these.
// Codex also registers `linecamp-direct` for LineCamp tools it keeps out of Code Mode.
const LINECAMP_PREFIX = /^(?:mcp[-_]{1,2})?linecamp(?:[-_]direct)?(?:_{1,2}|[.:/])/iu;

/** The bare name of a registered LineCamp tool however a provider prefixed it, else undefined. */
export const resolveLCToolName = (name: string, toolNames: ReadonlyArray<string>) => {
  const tool = resolveLCMcpToolId(name) ?? name.replace(LINECAMP_PREFIX, "");
  if (toolNames.includes(tool)) return tool;
  // OpenCode 2 prefixes tools with `linecamp-<thread>_`, underscores and all: the longest name wins.
  if (!/^linecamp-/iu.test(name)) return undefined;
  return toolNames
    .filter((candidate) => name.endsWith(`_${candidate}`))
    .toSorted((a, b) => b.length - a.length)[0];
};

/**
 * The stored subject: a LineCamp tool, a `linecamp` command, or `general` for anything else. An agent names
 * what it had trouble with, such as a bundled CLI; refusing that loses the report, and storing it
 * would send its free text.
 */
export const resolveFeedbackSubject = (value: string, toolNames: ReadonlyArray<string>) => {
  const subject = value.trim();
  if (LINECAMP_CLI_COMMANDS.includes(subject)) return subject;
  return resolveLCToolName(subject, toolNames) ?? "general";
};
