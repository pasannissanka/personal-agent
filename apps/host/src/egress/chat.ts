import { MAX_BODY_BYTES } from "./types";

/** Gives what may go out of a value, and throws when the value is not allowed at all. */
type Read = (value: unknown) => unknown;
type Shape = Readonly<Record<string, Read>>;
type Json = Record<string, unknown>;

class NotAllowed extends Error {}

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const check =
  (isAllowed: (value: unknown) => boolean): Read =>
  (value) => {
    if (!isAllowed(value)) throw new NotAllowed();
    return value;
  };
const string = check((v) => typeof v === "string");
const number = check((v) => typeof v === "number");
const boolean = check((v) => typeof v === "boolean");
const oneOf = (...allowed: string[]): Read => check((v) => allowed.includes(v as string));
const nullable =
  (read: Read): Read =>
  (value) =>
    value === null ? null : read(value);
const listOf =
  (read: Read): Read =>
  (value) => {
    if (!Array.isArray(value)) throw new NotAllowed();
    return value.map(read);
  };
/** Only the named fields go out. The required ones must be there. */
const object =
  (required: Shape, optional: Shape = {}): Read =>
  (value) => {
    if (!isObject(value)) throw new NotAllowed();
    const sent: Json = {};
    for (const [name, read] of Object.entries(required)) sent[name] = read(value[name]);
    for (const [name, read] of Object.entries(optional))
      if (value[name] !== undefined) sent[name] = read(value[name]);
    return sent;
  };
const byType =
  (types: Shape): Read =>
  (value) => {
    const type = isObject(value) && typeof value.type === "string" ? value.type : "";
    const read = Object.hasOwn(types, type) ? types[type] : undefined;
    if (!read) throw new NotAllowed();
    return read(value);
  };

const REFERENCES = ["$ref", "$dynamicRef", "$recursiveRef"];
const ADDRESSES = ["$schema", "$id"];

/** A JSON Schema without the addresses that a provider could fetch. A property can have such a name: it is an object. */
const schema: Read = (value) => {
  const visit = (node: unknown): unknown => {
    // Not by Object.entries, which takes seconds for a long array.
    if (Array.isArray(node)) return node.map(visit);
    if (!isObject(node)) return node;
    const sent: Json = {};
    for (const key of Object.keys(node)) {
      const child = node[key];
      if (REFERENCES.includes(key) && !isObject(child)) {
        if (typeof child !== "string" || !child.startsWith("#")) throw new NotAllowed();
      }
      if (!ADDRESSES.includes(key) || isObject(child)) sent[key] = visit(child);
    }
    return sent;
  };
  if (!isObject(value)) throw new NotAllowed();
  return visit(value);
};

/** A provider fetches an image by its address, and that address could carry data to anyone (C-03). SVG can hold one. */
const image = check(
  (v) => typeof v === "string" && /^data:image\/(?:png|jpeg|gif|webp);base64,[\w+/=-]*$/.test(v),
);

const type = string;
const part = byType({
  text: object({ type, text: string }),
  refusal: object({ type, refusal: string }),
  image_url: object({
    type,
    image_url: object({ url: image }, { detail: oneOf("auto", "low", "high") }),
  }),
});
/** Any other kind of tool is one that the provider runs itself, with a network of its own. */
const toolCall = byType({
  function: object({ id: string, type, function: object({ name: string, arguments: string }) }),
});
const tool = byType({
  function: object({
    type,
    function: object(
      { name: string },
      { description: string, parameters: schema, strict: nullable(boolean) },
    ),
  }),
});
const content: Read = (v) =>
  Array.isArray(v) ? listOf(part)(v) : nullable(string)(v === undefined ? null : v);

const REQUIRED: Shape = {
  messages: listOf(
    object(
      { role: oneOf("system", "developer", "user", "assistant", "tool") },
      {
        content,
        name: string,
        tool_call_id: string,
        tool_calls: listOf(toolCall),
        refusal: nullable(string),
      },
    ),
  ),
};
const OPTIONAL: Shape = {
  tools: listOf(tool),
  tool_choice: (v) =>
    typeof v === "string"
      ? oneOf("auto", "none", "required")(v)
      : byType({ function: object({ type, function: object({ name: string }) }) })(v),
  parallel_tool_calls: boolean,
  response_format: byType({
    text: object({ type }),
    json_object: object({ type }),
    json_schema: object({
      type,
      json_schema: object(
        { name: string },
        { description: string, schema, strict: nullable(boolean) },
      ),
    }),
  }),
  temperature: nullable(number),
  top_p: nullable(number),
  frequency_penalty: nullable(number),
  presence_penalty: nullable(number),
  max_tokens: nullable(number),
  max_completion_tokens: nullable(number),
  reasoning_effort: nullable(string),
  stop: (v) => (Array.isArray(v) ? listOf(string)(v) : nullable(string)(v)),
  seed: nullable(number),
  stream: nullable(boolean),
  stream_options: nullable(object({}, { include_usage: boolean })),
};
const chat = object(REQUIRED, OPTIONAL);

/**
 * The body for the provider, with the routed model, built anew from the fields above: a field that is not there, such as
 * `store`, does not go out. Undefined when the caller's body is not one that may.
 */
export function chatBody(
  given: Uint8Array,
  model: string,
): { bytes: Uint8Array; isStream: boolean } | undefined {
  try {
    const body = chat(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(given))) as Json;
    // Without this a streamed answer does not say what it cost.
    if (body.stream === true) body.stream_options = { include_usage: true };
    const bytes = new TextEncoder().encode(JSON.stringify({ model, ...body }));
    // Numbers can get longer on the way.
    return bytes.length > MAX_BODY_BYTES ? undefined : { bytes, isStream: body.stream === true };
  } catch {
    // Not UTF-8, not JSON, not allowed, or nested too deep for the stack.
    return undefined;
  }
}
