/**
 * The arguments of a tool call against the tool's JSON Schema. Small models often send a list, an object, a number or a
 * boolean as text. This only turns such text into its value and says what is still wrong; the host checks every call
 * itself (C-12).
 */
type Json = Record<string, unknown>;

/** A schema without `$ref`, `anyOf` and `oneOf`: one of the forms that a value may have. */
type Form = Json;
/** Anything goes, also text. Stands for each schema that this file cannot tell more about. */
const ANY: Form = {};
const OPAQUE = ["allOf", "not", "if", "dependentSchemas", "$dynamicRef"];

/** The SDK overflows its stack on deep arguments. No tool needs nearly as much. */
const MAX_DEPTH = 100;
/** Bounds on the schema, which can be another server's. */
const MAX_NESTED = 8;
const MAX_FORMS = 64;
const MAX_ENUM = 32;
const MAX_WRONG = 4;

export const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const own = (object: unknown, key: string): unknown =>
  isObject(object) && Object.hasOwn(object, key) ? object[key] : undefined;

/** Undefined when it is no JSON. */
export function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Not recursive, because it is there for values that are too deep for that. */
export function isTooDeep(value: unknown): boolean {
  let level = [value];
  for (let depth = 0; level.length > 0; depth++) {
    if (depth > MAX_DEPTH) return true;
    level = level.flatMap((v) => (typeof v === "object" && v !== null ? Object.values(v) : []));
  }
  return false;
}

const bounded = (forms: Form[]) => (forms.length > MAX_FORMS ? [ANY] : forms);

function join(outer: Json, form: Form): Form {
  if (form === ANY) return ANY;
  const properties = { ...(outer.properties as Json), ...(form.properties as Json) };
  const required = [outer.required, form.required].flatMap((r) => (Array.isArray(r) ? r : []));
  return { ...outer, ...form, properties, required };
}

function formsOf(schema: unknown, root: Json, nested = 0): Form[] {
  if (schema === false) return [];
  if (!isObject(schema) || nested > MAX_NESTED) return [ANY];
  const { $ref, anyOf, oneOf, ...outer } = schema;
  const choices = [$ref, anyOf, oneOf].filter((c) => c !== undefined);
  if (choices.length > 1 || OPAQUE.some((key) => key in schema)) return [ANY];
  const [choice] = choices;
  if (choice === undefined) return [outer];
  let branches: unknown = choice;
  if (typeof choice === "string") {
    const name = /^#\/\$defs\/([^/%~]+)$/.exec(choice)?.[1];
    // Undefined for a name that is not there: then anything goes.
    branches = [name && own(root.$defs, name)];
  }
  if (!Array.isArray(branches)) return [ANY];
  return bounded(
    branches.flatMap((b) => formsOf(b, root, nested + 1)).map((form) => join(outer, form)),
  );
}

const typeOf = (value: unknown) =>
  value === null ? "null" : Array.isArray(value) ? "array" : typeof value;

/** Undefined when the form does not say. */
function typesOf({ type, enum: values, const: only }: Form): unknown[] | undefined {
  if (type !== undefined) return [type].flat();
  if (Array.isArray(values)) return values.map(typeOf);
  return only === undefined ? undefined : [typeOf(only)];
}

const hasType = (value: unknown) => (form: Form) => {
  const types = typesOf(form);
  const isWhole = Number.isSafeInteger(value) && types?.includes("integer");
  return !types || types.includes(typeOf(value)) || isWhole === true;
};

const constsOf = (form: Form) =>
  Object.entries((form.properties ?? {}) as Json).flatMap(([key, schema]) => {
    const value = own(schema, "const");
    return value === undefined ? [] : [{ key, value }];
  });

/** The forms that an object can still have, by the fields that tell them apart. */
const fitting = (value: Json, forms: Form[]) =>
  forms
    .filter(hasType(value))
    .filter((form) => constsOf(form).every((c) => !(c.key in value) || value[c.key] === c.value));

/** Empty when there can be no such field. */
function fieldForms(form: Form, key: string, root: Json): Form[] {
  const { properties, patternProperties, additionalProperties = true } = form;
  const schema = own(properties, key);
  if (schema !== undefined) return formsOf(schema, root);
  return patternProperties ? [ANY] : formsOf(additionalProperties, root);
}

const itemForms = ({ items = true, prefixItems }: Form, root: Json) =>
  prefixItems ? [ANY] : formsOf(items, root);

