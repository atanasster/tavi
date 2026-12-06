/** Where the JSON Schemas are kept. */
export const SCHEMAS_DIRECTORY: string;

/** Each file's text, by its path under `SCHEMAS_DIRECTORY`, as the contracts and the vector table give it now. */
export function schemaFiles(): Readonly<Record<string, string>>;

/** The files the export owns in `directory`, by path under it: the schemas and the vectors. */
export function exportedFilesIn(directory: string): readonly string[];
