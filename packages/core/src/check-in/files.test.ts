import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  alloggiatiFile,
  COUNTRIES,
  EMPTY_ESTABLISHMENT,
  establishmentProblems,
  headOf,
  sesFile,
  sibaCountry,
  sibaFile,
  unitOf,
  type SesStay,
  type StayPerson,
} from "./index.js";
import { complete, guest, stayIn, town } from "./people.fixtures.js";

/** The example of SIBA's user manual 1.5, "Carregamento de Ficheiros". */
const SIBA_MANUAL = [
  "0|BA03|121212121|00|TESTE TESTE |PARQUE TESTE |ARMACAO DE PERA |8365|181|231937937 |231937937 |TESTE|TESTEMOVEL@MAIL.TELEPAC.PT |",
  "1|MARIA GOIS |AFONSO |AGO|LUANDA |19340830|AS059610 |P |AGO|AGO|LUANDA |20060921|20060928|",
  "1|LEON PINARDO |MOISES |ESP| |19641026|AH23456 |P |ESP|ESP|MADRID |20060928| |",
  "1|VELTMAN |WALTER ROBERTUS |NLD|HOLANDA |19590409|006318 |B |PRT|PRT|FUNCHAL/MADEIRA |20060927|20060928|",
  "9|00005|20060508|00001|",
];

