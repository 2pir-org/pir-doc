// Прогон MCP πR Doc настоящим клиентом MCP SDK: список инструментов и рабочий цикл агента по документу.
//   node scripts/mcp-check.mjs <адрес /mcp> (токен в PIR_DOC_CHECK_TOKEN)
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const [base = 'http://127.0.0.1:8099'] = process.argv.slice(2);
const token = (process.env.PIR_DOC_CHECK_TOKEN ?? process.env.SVOD_CHECK_TOKEN);
if (!token) throw new Error('Задайте PIR_DOC_CHECK_TOKEN');
const transport = new StreamableHTTPClientTransport(new URL('/mcp', base), { requestInit: { headers: { Authorization: `Bearer ${token}` } } });
const client = new Client({ name: 'pir-doc-check', version: '1.0.0' });
await client.connect(transport);
const show = (label, result) => console.log(`${label}: ${result.isError ? 'ОШИБКА ' : ''}${result.content?.[0]?.text?.slice(0, 420) ?? JSON.stringify(result).slice(0, 200)}`);

const tools = await client.listTools();
console.log('инструменты:', tools.tools.map((t) => t.name).join(', '));

const documents = JSON.parse((await client.callTool({ name: 'list_documents', arguments: {} })).content[0].text);
console.log('документы агента:', documents.map((d) => `${d.title} (${d.id.slice(0, 8)})`).join('; ') || 'нет');
const id = documents[0]?.id;
if (!id) process.exit(0);
show('чужой документ', await client.callTool({ name: 'read_document', arguments: { document_id: '00000000-0000-4000-8000-000000000000' } }));
show('нет фрагмента', await client.callTool({ name: 'find_text', arguments: { document_id: id, text: 'такого текста нет' } }));
show('поиск', await client.callTool({ name: 'find_text', arguments: { document_id: id, text: '10 (десяти) рабочих дней' } }));
show('замена-предложение', await client.callTool({ name: 'suggest_replacement', arguments: { document_id: id, find: '10 (десяти) рабочих дней', replace: '30 (тридцать) календарных дней', comment: 'Для этой категории товара срок поставки по шаблону организации — 30 календарных дней.' } }));
show('вставка-предложение', await client.callTool({ name: 'suggest_insertion', arguments: { document_id: id, after: 'Споры, возникающие из настоящего договора, подлежат рассмотрению в', text: ' (после соблюдения досудебного порядка)', comment: 'Правилами организации предусмотрен обязательный досудебный порядок.' } }));
const comment = JSON.parse((await client.callTool({ name: 'add_comment', arguments: { document_id: id, find: 'неустойку', text: 'Проверьте размер неустойки: в шаблоне организации — 0,1 %.' } })).content[0].text);
console.log('комментарий:', JSON.stringify(comment).slice(0, 300));
const state = JSON.parse((await client.callTool({ name: 'read_document', arguments: { document_id: id } })).content[0].text);
console.log('предложений:', state.suggestions.length, '| комментариев:', state.comments.length, '| первая правка:', JSON.stringify(state.suggestions[0] ?? null).slice(0, 160));
const root = state.comments.find((c) => c.id === comment.commentId) ?? state.comments.find((c) => !c.parentId);
// ответ к комментарию у самой правки (если он есть) — отдельно: он ведёт себя иначе
const nearChange = state.comments.find((c) => c.id !== comment.commentId && !c.parentId);
if (nearChange) show('ответ к комментарию у правки', await client.callTool({ name: 'reply_to_comment', arguments: { document_id: id, comment_id: nearChange.id, text: 'Проверка: ответ к пояснению правки.' } }));
if (!root) { console.log('нет корневого комментария'); await client.close(); process.exit(1); }
show('ответ в ветке', await client.callTool({ name: 'reply_to_comment', arguments: { document_id: id, comment_id: root.id, text: 'Для сведения: по п. 4.1 договора размер совпадает с шаблоном.' } }));
show('закрыть ветку', await client.callTool({ name: 'resolve_comment', arguments: { document_id: id, comment_id: root.id } }));
show('версия', await client.callTool({ name: 'save_version', arguments: { document_id: id, label: 'После предложений агента' } }));
show('неоднозначный фрагмент', await client.callTool({ name: 'suggest_replacement', arguments: { document_id: id, find: ' ', replace: 'x' } }));
await client.close();
