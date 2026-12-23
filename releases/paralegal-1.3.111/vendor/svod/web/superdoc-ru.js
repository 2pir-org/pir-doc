// Русская редакция интерфейса SuperDoc 1.47.6 для πR Doc.
// Только сборочные модули UI. Документ, ввод пользователя, коды команд,
// названия стилей в OOXML и содержимое node_modules остаются неизменными.
import {createHash} from 'node:crypto';
import {basename} from 'node:path';

const sources = {
  'src-CQEXB2cH.es.js': '19633891f2bbbffa204d25b6a1aad41c52f4ac3a5e8bcc6dc3452b2ac0b343f0',
  'create-theme-vtO5EGpD.es.js': '45a0371647a7dc63c5cafac31b662d27108b9fd07059e62fb6b58c932e5b3e80',
};

const labels = {
  '(disabled)': '(недоступно)', 'Document section': 'Раздел документа',
  'Footnote reference': 'Ссылка на сноску', 'Endnote reference': 'Ссылка на концевую сноску',
  'Field annotation': 'Примечание к полю', 'Invalid link - not clickable': 'Ссылка недействительна',
  'Main content area, start typing to enter text.': 'Основной текст документа. Начните вводить текст.',
  'Document content area': 'Содержимое документа', '[Document not available]': '[Документ недоступен]',
  'Data truncated for display': 'Показана только часть данных', 'Reload layout': 'Обновить разметку',
  'Layout engine hit an error. Your document is safe — try reloading layout.': 'Не удалось отобразить документ. Обновите разметку.',
  'Unable to load the file. Please verify the .docx is valid.': 'Не удалось загрузить файл. Проверьте формат DOCX.',
  'Page anchor': 'Якорь на странице', 'Link details': 'Сведения о ссылке',
  'Edit link': 'Изменить ссылку', 'Add link': 'Добавить ссылку', ' Remove ': ' Удалить ',
  ' None ': ' Нет ', 'Custom colors': 'Свои цвета', 'Searching:': 'Поиск',
  'No matching commands': 'Команды не найдены',
  'AI loader node': 'Ожидание ответа ИИ', 'Structured content node': 'Структурированное содержимое',
  'Structured content block node': 'Блок структурированного содержимого',
  'Structured content block': 'Блок структурированного содержимого',
  'Structured document part block': 'Структурированный раздел документа', 'Document node': 'Документ',
  'Comment range start node': 'Начало комментария', 'Comment range end node': 'Конец комментария',
  'Comment reference node': 'Ссылка на комментарий', 'Hard break node': 'Разрыв строки',
  'Table node': 'Таблица', 'Table head node': 'Заголовок таблицы',
  'Table row node': 'Строка таблицы', 'Table cell node': 'Ячейка таблицы',
  'Field annotation node': 'Примечание к полю', 'Image node': 'Изображение',
  'Bookmark start node': 'Начало закладки', 'Bookmark end node': 'Конец закладки',
  'Smart tag': 'Смарт-тег', 'Mention node': 'Упоминание', 'Page number node': 'Номер страницы',
  'Total page count node': 'Всего страниц', 'Section page count node': 'Страниц в разделе',
  'Page reference node': 'Ссылка на страницу', 'Shape container node': 'Фигура',
  'Shape textbox node': 'Текстовое поле фигуры', 'Table of Contents': 'Оглавление',
  'Index': 'Предметный указатель', 'Index entry': 'Элемент указателя',
  'Table of contents entry': 'Элемент оглавления', 'Cross-reference': 'Перекрёстная ссылка',
  'Sequence field': 'Поле нумерации', 'Document statistic field': 'Статистика документа',
  'Citation': 'Цитата', 'Authority entry': 'Ссылка на источник',
  'Bold': 'Полужирный', 'Font family': 'Шрифт', 'Font size': 'Размер шрифта',
  'AI text generation': 'Генерация текста', 'Italic': 'Курсив', 'Underline': 'Подчёркивание',
  'Highlight': 'Выделение цветом', 'Highlight color': 'Цвет выделения', 'Strikethrough': 'Зачёркивание',
  'Color': 'Цвет', 'Text color': 'Цвет текста', 'Search': 'Поиск', 'Link': 'Ссылка',
  'Link dropdown': 'Меню ссылки', 'Image': 'Изображение', 'Table of contents': 'Оглавление',
  'Table': 'Таблица', 'Insert table': 'Вставить таблицу', 'Table options': 'Параметры таблицы',
  'Table actions': 'Действия с таблицей', 'Insert row above': 'Вставить строку выше',
  'Insert row below': 'Вставить строку ниже', 'Insert column left': 'Вставить столбец слева',
  'Insert column right': 'Вставить столбец справа', 'Delete row': 'Удалить строку',
  'Delete column': 'Удалить столбец', 'Delete table': 'Удалить таблицу', 'Remove borders': 'Убрать границы',
  'Merge cells': 'Объединить ячейки', 'Split cell': 'Разделить ячейку', 'Fix tables': 'Исправить таблицы',
  'Alignment': 'Выравнивание', 'Bullet list': 'Маркированный список', 'Numbered list': 'Нумерованный список',
  'Left indent': 'Отступ слева', 'Right indent': 'Отступ справа', 'Left-to-right': 'Слева направо',
  'Right-to-left': 'Справа налево', 'Zoom': 'Масштаб', 'Undo': 'Отменить', 'Redo': 'Повторить',
  'Track Changes': 'Запись исправлений', 'Accept changes under selection': 'Принять выделенные правки',
  'Reject changes under selection': 'Отклонить выделенные правки', 'Toggle Show Original': 'Показать оригинал',
  'Toggle Show Final': 'Показать чистовик', 'Clear formatting': 'Очистить форматирование',
  'Format painter': 'Формат по образцу', 'Line height': 'Межстрочный интервал', 'Format text': 'Формат текста',
  'Show or hide ruler': 'Показать или скрыть линейку', 'Show or hide formatting marks': 'Непечатаемые знаки',
  'Insert page break': 'Вставить разрыв страницы', 'Editing': 'Редактирование', 'Suggesting': 'Предложения',
  'Viewing': 'Чтение', 'Edit document directly': 'Редактировать документ',
  'Edits become suggestions': 'Предлагать изменения', 'View clean version of document only': 'Читать чистовик',
  'Linked styles': 'Связанные стили', 'Insert text': 'Вставить текст', 'Replace text': 'Заменить текст',
  'Insert link': 'Вставить ссылку', 'Edit table': 'Изменить таблицу', 'Cut': 'Вырезать',
  'Copy': 'Копировать', 'Paste': 'Вставить', 'Remove section': 'Удалить раздел', 'Create section': 'Создать раздел',
  'Accept change': 'Принять правку', 'Reject change': 'Отклонить правку', 'Cell background': 'Заливка ячейки',
  'Update table of contents': 'Обновить оглавление', 'Restart numbering': 'Начать нумерацию заново',
  'Continue numbering': 'Продолжить нумерацию', 'Decrease indent': 'Уменьшить отступ', 'Increase indent': 'Увеличить отступ',
  'Add row before': 'Добавить строку выше', 'Add row after': 'Добавить строку ниже',
  'Add column before': 'Добавить столбец слева', 'Add column after': 'Добавить столбец справа',
  'Delete cell and table borders': 'Убрать границы ячеек и таблицы', 'Split cells': 'Разделить ячейки',
  'Align left': 'По левому краю', 'Align center': 'По центру', 'Align right': 'По правому краю',
  'Justify': 'По ширине', 'Opaque circle': 'Круг', 'Outline circle': 'Окружность', 'Opaque square': 'Квадрат',
  'Text align': 'Выравнивание текста', 'Overflow items': 'Ещё', 'Accept tracked changes': 'Принять правки',
  'Reject tracked changes': 'Отклонить правки', 'Copy formatting': 'Копировать формат',
  'Document mode': 'Режим работы', 'Ruler': 'Линейка', 'Formatting marks': 'Непечатаемые знаки',
  'Toolbar separator': 'Разделитель', 'Toolbar': 'Инструменты', 'Text': 'Текст',
  'Type or paste a link': 'Введите или вставьте ссылку', 'Clear color selection': 'Сбросить цвет',
  'Type search string': 'Текст для поиска', 'Ignore': 'Пропустить', 'AI': 'ИИ',
  'Add a comment': 'Добавьте комментарий', 'Internal': 'Внутренний', 'External': 'Внешний',
  'Edit': 'Изменить', 'Delete': 'Удалить', 'Cancel': 'Отмена', 'Resolved': 'Закрыто',
  'Rejected': 'Отклонено', 'Accepted': 'Принято', 'IMPORTED': 'ИМПОРТ',
  ' Comment ': ' Комментировать ', 'Added hyperlink ': 'Добавлена ссылка ',
  'Changed hyperlink to ': 'Ссылка изменена на ', 'Added new line': 'Добавлена строка',
  'Added table': 'Добавлена таблица', 'Deleted table': 'Удалена таблица', 'Format: ': 'Форматирование ',
  'Replaced ': 'Замена ', ' with ': ' на ', 'Deleted ': 'Удалено ', 'Added ': 'Добавлено ',
  ' Show more ': ' Показать полностью ', ' Show less ': ' Свернуть ', ' Update ': ' Сохранить ',
  'Reply or add others with @': 'Ответьте или упомяните коллегу через @', ' Reply ': ' Ответить ',
  'Find': 'Найти', 'Find text': 'Найти текст', 'Replace': 'Заменить', 'No results': 'Совпадений нет',
  'Previous match (Shift+Enter)': 'Предыдущее (Shift+Enter)', 'Previous match': 'Предыдущее совпадение',
  'Next match (Enter)': 'Следующее (Enter)', 'Next match': 'Следующее совпадение',
  'Close (Escape)': 'Закрыть (Escape)', 'Close find and replace': 'Закрыть поиск и замену',
  'All': 'Все', 'Toggle replace': 'Показать или скрыть замену', 'Match case': 'Учитывать регистр',
  'Ignore diacritics': 'Без учёта диакритики', 'Password Required': 'Нужен пароль',
  'Incorrect Password': 'Неверный пароль', 'Enter password': 'Введите пароль', 'Document password': 'Пароль документа',
  'This document is password protected. Enter the password to open it.': 'Введите пароль, чтобы открыть документ.',
  'Open': 'Открыть', 'Decrypting…': 'Расшифровка…', 'Incorrect password. Please try again.': 'Неверный пароль. Повторите ввод.',
  'Timed out while decrypting. Please try again.': 'Время расшифровки истекло. Повторите попытку.',
  'Unable to decrypt this document.': 'Не удалось расшифровать документ.',
};

