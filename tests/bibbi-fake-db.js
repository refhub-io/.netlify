// An in-memory stand-in for the parts of the Supabase client bibbi's code uses: from(table) with
// select / insert / update / upsert / delete, the filters eq / neq / lt / lte / gt / gte / in / is,
// order, limit, range, single / maybeSingle. Rows live in `tables`; every write is recorded in
// `writes`. Not a general PostgREST emulator: enough for bibbi's tests.
import { randomUUID } from "node:crypto";

/** @param {Record<string, Record<string, unknown>[]>} [initial] */
export function fakeDb(initial = {}) {
  /** @type {Record<string, Record<string, unknown>[]>} */
  const tables = Object.fromEntries(Object.entries(initial).map(([name, rows]) => [name, rows.map((r) => ({ ...r }))]));
  /** @type {{ table: string; op: string; payload?: unknown; filters: unknown[] }[]} */
  const writes = [];
  const rowsOf = (/** @type {string} */ name) => (tables[name] ??= []);

  const from = (/** @type {string} */ table) => {
    const state = {
      op: "select",
      /** @type {unknown} */ payload: null,
      /** @type {((row: Record<string, unknown>) => boolean)[]} */ filters: [],
      /** @type {unknown[]} */ filterLog: [],
      /** @type {{ column: string; ascending: boolean }[]} */ order: [],
      /** @type {number | null} */ limit: null,
      /** @type {[number, number] | null} */ range: null,
      single: /** @type {null | "single" | "maybe"} */ (null),
      returning: false,
      /** @type {string | undefined} */ onConflict: undefined,
    };
    const filter = (/** @type {string} */ name, /** @type {(v: unknown) => boolean} */ test, /** @type {string} */ column, /** @type {unknown} */ value) => {
      state.filters.push((row) => test(row[column]));
      state.filterLog.push([name, column, value]);
      return builder;
    };
    const builder = {
      select: () => { state.returning = state.op !== "select" || state.returning; return builder; },
      insert: (/** @type {unknown} */ payload) => { state.op = "insert"; state.payload = payload; return builder; },
      update: (/** @type {unknown} */ payload) => { state.op = "update"; state.payload = payload; return builder; },
      upsert: (/** @type {unknown} */ payload, /** @type {{ onConflict?: string } | undefined} */ opts) => { state.op = "upsert"; state.payload = payload; state.onConflict = opts?.onConflict; return builder; },
      delete: () => { state.op = "delete"; return builder; },
      eq: (/** @type {string} */ c, /** @type {unknown} */ v) => filter("eq", (x) => x === v, c, v),
      neq: (/** @type {string} */ c, /** @type {unknown} */ v) => filter("neq", (x) => x !== v, c, v),
      lt: (/** @type {string} */ c, /** @type {any} */ v) => filter("lt", (x) => /** @type {any} */ (x) < v, c, v),
      lte: (/** @type {string} */ c, /** @type {any} */ v) => filter("lte", (x) => /** @type {any} */ (x) <= v, c, v),
      gt: (/** @type {string} */ c, /** @type {any} */ v) => filter("gt", (x) => /** @type {any} */ (x) > v, c, v),
      gte: (/** @type {string} */ c, /** @type {any} */ v) => filter("gte", (x) => /** @type {any} */ (x) >= v, c, v),
      in: (/** @type {string} */ c, /** @type {unknown[]} */ v) => filter("in", (x) => v.includes(x), c, v),
      is: (/** @type {string} */ c, /** @type {unknown} */ v) => filter("is", (x) => (x ?? null) === v, c, v),
      order: (/** @type {string} */ column, /** @type {{ ascending?: boolean } | undefined} */ opts) => { state.order.push({ column, ascending: opts?.ascending !== false }); return builder; },
      limit: (/** @type {number} */ n) => { state.limit = n; return builder; },
      range: (/** @type {number} */ a, /** @type {number} */ b) => { state.range = [a, b]; return builder; },
      single: () => { state.single = "single"; return builder; },
      maybeSingle: () => { state.single = "maybe"; return builder; },
      then: (/** @type {(v: unknown) => unknown} */ resolve, /** @type {(e: unknown) => unknown} */ reject) => Promise.resolve(run()).then(resolve, reject),
    };
    const matches = (/** @type {Record<string, unknown>} */ row) => state.filters.every((f) => f(row));
    const finish = (/** @type {Record<string, unknown>[]} */ rows) => {
      let out = [...rows];
      for (const { column, ascending } of [...state.order].reverse()) {
        out.sort((a, b) => {
          const x = /** @type {any} */ (a[column]); const y = /** @type {any} */ (b[column]);
          return (x < y ? -1 : x > y ? 1 : 0) * (ascending ? 1 : -1);
        });
      }
      if (state.range) out = out.slice(state.range[0], state.range[1] + 1);
      if (state.limit !== null) out = out.slice(0, state.limit);
      if (state.single) {
        if (out.length === 0) return state.single === "maybe" ? { data: null, error: null } : { data: null, error: { code: "PGRST116", message: "no rows" } };
        // As PostgREST: more than one row for single() or maybeSingle() is an error, never the first row.
        if (out.length > 1) return { data: null, error: { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned" } };
        return { data: { ...out[0] }, error: null };
      }
      return { data: out.map((r) => ({ ...r })), error: null };
    };
    const run = () => {
      const rows = rowsOf(table);
      if (state.op !== "select") writes.push({ table, op: state.op, payload: state.payload, filters: state.filterLog });
      if (state.op === "select") return finish(rows.filter(matches));
      if (state.op === "insert" || state.op === "upsert") {
        const items = /** @type {Record<string, unknown>[]} */ (Array.isArray(state.payload) ? state.payload : [state.payload]);
        const keys = state.onConflict ? state.onConflict.split(",") : null;
        const out = [];
        for (const item of items) {
          const row = { id: randomUUID(), created_at: new Date().toISOString(), ...item };
          const existing = keys ? rows.findIndex((r) => keys.every((k) => r[k] === row[k])) : -1;
          if (existing >= 0) { rows[existing] = { ...rows[existing], ...item }; out.push(rows[existing]); } else { rows.push(row); out.push(row); }
        }
        return state.returning || state.single ? finish(out) : { data: null, error: null };
      }
      if (state.op === "update") {
        const hit = rows.filter(matches);
        for (const row of hit) Object.assign(row, state.payload);
        return state.returning || state.single ? finish(hit) : { data: null, error: null };
      }
      if (state.op === "delete") {
        const keep = rows.filter((r) => !matches(r));
        const removed = rows.length - keep.length;
        tables[table] = keep;
        return { data: null, error: null, count: removed };
      }
      return { data: null, error: { message: `unsupported op ${state.op}` } };
    };
    return builder;
  };

  return { from, tables, writes };
}
