/**
 * Shared test helpers for RefHub V2 route unit tests.
 *
 * makeMockSupabase — builds a lightweight chainable Supabase mock.
 *   Each method call on the chain (select, insert, update, delete, eq, in,
 *   ilike, or, order, range, contains, filter) returns the same chain so
 *   callers can fluently compose queries.  Terminal methods (maybeSingle,
 *   single) and the thenable protocol (then/catch) resolve to the
 *   pre-configured { data, error, count } result for the given table.
 *
 * makeMockSupabaseMulti — same, but each table maps to an array of results
 *   consumed in order (first call → first result, second call → second, …).
 */

function makeChain(result) {
  const proxy = new Proxy(
    {},
    {
      get(_, prop) {
        // Thenable — makes `await supabase.from('x').delete().eq(…)` work.
        if (prop === "then") return (fn) => Promise.resolve(result).then(fn);
        if (prop === "catch") return (fn) => Promise.resolve(result).catch(fn);
        if (prop === "finally") return (fn) => Promise.resolve(result).finally(fn);
        // Terminal selectors
        if (prop === "maybeSingle") return () => Promise.resolve(result);
        if (prop === "single") return () => Promise.resolve(result);
        // Any other method (select, insert, eq, in, order, …) stays chainable
        return () => makeChain(result);
      },
    },
  );
  return proxy;
}

/**
 * @param {Record<string, {data?: unknown, error?: unknown, count?: number}>} tableResults
 *   Map of table name → { data, error, count }.  Tables not listed resolve
 *   to { data: null, error: null }.
 */
const DEFAULT_RATE_LIMIT_RPC_RESULT = { data: [{ allowed: true, retry_after_seconds: 0 }], error: null };

export function makeMockSupabase(tableResults = {}, rpcResults = {}) {
  return {
    from: (table) => makeChain(tableResults[table] ?? { data: null, error: null }),
    rpc: (fn, _args) => Promise.resolve(rpcResults[fn] ?? DEFAULT_RATE_LIMIT_RPC_RESULT),
    auth: {
      getUser: () => Promise.resolve({ data: { user: null }, error: null }),
    },
  };
}

/**
 * Multi-call variant: each table maps to an array of results, returned one
 * per call in sequence.  Useful when the same table is queried differently
 * in a single handler (e.g., select then update).
 *
 * @param {Record<string, Array<{data?: unknown, error?: unknown, count?: number}>>} tableResultQueues
 */
export function makeMockSupabaseMulti(tableResultQueues = {}, rpcResults = {}) {
  const cursors = {};
  return {
    from: (table) => {
      const queue = tableResultQueues[table] ?? [];
      const idx = cursors[table] ?? 0;
      cursors[table] = idx + 1;
      const result = queue[idx] ?? { data: null, error: null };
      return makeChain(result);
    },
    rpc: (fn, _args) => {
      const queue = rpcResults[fn] ?? [];
      const idx = cursors[fn] ?? 0;
      cursors[fn] = idx + 1;
      const result = Array.isArray(queue) ? (queue[idx] ?? DEFAULT_RATE_LIMIT_RPC_RESULT) : queue;
      return Promise.resolve(result);
    },
    auth: {
      getUser: () => Promise.resolve({ data: { user: null }, error: null }),
    },
  };
}

/**
 * Build an API-key principal. scopes accepts an array; it is stored as a Set
 * to match the real authenticateApiKey shape.
 */
export function makeApiKeyPrincipal(overrides = {}) {
  const scopeList = overrides.scopes ?? ["vaults:read", "vaults:write", "vaults:export", "vaults:admin"];
  return {
    authType: "api_key",
    keyId: "key-test",
    userId: overrides.userId ?? "user-test",
    label: "Test Key",
    scopes: new Set(scopeList),
    restrictedVaultIds: overrides.restrictedVaultIds ?? null,
  };
}

/** Build a management-user principal (no scopes Set). */
export function makeManagementPrincipal(overrides = {}) {
  return {
    authType: "management_user",
    userId: overrides.userId ?? "user-test",
    email: overrides.email ?? "test@example.com",
  };
}

/** Build a minimal request context. */
export function makeContext(overrides = {}) {
  return {
    requestId: overrides.requestId ?? "req-test-001",
    startedAt: Date.now(),
    path: overrides.path ?? "/api/v1/test",
    method: overrides.method ?? "GET",
    ipAddress: null,
    userAgent: null,
  };
}

/**
 * Build a minimal Netlify event.
 * @param {{ method?, path?, headers?, query?, body? }} overrides
 */
export function makeEvent(overrides = {}) {
  return {
    httpMethod: overrides.method ?? "GET",
    path: overrides.path ?? "/api/v1/test",
    headers: overrides.headers ?? {},
    queryStringParameters: overrides.query ?? null,
    body: overrides.body ?? null,
    isBase64Encoded: false,
  };
}

