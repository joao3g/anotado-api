// "Conferir fatura": some banks (Itaú) export the invoice only as .xlsx, which Claude cannot read.
// This turns the spreadsheet into ";"-separated text, sent to Claude the same way as a CSV.
// No library: an .xlsx is a zip of XML files. We read the zip with node:zlib and only the few known tags with regexes.
// The file comes from the user: every read is bounds-checked, sizes are capped (zip bombs), nothing is evaluated.
import { inflateRawSync } from 'node:zlib';

const MAX_ENTRIES = 200;
const MAX_ENTRY_BYTES = 5 * 1024 * 1024; // One inflated XML file
const MAX_TOTAL_BYTES = 20 * 1024 * 1024; // All inflated files together
const MAX_OUTPUT_CHARS = 1024 * 1024; // Same size as the CSV limit
const MAX_COLUMNS = 16384; // Column XFD, the last one Excel allows
// Rows + cells read in the whole workbook. Empty cells add no output, so the output cap alone does not bound the work
// (4 sheets of 5 MB of empty cells took over 2 s). An invoice has a few thousand cells.
const MAX_PARSED_TAGS = 500_000;

const DAY_MS = 86_400_000;

// Thrown for any malformed or unsupported file; xlsxToText turns it into null.
class BadXlsx extends Error { }

type ZipEntry = { flags: number, method: number, compressedSize: number, uncompressedSize: number, localHeaderOffset: number };

// Reads the zip directory from the End Of Central Directory record. Local headers are only used to find the data start:
// their sizes may be zero (data descriptor) or lie, so sizes always come from the central directory.
function openZip(file: Buffer) {
    if (file.length < 22) throw new BadXlsx();

    // The EOCD (22 bytes + a comment of up to 65535 bytes) is at the end: search backwards for its signature.
    let eocd = -1;
    for (let offset = file.length - 22; offset >= Math.max(0, file.length - 22 - 65535); offset--) {
        if (file.readUInt32LE(offset) === 0x06054b50 && offset + 22 + file.readUInt16LE(offset + 20) <= file.length) {
            eocd = offset;
            break;
        }
    }
    if (eocd < 0) throw new BadXlsx();

    const diskNumber = file.readUInt16LE(eocd + 4);
    const directoryDisk = file.readUInt16LE(eocd + 6);
    const entriesOnDisk = file.readUInt16LE(eocd + 8);
    const entryCount = file.readUInt16LE(eocd + 10);
    const directorySize = file.readUInt32LE(eocd + 12);
    const directoryOffset = file.readUInt32LE(eocd + 16);
    // 0xFFFF / 0xFFFFFFFF mean ZIP64, which an invoice never needs. Multi-disk zips are not supported either.
    if (entryCount === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) throw new BadXlsx();
    if (diskNumber !== 0 || directoryDisk !== 0 || entriesOnDisk !== entryCount) throw new BadXlsx();
    if (entryCount > MAX_ENTRIES || directoryOffset + directorySize > eocd) throw new BadXlsx();

    const entries = new Map<string, ZipEntry>();
    let offset = directoryOffset;
    for (let i = 0; i < entryCount; i++) {
        if (offset + 46 > directoryOffset + directorySize || file.readUInt32LE(offset) !== 0x02014b50) throw new BadXlsx();
        const nameLength = file.readUInt16LE(offset + 28);
        const next = offset + 46 + nameLength + file.readUInt16LE(offset + 30) + file.readUInt16LE(offset + 32);
        if (next > directoryOffset + directorySize) throw new BadXlsx();

        const entry: ZipEntry = {
            flags: file.readUInt16LE(offset + 8),
            method: file.readUInt16LE(offset + 10),
            compressedSize: file.readUInt32LE(offset + 20),
            uncompressedSize: file.readUInt32LE(offset + 24),
            localHeaderOffset: file.readUInt32LE(offset + 42)
        };
        const name = file.toString("utf8", offset + 46, offset + 46 + nameLength);
        if (!entries.has(name)) entries.set(name, entry);
        offset = next;
    }

    let inflatedTotal = 0;

    // Returns the file's text, or null when the zip has no such file. Throws BadXlsx for anything unsafe or broken.
    const read = (name: string): string | null => {
        const entry = entries.get(name);
        if (!entry) return null;

        if (entry.flags & 0x41) throw new BadXlsx(); // Bit 0: encrypted, bit 6: strong encryption
        if (entry.method !== 0 && entry.method !== 8) throw new BadXlsx();
        if (entry.compressedSize === 0xffffffff || entry.uncompressedSize === 0xffffffff) throw new BadXlsx(); // ZIP64
        if (entry.uncompressedSize > MAX_ENTRY_BYTES || inflatedTotal + entry.uncompressedSize > MAX_TOTAL_BYTES) throw new BadXlsx();

        const header = entry.localHeaderOffset;
        if (header + 30 > file.length || file.readUInt32LE(header) !== 0x04034b50) throw new BadXlsx();
        if (file.readUInt16LE(header + 6) & 0x41) throw new BadXlsx();
        const dataStart = header + 30 + file.readUInt16LE(header + 26) + file.readUInt16LE(header + 28);
        const dataEnd = dataStart + entry.compressedSize;
        if (dataEnd > file.length) throw new BadXlsx();
        const compressed = file.subarray(dataStart, dataEnd);

        // maxOutputLength stops inflating at the cap even when the declared size lies (it throws a RangeError).
        const data = entry.method === 0 ? compressed : inflateRawSync(compressed, { maxOutputLength: MAX_ENTRY_BYTES });
        if (data.length !== entry.uncompressedSize) throw new BadXlsx();
        inflatedTotal += data.length;
        if (inflatedTotal > MAX_TOTAL_BYTES) throw new BadXlsx();

        return data.toString("utf8");
    };

    return { read };
}

