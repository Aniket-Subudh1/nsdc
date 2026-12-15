import type { Workbook, Worksheet } from "exceljs";

import {
  CANDIDATE_GENDER_OPTIONS,
  CANDIDATE_NAME_PREFIX_OPTIONS,
} from "@/lib/candidate-field-options";
import {
  CANDIDATE_IMPORT_TEMPLATE_HEADERS,
  type CandidateImportTemplateOptions,
} from "@/lib/candidate-import-template-workbook";
import {
  CANDIDATE_STATE_DISTRICT_MAP,
  CANDIDATE_STATE_OPTIONS,
} from "@/lib/candidate-location-options";
import {
  addListValidation,
  buildInlineListFormula,
  MAX_TEMPLATE_DATA_ROW,
  sanitizeExcelDefinedName,
  writeListColumn,
} from "@/lib/spreadsheet/excel-template";

const FIRST_STATE_DISTRICT_COLUMN = 7;
const PROGRAM_DEFINED_NAME = "CandidatePrograms";
const MAX_INLINE_LIST_LENGTH = 255;
export const CANDIDATE_DOB_EXCEL_FORMAT = "dd/mm/yyyy";

export type CandidateExcelRow = Partial<
  Record<(typeof CANDIDATE_IMPORT_TEMPLATE_HEADERS)[number], Date | string | null>
>;

function parseSlashDateToUtc(value: string) {
  const slashMatch = value.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!slashMatch) {
    return null;
  }

  const day = Number(slashMatch[1]);
  const month = Number(slashMatch[2]);
  const year = Number(slashMatch[3]);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    return null;
  }

  return parsed;
}

export type CandidateListSources = {
  centerSource: string | null;
  courseSource: string | null;
  genderSource: string | null;
  prefixSource: string | null;
  programSource: string | null;
  sectorCourseLookupSource: string | null;
  sectorSource: string | null;
  stateSource: string | null;
};

function mapCandidateExcelRowToArray(row: CandidateExcelRow) {
  return CANDIDATE_IMPORT_TEMPLATE_HEADERS.map((header) => {
    const value = row[header];
    if (value === null || value === undefined || value === "") {
      return null;
    }

    if (header === "DOB") {
      if (value instanceof Date) {
        return value;
      }

      return parseSlashDateToUtc(String(value)) ?? String(value);
    }

    return String(value);
  });
}

function applyDobColumnFormat(sheet: Worksheet) {
  const dobColumnIndex = CANDIDATE_IMPORT_TEMPLATE_HEADERS.indexOf("DOB") + 1;
  if (dobColumnIndex < 1) {
    return;
  }

  sheet.getColumn(dobColumnIndex).numFmt = CANDIDATE_DOB_EXCEL_FORMAT;
  for (let rowNumber = 2; rowNumber <= Math.max(sheet.rowCount, 2); rowNumber += 1) {
    sheet.getCell(rowNumber, dobColumnIndex).numFmt = CANDIDATE_DOB_EXCEL_FORMAT;
  }
}

export function setupCandidateListSources(
  workbook: Workbook,
  listsSheet: Worksheet,
  options: CandidateImportTemplateOptions,
): CandidateListSources {
  const prefixSource = writeListColumn(listsSheet, 1, [...CANDIDATE_NAME_PREFIX_OPTIONS]);
  const genderSource = writeListColumn(listsSheet, 2, [...CANDIDATE_GENDER_OPTIONS]);
  const programSource = writeListColumn(listsSheet, 3, options.programNames);
  const centerSource = writeListColumn(listsSheet, 4, options.centerNames);

  const sectorNames =
    options.sectorNames.length > 0
      ? options.sectorNames
      : Object.keys(options.coursesBySector ?? {}).sort((left, right) => left.localeCompare(right));
  const sectorSource = writeListColumn(listsSheet, 5, sectorNames);
  const stateSource = writeListColumn(listsSheet, 6, [...CANDIDATE_STATE_OPTIONS]);

  // Fallback flat course list when no sector mapping is available (written after state districts).
  let courseSource: string | null = null;

  if (programSource) {
    workbook.definedNames.add(programSource, PROGRAM_DEFINED_NAME);
  }

  const usedDefinedNames = new Set<string>([PROGRAM_DEFINED_NAME]);

  for (const [index, state] of CANDIDATE_STATE_OPTIONS.entries()) {
    const districts = [...CANDIDATE_STATE_DISTRICT_MAP[state]];
    if (districts.length === 0) {
      continue;
    }

    const column = FIRST_STATE_DISTRICT_COLUMN + index;
    const districtSource = writeListColumn(listsSheet, column, districts);
    if (!districtSource) {
      continue;
    }

    let definedName = sanitizeExcelDefinedName(state);
    let suffix = 1;

    while (usedDefinedNames.has(definedName)) {
      suffix += 1;
      definedName = `${sanitizeExcelDefinedName(state)}_${suffix}`;
    }

    usedDefinedNames.add(definedName);
    workbook.definedNames.add(districtSource, definedName);
  }

  const firstSectorCourseColumn = FIRST_STATE_DISTRICT_COLUMN + CANDIDATE_STATE_OPTIONS.length;
  const lookupEntries: Array<{ range: string; sectorName: string }> = [];
  let nextColumn = firstSectorCourseColumn;

  for (const sectorName of sectorNames) {
    const courses = options.coursesBySector?.[sectorName] ?? [];
    if (courses.length === 0) {
      continue;
    }

    const range = writeListColumn(listsSheet, nextColumn, courses);
    if (!range) {
      continue;
    }

    lookupEntries.push({ sectorName, range });
    nextColumn += 1;
  }

  if (lookupEntries.length === 0 && options.courseNames.length > 0) {
    courseSource = writeListColumn(listsSheet, nextColumn, options.courseNames);
    nextColumn += 1;
  }

  const lookupSectorColumn = nextColumn;
  const lookupRangeColumn = nextColumn + 1;

  for (const [index, entry] of lookupEntries.entries()) {
    listsSheet.getCell(index + 1, lookupSectorColumn).value = entry.sectorName;
    listsSheet.getCell(index + 1, lookupRangeColumn).value = entry.range;
  }

  const sectorCourseLookupSource =
    lookupEntries.length > 0
      ? `Lists!$${listsSheet.getColumn(lookupSectorColumn).letter}$1:$${listsSheet.getColumn(lookupRangeColumn).letter}$${lookupEntries.length}`
      : null;

  return {
    prefixSource,
    genderSource,
    programSource,
    centerSource,
    sectorSource,
    courseSource,
    sectorCourseLookupSource,
    stateSource,
  };
}

