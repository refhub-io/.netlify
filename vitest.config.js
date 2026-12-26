import { defineConfig } from "vitest/config";

// The placeholders CI sets (.github/workflows/ci.yml), so a local run matches it. src/config.js
// doesn't read a local .env under vitest: its values are the production database's and API keys.
export default defineConfig({
  test: {
    // Success responses through the handler are checked against their routes' output schemas (#101).
    setupFiles: ["./tests/setup-output.js"],
    env: {
      SUPABASE_URL: "http://localhost",
      SUPABASE_SERVICE_ROLE_KEY: "dummy",
      REFHUB_API_KEY_PEPPER: "dummy",
      REFHUB_API_AUDIT_DISABLED: "true",
      // Off, like the audit log: tests/rate-limit.test.js sets the mode it tests.
      REFHUB_API_RATE_LIMIT_MODE: "off",
    },
  },
});
