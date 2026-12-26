import { openGroupDialog, GROUP_NAME_MAX } from './group-dialog.mjs';

export { GROUP_NAME_MAX };

export const chatGroupAdapter = (api, ids) => ({
  suggest: (signal) => api('POST', '/api/ask/groups/suggest-name', { threadIds: ids }, signal),
  create: (body) => api('POST', '/api/ask/groups', { ...body, threadIds: ids }),
  rename: (id, body) => api('PATCH', `/api/ask/groups/${encodeURIComponent(id)}`, body),
});

export function openChatGroupDialog({ chats = [], api, ...rest }) {
  return openGroupDialog({ ...rest, count: chats.length, noun: 'chat', adapter: chatGroupAdapter(api, chats.map((c) => c.id)) });
}
