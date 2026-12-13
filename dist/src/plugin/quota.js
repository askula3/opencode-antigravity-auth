import { ANTIGRAVITY_ENDPOINT, ANTIGRAVITY_ENDPOINT_PROD, getAntigravityUserAgent, getRandomizedHeaders, ANTIGRAVITY_PROVIDER_ID, } from "../constants.js";
import { accessTokenExpired, formatRefreshParts, parseRefreshParts } from "./auth.js";
import { logQuotaFetch, logQuotaStatus } from "./debug.js";
import { ensureProjectContext } from "./project.js";
import { refreshAccessToken } from "./token.js";
import { getModelFamily } from "./transform/model-resolver.js";
const FETCH_TIMEOUT_MS = 10000;
function buildAuthFromAccount(account) {
    return {
        type: "oauth",
        refresh: formatRefreshParts({
            refreshToken: account.refreshToken,
            projectId: account.projectId,
            managedProjectId: account.managedProjectId,
        }),
        access: undefined,
        expires: undefined,
    };
}
function normalizeRemainingFraction(value) {
    // If value is missing or invalid, treat as exhausted (0%)
    if (typeof value !== "number" || !Number.isFinite(value)) {
        return 0;
    }
    if (value < 0)
        return 0;
    if (value > 1)
        return 1;
    return value;
}
function parseResetTime(resetTime) {
    if (!resetTime)
        return null;
    const timestamp = Date.parse(resetTime);
    if (!Number.isFinite(timestamp)) {
        return null;
    }
    return timestamp;
}
function classifyQuotaGroup(modelName, displayName) {
    const combined = `${modelName} ${displayName ?? ""}`.toLowerCase();
    if (combined.includes("claude")) {
        return "claude";
    }
    if (!combined.includes("gemini")) {
        return null;
    }
    const family = getModelFamily(modelName);
    return family === "gemini-flash" ? "gemini-flash" : "gemini-pro";
}
function aggregateQuota(models, selectable) {
    const groups = {};
    const catalog = {};
    if (!models) {
        return { groups, modelCount: 0 };
    }
    let totalCount = 0;
    for (const [modelName, entry] of Object.entries(models)) {
        if (!entry || typeof entry !== "object") {
            continue;
        }
        // Keep only catalog metadata. API experiments can contain unrelated prompts.
        catalog[modelName] = {
            displayName: entry.displayName,
            maxTokens: entry.maxTokens,
            maxOutputTokens: entry.maxOutputTokens,
            supportsImages: entry.supportsImages,
            supportsThinking: entry.supportsThinking,
            disabled: entry.disabled,
            selectable: selectable ? selectable.has(modelName) : undefined,
        };
        if (entry.disabled)
            continue;
        const group = classifyQuotaGroup(modelName, entry.displayName ?? entry.modelName);
        if (!group) {
            continue;
        }
        const quotaInfo = entry.quotaInfo;
        const remainingFraction = quotaInfo
            ? normalizeRemainingFraction(quotaInfo.remainingFraction)
            : undefined;
        const resetTime = quotaInfo?.resetTime;
        const resetTimestamp = parseResetTime(resetTime);
        totalCount += 1;
        const existing = groups[group];
        const nextCount = (existing?.modelCount ?? 0) + 1;
        const nextRemaining = remainingFraction === undefined
            ? existing?.remainingFraction
            : existing?.remainingFraction === undefined
                ? remainingFraction
                : Math.min(existing.remainingFraction, remainingFraction);
        let remainingFractionResetTime = existing?.remainingFractionResetTime;
        if (remainingFraction !== undefined && (existing?.remainingFraction === undefined || remainingFraction < existing.remainingFraction)) {
            remainingFractionResetTime = resetTimestamp === null ? undefined : resetTime;
        }
        else if (remainingFraction !== undefined && remainingFraction === existing?.remainingFraction && !remainingFractionResetTime && resetTimestamp !== null) {
            remainingFractionResetTime = resetTime;
        }
        let nextResetTime = existing?.resetTime;
        if (resetTimestamp !== null) {
            if (!existing?.resetTime) {
                nextResetTime = resetTime;
            }
            else {
                const existingTimestamp = parseResetTime(existing.resetTime);
                if (existingTimestamp === null || resetTimestamp < existingTimestamp) {
                    nextResetTime = resetTime;
                }
            }
        }
        groups[group] = {
            remainingFraction: nextRemaining,
            resetTime: nextResetTime,
            remainingFractionResetTime,
            modelCount: nextCount,
        };
    }
    return { groups, modelCount: totalCount, models: catalog };
}
/**
 * Executes a fetch request and reads its response body under a shared timeout and caller abort signal.
 */