const NAMED_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'" };

function decodeXml(text: string) {
    if (!text.includes("&")) return text; // Most values: skip the regex
    return text.replace(/&(?:#x([0-9a-fA-F]+)|#([0-9]+)|(amp|lt|gt|quot|apos));/g, (match, hex?: string, decimal?: string, named?: string) => {
        if (named) return NAMED_ENTITIES[named] ?? match;
        const codePoint = hex !== undefined ? parseInt(hex, 16) : Number(decimal);
        return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : match;
    });
}

// Patterns are built per tag or attribute name once: a sheet can have many thousands of cells.
const openTagPatterns = new Map<string, RegExp>();
const attributePatterns = new Map<string, RegExp>();

// Every <name ...>inner</name> or <name .../> in the text, with any namespace prefix (<x:c>). Same-name tags are never nested here.
// Linear time on any input (the file comes from the user): the opening tag cannot run past the next "<",
// each closing tag is found with one forward search, and scanning goes on after it. A missing closing tag = malformed file.
function* elements(xml: string, name: string) {
    let openTag = openTagPatterns.get(name);
    if (!openTag) {
        openTag = new RegExp(`<((?:[\\w.-]+:)?)${name}((?:\\s[^<>]*)?)/?>`, "g");
        openTagPatterns.set(name, openTag);
    }

    let position = 0;
    for (;;) {
        openTag.lastIndex = position; // Set right before each exec: other calls may use the same pattern between yields
        const match = openTag.exec(xml);
        if (!match) return;
        const start = match.index;
        const innerStart = start + match[0].length;
        const attributes = match[2] ?? "";

        if (match[0].endsWith("/>")) {
            position = innerStart;
            yield { attributes, inner: "", start, end: innerStart };
            continue;
        }

        // The closing tag has the same prefix as the opening one in well-formed XML: </x:c>, with optional spaces before ">".
        const closeText = `</${match[1] ?? ""}${name}`;
        let close = xml.indexOf(closeText, innerStart);
        let afterClose = -1;
        while (close >= 0) {
            let index = close + closeText.length;
            while (index < xml.length && /\s/.test(xml[index]!)) index++;
            if (xml[index] === ">") {
                afterClose = index + 1;
                break;
            }
            close = xml.indexOf(closeText, index); // "</rowx" or a broken tag: keep searching forward
        }
        if (afterClose < 0) throw new BadXlsx();

        position = afterClose;
        yield { attributes, inner: xml.slice(innerStart, close), start, end: afterClose };
    }
}

function firstElement(xml: string, name: string) {
    for (const element of elements(xml, name)) return element;
    return undefined;
}

