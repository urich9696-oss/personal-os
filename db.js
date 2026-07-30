/* db.js — IndexedDB Wrapper & Schema (Batch 3)
   Additions:
   - Maintenance helpers for habits/tasks/checks
*/

(function () {
  "use strict";

  var DB = {};
  var _db = null;

  var DB_NAME = "personal_os_db";
  var DB_VERSION = 3;

  function open() {
    if (_db) return Promise.resolve(_db);

    return new Promise(function (resolve, reject) {
      try {
        var req = indexedDB.open(DB_NAME, DB_VERSION);

        req.onupgradeneeded = function (ev) {
          try {
            var db = req.result;
            var oldVersion = ev.oldVersion || 0;

            if (oldVersion < 1) {
              if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", { keyPath: "key" });

              if (!db.objectStoreNames.contains("journal")) {
                var s1 = db.createObjectStore("journal", { keyPath: "id" });
                s1.createIndex("by_day", "dayKey", { unique: false });
                s1.createIndex("by_flow", "flow", { unique: false });
              }

              if (!db.objectStoreNames.contains("vault")) db.createObjectStore("vault", { keyPath: "dayKey" });

              if (!db.objectStoreNames.contains("habits")) db.createObjectStore("habits", { keyPath: "id" });
              if (!db.objectStoreNames.contains("tasks")) db.createObjectStore("tasks", { keyPath: "id" });

              if (!db.objectStoreNames.contains("checks")) {
                var s2 = db.createObjectStore("checks", { keyPath: "id" });
                s2.createIndex("by_day", "dayKey", { unique: false });
                s2.createIndex("by_target", "targetKey", { unique: false });
              }

              if (!db.objectStoreNames.contains("blocks")) {
                var s3 = db.createObjectStore("blocks", { keyPath: "id" });
                s3.createIndex("by_day", "dayKey", { unique: false });
              }
              if (!db.objectStoreNames.contains("templates")) db.createObjectStore("templates", { keyPath: "id" });

              if (!db.objectStoreNames.contains("transactions")) {
                var s4 = db.createObjectStore("transactions", { keyPath: "id" });
                s4.createIndex("by_month", "monthKey", { unique: false });
                s4.createIndex("by_ts", "ts", { unique: false });
              }
              if (!db.objectStoreNames.contains("budgets")) db.createObjectStore("budgets", { keyPath: "monthKey" });

              if (!db.objectStoreNames.contains("gatekeeper")) db.createObjectStore("gatekeeper", { keyPath: "id" });
            }

            // v2: recurring monthly expenses
            if (!db.objectStoreNames.contains("recurring")) {
              db.createObjectStore("recurring", { keyPath: "id" });
            }

            // v3: calendar reminders
            if (!db.objectStoreNames.contains("reminders")) {
              var s5 = db.createObjectStore("reminders", { keyPath: "id" });
              s5.createIndex("by_day", "dayKey", { unique: false });
            }
          } catch (e) {
            reject(e);
          }
        };

        req.onsuccess = function () {
          _db = req.result;
          _db.onversionchange = function () {
            try { _db.close(); } catch (e) {}
            _db = null;
          };
          resolve(_db);
        };

        req.onerror = function () { reject(req.error || new Error("IndexedDB open failed")); };
      } catch (e) {
        reject(e);
      }
    });
  }

  function tx(storeName, mode) {
    return open().then(function (db) {
      var t = db.transaction([storeName], mode || "readonly");
      return t.objectStore(storeName);
    });
  }

  function get(storeName, key) {
    return tx(storeName, "readonly").then(function (store) {
      return new Promise(function (resolve, reject) {
        var req = store.get(key);
        req.onsuccess = function () { resolve(req.result || null); };
        req.onerror = function () { reject(req.error || new Error("get failed")); };
      });
    });
  }

  function put(storeName, value) {
    return tx(storeName, "readwrite").then(function (store) {
      return new Promise(function (resolve, reject) {
        var req = store.put(value);
        req.onsuccess = function () { resolve(true); };
        req.onerror = function () { reject(req.error || new Error("put failed")); };
      });
    });
  }

  function del(storeName, key) {
    return tx(storeName, "readwrite").then(function (store) {
      return new Promise(function (resolve, reject) {
        var req = store.delete(key);
        req.onsuccess = function () { resolve(true); };
        req.onerror = function () { reject(req.error || new Error("delete failed")); };
      });
    });
  }

  function listByIndex(storeName, indexName, queryValue) {
    return tx(storeName, "readonly").then(function (store) {
      return new Promise(function (resolve, reject) {
        var out = [];
        var idx = store.index(indexName);
        var range = IDBKeyRange.only(queryValue);
        var req = idx.openCursor(range);

        req.onsuccess = function () {
          var cursor = req.result;
          if (!cursor) return resolve(out);
          out.push(cursor.value);
          cursor.continue();
        };

        req.onerror = function () { reject(req.error || new Error("cursor failed")); };
      });
    });
  }

  function listByIndexRange(storeName, indexName, startValue, endValue) {
    return tx(storeName, "readonly").then(function (store) {
      return new Promise(function (resolve, reject) {
        var out = [];
        var idx = store.index(indexName);
        var range = IDBKeyRange.bound(startValue, endValue);
        var req = idx.openCursor(range);

        req.onsuccess = function () {
          var cursor = req.result;
          if (!cursor) return resolve(out);
          out.push(cursor.value);
          cursor.continue();
        };

        req.onerror = function () { reject(req.error || new Error("range cursor failed")); };
      });
    });
  }

  function listAll(storeName) {
    return tx(storeName, "readonly").then(function (store) {
      return new Promise(function (resolve, reject) {
        var out = [];
        var req = store.openCursor();
        req.onsuccess = function () {
          var cursor = req.result;
          if (!cursor) return resolve(out);
          out.push(cursor.value);
          cursor.continue();
        };
        req.onerror = function () { reject(req.error || new Error("cursor failed")); };
      });
    });
  }

  // -------- Meta --------
  async function metaGet(key, fallback) {
    var row = await get("meta", key);
    if (!row) return (typeof fallback === "undefined" ? null : fallback);
    return row.value;
  }
  async function metaSet(key, value) {
    return put("meta", { key: key, value: value, updatedAt: Date.now() });
  }

  // -------- Journal / Vault --------
  async function upsertJournal(dayKey, flow, payload) {
    var id = "journal_" + dayKey + "_" + flow;
    var existing = await get("journal", id);
    var now = Date.now();
    var row = {
      id: id,
      dayKey: dayKey,
      flow: flow,
      payload: payload || {},
      createdAt: existing ? existing.createdAt : now,
      updatedAt: now
    };
    await put("journal", row);
    return row;
  }

  async function getJournal(dayKey, flow) {
    var id = "journal_" + dayKey + "_" + flow;
    return get("journal", id);
  }

  async function listJournalByDay(dayKey) {
    return listByIndex("journal", "by_day", dayKey);
  }

  async function getVaultSnapshot(dayKey) {
    return get("vault", dayKey);
  }

  async function listVault() {
    var all = await listAll("vault");
    all.sort(function (a, b) {
      if (a.dayKey > b.dayKey) return -1;
      if (a.dayKey < b.dayKey) return 1;
      return 0;
    });
    return all;
  }

  async function putVaultSnapshot(dayKey, snapshot) {
    var row = {
      dayKey: dayKey,
      snapshot: snapshot || {},
      closedAt: Date.now()
    };
    await put("vault", row);
    return row;
  }

  // -------- Maintenance --------
  function uid(prefix) {
    return prefix + "_" + Math.random().toString(16).slice(2) + "_" + Date.now().toString(16);
  }

  async function listHabits() {
    var all = await listAll("habits");
    all.sort(function (a, b) { return (a.createdAt || 0) - (b.createdAt || 0); });
    return all;
  }

  async function listTasks() {
    var all = await listAll("tasks");
    all.sort(function (a, b) { return (a.createdAt || 0) - (b.createdAt || 0); });
    return all;
  }

  async function addHabit(name, recurrence, weekday, monthday, start, end) {
    var row = {
      id: uid("habit"),
      name: String(name || "").trim(),
      recurrence: String(recurrence || "weekly"),
      weekday: weekday === null || typeof weekday === "undefined" || weekday === "" ? null : Number(weekday),
      monthday: monthday === null || typeof monthday === "undefined" || monthday === "" ? null : Number(monthday),
      start: String(start || "").trim(),
      end: String(end || "").trim(),
      active: true,
      createdAt: Date.now()
    };
    if (!row.name) throw new Error("Habit name required");
    await put("habits", row);
    return row;
  }

  async function addTask(name, category) {
    var row = {
      id: uid("task"),
      name: String(name || "").trim(),
      category: String(category || "General").trim() || "General",
      active: true,
      createdAt: Date.now()
    };
    if (!row.name) throw new Error("Task name required");
    await put("tasks", row);
    return row;
  }

  async function setHabitActive(id, active) {
    var row = await get("habits", id);
    if (!row) return false;
    row.active = !!active;
    row.updatedAt = Date.now();
    await put("habits", row);
    return true;
  }

  async function setTaskActive(id, active) {
    var row = await get("tasks", id);
    if (!row) return false;
    row.active = !!active;
    row.updatedAt = Date.now();
    await put("tasks", row);
    return true;
  }

  function targetKey(kind, id) {
    return kind + ":" + id;
  }

  async function isChecked(dayKey, kind, id) {
    var tkey = targetKey(kind, id);
    var checkId = "check_" + dayKey + "_" + tkey;
    var row = await get("checks", checkId);
    return !!row;
  }

  async function setChecked(dayKey, kind, id, checked) {
    var tkey = targetKey(kind, id);
    var checkId = "check_" + dayKey + "_" + tkey;

    if (!checked) {
      await del("checks", checkId);
      return false;
    }

    var row = {
      id: checkId,
      dayKey: dayKey,
      targetKey: tkey,
      kind: kind,
      targetId: id,
      doneAt: Date.now()
    };
    await put("checks", row);
    return true;
  }

  async function listChecksForDay(dayKey) {
    return listByIndex("checks", "by_day", dayKey);
  }

  // -------- Today's Path: Time Blocks (Batch 4) --------
  async function addBlock(dayKey, start, end, title) {
    var row = {
      id: uid("block"),
      dayKey: dayKey,
      start: String(start || "").trim(),
      end: String(end || "").trim(),
      title: String(title || "").trim(),
      createdAt: Date.now()
    };
    if (!row.title) throw new Error("Block title required");
    if (!row.start) throw new Error("Start time required");
    await put("blocks", row);
    return row;
  }

  async function listBlocksByDay(dayKey) {
    var all = await listByIndex("blocks", "by_day", dayKey);
    all.sort(function (a, b) { return (a.start || "").localeCompare(b.start || ""); });
    return all;
  }

  async function listBlocksByRange(startDayKey, endDayKey) {
    var all = await listByIndexRange("blocks", "by_day", startDayKey, endDayKey);
    all.sort(function (a, b) {
      return ((a.dayKey || "") + (a.start || "")).localeCompare((b.dayKey || "") + (b.start || ""));
    });
    return all;
  }

  async function updateBlock(id, patch) {
    var row = await get("blocks", id);
    if (!row) throw new Error("Block not found");
    patch = patch || {};
    if (typeof patch.dayKey !== "undefined") row.dayKey = String(patch.dayKey || "").trim();
    if (typeof patch.start !== "undefined") row.start = String(patch.start || "").trim();
    if (typeof patch.end !== "undefined") row.end = String(patch.end || "").trim();
    if (typeof patch.title !== "undefined") row.title = String(patch.title || "").trim();
    if (!row.title) throw new Error("Block title required");
    if (!row.start) throw new Error("Start time required");
    row.updatedAt = Date.now();
    await put("blocks", row);
    return row;
  }

  async function deleteBlock(id) { return del("blocks", id); }

  // -------- Calendar: Reminders --------
  async function addReminder(dayKey, time, end, title, note) {
    var row = {
      id: uid("reminder"),
      dayKey: String(dayKey || "").trim(),
      time: String(time || "").trim(),
      end: String(end || "").trim(),
      title: String(title || "").trim(),
      note: String(note || "").trim(),
      done: false,
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.dayKey)) throw new Error("Valid date required");
    if (!row.title) throw new Error("Reminder title required");
    await put("reminders", row);
    return row;
  }

  async function listRemindersByDay(dayKey) {
    var all = await listByIndex("reminders", "by_day", dayKey);
    all.sort(function (a, b) {
      return (a.time || "99:99").localeCompare(b.time || "99:99");
    });
    return all;
  }

  async function listRemindersByRange(startDayKey, endDayKey) {
    var all = await listByIndexRange("reminders", "by_day", startDayKey, endDayKey);
    all.sort(function (a, b) {
      return ((a.dayKey || "") + (a.time || "99:99"))
        .localeCompare((b.dayKey || "") + (b.time || "99:99"));
    });
    return all;
  }

  async function updateReminder(id, patch) {
    var row = await get("reminders", id);
    if (!row) throw new Error("Reminder not found");
    patch = patch || {};
    if (typeof patch.dayKey !== "undefined") row.dayKey = String(patch.dayKey || "").trim();
    if (typeof patch.time !== "undefined") row.time = String(patch.time || "").trim();
    if (typeof patch.end !== "undefined") row.end = String(patch.end || "").trim();
    if (typeof patch.title !== "undefined") row.title = String(patch.title || "").trim();
    if (typeof patch.note !== "undefined") row.note = String(patch.note || "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.dayKey)) throw new Error("Valid date required");
    if (!row.title) throw new Error("Reminder title required");
    row.updatedAt = Date.now();
    await put("reminders", row);
    return row;
  }

  async function setReminderDone(id, done) {
    var row = await get("reminders", id);
    if (!row) throw new Error("Reminder not found");
    row.done = !!done;
    row.updatedAt = Date.now();
    await put("reminders", row);
    return row;
  }

  async function deleteReminder(id) { return del("reminders", id); }

  // -------- Today's Path: Templates (Batch 4) --------
  async function addTemplate(name, blocks) {
    var row = {
      id: uid("tpl"),
      name: String(name || "").trim(),
      blocks: Array.isArray(blocks) ? blocks : [],
      createdAt: Date.now()
    };
    if (!row.name) throw new Error("Template name required");
    await put("templates", row);
    return row;
  }

  async function listTemplates() {
    var all = await listAll("templates");
    all.sort(function (a, b) { return (a.createdAt || 0) - (b.createdAt || 0); });
    return all;
  }

  async function deleteTemplate(id) { return del("templates", id); }

  async function applyTemplateToDay(templateId, dayKey) {
    var tpl = await get("templates", templateId);
    if (!tpl) return 0;
    var blocks = tpl.blocks || [];
    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i];
      await addBlock(dayKey, b.start, b.end, b.title);
    }
    return blocks.length;
  }

  // -------- Finance: Budget & Transactions (Batch 5) --------
  async function getBudget(monthKey) {
    var row = await get("budgets", monthKey);
    return row ? (Number(row.amount) || 0) : 0;
  }

  async function setBudget(monthKey, amount) {
    var row = { monthKey: monthKey, amount: Number(amount) || 0, updatedAt: Date.now() };
    await put("budgets", row);
    return row;
  }

  async function addTransaction(monthKey, amount, note, whenTs) {
    var row = {
      id: uid("txn"),
      monthKey: monthKey,
      ts: (typeof whenTs === "number" && whenTs > 0) ? whenTs : Date.now(),
      amount: Number(amount) || 0,
      note: String(note || "").trim()
    };
    if (!(row.amount > 0)) throw new Error("Amount must be greater than 0");
    await put("transactions", row);
    return row;
  }

  async function listTransactionsByMonth(monthKey) {
    var all = await listByIndex("transactions", "by_month", monthKey);
    all.sort(function (a, b) { return (b.ts || 0) - (a.ts || 0); });
    return all;
  }

  async function deleteTransaction(id) { return del("transactions", id); }

  async function sumTransactionsForMonth(monthKey) {
    var all = await listByIndex("transactions", "by_month", monthKey);
    var s = 0;
    for (var i = 0; i < all.length; i++) s += Number(all[i].amount) || 0;
    return s;
  }

  // -------- Finance: Recurring monthly expenses --------
  async function addRecurring(name, amount) {
    var row = {
      id: uid("rec"),
      name: String(name || "").trim(),
      amount: Number(amount) || 0,
      active: true,
      createdAt: Date.now()
    };
    if (!row.name) throw new Error("Name required");
    if (!(row.amount > 0)) throw new Error("Amount must be greater than 0");
    await put("recurring", row);
    return row;
  }

  async function listRecurring() {
    var all = await listAll("recurring");
    all.sort(function (a, b) { return (a.createdAt || 0) - (b.createdAt || 0); });
    return all;
  }

  async function deleteRecurring(id) { return del("recurring", id); }

  async function sumRecurring() {
    var all = await listAll("recurring");
    var s = 0;
    for (var i = 0; i < all.length; i++) {
      if (all[i].active !== false) s += Number(all[i].amount) || 0;
    }
    return s;
  }

  // -------- Finance: 72h Gatekeeper (Batch 5) --------
  async function addGate(item, amount, hours) {
    var now = Date.now();
    var h = (typeof hours === "number" && hours > 0) ? hours : 72;
    var row = {
      id: uid("gate"),
      item: String(item || "").trim(),
      amount: Number(amount) || 0,
      createdAt: now,
      unlockAt: now + h * 3600 * 1000,
      hours: h,
      status: "locked"
    };
    if (!row.item) throw new Error("Item required");
    await put("gatekeeper", row);
    return row;
  }

  async function listGates() {
    var all = await listAll("gatekeeper");
    all.sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); });
    return all;
  }

  async function updateGate(row) { await put("gatekeeper", row); return row; }
  async function deleteGate(id) { return del("gatekeeper", id); }

  // -------- OS Integrity: Export / Import / Reset (Batch 6) --------
  var ALL_STORES = [
    "meta", "journal", "vault", "habits", "tasks", "checks",
    "blocks", "reminders", "templates", "transactions", "budgets", "gatekeeper", "recurring"
  ];

  function clearStore(storeName) {
    return tx(storeName, "readwrite").then(function (store) {
      return new Promise(function (resolve, reject) {
        var req = store.clear();
        req.onsuccess = function () { resolve(true); };
        req.onerror = function () { reject(req.error || new Error("clear failed")); };
      });
    });
  }

  async function exportAll() {
    var out = { app: "PERSONAL OS", version: DB_VERSION, exportedAt: Date.now(), stores: {} };
    for (var i = 0; i < ALL_STORES.length; i++) {
      out.stores[ALL_STORES[i]] = await listAll(ALL_STORES[i]);
    }
    return out;
  }

  async function importAll(data) {
    if (!data || !data.stores || typeof data.stores !== "object") {
      throw new Error("Invalid backup file");
    }
    var stores = data.stores;
    var names = Object.keys(stores);
    var count = 0;
    for (var i = 0; i < names.length; i++) {
      var name = names[i];
      if (ALL_STORES.indexOf(name) === -1) continue;
      var rows = stores[name] || [];
      for (var j = 0; j < rows.length; j++) {
        await put(name, rows[j]);
        count++;
      }
    }
    return count;
  }

  async function clearAllData() {
    for (var i = 0; i < ALL_STORES.length; i++) {
      await clearStore(ALL_STORES[i]);
    }
    return true;
  }

  DB.open = open;
  DB.get = get;
  DB.put = put;
  DB.del = del;
  DB.listAll = listAll;
  DB.listByIndex = listByIndex;
  DB.listByIndexRange = listByIndexRange;

  DB.metaGet = metaGet;
  DB.metaSet = metaSet;

  DB.upsertJournal = upsertJournal;
  DB.getJournal = getJournal;
  DB.listJournalByDay = listJournalByDay;

  DB.getVaultSnapshot = getVaultSnapshot;
  DB.listVault = listVault;
  DB.putVaultSnapshot = putVaultSnapshot;

  DB.listHabits = listHabits;
  DB.listTasks = listTasks;
  DB.addHabit = addHabit;
  DB.addTask = addTask;
  DB.setHabitActive = setHabitActive;
  DB.setTaskActive = setTaskActive;
  DB.isChecked = isChecked;
  DB.setChecked = setChecked;
  DB.listChecksForDay = listChecksForDay;

  DB.addBlock = addBlock;
  DB.listBlocksByDay = listBlocksByDay;
  DB.listBlocksByRange = listBlocksByRange;
  DB.updateBlock = updateBlock;
  DB.deleteBlock = deleteBlock;

  DB.addReminder = addReminder;
  DB.listRemindersByDay = listRemindersByDay;
  DB.listRemindersByRange = listRemindersByRange;
  DB.updateReminder = updateReminder;
  DB.setReminderDone = setReminderDone;
  DB.deleteReminder = deleteReminder;

  DB.addTemplate = addTemplate;
  DB.listTemplates = listTemplates;
  DB.deleteTemplate = deleteTemplate;
  DB.applyTemplateToDay = applyTemplateToDay;

  DB.getBudget = getBudget;
  DB.setBudget = setBudget;
  DB.addTransaction = addTransaction;
  DB.listTransactionsByMonth = listTransactionsByMonth;
  DB.deleteTransaction = deleteTransaction;
  DB.sumTransactionsForMonth = sumTransactionsForMonth;

  DB.addRecurring = addRecurring;
  DB.listRecurring = listRecurring;
  DB.deleteRecurring = deleteRecurring;
  DB.sumRecurring = sumRecurring;

  DB.addGate = addGate;
  DB.listGates = listGates;
  DB.updateGate = updateGate;
  DB.deleteGate = deleteGate;

  DB.exportAll = exportAll;
  DB.importAll = importAll;
  DB.clearAllData = clearAllData;

  window.DB = DB;
})();
