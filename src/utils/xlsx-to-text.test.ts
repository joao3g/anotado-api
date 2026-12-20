// Run: node --import tsx --test src/utils/xlsx-to-text.test.ts
// The fixtures are small zips built here, so no binary test files are needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crc32, deflateRawSync } from 'node:zlib';
import { xlsxToText } from './xlsx-to-text.js';

type FixtureEntry = { name: string, data: string | Buffer, method?: 0 | 8, flags?: number, declaredSize?: number };

// A minimal zip: local headers + data, central directory, End Of Central Directory.
function buildZip(entries: FixtureEntry[]) {
    const locals: Buffer[] = [];
    const centrals: Buffer[] = [];
    let offset = 0;
    for (const entry of entries) {
        const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, "utf8");
        const method = entry.method ?? 8;
        const stored = method === 8 ? deflateRawSync(raw) : raw;
        const name = Buffer.from(entry.name, "utf8");
        const size = entry.declaredSize ?? raw.length;

        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(entry.flags ?? 0, 6);
        local.writeUInt16LE(method, 8);
        local.writeUInt32LE(crc32(raw), 14);
        local.writeUInt32LE(stored.length, 18);
        local.writeUInt32LE(size, 22);
        local.writeUInt16LE(name.length, 26);
        locals.push(local, name, stored);

        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(entry.flags ?? 0, 8);
        central.writeUInt16LE(method, 10);
        central.writeUInt32LE(crc32(raw), 16);
        central.writeUInt32LE(stored.length, 20);
        central.writeUInt32LE(size, 24);
        central.writeUInt16LE(name.length, 28);
        central.writeUInt32LE(offset, 42);
        centrals.push(central, name);

        offset += 30 + name.length + stored.length;
    }
    const directory = Buffer.concat(centrals);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(directory.length, 12);
    eocd.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, directory, eocd]);
}

const RELS_TYPE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet";

type Sheet = { name: string, xml: string };