// Decoded value of an attribute (any namespace prefix: r:id), or undefined.
function attribute(attributes: string, name: string) {
    let pattern = attributePatterns.get(name);
    if (!pattern) {
        pattern = new RegExp(`(?:^|\\s)(?:[\\w.-]+:)?${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
        attributePatterns.set(name, pattern);
    }
    const match = attributes.match(pattern);
    return match ? decodeXml(match[1] ?? match[2] ?? "") : undefined;
}

// Text of a shared or inline string: all <t> runs (rich text), without the <rPh> phonetic hints.
function richText(xml: string) {
    let withoutPhonetic = "";
    let position = 0;
    for (const phonetic of elements(xml, "rPh")) {
        withoutPhonetic += xml.slice(position, phonetic.start);
        position = phonetic.end;
    }
    withoutPhonetic += xml.slice(position);
    let text = "";
    for (const run of elements(withoutPhonetic, "t")) text += decodeXml(run.inner);
    return text;
}

// Built-in date formats (d/m/yyyy, d-mmm-yy, d-mmm, mmm-yy, m/d/yyyy h:mm). 18-21 and 45-47 are times only: kept as numbers.
const BUILT_IN_DATE_FORMATS = new Set([14, 15, 16, 17, 22]);

// A custom format is a date when its first section has d, m or y outside quoted text, [..] parts and escaped chars.
// The [..] pattern cannot cross another "[", so many unclosed "[" stay linear (format codes come from the file).
// "m" next to h or s (h:mm, mm:ss) is minutes, so a format with h or s but no d or y is a time, not a date.
function isDateFormatCode(code: string) {
    const section = code.replace(/"[^"]*"/g, "").replace(/\\./g, "").replace(/[_*]./g, "").replace(/\[[^[\]]*\]/g, "").split(";")[0] ?? "";
    const lower = section.toLowerCase();
    if (/[dy]/.test(lower)) return true;
    return lower.includes("m") && !/[hs]/.test(lower);
}

// Serial day number -> YYYY-MM-DD, in UTC only (Brazil is UTC-3: local time would shift the day).
// The time part is dropped. Excel counts the fake 1900-02-29, so serials before it are one day later than the 1899-12-30 epoch gives.
function serialToIsoDate(serial: number, date1904: boolean) {
    const days = Math.floor(serial);
    const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
    const fixedDays = !date1904 && days < 60 ? days + 1 : days;
    return new Date(epoch + fixedDays * DAY_MS).toISOString().slice(0, 10);
}

// "C5" -> column 2 (zero-based), row 5.
function parseCellReference(reference: string) {
    const match = reference.match(/^\$?([A-Za-z]{1,3})\$?([0-9]{1,7})$/);
    if (!match) return null;
    let column = 0;
    for (const letter of match[1]!.toUpperCase()) column = column * 26 + (letter.charCodeAt(0) - 64);
    return { column: column - 1, row: Number(match[2]) };
}

function csvCell(value: string) {
    return /[;"\r\n]/.test(value) ? `"${value.replace(/"/g, "\"\"")}"` : value;
}

// Resolves a relationship target: relative to xl/ ("worksheets/sheet1.xml") or absolute ("/xl/worksheets/sheet1.xml").
function resolveTarget(target: string) {
    const parts = target.startsWith("/") ? [] : ["xl"];
    for (const part of target.split("/")) {
        if (part === "" || part === ".") continue;
        if (part === "..") parts.pop();
        else parts.push(part);
    }
    return parts.join("/");
}

