import type { Migration } from '../migration';

export const dropConversationActionIndex: Migration = {
  id: '091-drop-conversation-action-index',
  description: 'Drop the conversation action lookup index; action status now lives only on the pending action',
  async up(db) {
    const conversations = db.collection('conversations');
    if (await conversations.indexExists('messages.action.id_1')) await conversations.dropIndex('messages.action.id_1');
  },
};