function applyCandidateSheetValidations(
  sheet: Worksheet,
  sources: CandidateListSources,
  programNames: string[],
  lastRow = MAX_TEMPLATE_DATA_ROW,
) {
  // Excel refuses to open a file whose inline list is too long, so a long list comes from the Lists sheet.
  const inlineProgramList = buildInlineListFormula(programNames);
  const programListFormula =
    inlineProgramList && inlineProgramList.length <= MAX_INLINE_LIST_LENGTH
      ? inlineProgramList
      : (sources.programSource ?? PROGRAM_DEFINED_NAME);

  addListValidation(sheet, `A2:A${lastRow}`, sources.prefixSource, { allowBlank: false });
  addListValidation(sheet, `C2:C${lastRow}`, sources.genderSource, { allowBlank: false });
  addListValidation(sheet, `L2:L${lastRow}`, programListFormula, { allowBlank: false });

  if (sources.centerSource) {
    addListValidation(sheet, `M2:M${lastRow}`, sources.centerSource, { allowBlank: false });
  }

  addLocationAndCourseValidations(sheet, sources, { state: "J", district: "K", sector: "N", course: "O" }, lastRow);
}

/** State and Sector dropdowns, with District and Course lists that follow the chosen State and Sector. */
export function addLocationAndCourseValidations(
  sheet: Worksheet,
  sources: CandidateListSources,
  columns: { course: string; district: string; sector: string; state: string },
  lastRow: number,
) {
  const { course, district, sector, state } = columns;

  if (sources.stateSource) {
    addListValidation(sheet, `${state}2:${state}${lastRow}`, sources.stateSource, { allowBlank: true });
  }

  if (CANDIDATE_STATE_OPTIONS.length > 0) {
    addListValidation(sheet, `${district}2:${district}${lastRow}`, `INDIRECT(SUBSTITUTE($${state}2," ","_"))`, {
      allowBlank: true,
    });
  }

  if (sources.sectorSource) {
    addListValidation(sheet, `${sector}2:${sector}${lastRow}`, sources.sectorSource, { allowBlank: true });
  }

  if (sources.sectorCourseLookupSource) {
    // Course stays inactive until Sector is chosen; then only that sector's courses appear.
    addListValidation(
      sheet,
      `${course}2:${course}${lastRow}`,
      `IF($${sector}2="","",INDIRECT(VLOOKUP($${sector}2,${sources.sectorCourseLookupSource},2,FALSE)))`,
      { allowBlank: true },
    );
  } else if (sources.courseSource) {
    addListValidation(sheet, `${course}2:${course}${lastRow}`, sources.courseSource, { allowBlank: true });
  }
}

export function buildCandidateExcelWorkbook(
  workbook: Workbook,
  options: CandidateImportTemplateOptions,
  dataRows: CandidateExcelRow[],
) {
  const sheet = workbook.addWorksheet("Candidates");
  const listsSheet = workbook.addWorksheet("Lists");
  listsSheet.state = "veryHidden";

  const sources = setupCandidateListSources(workbook, listsSheet, options);

  sheet.addRow([...CANDIDATE_IMPORT_TEMPLATE_HEADERS]);
  for (const row of dataRows) {
    sheet.addRow(mapCandidateExcelRowToArray(row));
  }

  applyCandidateSheetValidations(sheet, sources, options.programNames);
  applyDobColumnFormat(sheet);

  return workbook;
}