// A workbook with the given sheets (rows as sheetData inner XML), shared strings and styles.
function buildXlsx(options: {
    sheets: Sheet[], sharedStrings?: string[], styles?: string, date1904?: boolean, method?: 0 | 8, extra?: FixtureEntry[]
}) {
    const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<workbookPr${options.date1904 ? ' date1904="1"' : ""}/>
<sheets>${options.sheets.map((sheet, i) => `<sheet name="${sheet.name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets>
</workbook>`;
    // Second sheet uses an absolute target, to cover both forms.
    const rels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${options.sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${RELS_TYPE}" Target="${i === 1 ? "/xl/" : ""}worksheets/sheet${i + 1}.xml"/>`).join("\n")}
<Relationship Id="rId99" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

    const method = options.method ?? 8;
    const entries: FixtureEntry[] = [
        { name: "[Content_Types].xml", data: "<Types/>", method },
        { name: "xl/workbook.xml", data: workbook, method },
        { name: "xl/_rels/workbook.xml.rels", data: rels, method },
        ...options.sheets.map((sheet, i) => ({
            name: `xl/worksheets/sheet${i + 1}.xml`,
            data: `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheet.xml}</sheetData></worksheet>`,
            method
        }))
    ];
    if (options.sharedStrings) {
        entries.push({ name: "xl/sharedStrings.xml", data: `<sst count="${options.sharedStrings.length}">${options.sharedStrings.join("")}</sst>`, method });
    }
    if (options.styles) entries.push({ name: "xl/styles.xml", data: options.styles, method });
    return buildZip([...entries, ...(options.extra ?? [])]);
}

// cellXfs: 0 = General, 1 = built-in 14 (date), 2 = custom dd/mm/yyyy, 3 = #,##0.00, 4 = custom money with quoted text, 5 = h:mm
const STYLES = `<styleSheet>
<numFmts count="3">
<numFmt numFmtId="164" formatCode="dd/mm/yyyy"/>
<numFmt numFmtId="165" formatCode="&quot;R$&quot;\\ #,##0.00;[Red]\\-&quot;R$&quot;\\ #,##0.00"/>
<numFmt numFmtId="166" formatCode="h:mm"/>
</numFmts>
<cellStyleXfs count="1"><xf numFmtId="14"/></cellStyleXfs>
<cellXfs count="6">
<xf numFmtId="0" fontId="0"/>
<xf numFmtId="14" fontId="0" applyNumberFormat="1"/>
<xf numFmtId="164" fontId="0" applyNumberFormat="1"><alignment horizontal="left"/></xf>
<xf numFmtId="4" fontId="0" applyNumberFormat="1"/>
<xf numFmtId="165" fontId="0" applyNumberFormat="1"/>
<xf numFmtId="166" fontId="0" applyNumberFormat="1"/>
</cellXfs>
</styleSheet>`;

test("shared strings (with rich text and phonetic runs) and inline strings", () => {
    const text = xlsxToText(buildXlsx({
        sheets: [{ name: "Fatura", xml: '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="inlineStr"><is><t>Inline</t></is></c></row>' }],
        sharedStrings: [
            "<si><t>Data</t></si>",
            '<si><r><rPr><b/></rPr><t>Lança</t></r><r><t xml:space="preserve">mento </t></r><rPh sb="0" eb="1"><t>IGNORE</t></rPh></si>'
        ]
    }));
    assert.equal(text, "# Fatura\nData;Lançamento ;Inline");
});

test("dates: built-in format 14 and custom dd/mm/yyyy become exact YYYY-MM-DD", () => {
    const text = xlsxToText(buildXlsx({
        sheets: [{ name: "S", xml: '<row r="1"><c r="A1" s="1"><v>46000</v></c><c r="B1" s="2"><v>45658.75</v></c></row>' }],
        styles: STYLES
    }));
    // 1899-12-30 + 46000 days = 2025-12-09; 45658 days = 2025-01-01 (time part dropped)
    assert.equal(text, "# S\n2025-12-09;2025-01-01");
});

test("date1904 workbooks use the 1904 epoch", () => {
    const text = xlsxToText(buildXlsx({ sheets: [{ name: "S", xml: '<row r="1"><c r="A1" s="1"><v>44496</v></c></row>' }], styles: STYLES, date1904: true }));
    assert.equal(text, "# S\n2025-10-28");
});

test("amounts stay exactly as stored; money and time formats are not dates", () => {
    const text = xlsxToText(buildXlsx({
        sheets: [{ name: "S", xml: '<row r="1"><c r="A1"><v>1234.56</v></c><c r="B1" s="3"><v>-89.9</v></c><c r="C1" s="4"><v>46000</v></c><c r="D1" s="5"><v>0.5</v></c><c r="E1" s="3"><v>0.1</v></c></row>' }],
        styles: STYLES
    }));
    assert.equal(text, "# S\n1234.56;-89.9;46000;0.5;0.1");
});

test("XML entities are decoded and cells with ; or quotes are quoted", () => {
    const text = xlsxToText(buildXlsx({
        sheets: [{ name: "A &amp; B", xml: '<row r="1"><c r="A1" t="inlineStr"><is><t>P&amp;G &lt;x&gt; &quot;q&quot; &apos;a&apos; &#65;&#x42;</t></is></c><c r="B1" t="inlineStr"><is><t>a;b</t></is></c><c r="C1" t="str"><f>A1</f><v>x\ny</v></c></row>' }]
    }));
    assert.equal(text, '# A & B\n"P&G <x> ""q"" \'a\' AB";"a;b";"x\ny"');
});

test("sparse cells and rows follow the r attribute; trailing empty cells are trimmed", () => {
    const text = xlsxToText(buildXlsx({
        sheets: [{
            name: "S",
            xml: '<row r="2"><c r="C2"><v>1</v></c><c r="E2" t="b"><v>1</v></c><c r="F2" t="e"><v>#N/A</v></c><c r="G2"/></row><row r="4"><c r="B4"><v>2</v></c></row>'
        }]
    }));
    assert.equal(text, "# S\n\n;;1;;TRUE\n\n;2");
});

test("two sheets keep the workbook order (relative and absolute targets)", () => {
    const text = xlsxToText(buildXlsx({
        sheets: [
            { name: "Primeira", xml: '<row r="1"><c r="A1"><v>1</v></c></row>' },
            { name: "Segunda", xml: '<row r="1"><c r="A1"><v>2</v></c></row>' }
        ]
    }));
    assert.equal(text, "# Primeira\n1\n\n# Segunda\n2");
});

test("stored (not compressed) entries are read", () => {
    const text = xlsxToText(buildXlsx({ sheets: [{ name: "S", xml: '<row r="1"><c r="A1"><v>7.5</v></c></row>' }], method: 0 }));
    assert.equal(text, "# S\n7.5");
});

test("a workbook with no cell values gives an empty string", () => {
    assert.equal(xlsxToText(buildXlsx({ sheets: [{ name: "S", xml: "" }] })), "");
});

test("garbage and truncated files give null", () => {
    assert.equal(xlsxToText(Buffer.from("PK\x03\x04 this is not a zip at all, just text")), null);
    assert.equal(xlsxToText(Buffer.alloc(0)), null);
    const zip = buildXlsx({ sheets: [{ name: "S", xml: '<row r="1"><c r="A1"><v>1</v></c></row>' }] });
    assert.equal(xlsxToText(zip.subarray(0, zip.length - 30)), null);
    assert.equal(xlsxToText(zip.subarray(0, Math.floor(zip.length / 2))), null);
});

test("encrypted entries give null", () => {
    const zip = buildZip([
        { name: "xl/workbook.xml", data: '<workbook><sheets><sheet name="S" r:id="rId1"/></sheets></workbook>', flags: 1 },
        { name: "xl/_rels/workbook.xml.rels", data: "<Relationships/>" }
    ]);
    assert.equal(xlsxToText(zip), null);
});

test("an entry bigger than 5 MB inflated gives null (honest or lying declared size)", () => {
    const zeros = Buffer.alloc(6 * 1024 * 1024);
    const sheets = [{ name: "S", xml: '<row r="1"><c r="A1"><v>1</v></c></row>' }];
    assert.equal(xlsxToText(buildXlsx({ sheets, extra: [{ name: "xl/sharedStrings.xml", data: zeros }] })), null);
    assert.equal(xlsxToText(buildXlsx({ sheets, extra: [{ name: "xl/sharedStrings.xml", data: zeros, declaredSize: 100 }] })), null);
});

// The file comes from the user: parsing must stay linear, or one small upload could block the server.
// Each case is ~1 MB of XML (200k tags) that inflates from a few KB.
const timed = (file: Buffer) => {
    const start = performance.now();
    const text = xlsxToText(file);
    return { text, ms: performance.now() - start };
};

test("unclosed or nested-looking tags run in linear time", () => {
    const n = 200_000;
    const sheetCases = {
        "row": "<row>".repeat(n),
        "row, one close at the end": "<row>".repeat(n) + "</row>",
        "c": "<row>" + "<c>".repeat(n) + "</row>",
        "c, one close at the end": "<row>" + "<c>".repeat(n) + "</c></row>",
        "v": "<row><c>" + "<v>".repeat(n) + "</c></row>",
        "v, one close at the end": "<row><c>" + "<v>".repeat(n) + "</v></c></row>",
        "open tag without >": '<row r="1"><c r="A1"><v>1</v></c></row>' + "<row ".repeat(n)
    };
    for (const [label, xml] of Object.entries(sheetCases)) {
        const { ms } = timed(buildXlsx({ sheets: [{ name: "S", xml }] }));
        assert.ok(ms < 1000, `${label}: ${ms.toFixed(0)} ms`);
    }

    const sharedStringCases = {
        "rPh": [`<si><t>a</t>${"<rPh>".repeat(n)}</si>`],
        "rPh, one close at the end": [`<si><t>a</t>${"<rPh>".repeat(n)}</rPh></si>`]
    };
    for (const [label, sharedStrings] of Object.entries(sharedStringCases)) {
        const { ms } = timed(buildXlsx({ sheets: [{ name: "S", xml: '<row r="1"><c r="A1" t="s"><v>0</v></c></row>' }], sharedStrings }));
        assert.ok(ms < 1000, `${label}: ${ms.toFixed(0)} ms`);
    }

    const brackets = `<styleSheet><numFmts><numFmt numFmtId="164" formatCode="${"[".repeat(n)}"/></numFmts><cellXfs><xf numFmtId="164"/></cellXfs></styleSheet>`;
    const { ms } = timed(buildXlsx({ sheets: [{ name: "S", xml: '<row r="1"><c r="A1" s="0"><v>1</v></c></row>' }], styles: brackets }));
    assert.ok(ms < 1000, `format code with unclosed [: ${ms.toFixed(0)} ms`);
});

test("a missing closing tag makes the file invalid", () => {
    assert.equal(xlsxToText(buildXlsx({ sheets: [{ name: "S", xml: '<row r="1"><c r="A1"><v>1</v></c>' }] })), null);
});

test("a large valid sheet (50k rows x 5 cells) is read quickly and completely", () => {
    const row = "<row><c><v>1</v></c><c><v>2</v></c><c><v>3</v></c><c><v>4</v></c><c><v>5</v></c></row>";
    const { text, ms } = timed(buildXlsx({ sheets: [{ name: "S", xml: row.repeat(50_000) }] }));
    const lines = text!.split("\n");
    assert.equal(lines.length, 50_001);
    assert.equal(lines[50_000], "1;2;3;4;5");
    assert.ok(ms < 1000, `${ms.toFixed(0)} ms`);
});

test("the 1 MB output cap stops big sheets and huge row gaps early", () => {
    const longRow = `<row><c t="inlineStr"><is><t>${"x".repeat(100)}</t></is></c></row>`;
    const big = timed(buildXlsx({ sheets: [{ name: "S", xml: longRow.repeat(30_000) }] })); // ~3 MB of text
    assert.ok(big.text!.length <= 1024 * 1024 + 200, `length ${big.text!.length}`);
    assert.ok(big.ms < 1000, `${big.ms.toFixed(0)} ms`);

    const gap = timed(buildXlsx({ sheets: [{ name: "S", xml: '<row r="1"><c><v>1</v></c></row><row r="1048576"><c><v>2</v></c></row><row r="1048577"><c><v>3</v></c></row>' }] }));
    assert.ok(gap.text!.length <= 1024 * 1024 + 10, `length ${gap.text!.length}`);
    assert.ok(!gap.text!.endsWith("3"), "rows after the cap are not added");
    assert.ok(gap.ms < 1000, `${gap.ms.toFixed(0)} ms`);

    // An empty cell in the last column does not build a 16k-wide line for each row.
    const far = timed(buildXlsx({ sheets: [{ name: "S", xml: '<row><c r="A1"><v>1</v></c><c r="XFD1"/></row>'.repeat(20_000) }] }));
    assert.ok(far.text!.startsWith("# S\n1\n1\n"));
    assert.ok(far.ms < 1000, `${far.ms.toFixed(0)} ms`);
});

test("the rows + cells budget bounds the work on sheets full of empty cells", () => {
    // Each sheet ~4.9 MB of empty cells (no output, so the output cap never triggers)
    const empty = ("<row>" + "<c/>".repeat(5) + "</row>").repeat(155_000);
    const sheets = [1, 2, 3, 4].map(i => ({ name: `S${i}`, xml: empty }));
    const { text, ms } = timed(buildXlsx({ sheets }));
    assert.equal(text, "");
    assert.ok(ms < 1000, `${ms.toFixed(0)} ms`);
});
