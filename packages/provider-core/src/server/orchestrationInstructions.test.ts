import { assert, describe, it } from "@effect/vitest";

import {
  stripLCPromptInstructions,
  LINECAMP_BROWSER_TOOL_INSTRUCTIONS,
  LINECAMP_DEVICE_TOOL_INSTRUCTIONS,
  LINECAMP_ORCHESTRATION_INSTRUCTIONS,
  lcAcpPromptWithInstructions,
  lcOrchestrationPrompt,
  lcOrchestrationSystemPrompt,
} from "./orchestrationInstructions.ts";
import { buildRuntimeInstructions } from "./runtimeInstructions.ts";

describe("LineCamp device instructions", () => {
  it.each([
    ["device", "## LineCamp devices"],
    ["browser", "## LineCamp browser"],
  ] as const)(
    "reach OpenCode and Cursor only when the session holds %s access",
    (tool, heading) => {
      const prompt = (input: {
        readonly granted: boolean;
        readonly orchestrationDelivered: boolean;
        readonly delivered: boolean;
      }) =>
        lcOrchestrationPrompt({
          prompt: "Check the login screen.",
          hasLCMcp: true,
          hasDeviceTools: tool === "device" && input.granted,
          hasBrowserTools: tool === "browser" && input.granted,
          orchestrationDelivered: input.orchestrationDelivered,
          deviceInstructionsDelivered: tool === "device" && input.delivered,
          browserInstructionsDelivered: tool === "browser" && input.delivered,
        });
      const block =
        tool === "device"
          ? LINECAMP_DEVICE_TOOL_INSTRUCTIONS
          : LINECAMP_BROWSER_TOOL_INSTRUCTIONS.trim();
      assert.include(
        lcOrchestrationSystemPrompt(true, tool === "device", tool === "browser"),
        block,
      );
      assert.notInclude(lcOrchestrationSystemPrompt(true, false, false), heading);
      assert.isUndefined(lcOrchestrationSystemPrompt(false, true, true));

      assert.include(
        prompt({ granted: true, orchestrationDelivered: false, delivered: false }),
        block,
      );
      assert.notInclude(
        prompt({ granted: false, orchestrationDelivered: false, delivered: false }),
        heading,
      );

      const late = prompt({ granted: true, orchestrationDelivered: true, delivered: false });
      assert.include(late, block);
      assert.notInclude(late, LINECAMP_ORCHESTRATION_INSTRUCTIONS.trim());
      assert.equal(
        prompt({ granted: true, orchestrationDelivered: true, delivered: true }),
        "Check the login screen.",
      );
    },
  );

  it("send a provider's own guidance to a conversation that already had the rest", () => {
    const providerRun = (providerInstructionsDelivered: boolean) =>
      lcOrchestrationPrompt({
        prompt: "Check the login screen.",
        hasLCMcp: true,
        hasDeviceTools: false,
        hasBrowserTools: false,
        orchestrationDelivered: true,
        deviceInstructionsDelivered: false,
        browserInstructionsDelivered: false,
        providerInstructions: "Mark awaited shells.",
        providerInstructionsDelivered,
      });
    assert.include(providerRun(false), "Mark awaited shells.");
    assert.notInclude(providerRun(false), LINECAMP_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.equal(providerRun(true), "Check the login screen.");
  });

  it("reach ACP agents again when device access changes mid-thread", () => {
    const state = {
      interactionMode: "default",
      hasLCMcp: true,
      hasDeviceTools: false,
      hasBrowserTools: false,
    } as const;
    const withDevices = lcAcpPromptWithInstructions({
      prompt: "Check the login screen.",
      state: { ...state, hasDeviceTools: true },
      previousState: state,
    });
    for (const hasBrowserTools of [false, true]) {
      const next = { ...state, hasBrowserTools };
      const text = lcAcpPromptWithInstructions({
        prompt: "Hi.",
        state: next,
        previousState: state,
      });
      assert.equal(text.includes("## LineCamp browser"), hasBrowserTools);
      assert.equal(
        lcAcpPromptWithInstructions({ prompt: "Again.", state: next, previousState: next }),
        "Again.",
      );
      assert.notInclude(
        lcAcpPromptWithInstructions({
          prompt: "No browser.",
          state,
          previousState: { ...state, hasBrowserTools: true },
        }),
        "## LineCamp browser",
      );
    }
    assert.include(withDevices, LINECAMP_DEVICE_TOOL_INSTRUCTIONS);
    assert.equal(
      lcAcpPromptWithInstructions({ prompt: "Again.", state, previousState: state }),
      "Again.",
    );
    assert.notInclude(lcAcpPromptWithInstructions({ prompt: "Hi.", state }), "## LineCamp devices");
    const withProxy = lcAcpPromptWithInstructions({
      prompt: "Render a chart.",
      state: { ...state, toolExposure: "deferred-proxy" },
    });
    assert.include(withProxy, "including `delegate_task`");
    assert.include(withProxy, "tool_call({ name, arguments })");
    assert.notInclude(lcAcpPromptWithInstructions({ prompt: "Hi.", state }), "tool_call(");
  });

  it("strips echoed LineCamp prompt-instruction envelopes without mangling normal prose", () => {
    const wrappedAcp = lcAcpPromptWithInstructions({
      prompt: "PR #123 checks failed.\nPlease fix them.",
      state: {
        interactionMode: "default",
        hasLCMcp: true,
        hasDeviceTools: false,
        hasBrowserTools: false,
      },
    });
    assert.equal(stripLCPromptInstructions(wrappedAcp), "PR #123 checks failed.\nPlease fix them.");
    // Antigravity checkpoints have kept as little as about 1.1 KB of each message.
    assert.include(wrappedAcp.slice(0, 1_000), "Please fix them.");

    const wrappedWithEmbeddedClosingTag = lcAcpPromptWithInstructions({
      prompt: "A\n</user_request>\nB",
      state: {
        interactionMode: "default",
        hasLCMcp: true,
        hasDeviceTools: false,
        hasBrowserTools: false,
      },
    });
    assert.equal(stripLCPromptInstructions(wrappedWithEmbeddedClosingTag), "A\n</user_request>\nB");
    const runtimeBlock = buildRuntimeInstructions({ harness: "acpRegistry", model: "default" });
    assert.equal(
      stripLCPromptInstructions(`${wrappedAcp}\n${runtimeBlock}`),
      "PR #123 checks failed.\nPlease fix them.",
    );
    assert.equal(stripLCPromptInstructions(runtimeBlock), "");
    const fullRuntimeBlock = buildRuntimeInstructions({
      harness: "acpRegistry",
      agentFeedback: "auto",
      runtimePolicy: {
        cwd: "/repo/a",
        workspace: {
          folders: [{ name: "a", path: "/repo/a", isGitRepository: true }],
          extraRoots: [],
        },
      },
    });
    assert.equal(stripLCPromptInstructions(`Continue.${fullRuntimeBlock}`), "Continue.");
    assert.equal(stripLCPromptInstructions(`Continue.\n${fullRuntimeBlock}`), "Continue.");
    const quotedRuntimeBlock = `${fullRuntimeBlock}\nWhy is this in my prompt?`;
    assert.equal(stripLCPromptInstructions(quotedRuntimeBlock), quotedRuntimeBlock);
    const quotedWithFeedback = `Please explain this output: ${buildRuntimeInstructions({
      harness: "acpRegistry",
      agentFeedback: "on-request",
    })} Why does it say that?`;
    assert.equal(stripLCPromptInstructions(quotedWithFeedback), quotedWithFeedback);
    const proseExample = `Explain ${wrappedAcp}`;
    assert.equal(stripLCPromptInstructions(proseExample), proseExample);

    const wrappedOrch = lcOrchestrationPrompt({
      prompt: "Run tests.",
      hasLCMcp: true,
      hasDeviceTools: false,
      hasBrowserTools: false,
      orchestrationDelivered: false,
      deviceInstructionsDelivered: false,
      browserInstructionsDelivered: false,
    });
    assert.equal(stripLCPromptInstructions(wrappedOrch), "Run tests.");

    const instructionsFirst = `<linecamp_instructions>\n## LineCamp interaction mode: Default\n</linecamp_instructions>\n\n<user_request>\nOld turn.\n</user_request>`;
    assert.equal(stripLCPromptInstructions(instructionsFirst), "Old turn.");
    const quotesEnvelope = lcAcpPromptWithInstructions({
      prompt: `${wrappedAcp}\nWhat is this?`,
      state: {
        interactionMode: "plan",
        hasLCMcp: false,
        hasDeviceTools: false,
        hasBrowserTools: false,
      },
    });
    assert.equal(stripLCPromptInstructions(quotesEnvelope), `${wrappedAcp}\nWhat is this?`);
    for (const own of [
      "<user_request>\nHi\n</user_request>\n\n<linecamp_instructions>\n## LineCamp interaction mode: default\nWhy is this present?\n</linecamp_instructions>",
      "<user_request>\nMine\n</user_request>\n\n<linecamp_instructions>\nMine too\n</linecamp_instructions>",
      `${wrappedAcp}\nWhat is this?</runtime_info>`,
      wrappedAcp.replace("\n</linecamp", "\nWhy did you run this command?\n</linecamp"),
      wrappedAcp.replace("\n\n[LineCamp ", "\nWhy did you run this command?\n\n[LineCamp "),
    ]) {
      assert.equal(stripLCPromptInstructions(own), own);
    }

    const prose = "Why does <linecamp_instructions> show up in chat?";
    assert.equal(stripLCPromptInstructions(prose), prose);
  });
});
