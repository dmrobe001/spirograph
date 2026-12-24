// Drawings in localStorage: a small index with thumbnails, plus one entry each.
// GitHub Pages sites of one account share an origin, hence the prefix.

const PREFIX = 'spirograph:';
const read = (key, fallback) => {
  try { return JSON.parse(localStorage.getItem(PREFIX + key)) ?? fallback; } catch { return fallback; }
};
const write = (key, value) => localStorage.setItem(PREFIX + key, JSON.stringify(value));

export const list = () => read('index', []);
export const load = (id) => read(`doc:${id}`, null);
export const lastId = () => read('last', null);

/** Throws if the browser refuses, for example because storage is full. */
export function save(doc, thumb) {
  write(`doc:${doc.id}`, doc);
  const rest = list().filter((d) => d.id !== doc.id);
  write('index', [{ id: doc.id, updated: doc.updated, thumb }, ...rest]);
  write('last', doc.id);
}

export function remove(id) {
  localStorage.removeItem(PREFIX + `doc:${id}`);
  write('index', list().filter((d) => d.id !== id));
}
