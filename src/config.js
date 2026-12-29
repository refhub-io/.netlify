import fs from "node:fs";
import path from "node:path";

const DEFAULT_MAX_BULK_ITEMS = 50;
const DEFAULT_MAX_BODY_BYTES = 50 * 1024 * 1024;
const DEFAULT_ALLOWED_ORIGINS = ["https://refhub.io", "http://localhost:3000", "http://localhost:5173", "http://localhost:8080", "http://localhost:8081"];
const DEFAULT_SEMANTIC_SCHOLAR_RATE_LIMIT_MAX_REQUESTS = 60;
const DEFAULT_SEMANTIC_SCHOLAR_RATE_LIMIT_WINDOW_MS = 60 * 1000;
const DEFAULT_SEMANTIC_SCHOLAR_TIMEOUT_MS = 8000;
const DEFAULT_OPENALEX_DAILY_BUDGET_USD = 1.0;
const DEFAULT_OPENALEX_TIMEOUT_MS = 8000;
const LOCAL_ENV_FILES = [".env.local", ".env"];

let localEnvLoaded = false;

/** @param {string} rawValue */
function parseEnvValue(rawValue) {
  const trimmed = rawValue.trim();
  if (!trimmed) {
    return "";
  }

  if (
    (trimmed.startsWith("\"") && trimmed.endsWith("\"")) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }

  return trimmed.replace(/\s+#.*$/, "");
}

/** @param {string} filePath */
function loadEnvFile(filePath) {
  const source = fs.readFileSync(filePath, "utf8");
  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    const match = trimmed.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) {
      continue;
    }

    const [, key, rawValue] = match;
    if (process.env[key] === undefined) {
      process.env[key] = parseEnvValue(rawValue);
    }
  }
}

function ensureLocalEnvLoaded() {
  if (localEnvLoaded) {
    return;
  }
  // Under vitest, leave a local .env alone, as CI has none: its real keys (the production database
  // and API keys) would otherwise fill in whatever a test leaves unset or deletes.
  if (process.env.VITEST) {
    localEnvLoaded = true;
    return;
  }

  const cwd = process.cwd();
  for (const relativePath of LOCAL_ENV_FILES) {
    const filePath = path.join(cwd, relativePath);
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      loadEnvFile(filePath);
    }
  }

  localEnvLoaded = true;
}

/** @param {string} name */
function readRequired(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }

  return value;
}

/**
 * @param {string} name
 * @param {number} defaultValue
 */
function readPositiveInteger(name, defaultValue) {
  const raw = process.env[name];
  if (raw === undefined || raw === null || raw === "") {
    return defaultValue;
  }

  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer`);
  }

  return value;
}

/**
 * @param {string} name
 * @param {number} defaultValue
 */
function readPositiveNumber(name, defaultValue) {
  const raw = process.env[name];
  if (raw === undefined || raw === null || raw === "") {
    return defaultValue;
  }

  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive number`);
  }

  return value;
}