describe("the file for SIBA", () => {
  const unit = {
    ...EMPTY_ESTABLISHMENT,
    nif: "121212121",
    unit: "00",
    name: "Teste, Teste",
    address: "Parque Teste 14",
    locality: "Armação de Pêra",
    postalCode: "8365-181",
    phone: "+351 231 937 937",
    contact: "Teste",
    email: "testemovel@mail.telepac.pt",
  };
  const manual: { person: StayPerson; arrivalDate: string; departureDate: string }[] = [
    {
      person: guest("1", {
        surname: "Maria Góis",
        firstName: "Afonso",
        nationality: "AO",
        birthDate: "1934-08-30",
        documentNumber: "AS 059610",
        documentType: "passport",
        documentCountry: "AO",
        residenceCountry: "AO",
      }),
      arrivalDate: "2006-09-21",
      departureDate: "2006-09-28",
    },
    {
      person: guest("2", {
        surname: "Leon Pinardo",
        firstName: "Moisés",
        nationality: "ES",
        birthDate: "1964-10-26",
        documentNumber: "ah-23456",
        documentType: "passport",
        documentCountry: "ES",
        residenceCountry: "ES",
      }),
      arrivalDate: "2006-09-28",
      departureDate: "2006-09-30",
    },
    {
      person: guest("3", {
        surname: "Veltman",
        firstName: "Walter Robertus",
        nationality: "NL",
        birthDate: "1959-04-09",
        documentNumber: "006318",
        documentType: "id_card",
        documentCountry: "PT",
        residenceCountry: "PT",
      }),
      arrivalDate: "2006-09-27",
      departureDate: "2006-09-28",
    },
  ];
  const cells = (line: string) => line.split("|").map((x) => x.trim());

  it("is the manual's own example, without the two answers that are optional", () => {
    const file = sibaFile(unit, manual, 1, "2006-05-08");
    const lines = file.body.split("\r\n");
    expect(lines).toHaveLength(5);
    const expected = SIBA_MANUAL.map(cells);
    expected[0]![4] = "TESTE, TESTE";
    // the fax, the place of birth and the town are optional, and nobody is asked for them
    expected[0]![10] = "";
    for (const row of expected.slice(1, 4)) row[4] = row[10] = "";
    expected[2]![12] = "20060930";
    expect(lines.map(cells)).toEqual(expected);
    expect(file.name).toBe("1212121210000001.DAT");
    expect(file.people).toBe(3);
  });

  it("writes Germany as SIBA's table does", () => {
    const [, line] = sibaFile(
      unit,
      [{ person: complete("a"), arrivalDate: "2026-12-29", departureDate: "2027-01-03" }],
      12,
      "2026-12-29",
    ).body.split("\r\n");
    expect(line).toBe("1|MULLER|HUGO|D||19840309|C01X0006H|P|D|D||20261229|20270103|");
    expect(sibaCountry("XK")).toBe("RKS");
    expect(sibaCountry("JE")).toBeNull();
  });

  it("puts a single name where the surname goes", () => {
    const [, line] = sibaFile(
      unit,
      [
        {
          person: complete("a", { firstName: "Suharto", surname: null }),
          arrivalDate: "2026-12-29",
          departureDate: "2027-01-03",
        },
      ],
      1,
      "2026-12-29",
    ).body.split("\r\n");
    expect(line!.startsWith("1|SUHARTO||")).toBe(true);
  });

  it("keeps to the characters and lengths of the format, whatever people type", () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 80, unit: "binary" }),
        fc.string({ maxLength: 80, unit: "binary" }),
        fc.string({ maxLength: 80 }),
        (surname, firstName, text) => {
          const file = sibaFile(
            { ...unit, name: text, address: text, locality: text, contact: text },
            [
              {
                person: complete("a", { surname, firstName, documentNumber: text }),
                arrivalDate: "2026-12-29",
                departureDate: "2027-01-03",
              },
            ],
            1,
            "2026-12-29",
          );
          const [head, one, foot] = file.body.split("\r\n");
          expect(head!.split("|")).toHaveLength(14);
          expect(one!.split("|")).toHaveLength(14);
          expect(foot).toBe("9|00003|20261229|00001|");
          const [, last, first] = one!.split("|");
          for (const v of [last!, first!]) expect(v).toMatch(/^([A-Z'-][A-Z' -]{0,39})?$/);
        },
      ),
    );
  });

  it("says what is missing about the unit", () => {
    expect(establishmentProblems("siba", { ...unit, nif: "123456789" })).toEqual([]);
    expect(establishmentProblems("siba", { ...unit, postalCode: "8365" })).toEqual([
      "nif",
      "postalCode",
    ]);
    expect(establishmentProblems("ses", EMPTY_ESTABLISHMENT)).toEqual(["code"]);
    expect(establishmentProblems("alloggiati", EMPTY_ESTABLISHMENT)).toEqual([]);
    expect(establishmentProblems("siba", { ...unit, nif: "123456789", lastFile: "x" })).toEqual([
      "lastFile",
    ]);
  });

  it("puts listings of one unit into one file", () => {
    const real = { ...unit, nif: "123456789" };
    expect(unitOf("siba", "a", real)).toBe(unitOf("siba", "b", { ...real, unit: "0" }));
    expect(unitOf("siba", "a", unit)).toBeNull();
    expect(unitOf("siba", "a", undefined)).toBeNull();
    expect(unitOf("ses", "a", { ...EMPTY_ESTABLISHMENT, code: "h1" })).toBe("ses:H1");
    expect(unitOf("alloggiati", "a", undefined)).toBe("alloggiati:a");
    expect(unitOf("police_form", "a", real)).toBeNull();
  });
});

