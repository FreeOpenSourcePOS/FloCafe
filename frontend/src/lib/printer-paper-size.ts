/** Rules tying the printer form's paper size, printer type and characters per line together. */
import { normalizePrinterWidthValue } from './printer/paper-width';

export type PaperRoll = 58 | 80;

export const IMPACT_PROFILE_ID = 'escpos-impact-76';
export const EPSON_PROFILE_ID = 'epson-tm-series';
export const XPRINTER_PROFILE_ID = 'xprinter-xp-v320m-v330m';
const GENERIC_58_PROFILE_ID = 'generic-escpos-58';
const GENERIC_80_PROFILE_ID = 'generic-escpos-80';

/** The one "Generic thermal" option; the stored id is picked from the paper size. */
export const GENERIC_TYPE = 'generic';

export const SHIPPED_PROFILE_IDS: ReadonlySet<string> = new Set([
  IMPACT_PROFILE_ID,
  EPSON_PROFILE_ID,
  XPRINTER_PROFILE_ID,
  GENERIC_80_PROFILE_ID,
  GENERIC_58_PROFILE_ID,
]);

export const COLUMN_CHOICES = [32, 36, 40, 42, 44, 48] as const;

export type PaperFields = { profile_id: string; paper_width: string };

export type PaperChoice = {
  sizeChosen: boolean;
  columnsChosen: boolean;
  /** Size to return to after the impact type, which forces 32 columns on a new printer. */
  rollBeforeImpact: PaperRoll | null;
};

export const initialPaperChoice: PaperChoice = {
  sizeChosen: false,
  columnsChosen: false,
  rollBeforeImpact: null,
};

type Result = { fields: PaperFields; choice: PaperChoice };

export const columnsOf = (paperWidth: string): number =>
  Number(normalizePrinterWidthValue(paperWidth).slice('cols-'.length));

export const paperRollOf = (paperWidth: string): PaperRoll =>
  columnsOf(paperWidth) <= 36 ? 58 : 80;

export const typeOptionOf = (profileId: string): string =>
  profileId === GENERIC_58_PROFILE_ID || profileId === GENERIC_80_PROFILE_ID
    ? GENERIC_TYPE
    : profileId;

const genericIdFor = (roll: PaperRoll): string =>
  roll === 58 ? GENERIC_58_PROFILE_ID : GENERIC_80_PROFILE_ID;

/** An impact printer fits 32 characters; a wider saved width is kept, so the form points it out. */
export const impactWidthTooWide = (fields: PaperFields): boolean =>
  fields.profile_id === IMPACT_PROFILE_ID && columnsOf(fields.paper_width) > 32;

/** A generic id follows the paper size; every other id is left alone. */
const profileForRoll = (profileId: string, roll: PaperRoll): string =>
  typeOptionOf(profileId) === GENERIC_TYPE ? genericIdFor(roll) : profileId;

const defaultWidth = (profileId: string, roll: PaperRoll): string => {
  if (roll === 58) return 'cols-32';
  return profileId === EPSON_PROFILE_ID || profileId === XPRINTER_PROFILE_ID
    ? 'cols-48'
    : 'cols-42';
};

/** A saved printer keeps its paper width; a new one follows the size unless columns were chosen. */
export function chooseType(
  fields: PaperFields,
  choice: PaperChoice,
  option: string,
  isNew: boolean,
): Result {
  const current = paperRollOf(fields.paper_width);
  const roll =
    isNew && fields.profile_id === IMPACT_PROFILE_ID
      ? (choice.rollBeforeImpact ?? current)
      : current;
  const profileId = option === GENERIC_TYPE ? genericIdFor(roll) : option;
  if (!isNew) return { fields: { ...fields, profile_id: profileId }, choice };
  if (profileId === IMPACT_PROFILE_ID) {
    return {
      fields: { profile_id: profileId, paper_width: 'cols-32' },
      choice: { ...choice, columnsChosen: false, rollBeforeImpact: roll },
    };
  }
  return {
    fields: {
      profile_id: profileId,
      paper_width: choice.columnsChosen ? fields.paper_width : defaultWidth(profileId, roll),
    },
    choice,
  };
}

export function chooseRoll(fields: PaperFields, choice: PaperChoice, roll: PaperRoll): Result {
  // Pressing the size already shown must not reset hand-picked or saved columns.
  if (paperRollOf(fields.paper_width) === roll) {
    return { fields, choice: { ...choice, sizeChosen: true } };
  }
  const profileId = profileForRoll(fields.profile_id, roll);
  return {
    fields: {
      profile_id: profileId,
      paper_width: defaultWidth(profileId, roll),
    },
    choice: { ...choice, sizeChosen: true, columnsChosen: false },
  };
}

export function chooseColumns(
  fields: PaperFields,
  choice: PaperChoice,
  paperWidth: string,
): Result {
  return {
    fields: {
      profile_id: profileForRoll(fields.profile_id, paperRollOf(paperWidth)),
      paper_width: paperWidth,
    },
    choice: { ...choice, columnsChosen: true },
  };
}

/** A new auto-detect printer with nothing chosen leaves the width to the server. */
export const sendsPaperWidth = (
  fields: PaperFields,
  choice: PaperChoice,
  isNew: boolean,
): boolean => !isNew || choice.sizeChosen || choice.columnsChosen || Boolean(fields.profile_id);
