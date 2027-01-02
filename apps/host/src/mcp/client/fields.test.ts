import { describe, expect, it } from "vitest";
import { approvedFields } from "./fields";

const left = (structuredContent: unknown, fields: string[]) =>
  approvedFields({ content: [], structuredContent }, fields);

describe("approvedFields (ADR-0057)", () => {
  it("C-04 leaves out a field that an item does not have", () => {
    const events = [{ title: "a", place: "b" }, { place: "c" }, {}];
    expect(left({ events }, ["/events/*/title", "/next"])).toEqual({
      events: [{ title: "a" }, {}, {}],
    });
  });

  it("C-04 keeps null, numbers, false and empty text", () => {
    const value = { a: null, b: 0, c: false, d: "", e: "no" };
    expect(left(value, ["/a", "/b", "/c", "/d"])).toEqual({ a: null, b: 0, c: false, d: "" });
  });

  it("C-04 takes only the keys that the answer itself has", () => {
    const fields = ["/constructor", "/hasOwnProperty", "/n"];
    expect(left({ n: 1 }, fields)).toStrictEqual({ n: 1 });
    const own = { constructor: "a", hasOwnProperty: "b" };
    expect(left(own, fields)).toStrictEqual(own);
  });
});
