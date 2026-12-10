import { OPENCODE_MODEL_DEFINITIONS } from "./models.js";
import { isGeminiThinkingLevelModel } from "../transform/gemini.js";
import { registerAdvertisedModelIds } from "../transform/model-resolver.js";
import { z } from "zod";
export const ModelCatalogCacheSchema = z.object({
    version: z.literal(3),
    identity: z.string(), updatedAt: z.number(),
    accounts: z.record(z.string(), z.array(z.string())),
    models: z.record(z.string(), z.object({
        displayName: z.string().optional(), maxTokens: z.number().positive().optional(), maxOutputTokens: z.number().positive().optional(),
        supportsImages: z.boolean().optional(), supportsThinking: z.boolean().optional(), disabled: z.boolean().optional(), selectable: z.boolean().optional(),
    })),
});
// Used before login or when discovery is unavailable. Once connected, Google's
// catalog replaces this list, including model IDs, names and token limits.
const fallbackModels = Object.fromEntries([
    "antigravity-gemini-4-hydrogen",
    "antigravity-gemini-4-neon",
    "antigravity-gemini-4-carbon",
    "antigravity-gemini-3-flash",
    "antigravity-claude-sonnet-4-6",
    "antigravity-claude-opus-4-6-thinking",
]
    .flatMap(id => OPENCODE_MODEL_DEFINITIONS[id] ? [[id, OPENCODE_MODEL_DEFINITIONS[id]]] : []));
function definition(model) {
    return {
        name: model.name,
        package: "aisdk:@ai-sdk/google",
        limit: { ...model.limit },
        capabilities: { tools: true, ...model.modalities },
        cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }],
        variants: Object.entries(model.variants ?? {}).map(([id, settings]) => {
            // @ai-sdk/google's providerOptions Zod enum only accepts minimal|low|medium|high;
            // pass xhigh via OpenCode V2's variant body overlay so scopedFetch merges it into generationConfig.
            if (settings.thinkingLevel === "xhigh") {
                return {
                    id,
                    body: { generationConfig: { thinkingConfig: { thinkingLevel: "xhigh" } } },
                };
            }
            return {
                id,
                settings: settings.thinkingLevel
                    ? { thinkingConfig: { thinkingLevel: settings.thinkingLevel } }
                    : { ...settings },
            };
        }),
    };
}
export const OPENCODE_V2_MODEL_DEFINITIONS = Object.fromEntries(Object.entries(fallbackModels).map(([id, model]) => [id, definition(model)]));
function defaultVariantsForDiscoveredModel(id, model) {
    if (model.supportsThinking === false || /-(minimal|low|medium|high|xhigh)$/i.test(id))
        return undefined;
    if (!isGeminiThinkingLevelModel(id))
        return undefined;
    const lower = id.toLowerCase();
    const isGemini4Plus = /gemini-(?:[4-9]|\d{2,})(?:\.\d+)?/i.test(lower);
    const isFastTier = lower.includes("flash") || lower.includes("hydrogen") || lower.includes("lite");
    if (isGemini4Plus) {
        return isFastTier
            ? {
                minimal: { thinkingLevel: "minimal" },
                low: { thinkingLevel: "low" },
                medium: { thinkingLevel: "medium" },
                high: { thinkingLevel: "high" },
                xhigh: { thinkingLevel: "xhigh" },
            }
            : {
                low: { thinkingLevel: "low" },
                medium: { thinkingLevel: "medium" },
                high: { thinkingLevel: "high" },
                xhigh: { thinkingLevel: "xhigh" },
            };
    }
    return isFastTier
        ? {
            minimal: { thinkingLevel: "minimal" },
            low: { thinkingLevel: "low" },
            medium: { thinkingLevel: "medium" },
            high: { thinkingLevel: "high" },
        }
        : {
            low: { thinkingLevel: "low" },
            high: { thinkingLevel: "high" },
        };
}
export function buildAccountModelDefinitions(models) {
    const definitions = {};
    for (const [id, model] of Object.entries(models)) {
        // Exclude completion/internal, image-generation, tier routers and explicitly
        // disabled entries. They are not selectable chat models.
        if (!/^(gemini-|claude-|gpt-oss-)/.test(id) || /image|imagen|-(disabled|tiered)$/.test(id) || model.disabled || model.selectable === false)
            continue;
        const key = `antigravity-${id}`;
        const known = OPENCODE_MODEL_DEFINITIONS[key];
        const isGemini = id.toLowerCase().startsWith("gemini-");
        definitions[key] = definition({
            name: `${model.displayName ?? id} (Antigravity)`,
            limit: {
                context: model.maxTokens ?? known?.limit.context ?? (isGemini ? 1048576 : 200000),
                output: model.maxOutputTokens ?? known?.limit.output ?? (isGemini ? 65536 : 64000),
            },
            modalities: { input: model.supportsImages === false ? ["text"] : ["text", "image", "pdf"], output: ["text"] },
            variants: known?.variants ?? defaultVariantsForDiscoveredModel(id, model),
        });
    }
    registerAdvertisedModelIds(Object.keys(models));
    return definitions;
}
//# sourceMappingURL=models-v2.js.map