function translate(source) {
  return source.replace(/"([^"\\\n]*)"/gu, (raw, value) =>
    Object.hasOwn(labels, value) ? JSON.stringify(labels[value]) : raw);
}

// Подписи с переменными. Меняем только слова вокруг значения, сохраняя адрес ссылки и подписи из DOCX.
export function styleLabel(name) {
  const title = String(name ?? '').trim().toLowerCase();
  const heading = /^(?:heading|heading level)\s*([1-9])$/u.exec(title);
  if (heading) return 'Заголовок ' + heading[1];
  const toc = /^toc\s*([1-9])$/u.exec(title);
  if (toc) return 'Оглавление ' + toc[1];
  const names = {normal: 'Обычный', title: 'Название', subtitle: 'Подзаголовок',
    'no spacing': 'Без интервала', 'body text': 'Основной текст', 'list paragraph': 'Абзац списка',
    'list bullet': 'Маркированный список', 'list number': 'Нумерованный список',
    'footnote text': 'Текст сноски', 'endnote text': 'Текст концевой сноски', caption: 'Подпись',
    header: 'Верхний колонтитул', footer: 'Нижний колонтитул', quote: 'Цитата', 'intense quote': 'Выделенная цитата',
    'toc heading': 'Заголовок оглавления', emphasis: 'Выделение', strong: 'Сильное выделение'};
  return Object.hasOwn(names, title) ? names[title] : name;
}

