import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import { LCProjectFile, LINECAMP_PROJECT_FILE_SCHEMA_URL } from "@linecamp/contracts/lcProjectFile";

import { fromLenientJson } from "./schemaJson.ts";

export const LCProjectFileFromJson = fromLenientJson(LCProjectFile);

const decodeLCProjectFile = Schema.decodeExit(LCProjectFileFromJson);

export function parseLCProjectFile(contents: string): LCProjectFile | null {
  const decoded = decodeLCProjectFile(contents);
  return Exit.isSuccess(decoded) ? decoded.value : null;
}

export function buildLCProjectFileJsonSchema(): Record<string, unknown> {
  const document = Schema.toJsonSchemaDocument(LCProjectFile, { onExcessProperty: "error" });
  const jsonSchema: Record<string, unknown> = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: LINECAMP_PROJECT_FILE_SCHEMA_URL,
    ...document.schema,
  };
  if (document.definitions && Object.keys(document.definitions).length > 0) {
    jsonSchema.$defs = document.definitions;
  }
  return jsonSchema;
}
