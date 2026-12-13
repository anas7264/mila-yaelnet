const META_PREFIX = "mila-expression-sync-meta-v1:";
const DEVICE_KEY = "mila-expression-sync-device-v1";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function plain(value) { return value !== null && typeof value === "object" && !Array.isArray(value); }
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (plain(value)) return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}
function same(a, b) { return JSON.stringify(canonical(a ?? null)) === JSON.stringify(canonical(b ?? null)); }
function isoTimestamp(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
function stateOf(row) { return row ? { document: row.document, deletedAt: isoTimestamp(row.deleted_at) } : null; }
function sameExpressionState(a, b) {
  if (a === null || b === null) return a === b;
  return same(a.document, b.document) && Boolean(a.deletedAt) === Boolean(b.deletedAt);
}
function localMap(library, archive) {
  const map = new Map();
  for (const expression of library.expressions) map.set(expression.id, { document: expression, deletedAt: null });
  for (const item of archive) map.set(item.id, { document: item.expression, deletedAt: item.deletedAt });
  return map;
}
function mapToLocal(map, updatedAt) {
  const expressions = [], deletedExpressions = [], archive = [];
  for (const [id, value] of map) {
    if (!value || !plain(value.document)) continue;
    if (value.deletedAt) {
      deletedExpressions.push({ id, deletedAt: value.deletedAt });
      archive.push({ id, deletedAt: value.deletedAt, expression: value.document });
    } else expressions.push(value.document);
  }
  return { library: { schemaVersion: 1, updatedAt, expressions, deletedExpressions }, archive };
}
function result(ok, code, details = {}) { return { ok, code, ...details }; }

export function createExpressionSync(options = {}) {
  const storage = options.storage, client = options.client, userId = options.userId;
  const storageRef = options.storageRef || globalThis.localStorage;
  const onStatus = typeof options.onStatus === "function" ? options.onStatus : () => {};
  const deviceId = (() => {
    let id = storageRef.getItem(DEVICE_KEY);
    if (!UUID_PATTERN.test(id || "")) {
      id = globalThis.crypto?.randomUUID?.();
      if (!id) throw new Error("Secure UUID generation is unavailable.");
      storageRef.setItem(DEVICE_KEY, id);
    }
    return id;
  })();
  const metaKey = META_PREFIX + encodeURIComponent(userId);
  let active = true, running = null, rerunRequested = false;
  function currentUser() { return active && options.getUserId?.() === userId; }
  function readMeta() {
    try {
      const value = JSON.parse(storageRef.getItem(metaKey) || "{}");
      if (!plain(value) || value.userId !== userId || !plain(value.documents || {})) return { userId, documents: {}, plans: {} };
      return { userId, documents: value.documents || {}, plans: value.plans || {} };
    } catch { return { userId, documents: {}, plans: {} }; }
  }
  function writeMeta(meta) {
    if (!currentUser()) throw new Error("Account changed; expression sync was stopped.");
    storageRef.setItem(metaKey, JSON.stringify(meta));
  }
  async function fetchRemote() {
    const rows = [], pageSize = 500;
    for (let from = 0; ; from += pageSize) {
      const { data, error } = await client.from("expression_templates")
        .select("expression_id,document_schema_version,document,revision,updated_at,updated_by_device_id,last_mutation_id,deleted_at")
        .order("updated_at", { ascending: true }).range(from, from + pageSize - 1);
      if (error) throw error;
      if (!Array.isArray(data)) throw new Error("Invalid cloud expression response.");
      rows.push(...data);
      if (data.length < pageSize) break;
      if (rows.length > 10000) throw new Error("Cloud expression library exceeds the supported record limit.");
    }
    if (!currentUser()) throw new Error("Account changed during cloud read.");
    const model = await import("./expression-model.mjs");
    const map = new Map();
    for (const row of rows) {
      if (!row || typeof row.expression_id !== "string" || !UUID_PATTERN.test(row.expression_id) || !plain(row.document) ||
          row.document.id !== row.expression_id || row.document_schema_version !== 1 ||
          !Number.isSafeInteger(Number(row.revision)) || Number(row.revision) < 1) throw new Error("Cloud expression row failed client validation.");
      const validated = model.validateExpression(row.document);
      if (!validated.ok) throw new Error("Cloud expression document failed domain validation.");
      if (map.has(row.expression_id)) throw new Error("Cloud returned duplicate expression IDs.");
      const updatedAt = isoTimestamp(row.updated_at);
      const deletedAt = row.deleted_at ? isoTimestamp(row.deleted_at) : null;
      if (!updatedAt || (row.deleted_at && !deletedAt)) throw new Error("Cloud expression timestamps are invalid.");
      map.set(row.expression_id, { document: validated.value, deleted_at: deletedAt, revision: Number(row.revision), updated_at: updatedAt });
    }
    return map;
  }
  async function stableMutationId(seed) {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(seed));
    const data = new Uint8Array(digest).slice(0, 16);
    data[6] = (data[6] & 0x0f) | 0x50;
    data[8] = (data[8] & 0x3f) | 0x80;
    const hex = [...data].map(value => value.toString(16).padStart(2, "0")).join("");
    return hex.slice(0,8)+"-"+hex.slice(8,12)+"-"+hex.slice(12,16)+"-"+hex.slice(16,20)+"-"+hex.slice(20);
  }
  function desiredForMutation(mutation, remote) {
    if (mutation.operation === "upsert" || mutation.operation === "restore") return [{ expressionId: mutation.expressionId, document: mutation.expression, deleted: false }];
    if (mutation.operation === "delete") return [{ expressionId: mutation.expressionId, document: mutation.expression, deleted: true }];
    if (mutation.operation === "replace-library") {
      const desired = new Map();
      for (const expression of mutation.library.expressions) desired.set(expression.id, { expression, deleted: false });
      for (const item of mutation.archive) desired.set(item.id, { expression: item.expression, deleted: true });
      for (const tombstone of mutation.library.deletedExpressions) if (!desired.has(tombstone.id)) {
        const row = remote.get(tombstone.id);
        if (!row) throw new Error("Backup lacks deleted expression content required for cloud sync.");
        desired.set(tombstone.id, { expression: row.document, deleted: true });
      }
      for (const [id, row] of remote) if (!desired.has(id)) desired.set(id, { expression: row.document, deleted: true });
      return [...desired].map(([expressionId, value]) => ({ expressionId, document: value.expression, deleted: value.deleted }));
    }
    throw new Error("Unsupported local expression operation: " + mutation.operation);
  }
  async function preparePlan(mutation, remote, meta) {
    const desired = desiredForMutation(mutation, remote), items = [];
    for (const target of desired) {
      const row = remote.get(target.expressionId) || null;
      const wanted = { document: target.document, deletedAt: target.deleted ? "__deleted__" : null };
      const existing = row ? { document: row.document, deletedAt: row.deleted_at ? "__deleted__" : null } : null;
      if (same(existing, wanted)) continue;
      const baseline = meta.documents[target.expressionId] || null;
      if (row && (!baseline || !same(stateOf(row), baseline))) {
        throw Object.assign(new Error("This expression changed on another device. Neither copy was overwritten."), { code: "expression-conflict", expressionId: target.expressionId });
      }
      if (!row && baseline) throw Object.assign(new Error("A previously synchronized expression is missing in the cloud. No copy was overwritten."), { code: "expression-conflict", expressionId: target.expressionId });
      const mutationId = mutation.operation === "replace-library"
        ? await stableMutationId(mutation.id + ":" + target.expressionId + ":" + (target.deleted ? "delete" : "upsert"))
        : mutation.id;
      items.push({ expressionId: target.expressionId, document: target.document, deleted: target.deleted, expectedRevision: row?.revision || 0, mutationId, completed: false });
    }
    return { source: JSON.stringify(mutation), touchedIds: desired.map(target => target.expressionId), items };
  }
  async function runPlan(mutation, remote, meta) {
    let plan = meta.plans[mutation.id];
    if (plan && plan.source !== JSON.stringify(mutation)) throw new Error("Queued mutation changed after its cloud plan was prepared. Local data was preserved.");
    if (!plan) { plan = await preparePlan(mutation, remote, meta); meta.plans[mutation.id] = plan; writeMeta(meta); }
    for (const item of plan.items) {
      if (item.completed) continue;
      if (!currentUser()) throw new Error("Account changed during expression upload.");
      const { data, error } = await client.rpc("mutate_expression_template", {
        p_document: item.document, p_mutation_id: item.mutationId, p_device_id: deviceId,
        p_document_schema_version: 1, p_expected_revision: item.expectedRevision, p_deleted: item.deleted
      });
      if (error) throw error;
      if (!plain(data) || !["saved", "duplicate"].includes(data.status)) {
        if (data?.status === "conflict") throw Object.assign(new Error("Cloud revision conflict. Both copies were preserved."), { code: "expression-conflict", expressionId: item.expressionId });
        throw new Error("Unexpected response from expression synchronization RPC.");
      }
      item.completed = true;
      writeMeta(meta);
    }
    const acknowledged = await storage.acknowledgeMutation(mutation.id);
    if (!acknowledged?.ok) throw new Error(acknowledged?.error?.message || "Could not acknowledge saved local expression mutation.");
    const plannedTouchedIds = Array.isArray(plan.touchedIds)
      ? plan.touchedIds
      : plan.items.map(item => item.expressionId);
    if (plannedTouchedIds.some(id => typeof id !== "string" || !UUID_PATTERN.test(id))) {
      throw new Error("Persisted cloud sync plan contains an invalid expression ID.");
    }
    const touchedIds = new Set(plannedTouchedIds);
    delete meta.plans[mutation.id];
    const finalRows = await fetchRemote();
    for (const id of touchedIds) {
      const row = finalRows.get(id);
      if (row) meta.documents[id] = stateOf(row);
      else delete meta.documents[id];
    }
    writeMeta(meta);
    return finalRows;
  }
  function sameMaps(a, b) {
    if (a.size !== b.size) return false;
    for (const [id, value] of a) if (!b.has(id) || !sameExpressionState(value, b.get(id))) return false;
    return true;
  }
  async function reconcile(remote, meta) {
    const local = await storage.getState();
    if (!local?.ok) throw new Error(local?.error?.message || "Could not read local expression library.");
    if (local.outbox.pending.length) return result(false, "pending-local-mutations", { pending: local.outbox.pending.length });
    const localValues = localMap(local.library, local.outbox.archive);
    const remoteValues = new Map([...remote].map(([id, row]) => [id, { document: row.document, deletedAt: row.deleted_at || null }]));
    const baselineValues = new Map(Object.entries(meta.documents || {}));
    let merged = new Map();
    if (!baselineValues.size) {
      if (!localValues.size) merged = remoteValues;
      else if (sameMaps(localValues, remoteValues)) merged = localValues;
      else if (!remoteValues.size) throw Object.assign(new Error("Local expressions have no pending upload record. Export a backup before repairing this state."), { code: "expression-conflict" });
      else throw Object.assign(new Error("Both device and cloud contain expressions but have no shared sync baseline. Nothing was overwritten."), { code: "expression-conflict" });
    } else {
      const ids = new Set([...localValues.keys(), ...remoteValues.keys(), ...baselineValues.keys()]);
      for (const id of ids) {
        const localValue = localValues.get(id) || null, remoteValue = remoteValues.get(id) || null, baseValue = baselineValues.get(id) || null;
        const localChanged = !sameExpressionState(localValue, baseValue), remoteChanged = !sameExpressionState(remoteValue, baseValue);
        if (localChanged && remoteChanged && !sameExpressionState(localValue, remoteValue)) throw Object.assign(new Error("The same expression was edited or deleted differently on two devices. Both copies were preserved."), { code: "expression-conflict", expressionId: id });
        if (localChanged && !remoteChanged) throw Object.assign(new Error("A local expression change is missing from the upload queue. Nothing was overwritten."), { code: "expression-conflict", expressionId: id });
        const selected = remoteChanged ? remoteValue : localValue;
        if (selected) merged.set(id, selected);
      }
    }
    if (!sameMaps(localValues, merged)) {
      if (typeof options.canApplyRemote === "function" && !options.canApplyRemote()) {
        return result(false, "deferred-active-expression-session");
      }
      const latest = [...remote.values()].map(row => row.updated_at).filter(Boolean).sort().at(-1);
      const built = mapToLocal(merged, isoTimestamp(latest) || local.library.updatedAt);
      const applied = await storage.applyRemoteState(built, { expectedRevision: local.revision });
      if (!applied?.ok) throw new Error(applied?.error?.message || "Cloud expressions could not be applied locally.");
      try { await options.onApplied?.(); } catch (error) { console.warn("Expression UI refresh after cloud sync failed.", error); }
    }
    meta.documents = Object.fromEntries([...remote].map(([id, row]) => [id, stateOf(row)]));
    writeMeta(meta);
    return result(true, "synced", { count: remote.size });
  }
  async function syncNow() {
    if (running) { rerunRequested = true; return running; }
    running = (async () => {
      try {
        if (!currentUser()) return result(false, "not-authenticated");
        if (globalThis.navigator?.onLine === false) {
          const offline = result(false, "offline");
          onStatus(offline.code, offline);
          return offline;
        }
        onStatus("syncing");
        const meta = readMeta();
        for (let attempt = 0; attempt < 1001; attempt += 1) {
          if (!currentUser()) throw new Error("Account changed during expression sync.");
          let remote = await fetchRemote();
          const pending = await storage.getPendingMutations();
          if (!pending?.ok) throw new Error(pending?.error?.message || "Could not read local expression outbox.");
          const pendingIds = new Set(pending.mutations.map(mutation => mutation.id));
          let prunedPlan = false;
          for (const planId of Object.keys(meta.plans)) {
            if (!pendingIds.has(planId)) { delete meta.plans[planId]; prunedPlan = true; }
          }
          if (prunedPlan) writeMeta(meta);
          if (pending.mutations.length) {
            await runPlan(pending.mutations[0], remote, meta);
            continue;
          }
          remote = await fetchRemote();
          const final = await reconcile(remote, meta);
          if (!final.ok) {
            onStatus(final.code, final);
            return final;
          }
          const afterReconcile = await storage.getPendingMutations();
          if (!afterReconcile?.ok) throw new Error(afterReconcile?.error?.message || "Could not verify the expression outbox.");
          if (afterReconcile.mutations.length) continue;
          onStatus(final.code, final);
          return final;
        }
        throw new Error("Expression library changed continuously during sync; retry when editing pauses.");
      } catch (error) {
        const failed = result(false, error.code || "sync-error", { message: error.message, expressionId: error.expressionId || null });
        onStatus(failed.code, failed);
        return failed;
      } finally {
        const rerun = rerunRequested;
        rerunRequested = false;
        running = null;
        if (rerun && active) queueMicrotask(() => { void syncNow(); });
      }
    })();
    return running;
  }
  let pollHandle = null, realtimeChannel = null;
  const onVisibilityChange = () => { if (globalThis.document?.visibilityState === "visible") onRealtimeChange(); };
  const onRealtimeChange = () => { if (currentUser()) void syncNow(); };
  function startListeners() {
    if (typeof client.channel === "function") {
      try {
        realtimeChannel = client.channel("mila-expression-" + userId)
          .on("postgres_changes", {
            event: "*", schema: "public", table: "expression_templates",
            filter: "user_id=eq." + userId
          }, onRealtimeChange)
          .subscribe();
      } catch (error) {
        console.warn("Expression realtime subscription unavailable; periodic sync remains enabled.", error);
      }
    }
    if (typeof globalThis.setInterval === "function") {
      pollHandle = globalThis.setInterval(() => {
        if (!currentUser() || globalThis.navigator?.onLine === false ||
            globalThis.document?.visibilityState === "hidden") return;
        void syncNow();
      }, 60000);
      pollHandle?.unref?.();
    }
    globalThis.addEventListener?.("online", onRealtimeChange);
    globalThis.document?.addEventListener?.("visibilitychange", onVisibilityChange);
  }
  startListeners();
  function stop() {
    active = false;
    if (pollHandle !== null) globalThis.clearInterval?.(pollHandle);
    pollHandle = null;
    globalThis.removeEventListener?.("online", onRealtimeChange);
    globalThis.document?.removeEventListener?.("visibilitychange", onVisibilityChange);
    if (realtimeChannel && typeof client.removeChannel === "function") {
      try { void client.removeChannel(realtimeChannel); } catch {}
    }
    realtimeChannel = null;
  }
  return Object.freeze({ syncNow, stop, userId });
}

globalThis.MilaExpressionSync = Object.freeze({ createExpressionSync });