/** The API rate limits' mode (#70): "log" (the default), "enforce" or "off". */
function readRateLimitMode() {
  const raw = process.env.REFHUB_API_RATE_LIMIT_MODE || "log";
  if (raw !== "log" && raw !== "enforce" && raw !== "off") {
    throw new Error("REFHUB_API_RATE_LIMIT_MODE must be log, enforce or off");
  }
  return /** @type {"log" | "enforce" | "off"} */ (raw);
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
/** @param {string | undefined} value */
const isLoopbackUrl = (value) => { try { return LOOPBACK.has(new URL(String(value)).hostname); } catch { return false; } };

/**
 * BIBBI_LLM_BASE_URL_OVERRIDE, only where it can't do harm: the API runs against a local database
 * (SUPABASE_URL on loopback) and the override points at a local address too. Production's database
 * is hosted, so there it never takes effect, even if it's set by mistake; it's ignored, with a
 * warning, rather than sending users' keys elsewhere.
 */
function localOnlyLlmOverride() {
  const override = process.env.BIBBI_LLM_BASE_URL_OVERRIDE;
  if (!override) return null;
  if (isLoopbackUrl(process.env.SUPABASE_URL) && isLoopbackUrl(override)) return override;
  console.warn("BIBBI_LLM_BASE_URL_OVERRIDE ignored: it only applies to a local stack (local database, local address)");
  return null;
}

export function getConfig() {
  ensureLocalEnvLoaded();

  return {
    supabaseUrl: readRequired("SUPABASE_URL"),
    supabaseServiceRoleKey: readRequired("SUPABASE_SERVICE_ROLE_KEY"),
    // For querying as the API key's owner, so the database's RLS decides access (#49). Both are
    // needed; without them every route keeps using the service role.
    supabasePublishableKey: process.env.SUPABASE_PUBLISHABLE_KEY || null,
    supabaseJwtSigningKey: process.env.SUPABASE_JWT_SIGNING_KEY || null,
    apiKeyPepper: readRequired("REFHUB_API_KEY_PEPPER"),
    appBaseUrl: process.env.REFHUB_APP_BASE_URL || null,
    // The API's own public address, which the OAuth documents name; Netlify sets URL on every deploy.
    apiBaseUrl: (process.env.REFHUB_API_BASE_URL || process.env.URL || "").replace(/\/+$/, "") || null,
    semanticScholarApiKey: process.env.SEMANTIC_SCHOLAR_API_KEY || null,
    // Per API key or user, per cost class, per window (#70).
    apiRateLimitMode: readRateLimitMode(),
    apiRateLimitWindowMs: readPositiveInteger("REFHUB_API_RATE_LIMIT_WINDOW_MS", 60 * 1000),
    apiRateLimits: {
      read: readPositiveInteger("REFHUB_API_RATE_LIMIT_READ", 600),
      write: readPositiveInteger("REFHUB_API_RATE_LIMIT_WRITE", 120),
      heavy: readPositiveInteger("REFHUB_API_RATE_LIMIT_HEAVY", 20),
    },
    semanticScholarRateLimitMaxRequests: readPositiveInteger(
      "SEMANTIC_SCHOLAR_RATE_LIMIT_MAX_REQUESTS",
      DEFAULT_SEMANTIC_SCHOLAR_RATE_LIMIT_MAX_REQUESTS,
    ),
    semanticScholarRateLimitWindowMs: readPositiveInteger(
      "SEMANTIC_SCHOLAR_RATE_LIMIT_WINDOW_MS",
      DEFAULT_SEMANTIC_SCHOLAR_RATE_LIMIT_WINDOW_MS,
    ),
    // Pacing the shared key (take_semantic_scholar_slot): one call per interval, for everyone; a
    // call waits up to the max for its slot, else it's refused at once with the wait.
    semanticScholarMinIntervalMs: readPositiveInteger("SEMANTIC_SCHOLAR_MIN_INTERVAL_MS", 1100),
    semanticScholarMaxSlotWaitMs: readPositiveInteger("SEMANTIC_SCHOLAR_MAX_SLOT_WAIT_MS", 2000),
    semanticScholarTimeoutMs: readPositiveInteger(
      "SEMANTIC_SCHOLAR_TIMEOUT_MS",
      DEFAULT_SEMANTIC_SCHOLAR_TIMEOUT_MS,
    ),
    openalexApiKey: process.env.OPENALEX_API_KEY || null,
    openalexDailyBudgetUsd: readPositiveNumber(
      "OPENALEX_DAILY_BUDGET_USD",
      DEFAULT_OPENALEX_DAILY_BUDGET_USD,
    ),
    openalexTimeoutMs: readPositiveInteger(
      "OPENALEX_TIMEOUT_MS",
      DEFAULT_OPENALEX_TIMEOUT_MS,
    ),
    googleDriveClientId: process.env.GOOGLE_DRIVE_CLIENT_ID || null,
    googleDriveClientSecret: process.env.GOOGLE_DRIVE_CLIENT_SECRET || null,
    googleDriveRedirectUri: process.env.GOOGLE_DRIVE_REDIRECT_URI || null,
    googleDriveStateSecret: process.env.GOOGLE_DRIVE_STATE_SECRET || null,
    googleDriveTokenSecret: process.env.GOOGLE_DRIVE_TOKEN_SECRET || null,
    // Encrypts users' own Semantic Scholar / OpenAlex keys (#31). Without it the feature is off.
    providerKeySecret: process.env.PROVIDER_KEY_SECRET || null,
    // Points every bibbi LLM preset at one base URL (refhub-io/.netlify#103). Local integration
    // tests only, against a fake provider; never set in production.
    llmBaseUrlOverride: localOnlyLlmOverride(),
    // How long a bibbi turn may stream before it stops itself (functions/bibbi-turn.mjs): under
    // Netlify's limit for streaming functions (60 s documented; some sites still end at 30 s).
    bibbiTurnDeadlineMs: readPositiveInteger("BIBBI_TURN_DEADLINE_MS", 50000),
    googleDriveFolderName: process.env.GOOGLE_DRIVE_FOLDER_NAME || "refhub",
    googleDriveMaxUploadBytes: (() => {
      const n = Number(process.env.GOOGLE_DRIVE_MAX_UPLOAD_BYTES || 25 * 1024 * 1024);
      if (!Number.isInteger(n) || n < 1) {
        throw new Error("GOOGLE_DRIVE_MAX_UPLOAD_BYTES must be a positive integer");
      }
      return n;
    })(),
    maxBulkItems: (() => {
      const n = Number(process.env.REFHUB_API_MAX_BULK_ITEMS || DEFAULT_MAX_BULK_ITEMS);
      if (!Number.isInteger(n) || n < 1) {
        throw new Error("REFHUB_API_MAX_BULK_ITEMS must be a positive integer");
      }
      return n;
    })(),
    maxBodyBytes: (() => {
      const n = Number(process.env.REFHUB_API_MAX_BODY_BYTES || DEFAULT_MAX_BODY_BYTES);
      if (!Number.isInteger(n) || n < 1) {
        throw new Error("REFHUB_API_MAX_BODY_BYTES must be a positive integer");
      }
      return n;
    })(),
    allowedOrigins: (() => {
      const raw = process.env.REFHUB_API_ALLOWED_ORIGINS;
      const values = raw
        ? raw.split(",").map((value) => value.trim()).filter(Boolean)
        : DEFAULT_ALLOWED_ORIGINS;

      return [...new Set(values)];
    })(),
    auditDisabled: process.env.REFHUB_API_AUDIT_DISABLED === "true",
  };
}
