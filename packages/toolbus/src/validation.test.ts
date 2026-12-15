import { describe, expect, it } from "vitest";
import {
  argumentsValidator,
  gatewayCheckableSchema,
  measureJson,
  unusableSchemaReason,
} from "./validation";

const object = (properties: Record<string, unknown>, extra = {}) => ({
  type: "object",
  properties,
  ...extra,
});

describe("gatewayCheckableSchema", () => {
  it("leaves a schema without regexes or references as it is", () => {
    const schema = object({ title: { type: "string", minLength: 1 } });
    expect(gatewayCheckableSchema(schema)).toBe(schema);
  });

  it("drops app-written regexes wherever dropping one only accepts more", () => {
    const schema = object(
      {
        id: { type: "string", format: "uuid", pattern: "^(a+)+$" },
        tags: { type: "array", items: { type: "string", pattern: "^x" } },
        either: {
          anyOf: [{ type: "string", pattern: "^y" }, { type: "number" }],
        },
        labels: {
          type: "object",
          patternProperties: { "^(a|a)+$": { type: "string" } },
          additionalProperties: false,
          propertyNames: { pattern: "^(b+)+$" },
        },
        // Instance data that happens to be shaped like a schema stays put.
        fixed: { const: { pattern: "kept" }, default: { pattern: "kept" } },
      },
      { required: ["id"] },
    );
    expect(gatewayCheckableSchema(schema)).toEqual(
      object(
        {
          id: { type: "string", format: "uuid" },
          tags: { type: "array", items: { type: "string" } },
          either: { anyOf: [{ type: "string" }, { type: "number" }] },
          labels: { type: "object", propertyNames: {} },
          fixed: { const: { pattern: "kept" }, default: { pattern: "kept" } },
        },
        { required: ["id"] },
      ),
    );
  });

  it("leaves to the app what it can't loosen safely or check in bounded time", () => {
    const regex = { type: "string", pattern: "^a" };
    for (const schema of [
      // References, often recursive: exponential under a union.
      object({ next: { $ref: "#" } }),
      object({ a: { $dynamicRef: "#node" } }),
      // A regex where dropping it could reject what the schema accepts.
      object({ a: { not: regex } }),
      object({ a: { if: regex, then: { minLength: 2 } } }),
      object({ a: { oneOf: [regex, { type: "string", pattern: "^b" }] } }),
      object({ a: { type: "array", contains: regex, maxContains: 1 } }),
      // What counts as evaluated depends on the dropped keywords.
      object({ a: regex }, { unevaluatedProperties: false }),
    ]) {
      expect(gatewayCheckableSchema(schema), JSON.stringify(schema)).toBe(null);
    }
  });

  it("never reuses a validator built from another schema under the same key", () => {
    const loose = argumentsValidator(
      "row\u0000sha256:same\u0000tag",
      object({ tag: { type: "string" } }),
    );
    expect(loose?.({ tag: "too long" })).toMatchObject({ valid: true });
    const strict = argumentsValidator(
      "row\u0000sha256:same\u0000tag",
      object({ tag: { type: "string", maxLength: 3 } }),
    );
    expect(strict?.({ tag: "too long" })).toMatchObject({ valid: false });
    // The same schema again is served from the cache.
    expect(
      argumentsValidator(
        "row\u0000sha256:same\u0000tag",
        object({ tag: { type: "string", maxLength: 3 } }),
      ),
    ).toBe(strict);
  });

  it("checks a catastrophic pattern's arguments in bounded time", () => {
    const validate = argumentsValidator(
      "redos",
      object({ s: { type: "string", pattern: "^(a+)+$", maxLength: 100 } }),
    );
    expect(validate?.({ s: `${"a".repeat(40)}!` })).toMatchObject({
      valid: true,
    });
    expect(validate?.({ s: "a".repeat(101) })).toMatchObject({ valid: false });
  });
});

describe("measureJson", () => {
  it("counts depth and values without recursion", () => {
    expect(measureJson({ a: [1, { b: null }], c: "x" }, 64)).toEqual({
      tooDeep: false,
      values: 6,
    });
    let deep: unknown = 1;
    for (let i = 0; i < 64; i += 1) deep = [deep];
    expect(measureJson(deep, 64)).toEqual({ tooDeep: false, values: 65 });
    expect(measureJson([deep], 64)).toEqual({ tooDeep: true });

    let hostile: unknown = [];
    for (let i = 0; i < 200_000; i += 1) hostile = [hostile];
    expect(measureJson({ hostile }, 64)).toEqual({ tooDeep: true });
  });
});

describe("unusableSchemaReason", () => {
  const VALUE_KEYWORDS = {
    default: (v: unknown) => v,
    const: (v: unknown) => v,
    enum: (v: unknown) => [v],
    examples: (v: unknown) => [v],
  };

  it.each(Object.entries(VALUE_KEYWORDS))(
    "ignores a $ref that sits in the data of %s",
    (keyword, wrap) => {
      for (const ref of ["https://example.com/a", "#/$defs/missing", "#nope"]) {
        const schema = object({ a: { [keyword]: wrap({ $ref: ref }) } });
        expect(unusableSchemaReason(schema)).toBeNull();
      }
    },
  );

  it.each(Object.entries(VALUE_KEYWORDS))(
    "does not let an $anchor in the data of %s resolve a $ref",
    (keyword, wrap) => {
      const schema = object({
        a: { $ref: "#hidden" },
        b: { [keyword]: wrap({ $anchor: "hidden" }) },
      });
      expect(unusableSchemaReason(schema)).toBe(
        '$ref "#hidden" does not resolve in the schema',
      );
    },
  );

  it("still resolves references and anchors in every subschema position", () => {
    const schema = object(
      {
        a: { $ref: "#/$defs/item" },
        b: { $ref: "#viaDefs" },
        c: { $ref: "#viaDefinitions" },
        d: { type: "array", items: { $anchor: "viaItems", type: "string" } },
        e: { $ref: "#viaItems" },
        f: { anyOf: [{ $anchor: "viaAnyOf", type: "number" }] },
        g: { $ref: "#viaAnyOf" },
        h: { not: { $anchor: "viaNot" } },
        i: { $ref: "#viaNot" },
      },
      {
        $defs: {
          item: { type: "string" },
          anchored: { $anchor: "viaDefs", type: "string" },
        },
        definitions: { old: { $anchor: "viaDefinitions", type: "string" } },
      },
    );
    expect(unusableSchemaReason(schema)).toBeNull();
  });

  it("still rejects a dangling $ref in a subschema position", () => {
    const where = {
      $defs: object({}, { $defs: { x: { $ref: "#/$defs/missing" } } }),
      definitions: object({}, { definitions: { x: { $ref: "#nope" } } }),
      properties: object({ x: { $ref: "https://example.com/a" } }),
      items: object({ x: { type: "array", items: { $ref: "#nope" } } }),
      anyOf: object({ x: { anyOf: [{ $ref: "#nope" }] } }),
      prefixItems: object({ x: { prefixItems: [{ $ref: "#nope" }] } }),
    };
    for (const schema of Object.values(where)) {
      expect(unusableSchemaReason(schema)).toMatch(/does not resolve/);
    }
  });

  it("keeps a property named like a value keyword a subschema position", () => {
    const schema = object({ default: { $ref: "#nope" } });
    expect(unusableSchemaReason(schema)).toMatch(/does not resolve/);
  });
});
