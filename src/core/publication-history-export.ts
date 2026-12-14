import { Writable } from "node:stream";
import { publicationPlatforms } from "../shared/platform-config";
import { publicationHistoryStatusLabels, type PublicationHistoryExport, type PublicationHistoryExportQuery,
  type PublicationHistoryRow } from "../shared/publication-history";
import { writeCheckedZip, type CheckedZipEntry } from "./checked-zip";
import { readPublicationHistoryForExport } from "./publication-history";
import type { Studio } from "./studio";

const spreadsheet = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const officeRelationships = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const packageRelationships = "http://schemas.openxmlformats.org/package/2006/relationships";
const workbookType = "application/vnd.openxmlformats-officedocument.spreadsheetml";
const platformNames = new Map([...publicationPlatforms.map(({ id, label }) => [id, label] as const), ["tme", "腾讯音乐发行"]]);
const sheetDataLimit = 1_048_575; // One Excel row is reserved for the column headers.

type Column = { label: string; width: number; value: (row: PublicationHistoryRow) => string | undefined };
const song: Column = { label: "歌曲", width: 32, value: row => row.title };
const platform: Column = { label: "发布平台", width: 24, value: row => {
  const label = platformNames.get(row.platform);
  const destinations = row.destinations?.map(item => platformNames.get(item)).join("、");
  return destinations ? `${label}（${destinations}）` : label;
} };
const uploadedAt: Column = { label: "上传时间（北京时间）", width: 26, value: row =>
  row.day && row.time ? `${row.day} ${row.time}` : row.day ?? undefined };

function columnsFor(query: PublicationHistoryExportQuery): Column[] {
  if (query.platform === "migu") return [song, platform, uploadedAt];
  return [song, platform,
    { label: "账号", width: 18, value: row => row.accountName },
    ...(!query.platform || query.platform === "fanqie" ? [
      { label: "作品ID", width: 27, value: (row: PublicationHistoryRow) => row.officialWorkId },
    ] : []),
    { label: "歌手", width: 18, value: row => row.singer },
    { label: "提示词引擎", width: 26, value: row => row.promptEngine },
    { label: "状态", width: 13, value: row => publicationHistoryStatusLabels[row.status] },
    uploadedAt,
  ];
}

function cellText(value: string) {
  return value.replace(/[\ud800-\udfff]/gu, "\ufffd")
    .replace(/_x[0-9a-f]{4}_|[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/giu, token => token.length === 1
      ? `_x${token.charCodeAt(0).toString(16).padStart(4, "0")}_` : `_x005f_${token.slice(1)}`)
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("\r", "&#13;");
}

function sheetRow(values: (string | undefined)[], index: number) {
  const cells = values.map((value, column) => {
    const reference = `${String.fromCharCode(65 + column)}${index}`;
    return value === undefined ? `<c r="${reference}"/>` :
      `<c r="${reference}" t="inlineStr"><is><t xml:space="preserve">${cellText(value)}</t></is></c>`;
  });
  return `<row r="${index}">${cells.join("")}</row>`;
}

async function* sheetXml(rows: readonly PublicationHistoryRow[], columns: Column[], start: number) {
  const widths = columns.map(({ width }, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`);
  yield Buffer.from(`<worksheet xmlns="${spreadsheet}"><cols>${widths.join("")}</cols><sheetData>${sheetRow(columns.map(column => column.label), 1)}`);
  let chunk = "";
  const end = Math.min(rows.length, start + sheetDataLimit);
  for (let index = start; index < end; index++) {
    chunk += sheetRow(columns.map(column => column.value(rows[index])), index - start + 2);
    if (chunk.length >= 64_000) {
      yield Buffer.from(chunk);
      chunk = "";
    }
  }
  yield Buffer.from(`${chunk}</sheetData></worksheet>`);
}

function* workbookEntries(rows: readonly PublicationHistoryRow[], columns: Column[], date: Date): Iterable<CheckedZipEntry> {
  const sheetCount = Math.max(1, Math.ceil(rows.length / sheetDataLimit));
  const sheets = Array.from({ length: sheetCount }, (_, index) => index + 1);
  yield { name: "[Content_Types].xml", date, text:
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="${workbookType}.sheet.main+xml"/>` +
    sheets.map(id => `<Override PartName="/xl/worksheets/sheet${id}.xml" ContentType="${workbookType}.worksheet+xml"/>`).join("") + `</Types>` };
  yield { name: "_rels/.rels", date, text: `<Relationships xmlns="${packageRelationships}">` +
    `<Relationship Id="rId1" Type="${officeRelationships}/officeDocument" Target="xl/workbook.xml"/></Relationships>` };
  yield { name: "xl/workbook.xml", date, text:
    `<workbook xmlns="${spreadsheet}" xmlns:r="${officeRelationships}"><sheets>` +
    sheets.map(id => `<sheet name="上传记录${id > 1 ? id : ""}" sheetId="${id}" r:id="rId${id}"/>`).join("") + `</sheets></workbook>` };
  yield { name: "xl/_rels/workbook.xml.rels", date, text: `<Relationships xmlns="${packageRelationships}">` +
    sheets.map(id => `<Relationship Id="rId${id}" Type="${officeRelationships}/worksheet" Target="worksheets/sheet${id}.xml"/>`).join("") + `</Relationships>` };
  for (const id of sheets) yield { name: `xl/worksheets/sheet${id}.xml`, date,
    chunks: sheetXml(rows, columns, (id - 1) * sheetDataLimit) };
}

export async function exportPublicationHistory(studio: Studio, query: PublicationHistoryExportQuery): Promise<PublicationHistoryExport> {
  const repo = studio.repo;
  const { scope = "filtered", ...filters } = query;
  const { rows, today } = await readPublicationHistoryForExport(studio, scope === "all" ? {} : filters);
  if (studio.closing || studio.repo !== repo) throw Error("WORKSPACE_CHANGED");
  const chunks: Buffer[] = [];
  const output = new Writable({ write(chunk: Buffer, _encoding, done) { chunks.push(chunk); done(); } });
  await writeCheckedZip(output, () => workbookEntries(rows, columnsFor(query), studio.now()), "PUBLICATION_HISTORY_EXPORT_INVALID");
  if (studio.closing || studio.repo !== repo) throw Error("WORKSPACE_CHANGED");
  return { fileName: `歌曲上传记录-${today}.xlsx`, rowCount: rows.length, contentsBase64: Buffer.concat(chunks).toString("base64") };
}