function dynamicLabels(code) {
  return code
    .replace('"Go to " + toDisplayString(rawUrl.value', '"Перейти к закладке " + toDisplayString(rawUrl.value')
    .replace('`${textContent$1.trim()} - external link`', '`${textContent$1.trim()} — внешняя ссылка`')
    .replace('`${textContent$1.trim()} (opens in new tab)`', '`${textContent$1.trim()} (в новой вкладке)`')
    .replace('`Linked style - ${style.id}`', '`Связанный стиль — ${style.id}`')
    .replace(/"aria-label": `(\$\{[^}]+\}) options`/gu, '"aria-label": `Параметры $1`')
    .replace('`${type} content area. Double click to start typing.`',
      '`${type === "header" ? "Верхний" : "Нижний"} колонтитул. Для ввода текста нажмите дважды.`')
    .replace('`Double-click to edit ${region.kind === "header" ? "header" : "footer"}`',
      '`Дважды нажмите, чтобы изменить ${region.kind === "header" ? "верхний" : "нижний"} колонтитул`')
    .replace('`Editing ${title} (${variant}) ${page} – Press Esc to return`',
      '`${title === "Header" ? "Верхний" : "Нижний"} колонтитул (${({default:"основной",first:"первая страница",even:"чётные страницы",odd:"нечётные страницы"})[variant] ?? variant}) ${page.replace("Page ", "на стр. ")}. Для возврата нажмите Esc`');
}

