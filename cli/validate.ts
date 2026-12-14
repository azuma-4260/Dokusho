import { readFileSync } from "node:fs";
import { Ajv2020 } from "ajv/dist/2020.js";
import { internalErrors } from "./internal-references.ts";
import type { ErrorObject } from "ajv";
import type { BookDocument } from "./book.d.ts";

const schema = JSON.parse(readFileSync(new URL("../schemas/data-schema.json", import.meta.url), "utf8"));
const validateShape = new Ajv2020({ allErrors: true, ownProperties: true }).compile<BookDocument>(schema);

export function validateBook(input: unknown): input is BookDocument {
  if (!validateShape(input)) {
    validateBook.errors = validateShape.errors;
    return false;
  }
  const errors = Array.from(internalErrors(input), error => ({
    ...error, params: {}, keyword: "internalReference", schemaPath: "",
  }));
  validateBook.errors = errors.length ? errors : null;
  return errors.length === 0;
}
validateBook.errors = null as ErrorObject[] | null | undefined;
