/** Cuts a long reply at whole records, so an agent can ask for the rest. */
type Page = { offset: number; returned: number; total: number; next_offset: number | null };

const size = (value: unknown): number => Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8');

function longestList(
  reply: unknown,
): { list: unknown[]; put: (list: unknown[]) => unknown } | null {
  if (Array.isArray(reply)) return { list: reply, put: (list) => ({ items: list }) };
  if (!reply || typeof reply !== 'object') return null;
  const lists = Object.entries(reply).filter((entry): entry is [string, unknown[]] =>
    Array.isArray(entry[1]),
  );
  const [name, list] = lists.sort((a, b) => size(b[1]) - size(a[1]))[0] ?? [];
  return name && list ? { list, put: (part) => ({ ...reply, [name]: part }) } : null;
}

export function pageReply(
  reply: unknown,
  offset: number,
  maxBytes: number,
): { data: unknown; page?: Page } {
  const found = longestList(reply);
  if (!found || (offset === 0 && size(reply) <= maxBytes)) return { data: reply };
  const { list, put } = found;
  let room = maxBytes - size(put([]));
  let end = offset;
  while (end < list.length) {
    room -= size(list[end]) + 1;
    if (room < 0) break;
    end += 1;
  }
  return {
    data: put(list.slice(offset, end)),
    page: {
      offset,
      returned: Math.max(0, end - offset),
      total: list.length,
      next_offset: end < list.length && end > offset ? end : null,
    },
  };
}