async function fetchWithDeadline(url, options, readBody, signal, timeoutMs = FETCH_TIMEOUT_MS) {
    const controller = new AbortController();
    const forwardAbort = () => {
        controller.abort(signal?.reason ?? new DOMException("The operation was aborted.", "AbortError"));
    };
    if (signal) {
        if (signal.aborted) {
            forwardAbort();
        }
        else {
            signal.addEventListener("abort", forwardAbort, { once: true });
        }
    }
    let onControllerAbort;
    const abortPromise = new Promise((_resolve, reject) => {
        onControllerAbort = () => reject(controller.signal.reason ?? new DOMException("The operation was aborted.", "AbortError"));
        if (controller.signal.aborted) {
            onControllerAbort();
            return;
        }
        controller.signal.addEventListener("abort", onControllerAbort, { once: true });
    });
    const timeout = setTimeout(() => controller.abort(new DOMException(`Quota request timed out after ${timeoutMs}ms`, "TimeoutError")), timeoutMs);
    const task = (async () => {
        const response = await fetch(url, { ...options, signal: controller.signal });
        return await readBody(response);
    })();
    void task.catch(() => undefined);
    void abortPromise.catch(() => undefined);
    try {
        return await Promise.race([task, abortPromise]);
    }
    finally {
        clearTimeout(timeout);
        if (signal)
            signal.removeEventListener("abort", forwardAbort);
        if (onControllerAbort)
            controller.signal.removeEventListener("abort", onControllerAbort);
    }
}
/**
 * Fetches the Antigravity model catalog and per-model quota metadata for an account.
 */
async function fetchAvailableModels(accessToken, projectId, signal) {
    // Antigravity quota comes from the same host and Hub User-Agent as content requests.
    const endpoint = ANTIGRAVITY_ENDPOINT;
    const quotaUserAgent = getAntigravityUserAgent();
    const errors = [];
    const body = projectId ? { project: projectId } : {};
    const result = await fetchWithDeadline(`${endpoint}/v1internal:fetchAvailableModels`, {
        method: "POST",
        headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
            "User-Agent": quotaUserAgent,
        },
        body: JSON.stringify(body),
    }, async (response) => {
        if (response.ok) {
            return { ok: true, data: (await response.json()) };
        }
        const message = await response.text().catch((err) => {
            if (signal?.aborted)
                throw err;
            return "";
        });
        return { ok: false, status: response.status, message };
    }, signal);
    if (result.ok) {
        return result.data;
    }
    const snippet = result.message.trim().slice(0, 200);
    errors.push(`fetchAvailableModels ${result.status} at ${endpoint}${snippet ? `: ${snippet}` : ""}`);
    throw new Error(errors.join("; ") || "fetchAvailableModels failed");
}
/**
 * Fetches per-model Gemini CLI quota buckets for an account, returning empty buckets on transient errors.
 */
async function fetchGeminiCliQuota(accessToken, projectId, signal) {
    const endpoint = ANTIGRAVITY_ENDPOINT_PROD;
    const body = projectId ? { project: projectId } : {};
    try {
        return await fetchWithDeadline(`${endpoint}/v1internal:retrieveUserQuota`, {
            method: "POST",
            headers: {
                ...getRandomizedHeaders("gemini-cli"),
                Authorization: `Bearer ${accessToken}`,
                "Content-Type": "application/json",
            },
            body: JSON.stringify(body),
        }, async (response) => {
            if (response.ok) {
                return (await response.json());
            }
            await response.body?.cancel().catch(() => undefined);
            return { buckets: [] };
        }, signal);
    }
    catch (error) {
        if (signal?.aborted) {
            throw signal.reason ?? error;
        }
        // Network error or timeout - return empty buckets
        return { buckets: [] };
    }
}
function aggregateGeminiCliQuota(response) {
    const models = [];
    if (!response.buckets || response.buckets.length === 0) {
        return { models };
    }
    for (const bucket of response.buckets) {
        if (!bucket.modelId) {
            continue;
        }
        // Keep the model versions returned by Google instead of a dated allowlist.
        const modelId = bucket.modelId;
        if (!modelId.startsWith("gemini-")) {
            continue;
        }
        models.push({
            modelId: bucket.modelId,
            remainingFraction: normalizeRemainingFraction(bucket.remainingFraction),
            resetTime: bucket.resetTime,
        });
    }
    // Sort by model ID for consistent display
    models.sort((a, b) => a.modelId.localeCompare(b.modelId));
    return { models };
}
function applyAccountUpdates(account, auth) {
    const parts = parseRefreshParts(auth.refresh);
    if (!parts.refreshToken) {
        return undefined;
    }
    const updated = {
        ...account,
        refreshToken: parts.refreshToken,
        projectId: parts.projectId ?? account.projectId,
        managedProjectId: parts.managedProjectId ?? account.managedProjectId,
    };
    const changed = updated.refreshToken !== account.refreshToken ||
        updated.projectId !== account.projectId ||
        updated.managedProjectId !== account.managedProjectId;
    return changed ? updated : undefined;
}
/**
 * Checks Antigravity and Gemini CLI quotas and available model catalogs for the supplied accounts.
 */
