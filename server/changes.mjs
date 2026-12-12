// Общая для браузера и сервера операция. Обычный replace разбивает фразу
// на слова. Используем его только для расчёта позиций в текущей редакции.
export function proposeChange(editor, {target, original, text, insert = false, revision}) {
  const {doc} = editor.state;
  const preview = editor.doc.replace({target, text}, {dryRun: true, changeMode: 'tracked', expectedRevision: revision});
  const range = preview?.resolution?.range;
  if (!preview?.success || !range || editor.state.doc !== doc ||
      doc.textBetween(range.from, range.to, '\n', '\uFFFC') !== original) {
    throw new Error('Не удалось подтвердить точный текст. Обновите документ и сверьте фрагмент.');
  }
  const from = insert ? range.to : range.from;
  const to = range.to;
  // У соседних фрагментов одного абзаца могут быть разные стили и w:r.
  if (target.start.blockId !== target.end.blockId || /[\r\n]/u.test(text)) {
    throw new Error('Для единой правки выберите текст в одном абзаце.');
  }
  if (doc.textBetween(from, to) === text) throw new Error('Текст не изменился.');
  // Не объединяем чужую незавершённую правку с предложением агента.
  let conflict = false;
  doc.nodesBetween(from, to, node => {
    if (node.isInline && ((!node.isText && node.type.name !== 'run') ||
        node.marks.some(mark => mark.type.name.startsWith('track')))) conflict = true;
  });
  if (conflict) throw new Error('Фрагмент содержит правку или объект. Сверьте его вручную.');
  if (!editor.commands.insertTrackedChange({from, to, text})) throw new Error('Не удалось внести единую правку.');
}

// SuperDoc помечает и служебную карточку правки, и настоящий комментарий
// на ней признаком trackedChange. У комментария есть собственный диапазон.
export function isDiscussion(item) {
  return !item.trackedChange || Boolean(item.target || item.parentCommentId);
}
