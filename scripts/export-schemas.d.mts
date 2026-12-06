/** Where the JSON Schemas are kept. */
export const SCHEMAS_DIRECTORY: string;

/** Each file's text, by name, as the contracts give it now. */
export function schemaFiles(): Readonly<Record<string, string>>;
