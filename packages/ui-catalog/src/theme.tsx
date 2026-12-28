import { type Theme, type ThemeName, themes } from "@hn/tokens";
import { createContext, type ReactNode, useContext } from "react";

/** The words that the components add themselves. Everything else comes from the surface or from data. */
export interface Words {
  asOf: (time: string) => string;
  missing: string;
  more: (rows: number) => string;
  busy: string;
  failed: string;
}

export const ENGLISH: Words = {
  asOf: (time) => `As of ${time}`,
  missing: "Not available",
  more: (rows) => `${rows} more`,
  busy: "Working…",
  failed: "That did not work. You can try again.",
};

interface Look {
  theme: Theme;
  words: Words;
}

const LookContext = createContext<Look>({ theme: themes.light, words: ENGLISH });
export const useLook = () => useContext(LookContext);

export function Themed(props: { name: ThemeName; words?: Words; children: ReactNode }) {
  const { name, words = ENGLISH, children } = props;
  return <LookContext value={{ theme: themes[name], words }}>{children}</LookContext>;
}

/** The title around a list. A list has none of its own, and a screen reader needs a name for it. */
const TitleContext = createContext<string | undefined>(undefined);
export const useTitle = () => useContext(TitleContext);

export function Titled({ title, children }: { title: string | undefined; children: ReactNode }) {
  const around = useTitle();
  return <TitleContext value={title ?? around}>{children}</TitleContext>;
}
