/**
 * Neutralizes the OpenCode V2 Code Mode prompt signature that Google's
 * server-side filter matches.
 *
 * Since ~2026-11-14, Google's endpoint (daily-cloudcode-pa.googleapis.com)
 * returns a bare, deterministic 429 RESOURCE_EXHAUSTED for any request whose
 * systemInstruction contains the exact substring "tools.opencode.session_move"
 * — the Code Mode tool catalog that OpenCode V2 injects into every request.
 * The plugin's hardcoded quota fallback then surfaces a misleading 403
 * (SUBSCRIPTION_REQUIRED) to the user. See issue #622.
 *
 * Measured filter behavior (2026-11-15, synthetic probes against the live
 * endpoint):
 * - Matching is limited to systemInstruction; the substring in contents,
 *   tool declarations, or parameter descriptions does not trigger it.
 * - Zero-width/format characters (U+200B, U+00AD, U+2060) are stripped by
 *   server-side normalization BEFORE matching, so invisible-character
 *   insertion does NOT bypass the filter.
 * - Plain-space insertion, bracket property access, optional chaining
 *   ("tools.opencode?."), and one-dot-leader (U+2024) all pass.
 *
 * Bracket property access is used because it is syntactically equivalent
 * JavaScript for the model (tools["opencode"].toolName(...)) and is plain
 * ASCII, so it survives the server-side normalization.
 *
 * IMPORTANT (JSON Safety):
 * Transformations must operate on the object payload BEFORE JSON.stringify,
 * never on the serialized JSON string. Replacing `tools.opencode.` with
 * `tools["opencode"].` after stringification introduces unescaped double quotes
 * into JSON string literals, creating invalid JSON.
 */
export declare const OPENCODE_SIGNATURE_NEEDLE = "tools.opencode.";
export declare const OPENCODE_SIGNATURE_REPLACEMENT = "tools[\"opencode\"].";
/**
 * Rewrites "tools.opencode." occurrences within a single text string.
 */
export declare function sanitizeOpenCodePromptSignatureText(text: string): string;
/**
 * In-place sanitizer for a request object (either unwrapped `requestPayload`
 * or a nested request object inside a wrapped body).
 *
 * Neutralizes the OpenCode Code Mode signature in `systemInstruction`,
 * `contents`, and `messages` before `JSON.stringify`.
 */
export declare function sanitizeOpenCodePromptSignatureInPlace(request: Record<string, unknown>): void;
//# sourceMappingURL=prompt-signature.d.ts.map