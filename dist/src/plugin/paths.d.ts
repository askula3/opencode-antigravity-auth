/** Root directory for state written by this plugin. */
export declare function getPluginDataDir(): string;
/** Account pool file. Contains refresh tokens, so keep it out of the config directory. */
export declare function getAccountsPath(): string;
/** Disk cache for thinking-block signatures. */
export declare function getSignatureCachePath(): string;
/** Directory for debug logs. */
export declare function getPluginLogsDir(): string;
/**
 * Directories that older plugin versions wrote state to, in lookup order.
 * Nothing is written here anymore; they are read once to migrate existing files.
 */
export declare function getLegacyStateDirs(): string[];
/** Returns the first legacy copy of a state file, when one exists. */
export declare function findLegacyStateFile(fileName: string): string | undefined;
export interface LegacyStateMove {
    from: string;
    to: string;
    moved: boolean;
}
/**
 * Moves one state file from a legacy config directory into the plugin data directory.
 * A rename is atomic when both paths share a filesystem; the copy fallback covers
 * the cross-device case. An existing data-directory file always wins.
 */
export declare function moveLegacyStateFile(fileName: string): LegacyStateMove | undefined;
//# sourceMappingURL=paths.d.ts.map