function localize(source, name) {
  if (name.startsWith('src-')) {
    const translated = dynamicLabels(source)
      .replace('toDisplayString(style.definition.attrs.name)', 'toDisplayString(pirStyleLabel(style.definition.attrs.name))')
      .replace('? selectedStyle.definition.attrs.name :', '? pirStyleLabel(selectedStyle.definition.attrs.name) :');
    return ('const pirStyleLabel = ' + styleLabel.toString() + ';\n' + translated).replaceAll('"Type something..."', '"Введите текст…"')
      .replace(/(?:setAttribute\("aria-label", |\.textContent = |FILE_LOAD_ERROR_MESSAGE = )"[^"\n]+"/gu, translate)
      .replace('textContent = this.node.attrs.alias || "Structured content"', 'textContent = this.node.attrs.alias || "Структурированное содержимое"')
      .replace('textSpan.textContent = title || "Document section"', 'textSpan.textContent = title || "Раздел документа"')
      .replace('run.variant === "signature" ? "Signature" : ""', 'run.variant === "signature" ? "Подпись" : ""')
      .replace(/const (?:toolbarTexts|TEXTS) = \{[^}]+\};/gu, translate)
      // Переводим только подписи Vue. Например, None ещё обозначает тип обтекания в файле.
      .replace(/(?:createTextVNode\(|createElement(?:VNode|Block)\("(?:div|span)", (?:_hoisted_[\w$]+|\{ class: "[^"]+" \}), )"[^"\n]+"/gu, translate)
      .replace(/(?:ariaLabel|"aria-label"|placeholder|label): "[^"\n]+"/gu,
        label => label.replace(/"([^"]+)"$/u, translate))
      .replaceAll('}, " Apply ",', '}, " Применить ",').replaceAll('}, "Apply")', '}, "Применить")');
  }
  return source.replace('popup.document.body.innerText = "downloading..."', 'popup.document.body.innerText = "Загрузка…"')
    .replace(/function formatDate\(timestamp\) \{[\s\S]*?\n\}/u,
    'function formatDate(timestamp) { return new Date(timestamp).toLocaleString("ru-RU", {day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"}); }')
    .replace(/var DEFAULT_TEXTS(?:\$1)? = \{[^}]+\};/gu, translate)
    .replace(/label: "(?:Internal|External)"/gu, translate)
    .replace(/const PERMISSIONS = [\s\S]*?(?=var CommentsLayer_default)/u, translate)
    .replace('toDisplayString(collapsedReplyCount.value) + " more " + toDisplayString(collapsedReplyCount.value === 1 ? "reply" : "replies")',
      '"Ещё ответов — " + toDisplayString(collapsedReplyCount.value)');
}

export function superdocRu() {
  const pending = new Set(Object.keys(sources));
  return {
    name: 'pir-doc-superdoc-ru',
    enforce: 'pre',
    transform(code, id) {
      const file = basename(id);
      if (!id.includes('/superdoc/dist/chunks/') || !Object.hasOwn(sources, file)) return;
      if (createHash('sha256').update(code).digest('hex') !== sources[file]) {
        this.error('Изменился исходный модуль SuperDoc. Сверьте перевод ' + file);
      }
      pending.delete(file);
      return localize(code, file);
    },
    buildEnd(error) {
      if (!error && pending.size) this.error('Не применён перевод SuperDoc для ' + [...pending].join(', '));
    },
  };
}
