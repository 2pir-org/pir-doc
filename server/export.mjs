// Одинаковая обработка снимков SDK и выгрузок из браузера. Работаем только с
// копией DOCX. В комнате разрешённые обсуждения остаются в истории.
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const word14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const word15 = 'http://schemas.microsoft.com/office/word/2012/wordml';
const comments = 'word/comments.xml';
const extended = 'word/commentsExtended.xml';
const entries = (root, name, ns = word) => Array.from(root.getElementsByTagNameNS(ns, name));
const remove = node => node.parentNode.removeChild(node);
const xml = new XMLSerializer();
const parse = data => new DOMParser({onError(level, message) {
  if (level !== 'warning') throw new Error(message);
}}).parseFromString(strFromU8(data), 'application/xml');

// SDK иногда записывает в w:t HTML абзаца как обычный текст.
function normalizeText(comment) {
  for (const text of entries(comment, 't')) {
    if (!/^<p>[\s\S]*<\/p>$/.test(text.textContent)) continue;
    const body = new DOMParser().parseFromString('<html><body>' + text.textContent + '</body></html>', 'text/html');
    text.textContent = Array.from(body.getElementsByTagName('p'), p => p.textContent).join('\n');
  }
}

export function exportComments(bytes) {
  let total = 0;
  const files = unzipSync(bytes, {filter: file => {
    total += file.originalSize;
    if (total > 512 * 1024 * 1024) throw new Error('Слишком большой объём содержимого DOCX.');
    return true;
  }});
  if (!files[comments]) return bytes;
  const save = (path, doc) => { files[path] = strToU8(xml.serializeToString(doc)); };
  const threads = parse(files[comments]);
  const extra = files[extended] && parse(files[extended]);
  const info = new Map((extra ? entries(extra, 'commentEx', word15) : [])
    .map(node => [node.getAttributeNS(word15, 'paraId'), node]));
  const stories = new Map();
  const anchors = new Set();
  for (const name of Object.keys(files)) {
    if (!/^word\/(?:document|footnotes|endnotes|header\d+|footer\d+)\.xml$/.test(name)) continue;
    const story = parse(files[name]);
    stories.set(name, story);
    for (const ref of entries(story, 'commentReference')) anchors.add(ref.getAttributeNS(word, 'id'));
  }
  const rows = entries(threads, 'comment').map(node => {
    const para = entries(node, 'p').at(-1)?.getAttributeNS(word14, 'paraId');
    const meta = info.get(para);
    return {node, para, id:node.getAttributeNS(word, 'id'), parent:meta?.getAttributeNS(word15, 'paraIdParent'),
      done:['1','true','on'].includes(meta?.getAttributeNS(word15, 'done'))};
  });
  // У ответа обычно нет собственной привязки. Оставляем его только с живым корнем.
  const byPara = new Map(rows.filter(row => row.para).map(row => [row.para, row]));
  function active(row, seen = new Set()) {
    if (!row || row.done || seen.has(row)) return false;
    seen.add(row);
    return row.parent ? active(byPara.get(row.parent), seen) : anchors.has(row.id);
  }
  const retained = new Set(), paragraphs = new Set();
  for (const row of rows) {
    if (!active(row)) { remove(row.node); continue; }
    retained.add(row.id);
    paragraphs.add(row.para);
    normalizeText(row.node);
  }
  for (const [name, story] of stories) {
    let changed = false;
    for (const tag of ['commentRangeStart', 'commentRangeEnd', 'commentReference']) {
      for (const ref of entries(story, tag)) {
        if (retained.has(ref.getAttributeNS(word, 'id'))) continue;
        remove(ref);
        changed = true;
      }
    }
    if (changed) save(name, story);
  }
  if (retained.size) {
    save(comments, threads);
    if (extra) {
      for (const [id, node] of info) if (!paragraphs.has(id)) remove(node);
      save(extended, extra);
    }
  } else {
    const removed = new Set(Object.keys(files).filter(name => /^word\/(?:comments(?:Extended|Ids|Extensible)?|people)\.xml$/.test(name)));
    for (const name of removed) {
      delete files[name];
      delete files['word/_rels/' + name.slice(5) + '.rels'];
    }
    for (const path of ['[Content_Types].xml', 'word/_rels/document.xml.rels']) {
      const doc = parse(files[path]);
      for (const child of Array.from(doc.documentElement.childNodes)) {
        if (child.nodeType !== 1) continue;
        const target = child.getAttribute('PartName') || child.getAttribute('Target');
        if (target && removed.has(target.startsWith('/') ? target.slice(1) : 'word/' + target)) remove(child);
      }
      save(path, doc);
    }
  }
  return zipSync(files, {level: 4});
}
