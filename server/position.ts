import { Ajv2020 } from "ajv/dist/2020.js";

function record(properties: Record<string, unknown>) {
  return {type: "object", properties, additionalProperties: false, required: Object.keys(properties)};
}

const path = {
  type: "array", minItems: 1, items: {type: "string", pattern: "^[a-z][a-z0-9_-]{0,63}$"},
};
const page = record({
  path, anchor: path, expanded: {type: "array", items: path},
  view: record({x: {type: "number"}, y: {type: "number"}, scale: {type: "number", exclusiveMinimum: 0}}),
});
const overview = record({...page.properties, path: {type: "array", maxItems: 0}});

export const validPositionUpdate = new Ajv2020({strictTuples: false}).compile(record({
  base: {type: "integer", minimum: 0, maximum: 2147483646},
  update: {type: "string", pattern: "^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$"},
  position: record({
    path, single: {type: "boolean"}, width: {type: "number", exclusiveMinimum: 0},
    pages: {type: "array", minItems: 1, prefixItems: [overview], items: page},
  }),
}));
