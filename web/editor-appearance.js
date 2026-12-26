// Один цвет связывает курсор соавтора, его правки и подписи в панели.
const authorPalette = [
  '#865c2a', '#884582', '#22766d', '#a14a36', '#6450a5', '#376b88',
  '#355da5', '#52713c', '#9c3d63', '#316eae', '#71578d',
];
const text = value => typeof value === 'string' ? value.trim() : '';

export function authorColor({name, email} = {}) {
  // В DOCX имя автора сохраняется даже там, где адрес почты отсутствует.
  const identity = (text(name) || text(email)).normalize('NFKC').replace(/\s+/gu, ' ').toLowerCase();
  if (!identity) return '#5b6575';
  let hash = 2166136261;
  for (const character of identity) hash = Math.imul(hash ^ character.codePointAt(0), 16777619);
  return authorPalette[(hash >>> 0) % authorPalette.length];
}

export function cursorName({name}) {
  return text(name).split(/\s+/u).slice(0, 2).join(' ') || 'Соавтор';
}

// Контуры в масштабе панели портала. Действия, подписи и состояния кнопок
// остаются в штатной панели SuperDoc.
const shapes = {
  undo: 'M6.5 4 3.5 7l3 3m-3-3H12a4 4 0 0 1 0 8H8',
  redo: 'M13.5 4 16.5 7l-3 3m3-3H8a4 4 0 0 0 0 8h4',
  trackChangesAccept: 'M6 3.5H4.5a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-11a1 1 0 0 0-1-1H14M7.5 3.5h5m-6 7 2.2 2.2 4.8-4.8',
  trackChangesReject: 'M6 3.5H4.5a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-11a1 1 0 0 0-1-1H14M7.5 3.5h5m-5 5 5 5m0-5-5 5',
  bold: 'M6 16V4h4.5a3 3 0 0 1 0 6H6m4.5 0h1a3 3 0 0 1 0 6H6',
  italic: 'M9 4h6M5 16h6m-4 0 6-12',
  underline: 'M5.5 4v5a4.5 4.5 0 0 0 9 0V4M5 16h10',
  strikethrough: 'M5 10h10m-1.6-4.1C12.3 4.7 11 4 9.5 4c-2 0-3.5 1-3.5 2.5m7.9 6.8c0 1.6-1.6 2.7-3.9 2.7-1.7 0-3.2-.6-4.3-1.9',
  color: 'M5.5 13.5 9.3 4h1.4l3.8 9.5m-7.9-2.8h6.8M4 17h12',
  highlight: 'm6 11 7.5-7.5 3 3L9 14H6zm1 3-2.5 2.5M4 17h12',
  link: 'M8 12l4-4M7.5 6.5 10 4a3.5 3.5 0 0 1 5 5l-2.5 2.5m0 2L10 16a3.5 3.5 0 0 1-5-5l2.5-2.5',
  image: 'M4.5 3.5h11a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1ZM6 7h.01m-2.5 6 3.2-3.2 2.2 2.2 3.1-3.1 4.5 4.4',
  table: 'M4 4h12v12H4zm0 4h12M4 12h12M8 4v12m4-12v12',
  tableActions: 'M3.5 4h13v12h-13zm6.5 0v12m-6.5-8h13',
  alignLeft: 'M4 5h12M4 8.5h8M4 12h12M4 15.5h8',
  alignCenter: 'M4 5h12M6 8.5h8M4 12h12m-10 3.5h8',
  alignRight: 'M4 5h12m-8 3.5h8M4 12h12m-8 3.5h8',
  alignJustify: 'M4 5h12M4 8.5h12M4 12h12M4 15.5h12',
  bulletList: 'M4 5h.02M4 10h.02M4 15h.02M8 5h8M8 10h8m-8 5h8',
  numberedList: 'M4 3.5h1.5V8M4 8h3m-3 3.5c2-1.5 3.7.5 1.6 2L4 15h3m2-9h7m-7 7h7',
  indentLeft: 'M4 4h12m-6 4h6m-6 4h6M4 16h12m-9-8-2 2 2 2',
  indentRight: 'M4 4h12m-6 4h6m-6 4h6M4 16h12M5 8l2 2-2 2',
  lineHeight: 'M5.5 4v12m-2-10 2-2 2 2m-4 8 2 2 2-2m3-9h5m-5 5h5m-5 5h5',
  clearFormatting: 'M4 5h11m-5.5 0v9m-2 2h3m2-4 4 4m0-4-4 4',
  overflow: 'M10 4.5h.01M10 10h.01M10 15.5h.01',
  dropdownCaretDown: 'm6 8 4 4 4-4',
  dropdownCaretUp: 'm6 12 4-4 4 4',
};

const outline = path => `<svg xmlns="http://www.w3.org/2000/svg" class="pir-doc-icon" viewBox="0 0 20 20" fill="none" stroke="currentColor"
  stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="${path}"/></svg>`;

export const toolbarIcons = Object.fromEntries(Object.entries(shapes).map(([id, path]) => [id, outline(path)]));
toolbarIcons.bulletListDisc = toolbarIcons.bulletList;
toolbarIcons.numberedListDecimal = toolbarIcons.numberedList;
