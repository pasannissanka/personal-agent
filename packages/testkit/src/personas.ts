/**
 * Synthetic personas: the only people allowed in tests, fixtures, evals and cassettes (C-28). Names are
 * invented; e-mail uses reserved domains (RFC 2606) and phones the NANP fictional range 555-0100..0199.
 */
export interface Persona {
  id: string;
  name: string;
  email: string;
  phone: string;
  role: string;
  home: string;
}

const list: Persona[] = [
  {
    id: "alex-rivera",
    name: "Alex Rivera",
    email: "alex@example.com",
    phone: "+1-202-555-0101",
    role: "nurse",
    home: "Maple Street flat",
  },
  {
    id: "sam-okafor",
    name: "Sam Okafor",
    email: "sam@example.org",
    phone: "+1-202-555-0102",
    role: "software engineer",
    home: "Harbour View house",
  },
  {
    id: "priya-natarajan",
    name: "Priya Natarajan",
    email: "priya@mail.example.net",
    phone: "+1-202-555-0103",
    role: "teacher",
    home: "Cedar Court apartment",
  },
  {
    id: "jordan-lee",
    name: "Jordan Lee",
    email: "jordan@family.test",
    phone: "+1-202-555-0104",
    role: "shop owner",
    home: "Riverside cottage",
  },
  {
    id: "mika-sato",
    name: "Mika Sato",
    email: "mika@example.com",
    phone: "+1-202-555-0105",
    role: "student",
    home: "Campus dorm",
  },
];

export const PERSONAS: readonly Persona[] = Object.freeze(list.map((p) => Object.freeze({ ...p })));

export function persona(id: string): Persona {
  const found = PERSONAS.find((p) => p.id === id);
  if (found === undefined) throw new Error(`testkit: unknown persona ${JSON.stringify(id)}`);
  return found;
}
