/** What the user fills in, and the change that it makes. The key is not a part of it (C-21). */
import type { LocalRequest, LocalResponse } from "@hn/spec-schema";

export type Change = Extract<LocalRequest, { method: "setup.preview" }>["params"]["change"];
export type Cloud = NonNullable<Change["cloud"]>;
type Answer<S extends string> = Extract<LocalResponse["result"], { status: S }>;
export type SetupNow = Answer<"setup">;
export type Plan = Answer<"setup_change">;
export type Setup = SetupNow["setup"];

const EMPTY = {
  localName: "",
  /** Where llama-server and hostd look by themselves. */
  port: "8080",
  provider: "",
  url: "",
  small: "",
  smallIn: "",
  smallOut: "",
  large: "",
  largeIn: "",
  largeOut: "",
  window: "",
  week: "",
};
export type Name = keyof typeof EMPTY;
export interface Form {
  isLocal: boolean;
  isCloud: boolean;
  /** Where hostd has a key for this address already: another one takes its place. */
  isNewKey: boolean;
  text: Readonly<Record<Name, string>>;
}

/** Filled with the setup in force. One that this window cannot show whole starts empty. */
export function formOf({ setup }: SetupNow): Form {
  const { local = null, cloud = null } = setup.kind === "set" ? setup : {};
  const isOne = cloud?.large.name === cloud?.small.name;
  return {
    isLocal: local !== null,
    isCloud: cloud !== null,
    isNewKey: false,
    text: {
      ...EMPTY,
      ...(local && { localName: local.model, port: String(local.port) }),
      ...(cloud && {
        provider: cloud.provider,
        url: cloud.url,
        small: cloud.small.name,
        smallIn: plain(cloud.small.input_usd),
        smallOut: plain(cloud.small.output_usd),
        ...(!isOne && {
          large: cloud.large.name,
          largeIn: plain(cloud.large.input_usd),
          largeOut: plain(cloud.large.output_usd),
        }),
        window: plain(cloud.window_usd),
        week: plain(cloud.week_usd),
      }),
    },
  };
}
/** Never with an exponent, which the field would not take back. */
const plain = (usd: number) => usd.toFixed(9).replace(/\.?0+$/, "");

/** Whether hostd has a key for what is in the form. It serves only this provider at this address. */
export function hasKey({ setup, key_stored }: SetupNow, { text }: Form): boolean {
  const cloud = setup.kind === "set" ? setup.cloud : null;
  return key_stored && cloud?.provider === text.provider.trim() && cloud.url === text.url.trim();
}

/** As hostd does it (`isProviderAddress` there): it is called exactly as it is written. */
function isAddress(text: string): boolean {
  const url = URL.canParse(text) ? new URL(text) : undefined;
  if (url?.protocol !== "https:" || !url.hostname || url.username || url.password) {
    return false;
  }
  return !/[?#]/.test(text) && (url.href === text || url.href === `${text}/`);
}

const WRONG = {
  name: "A name has up to 120 letters, digits and signs, and no spaces.",
  port: "A port is a number from 1 to 65535.",
  usd: "Write a number with a point, such as 2.50.",
  provider: "Use up to 64 of a-z, 0-9, - and _.",
  url: "It has to begin with https, name a host, and have no user, ? or #.",
} as const;
export type Wrong = Partial<Record<Name, string>>;

/** What to fix before hostd is asked. Without any, the change. `hn setup` takes and refuses the same. */
export function read(form: Form, now: SetupNow): { change: Change } | { wrong: Wrong } {
  const wrong: Wrong = {};
  const take = (name: Name, kind: keyof typeof WRONG, isRight: (text: string) => boolean) => {
    const text = form.text[name].trim();
    if (!isRight(text)) wrong[name] = WRONG[kind];
    return text;
  };
  const model = (name: Name) =>
    take(name, "name", (text) => /^[\x21-\x7e]{1,120}$/.test(text) && !/todo/i.test(text));
  const usd = (name: Name, isOptional = false) =>
    Number(
      take(
        name,
        "usd",
        (text) => (isOptional && text === "") || /^\d{1,9}(\.\d{1,9})?$/.test(text),
      ),
    );
  const isPort = (text: string) => /^\d{1,5}$/.test(text) && +text > 0 && +text < 65536;
  const priced = (name: Name, input: Name, output: Name) => ({
    name: model(name),
    input_usd: usd(input),
    output_usd: usd(output),
  });

  const local = form.isLocal
    ? { model: model("localName"), port: Number(take("port", "port", isPort)) }
    : null;
  let cloud: Cloud | null = null;
  if (form.isCloud) {
    const small = priced("small", "smallIn", "smallOut");
    const large = form.text.large.trim();
    cloud = {
      provider: take(
        "provider",
        "provider",
        (text) => /^[a-z0-9_-]{1,64}$/.test(text) && !/todo/.test(text) && text !== "none",
      ),
      url: take("url", "url", (text) => text.length <= 2048 && isAddress(text)),
      small,
      large: large === "" || large === small.name ? small : priced("large", "largeIn", "largeOut"),
      window_usd: usd("window", true),
      week_usd: usd("week", true),
      key: !hasKey(now, form) ? "set" : form.isNewKey ? "replace" : "keep",
    };
  }
  return Object.keys(wrong).length > 0 ? { wrong } : { change: { local, cloud } };
}