/**
 * Build a mock vault row that resolveVaultAccess will accept as "owned".
 * user_id defaults to 'user-test' to match makeApiKeyPrincipal().
 */
export function makeMockVault(overrides = {}) {
  return {
    id: overrides.id ?? "vault-test",
    user_id: overrides.user_id ?? "user-test",
    name: overrides.name ?? "Test Vault",
    description: null,
    color: "#6366f1",
    public_slug: null,
    category: null,
    abstract: null,
    created_at: "2025-01-01T00:00:00Z",
    updated_at: "2025-01-01T00:00:00Z",
    visibility: overrides.visibility ?? "private",
    archived_at: overrides.archived_at ?? null,
  };
}

/** Parse the response body JSON and return it. */
export function parseBody(response) {
  return JSON.parse(response.body);
}

/**
 * Multi-call variant that also captures insert/update/or arguments for
 * specified tables.  Useful for asserting what data was written to the DB.
 *
 * @param {Record<string, Array<{data?, error?, count?}>>} tableResultQueues
 * @param {string[]} captureTargets  table names whose insert/update/or calls should be recorded
 * @returns {{ supabase, captured: Record<string, { inserts: any[], updates: any[], orFilters: string[] }> }}
 */
export function makeCapturingSupabaseMulti(tableResultQueues = {}, captureTargets = []) {
  const cursors = {};
  const captured = Object.fromEntries(
    captureTargets.map((t) => [t, { inserts: [], updates: [], orFilters: [] }]),
  );

  function makeChain(table, result) {
    const shouldCapture = captureTargets.includes(table);
    const proxy = new Proxy(
      {},
      {
        get(_, prop) {
          if (prop === "then") return (fn) => Promise.resolve(result).then(fn);
          if (prop === "catch") return (fn) => Promise.resolve(result).catch(fn);
          if (prop === "finally") return (fn) => Promise.resolve(result).finally(fn);
          if (prop === "maybeSingle") return () => Promise.resolve(result);
          if (prop === "single") return () => Promise.resolve(result);
          if (shouldCapture) {
            if (prop === "insert") return (arg) => { captured[table].inserts.push(arg); return proxy; };
            if (prop === "update") return (arg) => { captured[table].updates.push(arg); return proxy; };
            if (prop === "or") return (filter) => { captured[table].orFilters.push(filter); return proxy; };
          }
          return () => proxy;
        },
      },
    );
    return proxy;
  }

  return {
    supabase: {
      from(table) {
        const queue = tableResultQueues[table] ?? [];
        const idx = cursors[table] ?? 0;
        cursors[table] = idx + 1;
        const result = queue[idx] ?? { data: null, error: null };
        return makeChain(table, result);
      },
      auth: { getUser: () => Promise.resolve({ data: { user: null }, error: null }) },
    },
    captured,
  };
}

/**
 * Gives a mock an rpc() that records each call as { fn, args } and answers from rpcResults (the
 * rate-limit default otherwise). For mocks without rpc(), such as makeCapturingSupabaseMulti's.
 */
export function withRecordedRpc(supabase, rpcResults = {}) {
  const rpcCalls = [];
  return {
    supabase: {
      ...supabase,
      rpc: (fn, args) => {
        rpcCalls.push({ fn, args });
        // A result may be a function of the call's arguments, for a different answer each call.
        const result = rpcResults[fn];
        return Promise.resolve((typeof result === "function" ? result(args) : result) ?? DEFAULT_RATE_LIMIT_RPC_RESULT);
      },
    },
    rpcCalls,
  };
}

/** A Supabase stand-in: each table answers from its queue in turn, and every call is recorded. */
export function makeRecordingSupabase(queues, rpcs = {}) {
  const calls = [];
  const cursors = {};
  const chain = (table, result) => {
    const proxy = new Proxy({}, {
      get(_, prop) {
        if (prop === "then") return (resolve, reject) => Promise.resolve(result).then(resolve, reject);
        if (prop === "maybeSingle" || prop === "single") return () => { calls.push({ table, method: prop, args: [] }); return Promise.resolve(result); };
        return (...args) => { calls.push({ table, method: prop, args }); return proxy; };
      },
    });
    return proxy;
  };
  return {
    calls,
    supabase: {
      from(table) {
        const i = cursors[table] ?? 0;
        cursors[table] = i + 1;
        return chain(table, (queues[table] ?? [])[i] ?? { data: null, error: null });
      },
      rpc: (fn) => Promise.resolve(rpcs[fn] ?? { data: [{ allowed: true, retry_after_seconds: 0 }], error: null }),
    },
  };
}