/** The value itself when there is nothing to repair. */
function repairAt(given: unknown, forms: Form[], root: Json, depth: number): unknown {
  if (depth > MAX_DEPTH) return given;
  let value = given;
  if (typeof given === "string") {
    if (forms.some(hasType(given))) return given;
    value = parsed(given);
    const isWanted = value !== undefined && value !== null && forms.some(hasType(value));
    if (!isWanted) return given;
  }
  const repairIn = (inner: unknown, from: Form[]) =>
    repairAt(inner, bounded(from), root, depth + 1);
  if (Array.isArray(value)) {
    const items = forms.filter(hasType(value)).flatMap((form) => itemForms(form, root));
    const next = value.map((item) => repairIn(item, items));
    return next.some((item, n) => item !== (value as unknown[])[n]) ? next : value;
  }
  if (isObject(value)) {
    const before = value;
    const fits = fitting(value, forms);
    const next = Object.entries(value).map(([key, field]): [string, unknown] => {
      const from = fits.flatMap((form) => fieldForms(form, key, root));
      return [key, repairIn(field, from)];
    });
    return next.some(([key, field]) => field !== before[key]) ? Object.fromEntries(next) : value;
  }
  return value;
}

/** Turns text into the value that the schema wants there, and gives the same object when there is no such text. */
export const repairArgs = (args: Json, schema: Json): Json =>
  repairAt(args, formsOf(schema, schema), schema, 0) as Json;

export interface Wrong {
  field: string;
  expects: Json | string;
}

/** What does not fit the schema, so that the model can do better. It holds words of the model and of the schema. */
export function wrongArgs(args: Json, schema: Json, { patterns }: { patterns: boolean }): Wrong[] {
  const wrong: Wrong[] = [];
  const keywords = "type const minimum maximum minItems maxItems minLength maxLength format".split(
    " ",
  );
  if (patterns) keywords.push("pattern");

  function expects(forms: Form[]): Json | string {
    const [form] = forms;
    if (!form) return "no such field";
    if (forms.length > 1) return { type: [...new Set(forms.flatMap((f) => typesOf(f) ?? []))] };
    const { enum: values } = form;
    const isShort = Array.isArray(values) && values.length <= MAX_ENUM;
    const plain = Object.entries(form).filter(([key]) => keywords.includes(key));
    return { ...Object.fromEntries(plain), ...(isShort && { enum: values }) };
  }

  function isPlainFit(value: unknown, form: Form): boolean {
    const { enum: values, const: only, pattern } = form;
    const within = (n: number, min: unknown, max: unknown) =>
      !(typeof min === "number" && n < min) && !(typeof max === "number" && n > max);
    if (Array.isArray(values) && !values.includes(value)) return false;
    if (only !== undefined && only !== value) return false;
    if (typeof value === "number") return within(value, form.minimum, form.maximum);
    if (Array.isArray(value)) return within(value.length, form.minItems, form.maxItems);
    if (typeof value !== "string") return true;
    if (!within(value.length, form.minLength, form.maxLength)) return false;
    // Another server's pattern could run for ever.
    return !patterns || typeof pattern !== "string" || new RegExp(pattern, "u").test(value);
  }

  function visit(value: unknown, forms: Form[], path: string[]): void {
    if (wrong.length >= MAX_WRONG || forms.some((form) => !typesOf(form))) return;
    const report = (from: Json | string, ...key: string[]) =>
      void wrong.push({ field: [...path, ...key].join("."), expects: from });
    const typed = forms.filter(hasType(value));
    if (!typed.some((form) => isPlainFit(value, form))) {
      report(expects(forms));
      return;
    }
    if (Array.isArray(value)) {
      const items = bounded(typed.flatMap((form) => itemForms(form, schema)));
      for (const [n, item] of value.entries()) visit(item, items, [...path, String(n)]);
    } else if (isObject(value)) {
      const fits = fitting(value, typed);
      const [form] = fits;
      if (!form || fits.length > 1) {
        const all = typed.flatMap(constsOf);
        const key = all.find((c) => !all.some((o) => o.key === c.key && o.value === value[c.key]));
        if (key) {
          report({ enum: all.filter((c) => c.key === key.key).map((c) => c.value) }, key.key);
        }
        return;
      }
      const missing = [form.required].flat().filter((key) => typeof key === "string");
      for (const key of missing) {
        if (!(key in value)) report(expects(fieldForms(form, key, schema)), key);
      }
      for (const [key, field] of Object.entries(value)) {
        visit(field, fieldForms(form, key, schema), [...path, key]);
      }
    }
  }
  visit(args, formsOf(schema, schema), []);
  return wrong.slice(0, MAX_WRONG);
}
