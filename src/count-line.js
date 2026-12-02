// The site's one count line. Built pieces are split into founding pieces (in the
// repository but not desk tickets) and contributors' pieces (merged on the desk
// board). Open and ticket numbers come only from the desk's public board read at
// page load; without that read the line states what is built and nothing more.

export function boardAddress(project) {
  const url = new URL('https://loopfunder.com/api/desk');
  url.search = new URLSearchParams({action: 'board', project});
  return url.href;
}

export function parseBoard(data, project) {
  const items = data?.items;
  const slug = typeof data?.project === 'string' ? data.project : data?.project?.slug;
  if (slug !== project || !Array.isArray(items) || !items.length) return null;
  const tickets = new Set(), merged = new Set();
  let open = 0;
  for (const item of items) {
    if (typeof item?.item_id !== 'string' || !item.item_id) return null;
    tickets.add(item.item_id);
    if (item.state === 'merged') merged.add(item.item_id);
    if (item.state === 'open') open++;
  }
  const counted = n => Number.isSafeInteger(n) && n >= 0;
  return {
    tickets,
    merged,
    open: counted(data.counters?.open) ? data.counters.open : open,
    contributors: counted(data.counters?.merged) ? data.counters.merged : merged.size,
  };
}

export async function readBoard(project, signal) {
  const response = await fetch(boardAddress(project), {credentials: 'omit', cache: 'no-cache', signal});
  if (!response.ok) throw Error('Board unavailable');
  const board = parseBoard(await response.json(), project);
  if (!board) throw Error('Invalid board');
  return board;
}

// pieceIds: the ids of the pieces the site publishes. founders: the ids that are
// founding pieces, used only when the board could not be read.
export function countParts(pieceIds, board, founders) {
  const founding = pieceIds.filter(id => board ? !board.tickets.has(id) : founders.has(id)).length;
  if (!board) return {built: pieceIds.length, founding};
  return {
    built: founding + board.contributors,
    founding,
    contributors: board.contributors,
    open: board.open,
    tickets: board.tickets.size,
  };
}

// words: {built_one, built_many, item_one, item_many} from desk/words.json.
export function countLine(parts, words) {
  const built = `${parts.built} ${parts.built === 1 ? words.built_one : words.built_many} built`;
  if (parts.contributors === undefined) return `${built}, ${parts.founding} of them founding`;
  return `${built}: ${parts.founding} founding, ${parts.contributors} by contributors`
    + ` · ${parts.open} open of ${parts.tickets} ${parts.tickets === 1 ? words.item_one : words.item_many}`;
}

// A published piece shows as built only if it is a founding piece or the board
// says merged. Without the board, the published pieces stand as they are.
export function shownAsBuilt(id, board) {
  return !board || !board.tickets.has(id) || board.merged.has(id);
}
