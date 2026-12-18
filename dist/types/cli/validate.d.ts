export interface ParsedArgs {
    value: string;
    json?: boolean;
    target?: 'script';
    /** Completeness layer (SPECIALISTS-4401): override = global user.json entries, specialist = one definition file. */
    layer?: 'override' | 'specialist';
    /** Walk every entry of `--layer` in one pass (SPECIALISTS-4401). */
    all?: boolean;
}
export declare class ArgParseError extends Error {
    constructor(message: string);
}
export declare function parseArgs(argv: string[]): ParsedArgs;
export interface CompletenessEntry {
    name: string;
    layer: 'override' | 'specialist';
    file: string;
    valid: boolean;
    missing: string[];
    required: string[];
    unknown: string[];
    passthrough: string[];
}
export declare function run(): Promise<void>;
//# sourceMappingURL=validate.d.ts.map