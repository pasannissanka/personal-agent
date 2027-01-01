/**
 * Two hostile children on Windows that are up at the same time can find each other and share files and memory, and
 * nothing in Windows was found that keeps them apart (docs/security/threat-model.md). So hostd takes it that what one of
 * them has seen, all of them have (C-04, C-19).
 */
import { DataClass } from "@hn/spec-schema";
import { IS_WINDOWS } from "./windows";

export interface Marks {
  /** The most private class seen. */
  readonly mark: DataClass;
  /** Whether anything untrusted was seen. */
  readonly untrusted: boolean;
}

/** From most to least private. */
const CLASSES = DataClass.options;
const CLEAN: Marks = { mark: CLASSES.at(-1) ?? "local_only", untrusted: false };

export function together(a: Marks, b: Marks): Marks {
  const mark = CLASSES.indexOf(a.mark) < CLASSES.indexOf(b.mark) ? a.mark : b.mark;
  return { mark, untrusted: a.untrusted || b.untrusted };
}

/** Children that cannot be kept apart, and what all of them together have seen. */
export class Beside {
  /** What to call for each of them when the marks rise. */
  readonly #up = new Map<object, () => void>();
  #marks = CLEAN;
  /** Children that are about to start and will get data at once. */
  #coming = 0;

  get marks(): Marks {
    return this.#marks;
  }

  /** How many are up. */
  get size(): number {
    return this.#up.size;
  }

  /**
   * One more is up, and has seen `marks`. The function that comes back says that it is gone. The marks stay until the
   * last one is: each can have what an earlier one has left with another.
   */
  enter(marks: Marks = CLEAN, onRise = () => {}): () => void {
    const it = {};
    this.#up.set(it, onRise);
    this.rise(marks);
    return () => {
      this.#up.delete(it);
      this.#forget();
    };
  }

  /**
   * A child that will get data with these marks is about to start. They count from now on, also when the last of the
   * others goes before it is up. Until it is, it does not count in `size`. The function that comes back says that it is
   * gone, or that it never came.
   */
  expect(marks: Marks): () => void {
    let isOver = false;
    this.#coming++;
    this.rise(marks);
    return () => {
      if (isOver) return;
      isOver = true;
      this.#coming--;
      this.#forget();
    };
  }

  #forget(): void {
    if (this.#up.size === 0 && this.#coming === 0) this.#marks = CLEAN;
  }

  /** One of them has seen more. Everyone has heard of it when this returns. */
  rise(marks: Marks): void {
    const { mark, untrusted } = this.#marks;
    this.#marks = together(this.#marks, marks);
    if (this.#marks.mark === mark && this.#marks.untrusted === untrusted) return;
    for (const onRise of [...this.#up.values()]) onRise();
  }
}

/** All children of this hostd. Undefined where the jail keeps them apart. */
export const childrenUp = IS_WINDOWS ? new Beside() : undefined;
