import { describe, expect, it } from "vite-plus/test";

import { isLegalDocumentUrl, PRIVACY_POLICY_URL } from "./legal-document-url";

describe("isLegalDocumentUrl", () => {
  it("opens the published privacy policy", () => {
    expect(PRIVACY_POLICY_URL).toBe("https://linecamp.dev/privacy");
    expect(isLegalDocumentUrl(PRIVACY_POLICY_URL)).toBe(true);
  });

  it.each(["https://example.com/legal"])(
    "rejects a URL outside the legal-document allowlist: %s",
    (url) => {
      expect(isLegalDocumentUrl(url)).toBe(false);
    },
  );
});