export async function checkAccountsQuota(accounts, client, providerId = ANTIGRAVITY_PROVIDER_ID, options = {}) {
    const results = [];
    logQuotaFetch("start", accounts.length);
    for (const [index, account] of accounts.entries()) {
        const disabled = account.enabled === false;
        if (disabled && options.includeDisabled !== true) {
            results.push({ index, email: account.email, status: "disabled", disabled: true });
            continue;
        }
        let auth = buildAuthFromAccount(account);
        let updatedAccount;
        try {
            options.signal?.throwIfAborted();
            if (accessTokenExpired(auth)) {
                const refreshed = await refreshAccessToken(auth, client, providerId);
                if (!refreshed) {
                    throw new Error("Token refresh failed");
                }
                auth = refreshed;
            }
            updatedAccount = applyAccountUpdates(account, auth);
            if (updatedAccount)
                await options.onAccountUpdated?.(account, updatedAccount);
            options.signal?.throwIfAborted();
            const beforeProject = updatedAccount ?? account;
            const projectContext = await ensureProjectContext(auth);
            auth = projectContext.auth;
            updatedAccount = applyAccountUpdates(account, auth);
            const projectUpdates = applyAccountUpdates(beforeProject, auth);
            if (projectUpdates)
                await options.onAccountUpdated?.(beforeProject, projectUpdates);
            options.signal?.throwIfAborted();
            let quotaResult;
            let geminiCliQuotaResult;
            // Fetch both Antigravity and Gemini CLI quotas in parallel
            const [antigravityResponse, geminiCliResponse] = await Promise.all([
                fetchAvailableModels(auth.access ?? "", projectContext.effectiveProjectId, options.signal)
                    .catch((error) => {
                    if (options.signal?.aborted) {
                        throw options.signal.reason ?? error;
                    }
                    return { models: undefined };
                }),
                fetchGeminiCliQuota(auth.access ?? "", projectContext.effectiveProjectId, options.signal),
            ]);
            options.signal?.throwIfAborted();
            // Process Antigravity quota
            if (antigravityResponse.models === undefined) {
                quotaResult = {
                    groups: {},
                    modelCount: 0,
                    error: "Failed to fetch Antigravity quota",
                };
            }
            else {
                const visible = (antigravityResponse.agentModelSorts ?? []).flatMap(sort => (sort.groups ?? []).flatMap(group => group.modelIds ?? []));
                // The backend also exposes obsolete aliases, completion models, and
                // routing IDs. Prefer the same selectable inventory as Antigravity.
                const selectable = visible.length ? new Set([...visible, ...Object.values(antigravityResponse.tieredModelIds ?? {}).flat()]) : undefined;
                quotaResult = aggregateQuota(antigravityResponse.models, selectable);
            }
            // Process Gemini CLI quota
            geminiCliQuotaResult = aggregateGeminiCliQuota(geminiCliResponse);
            if (geminiCliResponse.buckets === undefined || geminiCliResponse.buckets.length === 0) {
                geminiCliQuotaResult.error = geminiCliQuotaResult.models.length === 0
                    ? "No Gemini CLI quota available"
                    : undefined;
            }
            results.push({
                index,
                email: account.email,
                status: "ok",
                disabled,
                quota: quotaResult,
                geminiCliQuota: geminiCliQuotaResult,
                updatedAccount,
            });
            // Log quota status for each family
            for (const [family, groupQuota] of Object.entries(quotaResult.groups)) {
                const remainingPercent = (groupQuota.remainingFraction ?? 0) * 100;
                logQuotaStatus(account.email, index, remainingPercent, family);
            }
        }
        catch (error) {
            results.push({
                index,
                email: account.email,
                status: "error",
                updatedAccount,
                disabled,
                error: error instanceof Error ? error.message : String(error),
            });
            logQuotaFetch("error", undefined, `account=${account.email ?? index} error=${error instanceof Error ? error.message : String(error)}`);
        }
    }
    logQuotaFetch("complete", accounts.length, `ok=${results.filter(r => r.status === "ok").length} errors=${results.filter(r => r.status === "error").length}`);
    return results;
}
//# sourceMappingURL=quota.js.map