function convert(file: Buffer) {
    const zip = openZip(file);

    const workbook = zip.read("xl/workbook.xml");
    const workbookRels = zip.read("xl/_rels/workbook.xml.rels");
    if (workbook === null || workbookRels === null) throw new BadXlsx();

    const workbookProperties = firstElement(workbook, "workbookPr");
    const date1904Value = workbookProperties ? attribute(workbookProperties.attributes, "date1904") : undefined;
    const date1904 = date1904Value === "1" || date1904Value === "true";

    const sheetPaths = new Map<string, string>();
    for (const relationship of elements(workbookRels, "Relationship")) {
        const id = attribute(relationship.attributes, "Id");
        const target = attribute(relationship.attributes, "Target");
        const type = attribute(relationship.attributes, "Type") ?? "";
        if (id && target && type.endsWith("/worksheet") && attribute(relationship.attributes, "TargetMode") !== "External") {
            sheetPaths.set(id, resolveTarget(target));
        }
    }

    const sharedStringsXml = zip.read("xl/sharedStrings.xml");
    const sharedStrings = sharedStringsXml === null ? [] : Array.from(elements(sharedStringsXml, "si"), item => richText(item.inner));

    // Style index (cell "s") -> is it a date format?
    const dateStyles: boolean[] = [];
    const stylesXml = zip.read("xl/styles.xml");
    if (stylesXml !== null) {
        const customFormats = new Map<number, string>();
        const numFmts = firstElement(stylesXml, "numFmts");
        for (const format of elements(numFmts?.inner ?? "", "numFmt")) {
            customFormats.set(Number(attribute(format.attributes, "numFmtId")), attribute(format.attributes, "formatCode") ?? "");
        }
        const cellXfs = firstElement(stylesXml, "cellXfs");
        for (const xf of elements(cellXfs?.inner ?? "", "xf")) {
            const formatId = Number(attribute(xf.attributes, "numFmtId") ?? 0);
            const customCode = customFormats.get(formatId);
            dateStyles.push(customCode !== undefined ? isDateFormatCode(customCode) : BUILT_IN_DATE_FORMATS.has(formatId));
        }
    }

    const cellText = (attributes: string, inner: string) => {
        const type = attribute(attributes, "t") ?? "n";
        if (type === "inlineStr") return richText(firstElement(inner, "is")?.inner ?? "");

        // Only the cached value: formulas (<f>) are never evaluated.
        const value = decodeXml(firstElement(inner, "v")?.inner ?? "");
        if (type === "s") return value === "" ? "" : sharedStrings[Number(value)] ?? "";
        if (type === "str") return value;
        if (type === "b") return value === "1" ? "TRUE" : value === "0" ? "FALSE" : "";
        if (type === "e") return "";
        if (type === "d") return /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : value; // ISO date (strict OOXML)

        // A number: a date when its style says so, else the stored text as it is (amounts stay exact, no float math).
        const style = Number(attribute(attributes, "s") ?? 0);
        const serial = Number(value);
        if (value !== "" && dateStyles[style] && Number.isFinite(serial) && serial >= 0 && serial < 2958466) {
            return serialToIsoDate(serial, date1904);
        }
        return value;
    };

    let output = "";
    let hasData = false;
    let parsedTags = 0;

    for (const sheet of elements(firstElement(workbook, "sheets")?.inner ?? "", "sheet")) {
        if (output.length > MAX_OUTPUT_CHARS || parsedTags > MAX_PARSED_TAGS) break;
        const path = sheetPaths.get(attribute(sheet.attributes, "id") ?? "");
        const sheetXml = path ? zip.read(path) : null;
        if (sheetXml === null) continue; // Chart sheets and missing files have no cells

        const lines = [`# ${(attribute(sheet.attributes, "name") ?? "").replace(/[\r\n]/g, " ")}`];
        let outputLength = output.length + lines[0]!.length;
        let nextRow = 1;

        for (const row of elements(sheetXml, "row")) {
            if (outputLength > MAX_OUTPUT_CHARS || ++parsedTags > MAX_PARSED_TAGS) break;

            const rowAttribute = Number(attribute(row.attributes, "r"));
            const rowNumber = Number.isInteger(rowAttribute) && rowAttribute > 0 ? rowAttribute : nextRow;
            // Blank lines for skipped rows, so the layout matches what the user sees
            for (; nextRow < rowNumber && outputLength <= MAX_OUTPUT_CHARS; nextRow++) {
                lines.push("");
                outputLength += 1;
            }
            nextRow = Math.max(nextRow, rowNumber + 1);

            const cells: string[] = [];
            let nextColumn = 0;
            for (const cell of elements(row.inner, "c")) {
                if (++parsedTags > MAX_PARSED_TAGS) break; // Like the output cap: the text is cut here
                const reference = attribute(cell.attributes, "r");
                const column = reference ? parseCellReference(reference)?.column : nextColumn;
                if (column === undefined || column >= MAX_COLUMNS) throw new BadXlsx();
                const text = cellText(cell.attributes, cell.inner);
                // Only cells with a value are stored: the line then ends at the last one (trailing empty cells trimmed),
                // and an empty cell far to the right does not cost a 16k-wide line.
                if (text !== "") {
                    hasData = true;
                    cells[column] = csvCell(text);
                }
                nextColumn = column + 1;
            }

            let line = "";
            for (let column = 0; column < cells.length; column++) line += (column ? ";" : "") + (cells[column] ?? "");
            lines.push(line);
            outputLength += line.length + 1;
        }

        output += (output ? "\n\n" : "") + lines.join("\n");
    }

    return hasData ? output : "";
}

// The spreadsheet as text: "# <sheet name>" then one ";"-separated line per row, sheets in workbook order.
// Dates become YYYY-MM-DD, other numbers stay as stored. Returns null when the file is not a readable .xlsx.
export function xlsxToText(file: Buffer): string | null {
    try {
        return convert(file);
    } catch {
        return null; // Never log the file: it has personal data
    }
}