describe("the file for SES.HOSPEDAJES", () => {
  const juan = guest("juan", {
    firstName: "Juan",
    surname: "García",
    secondSurname: "García",
    documentType: "id_card",
    documentNumber: "12345678Z",
    documentSupport: "ABC123456",
    birthDate: "1999-01-01",
    nationality: "ES",
    sex: "male",
    address: "C/Serrano 127 & 2ºB",
    residenceCity: town("Madrid", "28079"),
    postalCode: "28001",
    residenceCountry: "ES",
    phone: "666 666 666",
    email: "juangarcia@correo.es",
  });
  const pedro = guest("pedro", {
    firstName: "Pedro",
    surname: "García",
    secondSurname: "Fernández",
    birthDate: "2018-01-01",
    nationality: "ES",
    sex: "male",
    kinship: "parent",
  });
  const stay: SesStay = {
    reference: "HMX4",
    bookedOn: "2022-09-01",
    arrivalDate: "2022-09-19",
    arrivalTime: "15:00",
    departureDate: "2022-09-21",
    departureTime: "11:00",
    rooms: 0,
    payment: "PLATF",
    people: [juan, pedro],
    head: juan,
    children: new Set(["pedro"]),
  };

  it("has the elements of the ministry's example, in its order", () => {
    const { body, name, people } = sesFile("1234567890", [stay], "2022-09-19");
    expect(name).toBe("partes-1234567890-2022-09-19.xml");
    expect(people).toBe(2);
    expect(body).toMatchInlineSnapshot(`
      "<?xml version="1.0" encoding="UTF-8"?>
      <alt:peticion xmlns:alt="http://www.neg.hospedajes.mir.es/altaParteHospedaje">
        <solicitud>
          <codigoEstablecimiento>1234567890</codigoEstablecimiento>
          <comunicacion>
            <contrato>
              <referencia>HMX4</referencia>
              <fechaContrato>2022-09-01</fechaContrato>
              <fechaEntrada>2022-09-19T15:00:00</fechaEntrada>
              <fechaSalida>2022-09-21T11:00:00</fechaSalida>
              <numPersonas>2</numPersonas>
              <pago>
                <tipoPago>PLATF</tipoPago>
              </pago>
            </contrato>
            <persona>
              <rol>VI</rol>
              <nombre>Juan</nombre>
              <apellido1>García</apellido1>
              <apellido2>García</apellido2>
              <tipoDocumento>NIF</tipoDocumento>
              <numeroDocumento>12345678Z</numeroDocumento>
              <soporteDocumento>ABC123456</soporteDocumento>
              <fechaNacimiento>1999-01-01</fechaNacimiento>
              <nacionalidad>ESP</nacionalidad>
              <sexo>H</sexo>
              <direccion>
                <direccion>C/Serrano 127 &amp; 2ºB</direccion>
                <codigoMunicipio>28079</codigoMunicipio>
                <codigoPostal>28001</codigoPostal>
                <pais>ESP</pais>
              </direccion>
              <telefono>666666666</telefono>
              <correo>juangarcia@correo.es</correo>
              <parentesco>PM</parentesco>
            </persona>
            <persona>
              <rol>VI</rol>
              <nombre>Pedro</nombre>
              <apellido1>García</apellido1>
              <apellido2>Fernández</apellido2>
              <fechaNacimiento>2018-01-01</fechaNacimiento>
              <nacionalidad>ESP</nacionalidad>
              <sexo>H</sexo>
              <direccion>
                <direccion>C/Serrano 127 &amp; 2ºB</direccion>
                <codigoMunicipio>28079</codigoMunicipio>
                <codigoPostal>28001</codigoPostal>
                <pais>ESP</pais>
              </direccion>
              <telefono>666666666</telefono>
              <correo>juangarcia@correo.es</correo>
              <parentesco>HJ</parentesco>
            </persona>
          </comunicacion>
        </solicitud>
      </alt:peticion>
      "
    `);
  });

  it("names the town of a guest from abroad, and their passport", () => {
    const { body } = sesFile(
      "0000001234",
      [{ ...stay, people: [complete("a")], head: complete("a"), children: new Set() }],
      "2022-09-19",
    );
    expect(body).toContain("<tipoDocumento>PAS</tipoDocumento>");
    expect(body).toContain("<numeroDocumento>C01X0006H</numeroDocumento>");
    expect(body).toContain("<nombreMunicipio>Köln</nombreMunicipio>");
    expect(body).not.toContain("codigoMunicipio");
    expect(body).not.toContain("soporteDocumento");
    expect(body).toContain("<pais>DEU</pais>");
    expect(body).not.toContain("parentesco");
  });

  it("is well-formed whatever people type", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 60, unit: "binary" }), (address) => {
        const { body } = sesFile(
          "1",
          [{ ...stay, people: [complete("a", { address })], head: complete("a", { address }) }],
          "2022-09-19",
        );
        const inner = /<direccion>\n\s*<direccion>([^]*?)<\/direccion>/.exec(body)?.[1] ?? "";
        expect(inner).not.toMatch(/[<>]|&(?!amp;|lt;|gt;)/);
        // eslint-disable-next-line no-control-regex
        expect(body).not.toMatch(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/);
      }),
    );
  });
});

