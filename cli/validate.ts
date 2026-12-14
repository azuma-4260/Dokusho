import { readFileSync } from "node:fs";
import { Ajv2020 } from "ajv/dist/2020.js";
import type { BookDocument } from "./book.d.ts";

const schema = JSON.parse(readFileSync(new URL("../schemas/data-schema.json", import.meta.url), "utf8"));
export const validateBook = new Ajv2020({ allErrors: true, ownProperties: true }).compile<BookDocument>(schema);
