import { getDatabase } from '../../../db';
import { suggestItemMappings } from '../../partners/mapping-suggestions';
import { parseIdArg, type ToolArgs } from './common';

/** Held partner items with ranked product matches; names and ids only. */
export function mappingCandidates(_ctx: unknown, args: ToolArgs) {
  const provider = parseIdArg(args.provider, 'provider');
  const { suggestions, truncated } = suggestItemMappings(getDatabase(), { provider });
  return {
    truncated,
    data: {
      items: suggestions,
      count: suggestions.length,
      note: 'Scores compare names only. A match is a suggestion for the user to review; items with no candidates need the user to choose on the Integrations screen.',
    },
  };
}
