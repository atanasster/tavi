/** One accept or reject case: the value checked against `schema`, a definition of the contract's JSON Schema. */
export interface SchemaVector {
  readonly name: string;
  readonly schema: string;
  readonly value: unknown;
  readonly valid: boolean;
  readonly rule?: string;
  /** The case breaks a bound its rule gives (`maxLength`, `maxProperties`), so the schema alone refuses it too. */
  readonly bounded?: boolean;
}

export const LENIENT_RULES: Readonly<Record<string, string>>;
export const SCHEMA_VECTORS: Readonly<Record<string, readonly SchemaVector[]>>;