describe("the file for Alloggiati Web", () => {
  const rossi = guest("rossi", {
    firstName: "Paolo",
    surname: "Rossi",
    sex: "male",
    birthDate: "1973-03-13",
    nationality: "IT",
    birthCountry: "IT",
    birthPlace: town("Roma", "412058091", "RM"),
    documentType: "id_card",
    documentNumber: "CA 12345 BB",
    documentCountry: "IT",
    documentPlace: town("Milano", "403015146", "MI"),
  });
  const anna = guest("anna", {
    firstName: "Anna",
    surname: "Weiß",
    sex: "female",
    birthDate: "1975-01-31",
    nationality: "DE",
    birthCountry: "DE",
  });
  const stay = {
    arrivalDate: "2026-12-29",
    departureDate: "2027-01-03",
    party: "family" as const,
    people: [anna, rossi],
    head: rossi,
  };
  /** By the positions of the manual's table, both ends included. */
  const cut = (line: string) => ({
    kind: line.slice(0, 2),
    arrival: line.slice(2, 12),
    days: line.slice(12, 14),
    surname: line.slice(14, 64),
    name: line.slice(64, 94),
    sex: line.slice(94, 95),
    born: line.slice(95, 105),
    comune: line.slice(105, 114),
    province: line.slice(114, 116),
    state: line.slice(116, 125),
    citizen: line.slice(125, 134),
    document: line.slice(134, 139),
    number: line.slice(139, 159),
    issued: line.slice(159, 168),
  });

  it("puts every answer where the manual's table has it", () => {
    const { body, people, name } = alloggiatiFile([stay], "2026-12-29");
    const lines = body.split("\r\n");
    expect(name).toBe("alloggiati-2026-12-29.txt");
    expect(people).toBe(2);
    expect(lines.map((l) => l.length)).toEqual([168, 168]);
    expect(cut(lines[0]!)).toEqual({
      kind: "17",
      arrival: "29/12/2026",
      days: "05",
      surname: "ROSSI".padEnd(50),
      name: "PAOLO".padEnd(30),
      sex: "1",
      born: "13/03/1973",
      comune: "412058091",
      province: "RM",
      state: "100000100",
      citizen: "100000100",
      document: "IDELE",
      number: "CA12345BB".padEnd(20),
      issued: "403015146",
    });
    expect(cut(lines[1]!)).toEqual({
      kind: "19",
      arrival: "29/12/2026",
      days: "05",
      surname: "WEISS".padEnd(50),
      name: "ANNA".padEnd(30),
      sex: "2",
      born: "31/01/1975",
      comune: " ".repeat(9),
      province: "  ",
      state: "100000216",
      citizen: "100000216",
      document: " ".repeat(5),
      number: " ".repeat(20),
      issued: " ".repeat(9),
    });
  });

  it("tells a single guest and a group from a family, and stops at thirty days", () => {
    const alone = alloggiatiFile(
      [{ ...stay, people: [rossi], departureDate: "2027-03-01" }],
      "2026-12-29",
    ).body;
    expect(cut(alone).kind).toBe("16");
    expect(cut(alone).days).toBe("30");
    const group = alloggiatiFile([{ ...stay, party: "group" }], "2026-12-29").body.split("\r\n");
    expect(group.map((l) => l.slice(0, 2))).toEqual(["18", "20"]);
  });

  it("is 168 characters a line whatever people type, and has no last line break", () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 90, unit: "binary" }),
        fc.constantFrom(...COUNTRIES),
        fc.string({ maxLength: 40 }),
        (surname, nationality, documentNumber) => {
          const people = [
            complete("a", { surname, nationality, documentNumber }),
            complete("b", { surname }),
          ];
          const head = headOf(people, stayIn("alloggiati"))!;
          const { body } = alloggiatiFile([{ ...stay, people, head }], "2026-12-29");
          expect(body).toMatch(/^[ -~]{168}\r\n[ -~]{168}$/);
        },
      ),
    );
  });
});
