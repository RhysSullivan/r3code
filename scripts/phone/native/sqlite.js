import { bridge } from "./bridge";
/** Only the preferences are kept. Every cache read misses, so what shows came from the made-up server. */
let saved;
const database = {
  execAsync: async () => {},
  closeAsync: async () => {},
  getAllAsync: async () => [],
  getFirstAsync: async (sql) => {
    if (sql.includes("user_version")) return { user_version: 2 };
    if (!sql.includes("client_preferences")) return null;
    return (saved ??= {
      payload: JSON.stringify(bridge.preferences),
      updatedAt: Date.now(),
    });
  },
  runAsync: async (sql, payload, updatedAt) => {
    if (sql.includes("INSERT INTO client_preferences"))
      saved = {
        payload,
        updatedAt,
      };
    return {
      changes: 1,
      lastInsertRowId: 1,
    };
  },
  withExclusiveTransactionAsync: async (run) => run(database),
  withTransactionAsync: async (run) => run(),
};
export const openDatabaseAsync = async () => database;
export const openDatabaseSync = () => database;
