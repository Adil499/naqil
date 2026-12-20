(function (global) {
  'use strict';

  const DB_NAME = 'LocalDropChatDB';
  const DB_VERSION = 1;

  let dbPromise = null;

  function openDB() {
    if (dbPromise) return dbPromise;

    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = (event) => {
        const db = event.target.result;

        if (!db.objectStoreNames.contains('contacts')) {
          const contactsStore = db.createObjectStore('contacts', { keyPath: 'peerId' });
          contactsStore.createIndex('updatedAt', 'updatedAt', { unique: false });
        }

        if (!db.objectStoreNames.contains('trustedDevices')) {
          db.createObjectStore('trustedDevices', { keyPath: 'peerId' });
        }

        if (!db.objectStoreNames.contains('messages')) {
          const msgStore = db.createObjectStore('messages', { keyPath: 'id' });
          msgStore.createIndex('peerId', 'peerId', { unique: false });
          msgStore.createIndex('peerTimestamp', ['peerId', 'timestamp'], { unique: false });
        }
      };

      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });

    return dbPromise;
  }

  function runTransaction(storeNames, mode, executor) {
    return openDB().then(
      (db) =>
        new Promise((resolve, reject) => {
          const tx = db.transaction(storeNames, mode);
          let resultValue;

          tx.oncomplete = () => resolve(resultValue);
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));

          try {
            const maybePromise = executor(tx, (val) => {
              resultValue = val;
            });
            if (maybePromise && typeof maybePromise.then === 'function') {
              maybePromise.catch(reject);
            }
          } catch (err) {
            reject(err);
          }
        })
    );
  }

  function promisifyReq(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  const LocalDropDB = {
    async init() {
      await openDB();
    },

    async getContact(peerId) {
      return runTransaction('contacts', 'readonly', async (tx, setResult) => {
        const res = await promisifyReq(tx.objectStore('contacts').get(peerId));
        setResult(res || null);
      });
    },

    async getContacts() {
      return runTransaction('contacts', 'readonly', async (tx, setResult) => {
        const all = await promisifyReq(tx.objectStore('contacts').getAll());
        all.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        setResult(all);
      });
    },

    async upsertContact(partial) {
      return runTransaction('contacts', 'readwrite', async (tx, setResult) => {
        const store = tx.objectStore('contacts');
        const existing = await promisifyReq(store.get(partial.peerId));
        const next = {
          peerId: partial.peerId,
          name: partial.name || existing?.name || partial.peerId,
          lastMessage:
            partial.lastMessage !== undefined
              ? partial.lastMessage
              : existing?.lastMessage || '',
          lastMessageTime:
            partial.lastMessageTime !== undefined
              ? partial.lastMessageTime
              : existing?.lastMessageTime || 0,
          lastMessageId:
            partial.lastMessageId !== undefined
              ? partial.lastMessageId
              : existing?.lastMessageId || '',
          lastMessageSender:
            partial.lastMessageSender !== undefined
              ? partial.lastMessageSender
              : existing?.lastMessageSender || '',
          lastMessageStatus:
            partial.lastMessageStatus !== undefined
              ? partial.lastMessageStatus
              : existing?.lastMessageStatus || '',
          unreadCount:
            partial.unreadCount !== undefined
              ? partial.unreadCount
              : existing?.unreadCount || 0,
          updatedAt:
            partial.updatedAt !== undefined
              ? partial.updatedAt
              : existing?.updatedAt || Date.now(),
        };
        await promisifyReq(store.put(next));
        setResult(next);
      });
    },

    async incrementUnread(peerId) {
      return runTransaction('contacts', 'readwrite', async (tx, setResult) => {
        const store = tx.objectStore('contacts');
        const existing = await promisifyReq(store.get(peerId));
        if (!existing) return;
        existing.unreadCount = (existing.unreadCount || 0) + 1;
        await promisifyReq(store.put(existing));
        setResult(existing);
      });
    },

    async resetUnread(peerId) {
      return runTransaction('contacts', 'readwrite', async (tx, setResult) => {
        const store = tx.objectStore('contacts');
        const existing = await promisifyReq(store.get(peerId));
        if (!existing) return;
        existing.unreadCount = 0;
        await promisifyReq(store.put(existing));
        setResult(existing);
      });
    },

    async deleteChat(peerId) {
      return runTransaction(['contacts', 'messages'], 'readwrite', async (tx) => {
        tx.objectStore('contacts').delete(peerId);
        const msgStore = tx.objectStore('messages');
        const index = msgStore.index('peerId');
        const keys = await promisifyReq(index.getAllKeys(IDBKeyRange.only(peerId)));
        for (const key of keys) {
          msgStore.delete(key);
        }
      });
    },

    async isTrusted(peerId) {
      return runTransaction('trustedDevices', 'readonly', async (tx, setResult) => {
        const entry = await promisifyReq(tx.objectStore('trustedDevices').get(peerId));
        setResult(Boolean(entry));
      });
    },

    async trustDevice(peerId, name) {
      return runTransaction('trustedDevices', 'readwrite', async (tx, setResult) => {
        const record = {
          peerId,
          name: name || peerId,
          trustedAt: Date.now(),
        };
        await promisifyReq(tx.objectStore('trustedDevices').put(record));
        setResult(record);
      });
    },

    async untrustDevice(peerId) {
      return runTransaction('trustedDevices', 'readwrite', async (tx) => {
        await promisifyReq(tx.objectStore('trustedDevices').delete(peerId));
      });
    },

    async getTrustedDevices() {
      return runTransaction('trustedDevices', 'readonly', async (tx, setResult) => {
        const list = await promisifyReq(tx.objectStore('trustedDevices').getAll());
        setResult(list || []);
      });
    },

    async saveMessage(message) {
      return runTransaction('messages', 'readwrite', async (tx, setResult) => {
        await promisifyReq(tx.objectStore('messages').put(message));
        setResult(message);
      });
    },

    async getMessagesByPeer(peerId) {
      return runTransaction('messages', 'readonly', async (tx, setResult) => {
        const index = tx.objectStore('messages').index('peerId');
        const messages = await promisifyReq(index.getAll(IDBKeyRange.only(peerId)));
        messages.sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
        setResult(messages);
      });
    },

    async updateMessagesStatus(ids, nextStatus) {
      const rank = { sent: 1, delivered: 2, read: 3 };
      const nextRank = rank[nextStatus] || 1;
      if (!Array.isArray(ids) || ids.length === 0) return [];

      return runTransaction('messages', 'readwrite', async (tx, setResult) => {
        const store = tx.objectStore('messages');
        const updated = [];
        for (const id of ids) {
          const msg = await promisifyReq(store.get(id));
          if (!msg || msg.sender !== 'me') continue;
          const currRank = rank[msg.status || 'sent'] || 1;
          if (nextRank > currRank) {
            msg.status = nextStatus;
            await promisifyReq(store.put(msg));
            updated.push(id);
          }
        }
        setResult(updated);
      });
    },

    async collectUnreadIncomingIds(peerId) {
      return runTransaction('messages', 'readwrite', async (tx, setResult) => {
        const store = tx.objectStore('messages');
        const index = store.index('peerId');
        const messages = await promisifyReq(index.getAll(IDBKeyRange.only(peerId)));
        const ids = [];
        for (const msg of messages) {
          if (msg.sender === 'peer' && !msg.readSent) {
            msg.readSent = true;
            await promisifyReq(store.put(msg));
            ids.push(msg.id);
          }
        }
        setResult(ids);
      });
    },
  };

  global.LocalDropDB = LocalDropDB;
})(window);
